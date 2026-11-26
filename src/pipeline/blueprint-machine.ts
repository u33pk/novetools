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
  CreativeLibertyLevel,
  CrystallizedBlueprintDraft,
  DryRunViolation,
  GenesisInteractionMode,
  GenesisPitchOption,
  NoveConfig,
} from "../domain/index.js";
import type { DerivedEmbeddingIndexer } from "../embedding/index.js";
import type { MemoryService } from "../memory/index.js";
import {
  checkOutlineDryRun,
  evaluateGenesisSlotGate,
  getGenreBeatTemplate,
  sizeAndSplitArcs,
} from "../outline/index.js";
import { ProseStyleScanner } from "../quality/index.js";
import type {
  NovelSqliteStore,
  OutboxProjector,
} from "../storage/index.js";
import type { EngineEventBus } from "./event-bus.js";

export class BlueprintStateMachine {
  private readonly styleScanner = new ProseStyleScanner();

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

  private emitStream(runId: string) {
    return (delta: {
      role: string;
      deltaType: "text" | "thinking" | "tool_start" | "tool_end";
      textDelta?: string;
      toolName?: string;
    }) => {
      this.eventBus.emit({
        type: "agent.stream_delta",
        runId,
        role: delta.role,
        deltaType: delta.deltaType,
        textDelta: delta.textDelta,
        toolName: delta.toolName,
        timestamp: Date.now(),
      });
    };
  }

