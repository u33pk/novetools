import { randomUUID } from "node:crypto";
import type { IsolatedRoleAgentRunner } from "../agents/index.js";
import type { ContextCompiler } from "../context/index.js";
import type { TypedDecisionProvider } from "../decision/index.js";
import type {
  DreamingRunRecord,
  DreamingRunStage,
  NoveConfig,
} from "../domain/index.js";
import type { DerivedEmbeddingIndexer } from "../embedding/index.js";
import type { MemoryService } from "../memory/index.js";
import {
  estimateTokens,
  type NovelSqliteStore,
  type OutboxProjector,
  sha256Hex,
} from "../storage/index.js";
import type { EngineEventBus } from "./event-bus.js";

export class DreamingStateMachine {
  constructor(
    private readonly store: NovelSqliteStore,
    private readonly memory: MemoryService,
    private readonly contextCompiler: ContextCompiler,
    private readonly roleRunner: IsolatedRoleAgentRunner,
    private readonly outboxProjector: OutboxProjector,
    private readonly embeddingIndexer: DerivedEmbeddingIndexer,
    private readonly eventBus: EngineEventBus,
    private readonly config: NoveConfig,
    private readonly decisionProvider?: TypedDecisionProvider,
  ) {}

  private static readonly RESUMABLE_ACTIVE_STAGES = new Set<DreamingRunStage>([
    "TRIAGING_FORESHADOWING",
    "AUDITING_CHARACTER_AND_MAP",
    "RECONCILING_FACTS_AND_SCALE",
    "COMPRESSING_WIKI_AND_SUMMARIES",
    "COMMITTING",
  ]);

  private transitionStage(run: DreamingRunRecord, stage: DreamingRunStage): void {
    if (DreamingStateMachine.RESUMABLE_ACTIVE_STAGES.has(stage)) {
      run.lastActiveStage = stage;
    } else if (
      stage === "PAUSED" &&
      DreamingStateMachine.RESUMABLE_ACTIVE_STAGES.has(run.stage)
    ) {
      run.lastActiveStage = run.stage;
    }
    run.stage = stage;
    this.store.saveDreamingRun(run);
    this.eventBus.emit({
      type: "run.stage_changed",
      runKind: "dreaming",
      runId: run.runId,
      stage,
      timestamp: Date.now(),
    });
  }

