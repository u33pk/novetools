import { randomUUID } from "node:crypto";
import type { IsolatedRoleAgentRunner } from "../agents/index.js";
import type { ContextCompiler } from "../context/index.js";
import type {
  BlueprintRunMode,
  BlueprintRunRecord,
  BlueprintRunStage,
  BlueprintTriggerSource,
  CanonConflictReport,
  ConflictResolutionChoice,
  NoveConfig,
} from "../domain/index.js";
import type { DerivedEmbeddingIndexer } from "../embedding/index.js";
import type { MemoryService } from "../memory/index.js";
import type {
  NovelSqliteStore,
  OutboxProjector,
} from "../storage/index.js";
import type { EngineEventBus } from "./event-bus.js";

export class BlueprintStateMachine {
  constructor(
    private readonly store: NovelSqliteStore,
    private readonly memory: MemoryService,
    private readonly contextCompiler: ContextCompiler,
    private readonly roleRunner: IsolatedRoleAgentRunner,
    private readonly outboxProjector: OutboxProjector,
    private readonly embeddingIndexer: DerivedEmbeddingIndexer,
    private readonly eventBus: EngineEventBus,
    private readonly config: NoveConfig,
  ) {}

  private transitionStage(
    run: BlueprintRunRecord,
    stage: BlueprintRunStage,
  ): void {
    run.stage = stage;
    this.store.saveBlueprintRun(run);
    this.eventBus.emit({
      type: "run.stage_changed",
      runKind: "blueprint",
      runId: run.runId,
      stage,
      timestamp: Date.now(),
    });
  }

  async startRun(
    options: {
      mode: BlueprintRunMode;
      triggerSource: BlueprintTriggerSource;
      initialInput?: string;
    },
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const existing = this.store.getActiveBlueprintRun();
    if (existing && existing.stage !== "PAUSED") {
      throw new Error(
        `已存在活跃的蓝图流程 (${existing.runId}, stage=${existing.stage})，请先完成或取消该流程。`,
      );
    }

    const baseChapter =
      options.mode === "genesis"
        ? 0
        : this.store.getLatestCommittedChapterNumber();

    const now = Date.now();
    const run: BlueprintRunRecord = {
      runId: `bp_${now}_${randomUUID().slice(0, 8)}`,
      mode: options.mode,
      baseChapter,
      triggerSource: options.triggerSource ?? "author",
      stage: "INIT",
      dialogueHistory: [],
      createdAt: now,
      updatedAt: now,
    };

    this.store.saveBlueprintRun(run);
    this.transitionStage(run, "IDEATING");

    if (options.initialInput && options.initialInput.trim().length > 0) {
      return await this.submitDialogueTurn(
        run.runId,
        options.initialInput,
        options.triggerSource === "editor" ? "editor" : "author",
        signal,
      );
    }

    return run;
  }

  async submitDialogueTurn(
    runId: string,
    input: string,
    role: "author" | "editor" = "author",
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (run.stage === "COMMITTED" || run.stage === "ABORTED") {
      throw new Error(`蓝图流程 ${runId} 已终结 (${run.stage})，不可继续对话。`);
    }

    if (run.stage === "PAUSED") {
      this.transitionStage(run, "IDEATING");
    }

    run.dialogueHistory.push({
      role,
      content: input.trim(),
      timestamp: Date.now(),
    });
    this.store.saveBlueprintRun(run);

    const activeIndexText =
      run.mode === "amendment"
        ? this.contextCompiler.renderActiveIndexSection(run.baseChapter).text
        : undefined;

    try {
      const result = await this.roleRunner.runIdeationTurn({
        mode: run.mode,
        dialogueHistory: run.dialogueHistory,
        activeIndexText,
        signal,
        onStream: (delta) => {
          this.eventBus.emit({
            type: "agent.stream_delta",
            runId: run.runId,
            role: delta.role,
            deltaType: delta.deltaType,
            textDelta: delta.textDelta,
            toolName: delta.toolName,
            timestamp: Date.now(),
          });
        },
      });

      run.dialogueHistory.push({
        role: "agent",
        content: result.agentReply,
        timestamp: Date.now(),
      });
      run.intentDelta = result.intentDelta;
      this.store.saveBlueprintRun(run);
      return run;
    } catch (err) {
      if (signal?.aborted) {
        this.transitionStage(run, "PAUSED");
        return run;
      }
      run.lastError = err instanceof Error ? err.message : String(err);
      this.store.saveBlueprintRun(run);
      throw err;
    }
  }