  async startRun(
    options: {
      mode: BlueprintRunMode;
      triggerSource: BlueprintTriggerSource;
      initialInput?: string;
      interactionMode?: GenesisInteractionMode;
      creativeLiberty?: CreativeLibertyLevel;
      templateId?: string;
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

    const interactionMode: GenesisInteractionMode =
      options.mode === "amendment"
        ? options.interactionMode ?? "guided"
        : options.interactionMode ??
          this.config.genesis?.defaultInteractionMode ??
          "proposal_first";

    const creativeLiberty: CreativeLibertyLevel =
      options.creativeLiberty ??
      this.config.genesis?.creativeLiberty ??
      "expansive";

    const templateId =
      options.templateId ??
      this.config.genesis?.defaultTemplateId ??
      "romance_v1";

    const now = Date.now();
    const run: BlueprintRunRecord = {
      runId: `bp_${now}_${randomUUID().slice(0, 8)}`,
      mode: options.mode,
      interactionMode,
      creativeLiberty,
      templateId,
      baseChapter,
      triggerSource: options.triggerSource ?? "author",
      stage: "INIT",
      dialogueHistory: [],
      createdAt: now,
      updatedAt: now,
    };

    this.store.saveBlueprintRun(run);

    // Proposal-First & Autopilot Genesis v2 entry
    if (
      options.mode === "genesis" &&
      (interactionMode === "proposal_first" || interactionMode === "autopilot_test")
    ) {
      const seedInput =
        options.initialInput?.trim() ||
        "都市双强现代言情，强情绪拉扯与互相托底，先试探后心动";
      run.dialogueHistory.push({
        role: options.triggerSource === "editor" ? "editor" : "author",
        content: seedInput,
        timestamp: Date.now(),
      });
      this.transitionStage(run, "PROPOSING_PITCHES");

      try {
        const template = getGenreBeatTemplate(templateId);
        const generated = await this.roleRunner.runGenesisPitchGenerator({
          seedInput,
          template,
          creativeLiberty,
          signal,
          onStream: this.emitStream(run.runId),
        });
        run.pitchOptions = generated.pitches;
        run.intentDelta = generated.intentDelta;
        this.store.saveBlueprintRun(run);

        if (interactionMode === "autopilot_test") {
          const recPitch =
            generated.pitches.find((p) => p.recommended) ?? generated.pitches[0];
          if (!recPitch) {
            throw new Error("全自动立项未生成有效提案选项");
          }
          await this.selectPitch(run.runId, recPitch.pitchId, undefined, signal);
          const refreshed = this.requireRun(run.runId);
          if (refreshed.stage === "PREFLIGHT_REVIEW") {
            return await this.approveAndCommit(run.runId);
          }
          return refreshed;
        }

        return run;
      } catch (err) {
        const latest = this.store.getBlueprintRun(run.runId) ?? run;
        if (signal?.aborted) {
          this.transitionStage(latest, "PAUSED");
          return latest;
        }
        latest.lastError = err instanceof Error ? err.message : String(err);
        this.store.saveBlueprintRun(latest);
        throw err;
      }
    }

    // Guided mode or Mid-book Amendment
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

  /**
   * Selects one of the generated pitches (in `proposal_first` or `autopilot_test`)
   * and executes: EXPANDING_LAYERS -> SLOT_GATING -> SAMPLING_PROSE -> DRY_RUNNING_OUTLINE -> CRYSTALLIZING -> REAUDITING_CANON -> PREFLIGHT_REVIEW.
   */
  async selectPitch(
    runId: string,
    pitchId: string,
    feedback?: string,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (!run.pitchOptions || run.pitchOptions.length === 0) {
      throw new Error(`蓝图流程 ${runId} 没有可选的立项提案 (pitchOptions)。`);
    }
    const chosen =
      run.pitchOptions.find((p) => p.pitchId === pitchId) ?? run.pitchOptions[0]!;
    run.selectedPitchId = chosen.pitchId;
    if (feedback && feedback.trim().length > 0) {
      run.dialogueHistory.push({
        role: "author",
        content: `[选定提案 ${chosen.title} 并附加调整] ${feedback.trim()}`,
        timestamp: Date.now(),
      });
    } else {
      run.dialogueHistory.push({
        role: "author",
        content: `[确认提案] ${chosen.title}：${chosen.logline}`,
        timestamp: Date.now(),
      });
    }
    this.store.saveBlueprintRun(run);

    try {
      const template = getGenreBeatTemplate(run.templateId);
      const maxChaptersPerArc = this.config.genesis?.maxChaptersPerArc ?? 12;
      const maxConsecutiveSameStage =
        this.config.genesis?.maxConsecutiveSameStage ?? 2;
      const seedInput = run.dialogueHistory[0]?.content ?? chosen.logline;
      const liberty = run.creativeLiberty ?? "expansive";

      // 1. EXPANDING_LAYERS + SLOT_GATING (with up to 2 deterministic repair retries)
      let draft: CrystallizedBlueprintDraft | undefined;
      let repairFeedback: string[] | undefined;

      for (let attempt = 1; attempt <= 3; attempt++) {
        this.transitionStage(run, "EXPANDING_LAYERS");
        draft = await this.roleRunner.runBlueprintLayerExpander({
          mode: run.mode,
          baseChapter: run.baseChapter,
          seedInput,
          selectedPitch: chosen,
          template,
          creativeLiberty: liberty,
          intentDelta: run.intentDelta ?? {
            coreHooks: [chosen.coreEmotionalPayoff],
            taboos: [],
            loadBearingRules: [],
            preferenceNotes: {},
            worldAndPlotIntents: [chosen.logline],
            openQuestionsForAuthor: [],
            readyToCrystallize: true,
          },
          dialogueHistory: run.dialogueHistory,
          existingConstitution: this.store.getConstitution(),
          existingFacets: this.store.getFacetRegistry(),
          slotRepairFeedback: repairFeedback,
          signal,
          onStream: this.emitStream(run.runId),
        });

        // Apply ArcSizer immediately to enforce <= maxChaptersPerArc
        draft.arcPlans = sizeAndSplitArcs(draft.arcPlans, {
          maxChaptersPerArc,
        });

        this.transitionStage(run, "SLOT_GATING");
        const gateReport = evaluateGenesisSlotGate(draft, {
          templateId: template.templateId,
          maxChaptersPerArc,
        });
        run.crystallizedDraft = draft;
        run.slotGateReport = gateReport;
        this.store.saveBlueprintRun(run);

        if (gateReport.passed) {
          break;
        }
        repairFeedback = gateReport.checks
          .filter((c) => !c.passed)
          .map((c) => `${c.label}: ${c.detail}`);
        if (attempt === 3) {
          throw new Error(
            `立项槽位硬门禁连续 3 轮未通过：${repairFeedback.join("；")}`,
          );
        }
      }

      if (!draft) {
        throw new Error("蓝图展开结果为空");
      }

      // 2. SAMPLING_PROSE (write 800-1200 word sample & scan AI tone)
      await this.generateAndScanSampleProse(run, draft, undefined, signal);

      // 3. DRY_RUNNING_OUTLINE (expand Arc 1..2 into ChapterOutlineCards & verify deterministically)
      await this.runDryOutlineGate(
        run,
        draft,
        template.templateId,
        maxConsecutiveSameStage,
        signal,
      );

      // 4. CRYSTALLIZING -> REAUDITING_CANON -> PREFLIGHT_REVIEW
      return await this.finalizeCrystallizedDraft(run, draft, signal);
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
   * Regenerates sample prose based on author's tone/chemistry feedback during PREFLIGHT_REVIEW.
   */
  async reviseSampleProse(
    runId: string,
    feedback: string,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (!run.crystallizedDraft) {
      throw new Error(`蓝图流程 ${runId} 尚无草案，无法重做样章。`);
    }
    try {
      await this.generateAndScanSampleProse(
        run,
        run.crystallizedDraft,
        feedback,
        signal,
      );
      this.transitionStage(run, "PREFLIGHT_REVIEW");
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

  private async generateAndScanSampleProse(
    run: BlueprintRunRecord,
    draft: CrystallizedBlueprintDraft,
    authorFeedback?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    this.transitionStage(run, "SAMPLING_PROSE");
    const wordRange = this.config.genesis?.sampleProseWordRange ?? [800, 1200];
    const maxAttempts = run.interactionMode === "autopilot_test" ? 2 : 1;

    let round = (run.sampleProse?.revisionRound ?? 0) + 1;
    let currentFeedback = authorFeedback;

    for (let i = 0; i < maxAttempts; i++) {
      const sample = await this.roleRunner.runSampleProseWriter({
        draft,
        wordRange,
        authorFeedback: currentFeedback,
        signal,
        onStream: this.emitStream(run.runId),
      });

      const report = this.styleScanner.scan(sample.content, {
        customCliches: draft.constitution.taboos,
        cooledMotifs: draft.authorProfile.motifBudget?.map((m) => m.label),
      });

      run.sampleProse = {
        sceneTitle: sample.sceneTitle,
        content: sample.content,
        wordCount: sample.content.length,
        aiToneScore: report.aiToneScore,
        dialogueRatio: report.dialogueRatio,
        styleSummary: report.summary,
        revisionRound: round,
        approved: report.aiToneScore <= 35,
        authorFeedback,
      };
      this.store.saveBlueprintRun(run);

      if (report.aiToneScore <= 35) {
        break;
      }
      currentFeedback = `请消除以下样章中的 AI 腔调病灶并提升自然对话张力：${report.offendingSpans
        .slice(0, 6)
        .map((s) => s.originalText)
        .join("、")}`;
      round += 1;
    }
  }

  private async runDryOutlineGate(
    run: BlueprintRunRecord,
    draft: CrystallizedBlueprintDraft,
    templateId: string,
    maxConsecutiveSameStage: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const template = getGenreBeatTemplate(templateId);
    const leadIds = (draft.authorProfile.characterCards ?? [])
      .filter((c) => c.roleType === "protagonist" || c.roleType === "love_interest")
      .map((c) => c.entityId);

    let repairViolations: DryRunViolation[] | undefined;

    for (let attempt = 1; attempt <= 3; attempt++) {
      this.transitionStage(run, "DRY_RUNNING_OUTLINE");
      const cards = await this.roleRunner.runOutlineDryRunner({
        draft,
        template,
        repairViolations,
        signal,
        onStream: this.emitStream(run.runId),
      });

      const report = checkOutlineDryRun(cards, draft.arcPlans.slice(0, 2), template, {
        maxConsecutiveSameStage,
        motifBudget: draft.authorProfile.motifBudget,
        leadEntityIds: leadIds,
      });
      report.attempts = attempt;

      run.dryRunCards = cards;
      run.dryRunReport = report;
      this.store.saveBlueprintRun(run);

      if (report.passed) {
        return;
      }

      repairViolations = report.violations.filter((v) => v.severity === "blocker");
      if (repairViolations.length === 0) {
        repairViolations = report.violations;
      }
      if (attempt === 3) {
        throw new Error(
          `大纲预演门禁连续 3 轮未通过：${repairViolations.map((v) => v.message).join("；")}`,
        );
      }
    }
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
        onStream: this.emitStream(run.runId),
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
   * Executes `CRYSTALLIZING -> (SLOT_GATING if genesis) -> REAUDITING_CANON -> (RESOLVING_CONFLICT | PREFLIGHT_REVIEW)`.
   */
  async crystallizeAndAudit(
    runId: string,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (!run.intentDelta) {
      throw new Error(`蓝图流程 ${runId} 尚未产生 AuthorIntentDelta，请先进行引导对话。`);
    }

    // If user calls crystallizeAndAudit directly while at PROPOSING_PITCHES, auto-select recommended pitch
    if (
      run.stage === "PROPOSING_PITCHES" &&
      run.pitchOptions &&
      run.pitchOptions.length > 0
    ) {
      const rec =
        run.pitchOptions.find((p) => p.recommended) ?? run.pitchOptions[0]!;
      return await this.selectPitch(runId, rec.pitchId, undefined, signal);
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
        onStream: this.emitStream(run.runId),
      });

      const maxChaptersPerArc = this.config.genesis?.maxChaptersPerArc ?? 12;
      draft.arcPlans = sizeAndSplitArcs(draft.arcPlans, {
        maxChaptersPerArc,
      });

      run.crystallizedDraft = draft;
      this.store.saveBlueprintRun(run);

      return await this.finalizeCrystallizedDraft(run, draft, signal);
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

  private async finalizeCrystallizedDraft(
    run: BlueprintRunRecord,
    draft: CrystallizedBlueprintDraft,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    this.transitionStage(run, "CRYSTALLIZING");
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
        onStream: this.emitStream(run.runId),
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
      summary: "蓝图结晶、槽位门禁与大纲预演均已通过，等待确认落库",
      timestamp: Date.now(),
    });
    return run;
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
    if (
      run.stage !== "PREFLIGHT_REVIEW" &&
      run.stage !== "COMMITTING_BLUEPRINT"
    ) {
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