  async runDreaming(
    options?: {
      triggerReason?: DreamingRunRecord["triggerReason"];
      chapterRange?: [number, number];
    },
    signal?: AbortSignal,
  ): Promise<DreamingRunRecord> {
    if (this.store.getActiveBlueprintRun()) {
      throw new Error("当前处于 BLUEPRINT_LOCKED 状态，禁止执行 Dreaming 整理。");
    }

    const latestCh = this.store.getLatestCommittedChapterNumber();
    const interval = this.config.budgets.dreamingIntervalChapters;
    const range: [number, number] = options?.chapterRange ?? [
      Math.max(1, latestCh - interval + 1),
      latestCh,
    ];

    const now = Date.now();
    const existingActive = this.store.getActiveDreamingRun();
    const run: DreamingRunRecord =
      existingActive &&
      existingActive.stage === "PAUSED" &&
      existingActive.chapterRange[0] === range[0] &&
      existingActive.chapterRange[1] === range[1]
        ? {
            ...existingActive,
            triggerReason: options?.triggerReason ?? existingActive.triggerReason,
            lastError: undefined,
            updatedAt: now,
          }
        : {
            runId: `dream_${range[0]}_${range[1]}_${now}_${randomUUID().slice(0, 6)}`,
            triggerReason: options?.triggerReason ?? "manual",
            chapterRange: range,
            stage: "CREATED",
            lastActiveStage: "TRIAGING_FORESHADOWING",
            createdAt: now,
            updatedAt: now,
          };
    this.store.saveDreamingRun(run);

    try {
      this.transitionStage(run, "TRIAGING_FORESHADOWING");
      const invariantsSection =
        this.contextCompiler.renderPinnedInvariantsSection();
      const digests = this.store.listChapterDigests(range);
      const events = this.store.listTimelineEvents(range);
      const openForeshadowing = this.store
        .listForeshadowing()
        .filter((f) => f.status === "open" || f.status === "hinted");
      const dormantAlerts = this.memory.detectDormantForeshadowing(range[1]);
      const wikiPages = this.store.listWikiPages();
      const activeEntities = this.store.listEntities({ lifecycle: "active" });

      this.transitionStage(run, "AUDITING_CHARACTER_AND_MAP");

      // S-5: Batch memory salience triage via System One for long-form (1000-ch) active/dormant separation
      let salienceHints:
        | Array<{ id: string; salience: number; keepActive: boolean }>
        | undefined;
      if (this.decisionProvider?.isEnabled()) {
        const storyTheme =
          this.store.getBookRoadmap()?.coreTheme ??
          this.store.getAuthorProfile()?.readerContract?.logline ??
          "长篇叙事";
        const candidateItems = [
          ...activeEntities
            .filter((e) => e.tier !== "protagonist")
            .slice(0, 8)
            .map((e) => ({
              id: e.id,
              kind: `entity:${e.type}/${e.tier}`,
              summary: `${e.canonicalName} (lastSeen Ch.${e.lastSeenChapter}): ${e.briefCard}`,
            })),
          ...openForeshadowing.slice(0, 4).map((f) => ({
            id: f.id,
            kind: `foreshadowing:${f.priority}`,
            summary: `${f.title} (Ch.${f.plantedChapter}): ${f.plantedSummary}`,
          })),
        ];
        if (candidateItems.length > 0) {
          const scored = await this.decisionProvider.scoreMemorySalienceBatch(
            candidateItems,
            storyTheme,
            signal,
          );
          if (scored.length > 0) {
            salienceHints = scored;
          }
        }
      }

      this.transitionStage(run, "RECONCILING_FACTS_AND_SCALE");
      this.transitionStage(run, "COMPRESSING_WIKI_AND_SUMMARIES");

      const proposal = await this.roleRunner.runDreamer({
        chapterRange: range,
        invariantsSection,
        digests,
        events,
        openForeshadowing,
        dormantAlerts,
        wikiPages,
        activeEntities,
        salienceHints,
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

      // Enforce hard per-page Wiki token caps (Layer 3 anti-bloat rule)
      const entitiesById = new Map(
        this.store.listEntities().map((e) => [e.id, e]),
      );
      for (const page of proposal.compactedWikiPages) {
        const entity = entitiesById.get(page.entityId);
        const maxTokens =
          entity?.tier === "protagonist" || entity?.tier === "major"
            ? this.config.budgets.majorWikiMaxTokens
            : this.config.budgets.minorWikiMaxTokens;
        let md = page.contentMarkdown.trim();
        while (estimateTokens(md) > maxTokens && md.length > 200) {
          md = md.slice(0, Math.floor(md.length * 0.85)).trim();
        }
        page.contentMarkdown = md;
        page.tokenEstimate = estimateTokens(md);
        page.contentHash = sha256Hex(md);
      }

      run.proposal = proposal;
      this.transitionStage(run, "COMMITTING");

      const committed = this.store.commitDreamingRun(run.runId, proposal);
      const outboxSyncedCount = this.config.workspace.autoMaterializeOutbox
        ? this.outboxProjector.flushOutbox()
        : 0;

      this.eventBus.emit({
        type: "canon.committed",
        commitKind: "dreaming",
        runId: committed.runId,
        asOfChapter: latestCh,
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
    } catch (err) {
      if (signal?.aborted) {
        this.transitionStage(run, "PAUSED");
        return run;
      }
      run.lastError = err instanceof Error ? err.message : String(err);
      if (run.stage !== "COMMITTED" && run.stage !== "ABORTED") {
        this.transitionStage(run, "PAUSED");
      } else {
        this.store.saveDreamingRun(run);
      }
      throw err;
    }
  }
}
