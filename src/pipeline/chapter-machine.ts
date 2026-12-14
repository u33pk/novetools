import { randomUUID } from "node:crypto";
import type { IsolatedRoleAgentRunner } from "../agents/index.js";
import type { ContextCompiler } from "../context/index.js";
import type {
  AuditReport,
  AuditViolation,
  ChapterDraftPayload,
  ChapterOutlineCard,
  ChapterRecord,
  ChapterRunRecord,
  ChapterRunStage,
  CharacterChoiceSimResult,
  NoveConfig,
} from "../domain/index.js";
import type { TypedDecisionProvider } from "../decision/index.js";
import type { DerivedEmbeddingIndexer } from "../embedding/index.js";
import type { MemoryService } from "../memory/index.js";
import {
  bindCardsToOutlineRegistry,
  buildSpatialGateOptions,
  checkOutlineDryRun,
  createInitialOutlineRegistry,
  evaluateTimeBudgetDrift,
  getGenreBeatTemplate,
  applyChapterCardPatches,
  hydrateAndProjectPlanningState,
  normalizeCharacterSimRequirements,
  normalizeNarrativeFocus,
  normalizeTimeTransitions,
  reconcileArcOutcome,
  reconcileVolumeOutcome,
  registerRevealTopic,
  renderPlanningTrackLedger,
  renderPlanningWorldSnapshot,
} from "../outline/index.js";
import type {
  NovelSqliteStore,
  OutboxProjector,
} from "../storage/index.js";
import {
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  sha256Hex,
} from "../storage/index.js";
import {
  createToolOutputGuardrailHook,
  createWriterReadOnlyTools,
} from "../tools/index.js";
import {
  applySafeStyleReplacements,
  detectMetaLeaks,
  ProseStyleScanner,
} from "../quality/index.js";
import { HybridStyleRenderer } from "../rendering/index.js";
import type { BlueprintStateMachine } from "./blueprint-machine.js";
import {
  evaluateOutlineCandidateSemantics,
  getStage1DeterministicRepairViolations,
  hasUndismissibleDeterministicIssues,
  normalizeCandidateSemantics,
} from "./outline-candidate-gate.js";
import { ChapterPipelineHelpers } from "./chapter-helpers.js";
import {
  getBestChapterCandidate,
  hasActionableAuditViolations,
  recordChapterCandidate,
  requiresStructuralRepair,
  restoreBestChapterCandidate,
} from "./chapter-recovery.js";
import {
  evaluateDirectorBrief,
  formatBriefGateFeedback,
  recordBriefCandidate,
  requiresBriefStructuralRepair,
  restoreBestBriefCandidate,
} from "./director-brief-gate.js";
import type { EngineEventBus } from "./event-bus.js";
import {
  computeDirectorChallengeRisk,
  DirectorChallengeCoordinator,
  shouldEscalateDirectorChallenge,
  type DirectorChallengeContext,
} from "./director-challenge.js";

function emptyUsage() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costFromProvider: false,
  };
}

function buildCooledPatternRules(
  patch: ReturnType<NovelSqliteStore["getNextArcSteeringPatch"]>,
): Array<{ regex: RegExp; diagnostic: string }> {
  if (!patch) return [];
  const families = new Set(
    (patch.tropeFingerprints ?? [])
      .filter((f) => f.kind === "morphological_family")
      .map((f) => f.pattern),
  );
  const phrases = new Set(patch.extraCooledPhrases);
  const rules: Array<{ regex: RegExp; diagnostic: string }> = [];
  if (
    families.has("死死+动词") ||
    Array.from(phrases).some((p) => p.startsWith("死死"))
  ) {
    rules.push({
      regex: /死死[\u4e00-\u9fa5]{1,5}/g,
      diagnostic:
        "命中冷却词族「死死+动词」候选：若只是重复替代具体动作而无新增叙事效果，请删除或改为该人物独有行动，禁止只换动词",
    });
  }
  if (
    families.has("指节/骨节+发白") ||
    phrases.has("指节泛白") ||
    families.has("用生理反应代替独特人物反应")
  ) {
    rules.push({
      regex: /(?:指节|骨节|手指)[^，。！？\n]{0,6}(?:发白|泛白|惨白)/g,
      diagnostic:
        "命中生理套话词族候选：若与既有紧张反应同义重复，请删除或改用人物独特选择，禁止换成喉结/冷汗继续换皮",
    });
  }
  if (
    Array.from(phrases).some((p) => p.includes("头也没抬") || p.includes("眼皮都没抬"))
  ) {
    rules.push({
      regex: /(?:头|眼皮)(?:也|都|依然|仍然)?没(?:有)?抬/g,
      diagnostic:
        "命中「头/眼皮没抬」词族候选：若只是重复人物标签，请删除，不要换成垂眼/低头继续打卡",
    });
  }
  return rules;
}

export class ChapterStateMachine {
  /** P-2: Background lookahead rolling outline promises keyed by target arcId */
  private readonly lookaheadOutlineTasks = new Map<string, Promise<void>>();
  private readonly helpers: ChapterPipelineHelpers;
  private readonly directorChallenge: DirectorChallengeCoordinator;

  constructor(
    private readonly store: NovelSqliteStore,
    private readonly memory: MemoryService,
    private readonly contextCompiler: ContextCompiler,
    private readonly roleRunner: IsolatedRoleAgentRunner,
    private readonly outboxProjector: OutboxProjector,
    private readonly embeddingIndexer: DerivedEmbeddingIndexer,
    private readonly eventBus: EngineEventBus,
    private readonly config: NoveConfig,
    private readonly blueprintMachine?: BlueprintStateMachine,
    private readonly decisionProvider?: TypedDecisionProvider,
  ) {
    this.helpers = new ChapterPipelineHelpers(store, memory);
    this.directorChallenge = new DirectorChallengeCoordinator(
      roleRunner,
      config,
      decisionProvider,
    );
  }

  private readonly styleScanner = new ProseStyleScanner();

  private static readonly RESUMABLE_ACTIVE_STAGES = new Set<ChapterRunStage>([
    "PLANNING_BEAT",
    "VALIDATING_BRIEF",
    "SELECTING_BRIEF",
    "COMPILING_CONTEXT",
    "DRAFTING",
    "RENDERING_STYLE",
    "STYLE_SCANNING",
    "STYLE_EDITING",
    "AUDITING",
    "REVISING",
    "EXTRACTING_DELTA",
    "VERIFYING_DELTA",
    "COMMITTING",
  ]);

  private assertBookReadyForChapterExecution(): void {
    if (!this.store.hasCommittedGenesis()) {
      throw new Error(
        "尚未完成开书立项 (genesis)，禁止启动单章创作。请先运行 blueprint.startRun({ mode: 'genesis' })。",
      );
    }
    const activeBp = this.store.getActiveBlueprintRun();
    if (activeBp) {
      throw new Error(
        `当前处于 BLUEPRINT_LOCKED 状态（存在未终结的蓝图变更 ${activeBp.runId}，阶段=${activeBp.stage}），禁止推进单章创作。`,
      );
    }
  }

  private transitionStage(run: ChapterRunRecord, stage: ChapterRunStage): void {
    if (ChapterStateMachine.RESUMABLE_ACTIVE_STAGES.has(stage)) {
      run.lastActiveStage = stage;
    } else if (
      stage === "PAUSED" &&
      ChapterStateMachine.RESUMABLE_ACTIVE_STAGES.has(run.stage)
    ) {
      run.lastActiveStage = run.stage;
    }
    run.stage = stage;
    this.store.saveChapterRun(run);
    this.eventBus.emit({
      type: "run.stage_changed",
      runKind: "chapter",
      runId: run.runId,
      stage,
      chapterNumber: run.chapterNumber,
      timestamp: Date.now(),
    });
  }

  private prepareChapterBrief(
    run: ChapterRunRecord,
    brief: NonNullable<ChapterRunRecord["brief"]>,
    prePlannedCard?: ChapterOutlineCard,
  ): void {
    if (run.characterChoiceSims?.length) {
      brief.characterChoiceSims = run.characterChoiceSims;
    }
    const previousChapter = this.memory.getChapter(run.chapterNumber - 1);
    if (previousChapter?.exitAnchor) {
      brief.continuityAnchor.prevExitState = previousChapter.exitAnchor;
    }
    if (prePlannedCard?.targetStoryTime && !brief.continuityAnchor.targetStoryTime) {
      brief.continuityAnchor.targetStoryTime = prePlannedCard.targetStoryTime;
    }
    this.helpers.sanitizeBriefParticipants(brief);
    if (brief.repetitionGuard?.cooledMotifLabels?.length) {
      const protectedNames = new Set([
        ...this.store.listEntities().flatMap((entity) => [entity.canonicalName, ...(entity.aliases ?? [])]),
        ...(this.memory.getAuthorProfile()?.stageCatalog ?? []).map((stage) => stage.name),
      ]);
      const names = [...protectedNames].map((name) => name.trim()).filter((name) => name.length >= 2);
      brief.repetitionGuard.cooledMotifLabels = brief.repetitionGuard.cooledMotifLabels.filter((label) => {
        const clean = label.trim();
        return clean.length > 0 && !names.some((name) => clean === name || clean.includes(name) || name.includes(clean));
      });
    }
  }

  private createBriefGateInput(run: ChapterRunRecord): DirectorChallengeContext["gateInput"] {
    const entities = this.store.listEntities();
    const activeSnapshot = this.memory.getActiveIndex(run.chapterNumber - 1);
    const aftershockDebts = Array.from(new Map([
      ...(activeSnapshot.pendingAftershockDebts ?? []),
      ...(run.brief?.pendingAftershockDebts ?? []),
    ].map((debt) => [debt.id, debt])).values());
    return {
      foreshadowing: this.store.listForeshadowing(),
      aftershockDebts,
      obligations: this.store.getNarrativeObligations(),
      canonicalDetailLocks: this.store.getCanonicalDetailLocks(),
      entityIds: new Set(entities.map((entity) => entity.id)),
      entityNames: Object.fromEntries(entities.map((entity) => [entity.id, entity.canonicalName])),
      stageIds: new Set([
        ...entities.map((entity) => entity.id),
        ...(this.memory.getAuthorProfile()?.stageCatalog ?? []).map((stage) => stage.entityId),
      ]),
      prePlannedCard: this.store.getOutlineChapterCard(run.chapterNumber),
    };
  }

  private createDirectorChallengeContext(
    run: ChapterRunRecord,
    prePlannedCard = this.store.getOutlineChapterCard(run.chapterNumber),
    signal?: AbortSignal,
  ): DirectorChallengeContext {
    return {
      directorInput: this.contextCompiler.compileDirectorInput(run.chapterNumber, {
        characterChoiceSims: run.characterChoiceSims ?? [],
      }),
      prePlannedCard,
      stageCatalog: this.memory.getAuthorProfile()?.stageCatalog,
      gateInput: this.createBriefGateInput(run),
      prepareBrief: (brief) => {
        this.prepareChapterBrief(run, brief, prePlannedCard);
        return brief;
      },
      persist: () => this.store.saveChapterRun(run),
      signal,
      onMainStream: (delta) => this.emitStreamDelta(run.runId, delta),
    };
  }

