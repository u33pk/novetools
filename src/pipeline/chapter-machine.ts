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
  checkOutlineDryRun,
  evaluateTimeBudgetDrift,
  getGenreBeatTemplate,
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
import type { BlueprintStateMachine } from "./blueprint-machine.js";
import type { EngineEventBus } from "./event-bus.js";

export class ChapterStateMachine {
  private readonly triggeredDriftForArcs = new Set<string>();
  /** P-2: Background lookahead rolling outline promises keyed by target arcId */
  private readonly lookaheadOutlineTasks = new Map<string, Promise<void>>();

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
  ) {}

  private readonly styleScanner = new ProseStyleScanner();

  private static readonly RESUMABLE_ACTIVE_STAGES = new Set<ChapterRunStage>([
    "PLANNING_BEAT",
    "COMPILING_CONTEXT",
    "DRAFTING",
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
        run.stage = run.revisionCount > 0 ? "REVISING" : "DRAFTING";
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
    let rejectionFeedbackForDirector: string | undefined;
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
            await this.ensureRollingOutlineCard(run.chapterNumber, signal, run.runId);
            const prePlannedCard = this.store.getOutlineChapterCard(
              run.chapterNumber,
            );
            const prevChNum = run.chapterNumber - 1;
            const prevChForGuard =
              prevChNum > 0 ? this.memory.getChapter(prevChNum) : undefined;
            const activeSnapshot = this.memory.getActiveIndex(prevChNum);
            const hostRepetitionGuard =
              this.contextCompiler.repetitionAnalyzer.computeRepetitionGuard({
                targetChapterNumber: run.chapterNumber,
                recentDigests: this.memory.listChapterDigests([
                  Math.max(1, run.chapterNumber - 8),
                  prevChNum,
                ]),
                recentChapters: this.memory.store.getRecentChapters(
                  6,
                  prevChNum,
                ),
                constitution: this.memory.getConstitution(),
                stageCatalog: this.memory.getAuthorProfile()?.stageCatalog,
                motifBudget: this.memory.getAuthorProfile()?.motifBudget,
                confirmedReveals: activeSnapshot.confirmedReveals,
              });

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
            const brief = await this.roleRunner.runDirector({
              targetChapterNumber: run.chapterNumber,
              invariantsSection: directorInput.invariantsSection,
              activeIndexSection: directorInput.activeIndexSection,
              userPrompt: directorInput.userPrompt,
              hostRepetitionGuard,
              prePlannedCard,
              rejectionFeedback: rejectionFeedbackForDirector,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });
            rejectionFeedbackForDirector = undefined;

            if (characterChoiceSims.length > 0) {
              brief.characterChoiceSims = characterChoiceSims;
            }

            // 1. Force host hydration of prevExitState for Ch.2+ so Writer & Extractor never lose continuity or storyTime
            if (prevChForGuard?.exitAnchor) {
              brief.continuityAnchor.prevExitState = prevChForGuard.exitAnchor;
            }
            if (
              prePlannedCard?.targetStoryTime &&
              !brief.continuityAnchor.targetStoryTime
            ) {
              brief.continuityAnchor.targetStoryTime =
                prePlannedCard.targetStoryTime;
            }

            // 2. Sanitize scene.participantIds and focusCastIds to exclude factions/locations/artifacts
            for (const scene of brief.beats.scenes) {
              scene.participantIds = scene.participantIds.filter((pid) => {
                const existing = this.store.getEntityById(pid);
                const inferredType = inferCanonicalEntityType(
                  pid,
                  existing?.canonicalName ?? pid,
                  existing?.type,
                );
                return inferredType === "character" && existing?.lifecycle !== "deceased";
              });
              if (scene.focusCastIds) {
                scene.focusCastIds = scene.focusCastIds.filter((pid) => {
                  const existing = this.store.getEntityById(pid);
                  const inferredType = inferCanonicalEntityType(
                    pid,
                    existing?.canonicalName ?? pid,
                    existing?.type,
                  );
                  return inferredType === "character" && existing?.lifecycle !== "deceased";
                });
              }
            }
            if (brief.povConfig?.povEntityId) {
              const povEnt = this.store.getEntityById(brief.povConfig.povEntityId);
              if (povEnt?.lifecycle === "deceased") {
                const fallbackPov = brief.beats.scenes[0]?.focusCastIds?.[0] ??
                  brief.beats.scenes[0]?.participantIds?.[0];
                if (fallbackPov) {
                  brief.povConfig.povEntityId = fallbackPov;
                }
              }
            }

            run.brief = brief;
            run.volumeNumber = brief.chapterTarget.volumeNumber;
            run.arcId = brief.chapterTarget.arcId;
            this.transitionStage(run, "COMPILING_CONTEXT");
            break;
          }

          case "COMPILING_CONTEXT": {
            if (!run.brief) {
              this.transitionStage(run, "PLANNING_BEAT");
              break;
            }
            run.compiledContext = this.contextCompiler.compileWriterContext(
              run.brief,
            );
            this.transitionStage(
              run,
              run.revisionCount > 0 ? "REVISING" : "DRAFTING",
            );
            break;
          }

          case "DRAFTING":
          case "REVISING": {
            if (!run.brief || !run.compiledContext) {
              this.transitionStage(run, "COMPILING_CONTEXT");
              break;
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

            const isRevising =
              run.stage === "REVISING" &&
              run.auditReport !== undefined &&
              run.draft !== undefined;

            const draft = await this.roleRunner.runWriter({
              compiledContext: run.compiledContext,
              brief: run.brief,
              tools,
              afterToolCall,
              revisionFeedback: isRevising ? run.auditReport : undefined,
              previousDraft: isRevising ? run.draft : undefined,
              getSubmittedDraft: () => submittedDraft,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });

            run.draft = draft;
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
            const cooledMotifs = run.brief?.repetitionGuard?.cooledMotifLabels ?? [];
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
                { worldMediumAnchor, maxChunks: 8 },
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
              }
            }

            run.styleQualityReport = qualityReport;
            if (run.initialAiToneScore === undefined) {
              run.initialAiToneScore = qualityReport.aiToneScore;
            }

            const maxStyleRounds = 2;
            const currentRound = run.styleEditRound ?? 0;
            const hasMajorOrBlockerSpan = qualityReport.offendingSpans.some(
              (s) => s.severity === "blocker" || s.severity === "major",
            );

            if (
              qualityReport.offendingSpans.length > 0 &&
              (qualityReport.aiToneScore > 15 || hasMajorOrBlockerSpan) &&
              currentRound < maxStyleRounds
            ) {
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
            const participatingEntitiesSummary = this.summarizeParticipatingEntities(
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
            const scopedEntitiesSummary = this.buildScopedExtractorEntitiesSummary(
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

            const auditPromise = this.roleRunner.runAuditor({
              invariantsSection,
              activeIndexSection,
              prevChapterTail,
              styleQualityReport: run.styleQualityReport,
              systemOneConsistencyAlerts,
              auditTier,
              brief: run.brief,
              draft: run.draft,
              participatingEntitiesSummary,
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
            this.store.saveChapterRun(run);

            const hasActionableHardViolations = auditReport.violations.some(
              (v) => v.severity === "blocker" || v.severity === "major",
            );

            // Never silently pass when verdict !== "PASS" (prevents non-standard severities from slipping through)
            if (auditReport.verdict === "PASS" && !hasActionableHardViolations) {
              if (speculativeProposal) {
                this.finalizeExtractedProposal(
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

            if (
              auditReport.verdict !== "REJECT_STRUCTURAL" &&
              run.revisionCount < this.config.budgets.maxRevisionsPerChapter
            ) {
              run.revisionCount += 1;
              this.transitionStage(run, "REVISING");
              break;
            }

            // Structural rejection or max revisions exceeded -> replan or escalate to NEEDS_HUMAN
            if (run.replanCount < this.config.budgets.maxReplansPerChapter) {
              run.replanCount += 1;
              run.revisionCount = 0;
              rejectionFeedbackForDirector = `${auditReport.summary}\n${auditReport.violations
                .map((v) => `- [${v.category}/${v.severity}] ${v.description} -> ${v.fixInstruction}`)
                .join("\n")}`;
              run.brief = undefined;
              run.compiledContext = undefined;
              run.draft = undefined;
              this.transitionStage(run, "PLANNING_BEAT");
              break;
            }

            this.enterNeedsHumanGate(
              run,
              `第 ${run.chapterNumber} 章连续审校/重规划未通过 (revisions=${run.revisionCount}, replans=${run.replanCount})：${auditReport.summary}`,
            );
            return run;
          }

          case "EXTRACTING_DELTA": {
            if (!run.brief || !run.draft) {
              this.transitionStage(run, "AUDITING");
              break;
            }
            const existingEntitiesSummary = this.buildScopedExtractorEntitiesSummary(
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

            this.finalizeExtractedProposal(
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
              "FACET_TYPE_INVALID",
              "FACET_MISSING_CAUSAL_EVENT",
              "MISSING_EVIDENCE_QUOTE",
              "UNKNOWN_ENTITY",
              "DELTA_MISSED",
              "INVALID_EXISTS_STATUS_ENUM",
              "HOUR_CLOCK_MISSING_MINUTES",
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
                  ? this.summarizeParticipatingEntities(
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

            // Hard canon conflict detected by deterministic verifier!
            if (run.revisionCount < this.config.budgets.maxRevisionsPerChapter) {
              run.revisionCount += 1;
              run.extractRepairCount = 0;
              const verifierViolations: AuditViolation[] =
                verification.issues.map((iss) => ({
                  category:
                    iss.code.startsWith("FACET_")
                      ? "scale_inflation"
                      : "continuity",
                  severity: "blocker",
                  locationHint: iss.subjectId ?? "全章状态变更",
                  description: `[硬校验拦截 ${iss.code}] ${iss.message}`,
                  fixInstruction:
                    "修正正文中的设定冲突、已死角色行为或超限数值跳变，确保与当前有效时序事实一致",
                }));
              const syntheticAudit: AuditReport = {
                verdict: "MINOR_REVISION",
                summary: "确定性状态校验器 (Verifier) 拦截到硬事实/尺度冲突",
                violations: verifierViolations,
              };
              run.auditReport = syntheticAudit;
              run.memoryProposal = undefined;
              this.transitionStage(run, "REVISING");
              break;
            }

            if (run.replanCount < this.config.budgets.maxReplansPerChapter) {
              run.replanCount += 1;
              run.revisionCount = 0;
              rejectionFeedbackForDirector = `确定性硬校验拦截，请调整本章分镜或 plannedDeltas 幅度：${verification.issues
                .map((i) => `[${i.code}] ${i.message}`)
                .join("；")}`;
              run.brief = undefined;
              run.compiledContext = undefined;
              run.draft = undefined;
              run.auditReport = undefined;
              run.memoryProposal = undefined;
              this.transitionStage(run, "PLANNING_BEAT");
              break;
            }

            this.enterNeedsHumanGate(
              run,
              `确定性硬校验未通过且达到最大自动修订次数：${verification.issues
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
                  })),
                };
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

            // v6.5: Prune newly deceased/eliminated characters from future pre-planned outline cards
            // so future chapters never resurrect an already-eliminated character.
            const newlyDeadIds = new Set<string>();
            for (const lc of run.memoryProposal.lifecycleUpdates ?? []) {
              if (lc.lifecycle === "deceased") newlyDeadIds.add(lc.entityId);
            }
            for (const ft of run.memoryProposal.factTransitions ?? []) {
              if (
                ft.predicate === "exists_status" &&
                ft.action === "upsert_and_close_previous" &&
                (ft.value === "dead" || ft.value === "eliminated")
              ) {
                newlyDeadIds.add(ft.subjectId);
              }
            }
            if (newlyDeadIds.size > 0) {
              const futureCards = this.store
                .getOutlineChapterCards()
                .filter((c) => c.chapterNumber > run.chapterNumber);
              const mutatedCards: ChapterOutlineCard[] = [];
              for (const card of futureCards) {
                const hits = Array.from(newlyDeadIds).filter(
                  (id) =>
                    card.participantIds.includes(id) ||
                    (card.focusCastIds ?? []).includes(id) ||
                    card.povConfig?.povEntityId === id,
                );
                if (hits.length === 0) continue;
                const hitNames = hits
                  .map(
                    (id) =>
                      this.store.getEntityById(id)?.canonicalName ?? id,
                  )
                  .join("、");
                mutatedCards.push({
                  ...card,
                  participantIds: card.participantIds.filter(
                    (id) => !newlyDeadIds.has(id),
                  ),
                  ...(card.focusCastIds
                    ? {
                        focusCastIds: card.focusCastIds.filter(
                          (id) => !newlyDeadIds.has(id),
                        ),
                      }
                    : {}),
                  ...(card.povConfig && newlyDeadIds.has(card.povConfig.povEntityId)
                    ? {
                        povConfig: {
                          ...card.povConfig,
                          povEntityId:
                            card.participantIds.find((id) => !newlyDeadIds.has(id)) ??
                            card.povConfig.povEntityId,
                        },
                      }
                    : {}),
                  summary: `${card.summary} [注意：${hitNames}已于Ch.${run.chapterNumber}退场，严禁复活参战]`,
                });
              }
              if (mutatedCards.length > 0) {
                this.store.upsertOutlineChapterCards(
                  mutatedCards,
                  run.chapterNumber,
                );
              }
            }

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
    run.lastError = summary;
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
      run.replanCount = 0;
      run.revisionCount = 0;
      run.brief = undefined;
      run.compiledContext = undefined;
      run.draft = undefined;
      this.transitionStage(run, "PLANNING_BEAT");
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
    run.revisionCount = 0;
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

  private normalizeProposalEntityReferences(
    proposal: NonNullable<ChapterRunRecord["memoryProposal"]>,
    brief?: ChapterRunRecord["brief"],
    chapterNumber = 1,
  ): void {
    // 1. Normalize entity types and drop disposable paper receipts
    proposal.newEntities = proposal.newEntities
      .map((e) => ({
        ...e,
        type: inferCanonicalEntityType(e.id, e.canonicalName, e.type),
      }))
      .filter((e) => !isDisposablePaperArtifactName(e.id, e.canonicalName));

    const newIds = new Set(proposal.newEntities.map((e) => e.id));

    // 2. Ensure any stage location used in brief or exitAnchor is registered as a location entity
    const stageCatalog = this.memory.getAuthorProfile()?.stageCatalog ?? [];
    const candidateLocIds = new Set<string>(
      [
        brief?.stageId,
        brief?.activeStageMap?.currentLocationId,
        proposal.exitAnchor.locationId,
        ...(brief?.beats.scenes.map((s) => s.locationId) ?? []),
      ].filter((id): id is string => Boolean(id && id.trim())),
    );
    for (const locId of candidateLocIds) {
      if (newIds.has(locId) || this.store.getEntityById(locId)) continue;
      const catalogStage = stageCatalog.find((s) => s.entityId === locId);
      const locName =
        catalogStage?.name ??
        (locId === brief?.activeStageMap?.currentLocationId
          ? brief.activeStageMap.locationName || locId
          : locId);
      proposal.newEntities.push({
        id: locId,
        type: "location",
        canonicalName: locName,
        aliases: [],
        tier: "supporting",
        lifecycle: "active",
        firstSeenChapter: chapterNumber,
        lastSeenChapter: chapterNumber,
        briefCard: catalogStage
          ? `${catalogStage.name}（${catalogStage.category}）：${catalogStage.sensoryDetails.join("、")}`
          : `故事舞台场景：${locName}`,
      });
      newIds.add(locId);
    }

    const resolveId = (rawIdOrName: string | undefined): string | undefined => {
      if (!rawIdOrName) return undefined;
      if (newIds.has(rawIdOrName)) return rawIdOrName;
      const found = this.store.findEntityByIdOrName(rawIdOrName);
      return found ? found.id : rawIdOrName;
    };

    const facetsByKey = new Map(
      this.store.getFacetRegistry().map((f) => [f.facetKey, f]),
    );

    proposal.factTransitions = proposal.factTransitions
      .map((ft) => {
        const subjectId = resolveId(ft.subjectId) ?? ft.subjectId;
        const predicate = normalizeCanonicalPredicate(
          ft.predicate,
          facetsByKey,
        );
        let objectEntityId = resolveId(ft.objectEntityId);
        if (
          predicate.startsWith("custom_facet:") &&
          objectEntityId === subjectId
        ) {
          objectEntityId = undefined;
        }
        if (
          predicate === "located_at" &&
          !objectEntityId &&
          proposal.exitAnchor.locationId
        ) {
          objectEntityId = resolveId(proposal.exitAnchor.locationId);
        }
        let value = ft.value;
        if (predicate.startsWith("custom_facet:")) {
          const fk = predicate.slice("custom_facet:".length);
          const def = facetsByKey.get(fk);
          if (
            def?.valueType === "number_range" &&
            typeof value === "string" &&
            value.trim() !== "" &&
            !Number.isNaN(Number(value))
          ) {
            value = Number(value);
          }
        }
        return {
          ...ft,
          subjectId,
          predicate,
          objectEntityId,
          value,
        };
      })
      .filter((ft) => {
        // Filter out references to unregistered ad-hoc background props that aren't in entities or newEntities
        const subjExists =
          newIds.has(ft.subjectId) ||
          this.store.getEntityById(ft.subjectId) !== undefined;
        if (!subjExists) return false;
        if (ft.objectEntityId) {
          const objExists =
            newIds.has(ft.objectEntityId) ||
            this.store.getEntityById(ft.objectEntityId) !== undefined;
          if (!objExists) {
            ft.objectEntityId = undefined;
          }
        }
        return true;
      });

    for (const note of proposal.wikiNotes) {
      note.entityId = resolveId(note.entityId) ?? note.entityId;
    }
  }

  private summarizeParticipatingEntities(
    ids: string[],
    asOfChapter: number,
  ): string {
    const unique = Array.from(new Set(ids));
    const lines: string[] = [];
    for (const id of unique) {
      const view = this.memory.getEntityView(id, asOfChapter);
      if (!view) continue;
      const facts = view.activeFacts
        .map((f) => `${f.predicate}=${JSON.stringify(f.value)}`)
        .join(", ");
      lines.push(
        `[${view.entity.id}] ${view.entity.canonicalName} (${view.entity.lifecycle}): ${facts}`,
      );
    }
    return lines.join("\n");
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

  private finalizeExtractedProposal(
    proposal: NonNullable<ChapterRunRecord["memoryProposal"]>,
    brief: NonNullable<ChapterRunRecord["brief"]>,
    chapterNumber: number,
    exploredSamplesInRun: Set<string>,
  ): void {
    this.normalizeProposalEntityReferences(proposal, brief, chapterNumber);
    const mergedTropeTags = Array.from(
      new Set([
        ...(proposal.chapterDigest.tropeTags ?? []),
        ...(brief.signatureActions ?? []),
        ...(proposal.detectedActionTags ?? []),
      ]),
    );
    proposal.chapterDigest.tropeTags = mergedTropeTags;
    if (exploredSamplesInRun.size > 0) {
      proposal.chapterDigest.exploredSampleRefs = Array.from(
        new Set([
          ...(proposal.chapterDigest.exploredSampleRefs ?? []),
          ...exploredSamplesInRun,
        ]),
      );
    }
  }

  /**
   * v7.5 (3.2): Bounded, volume-scoped entity summary for Extractor so token cost stays O(1) at 1000+ chapters.
   * Priority: (1) All entities referenced in brief, (2) Active entities in current volume (cap 28),
   * (3) Historical/dormant entities whose canonicalName or alias appears in the draft prose (cap 15).
   */
  private buildScopedExtractorEntitiesSummary(
    brief: NonNullable<ChapterRunRecord["brief"]>,
    draftContent: string,
    currentVolume: number,
  ): string {
    const allEntities = this.store.listEntities();
    const byId = new Map(allEntities.map((e) => [e.id, e]));
    const selected = new Map<string, (typeof allEntities)[number]>();

    const briefIds = new Set<string>([
      ...(brief.stageId ? [brief.stageId] : []),
      ...(brief.povConfig?.povEntityId ? [brief.povConfig.povEntityId] : []),
      ...(brief.activeStageMap.currentLocationId
        ? [brief.activeStageMap.currentLocationId]
        : []),
      ...brief.activeStageMap.activeLocalFactionIds,
      ...brief.beats.scenes.flatMap((s) => [
        s.locationId,
        ...s.participantIds,
        ...(s.focusCastIds ?? []),
      ]),
    ]);
    for (const id of briefIds) {
      const ent = byId.get(id);
      if (ent) selected.set(ent.id, ent);
    }

    const tierRank: Record<string, number> = {
      protagonist: 0,
      major: 1,
      supporting: 2,
      minor: 3,
    };
    const activeInVolume = allEntities
      .filter(
        (e) =>
          !selected.has(e.id) &&
          e.lifecycle === "active" &&
          (e.scopeVolume === undefined || e.scopeVolume === currentVolume),
      )
      .sort(
        (a, b) =>
          (tierRank[a.tier] ?? 3) - (tierRank[b.tier] ?? 3) ||
          b.lastSeenChapter - a.lastSeenChapter,
      )
      .slice(0, 28);
    for (const ent of activeInVolume) {
      selected.set(ent.id, ent);
    }

    // Recall any historical/dormant/deceased entities explicitly mentioned in prose (cap 15)
    let recalledCount = 0;
    for (const ent of allEntities) {
      if (selected.has(ent.id) || recalledCount >= 15) continue;
      const names = [ent.canonicalName, ...(ent.aliases ?? [])].filter(
        (n) => n && n.trim().length >= 2,
      );
      if (names.some((n) => draftContent.includes(n))) {
        selected.set(ent.id, ent);
        recalledCount += 1;
      }
    }

    return Array.from(selected.values())
      .map(
        (e) =>
          `[${e.id}] ${e.canonicalName} (${e.type}/${e.tier}/${e.lifecycle}): ${e.briefCard}`,
      )
      .join("\n");
  }

  /**
   * P-2: When committing the penultimate chapter of an arc, asynchronously pre-plan
   * the next arc's outline cards in the background so arc transitions incur zero blocking latency.
   */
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

    const task = this.ensureRollingOutlineCard(nextArc.chapterRange[0])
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
    const isFinalArcOfVolume =
      arcPlans.length > 0 &&
      targetArc.arcId === arcPlans[arcPlans.length - 1]?.arcId;

    let repairViolations;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const cards = await this.roleRunner.runOutlineDryRunner({
        draft: draftSnapshot,
        template,
        targetArcs: [targetArc],
        startStoryTime: prevChapter?.exitAnchor.storyTime,
        repairViolations,
        unintroducedCharacterIds:
          unintroducedCharacterIds.length > 0
            ? unintroducedCharacterIds
            : undefined,
        signal,
        onStream: runId ? (delta) => this.emitStreamDelta(runId, delta) : undefined,
      });
      const report = checkOutlineDryRun(cards, [targetArc], template, {
        maxConsecutiveSameStage:
          this.config.genesis?.maxConsecutiveSameStage ?? 2,
        motifBudget: authorProfile.motifBudget,
        leadEntityIds: leadIds,
        unintroducedCharacterIds:
          isFinalArcOfVolume && unintroducedCharacterIds.length > 0
            ? unintroducedCharacterIds
            : undefined,
      });
      this.store.upsertOutlineChapterCards(cards, chapterNumber - 1);
      if (report.passed || attempt === 2) {
        return;
      }
      repairViolations = report.violations.filter((v) => v.severity === "blocker");
    }
  }

  private async checkAndEscalateTimeDrift(
    chapterNumber: number,
    volumeNumber: number,
    arcId: string,
    storyTime: ChapterRecord["storyTime"],
    signal?: AbortSignal,
  ): Promise<void> {
    if (!this.blueprintMachine || this.triggeredDriftForArcs.has(arcId)) {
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

    this.triggeredDriftForArcs.add(arcId);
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
