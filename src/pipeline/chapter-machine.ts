import { randomUUID } from "node:crypto";
import type { IsolatedRoleAgentRunner } from "../agents/index.js";
import type { ContextCompiler } from "../context/index.js";
import type {
  AuditReport,
  AuditViolation,
  ChapterDraftPayload,
  ChapterRecord,
  ChapterRunRecord,
  ChapterRunStage,
  NoveConfig,
} from "../domain/index.js";
import type { DerivedEmbeddingIndexer } from "../embedding/index.js";
import type { MemoryService } from "../memory/index.js";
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
import { ProseStyleScanner } from "../quality/index.js";
import type { EngineEventBus } from "./event-bus.js";

export class ChapterStateMachine {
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
    const exploredSamplesInRun = new Set<string>();

    try {
      while (true) {
        signal?.throwIfAborted();
        this.assertBookReadyForChapterExecution();

        switch (run.stage) {
          case "CREATED":
          case "PLANNING_BEAT": {
            this.transitionStage(run, "PLANNING_BEAT");
            const directorInput = this.contextCompiler.compileDirectorInput(
              run.chapterNumber,
            );
            const brief = await this.roleRunner.runDirector({
              targetChapterNumber: run.chapterNumber,
              invariantsSection: directorInput.invariantsSection,
              activeIndexSection: directorInput.activeIndexSection,
              userPrompt: directorInput.userPrompt,
              rejectionFeedback: rejectionFeedbackForDirector,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });
            rejectionFeedbackForDirector = undefined;

            // 1. Force host hydration of prevExitState for Ch.2+ so Writer & Extractor never lose continuity or storyTime
            if (run.chapterNumber > 1) {
              const prevCh = this.memory.getChapter(run.chapterNumber - 1);
              if (prevCh?.exitAnchor) {
                brief.continuityAnchor.prevExitState = prevCh.exitAnchor;
              }
            }

            // 2. Sanitize scene.participantIds to exclude factions/locations/artifacts
            for (const scene of brief.beats.scenes) {
              scene.participantIds = scene.participantIds.filter((pid) => {
                const existing = this.store.getEntityById(pid);
                const inferredType = inferCanonicalEntityType(
                  pid,
                  existing?.canonicalName ?? pid,
                  existing?.type,
                );
                return inferredType === "character";
              });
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
            const qualityReport = this.styleScanner.scan(run.draft.content, {
              customCliches,
              cooledMotifs,
              targetGenre:
                this.memory.getConstitution()?.styleGuide.join(" ") ?? "",
            });
            run.styleQualityReport = qualityReport;
            if (run.initialAiToneScore === undefined) {
              run.initialAiToneScore = qualityReport.aiToneScore;
            }

            const maxStyleRounds = 2;
            const currentRound = run.styleEditRound ?? 0;

            if (
              qualityReport.aiToneScore > 28 &&
              qualityReport.offendingSpans.length > 0 &&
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

            let revisedContent = run.draft.content;
            const appliedList = [...(run.styleReplacements ?? [])];
            for (const rep of proposal.replacements) {
              if (
                rep.original &&
                rep.revised &&
                revisedContent.includes(rep.original)
              ) {
                revisedContent = revisedContent.replaceAll(
                  rep.original,
                  rep.revised,
                );
                appliedList.push(rep);
              }
            }
            run.styleReplacements = appliedList;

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
            const participatingEntitiesSummary = this.summarizeParticipatingEntities(
              run.brief.beats.scenes.flatMap((s) => s.participantIds),
              run.chapterNumber - 1,
            );

            const auditReport = await this.roleRunner.runAuditor({
              invariantsSection,
              brief: run.brief,
              draft: run.draft,
              participatingEntitiesSummary,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });

            run.auditReport = auditReport;
            this.store.saveChapterRun(run);

            const hasActionableHardViolations = auditReport.violations.some(
              (v) => v.severity === "blocker" || v.severity === "major",
            );

            if (auditReport.verdict === "PASS" || !hasActionableHardViolations) {
              this.transitionStage(run, "EXTRACTING_DELTA");
              break;
            }

            if (
              auditReport.verdict === "MINOR_REVISION" &&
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
            const existingEntitiesSummary = this.store
              .listEntities()
              .map(
                (e) =>
                  `[${e.id}] ${e.canonicalName} (${e.type}/${e.tier}/${e.lifecycle}): ${e.briefCard}`,
              )
              .join("\n");
            const activeForeshadowingSummary = this.store
              .listForeshadowing()
              .filter((f) => f.status === "open" || f.status === "hinted")
              .map((f) => `[${f.id}] ${f.title} (${f.status}): ${f.plantedSummary}`)
              .join("\n");

            const proposal = await this.roleRunner.runExtractor({
              brief: run.brief,
              draft: run.draft,
              existingEntitiesSummary,
              facetRegistry: this.store.getFacetRegistry(),
              activeForeshadowingSummary,
              signal,
              onStream: (delta) => this.emitStreamDelta(run.runId, delta),
            });

            this.normalizeProposalEntityReferences(
              proposal,
              run.brief,
              run.chapterNumber,
            );
            const mergedTropeTags = Array.from(
              new Set([
                ...(proposal.chapterDigest.tropeTags ?? []),
                ...(run.brief.signatureActions ?? []),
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

            // Hard canon conflict detected by deterministic verifier!
            if (run.revisionCount < this.config.budgets.maxRevisionsPerChapter) {
              run.revisionCount += 1;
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

  private requireRun(runId: string): ChapterRunRecord {
    const run = this.store.getChapterRun(runId);
    if (!run) {
      throw new Error(`未找到单章流程: ${runId}`);
    }
    return run;
  }
}