  /**
   * Executes `CRYSTALLIZING -> REAUDITING_CANON -> (RESOLVING_CONFLICT | PREFLIGHT_REVIEW)`.
   */
  async crystallizeAndAudit(
    runId: string,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (!run.intentDelta) {
      throw new Error(`蓝图流程 ${runId} 尚未产生 AuthorIntentDelta，请先进行引导对话。`);
    }

    try {
      this.transitionStage(run, "CRYSTALLIZING");
      const draft = await this.roleRunner.runCrystallizer({
        mode: run.mode,
        baseChapter: run.baseChapter,
        dialogueHistory: run.dialogueHistory,
        intentDelta: run.intentDelta,
        existingConstitution: this.store.getConstitution(),
        existingFacets: this.store.getFacetRegistry(),
        signal,
        onStream: (delta) => {
          this.eventBus.emit({
            type: "agent.stream_delta",
            runId: run.runId,
            role: delta.role,
            deltaType: delta.deltaType,
            textDelta: delta.textDelta,
            toolName: delta.toolName,
            timestamp: Date.now(),
          });
        },
      });

      run.crystallizedDraft = draft;
      this.store.saveBlueprintRun(run);

      // Mandatory REAUDITING_CANON gate
      this.transitionStage(run, "REAUDITING_CANON");
      const deterministicConflicts =
        this.memory.verifier.verifyBlueprintDraftAgainstCanon(
          run.baseChapter,
          draft,
        );

      let conflictReport: CanonConflictReport;
      if (run.mode === "genesis") {
        conflictReport = {
          compatible: deterministicConflicts.every(
            (c) => c.severity !== "hard_conflict",
          ),
          items: deterministicConflicts,
        };
      } else {
        const activeIndexText =
          this.contextCompiler.renderActiveIndexSection(run.baseChapter).text;
        const searchQuery = [
          ...draft.authorProfile.coreHooks,
          ...draft.seedEntities.map((e) => e.canonicalName),
        ].join(" ");
        const hits = await this.memory.searchMemory(searchQuery, {
          scope: "all",
          chapterRange: [0, run.baseChapter],
          limit: 5,
          signal,
        });

        conflictReport = await this.roleRunner.runCanonReAuditor({
          baseChapter: run.baseChapter,
          draft,
          deterministicConflicts,
          activeIndexText,
          relatedExcerpts: hits.map(
            (h) => `[Ch.${h.chapterNumber} ${h.title}] ${h.snippet}`,
          ),
          signal,
          onStream: (delta) => {
            this.eventBus.emit({
              type: "agent.stream_delta",
              runId: run.runId,
              role: delta.role,
              deltaType: delta.deltaType,
              textDelta: delta.textDelta,
              toolName: delta.toolName,
              timestamp: Date.now(),
            });
          },
        });
      }

      run.conflictReport = conflictReport;
      this.store.saveBlueprintRun(run);

      if (!conflictReport.compatible) {
        this.transitionStage(run, "RESOLVING_CONFLICT");
        this.eventBus.emit({
          type: "gate.human_required",
          runKind: "blueprint",
          runId: run.runId,
          reason: "RESOLVING_CONFLICT",
          summary: `检测到 ${conflictReport.items.length} 项前文或规则硬冲突，需人工三选一裁决`,
          timestamp: Date.now(),
        });
        return run;
      }

      this.transitionStage(run, "PREFLIGHT_REVIEW");
      this.eventBus.emit({
        type: "gate.human_required",
        runKind: "blueprint",
        runId: run.runId,
        reason: "PREFLIGHT_REVIEW",
        summary: "蓝图结晶与前文冲突重审通过，等待人工签字确认落库",
        timestamp: Date.now(),
      });
      return run;
    } catch (err) {
      if (signal?.aborted) {
        this.transitionStage(run, "PAUSED");
        return run;
      }
      run.lastError = err instanceof Error ? err.message : String(err);
      this.store.saveBlueprintRun(run);
      throw err;
    }
  }