  private transitionToReplan(
    run: ChapterRunRecord,
    feedback: string,
  ): void {
    this.directorChallenge.retire(run);
    run.replanCount += 1;
    run.directorFeedback = feedback;
    run.brief = undefined;
    run.briefGateReport = undefined;
    run.compiledContext = undefined;
    run.draft = undefined;
    run.rawDraftBeforeStyleRender = undefined;
    run.styleRenderReport = undefined;
    run.styleQualityReport = undefined;
    run.styleEditRound = 0;
    run.styleReplacements = [];
    run.auditReport = undefined;
    run.memoryProposal = undefined;
    run.verificationResult = undefined;
    run.extractRepairCount = 0;
    run.lastError = undefined;
    this.transitionStage(run, "PLANNING_BEAT");
  }

  /**
   * Creates a new ChapterRun for `latestCommittedChapter + 1` (or seamlessly resumes
   * an existing PAUSED run for that same chapter) and drives it to completion
   * (or pauses cleanly on AbortSignal / runtime error / NEEDS_HUMAN gate).
   */
  async startNextChapter(
    options?: {
      volumeNumber?: number;
      arcId?: string;
    },
    signal?: AbortSignal,
  ): Promise<ChapterRunRecord> {
    this.assertBookReadyForChapterExecution();

    const nextChapterNumber = this.store.getLatestCommittedChapterNumber() + 1;
    const activeRun = this.store.getActiveChapterRun();
    if (activeRun) {
      if (
        activeRun.stage === "PAUSED" &&
        activeRun.chapterNumber === nextChapterNumber
      ) {
        return await this.resumeRun(activeRun.runId, signal);
      }
      if (activeRun.stage !== "PAUSED") {
        throw new Error(
          `存在未完成的第 ${activeRun.chapterNumber} 章流程 (${activeRun.runId}, stage=${activeRun.stage})，请先续跑、处理人工门禁或取消该流程。`,
        );
      }
    }

    const activeIndex = this.memory.getActiveIndex(nextChapterNumber - 1);
    const now = Date.now();

    const run: ChapterRunRecord = {
      runId: `ch_${nextChapterNumber}_${now}_${randomUUID().slice(0, 6)}`,
      chapterNumber: nextChapterNumber,
      volumeNumber: options?.volumeNumber ?? activeIndex.currentVolume,
      arcId: options?.arcId ?? activeIndex.currentArcId,
      stage: "CREATED",
      lastActiveStage: "PLANNING_BEAT",
      revisionCount: 0,
      replanCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    this.store.saveChapterRun(run);
    return await this.driveRunLoop(run, signal);
  }

  /**
   * Resumes a PAUSED chapter run from its last saved stage checkpoint.
   * Rejects if the run was invalidated as SUPERSEDED_BY_AMENDMENT.
   */
  async resumeRun(
    runId: string,
    signal?: AbortSignal,
  ): Promise<ChapterRunRecord> {
    this.assertBookReadyForChapterExecution();
    const run = this.requireRun(runId);

    if (run.stage === "SUPERSEDED_BY_AMENDMENT") {
      throw new Error(
        `单章流程 ${runId} 已因蓝图变更作废 (SUPERSEDED_BY_AMENDMENT)，请调用 runNextChapter 基于新设定重新规划。`,
      );
    }
    if (run.stage === "COMMITTED" || run.stage === "ABORTED") {
      return run;
    }

    // Determine exact checkpoint stage to resume from
    if (run.stage === "PAUSED") {
      run.lastError = undefined;
      if (
        run.lastActiveStage &&
        ChapterStateMachine.RESUMABLE_ACTIVE_STAGES.has(run.lastActiveStage)
      ) {
        run.stage = run.lastActiveStage;
      } else if (!run.brief) {
        run.stage = "PLANNING_BEAT";
      } else if (!run.compiledContext) {
        run.stage = "COMPILING_CONTEXT";
      } else if (!run.draft) {
        run.stage = "DRAFTING";
      } else if (
        this.config.styleRenderer &&
        this.config.styleRenderer.mode !== "off" &&
        !run.styleRenderReport
      ) {
        run.stage = "RENDERING_STYLE";
      } else if (!run.styleQualityReport) {
        run.stage = "STYLE_SCANNING";
      } else if (
        run.styleQualityReport.aiToneScore > 28 &&
        run.styleQualityReport.offendingSpans.length > 0 &&
        (run.styleEditRound ?? 0) < 2 &&
        !run.auditReport
      ) {
        run.stage = "STYLE_EDITING";
      } else if (!run.auditReport || run.auditReport.verdict !== "PASS") {
        run.stage = "AUDITING";
      } else if (!run.memoryProposal) {
        run.stage = "EXTRACTING_DELTA";
      } else if (!run.verificationResult?.passed) {
        run.stage = "VERIFYING_DELTA";
      } else {
        run.stage = "COMMITTING";
      }
      this.store.saveChapterRun(run);
      if (run.directorChallenge?.status === "active") {
        await this.directorChallenge.retryFailedCandidates(
          run,
          this.createDirectorChallengeContext(run, undefined, signal),
        );
        if (run.directorChallenge.candidates.some((candidate) =>
          ["pending", "generated", "gate_failed", "repairing"].includes(candidate.status)
        )) {
          run.stage = "VALIDATING_BRIEF";
          this.store.saveChapterRun(run);
        }
      }
    }

    return await this.driveRunLoop(run, signal);
  }

  /**
   * Core deterministic finite state machine loop for a chapter run.
   */
  private async driveRunLoop(
    run: ChapterRunRecord,
    signal?: AbortSignal,
  ): Promise<ChapterRunRecord> {
    let extractorFeedbackFromVerifier: string | undefined;
    const exploredSamplesInRun = new Set<string>();

    try {
      while (true) {
        signal?.throwIfAborted();
        this.assertBookReadyForChapterExecution();

        switch (run.stage) {
          case "CREATED":
          case "PLANNING_BEAT": {
            this.transitionStage(run, "PLANNING_BEAT");
            const prevChNum = run.chapterNumber - 1;
            const initialActiveSnap = this.memory.getActiveIndex(prevChNum);

            // v8 (Plan A): Enforce fractal volume/arc boundaries before single-chapter planning
            if (initialActiveSnap.needsVolumeReconciliation) {
              this.enterNeedsHumanGate(
                run,
                `第 ${run.chapterNumber} 章已跨出当前卷边界，但上卷 Delta、里程碑、退出谓词或时间预算尚未通过卷级对账；请先完成卷内收束或进入蓝图重审，禁止直接换卷。`,
              );
              return run;
            }
            if (initialActiveSnap.needsNextVolumeGenesis) {
              this.enterNeedsHumanGate(
                run,
                `第 ${run.chapterNumber} 章已跨出当前已规划卷边界，请先执行卷末 Dreaming 并调用 blueprint.startNextVolumeGenesis 开启下一卷分形立项。`,
              );
              return run;
            }
            if (initialActiveSnap.needsArcPlanning && this.blueprintMachine) {
              try {
                await this.blueprintMachine.planNextArcInVolume(
                  {
                    volumeNumber: initialActiveSnap.currentVolume,
                    triggerSource: "arc_boundary",
                  },
                  signal,
                );
              } catch (err) {
                if (signal?.aborted) throw err;
                const msg = err instanceof Error ? err.message : String(err);
                this.enterNeedsHumanGate(
                  run,
                  `第 ${run.chapterNumber} 章自动卷内滚幕规划 (ArcPlanner) 未通过门禁，禁止无纲裸奔：${msg}`,
                );
                return run;
              }
            }

            try {
              await this.ensureRollingOutlineCard(run.chapterNumber, signal, run.runId);
            } catch (err) {
              if (signal?.aborted) throw err;
              const msg = err instanceof Error ? err.message : String(err);
              this.enterNeedsHumanGate(
                run,
                `第 ${run.chapterNumber} 章滚动大纲预演门禁未通过，禁止带病进入 Director：${msg}`,
              );
              return run;
            }

            const prePlannedCard = this.store.getOutlineChapterCard(
              run.chapterNumber,
            );
            const prevChForGuard =
              prevChNum > 0 ? this.memory.getChapter(prevChNum) : undefined;
            const activeSnapshot = this.memory.getActiveIndex(prevChNum);

            // P2: Isolated single-round CharacterChoiceSimulation at key decision points (<=2 core characters)
            const characterChoiceSims =
              run.characterChoiceSims && run.characterChoiceSims.length > 0
                ? run.characterChoiceSims
                : await this.runKeyDecisionCharacterSims({
                    targetChapterNumber: run.chapterNumber,
                    prePlannedCard,
                    pendingAftershockDebts: activeSnapshot.pendingAftershockDebts ?? [],
                    prevChapter: prevChForGuard,
                    runId: run.runId,
                    signal,
                  });
            if (characterChoiceSims.length > 0) {
              run.characterChoiceSims = characterChoiceSims;
              this.store.saveChapterRun(run);
            }

            const directorInput = this.contextCompiler.compileDirectorInput(
              run.chapterNumber,
              { characterChoiceSims },
            );
            const hostRepetitionGuard = directorInput.repetitionGuard;
            if (run.directorChallenge?.status === "active") {
              this.transitionStage(run, "VALIDATING_BRIEF");
              break;
            }
            const challengeRisk = computeDirectorChallengeRisk({
              prePlannedCard,
              pendingAftershockDebts: activeSnapshot.pendingAftershockDebts ?? [],
              isolatedGroupCount: activeSnapshot.isolatedGroups?.length ?? 0,
            });
            if (this.config.directorChallenge?.enabled && challengeRisk.triggered && !run.directorChallenge) {
              await this.directorChallenge.initializePair(
                run,
                challengeRisk,
                this.createDirectorChallengeContext(run, prePlannedCard, signal),
              );
              run.directorFeedback = undefined;
              if (run.brief) {
                run.volumeNumber = run.brief.chapterTarget.volumeNumber;
                run.arcId = run.brief.chapterTarget.arcId;
              }
              this.transitionStage(run, "VALIDATING_BRIEF");
              break;
            }
            run.directorModelCalls = (run.directorModelCalls ?? 0) + 1;
            const directorStartedAt = Date.now();
            let brief;
            try {
              brief = await this.roleRunner.runDirector({
                targetChapterNumber: run.chapterNumber,
                invariantsSection: directorInput.invariantsSection,
                activeIndexSection: directorInput.activeIndexSection,
                userPrompt: directorInput.userPrompt,
                hostRepetitionGuard,
                prePlannedCard,
                rejectionFeedback: run.directorFeedback,
                previousBrief: run.brief,
                signal,
                onStream: (delta) => this.emitStreamDelta(run.runId, delta),
                onUsage: (usage) => {
                  const target = run.directorUsage ??= emptyUsage();
                  target.inputTokens += usage.input;
                  target.outputTokens += usage.output;
                  target.cacheReadTokens += usage.cacheRead;
                  target.cacheWriteTokens += usage.cacheWrite;
                  target.totalTokens += usage.totalTokens;
                  target.costUsd += usage.cost.total;
                  target.costFromProvider ||= usage.cost.totalFromProvider === true;
                },
              });
            } finally {
              run.directorLatencyMs = (run.directorLatencyMs ?? 0) + Date.now() - directorStartedAt;
              this.store.saveChapterRun(run);
            }
            run.directorFeedback = undefined;

            this.prepareChapterBrief(run, brief, prePlannedCard);

            run.brief = brief;
            run.volumeNumber = brief.chapterTarget.volumeNumber;
            run.arcId = brief.chapterTarget.arcId;
            this.transitionStage(run, "VALIDATING_BRIEF");
            break;
          }

          case "VALIDATING_BRIEF": {
            if (run.directorChallenge?.status === "active") {
              await this.directorChallenge.validateCandidates(
                run,
                this.createDirectorChallengeContext(run, undefined, signal),
              );
              this.transitionStage(run, "SELECTING_BRIEF");
              break;
            }
            if (!run.brief) {
              this.transitionStage(run, "PLANNING_BEAT");
              break;
            }
            const report = await evaluateDirectorBrief(
              {
                ...this.createBriefGateInput(run),
                brief: run.brief,
              },
              this.decisionProvider,
              signal,
            );
            run.briefGateReport = report;
            recordBriefCandidate(run, report);
            this.store.saveChapterRun(run);

            if (report.passed) {
              this.transitionStage(run, "COMPILING_CONTEXT");
              break;
            }

            if (
              this.config.directorChallenge?.enabled &&
              !run.directorChallenge &&
              shouldEscalateDirectorChallenge(report, run.briefRepairCount ?? 0)
            ) {
              const activeSnapshot = this.memory.getActiveIndex(run.chapterNumber - 1);
              const risk = computeDirectorChallengeRisk({
                prePlannedCard: this.store.getOutlineChapterCard(run.chapterNumber),
                pendingAftershockDebts: activeSnapshot.pendingAftershockDebts ?? [],
                isolatedGroupCount: activeSnapshot.isolatedGroups?.length ?? 0,
              });
              await this.directorChallenge.initializeFromMain(
                run,
                risk,
                this.createDirectorChallengeContext(run, undefined, signal),
              );
              break;
            }

            const feedback = formatBriefGateFeedback(report);
            if ((run.briefRepairCount ?? 0) < 2) {
              run.briefRepairCount = (run.briefRepairCount ?? 0) + 1;
              run.directorFeedback = `分镜门禁未通过，请仅修复以下字段，保留其余有效场景：\n${feedback}`;
              this.transitionStage(run, "PLANNING_BEAT");
              break;
            }
            if (
              requiresBriefStructuralRepair(report) &&
              run.replanCount < this.config.budgets.maxReplansPerChapter
            ) {
              this.transitionToReplan(
                run,
                `分镜门禁在定向修复后仍存在结构问题，请仅重排相关场景：\n${feedback}`,
              );
              break;
            }
            this.enterNeedsHumanGate(
              run,
              `第 ${run.chapterNumber} 章分镜门禁未通过，已停止在 Writer 之前：${feedback}`,
            );
            return run;
          }

          case "SELECTING_BRIEF": {
            if (run.directorChallenge?.status === "active" && run.directorChallenge.candidates.some((candidate) =>
              ["pending", "generated", "gate_failed", "repairing"].includes(candidate.status)
            )) {
              this.transitionStage(run, "VALIDATING_BRIEF");
              break;
            }
            if (run.directorChallenge?.status === "selected") {
              this.transitionStage(run, "COMPILING_CONTEXT");
              break;
            }
            if (run.directorChallenge?.status === "active") {
              const selection = await this.directorChallenge.selectCandidate(
                run,
                this.createDirectorChallengeContext(run, undefined, signal),
              );
              if (selection.decision === "REPAIR_SELECTED") {
                this.transitionStage(run, "VALIDATING_BRIEF");
              } else if (selection.winnerCandidateId) {
                if (run.brief) {
                  run.volumeNumber = run.brief.chapterTarget.volumeNumber;
                  run.arcId = run.brief.chapterTarget.arcId;
                }
                this.transitionStage(run, "COMPILING_CONTEXT");
              } else {
                this.enterNeedsHumanGate(
                  run,
                  `第 ${run.chapterNumber} 章双 Director 候选均未通过验收：${selection.reason}${selection.evidence.length ? `；${selection.evidence.join("；")}` : ""}`,
                );
                return run;
              }
              break;
            }
            if (run.briefGateReport?.passed) {
              this.transitionStage(run, "COMPILING_CONTEXT");
            } else {
              this.transitionStage(run, "PLANNING_BEAT");
            }
            break;
          }

          case "COMPILING_CONTEXT": {
            if (run.directorChallenge?.status === "active") {
              this.transitionStage(run, "VALIDATING_BRIEF");
              break;
            }
            if (!run.brief) {
              this.transitionStage(run, "PLANNING_BEAT");
              break;
            }
            run.compiledContext = this.contextCompiler.compileWriterContext(
              run.brief,
            );
            this.transitionStage(
              run,
              "DRAFTING",
            );
            break;
          }

          case "DRAFTING":
          case "REVISING": {
            if (!run.brief || !run.compiledContext) {
              this.transitionStage(run, "COMPILING_CONTEXT");
              break;
            }

            if (run.stage === "REVISING") {
              if (!run.auditReport || !run.draft) {
                this.transitionStage(run, "PLANNING_BEAT");
                break;
              }
              const sceneRepair = await this.roleRunner.runLocalizedSceneRepair({
                chapterNumber: run.chapterNumber,
                chapterTitle: run.draft.title,
                chapterContent: run.draft.content,
                brief: run.brief,
                audit: run.auditReport,
                signal,
                onStream: (delta) => this.emitStreamDelta(run.runId, delta),
              });
              if (sceneRepair.replacements.length > 0) {
                const protectedEntityNames = this.store
                  .listEntities()
                  .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])]);
                const characterNames = this.store
                  .listEntities()
                  .filter((e) => e.type === "character")
                  .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])]);
                const safe = applySafeStyleReplacements(
                  run.draft.content,
                  sceneRepair.replacements,
                  protectedEntityNames,
                  {
                    characterNames,
                    cooledPhrasePatterns: buildCooledPatternRules(
                      this.store.getNextArcSteeringPatch(),
                    ).map((r) => r.regex),
                    maxExpansionRatio: 1.8,
                  },
                );
                if (safe.applied.length > 0) {
                  run.draft = {
                    ...run.draft,
                    content: safe.content,
                    wordCount: safe.content.length,
                  };
                  run.styleReplacements = safe.applied;
                  run.memoryProposal = undefined;
                  run.styleEditRound = 0;
                  this.transitionStage(run, "STYLE_SCANNING");
                  break;
                }
              }

              const repairFeedback = `局部场景修复无法安全完成，请仅针对以下问题重排该场景，不得整章换皮重写：${run.auditReport.summary}\n${run.auditReport.violations
                .map((v) => `- [${v.category}/${v.severity}/${v.repairScope ?? "single_scene"}] ${v.description} -> ${v.fixInstruction}`)
                .join("\n")}`;
              const canReplanFailedScene =
                (requiresStructuralRepair(run) ||
                  hasActionableAuditViolations(run.auditReport)) &&
                run.replanCount < this.config.budgets.maxReplansPerChapter;
              if (canReplanFailedScene) {
                this.transitionToReplan(run, repairFeedback);
                break;
              }
              this.enterNeedsHumanGate(
                run,
                `第 ${run.chapterNumber} 章局部场景修复未通过，已保留最佳候选并停止自动重排：${run.auditReport.summary}`,
              );
              return run;
            }

            let submittedDraft: ChapterDraftPayload | undefined;
            const tools = createWriterReadOnlyTools({
              memory: this.memory,
              asOfChapter: run.chapterNumber - 1,
              maxChars: this.config.budgets.toolResultMaxChars,
              onDraftSubmitted: (d) => {
                submittedDraft = d;
              },
              onSampleExplored: (ref) => {
                exploredSamplesInRun.add(ref);
              },
            });

            const afterToolCall = createToolOutputGuardrailHook(
              this.config.budgets.toolResultMaxChars,
            );

            const draft = await this.roleRunner.runWriter({
              compiledContext: run.compiledContext,
              brief: run.brief,
              tools,
              afterToolCall,
              getSubmittedDraft: () => submittedDraft,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });

            run.draft = draft;
            run.rawDraftBeforeStyleRender = draft.content;
            run.styleRenderReport = undefined;
            run.styleEditRound = 0;
            if (
              this.config.styleRenderer &&
              this.config.styleRenderer.mode !== "off"
            ) {
              this.transitionStage(run, "RENDERING_STYLE");
            } else {
              this.transitionStage(run, "STYLE_SCANNING");
            }
            break;
          }

          case "RENDERING_STYLE": {
            if (!run.draft) {
              this.transitionStage(run, "DRAFTING");
              break;
            }
            if (
              !this.config.styleRenderer ||
              this.config.styleRenderer.mode === "off"
            ) {
              this.transitionStage(run, "STYLE_SCANNING");
              break;
            }

            const sourceContent =
              run.rawDraftBeforeStyleRender ?? run.draft.content;
            if (!run.rawDraftBeforeStyleRender) {
              run.rawDraftBeforeStyleRender = sourceContent;
            }

            const knownEntities = Array.from(
              new Set([
                ...this.store
                  .listEntities()
                  .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])]),
                ...(this.memory.getAuthorProfile()?.stageCatalog ?? []).map(
                  (s) => s.name,
                ),
              ]),
            ).filter((n) => Boolean(n && n.trim().length >= 2));

            const renderer = new HybridStyleRenderer({
              config: this.config.styleRenderer,
              roleRunner: this.roleRunner,
              decisionProvider: this.decisionProvider,
              onSegmentProgress: (ev) => {
                this.emitStreamDelta(run.runId, {
                  role: "styleEditor",
                  deltaType: "text",
                  textDelta: `[RENDERING_STYLE ${ev.index + 1}/${ev.total} ${ev.segmentId} ${ev.phase}] ${ev.detail ?? ""}\n`,
                });
              },
            });

            const renderRes = await renderer.renderChapterDraft({
              draft: {
                ...run.draft,
                content: sourceContent,
                wordCount: sourceContent.length,
              },
              brief: run.brief,
              knownEntities,
              signal,
            });

            run.draft = {
              ...run.draft,
              content: renderRes.renderedContent,
              wordCount: renderRes.renderedContent.length,
            };
            run.styleRenderReport = renderRes.report;
            run.styleEditRound = 0;
            this.transitionStage(run, "STYLE_SCANNING");
            break;
          }

          case "STYLE_SCANNING": {
            if (!run.draft) {
              this.transitionStage(run, "DRAFTING");
              break;
            }

            const customCliches = this.memory.getConstitution()?.taboos ?? [];
            const steeringPatch = this.store.getNextArcSteeringPatch();
            const steeringCooled = steeringPatch?.extraCooledPhrases ?? [];
            const cooledMotifs = Array.from(
              new Set([
                ...(run.brief?.repetitionGuard?.cooledMotifLabels ?? []),
                ...steeringCooled,
              ]),
            );
            const protectedEntityNames = Array.from(
              new Set([
                ...this.store
                  .listEntities()
                  .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])]),
                ...(this.memory.getAuthorProfile()?.stageCatalog ?? []).map(
                  (s) => s.name,
                ),
              ]),
            ).filter((n) => Boolean(n && n.trim().length >= 2));
            const recentOpenings = this.store
              .getRecentChapters(2, run.chapterNumber - 1)
              .map((c) => {
                const firstBody = c.content
                  .split(/\n+/)
                  .map((p) => p.trim())
                  .find((p) => p.length > 0 && !p.startsWith("#") && !/^第.+章/.test(p));
                return firstBody ?? "";
              })
              .filter(Boolean);
            const qualityReport = this.styleScanner.scan(run.draft.content, {
              customCliches,
              cooledMotifs,
              cooledPatternRules: buildCooledPatternRules(steeringPatch),
              protectedEntityNames,
              targetGenre:
                this.memory.getConstitution()?.styleGuide.join(" ") ?? "",
              expectedOpeningMode: run.brief?.continuityAnchor?.openingMode,
              expectedEndingMode: run.brief?.continuityAnchor?.endingMode,
              pacingRole: run.brief?.chapterTarget?.pacingRole,
              targetWordRange: run.brief?.chapterTarget?.targetWordRange,
              recentOpeningSnippets: recentOpenings,
            });

            // System One semantic prose gate (e.g. jev-1.14): catches robotic jargon,
            // exposition lectures, and world-medium drift that regex cannot distinguish.
            if (this.decisionProvider?.isEnabled()) {
              const worldMediumAnchor =
                this.memory.getAuthorProfile()?.readerContract?.worldMediumAnchor;
              const semRes = await this.decisionProvider.scanProseParagraphsSemantically(
                run.draft.content,
                {
                  worldMediumAnchor,
                  maxChunks: 8,
                  tropeLedgerSummary:
                    this.store.getTropeFingerprintLedger()?.compactSummary,
                  readerInferenceGuidance: JSON.stringify(
                    run.brief?.beats.scenes.map((s) => ({
                      sceneIndex: s.sceneIndex,
                      descriptionPlan: s.descriptionPlan,
                    })) ?? [],
                  ).slice(0, 1200),
                },
                signal,
              );
              if (semRes) {
                const existingStarts = new Set(
                  qualityReport.offendingSpans.map((s) => s.start),
                );
                for (const sp of semRes.spans) {
                  if (!existingStarts.has(sp.start)) {
                    qualityReport.offendingSpans.push(sp);
                    existingStarts.add(sp.start);
                  }
                }
                if (semRes.auditorHints.length > 0) {
                  qualityReport.semanticAuditorHints = semRes.auditorHints;
                }
                if (semRes.avgNaturalnessScore !== undefined) {
                  qualityReport.semanticNaturalnessScore =
                    semRes.avgNaturalnessScore;
                }
                if (semRes.pacingSequence && semRes.pacingSequence.length > 0) {
                  qualityReport.scenePacingSequence = semRes.pacingSequence;
                }
                if (semRes.stagnantBickeringAlert) {
                  qualityReport.stagnantBickeringAlert =
                    semRes.stagnantBickeringAlert;
                }
              }
            }

            run.styleQualityReport = qualityReport;
            if (run.initialAiToneScore === undefined) {
              run.initialAiToneScore = qualityReport.aiToneScore;
            }

            const renderedByHybridStyle = Boolean(run.styleRenderReport);
            const maxStyleRounds = renderedByHybridStyle ? 1 : 2;
            const currentRound = run.styleEditRound ?? 0;
            const hasBlockerSpan = qualityReport.offendingSpans.some(
              (s) => s.severity === "blocker",
            );
            const hasMajorOrBlockerSpan = qualityReport.offendingSpans.some(
              (s) => s.severity === "blocker" || s.severity === "major",
            );

            // docs/19 §2 Stage D: never let generic LLM StyleEditor wash out or shrink
            // HybridStyleRenderer 14B-seeded prose unless a true blocker (e.g. meta_leak)
            // or severe AI-slop breakthrough (>32) is detected.
            const shouldRunStyleEditing = renderedByHybridStyle
              ? qualityReport.offendingSpans.length > 0 &&
                (hasBlockerSpan || qualityReport.aiToneScore > 32) &&
                currentRound < maxStyleRounds
              : qualityReport.offendingSpans.length > 0 &&
                (qualityReport.aiToneScore > 15 || hasMajorOrBlockerSpan) &&
                currentRound < maxStyleRounds;

            if (shouldRunStyleEditing) {
              this.transitionStage(run, "STYLE_EDITING");
              break;
            }

            this.transitionStage(run, "AUDITING");
            break;
          }

          case "STYLE_EDITING": {
            if (!run.draft || !run.styleQualityReport) {
              this.transitionStage(run, "STYLE_SCANNING");
              break;
            }

            const proposal = await this.roleRunner.runStyleEditor({
              draft: run.draft,
              report: run.styleQualityReport,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });
            run.styleEditRound = (run.styleEditRound ?? 0) + 1;

            const protectedEntityNames = this.store
              .listEntities()
              .filter((e) => e.type === "character")
              .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])])
              .filter((n) => n && n.trim().length >= 2);
            const patchResult = applySafeStyleReplacements(
              run.draft.content,
              proposal.replacements,
              protectedEntityNames,
            );
            const revisedContent = patchResult.content;
            run.styleReplacements = [
              ...(run.styleReplacements ?? []),
              ...patchResult.applied,
            ];

            run.draft = {
              ...run.draft,
              content: revisedContent,
              wordCount: revisedContent.length,
            };

            this.transitionStage(run, "STYLE_SCANNING");
            break;
          }

          case "AUDITING": {
            if (!run.brief || !run.draft) {
              this.transitionStage(run, "DRAFTING");
              break;
            }
            const invariantsSection =
              this.contextCompiler.renderPinnedInvariantsSection();
            const activeIndexRendered =
              this.contextCompiler.renderActiveIndexSection(
                run.chapterNumber - 1,
              );
            const activeIndexSection = activeIndexRendered.text;
            const activeIndexSnap = activeIndexRendered.snapshot;
            const prevCh =
              run.chapterNumber > 1
                ? this.memory.getChapter(run.chapterNumber - 1)
                : undefined;
            const prevChapterTail = prevCh
              ? prevCh.content.slice(-700).trim()
              : undefined;
            const participatingEntitiesSummary = this.helpers.summarizeParticipatingEntities(
              run.brief.beats.scenes.flatMap((s) => s.participantIds),
              run.chapterNumber - 1,
            );

            let systemOneConsistencyAlerts: string[] | undefined;
            let semNeedsHighAudit = false;
            if (this.decisionProvider?.isEnabled()) {
              const protectedNames = (
                run.brief.protectedSurvivalEntities ?? []
              ).map((p) => p.name);
              const deceasedNames = (
                activeIndexSnap.deceasedOrEliminatedEntities ?? []
              ).map((d) => d.canonicalName);
              const isolatedGroupSummaries = (
                activeIndexSnap.isolatedGroups ?? []
              ).map(
                (g) =>
                  `[${g.groupId}] (${g.barrier}): ${g.memberNames.join("、")}`,
              );
              const confirmedReveals = (
                activeIndexSnap.confirmedReveals ?? []
              ).map((r) => `Ch.${r.confirmedChapter} ${r.title}: ${r.semanticSummary}`);
              const recentResolvedProblems =
                activeIndexSnap.recentResolvedProblems ?? [];

              const semCheck =
                await this.decisionProvider.checkChapterConsistencySemantically(
                  run.draft.content,
                  {
                    chapterNumber: run.chapterNumber,
                    protectedNames,
                    deceasedNames,
                    isolatedGroupSummaries,
                    confirmedReveals,
                    recentResolvedProblems,
                  },
                  signal,
                );
              if (semCheck) {
                semNeedsHighAudit = semCheck.needsHighTierAudit;
                if (semCheck.alerts.length > 0) {
                  systemOneConsistencyAlerts = semCheck.alerts;
                }
              }
            }

            // P-4 / S-3: Route clean non-climax chapters to medium-tier Auditor; escalate to high-tier on flags/climaxes/revisions
            const isCriticalAuditChapter =
              run.revisionCount > 0 ||
              run.replanCount > 0 ||
              run.brief.chapterTarget.pacingRole === "climax_cluster" ||
              (run.brief.emotionTarget?.intensity ?? 3) >= 5 ||
              run.brief.foreshadowingDirectives.mustPayOff.length > 0 ||
              (run.styleQualityReport?.aiToneScore ?? 0) > 25 ||
              (run.styleQualityReport?.semanticAuditorHints?.length ?? 0) > 0 ||
              semNeedsHighAudit ||
              !this.decisionProvider?.isEnabled();
            const auditTier: "medium" | "high" = isCriticalAuditChapter
              ? "high"
              : "medium";

            // P-1: Speculatively run EXTRACTING_DELTA in parallel with AUDITING (saves ~34s on the ~75% first-pass chapters)
            const scopedEntitiesSummary = this.helpers.buildScopedExtractorEntitiesSummary(
              run.brief,
              run.draft.content,
              run.volumeNumber,
            );
            const activeForeshadowingSummaryForSpec = this.store
              .listForeshadowing()
              .filter((f) => f.status === "open" || f.status === "hinted")
              .slice(0, 16)
              .map((f) => `[${f.id}] ${f.title} (${f.status}): ${f.plantedSummary}`)
              .join("\n");

            const auditSkillGuidance = this.contextCompiler.compileGenreSkillSlice(
              "audit",
              {
                volumeNumber: run.volumeNumber,
                maxTotalTokens: 420,
              },
            ).text;

            const auditPromise = this.roleRunner.runAuditor({
              invariantsSection,
              activeIndexSection,
              prevChapterTail,
              styleQualityReport: run.styleQualityReport,
              systemOneConsistencyAlerts,
              canonicalDetailLocks: this.store
                .getCanonicalDetailLocks()
                .filter((lock) =>
                  JSON.stringify(run.brief).includes(lock.subjectName),
                ),
              auditTier,
              brief: run.brief,
              draft: run.draft,
              participatingEntitiesSummary,
              auditSkillGuidance: auditSkillGuidance || undefined,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });

            const speculativeExtractPromise = this.roleRunner
              .runExtractor({
                brief: run.brief,
                draft: run.draft,
                existingEntitiesSummary: scopedEntitiesSummary,
                facetRegistry: this.store.getFacetRegistry(),
                activeForeshadowingSummary: activeForeshadowingSummaryForSpec,
                signal,
              })
              .catch(() => null);

            const [auditReport, speculativeProposal] = await Promise.all([
              auditPromise,
              speculativeExtractPromise,
            ]);

            run.auditReport = auditReport;
            recordChapterCandidate(run);
            this.store.saveChapterRun(run);

            const hasActionableHardViolations =
              hasActionableAuditViolations(auditReport);

            // Never silently pass when verdict !== "PASS" (prevents non-standard severities from slipping through)
            if (auditReport.verdict === "PASS" && !hasActionableHardViolations) {
              if (speculativeProposal) {
                this.helpers.finalizeExtractedProposal(
                  speculativeProposal,
                  run.brief,
                  run.chapterNumber,
                  exploredSamplesInRun,
                );
                run.memoryProposal = speculativeProposal;
                this.transitionStage(run, "VERIFYING_DELTA");
                break;
              }
              this.transitionStage(run, "EXTRACTING_DELTA");
              break;
            }

            const rejectionFeedback = `${auditReport.summary}\n${auditReport.violations
              .map((v) => `- [${v.category}/${v.severity}/${v.repairScope ?? "single_scene"}] ${v.description} -> ${v.fixInstruction}`)
              .join("\n")}`;
            const structuralRepairRequired = requiresStructuralRepair(run);
            const canReplan =
              run.replanCount < this.config.budgets.maxReplansPerChapter;

            if (structuralRepairRequired && canReplan) {
              this.transitionToReplan(run, rejectionFeedback);
              break;
            }

            if (
              !structuralRepairRequired &&
              auditReport.verdict !== "REJECT_STRUCTURAL" &&
              run.revisionCount < this.config.budgets.maxRevisionsPerChapter
            ) {
              run.revisionCount += 1;
              this.transitionStage(run, "REVISING");
              break;
            }

            if (
              !structuralRepairRequired &&
              hasActionableHardViolations &&
              canReplan
            ) {
              this.transitionToReplan(run, rejectionFeedback);
              break;
            }

            this.enterNeedsHumanGate(
              run,
              `第 ${run.chapterNumber} 章已达到累计自动修复预算或不宜继续自动重排 (revisions=${run.revisionCount}, replans=${run.replanCount})：${auditReport.summary}`,
            );
            return run;
          }

          case "EXTRACTING_DELTA": {
            if (!run.brief || !run.draft) {
              this.transitionStage(run, "AUDITING");
              break;
            }
            const existingEntitiesSummary = this.helpers.buildScopedExtractorEntitiesSummary(
              run.brief,
              run.draft.content,
              run.volumeNumber,
            );
            const activeForeshadowingSummary = this.store
              .listForeshadowing()
              .filter((f) => f.status === "open" || f.status === "hinted")
              .slice(0, 16)
              .map((f) => `[${f.id}] ${f.title} (${f.status}): ${f.plantedSummary}`)
              .join("\n");

            const verifierFeedback = extractorFeedbackFromVerifier;
            extractorFeedbackFromVerifier = undefined;

            const proposal = await this.roleRunner.runExtractor({
              brief: run.brief,
              draft: run.draft,
              existingEntitiesSummary,
              facetRegistry: this.store.getFacetRegistry(),
              activeForeshadowingSummary,
              verifierFeedback,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });

            this.helpers.finalizeExtractedProposal(
              proposal,
              run.brief,
              run.chapterNumber,
              exploredSamplesInRun,
            );
            run.memoryProposal = proposal;
            this.transitionStage(run, "VERIFYING_DELTA");
            break;
          }

          case "VERIFYING_DELTA": {
            if (!run.memoryProposal) {
              this.transitionStage(run, "EXTRACTING_DELTA");
              break;
            }
            const verification = this.memory.verifier.verifyChapterProposal(
              run.chapterNumber,
              run.volumeNumber,
              run.memoryProposal,
              run.brief,
            );
            run.verificationResult = verification;
            this.store.saveChapterRun(run);

            if (verification.passed) {
              this.transitionStage(run, "COMMITTING");
              break;
            }

            // Distinguish Extractor bookkeeping/step-mismatch issues from real prose/canon violations:
            // if the draft already passed Auditing and issues are purely extraction/bookkeeping-level,
            // give Extractor up to 2 targeted self-repair attempts before ever touching the approved prose.
            const extractOnlyCodes = new Set([
              "FACET_STEP_OVERFLOW",
              "FACET_STEP_TOO_SOON",
              "FACET_TYPE_INVALID",
              "FACET_MISSING_CAUSAL_EVENT",
              "MISSING_EVIDENCE_QUOTE",
              "UNKNOWN_ENTITY",
              "DELTA_MISSED",
              "INVALID_EXISTS_STATUS_ENUM",
              "HOUR_CLOCK_MISSING_MINUTES",
              "ISOLATED_GROUP_BREACH",
            ]);
            const isExtractOnlyFailure =
              verification.issues.length > 0 &&
              verification.issues.every((iss) => extractOnlyCodes.has(iss.code));

            if (
              isExtractOnlyFailure &&
              run.auditReport?.verdict === "PASS" &&
              (run.extractRepairCount ?? 0) < 2
            ) {
              run.extractRepairCount = (run.extractRepairCount ?? 0) + 1;
              const subjectIds = Array.from(
                new Set(
                  verification.issues
                    .map((i) => i.subjectId)
                    .filter((id): id is string => Boolean(id)),
                ),
              );
              const currentFactsNote =
                subjectIds.length > 0
                  ? this.helpers.summarizeParticipatingEntities(
                      subjectIds,
                      run.chapterNumber - 1,
                    )
                  : "";
              extractorFeedbackFromVerifier = [
                `第 ${run.extractRepairCount} 次抽取修正要求：本章正文已通过审校，请仅修正记忆抽取映射（勿虚构引用）：`,
                ...verification.issues.map((i) => `- [${i.code}] ${i.message}`),
                ...(currentFactsNote
                  ? ["涉事实体当前库内生效状态：", currentFactsNote]
                  : []),
              ].join("\n");
              run.memoryProposal = undefined;
              this.transitionStage(run, "EXTRACTING_DELTA");
              break;
            }

            const verifierViolations: AuditViolation[] =
              verification.issues.map((iss) => ({
                category: iss.code.startsWith("FACET_")
                  ? "scale_inflation"
                  : "continuity",
                severity: "blocker",
                locationHint: iss.subjectId ?? "全章状态变更",
                description: `[硬校验拦截 ${iss.code}] ${iss.message}`,
                fixInstruction:
                  "修正正文中的设定冲突、已死角色行为或超限数值跳变，确保与当前有效时序事实一致",
                repairScope: "single_scene",
              }));
            run.auditReport = {
              verdict: "MINOR_REVISION",
              summary: "确定性状态校验器 (Verifier) 拦截到硬事实/尺度冲突",
              violations: verifierViolations,
            };
            run.memoryProposal = undefined;
            recordChapterCandidate(run);

            if (run.revisionCount < this.config.budgets.maxRevisionsPerChapter) {
              run.revisionCount += 1;
              run.extractRepairCount = 0;
              this.transitionStage(run, "REVISING");
              break;
            }

            if (run.replanCount < this.config.budgets.maxReplansPerChapter) {
              this.transitionToReplan(
                run,
                `确定性硬校验拦截，请调整本章分镜或 plannedDeltas 幅度：${verification.issues
                  .map((i) => `[${i.code}] ${i.message}`)
                  .join("；")}`,
              );
              break;
            }

            this.enterNeedsHumanGate(
              run,
              `确定性硬校验未通过且达到累计自动修订次数：${verification.issues
                .map((i) => i.message)
                .join("；")}`,
            );
            return run;
          }

          case "COMMITTING": {
            if (!run.draft || !run.memoryProposal) {
              throw new Error(`第 ${run.chapterNumber} 章缺少待提交的 draft 或 memoryProposal`);
            }
            // Hard deterministic pre-commit guard: meta-text leaks must NEVER enter committed canon
            const preCommitLeaks = detectMetaLeaks(run.draft.content);
            if (preCommitLeaks.length > 0) {
              if (run.revisionCount < this.config.budgets.maxRevisionsPerChapter) {
                run.revisionCount += 1;
                run.auditReport = {
                  verdict: "MINOR_REVISION",
                  summary: `入库前确定性闸门拦截到 ${preCommitLeaks.length} 处元话术泄露，退回修订`,
                  violations: preCommitLeaks.map((hit) => ({
                    category: "hard_law",
                    severity: "blocker",
                    locationHint: hit.text.slice(0, 40),
                    description: hit.diagnostic,
                    fixInstruction: `彻底删除正文中的非小说元话术“${hit.text}”`,
                    repairScope: "objective_patch",
                  })),
                };
                recordChapterCandidate(run);
                this.transitionStage(run, "REVISING");
                break;
              }
              // Last-resort deterministic sanitization if revision budget is already exhausted
              let sanitized = run.draft.content;
              for (const hit of preCommitLeaks) {
                sanitized = sanitized.replaceAll(hit.text, "");
              }
              sanitized = sanitized.replace(/\n{3,}/g, "\n\n").trim();
              run.draft = {
                ...run.draft,
                content: sanitized,
                wordCount: sanitized.length,
              };
            }
            const committedExitAnchor =
              run.memoryProposal.exitAnchor ?? run.draft.exitAnchor;
            const chapterRecord: ChapterRecord = {
              chapterNumber: run.chapterNumber,
              volumeNumber: run.volumeNumber,
              arcId: run.arcId,
              title: run.draft.title,
              content: run.draft.content,
              wordCount: run.draft.wordCount,
              storyTime: committedExitAnchor.storyTime,
              exitAnchor: committedExitAnchor,
              contentHash: sha256Hex(run.draft.content),
              createdAt: Date.now(),
            };

            const committed = this.store.commitChapterRun(
              run.runId,
              chapterRecord,
              run.memoryProposal,
              {
                enableTierBProseChunks:
                  this.config.embedding.enableTierBProseChunks,
              },
            );

            const outlineObligationIds =
              this.store.getOutlineChapterCard(run.chapterNumber)?.obligationIds ?? [];
            const addressedIds = Array.from(
              new Set([
                ...(run.brief?.addressedObligationIds ?? []),
                ...outlineObligationIds,
              ]),
            );
            if (addressedIds.length > 0) {
              const updates = this.store
                .getNarrativeObligations()
                .filter((o) => addressedIds.includes(o.obligationId))
                .map((o) => ({
                  ...o,
                  status: "addressed" as const,
                  scheduledChapter: o.scheduledChapter ?? run.chapterNumber,
                  addressedChapter: run.chapterNumber,
                  updatedAt: Date.now(),
                }));
              if (updates.length > 0) {
                this.store.upsertNarrativeObligations(updates, run.chapterNumber);
              }
            }

            // v6.5: Prune newly deceased/eliminated characters from future pre-planned outline cards
            this.helpers.pruneDeceasedFromFutureOutlineCards(
              run.chapterNumber,
              run.memoryProposal,
            );

            // v8: Sync confirmed reveals into host OutlineRegistry & reconcile arc outcome at arc boundary
            const confirmedFsUpdates = (
              run.memoryProposal.foreshadowingUpdates ?? []
            ).filter(
              (u) =>
                u.revealStageAfter === "confirmed" ||
                u.revealStageAfter === "metabolized",
            );
            if (confirmedFsUpdates.length > 0) {
              const reg =
                this.store.getOutlineRegistry() ??
                createInitialOutlineRegistry(
                  getGenreBeatTemplate(
                    this.memory.getAuthorProfile()?.templateId ??
                      this.memory.getBookRoadmap()?.templateId,
                  ),
                  run.chapterNumber,
                );
              for (const u of confirmedFsUpdates) {
                registerRevealTopic(reg, u.title, {
                  relatedForeshadowingIds: u.foreshadowingId
                    ? [u.foreshadowingId]
                    : [],
                  status: u.revealStageAfter as "confirmed" | "metabolized",
                  confirmedChapter: run.chapterNumber,
                });
              }
              reg.updatedAtChapter = run.chapterNumber;
              this.store.saveOutlineRegistry(reg, run.chapterNumber);
            }

            await this.reconcileArcIfAtBoundary(
              run.chapterNumber,
              run.volumeNumber,
              run.arcId,
              committedExitAnchor.storyTime,
            );

            const outboxSyncedCount = this.config.workspace.autoMaterializeOutbox
              ? this.outboxProjector.flushOutbox()
              : 0;

            this.eventBus.emit({
              type: "canon.committed",
              commitKind: "chapter",
              runId: committed.runId,
              asOfChapter: run.chapterNumber,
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

            // Evaluate time-budget drift after commit; if severely drifted, escalate to blueprint amendment
            await this.checkAndEscalateTimeDrift(
              run.chapterNumber,
              run.volumeNumber,
              run.arcId,
              committedExitAnchor.storyTime,
              signal,
            );

            // P-2: Non-blocking lookahead rolling outline for the next arc when committing penultimate chapter of current arc
            this.maybeScheduleNextArcLookahead(run.chapterNumber, run.arcId);

            return committed;
          }

          default:
            return run;
        }
      }
    } catch (err) {
      if (signal?.aborted) {
        this.transitionStage(run, "PAUSED");
        return run;
      }
      run.lastError = err instanceof Error ? err.message : String(err);
      if (
        run.stage !== "NEEDS_HUMAN" &&
        run.stage !== "COMMITTED" &&
        run.stage !== "ABORTED" &&
        run.stage !== "SUPERSEDED_BY_AMENDMENT"
      ) {
        this.transitionStage(run, "PAUSED");
      } else {
        this.store.saveChapterRun(run);
      }
      throw err;
    }
  }

  private enterNeedsHumanGate(run: ChapterRunRecord, summary: string): void {
    const isBriefGate = run.stage === "VALIDATING_BRIEF" || run.stage === "SELECTING_BRIEF";
    const restored = isBriefGate
      ? restoreBestBriefCandidate(run)
      : restoreBestChapterCandidate(run);
    const best = !isBriefGate && restored ? getBestChapterCandidate(run) : undefined;
    run.lastError = isBriefGate && restored
      ? `${summary}\n已恢复迄今问题最少的分镜候选；禁止进入 Writer 或重置计数继续自动重排。`
      : best
        ? `${summary}\n已恢复迄今问题最少的候选稿（${best.draft.wordCount}字，${best.auditReport.violations.length}项记录）；禁止通过重置计数继续自动重排。`
        : summary;
    this.transitionStage(run, "NEEDS_HUMAN");
    this.eventBus.emit({
      type: "gate.human_required",
      runKind: "chapter",
      runId: run.runId,
      reason: "NEEDS_HUMAN",
      summary,
      timestamp: Date.now(),
    });
  }

  async resolveHumanGate(
    runId: string,
    decision:
      | { action: "retry_replan"; note?: string }
      | { action: "apply_manual_draft"; content: string; title?: string },
    signal?: AbortSignal,
  ): Promise<ChapterRunRecord> {
    const run = this.requireRun(runId);
    if (run.stage !== "NEEDS_HUMAN") {
      throw new Error(`单章流程 ${runId} 当前不在 NEEDS_HUMAN 状态 (${run.stage})`);
    }

    if (decision.action === "retry_replan") {
      if (run.replanCount >= this.config.budgets.maxReplansPerChapter) {
        throw new Error(
          `第 ${run.chapterNumber} 章累计重规划预算已耗尽 (${run.replanCount}/${this.config.budgets.maxReplansPerChapter})，已保留最佳候选；请应用人工稿或升级蓝图重审，禁止清零计数重试。`,
        );
      }
      this.transitionToReplan(
        run,
        decision.note?.trim() ||
          run.lastError ||
          "请在保留最佳候选的前提下，仅重排未通过的结构场景。",
      );
      return await this.driveRunLoop(run, signal);
    }

    // apply_manual_draft -> jump directly to EXTRACTING_DELTA
    if (
      decision.action !== "apply_manual_draft" ||
      typeof decision.content !== "string" ||
      decision.content.trim().length === 0
    ) {
      throw new Error(
        `无效的人工门禁决策载荷：action 必须为 "retry_replan" 或提供非空 content 的 "apply_manual_draft"`,
      );
    }
    if (!run.draft) {
      throw new Error(`单章流程 ${runId} 无基础草稿锚点信息`);
    }
    run.draft = {
      ...run.draft,
      title: decision.title ?? run.draft.title,
      content: decision.content.trim(),
      wordCount: decision.content.trim().length,
    };
    this.transitionStage(run, "EXTRACTING_DELTA");
    return await this.driveRunLoop(run, signal);
  }

  abortRun(runId: string): ChapterRunRecord {
    const run = this.requireRun(runId);
    if (run.stage === "COMMITTED") {
      throw new Error(`单章流程 ${runId} 已提交，无法取消。`);
    }
    this.transitionStage(run, "ABORTED");
    return run;
  }

  private emitStreamDelta(
    runId: string,
    delta: {
      role: string;
      deltaType: "text" | "thinking" | "tool_start" | "tool_end";
      textDelta?: string;
      toolName?: string;
    },
  ): void {
    this.eventBus.emit({
      type: "agent.stream_delta",
      runId,
      role: delta.role,
      deltaType: delta.deltaType,
      textDelta: delta.textDelta,
      toolName: delta.toolName,
      timestamp: Date.now(),
    });
  }

  private maybeScheduleNextArcLookahead(
    committedChapter: number,
    currentArcId: string,
  ): void {
    const arcs = this.store
      .getArcPlans()
      .sort((a, b) => a.chapterRange[0] - b.chapterRange[0]);
    const idx = arcs.findIndex((a) => a.arcId === currentArcId);
    if (idx < 0 || idx + 1 >= arcs.length) return;
    const currentArc = arcs[idx]!;
    const nextArc = arcs[idx + 1]!;
    if (committedChapter !== currentArc.chapterRange[1] - 1) return;
    if (this.store.getOutlineChapterCard(nextArc.chapterRange[0])) return;
    if (this.lookaheadOutlineTasks.has(nextArc.arcId)) return;

    const task = this.ensureRollingOutlineCard(nextArc.chapterRange[0], undefined, undefined, {
      lookahead: true,
    })
      .catch(() => {
        // Non-fatal background lookahead failure; will retry cleanly on demand in PLANNING_BEAT
      })
      .finally(() => {
        this.lookaheadOutlineTasks.delete(nextArc.arcId);
      });
    this.lookaheadOutlineTasks.set(nextArc.arcId, task);
  }

  private async ensureRollingOutlineCard(
    chapterNumber: number,
    signal?: AbortSignal,
    runId?: string,
    options?: { lookahead?: boolean },
  ): Promise<void> {
    if (this.store.getOutlineChapterCard(chapterNumber)) {
      return;
    }
    const arcPlans = this.store.getArcPlans();
    const targetArc = arcPlans.find(
      (a) =>
        chapterNumber >= a.chapterRange[0] && chapterNumber <= a.chapterRange[1],
    );
    if (!targetArc) return;

    if (!options?.lookahead) {
      const candidate = this.store
        .getOutlineLookaheadCandidates()
        .find((item) => item.arcId === targetArc.arcId);
      if (candidate) {
        const sourceChapter = this.store.getChapter(candidate.sourceCommitChapter);
        const reusable =
          candidate.firstChapterNumber === chapterNumber &&
          candidate.sourceCommitChapter === chapterNumber - 1 &&
          candidate.sourceChapterHash === sourceChapter?.contentHash &&
          candidate.semanticAudit?.passed === true &&
          candidate.semanticAudit.cardsHash === sha256Hex(JSON.stringify(candidate.cards));
        if (reusable) {
          this.store.upsertOutlineChapterCards(candidate.cards, chapterNumber - 1);
          this.store.saveOutlineRegistry(
            candidate.outlineRegistry,
            chapterNumber - 1,
          );
          this.store.deleteOutlineLookaheadCandidate(
            targetArc.arcId,
            chapterNumber - 1,
          );
          this.scheduleOutlineObligations(candidate.cards, chapterNumber - 1);
          return;
        }
        this.store.deleteOutlineLookaheadCandidate(
          targetArc.arcId,
          chapterNumber - 1,
        );
      }
    }

    // P-2: Reuse in-flight background lookahead promise if already running for this arc
    const inflight = this.lookaheadOutlineTasks.get(targetArc.arcId);
    if (inflight) {
      await inflight;
      if (this.store.getOutlineChapterCard(chapterNumber)) {
        return;
      }
    }

    const authorProfile = this.memory.getAuthorProfile();
    const constitution = this.memory.getConstitution();
    const bookRoadmap = this.memory.getBookRoadmap();
    if (!authorProfile || !constitution || !bookRoadmap) return;

    const template = getGenreBeatTemplate(
      authorProfile.templateId ?? bookRoadmap.templateId,
    );
    const prevChapter =
      chapterNumber > 1 ? this.memory.getChapter(chapterNumber - 1) : undefined;
    const planningSnapshot = this.contextCompiler.compilePlanningCanonSnapshot(
      chapterNumber - 1,
      targetArc.volumeNumber,
      { targetChapterRange: targetArc.chapterRange },
    );
    const baseRegistry =
      this.store.getOutlineRegistry() ??
      createInitialOutlineRegistry(template, chapterNumber - 1);
    const targetVolumePlan = this.store
      .getVolumePlans()
      .find((v) => v.volumeNumber === targetArc.volumeNumber);

    const draftSnapshot = {
      effectiveFromChapter: chapterNumber,
      authorProfile,
      constitution,
      facetRegistry: this.store.getFacetRegistry(),
      bookRoadmap,
      volumePlans: this.store.getVolumePlans(),
      arcPlans,
      seedEntities: this.store.listEntities(),
      seedFacts: [],
      seedForeshadowing: this.store
        .listForeshadowing()
        .filter((f) => f.status === "open" || f.status === "hinted"),
      seedWikiPages: [],
    };
    const leadIds = (authorProfile.characterCards ?? [])
      .filter((c) => c.roleType === "protagonist" || c.roleType === "love_interest")
      .map((c) => c.entityId);
    // v7.5 (3.2): Scope CAST_COVERAGE strictly to active characters belonging to the current volume
    const unintroducedCharacterIds = this.store
      .listEntities()
      .filter(
        (e) =>
          e.type === "character" &&
          e.lifecycle === "active" &&
          (e.scopeVolume === undefined || e.scopeVolume === targetArc.volumeNumber) &&
          e.lastSeenChapter <= 0,
      )
      .map((e) => e.id);
    // v7.5 (3.3): Periodically awaken cross-volume main-plot hooks from cold LongArcVault when planning a new arc
    const awakenedVaultHooks = this.memory.getLongArcVaultCandidates(
      chapterNumber,
      Math.max(15, targetArc.chapterRange[1] - targetArc.chapterRange[0] + 10),
    );
    const existingFsIds = new Set(draftSnapshot.seedForeshadowing.map((f) => f.id));
    for (const vh of awakenedVaultHooks.slice(0, 3)) {
      if (!existingFsIds.has(vh.id)) {
        draftSnapshot.seedForeshadowing.push(vh);
        existingFsIds.add(vh.id);
      }
    }
    const volArcs = arcPlans.filter((a) => a.volumeNumber === targetArc.volumeNumber);
    const isFinalArcOfVolume =
      volArcs.length > 0 &&
      targetArc.arcId === volArcs[volArcs.length - 1]?.arcId &&
      targetVolumePlan !== undefined &&
      targetArc.chapterRange[1] >= targetVolumePlan.chapterRange[1];

    const allEntities = this.store.listEntities();
    const knownEntityIds = new Set(allEntities.map((e) => e.id));
    const knownStageIds = new Set([
      ...allEntities.filter((e) => e.type === "location").map((e) => e.id),
      ...(authorProfile.stageCatalog ?? []).map((s) => s.entityId),
    ]);
    const deceasedEntityIds = new Set(
      allEntities.filter((e) => e.lifecycle === "deceased").map((e) => e.id),
    );

    const historicalCards = this.store
      .getOutlineChapterCards()
      .filter((card) => card.chapterNumber < targetArc.chapterRange[0]);
    const prevCommittedCard =
      chapterNumber > 1
        ? this.store.getOutlineChapterCard(chapterNumber - 1)
        : undefined;
    const spatialGateOptions = buildSpatialGateOptions({
      characterCards: authorProfile.characterCards,
      existingEntities: allEntities,
      seedEntities: draftSnapshot.seedEntities,
      stageCatalog: authorProfile.stageCatalog,
      activeStages: planningSnapshot.activeStages,
      previousCard: prevCommittedCard,
    });
    const characterEntityIds = new Set(
      allEntities.filter((entity) => entity.type === "character").map((entity) => entity.id),
    );
    const antagonistCards = (authorProfile.characterCards ?? []).filter(
      (c) => c.roleType === "antagonist",
    );
    const antagonistProfiles = antagonistCards.map((c) => ({
      id: c.entityId,
      name: c.name,
      want: c.want,
      stakes: c.stakes,
      briefCard: allEntities.find((e) => e.id === c.entityId)?.briefCard,
    }));
    const currentFacts = this.store.listTemporalFacts({
      atChapter: chapterNumber - 1,
    });
    const activeStagesForPatch = Array.from(
      new Map(
        [
          ...(planningSnapshot.activeStages ?? []),
          ...(authorProfile.stageCatalog ?? []),
        ]
          .filter((s) => Boolean(s?.entityId))
          .map((s) => [s.entityId, s] as const),
      ).values(),
    );
    const allowedStageIdsForPatch =
      targetArc.stageRotation?.allowedStageIds?.length
        ? targetArc.stageRotation.allowedStageIds
        : Array.from(knownStageIds);
    const availableArcDeltaIdsForPatch = (targetArc.requiredDeltas ?? []).map((d) => ({
      arcId: targetArc.arcId,
      id: d.id,
      dimension: d.dimension,
      ...(d.facetKey ? { facetKey: d.facetKey } : {}),
      subjectId: d.subjectId,
      ...(d.objectId ? { objectId: d.objectId } : {}),
      toState: d.toState,
      irreversibility: d.irreversibility,
      costOrTrigger: d.costOrTrigger,
      ...(d.trackKey ? { trackKey: d.trackKey } : {}),
      ...(d.toStateKey ? { toStateKey: d.toStateKey } : {}),
    }));

    const evaluateCandidate = async (rawCards: ChapterOutlineCard[]) => {
      const workingRegistry = structuredClone(baseRegistry);
      const normalization = await normalizeCandidateSemantics({
        cards: rawCards,
        registry: baseRegistry,
        historicalCards,
        decisionProvider: this.decisionProvider,
        signal,
      });
      const boundCards = bindCardsToOutlineRegistry(
        normalization.cards,
        [targetArc],
        workingRegistry,
        {
          registeredFacetKeys: new Set(
            (draftSnapshot.facetRegistry ?? []).map((facet) => facet.facetKey),
          ),
        },
      );
      const normalizedCards = normalizeCharacterSimRequirements(
        normalizeNarrativeFocus(
          normalizeTimeTransitions(
            boundCards,
            prevCommittedCard,
            authorProfile.stageCatalog,
          ),
          authorProfile.narrativeFocus,
          spatialGateOptions.protagonistEntityId,
        ),
      );
      const projection = hydrateAndProjectPlanningState({
        cards: normalizedCards,
        historicalCards,
        registry: workingRegistry,
        facetRegistry: draftSnapshot.facetRegistry,
        keyEventPolicies: authorProfile.keyEventPolicies,
        currentFacts,
      });
      workingRegistry.revealTopics = projection.revealTopics;
      const cards = projection.cards;
      const report = checkOutlineDryRun(cards, [targetArc], template, {
        maxConsecutiveSameStage:
          this.config.genesis?.maxConsecutiveSameStage ?? 2,
        stagePolicy:
          authorProfile.stagePolicy ?? template.structuralRules.stagePolicy,
        motifBudget: authorProfile.motifBudget,
        leadEntityIds: leadIds,
        unintroducedCharacterIds:
          isFinalArcOfVolume && unintroducedCharacterIds.length > 0
            ? unintroducedCharacterIds
            : undefined,
        knownEntityIds,
        knownStageIds,
        deceasedEntityIds,
        facetRegistry: draftSnapshot.facetRegistry,
        outlineRegistry: baseRegistry,
        historicalCards,
        carryoverDeltas: planningSnapshot.carryoverDeltas,
        volumePlan: targetVolumePlan,
        enforceArcDeltaAllocation: true,
        ...spatialGateOptions,
        keyEventPolicies: authorProfile.keyEventPolicies,
        narrativeFocus: authorProfile.narrativeFocus,
        characterEntityIds,
        stageCatalog: authorProfile.stageCatalog,
        currentFacts,
        precomputedProjection: projection,
      });
      report.violations.push(...normalization.violations);
      report.passed = !report.violations.some((v) => v.severity === "blocker");
      const worldSnapshot = renderPlanningWorldSnapshot({
        cards,
        historicalCards,
        projection,
        entities: allEntities,
        stageCatalog: authorProfile.stageCatalog,
        antagonistEntityIds: antagonistCards.map((c) => c.entityId),
      });
      return { cards, workingRegistry, report, worldSnapshot };
    };

    const generated = await this.roleRunner.runOutlineDryRunnerWithSession({
      draft: draftSnapshot,
      template,
      targetArcs: [targetArc],
      startStoryTime: prevChapter?.exitAnchor.storyTime,
      planningTrackLedger: renderPlanningTrackLedger(historicalCards),
      unintroducedCharacterIds:
        unintroducedCharacterIds.length > 0
          ? unintroducedCharacterIds
          : undefined,
      steeringPatch: this.store.getNextArcSteeringPatch(),
      narrativeObligations: this.store
        .getNarrativeObligations()
        .filter(
          (o) =>
            (o.status === "open" ||
              o.status === "scheduled" ||
              o.status === "addressed") &&
            o.dueByChapter >= targetArc.chapterRange[0] - 2,
        ),
      planningSnapshot,
      outlineRegistry: structuredClone(baseRegistry),
      signal,
      onStream: runId ? (delta) => this.emitStreamDelta(runId, delta) : undefined,
    });

    let state = await evaluateCandidate(generated.cards);
    // Stage 1: up to 2 in-session lightweight structural patch rounds
    for (let s1 = 1; s1 <= 2 && hasUndismissibleDeterministicIssues(state.report.violations); s1++) {
      const s1Violations = getStage1DeterministicRepairViolations(state.report.violations);
      const patchRes = await this.roleRunner.runOutlineCardPatcher({
        cards: state.cards,
        violations: s1Violations.map((v) => ({
          ruleId: v.ruleId,
          chapterNumber: v.chapterNumber,
          severity: v.severity,
          message: v.message,
        })),
        worldSnapshot: state.worldSnapshot,
        allowedStageIds: allowedStageIdsForPatch,
        activeStages: activeStagesForPatch,
        availableArcDeltaIds: availableArcDeltaIdsForPatch,
        characterIds: Array.from(characterEntityIds).filter((id) => !deceasedEntityIds.has(id)),
        facetRegistry: draftSnapshot.facetRegistry,
        keyEventPolicies: authorProfile.keyEventPolicies,
        session: generated.session,
        signal,
        onStream: runId ? (delta) => this.emitStreamDelta(runId, delta) : undefined,
      });
      const applied = applyChapterCardPatches(state.cards, patchRes.patches);
      state = await evaluateCandidate(applied.cards);
    }

    if (hasUndismissibleDeterministicIssues(state.report.violations)) {
      const unresolved = getStage1DeterministicRepairViolations(state.report.violations);
      throw new Error(
        `幕 ${targetArc.arcId} 滚动章卡确定性门禁未通过：${unresolved.map((v) => `[${v.ruleId}] ${v.message}`).join("；")}`,
      );
    }

    // Stage 2: up to 2 semantic audit + clean isolated patch rounds
    for (let semAttempt = 1; semAttempt <= 2; semAttempt++) {
      const participantIds = new Set(
        state.cards.flatMap((card) => [
          ...(card.participantIds ?? []),
          ...(card.focusCastIds ?? []),
        ]),
      );
      const semanticAudit = await evaluateOutlineCandidateSemantics({
        cards: state.cards,
        historicalCards,
        worldSnapshot: state.worldSnapshot,
        antagonistProfiles: antagonistProfiles.length > 0 ? antagonistProfiles : undefined,
        narrativeFocus: authorProfile.narrativeFocus,
        keyEventPolicies: authorProfile.keyEventPolicies,
        candidateViolations: state.report.violations,
        canonFacts: currentFacts
          .filter((fact) => participantIds.has(fact.subjectId))
          .slice(-40),
        allowHumanOverride: false,
        roleRunner: this.roleRunner,
        decisionProvider: this.decisionProvider,
        signal,
      });
      if (semanticAudit.passed && state.report.passed) {
        state.workingRegistry.updatedAtChapter = chapterNumber - 1;
        if (options?.lookahead) {
          this.store.upsertOutlineLookaheadCandidate(
            {
              runId: runId ?? `lookahead_${targetArc.arcId}_${chapterNumber}`,
              arcId: targetArc.arcId,
              firstChapterNumber: chapterNumber,
              sourceCommitChapter: chapterNumber - 1,
              ...(prevChapter?.contentHash
                ? { sourceChapterHash: prevChapter.contentHash }
                : {}),
              cards: state.cards,
              outlineRegistry: state.workingRegistry,
              semanticAudit,
              createdAt: Date.now(),
            },
            chapterNumber - 1,
          );
          return;
        }
        this.store.upsertOutlineChapterCards(state.cards, chapterNumber - 1);
        this.store.saveOutlineRegistry(state.workingRegistry, chapterNumber - 1);
        this.scheduleOutlineObligations(state.cards, chapterNumber - 1);
        return;
      }
      if (semAttempt === 2) {
        throw new Error(
          `幕 ${targetArc.arcId} 滚动章卡语义复核连续 2 轮未通过：${semanticAudit.issues.map((i) => `[${i.category}] Ch.${i.chapterNumber} ${i.message}`).join("；")}`,
        );
      }
      const patchRes = await this.roleRunner.runOutlineCardPatcher({
        cards: state.cards,
        violations: semanticAudit.issues.map((issue) => ({
          ruleId: `SEMANTIC_${issue.category.toUpperCase()}`,
          chapterNumber: issue.chapterNumber,
          severity: issue.severity,
          path: issue.path,
          message: issue.message,
          evidence: issue.evidence,
        })),
        worldSnapshot: state.worldSnapshot,
        allowedStageIds: allowedStageIdsForPatch,
        activeStages: activeStagesForPatch,
        availableArcDeltaIds: availableArcDeltaIdsForPatch,
        characterIds: Array.from(characterEntityIds).filter((id) => !deceasedEntityIds.has(id)),
        facetRegistry: draftSnapshot.facetRegistry,
        keyEventPolicies: authorProfile.keyEventPolicies,
        signal,
        onStream: runId ? (delta) => this.emitStreamDelta(runId, delta) : undefined,
      });
      const applied = applyChapterCardPatches(state.cards, patchRes.patches);
      state = await evaluateCandidate(applied.cards);
      if (hasUndismissibleDeterministicIssues(state.report.violations)) {
        const unresolved = getStage1DeterministicRepairViolations(state.report.violations);
        throw new Error(
          `幕 ${targetArc.arcId} 语义补丁后出现确定性违规：${unresolved.map((v) => `[${v.ruleId}] ${v.message}`).join("；")}`,
        );
      }
    }
  }

  private scheduleOutlineObligations(
    cards: ChapterOutlineCard[],
    asOfChapter: number,
  ): void {
    const scheduled = this.store.getNarrativeObligations();
    const scheduleUpdates = cards.flatMap((card) =>
      (card.obligationIds ?? []).flatMap((id) => {
        const existing = scheduled.find((obligation) => obligation.obligationId === id);
        if (
          !existing ||
          existing.status === "resolved" ||
          existing.status === "intentionally_abandoned"
        ) {
          return [];
        }
        return [
          {
            ...existing,
            status: "scheduled" as const,
            scheduledChapter: card.chapterNumber,
            resolutionNote:
              card.obligationResolutionNotes?.join("；") || existing.resolutionNote,
            updatedAt: Date.now(),
          },
        ];
      }),
    );
    if (scheduleUpdates.length > 0) {
      this.store.upsertNarrativeObligations(scheduleUpdates, asOfChapter);
    }
  }

  private async reconcileArcIfAtBoundary(
    chapterNumber: number,
    volumeNumber: number,
    arcId: string,
    storyTime: ChapterRecord["storyTime"],
  ): Promise<void> {
    const arc = this.store
      .getArcPlans(volumeNumber)
      .find((a) => a.arcId === arcId);
    if (!arc || chapterNumber < arc.chapterRange[1]) {
      return;
    }
    const observedDeltasInArc = [];
    for (let ch = arc.chapterRange[0]; ch <= arc.chapterRange[1]; ch++) {
      const committedRun = this.store
        .listChapterRuns(ch)
        .find((r) => r.stage === "COMMITTED");
      for (const d of committedRun?.memoryProposal?.observedDeltas ?? []) {
        observedDeltasInArc.push(d);
      }
    }
    const timeDrift = evaluateTimeBudgetDrift({
      currentChapter: chapterNumber,
      storyTime,
      timeHorizon: this.memory.getAuthorProfile()?.timeHorizon,
      volumePlan: this.store
        .getVolumePlans()
        .find((v) => v.volumeNumber === volumeNumber),
      arcPlan: arc,
      isArcBoundary: true,
    });
    const report = reconcileArcOutcome({
      arc,
      observedDeltasInArc,
      activeEntities: this.store.listEntities(),
      activeFacts: this.store.listTemporalFacts({ atChapter: chapterNumber }),
      facetRegistry: this.store.getFacetRegistry(),
      latestStoryTime: storyTime,
      timeBudgetHardDrift: timeDrift.severity === "hard_drift",
      reconciledAtChapter: chapterNumber,
    });
    this.store.upsertArcReconciliation(report);
    arc.reconciliationStatus =
      report.status === "reconciled"
        ? "reconciled"
        : report.status === "carryover_required"
          ? "carryover"
          : "drifted";
    this.store.saveArcPlans([arc]);

    const volume = this.store
      .getVolumePlans()
      .find((candidate) => candidate.volumeNumber === volumeNumber);
    if (!volume || chapterNumber < volume.chapterRange[1]) return;

    const observedDeltasInVolume = [];
    for (let ch = volume.chapterRange[0]; ch <= volume.chapterRange[1]; ch++) {
      const committedRun = this.store
        .listChapterRuns(ch)
        .find((candidate) => candidate.stage === "COMMITTED");
      for (const delta of committedRun?.memoryProposal?.observedDeltas ?? []) {
        observedDeltasInVolume.push(delta);
      }
    }
    const volumeReport = reconcileVolumeOutcome({
      volume,
      arcs: this.store.getArcPlans(volumeNumber),
      observedDeltasInVolume,
      activeEntities: this.store.listEntities(),
      activeFacts: this.store.listTemporalFacts({ atChapter: chapterNumber }),
      facetRegistry: this.store.getFacetRegistry(),
      latestStoryTime: storyTime,
      timeBudgetHardDrift: timeDrift.severity === "hard_drift",
      reconciledAtChapter: chapterNumber,
    });
    this.store.upsertVolumeReconciliation(volumeReport);
  }

  private async checkAndEscalateTimeDrift(
    chapterNumber: number,
    volumeNumber: number,
    arcId: string,
    storyTime: ChapterRecord["storyTime"],
    signal?: AbortSignal,
  ): Promise<void> {
    const triggeredSet = new Set(this.store.getTimeDriftTriggeredArcs());
    if (!this.blueprintMachine || triggeredSet.has(arcId)) {
      return;
    }
    const authorProfile = this.memory.getAuthorProfile();
    const volumePlan = this.store
      .getVolumePlans()
      .find((v) => v.volumeNumber === volumeNumber);
    const arcPlan = this.store
      .getArcPlans(volumeNumber)
      .find((a) => a.arcId === arcId);
    const isArcBoundary =
      arcPlan !== undefined && chapterNumber >= arcPlan.chapterRange[1];

    const drift = evaluateTimeBudgetDrift({
      currentChapter: chapterNumber,
      storyTime,
      timeHorizon: authorProfile?.timeHorizon,
      volumePlan,
      arcPlan,
      isArcBoundary,
    });
    if (!drift.drifted || drift.severity !== "hard_drift") {
      return;
    }

    this.store.markTimeDriftTriggeredArc(arcId, chapterNumber);
    const interactionMode =
      this.config.genesis?.defaultInteractionMode ?? "proposal_first";
    await this.blueprintMachine.handleTimeBudgetDrift({
      driftReason: drift.reason,
      chapterNumber,
      interactionMode,
      signal,
    });
  }

  /**
   * P2: Runs isolated single-round CharacterChoiceSimulation for 1-2 core characters
   * at key decision points (high-intensity turns, aftermath/aftershock digestion,
   * irreversible belief/relationship/vitality shifts, or dilemma chapters).
   */
  private async runKeyDecisionCharacterSims(input: {
    targetChapterNumber: number;
    prePlannedCard?: ChapterOutlineCard;
    pendingAftershockDebts: Array<{
      triggerChapter: number;
      triggerSummary: string;
      affectedEntityIds: string[];
      dueByChapter: number;
    }>;
    prevChapter?: ChapterRecord;
    runId: string;
    signal?: AbortSignal;
  }): Promise<CharacterChoiceSimResult[]> {
    const authorProfile = this.memory.getAuthorProfile();
    const cards = authorProfile?.characterCards ?? [];
    if (cards.length === 0) return [];

    const card = input.prePlannedCard;
    const hasDueAftershock = input.pendingAftershockDebts.some(
      (d) => input.targetChapterNumber >= d.dueByChapter,
    );
    const hasIrreversibleCoreDelta = (card?.plannedDeltas ?? []).some(
      (d) =>
        d.irreversibility === "irreversible" &&
        (d.dimension === "belief" ||
          d.dimension === "relationship" ||
          d.dimension === "vitality"),
    );
    let isDecisionByCard =
      card?.requiresCharacterSim === true ||
      (card?.emotionTarget?.intensity ?? 0) >= 4 ||
      card?.pacingRole === "climax_cluster" ||
      card?.pacingRole === "aftermath";

    if (
      !hasDueAftershock &&
      !hasIrreversibleCoreDelta &&
      !isDecisionByCard &&
      card &&
      this.decisionProvider?.isEnabled()
    ) {
      const semChoice = await this.decisionProvider.shouldTriggerCharacterChoiceSim(
        `第${input.targetChapterNumber}章《${card.workingTitle}》 冲突:${card.conflictType} 梗概:${card.summary}`,
        input.signal,
      );
      if (semChoice?.trigger) {
        isDecisionByCard = true;
      }
    }

    if (!hasDueAftershock && !hasIrreversibleCoreDelta && !isDecisionByCard) {
      return [];
    }

    // Select 1~2 core characters participating in this chapter (POV lead first, then focusCast/participants)
    const preferredIds = [
      ...(card?.povConfig?.povEntityId ? [card.povConfig.povEntityId] : []),
      ...(card?.focusCastIds ?? []),
      ...(card?.participantIds ?? []),
      ...input.pendingAftershockDebts.flatMap((d) => d.affectedEntityIds),
    ];
    const selectedCards: typeof cards = [];
    const seen = new Set<string>();
    for (const pid of preferredIds) {
      const match = cards.find((c) => c.entityId === pid);
      if (match && !seen.has(match.entityId)) {
        seen.add(match.entityId);
        selectedCards.push(match);
        if (selectedCards.length >= 2) break;
      }
    }
    if (selectedCards.length === 0) {
      const lead = cards.find((c) => c.roleType === "protagonist") ?? cards[0];
      if (lead) selectedCards.push(lead);
    }
    if (selectedCards.length === 0) return [];

    const prevChNum = input.targetChapterNumber - 1;
    const recentDigests =
      prevChNum > 0
        ? this.memory.listChapterDigests([Math.max(1, prevChNum - 2), prevChNum])
        : [];
    const worldMediumAnchor = authorProfile?.readerContract?.worldMediumAnchor;
    const openForeshadowing = this.store
      .listForeshadowing()
      .filter((f) => f.status !== "paid_off" && f.status !== "abandoned");

    const currentSituation = [
      card
        ? `本章局势：《${card.workingTitle}》(${card.conflictType}) — ${card.summary}`
        : `第 ${input.targetChapterNumber} 章关键局势转折`,
      input.prevChapter
        ? `上一章定格：${input.prevChapter.exitAnchor.ongoingAction}（情绪：${input.prevChapter.exitAnchor.emotionalTone}）`
        : "全书开局初遇/对峙节点",
      ...(input.pendingAftershockDebts.length > 0
        ? [
            `近期尚未消化的重创余波：${input.pendingAftershockDebts
              .map((d) => `第${d.triggerChapter}章「${d.triggerSummary}」`)
              .join("；")}`,
          ]
        : []),
    ].join("\n");

    const availableChoicesOrPressures =
      card?.plannedDeltas && card.plannedDeltas.length > 0
        ? card.plannedDeltas
            .map(
              (d) =>
                `压力/抉择方向：${d.dimension} (${d.fromState} -> ${d.toState}，诱因：${d.costOrTrigger})`,
            )
            .join("；")
        : "面临立场、信任与真实筹码的两难取舍";

    return await Promise.all(
      selectedCards.map(async (charCard) => {
        const charFacts = this.store.listTemporalFacts({
          subjectId: charCard.entityId,
          atChapter: prevChNum,
        });
        const knownFactsForCharacter = [
          ...charFacts
            .filter((f) => f.predicate !== "custom_facet:character_loadout")
            .slice(0, 8)
            .map((f) => `${f.predicate}=${JSON.stringify(f.value)}`),
          ...recentDigests.map(
            (d) => `第${d.chapterNumber}章公开动态：${d.oneLineHook}`,
          ),
        ];

        // Strictly withhold secrets this character has NOT confirmed yet
        const knownText = charFacts
          .filter((f) => f.predicate === "knows")
          .map((f) => JSON.stringify(f.value))
          .join(" ");
        const explicitBlindspots = openForeshadowing
          .filter(
            (f) =>
              f.revealStage !== "confirmed" &&
              f.revealStage !== "acted_upon" &&
              !knownText.includes(f.title),
          )
          .slice(0, 5)
          .map(
            (f) =>
              `你目前并不知晓「${f.title}」的幕后底牌（只看到表面疑点，禁止开上帝视角全知推演）`,
          );

        return await this.roleRunner.runCharacterChoiceSimulation({
          targetChapterNumber: input.targetChapterNumber,
          character: charCard,
          worldMediumAnchor,
          currentSituation,
          knownFactsForCharacter,
          explicitBlindspots,
          availableChoicesOrPressures,
          signal: input.signal,
          onStream: (delta) => this.emitStreamDelta(input.runId, delta),
        });
      }),
    );
  }

  private requireRun(runId: string): ChapterRunRecord {
    const run = this.store.getChapterRun(runId);
    if (!run) {
      throw new Error(`未找到单章流程: ${runId}`);
    }
    return run;
  }
}