  /**
   * Handles the 3-way conflict resolution choice in `RESOLVING_CONFLICT`.
   */
  async resolveConflict(
    runId: string,
    choice: ConflictResolutionChoice,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (run.stage !== "RESOLVING_CONFLICT") {
      throw new Error(
        `蓝图流程 ${runId} 当前处于 ${run.stage}，不在 RESOLVING_CONFLICT 状态。`,
      );
    }

    run.resolutionChoice = choice;
    this.store.saveBlueprintRun(run);

    if (choice.strategy === "revise_proposal") {
      this.transitionStage(run, "IDEATING");
      return await this.submitDialogueTurn(
        runId,
        `[冲突修正反馈] ${choice.authorFeedback}`,
        "author",
        signal,
      );
    }

    if (choice.strategy === "diegetic_bridge") {
      run.pendingDiegeticBridge = choice.bridgeDirective;
      this.transitionStage(run, "PREFLIGHT_REVIEW");
      this.eventBus.emit({
        type: "gate.human_required",
        runKind: "blueprint",
        runId: run.runId,
        reason: "PREFLIGHT_REVIEW",
        summary: `已登记剧情圆谎指令 ("${choice.bridgeDirective}")，等待人工签字落库`,
        timestamp: Date.now(),
      });
      return run;
    }

    // controlled_rewind_or_retcon
    if (choice.rewindToChapter < 0 || choice.rewindToChapter > run.baseChapter) {
      throw new Error(
        `非法回滚目标章节：${choice.rewindToChapter}（当前有效范围 0..${run.baseChapter}）`,
      );
    }
    if (run.crystallizedDraft) {
      run.crystallizedDraft.effectiveFromChapter = choice.rewindToChapter + 1;
    }
    this.transitionStage(run, "PREFLIGHT_REVIEW");
    this.eventBus.emit({
      type: "gate.human_required",
      runKind: "blueprint",
      runId: run.runId,
      reason: "PREFLIGHT_REVIEW",
      summary: `已选择受控回滚至第 ${choice.rewindToChapter} 章（并归档后续章节快照），等待人工签字落库`,
      timestamp: Date.now(),
    });
    return run;
  }

  /**
   * Commits the approved blueprint draft in a single ACID transaction,
   * invalidating stale chapter runs and projecting outbox files.
   */
  async approveAndCommit(runId: string): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (run.stage !== "PREFLIGHT_REVIEW") {
      throw new Error(
        `蓝图流程 ${runId} 必须处于 PREFLIGHT_REVIEW 状态方可提交（当前为 ${run.stage}）。`,
      );
    }
    if (!run.crystallizedDraft) {
      throw new Error(`蓝图流程 ${runId} 缺少 crystallizedDraft。`);
    }

    this.transitionStage(run, "COMMITTING_BLUEPRINT");

    const rewindOpt =
      run.resolutionChoice?.strategy === "controlled_rewind_or_retcon"
        ? {
            rewindToChapter: run.resolutionChoice.rewindToChapter,
            rewindReason: run.resolutionChoice.reason,
          }
        : {};

    const committed = this.store.commitBlueprintRun(
      runId,
      run.crystallizedDraft,
      {
        ...rewindOpt,
        pendingDiegeticBridge: run.pendingDiegeticBridge,
      },
    );

    const outboxSyncedCount = this.config.workspace.autoMaterializeOutbox
      ? this.outboxProjector.flushOutbox()
      : 0;

    this.eventBus.emit({
      type: "canon.committed",
      commitKind:
        run.resolutionChoice?.strategy === "controlled_rewind_or_retcon"
          ? "rewind"
          : "blueprint",
      runId: committed.runId,
      asOfChapter: this.store.getLatestCommittedChapterNumber(),
      outboxSyncedCount,
      timestamp: Date.now(),
    });

    // Non-blocking derived embedding catch-up
    void this.embeddingIndexer.syncPending({
      onProgress: (p) => {
        this.eventBus.emit({
          type: "embedding.progress",
          ...p,
          timestamp: Date.now(),
        });
      },
    });

    return committed;
  }

  abortRun(runId: string): BlueprintRunRecord {
    const run = this.requireRun(runId);
    if (run.stage === "COMMITTED") {
      throw new Error(`蓝图流程 ${runId} 已提交，无法取消。`);
    }
    this.transitionStage(run, "ABORTED");
    return run;
  }

  private requireRun(runId: string): BlueprintRunRecord {
    const run = this.store.getBlueprintRun(runId);
    if (!run) {
      throw new Error(`未找到蓝图流程: ${runId}`);
    }
    return run;
  }
}
