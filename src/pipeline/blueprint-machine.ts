import { randomUUID } from "node:crypto";
import type { IsolatedRoleAgentRunner } from "../agents/index.js";
import type { ContextCompiler } from "../context/index.js";
import type {
  ArcPlan,
  BlueprintDepthMode,
  BlueprintRunMode,
  BlueprintRunRecord,
  BlueprintRunStage,
  BlueprintTriggerSource,
  ChapterOutlineCard,
  CanonConflictReport,
  ComplexityTriageReport,
  ConflictResolutionChoice,
  CreativeLibertyLevel,
  CrystallizedBlueprintDraft,
  DryRunViolation,
  GenesisInteractionMode,
  GenesisPitchOption,
  GenreBeatTemplate,
  NoveConfig,
  OutlineRegistry,
  PlanningCanonSnapshot,
  StateDeltaSpec,
  TruthBibleRecord,
  VolumeBalanceSheet,
  VolumePlan,
  WritersRoomCritiqueReport,
} from "../domain/index.js";
import type { TypedDecisionProvider } from "../decision/index.js";
import type { DerivedEmbeddingIndexer } from "../embedding/index.js";
import type { MemoryService } from "../memory/index.js";
import {
  applyChapterCardPatches,
  bindCardsToOutlineRegistry,
  buildSpatialGateOptions,
  checkOutlineDryRun,
  computeConflictEngineGuards,
  createInitialOutlineRegistry,
  describeAllocationSpec,
  evaluateArcConflictEngineCompliance,
  evaluateBlueprintComplexity,
  evaluateGenesisSlotGate,
  evaluateInterVolumeTimeSpanScale,
  evaluateVolumeConflictEngineCompliance,
  evaluateVolumePatternOverlap,
  extractVolumeMechanicTerms,
  getGenreBeatTemplate,
  hydrateAndProjectPlanningState,
  normalizeDraftWithOutlineRegistry,
  normalizeKeyEventPolicies,
  normalizeCharacterSimRequirements,
  normalizeNarrativeFocus,
  normalizeTimeTransitions,
  renderArcTextureAndEngineContract,
  renderPlanningTrackLedger,
  renderPlanningWorldSnapshot,
  sizeAndSplitArcs,
  stampArcWithRegistry,
  type PlanningStateProjection,
} from "../outline/index.js";
import { ProseStyleScanner } from "../quality/index.js";
import {
  estimateTokens,
  sha256Hex,
  type NovelSqliteStore,
  type OutboxProjector,
} from "../storage/index.js";
import type { EngineEventBus } from "./event-bus.js";
import {
  evaluateOutlineCandidateSemantics,
  getStage1DeterministicRepairViolations,
  hasUndismissibleDeterministicIssues,
  normalizeCandidateSemantics,
  semanticIssuesToDryRunViolations,
} from "./outline-candidate-gate.js";

export class BlueprintStateMachine {
  private readonly styleScanner = new ProseStyleScanner();
  /** Staged OutlineRegistry per active blueprint runId until ACID commit */
  private readonly stagedRegistries = new Map<string, OutlineRegistry>();
  private readonly revalidatingRuns = new Set<string>();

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
      blueprintDepth?: BlueprintDepthMode;
      creativeLiberty?: CreativeLibertyLevel;
      templateId?: string;
      skillIds?: string[];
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

    let templateId =
      options.templateId ?? this.config.genesis?.defaultTemplateId;

    // Semantic seed triage via System One decision model (overrides brittle keyword regex when confident)
    const semanticTriage =
      options.mode === "genesis" &&
      options.initialInput?.trim() &&
      this.decisionProvider?.isEnabled()
        ? await this.decisionProvider.triageGenesisSeed(
            options.initialInput.trim(),
            signal,
          )
        : null;
    if (!options.templateId && semanticTriage && semanticTriage.archetypeConfidence >= 0.7) {
      templateId =
        semanticTriage.archetype === "romance_dual_lead"
          ? "romance_v1"
          : semanticTriage.archetype === "solo_progression"
            ? "solo_progression_v1"
            : semanticTriage.archetype === "dialectic_arena_summit"
              ? "dialectic_arena_v1"
              : "general_ensemble_v1";
    }
    if (!templateId) {
      throw new Error(
        "尚未确定题材节拍包：请显式选择 templateId，或启用 System One 完成高置信分诊。",
      );
    }

    const normalizedExplicitSkills =
      this.contextCompiler.skillRegistry.normalizeSkillIds(options.skillIds);
    const now = Date.now();
    const run: BlueprintRunRecord = {
      runId: `bp_${now}_${randomUUID().slice(0, 8)}`,
      mode: options.mode,
      interactionMode,
      blueprintDepth: options.blueprintDepth ?? "auto",
      creativeLiberty,
      templateId,
      ...(semanticTriage
        ? {
            semanticTriage,
            semanticTriageInputHash: sha256Hex(options.initialInput?.trim() ?? ""),
          }
        : {}),
      ...(normalizedExplicitSkills.length > 0
        ? { activeSkillIds: normalizedExplicitSkills }
        : {}),
      baseChapter,
      triggerSource: options.triggerSource ?? "author",
      stage: "INIT",
      dialogueHistory: [],
      createdAt: now,
      updatedAt: now,
    };

    this.store.saveBlueprintRun(run);

    // Proposal-First & Autopilot Genesis / Inter-Volume Fractal Genesis v2 entry
    if (
      (options.mode === "genesis" || options.mode === "inter_volume_genesis") &&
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
        const skillCatalog =
          this.contextCompiler.skillRegistry.renderCatalogForSelection();
        const generated = await this.roleRunner.runGenesisPitchGenerator({
          seedInput,
          template,
          creativeLiberty,
          skillCatalog: skillCatalog || undefined,
          signal,
          onStream: this.emitStream(run.runId),
        });
        run.pitchOptions = generated.pitches;
        run.intentDelta = generated.intentDelta;
        const recommendedPitch =
          generated.pitches.find((p) => p.recommended) ?? generated.pitches[0];
        const initialTriage = evaluateBlueprintComplexity({
          seedInput,
          selectedPitch: recommendedPitch,
          intentDelta: generated.intentDelta,
          templateId,
          semanticAssessment: semanticTriage ?? undefined,
        });
        run.complexityTriage = initialTriage;
        this.store.saveBlueprintRun(run);

        if (interactionMode === "autopilot_test") {
          // Unattended mode: invoke isolated SimulatedAuthorAgent to genuinely review pitches,
          // critique time horizon & cast ecology, and verify/override blueprint depth.
          const simReview = await this.roleRunner.runSimulatedAuthorPitchReview({
            seedInput,
            pitches: generated.pitches,
            template,
            triage: initialTriage,
            round: 1,
            signal,
            onStream: this.emitStream(run.runId),
          });
          run.dialogueHistory.push({
            role: "author",
            content: `[模拟作者讨论] ${simReview.dialogueSummary} | 深度档位=${simReview.depthOverride ?? initialTriage.recommendedDepth} | 调整要求：${simReview.adjustmentFeedback}`,
            timestamp: Date.now(),
          });
          run.simulatedAuthorNotes = [
            ...(run.simulatedAuthorNotes ?? []),
            `立项协商: ${simReview.dialogueSummary} (深度=${simReview.depthOverride ?? initialTriage.recommendedDepth}; ${simReview.adjustmentFeedback})`,
          ];
          this.store.saveBlueprintRun(run);

          await this.selectPitch(
            run.runId,
            simReview.selectedPitchId,
            simReview.adjustmentFeedback,
            simReview.depthOverride,
            signal,
          );
          let refreshed = this.requireRun(run.runId);
          if (refreshed.stage === "PREFLIGHT_REVIEW" && refreshed.crystallizedDraft) {
            const preflight =
              await this.roleRunner.runSimulatedAuthorPreflightReview({
                draft: refreshed.crystallizedDraft,
                slotGateReport: refreshed.slotGateReport,
                dryRunReport: refreshed.dryRunReport,
                sampleProse: refreshed.sampleProse,
                signal,
                onStream: this.emitStream(run.runId),
              });
            refreshed.simulatedAuthorNotes = [
              ...(refreshed.simulatedAuthorNotes ?? []),
              ...preflight.notes.map((n) => `Pre-flight核验: ${n}`),
            ];
            refreshed.dialogueHistory.push({
              role: "author",
              content: `[模拟作者 Pre-flight 核验] approved=${preflight.approved} | ${preflight.notes.join("；")}`,
              timestamp: Date.now(),
            });
            this.store.saveBlueprintRun(refreshed);

            if (!preflight.approved) {
              await this.selectPitch(
                run.runId,
                simReview.selectedPitchId,
                `[Pre-flight 打回重修] ${preflight.notes.join("；")}`,
                simReview.depthOverride,
                signal,
              );
              refreshed = this.requireRun(run.runId);
            }
            if (refreshed.stage === "PREFLIGHT_REVIEW") {
              return await this.approveAndCommit(run.runId);
            }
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
    depthOverride?: "light" | "writers_room",
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (!run.pitchOptions || run.pitchOptions.length === 0) {
      throw new Error(`蓝图流程 ${runId} 没有可选的立项提案 (pitchOptions)。`);
    }
    const chosen =
      run.pitchOptions.find((p) => p.pitchId === pitchId) ?? run.pitchOptions[0]!;
    run.selectedPitchId = chosen.pitchId;
    // Clear stale dry-run artifacts whenever selectPitch expands a brand-new blueprint draft
    // (e.g. after a Pre-flight revision request), while preserving resumeFromDryRun semantics.
    run.dryRunCards = undefined;
    run.dryRunReport = undefined;
    run.semanticAudit = undefined;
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

      // 0. Deterministic Complexity Triage + Explicit Override -> Optional Adversarial Writers' Room (max 2 rounds)
      const triage = evaluateBlueprintComplexity({
        seedInput,
        selectedPitch: chosen,
        intentDelta: run.intentDelta,
        templateId: template.templateId,
        semanticAssessment: run.semanticTriage,
      });
      const resolvedDepth: "light" | "writers_room" =
        run.blueprintDepth === "light" || run.blueprintDepth === "writers_room"
          ? run.blueprintDepth
          : (depthOverride ?? triage.recommendedDepth);
      run.complexityTriage = triage;
      run.resolvedDepth = resolvedDepth;
      this.store.saveBlueprintRun(run);

      let truthBible: TruthBibleRecord | undefined = run.truthBible;
      if (resolvedDepth === "writers_room" && !truthBible) {
        truthBible = await this.runWritersRoomPipeline(
          run,
          chosen,
          template,
          triage,
          seedInput,
          feedback,
          signal,
        );
      }

      // 1. EXPANDING_LAYERS + SLOT_GATING (with up to 2 deterministic repair retries)
      let draft: CrystallizedBlueprintDraft | undefined;
      let repairFeedback: string[] | undefined;
      let stagedRegistry: OutlineRegistry | undefined;

      if (run.mode === "inter_volume_genesis") {
        const existingProfile = this.store.getAuthorProfile();
        const existingConstitution = this.store.getConstitution();
        const existingRoadmap = this.store.getBookRoadmap();
        const existingVols = this.store.getVolumePlans();
        const existingArcs = this.store.getArcPlans();
        if (!existingProfile || !existingConstitution || !existingRoadmap) {
          throw new Error("跨卷立项缺少已提交的开书基线。");
        }
        const completedVolNum =
          existingVols[existingVols.length - 1]?.volumeNumber ?? 1;
        const targetVolNum = run.targetVolumeNumber ?? completedVolNum + 1;
        run.targetVolumeNumber = targetVolNum;
        const latestCh = Math.max(
          this.store.getLatestCommittedChapterNumber(),
          existingVols[existingVols.length - 1]?.chapterRange[1] ?? 0,
        );
        const volStart = latestCh + 1;
        const totalTarget = existingProfile.targetTotalChapters || 300;
        const remainingChapters = Math.max(16, totalTarget - latestCh);
        const avgVolSpan =
          existingVols.length > 0
            ? Math.round(
                existingVols.reduce(
                  (s, v) => s + (v.chapterRange[1] - v.chapterRange[0] + 1),
                  0,
                ) / existingVols.length,
              )
            : 60;
        const clampedVolSpan =
          remainingChapters <= Math.max(60, Math.round(avgVolSpan * 1.35))
            ? remainingChapters
            : Math.min(Math.max(40, avgVolSpan), remainingChapters);
        const volEnd = Math.min(totalTarget, volStart + clampedVolSpan - 1);
        const balanceSheet = this.buildVolumeBalanceSheet(completedVolNum);
        const planningSnapshot = this.contextCompiler.compilePlanningCanonSnapshot(
          this.store.getLatestCommittedChapterNumber(),
          targetVolNum,
          { targetChapterRange: [volStart, volEnd] },
        );
        const volumeSkillIds = this.contextCompiler.skillRegistry.normalizeSkillIds(
          run.activeSkillIds,
        );
        const interVolSkillGuidance =
          this.contextCompiler.skillRegistry.compilePhaseGuidance({
            phase: "planning",
            bookSkillIds: existingProfile.activeSkillIds ?? [],
            volumeSkillIds,
            maxTotalTokens: 600,
          }).text;
        const deceasedSet = new Set(balanceSheet.deceasedEntityIds);

        for (let attempt = 1; attempt <= 3; attempt++) {
          this.transitionStage(run, "EXPANDING_LAYERS");
          const expanded = await this.roleRunner.runNextVolumeLayerExpander({
            balanceSheet,
            planningSnapshot,
            selectedPitch: chosen,
            template,
            facetRegistry: this.store.getFacetRegistry(),
            targetVolumeNumber: targetVolNum,
            targetChapterRange: [volStart, volEnd],
            authorDirection: feedback,
            truthBible,
            skillGuidance: interVolSkillGuidance || undefined,
            repairFeedback,
            signal,
            onStream: this.emitStream(run.runId),
          });
          if (volumeSkillIds.length > 0) {
            expanded.volumePlan.volumeSkillIds = volumeSkillIds;
          }

          const sizedArcs = sizeAndSplitArcs(expanded.arcPlans, {
            maxChaptersPerArc,
            minEditableChapter: volStart,
            startChapterCursor: volStart,
            startArcOrder: (existingArcs[existingArcs.length - 1]?.arcOrder ?? existingArcs.length) + 1,
          }).map((a) => ({
            ...a,
            volumeNumber: targetVolNum,
            effectiveFromChapter: volStart,
          }));

          // Keep current phase's chapter/day estimate aligned with the live expanded volumePlan
          // so BookRoadmap never holds stale Ch.0 day estimates conflicting with actual Vol 1..V-1 canon.
          const syncedPhases = (existingRoadmap.phases ?? []).map((ph) => {
            if (ph.phaseIndex === targetVolNum) {
              const volDays = expanded.volumePlan.timeSpanBudget
                ? Math.max(
                    1,
                    expanded.volumePlan.timeSpanBudget.expectedEndDay -
                      expanded.volumePlan.timeSpanBudget.expectedStartDay +
                      1,
                  )
                : ph.estimatedTimeSpanDays;
              return {
                ...ph,
                estimatedChapterSpan: [volStart, volEnd] as [number, number],
                ...(volDays !== undefined ? { estimatedTimeSpanDays: volDays } : {}),
              };
            }
            return ph;
          });

          draft = {
            effectiveFromChapter: volStart,
            authorProfile: {
              ...existingProfile,
              updatedAtChapter: volStart,
              characterCards: [
                ...(existingProfile.characterCards ?? []),
                ...expanded.newCharacterCards,
              ],
              stageCatalog: [
                ...(existingProfile.stageCatalog ?? []),
                ...expanded.newStageCatalog,
              ],
            },
            constitution: existingConstitution,
            facetRegistry: this.store.getFacetRegistry(),
            bookRoadmap: {
              ...existingRoadmap,
              phases: syncedPhases,
              updatedAtChapter: volStart,
              ...(truthBible ? { truthBible } : {}),
            },
            volumePlans: [expanded.volumePlan],
            arcPlans: sizedArcs,
            seedEntities: expanded.newEntities,
            seedFacts: [],
            seedForeshadowing: expanded.newForeshadowing,
            seedWikiPages: [],
            ...(truthBible ? { truthBible } : {}),
          };

          const normRes = normalizeDraftWithOutlineRegistry(
            draft,
            this.store.getOutlineRegistry(),
            template,
            existingArcs,
          );
          stagedRegistry = normRes.registry;
          this.stagedRegistries.set(run.runId, stagedRegistry);
          if (expanded.constitutionPatch) {
            run.constitutionPatch = expanded.constitutionPatch;
          }

          // Hydrate character genders from newCharacterCards / `[男]`/`[女]` markers before SlotGate
          const newCardGenderById = new Map(
            expanded.newCharacterCards
              .filter((c) => c.gender && c.gender !== "unspecified")
              .map((c) => [c.entityId, c.gender!]),
          );
          for (const ent of draft.seedEntities) {
            if (
              ent.type === "character" &&
              (!ent.gender || ent.gender === "unspecified")
            ) {
              const fromCard = newCardGenderById.get(ent.id);
              if (fromCard) {
                ent.gender = fromCard;
              }
            }
          }

          // Incremental inter-volume SlotGate checks
          this.transitionStage(run, "SLOT_GATING");
          const existingZones = new Set(
            (existingProfile.stageCatalog ?? [])
              .map((s) => s.zoneGroup?.trim().toLowerCase())
              .filter((z): z is string => Boolean(z)),
          );
          const requiresZoneGroups = existingZones.size >= 2;
          const stagesMissingZone = requiresZoneGroups
            ? expanded.newStageCatalog.filter((s) => !s.zoneGroup?.trim())
            : [];
          const charsMissingGender = draft.seedEntities.filter(
            (e) =>
              e.type === "character" &&
              (!e.gender || e.gender === "unspecified"),
          );
          const proposedVolText = [
            expanded.volumePlan.title,
            expanded.volumePlan.coreConflict,
            expanded.volumePlan.climaxTarget,
            expanded.volumePlan.archetypePlan?.coreResolutionPattern ?? "",
            expanded.volumePlan.archetypePlan?.climaxMechanism ?? "",
            ...draft.arcPlans.map((a) => `${a.title} ${a.coreProblem} ${a.exitGoal}`),
          ].join(" ");
          const bookwideNames = this.store
            .listEntities()
            .filter((e) => e.tier === "protagonist" || e.tier === "major")
            .map((e) => e.canonicalName);
          const patternOverlap = evaluateVolumePatternOverlap({
            proposedText: proposedVolText,
            differentiationNote:
              expanded.volumePlan.archetypePlan?.differentiationNote,
            previousVolumes: balanceSheet.recentVolumeArchetypeBlacklist,
            allowedBookwideTerms: bookwideNames,
          });

          const arcRangeIssues: string[] = [];
          if (draft.arcPlans.length < 2) {
            arcRangeIssues.push(`仅规划了 ${draft.arcPlans.length} 幕（至少 2 幕）`);
          }
          if (draft.arcPlans[0]?.chapterRange[0] !== volStart) {
            arcRangeIssues.push(
              `首幕起始章=${draft.arcPlans[0]?.chapterRange[0] ?? "?"}，必须等于 ${volStart}`,
            );
          }
          for (const a of draft.arcPlans) {
            const sp = a.chapterRange[1] - a.chapterRange[0] + 1;
            const dCnt = a.requiredDeltas?.length ?? 0;
            if (sp > maxChaptersPerArc) {
              arcRangeIssues.push(`${a.arcId} 章数=${sp} 超过上限 ${maxChaptersPerArc}`);
            }
            if (a.chapterRange[1] > volEnd) {
              arcRangeIssues.push(`${a.arcId} 终点 ${a.chapterRange[1]} 超出卷末 ${volEnd}`);
            }
            if (dCnt < Math.max(3, sp)) {
              arcRangeIssues.push(
                `${a.arcId} [${a.chapterRange[0]}..${a.chapterRange[1]}]（${sp}章）仅 ${dCnt} 条 requiredDeltas，必须 >= ${Math.max(3, sp)} 条！`,
              );
            }
          }
          const matchingPhaseForTime = (existingRoadmap.phases ?? []).find(
            (ph) => ph.phaseIndex === targetVolNum,
          );
          const volumeTimeScale = evaluateInterVolumeTimeSpanScale({
            volumePlan: expanded.volumePlan,
            timeHorizon: existingProfile.timeHorizon ?? existingRoadmap.timeHorizon,
            phaseEstimatedDays: matchingPhaseForTime?.estimatedTimeSpanDays,
            recommendedTimeSpanDays: balanceSheet.recommendedTimeSpanDays,
            isFinalVolume: volEnd >= totalTarget,
          });
          const previousVolumes = this.store
            .getVolumePlans()
            .filter((v) => v.volumeNumber < targetVolNum);
          const previousClosingArc = existingArcs
            .filter((a) => a.volumeNumber < targetVolNum)
            .sort((a, b) => a.chapterRange[1] - b.chapterRange[1])
            .at(-1);
          const volumeConflictEngineCheck = evaluateVolumeConflictEngineCompliance({
            volume: expanded.volumePlan,
            initialArcs: draft.arcPlans,
            previousVolumes,
            previousClosingArc,
            templateId: template.templateId,
          });
          const checks = [
            {
              slotId: "vol_range",
              label: `第 ${targetVolNum} 卷章号与前两幕范围`,
              passed: arcRangeIssues.length === 0,
              detail:
                arcRangeIssues.length === 0
                  ? `新卷 [${volStart}..${volEnd}]，规划了 ${draft.arcPlans.length} 幕`
                  : `新卷 [${volStart}..${volEnd}] 存在以下问题：${arcRangeIssues.join("；")}`,
            },
            {
              slotId: "no_deceased_reuse",
              label: "亡者黑名单隔离",
              passed:
                !draft.seedEntities.some((e) => deceasedSet.has(e.id)) &&
                !draft.arcPlans.some((a) =>
                  (a.requiredDeltas ?? []).some((d) => deceasedSet.has(d.subjectId)),
                ),
              detail: "不得在新卷实体或 Delta 中复活已死亡角色",
            },
            {
              slotId: "new_stages_and_cast",
              label: "新卷独立舞台与配角",
              passed:
                expanded.newStageCatalog.length >= 2 &&
                expanded.newEntities.length >= 2,
              detail: `新舞台 ${expanded.newStageCatalog.length} 个、新实体 ${expanded.newEntities.length} 个`,
            },
            {
              slotId: "vault_awakening",
              label: "跨卷长线伏笔唤醒",
              passed:
                balanceSheet.longArcVaultToAwaken.length === 0 ||
                expanded.awakenedVaultIds.length >= 1 ||
                draft.arcPlans.some(
                  (a) => (a.expectedPayoffForeshadowingIds?.length ?? 0) > 0,
                ),
              detail:
                balanceSheet.longArcVaultToAwaken.length === 0
                  ? "无待唤醒跨卷伏笔"
                  : `已唤醒 ${expanded.awakenedVaultIds.length} 条 LongArcVault 伏笔`,
            },
            ...(requiresZoneGroups
              ? [
                  {
                    slotId: "stage_zone_group",
                    label: "多隔离域舞台 zoneGroup 完整性",
                    passed: stagesMissingZone.length === 0,
                    detail:
                      stagesMissingZone.length === 0
                        ? `全部 ${expanded.newStageCatalog.length} 个新舞台均已标注 zoneGroup`
                        : `以下新舞台缺失 zoneGroup（必须标 "world_v${targetVolNum}" 或 "hub"）：${stagesMissingZone.map((s) => `${s.name}(${s.entityId})`).join("、")}`,
                  },
                ]
              : []),
            {
              slotId: "character_gender",
              label: "新角色性别锚定 (gender)",
              passed: charsMissingGender.length === 0,
              detail:
                charsMissingGender.length === 0
                  ? "所有新增角色均已明确标注 gender"
                  : `以下新增角色缺失 gender（必须填 male | female | other）：${charsMissingGender.map((c) => `${c.canonicalName}(${c.id})`).join("、")}`,
            },
            {
              slotId: "open_pattern_differentiation",
              label: "跨卷破局手段反同构校验（开放式已写黑名单）",
              passed: patternOverlap.passed,
              detail: patternOverlap.detail,
            },
            {
              slotId: "volume_time_budget_scale",
              label: "新卷时间跨度尺度校验（防长周期塌缩）",
              passed: volumeTimeScale.passed,
              detail: volumeTimeScale.detail,
            },
            {
              slotId: "volume_conflict_engine_rotation",
              label: "跨卷主冲突引擎与前两幕玩法轮换",
              passed: volumeConflictEngineCheck.passed,
              detail: volumeConflictEngineCheck.detail,
            },
          ];
          const missingSlotIds = checks.filter((c) => !c.passed).map((c) => c.slotId);
          run.crystallizedDraft = draft;
          run.slotGateReport = {
            passed: missingSlotIds.length === 0,
            checks,
            missingSlotIds,
          };
          this.store.saveBlueprintRun(run);
          if (missingSlotIds.length === 0) {
            break;
          }
          repairFeedback = checks
            .filter((c) => !c.passed)
            .map((c) => `${c.label}: ${c.detail}`);
          if (attempt === 3) {
            throw new Error(
              `跨卷立项门禁连续 3 轮未通过：${repairFeedback.join("；")}`,
            );
          }
        }

        if (!draft) {
          throw new Error("跨卷蓝图展开结果为空");
        }

        // Dry-run new volume's first 2 arcs with full live Canon context
        await this.runDryOutlineGate(
          run,
          draft,
          template.templateId,
          maxConsecutiveSameStage,
          signal,
          {
            targetArcs: draft.arcPlans.slice(0, 1),
            planningSnapshot,
            outlineRegistry: stagedRegistry,
            volumePlan: draft.volumePlans[0],
          },
        );
        if (run.stage === "NEEDS_HUMAN") return run;

        return await this.finalizeCrystallizedDraft(run, draft, signal);
      }

      const resolvedBookSkillIds =
        this.contextCompiler.skillRegistry.normalizeSkillIds([
          ...(run.activeSkillIds ?? []),
          ...(chosen.recommendedSkillIds ?? []),
        ]);
      if (resolvedBookSkillIds.length > 0) {
        run.activeSkillIds = resolvedBookSkillIds;
        this.store.saveBlueprintRun(run);
      }
      const genesisSkillGuidance =
        this.contextCompiler.skillRegistry.compilePhaseGuidance({
          phase: "genesis",
          bookSkillIds: resolvedBookSkillIds,
          maxTotalTokens: 600,
        }).text;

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
          truthBible,
          skillGuidance: genesisSkillGuidance || undefined,
          slotRepairFeedback: repairFeedback,
          signal,
          onStream: this.emitStream(run.runId),
        });
        if (resolvedBookSkillIds.length > 0) {
          draft.authorProfile.activeSkillIds = resolvedBookSkillIds;
        }

        // Apply ArcSizer immediately to enforce <= maxChaptersPerArc
        draft.arcPlans = sizeAndSplitArcs(draft.arcPlans, {
          maxChaptersPerArc,
        });
        const normRes = normalizeDraftWithOutlineRegistry(
          draft,
          this.store.getOutlineRegistry(),
          template,
        );
        stagedRegistry = normRes.registry;
        this.stagedRegistries.set(run.runId, stagedRegistry);

        // Schema-Driven multi-entity & structured dossier expansion:
        // 1) Expand nested factions/polities (e.g. 28 star systems with `part_of` hierarchy) when requested or when faction json_object facet exists
        const requestedMinFactions = triage.requestedMinFactions ?? 0;
        const factionDossierFacet = draft.facetRegistry.find(
          (f) =>
            f.valueType === "json_object" &&
            f.targetEntityTypes.includes("faction"),
        );
        if (
          factionDossierFacet &&
          (requestedMinFactions > 0 || triage.requiresHierarchyTopology)
        ) {
          const targetFactionCount = Math.max(
            requestedMinFactions,
            draft.seedEntities.filter((e) => e.type === "faction").length,
          );
          let facBatchIdx = 1;
          while (facBatchIdx <= 4) {
            const currentFactions = draft.seedEntities.filter(
              (e) => e.type === "faction",
            );
            const hasFacDossier = new Set(
              draft.seedFacts
                .filter(
                  (f) =>
                    f.predicate ===
                    `custom_facet:${factionDossierFacet.facetKey}`,
                )
                .map((f) => f.subjectId),
            );
            const missingFacDossier = currentFactions.filter(
              (f) => !hasFacDossier.has(f.id),
            );
            const facDeficit = Math.max(
              0,
              targetFactionCount - currentFactions.length,
            );
            if (facDeficit === 0 && missingFacDossier.length === 0) {
              break;
            }
            const expandedFacs =
              await this.roleRunner.runEntityDossierExpander({
                seedInput,
                draft,
                targetEntityType: "faction",
                targetFacetDef: factionDossierFacet,
                neededNewCount: Math.min(8, facDeficit),
                existingEntitiesMissingDossier: missingFacDossier.slice(0, 8),
                supportsHierarchyPartOf: true,
                truthBible,
                batchIndex: facBatchIdx,
                signal,
                onStream: this.emitStream(run.runId),
              });
            draft.seedEntities = [
              ...draft.seedEntities,
              ...expandedFacs.newEntities,
            ];
            draft.seedFacts = [...draft.seedFacts, ...expandedFacs.newFacts];
            facBatchIdx += 1;
          }
        }

        // 2) Expand characters & character structured dossiers (schema-driven: supports `character_loadout`, `delegate_profile`, or any custom json_object facet)
        const requestedMinCast = triage.requestedMinCast;
        const charDossierFacet = draft.facetRegistry.find(
          (f) =>
            f.valueType === "json_object" &&
            f.targetEntityTypes.includes("character"),
        );
        const requiresLegacyLoadout =
          charDossierFacet?.facetKey === "character_loadout" &&
          (triage.workstreams
            ? triage.workstreams.requiresPerCharLoadoutProb >= 0.75
            : template.templateId === "general_ensemble_v1");
        const requiresGenericCharDossier = Boolean(
          charDossierFacet && !requiresLegacyLoadout,
        );

        if (
          requestedMinCast > 6 ||
          requiresLegacyLoadout ||
          requiresGenericCharDossier
        ) {
          let batchIdx = 1;
          while (batchIdx <= 4) {
            const currentChars = draft.seedEntities.filter(
              (e) => e.type === "character",
            );
            const targetFacetKey = charDossierFacet?.facetKey ?? "character_loadout";
            const hasDossierSet = new Set(
              draft.seedFacts
                .filter((f) => f.predicate === `custom_facet:${targetFacetKey}`)
                .map((f) => f.subjectId),
            );
            const missingDossier =
              requiresLegacyLoadout || requiresGenericCharDossier
                ? currentChars.filter((c) => !hasDossierSet.has(c.id))
                : [];
            const deficit = Math.max(0, requestedMinCast - currentChars.length);
            if (deficit === 0 && missingDossier.length === 0) {
              break;
            }
            const expanded = requiresLegacyLoadout || !charDossierFacet
              ? await this.roleRunner.runCastRosterExpander({
                  seedInput,
                  draft,
                  neededNewCount: Math.min(7, deficit),
                  existingCharactersMissingLoadout: missingDossier.slice(0, 7),
                  truthBible,
                  batchIndex: batchIdx,
                  signal,
                  onStream: this.emitStream(run.runId),
                })
              : await this.roleRunner.runEntityDossierExpander({
                  seedInput,
                  draft,
                  targetEntityType: "character",
                  targetFacetDef: charDossierFacet,
                  neededNewCount: Math.min(7, deficit),
                  existingEntitiesMissingDossier: missingDossier.slice(0, 7),
                  supportsHierarchyPartOf: Boolean(triage.requiresHierarchyTopology),
                  truthBible,
                  batchIndex: batchIdx,
                  signal,
                  onStream: this.emitStream(run.runId),
                });
            draft.seedEntities = [...draft.seedEntities, ...expanded.newEntities];
            draft.seedFacts = [...draft.seedFacts, ...expanded.newFacts];
            batchIdx += 1;
          }
        }

        const effectiveStagePolicy =
          draft.authorProfile.stagePolicy ?? template.structuralRules.stagePolicy;
        this.transitionStage(run, "SLOT_GATING");
        const gateReport = evaluateGenesisSlotGate(draft, {
          templateId: template.templateId,
          maxChaptersPerArc,
          minCastCount: requestedMinCast,
          stagePolicy: effectiveStagePolicy,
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
        {
          targetArcs: draft.arcPlans.slice(0, 1),
          outlineRegistry: stagedRegistry,
          volumePlan: draft.volumePlans[0],
        },
      );
      if (run.stage === "NEEDS_HUMAN") return run;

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
   * Resumes a blueprint run that already passed EXPANDING_LAYERS + SLOT_GATING
   * (and SAMPLING_PROSE if genesis) directly from DRY_RUNNING_OUTLINE -> finalize -> commit (in autopilot_test).
   */
  async resumeFromDryRun(
    runId: string,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (!run.crystallizedDraft) {
      throw new Error(`蓝图流程 ${runId} 缺少 crystallizedDraft，无法从 DRY_RUNNING_OUTLINE 续跑。`);
    }
    const draft = run.crystallizedDraft;
    if (run.mode === "inter_volume_genesis") {
      const completedVolumeNumber =
        (run.targetVolumeNumber ?? draft.volumePlans[0]?.volumeNumber ?? 2) - 1;
      const volumeReport = this.store
        .getVolumeReconciliations()
        .find((report) => report.volumeNumber === completedVolumeNumber);
      if (volumeReport?.status !== "reconciled") {
        throw new Error(
          `第 ${completedVolumeNumber} 卷尚未通过卷级对账（当前=${volumeReport?.status ?? "missing"}），禁止从跨卷检查点续跑。`,
        );
      }
    }
    const template = getGenreBeatTemplate(
      draft.authorProfile.templateId ?? run.templateId,
    );
    const maxConsecutiveSameStage =
      this.config.genesis?.maxConsecutiveSameStage ?? 2;

    draft.authorProfile.keyEventPolicies = normalizeKeyEventPolicies(
      draft.authorProfile.keyEventPolicies,
    );
    if (run.mode === "genesis" || run.mode === "inter_volume_genesis") {
      run.slotGateReport = evaluateGenesisSlotGate(draft, {
        templateId: template.templateId,
        maxChaptersPerArc: this.config.genesis?.maxChaptersPerArc ?? 12,
        minCastCount: run.complexityTriage?.requestedMinCast,
      });
      if (!run.slotGateReport.passed) {
        throw new Error(
          `续跑前槽位重验未通过：${run.slotGateReport.missingSlotIds.join(",")}`,
        );
      }
    }

    // Clean any legacy dirty requiredDeltas & ensure OutlineRegistry is staged
    const normRes = normalizeDraftWithOutlineRegistry(
      draft,
      this.store.getOutlineRegistry(),
      template,
      this.store.getArcPlans(),
    );
    this.stagedRegistries.set(run.runId, normRes.registry);
    run.crystallizedDraft = draft;
    run.lastError = undefined;
    this.store.saveBlueprintRun(run);

    try {
      if (
        run.stage === "AUDITING_OUTLINE_SEMANTICS" &&
        run.dryRunReport?.passed &&
        (run.dryRunCards?.length ?? 0) > 0
      ) {
        run.semanticAudit = await this.evaluateSemanticCandidate(
          run,
          draft,
          run.dryRunCards,
          signal,
          run.dryRunReport.violations,
        );
        this.store.saveBlueprintRun(run);
        if (run.semanticAudit.passed) {
          if (run.mode === "arc_planning") {
            this.transitionStage(run, "PREFLIGHT_REVIEW");
            return await this.approveAndCommit(run.runId);
          }
          const finalized = await this.finalizeCrystallizedDraft(run, draft, signal);
          if (
            run.interactionMode === "autopilot_test" &&
            finalized.stage === "PREFLIGHT_REVIEW"
          ) {
            return await this.approveAndCommit(finalized.runId);
          }
          return finalized;
        }
        if ((run.dryRunReport.attempts ?? 0) >= 4) {
          this.transitionStage(run, "NEEDS_HUMAN");
          return run;
        }
      }
      const reusableCandidate =
        run.stage !== "NEEDS_HUMAN" &&
        run.dryRunReport?.passed &&
        (run.dryRunCards?.length ?? 0) > 0 &&
        run.semanticAudit?.passed === true &&
        run.semanticAudit.cardsHash === sha256Hex(JSON.stringify(run.dryRunCards));
      if (!reusableCandidate) {
        const planningSnapshot =
          run.mode === "genesis"
            ? undefined
            : this.contextCompiler.compilePlanningCanonSnapshot(
                this.store.getLatestCommittedChapterNumber(),
                run.targetVolumeNumber ?? draft.volumePlans[0]?.volumeNumber ?? 1,
              );
        await this.runDryOutlineGate(
          run,
          draft,
          template.templateId,
          maxConsecutiveSameStage,
          signal,
          {
            targetArcs: draft.arcPlans.slice(0, 1),
            planningSnapshot,
            outlineRegistry: normRes.registry,
            volumePlan: draft.volumePlans[0],
          },
        );
      }
      if (run.stage === "NEEDS_HUMAN") return run;
      if (run.mode === "arc_planning") {
        this.transitionStage(run, "PREFLIGHT_REVIEW");
        return await this.approveAndCommit(run.runId);
      }
      const finalized = await this.finalizeCrystallizedDraft(run, draft, signal);
      if (
        run.interactionMode === "autopilot_test" &&
        finalized.stage === "PREFLIGHT_REVIEW"
      ) {
        return await this.approveAndCommit(finalized.runId);
      }
      return finalized;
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

      let simSampleApproved = true;
      let simSampleFeedback = "";
      if (run.interactionMode === "autopilot_test") {
        const simReview = await this.roleRunner.runSimulatedAuthorSampleReview({
          seedInput: run.dialogueHistory[0]?.content ?? draft.bookRoadmap.coreTheme,
          sample: {
            sceneTitle: sample.sceneTitle,
            content: sample.content,
            aiToneScore: report.aiToneScore,
            dialogueRatio: report.dialogueRatio,
          },
          styleDna: draft.authorProfile.styleDna,
          signal,
          onStream: this.emitStream(run.runId),
        });
        simSampleApproved = simReview.approved;
        simSampleFeedback = simReview.feedback;
        run.simulatedAuthorNotes = [
          ...(run.simulatedAuthorNotes ?? []),
          `样章第${round}轮审读: approved=${simSampleApproved} (${simSampleFeedback})`,
        ];
      }

      run.sampleProse = {
        sceneTitle: sample.sceneTitle,
        content: sample.content,
        wordCount: sample.content.length,
        aiToneScore: report.aiToneScore,
        dialogueRatio: report.dialogueRatio,
        styleSummary: report.summary,
        revisionRound: round,
        approved: report.aiToneScore <= 25 && simSampleApproved,
        authorFeedback: simSampleFeedback || authorFeedback,
      };
      this.store.saveBlueprintRun(run);

      if (report.aiToneScore <= 25 && simSampleApproved) {
        break;
      }
      const spanHints = report.offendingSpans
        .slice(0, 6)
        .map((s) => s.originalText)
        .join("、");
      currentFeedback = [
        spanHints ? `消除AI病灶(${spanHints})` : "",
        simSampleFeedback ? `模拟作者意见: ${simSampleFeedback}` : "",
      ]
        .filter(Boolean)
        .join("；");
      round += 1;
    }
  }

  /**
   * Multi-agent Adversarial Writers' Room (max 2 rounds, strict isolation, single-writer Showrunner).
   * Step 1: Showrunner writes TruthBible (rules exploits + multi-side conspiracies + misdirection + fair clues + cast slots)
   * Step 2: Parallel isolated Faction Red-Teamers + Strictly-Blind Detective (NO spoilers!)
   * Step 3: Showrunner single-writer revision (converges early if fairPlayPassed && 0 blockerFlaws, hard cap = 2 rounds)
   * Step 4: SimulatedAuthor sign-off in autopilot_test
   */
  private async runWritersRoomPipeline(
    run: BlueprintRunRecord,
    selectedPitch: GenesisPitchOption,
    template: GenreBeatTemplate,
    triage: ComplexityTriageReport,
    seedInput: string,
    authorFeedback?: string,
    signal?: AbortSignal,
  ): Promise<TruthBibleRecord> {
    this.transitionStage(run, "WRITERS_ROOM");
    const reports: WritersRoomCritiqueReport[] = [...(run.writersRoomReports ?? [])];
    let truthBible: TruthBibleRecord | undefined;
    let lastCritique: WritersRoomCritiqueReport | undefined;

    for (let round = 1; round <= 2; round++) {
      truthBible = await this.roleRunner.runShowrunnerTruthBible({
        seedInput,
        selectedPitch,
        template,
        requestedMinCast: triage.requestedMinCast,
        authorFeedback,
        previousTruthBible: truthBible,
        critiqueReport: lastCritique,
        version: round,
        signal,
        onStream: this.emitStream(run.runId),
      });
      run.truthBible = truthBible;
      this.store.saveBlueprintRun(run);

      // Parallel isolated reviews: up to 4 core Faction Red-Teamers + Strictly-Blind Detective
      const sidesToTest = truthBible.sides.slice(0, 4);
      const [sideCritiques, blindDetective] = await Promise.all([
        Promise.all(
          sidesToTest.map((side) =>
            this.roleRunner.runFactionRedTeamer({
              seedInput,
              side,
              truthBible: truthBible!,
              round,
              signal,
              onStream: this.emitStream(run.runId),
            }),
          ),
        ),
        this.roleRunner.runBlindDetectiveAudit({
          seedInput,
          truthBible,
          round,
          signal,
          onStream: this.emitStream(run.runId),
        }),
      ]);

      const blockerCount = sideCritiques.reduce(
        (sum, c) => sum + c.blockerFlaws.length,
        0,
      );
      const converged = blindDetective.fairPlayPassed && blockerCount === 0;
      const roundReport: WritersRoomCritiqueReport = {
        round,
        sideCritiques,
        blindDetective,
        converged,
      };
      reports.push(roundReport);
      lastCritique = roundReport;
      run.writersRoomReports = reports;
      run.dialogueHistory.push({
        role: "agent",
        content: `[编剧室第${round}轮对抗] 红蓝军师硬伤=${blockerCount}处 | 盲测侦探: 误导生效=${blindDetective.misdirectionWorked}, 公平反推=${Math.round(blindDetective.deductionCoverageRatio * 100)}%, 通过=${blindDetective.fairPlayPassed} (${blindDetective.summary})`,
        timestamp: Date.now(),
      });
      this.store.saveBlueprintRun(run);

      if (converged) {
        break;
      }
      // If round 2 still didn't converge, do one final Showrunner synthesis incorporating Round 2 feedback
      // and re-verify with BlindDetective if fairPlayPassed was still false.
      if (round === 2) {
        truthBible = await this.roleRunner.runShowrunnerTruthBible({
          seedInput,
          selectedPitch,
          template,
          requestedMinCast: triage.requestedMinCast,
          authorFeedback,
          previousTruthBible: truthBible,
          critiqueReport: lastCritique,
          version: 3,
          signal,
          onStream: this.emitStream(run.runId),
        });
        run.truthBible = truthBible;
        if (!blindDetective.fairPlayPassed) {
          const recheckDetective = await this.roleRunner.runBlindDetectiveAudit({
            seedInput,
            truthBible,
            round: 3,
            signal,
            onStream: this.emitStream(run.runId),
          });
          lastCritique = {
            round: 3,
            sideCritiques: [],
            blindDetective: recheckDetective,
            converged: recheckDetective.fairPlayPassed,
          };
          reports.push(lastCritique);
          run.writersRoomReports = reports;
          run.dialogueHistory.push({
            role: "agent",
            content: `[编剧室终稿盲测复验] 误导生效=${recheckDetective.misdirectionWorked}, 公平反推=${Math.round(recheckDetective.deductionCoverageRatio * 100)}%, 通过=${recheckDetective.fairPlayPassed} (${recheckDetective.summary})`,
            timestamp: Date.now(),
          });
        }
        this.store.saveBlueprintRun(run);
      }
    }

    if (!truthBible) {
      throw new Error("编剧室未产出 TruthBibleRecord");
    }

    // Stage 4: SimulatedAuthor sign-off in autopilot_test (max 1 light polish)
    if (run.interactionMode === "autopilot_test") {
      const review = await this.roleRunner.runSimulatedAuthorTruthBibleReview({
        seedInput,
        truthBible,
        critiqueReports: reports,
        signal,
        onStream: this.emitStream(run.runId),
      });
      run.simulatedAuthorNotes = [
        ...(run.simulatedAuthorNotes ?? []),
        `编剧室真相圣经拍板: approved=${review.approved} (${review.feedback})`,
      ];
      run.dialogueHistory.push({
        role: "author",
        content: `[模拟作者审阅真相圣经] approved=${review.approved} | ${review.feedback}`,
        timestamp: Date.now(),
      });
      if (!review.approved && review.feedback) {
        truthBible = await this.roleRunner.runShowrunnerTruthBible({
          seedInput,
          selectedPitch,
          template,
          requestedMinCast: triage.requestedMinCast,
          authorFeedback: `[模拟作者定稿修订意见] ${review.feedback}`,
          previousTruthBible: truthBible,
          critiqueReport: lastCritique,
          version: truthBible.version + 1,
          signal,
          onStream: this.emitStream(run.runId),
        });
        run.truthBible = truthBible;
      }
      this.store.saveBlueprintRun(run);
    }

    return truthBible;
  }

  private assertSemanticCommitReady(run: BlueprintRunRecord): void {
    if ((run.dryRunCards?.length ?? 0) === 0) return;
    const cardsHash = sha256Hex(JSON.stringify(run.dryRunCards));
    if (!run.semanticAudit?.passed || run.semanticAudit.cardsHash !== cardsHash) {
      throw new Error("规划语义审计缺失、未通过或候选已变化，禁止提交蓝图。");
    }
  }

  private async evaluateSemanticCandidate(
    run: BlueprintRunRecord,
    draft: CrystallizedBlueprintDraft,
    cards: BlueprintRunRecord["dryRunCards"],
    signal?: AbortSignal,
    candidateViolations?: DryRunViolation[],
    worldSnapshot?: string,
  ) {
    const safeCards = cards ?? [];
    const participantIds = new Set(
      safeCards.flatMap((card) => [
        ...(card.participantIds ?? []),
        ...(card.focusCastIds ?? []),
      ]),
    );
    const canonFacts = this.store
      .listTemporalFacts({ atChapter: run.baseChapter })
      .filter((fact) => participantIds.has(fact.subjectId))
      .slice(-40);
    const historicalCards = this.store
      .getOutlineChapterCards()
      .filter((card) => card.chapterNumber < (safeCards[0]?.chapterNumber ?? 1));
    const existingEntities = this.store.listEntities();
    const allEntities = [...existingEntities, ...draft.seedEntities];
    const antagonistCards = (draft.authorProfile.characterCards ?? []).filter(
      (c) => c.roleType === "antagonist",
    );
    const antagonistProfiles = antagonistCards.map((c) => ({
      id: c.entityId,
      name: c.name,
      want: c.want,
      stakes: c.stakes,
      briefCard: allEntities.find((e) => e.id === c.entityId)?.briefCard,
    }));
    const effectiveSnapshot =
      worldSnapshot ??
      (() => {
        const proj = hydrateAndProjectPlanningState({
          cards: safeCards,
          historicalCards,
          registry: this.stagedRegistries.get(run.runId) ?? this.store.getOutlineRegistry(),
          facetRegistry: draft.facetRegistry,
          keyEventPolicies: draft.authorProfile.keyEventPolicies,
          currentFacts:
            run.baseChapter === 0
              ? [...draft.seedFacts, ...this.store.listTemporalFacts({ atChapter: 0 })]
              : this.store.listTemporalFacts({ atChapter: run.baseChapter }),
        });
        return renderPlanningWorldSnapshot({
          cards: proj.cards,
          historicalCards,
          projection: proj,
          entities: allEntities,
          stageCatalog: draft.authorProfile.stageCatalog,
          antagonistEntityIds: antagonistCards.map((c) => c.entityId),
        });
      })();

    const auditedArc =
      draft.arcPlans.find((a) => a.arcId === safeCards[0]?.arcId) ??
      draft.arcPlans[0];
    const arcTextureAndEngineContract = renderArcTextureAndEngineContract({
      arc: auditedArc,
      worldMediumAnchor: draft.authorProfile.readerContract?.worldMediumAnchor,
      diegeticGrammar: draft.authorProfile.readerContract?.diegeticGrammar,
    });

    return evaluateOutlineCandidateSemantics({
      cards: safeCards,
      historicalCards,
      worldSnapshot: effectiveSnapshot,
      ...(arcTextureAndEngineContract ? { arcTextureAndEngineContract } : {}),
      antagonistProfiles: antagonistProfiles.length > 0 ? antagonistProfiles : undefined,
      narrativeFocus: draft.authorProfile.narrativeFocus,
      keyEventPolicies: draft.authorProfile.keyEventPolicies,
      candidateViolations,
      canonFacts,
      overrides: run.semanticOverrides,
      allowHumanOverride:
        draft.authorProfile.planningSemanticPolicy?.allowHumanOverride ?? true,
      roleRunner: this.roleRunner,
      decisionProvider: this.decisionProvider,
      signal,
    });
  }

  private async runDryOutlineGate(
    run: BlueprintRunRecord,
    draft: CrystallizedBlueprintDraft,
    templateId: string,
    maxConsecutiveSameStage: number,
    signal?: AbortSignal,
    options?: {
      targetArcs?: ArcPlan[];
      planningSnapshot?: PlanningCanonSnapshot;
      outlineRegistry?: OutlineRegistry;
      volumePlan?: VolumePlan;
      enforceArcDeltaAllocation?: boolean;
    },
  ): Promise<void> {
    const template = getGenreBeatTemplate(templateId);
    const targetArcs =
      options?.targetArcs && options.targetArcs.length > 0
        ? options.targetArcs
        : draft.arcPlans.slice(0, 1);
    const leadIds = (draft.authorProfile.characterCards ?? [])
      .filter((c) => c.roleType === "protagonist" || c.roleType === "love_interest")
      .map((c) => c.entityId);

    const existingEntities = this.store.listEntities();
    const knownEntityIds = new Set<string>([
      ...existingEntities.map((e) => e.id),
      ...draft.seedEntities.map((e) => e.id),
      ...(draft.authorProfile.characterCards ?? []).map((c) => c.entityId),
    ]);
    const retiredStageIds = new Set<string>(
      existingEntities
        .filter((e) => e.type === "location" && e.lifecycle !== "active")
        .map((e) => e.id),
    );
    const knownStageIds = new Set<string>(
      [
        ...existingEntities
          .filter((e) => e.type === "location" && e.lifecycle === "active")
          .map((e) => e.id),
        ...draft.seedEntities
          .filter((e) => e.type === "location" && e.lifecycle !== "dormant")
          .map((e) => e.id),
        ...(draft.authorProfile.stageCatalog ?? []).map((s) => s.entityId),
        ...(options?.planningSnapshot?.activeStages ?? []).map((s) => s.entityId),
      ].filter((id) => !retiredStageIds.has(id)),
    );
    const deceasedEntityIds = new Set<string>([
      ...existingEntities
        .filter((e) => e.lifecycle === "deceased")
        .map((e) => e.id),
      ...(options?.planningSnapshot?.deceasedEntityIds ?? []),
    ]);

    const baseRegistry =
      options?.outlineRegistry ??
      this.stagedRegistries.get(run.runId) ??
      this.store.getOutlineRegistry() ??
      createInitialOutlineRegistry(template, draft.effectiveFromChapter);

    const effectiveVolumePlan =
      options?.volumePlan ??
      draft.volumePlans.find(
        (v) => v.volumeNumber === targetArcs[0]?.volumeNumber,
      ) ??
      this.store
        .getVolumePlans()
        .find((v) => v.volumeNumber === targetArcs[0]?.volumeNumber);

    const dryRunSkillGuidance =
      options?.planningSnapshot?.planningSkillGuidance ??
      this.contextCompiler.skillRegistry.compilePhaseGuidance({
        phase: "planning",
        bookSkillIds:
          draft.authorProfile.activeSkillIds ?? run.activeSkillIds ?? [],
        volumeSkillIds: effectiveVolumePlan?.volumeSkillIds ?? [],
        maxTotalTokens: 600,
      }).text;

    const minTargetCh = targetArcs[0]?.chapterRange[0] ?? 1;
    const historicalCards = this.store
      .getOutlineChapterCards()
      .filter((card) => card.chapterNumber < minTargetCh);
    const existingWorkingTitles = new Set<string>([
      ...this.store
        .listChapters()
        .filter((c) => c.chapterNumber < minTargetCh)
        .map((c) => c.title),
      ...historicalCards.map((c) => c.workingTitle),
    ]);
    const prevCommittedCard =
      minTargetCh > 1 ? this.store.getOutlineChapterCard(minTargetCh - 1) : undefined;
    const spatialGateOptions = buildSpatialGateOptions({
      characterCards: draft.authorProfile.characterCards,
      existingEntities,
      seedEntities: draft.seedEntities,
      stageCatalog: draft.authorProfile.stageCatalog,
      activeStages: options?.planningSnapshot?.activeStages,
      previousCard: prevCommittedCard,
    });
    const allEntities = [...existingEntities, ...draft.seedEntities];
    const characterEntityIds = new Set(
      allEntities.filter((e) => e.type === "character").map((e) => e.id),
    );
    const antagonistEntityIds = (draft.authorProfile.characterCards ?? [])
      .filter((c) => c.roleType === "antagonist")
      .map((c) => c.entityId);
    const activeStagesForPatch = Array.from(
      new Map(
        [
          ...(options?.planningSnapshot?.activeStages ?? []),
          ...(draft.authorProfile.stageCatalog ?? []),
        ]
          .filter((s) => s?.entityId && !retiredStageIds.has(s.entityId))
          .map((s) => [s.entityId, s] as const),
      ).values(),
    );
    const allowedStageIdsForPatch = Array.from(
      new Set(targetArcs.flatMap((a) => a.stageRotation?.allowedStageIds ?? [])),
    );
    const availableArcDeltaIdsForPatch = targetArcs.flatMap((a) =>
      (a.requiredDeltas ?? []).map((d) => ({
        arcId: a.arcId,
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
      })),
    );
    const currentFacts =
      run.baseChapter === 0
        ? [...draft.seedFacts, ...this.store.listTemporalFacts({ atChapter: 0 })]
        : this.store.listTemporalFacts({ atChapter: run.baseChapter });
    const hardAllocationSpecs = new Map<string, StateDeltaSpec>();
    for (const arc of targetArcs) {
      for (const d of arc.requiredDeltas ?? []) {
        if (d.irreversibility !== "elastic") hardAllocationSpecs.set(d.id, d);
      }
    }
    for (const d of options?.planningSnapshot?.carryoverDeltas ?? []) {
      hardAllocationSpecs.set(d.id, d);
    }
    const hardAllocationDeltaIds = new Set(hardAllocationSpecs.keys());

    const evaluateDeterministicCandidate = async (
      rawCards: ChapterOutlineCard[],
    ): Promise<{
      cards: ChapterOutlineCard[];
      workingRegistry: OutlineRegistry;
      projection: PlanningStateProjection;
      report: NonNullable<BlueprintRunRecord["dryRunReport"]>;
      worldSnapshot: string;
    }> => {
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
        targetArcs,
        workingRegistry,
        {
          registeredFacetKeys: new Set(
            (draft.facetRegistry ?? []).map((facet) => facet.facetKey),
          ),
        },
      );
      const normalizedCards = normalizeCharacterSimRequirements(
        normalizeNarrativeFocus(
          normalizeTimeTransitions(
            boundCards,
            prevCommittedCard,
            draft.authorProfile.stageCatalog,
          ),
          draft.authorProfile.narrativeFocus,
          spatialGateOptions.protagonistEntityId,
        ),
      );
      const projection = hydrateAndProjectPlanningState({
        cards: normalizedCards,
        historicalCards,
        registry: workingRegistry,
        facetRegistry: draft.facetRegistry,
        keyEventPolicies: draft.authorProfile.keyEventPolicies,
        currentFacts,
      });
      workingRegistry.revealTopics = projection.revealTopics;
      const hydratedCards = projection.cards;
      const report = checkOutlineDryRun(hydratedCards, targetArcs, template, {
        maxConsecutiveSameStage,
        stagePolicy:
          draft.authorProfile.stagePolicy ?? template.structuralRules.stagePolicy,
        motifBudget: draft.authorProfile.motifBudget,
        leadEntityIds: leadIds,
        knownEntityIds,
        knownStageIds,
        deceasedEntityIds,
        facetRegistry: draft.facetRegistry,
        outlineRegistry: baseRegistry,
        historicalCards,
        carryoverDeltas: options?.planningSnapshot?.carryoverDeltas,
        volumePlan: effectiveVolumePlan,
        enforceArcDeltaAllocation: options?.enforceArcDeltaAllocation ?? true,
        existingWorkingTitles,
        ...spatialGateOptions,
        keyEventPolicies: draft.authorProfile.keyEventPolicies,
        narrativeFocus: draft.authorProfile.narrativeFocus,
        characterEntityIds,
        stageCatalog: draft.authorProfile.stageCatalog,
        currentFacts,
        precomputedProjection: projection,
      });
      report.violations.push(...normalization.violations);
      report.passed = !report.violations.some((v) => v.severity === "blocker");
      const worldSnapshot = renderPlanningWorldSnapshot({
        cards: hydratedCards,
        historicalCards,
        projection,
        entities: allEntities,
        stageCatalog: draft.authorProfile.stageCatalog,
        antagonistEntityIds,
      });
      return {
        cards: hydratedCards,
        workingRegistry,
        projection,
        report,
        worldSnapshot,
      };
    };

    const runStage1DeterministicCleanse = async (
      initialState: Awaited<ReturnType<typeof evaluateDeterministicCandidate>>,
      maxPatchRounds: number,
      session?: Awaited<
        ReturnType<IsolatedRoleAgentRunner["runOutlineDryRunnerWithSession"]>
      >["session"],
    ): Promise<Awaited<ReturnType<typeof evaluateDeterministicCandidate>>> => {
      let state = initialState;
      for (let round = 1; round <= maxPatchRounds; round++) {
        if (!hasUndismissibleDeterministicIssues(state.report.violations)) {
          return state;
        }
        const stage1Violations = getStage1DeterministicRepairViolations(
          state.report.violations,
        );
        // Fast deterministic safe self-healing for pure jump-seam closure leftovers
        const unclosedJumpOnly =
          stage1Violations.length > 0 &&
          stage1Violations.every(
            (v) => v.ruleId === "TIME_JUMP_UNCLOSED_PREV_HOOK" && Boolean(v.chapterNumber),
          );
        if (unclosedJumpOnly) {
          const fixChNums = new Set(stage1Violations.map((v) => v.chapterNumber!));
          const healed = state.cards.map((c) =>
            fixChNums.has(c.chapterNumber)
              ? { ...c, endingMode: "quiet_cut" as const }
              : c,
          );
          state = await evaluateDeterministicCandidate(healed);
          if (!hasUndismissibleDeterministicIssues(state.report.violations)) {
            return state;
          }
        }
        const patchResult = await this.roleRunner.runOutlineCardPatcher({
          cards: state.cards,
          violations: stage1Violations.map((v) => ({
            ruleId: v.ruleId,
            chapterNumber: v.chapterNumber,
            severity: v.severity,
            message: v.message,
          })),
          worldSnapshot: state.worldSnapshot,
          arcTextureAndEngineContract: renderArcTextureAndEngineContract({
            arc: targetArcs[0],
            worldMediumAnchor: draft.authorProfile.readerContract?.worldMediumAnchor,
            diegeticGrammar: draft.authorProfile.readerContract?.diegeticGrammar,
          }),
          allowedStageIds:
            allowedStageIdsForPatch.length > 0
              ? allowedStageIdsForPatch
              : Array.from(knownStageIds),
          activeStages: activeStagesForPatch,
          availableArcDeltaIds: availableArcDeltaIdsForPatch,
          characterIds: Array.from(characterEntityIds).filter(
            (id) => !deceasedEntityIds.has(id),
          ),
          facetRegistry: draft.facetRegistry,
          keyEventPolicies: draft.authorProfile.keyEventPolicies,
          session,
          signal,
          onStream: this.emitStream(run.runId),
        });
        const applied = applyChapterCardPatches(state.cards, patchResult.patches);
        state = await evaluateDeterministicCandidate(applied.cards);
      }
      return state;
    };

    // Revalidation path: re-run deterministic + semantic audit on existing cards without consuming generation rounds
    if (this.revalidatingRuns.has(run.runId)) {
      if (!run.dryRunCards?.length) {
        this.transitionStage(run, "NEEDS_HUMAN");
        return;
      }
      const state = await evaluateDeterministicCandidate(run.dryRunCards);
      state.report.attempts = run.dryRunReport?.attempts ?? 1;
      run.dryRunCards = state.cards;
      run.dryRunReport = state.report;
      if (hasUndismissibleDeterministicIssues(state.report.violations)) {
        run.lastError = `重验存在确定性结构问题：${getStage1DeterministicRepairViolations(state.report.violations).map((v) => v.message).join("；")}`;
        this.transitionStage(run, "NEEDS_HUMAN");
        return;
      }
      this.transitionStage(run, "AUDITING_OUTLINE_SEMANTICS");
      run.semanticAudit = await this.evaluateSemanticCandidate(
        run,
        draft,
        state.cards,
        signal,
        state.report.violations,
        state.worldSnapshot,
      );
      if (run.semanticAudit.passed) {
        this.stagedRegistries.set(run.runId, state.workingRegistry);
        this.store.saveBlueprintRun(run);
        return;
      }
      run.lastError = `重验仍有 ${run.semanticAudit.issues.length} 条规划语义问题`;
      this.transitionStage(run, "NEEDS_HUMAN");
      return;
    }

    const maxSemanticAttempts = 5;
    const existingAttempts = run.dryRunReport?.attempts ?? 0;
    if (existingAttempts >= maxSemanticAttempts) {
      this.transitionStage(run, "NEEDS_HUMAN");
      return;
    }

    // Step 1: Initial lean generation (or resume from existing dryRunCards matching targetArcs)
    this.transitionStage(run, "DRY_RUNNING_OUTLINE");
    run.semanticAudit = undefined;
    let activeSession:
      | Awaited<ReturnType<IsolatedRoleAgentRunner["runOutlineDryRunnerWithSession"]>>["session"]
      | undefined;
    const expectedChapters = new Set<number>();
    for (const arc of targetArcs) {
      for (let ch = arc.chapterRange[0]; ch <= arc.chapterRange[1]; ch++) {
        expectedChapters.add(ch);
      }
    }
    const existingCardsMatchRange =
      (run.dryRunCards?.length ?? 0) === expectedChapters.size &&
      (run.dryRunCards ?? []).every((c) => expectedChapters.has(c.chapterNumber));
    let initialCards: ChapterOutlineCard[];
    if (existingCardsMatchRange && run.dryRunCards?.length) {
      initialCards = structuredClone(run.dryRunCards);
    } else {
      const planningTrackLedger = renderPlanningTrackLedger(historicalCards);
      const generated = await this.roleRunner.runOutlineDryRunnerWithSession({
        draft,
        template,
        targetArcs,
        startStoryTime: options?.planningSnapshot?.currentStoryTime,
        planningTrackLedger,
        planningSnapshot: options?.planningSnapshot,
        outlineRegistry: structuredClone(baseRegistry),
        retiredStageIds,
        skillGuidance: dryRunSkillGuidance || undefined,
        signal,
        onStream: this.emitStream(run.runId),
      });
      initialCards = generated.cards;
      activeSession = generated.session;
    }

    // Stage 1: Dedicated deterministic structural gate (up to 3 lightweight field-level patch rounds;
    // NEVER calls LLM semantic audit until Stage 1 has 0 blockers and 0 undismissible warnings)
    let state = await evaluateDeterministicCandidate(initialCards);
    state = await runStage1DeterministicCleanse(state, 3, activeSession);

    run.dryRunCards = state.cards;
    state.report.attempts = Math.max(1, existingAttempts + 1);
    run.dryRunReport = state.report;
    this.store.saveBlueprintRun(run);

    if (hasUndismissibleDeterministicIssues(state.report.violations)) {
      const unresolved = getStage1DeterministicRepairViolations(state.report.violations);
      run.lastError = `大纲确定性门禁经字段级修复仍未通过：${unresolved.map((v) => v.message).join("；")}`;
      this.transitionStage(run, "NEEDS_HUMAN");
      this.eventBus.emit({
        type: "gate.human_required",
        runKind: "blueprint",
        runId: run.runId,
        reason: "OUTLINE_SEMANTIC_REVIEW",
        summary: run.lastError,
        timestamp: Date.now(),
      });
      return;
    }

    // Stage 2: Dedicated independent end-of-arc semantic audit + clean isolated field-level patcher (up to 4 audits / 3 patch rounds)
    const startSemanticAttempt = Math.max(1, existingAttempts + 1);
    for (let semAttempt = startSemanticAttempt; semAttempt <= maxSemanticAttempts; semAttempt++) {
      this.transitionStage(run, "AUDITING_OUTLINE_SEMANTICS");
      run.semanticAudit = await this.evaluateSemanticCandidate(
        run,
        draft,
        state.cards,
        signal,
        state.report.violations,
        state.worldSnapshot,
      );
      state.report.attempts = semAttempt;
      run.dryRunCards = state.cards;
      run.dryRunReport = state.report;
      this.store.saveBlueprintRun(run);

      if (run.semanticAudit.passed) {
        this.stagedRegistries.set(run.runId, state.workingRegistry);
        this.store.saveBlueprintRun(run);
        return;
      }

      if (semAttempt === maxSemanticAttempts) {
        run.lastError = `规划语义复核经 ${maxSemanticAttempts} 轮仍有 ${run.semanticAudit.issues.length} 条未解决问题，禁止提交`;
        this.transitionStage(run, "NEEDS_HUMAN");
        this.eventBus.emit({
          type: "gate.human_required",
          runKind: "blueprint",
          runId: run.runId,
          reason: "OUTLINE_SEMANTIC_REVIEW",
          summary: run.lastError,
          timestamp: Date.now(),
        });
        return;
      }

      // Clean isolated field-level patcher (session=undefined to prevent self-anchoring)
      this.transitionStage(run, "DRY_RUNNING_OUTLINE");
      const semanticViolations = run.semanticAudit.issues.map((issue) => ({
        ruleId: `SEMANTIC_${issue.category.toUpperCase()}`,
        chapterNumber: issue.chapterNumber,
        severity: issue.severity,
        path: issue.path,
        message: issue.message,
        evidence: issue.evidence,
      }));
      const patchRes = await this.roleRunner.runOutlineCardPatcher({
        cards: state.cards,
        violations: semanticViolations,
        worldSnapshot: state.worldSnapshot,
        arcTextureAndEngineContract: renderArcTextureAndEngineContract({
          arc: targetArcs[0],
          worldMediumAnchor: draft.authorProfile.readerContract?.worldMediumAnchor,
          diegeticGrammar: draft.authorProfile.readerContract?.diegeticGrammar,
        }),
        allowedStageIds:
          allowedStageIdsForPatch.length > 0
            ? allowedStageIdsForPatch
            : Array.from(knownStageIds),
        activeStages: activeStagesForPatch,
        availableArcDeltaIds: availableArcDeltaIdsForPatch,
        characterIds: Array.from(characterEntityIds).filter(
          (id) => !deceasedEntityIds.has(id),
        ),
        facetRegistry: draft.facetRegistry,
        keyEventPolicies: draft.authorProfile.keyEventPolicies,
        signal,
        onStream: this.emitStream(run.runId),
      });
      const hardDeltaHomesBefore = new Map<string, number>();
      for (const c of state.cards) {
        for (const d of c.plannedDeltas ?? []) {
          if (hardAllocationDeltaIds.has(d.id)) hardDeltaHomesBefore.set(d.id, c.chapterNumber);
        }
      }
      const applied = applyChapterCardPatches(state.cards, patchRes.patches);
      state = await evaluateDeterministicCandidate(applied.cards);
      // Pin a concrete chapter hint for hard required/carryover deltas the semantic patch dropped,
      // so the deterministic cleanse sees the original home card and re-homes the delta (same id).
      if (hasUndismissibleDeterministicIssues(state.report.violations)) {
        const stillAllocated = new Set(
          state.cards.flatMap((c) => (c.plannedDeltas ?? []).map((d) => d.id)),
        );
        for (const [deltaId, homeCh] of hardDeltaHomesBefore) {
          if (stillAllocated.has(deltaId)) continue;
          const spec = hardAllocationSpecs.get(deltaId);
          if (!spec) continue;
          state.report.violations.push({
            ruleId: "ARC_REQUIRED_DELTA_ALLOCATION",
            chapterNumber: homeCh,
            arcId: targetArcs[0]?.arcId,
            severity: "blocker",
            message: `语义修复移除/改写了第 ${homeCh} 章原承载的硬性 Delta "${deltaId}"；它仍是本幕必须兑现的变化。请在不重新引入语义问题的前提下，在第 ${homeCh} 章或本幕其他合适章节 upsertDeltas 重新承载（保持同 id，必要时同步修改 summary/costOrTrigger 使其因果成立）：${describeAllocationSpec(spec)}`,
          });
        }
      }
      // If the semantic patch introduced a deterministic flaw, cleanse it cleanly before re-auditing
      if (hasUndismissibleDeterministicIssues(state.report.violations)) {
        state = await runStage1DeterministicCleanse(state, 3, undefined);
      }
      if (hasUndismissibleDeterministicIssues(state.report.violations)) {
        const unresolved = getStage1DeterministicRepairViolations(state.report.violations);
        run.dryRunCards = state.cards;
        run.dryRunReport = { ...state.report, attempts: semAttempt };
        run.semanticAudit = undefined;
        run.lastError = `语义修复后出现未消除的确定性问题：${unresolved.map((v) => v.message).join("；")}`;
        this.transitionStage(run, "NEEDS_HUMAN");
        this.eventBus.emit({
          type: "gate.human_required",
          runKind: "blueprint",
          runId: run.runId,
          reason: "OUTLINE_SEMANTIC_REVIEW",
          summary: run.lastError,
          timestamp: Date.now(),
        });
        return;
      }
      run.semanticAudit = undefined;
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
      return await this.selectPitch(runId, rec.pitchId, undefined, undefined, signal);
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
      if (run.mode === "amendment") {
        const existingProfile = this.store.getAuthorProfile();
        if (existingProfile) {
          draft.authorProfile = {
            ...existingProfile,
            ...draft.authorProfile,
            timeHorizon:
              draft.authorProfile.timeHorizon ?? existingProfile.timeHorizon,
            characterCards:
              draft.authorProfile.characterCards?.length
                ? draft.authorProfile.characterCards
                : existingProfile.characterCards,
            stageCatalog:
              draft.authorProfile.stageCatalog?.length
                ? draft.authorProfile.stageCatalog
                : existingProfile.stageCatalog,
            motifBudget:
              draft.authorProfile.motifBudget?.length
                ? draft.authorProfile.motifBudget
                : existingProfile.motifBudget,
            styleDna: draft.authorProfile.styleDna ?? existingProfile.styleDna,
            readerContract:
              draft.authorProfile.readerContract ?? existingProfile.readerContract,
            templateId:
              draft.authorProfile.templateId ?? existingProfile.templateId,
          };
        }
        if (draft.volumePlans.length === 0) {
          draft.volumePlans = this.store.getVolumePlans();
        }
        if (draft.arcPlans.length === 0) {
          draft.arcPlans = this.store.getArcPlans();
        }
        if (!draft.bookRoadmap.timeHorizon) {
          draft.bookRoadmap.timeHorizon =
            draft.authorProfile.timeHorizon ??
            this.store.getBookRoadmap()?.timeHorizon;
        }
      }
      draft.arcPlans = sizeAndSplitArcs(draft.arcPlans, {
        maxChaptersPerArc,
        minEditableChapter: Math.max(1, draft.effectiveFromChapter),
      });

      const template = getGenreBeatTemplate(
        draft.authorProfile.templateId ?? run.templateId,
      );
      const normRes = normalizeDraftWithOutlineRegistry(
        draft,
        this.store.getOutlineRegistry(),
        template,
        this.store.getArcPlans(),
      );
      this.stagedRegistries.set(run.runId, normRes.registry);

      run.crystallizedDraft = draft;
      this.store.saveBlueprintRun(run);

      // v8 fix: amendment MUST also dry-run upcoming affected future arcs so stale cards are replaced
      const futureArcs = draft.arcPlans.filter(
        (a) => a.chapterRange[1] >= Math.max(1, draft.effectiveFromChapter),
      );
      if (futureArcs.length > 0) {
        const planningSnapshot = this.contextCompiler.compilePlanningCanonSnapshot(
          run.baseChapter,
          futureArcs[0]!.volumeNumber,
        );
        await this.runDryOutlineGate(
          run,
          draft,
          template.templateId,
          this.config.genesis?.maxConsecutiveSameStage ?? 2,
          signal,
          {
            targetArcs: futureArcs.slice(0, 2),
            planningSnapshot,
            outlineRegistry: normRes.registry,
            enforceArcDeltaAllocation: false,
          },
        );
      }
      if (run.stage === "NEEDS_HUMAN") return run;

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

  private compactConstitutionToBudget(
    constitution: CrystallizedBlueprintDraft["constitution"],
    maxTokens: number,
  ): CrystallizedBlueprintDraft["constitution"] {
    const safeTarget = Math.max(400, Math.floor(maxTokens * 0.92));
    const currentTokens = estimateTokens(JSON.stringify(constitution));
    if (currentTokens <= maxTokens) {
      return constitution;
    }

    const dedupe = (items: string[]): string[] =>
      Array.from(new Set(items.map((s) => s.trim()).filter(Boolean)));
    const resolveDurationMinutes = (tr: Record<string, unknown>): number => {
      if (typeof tr.durationMinutes === "number" && tr.durationMinutes > 0) {
        return tr.durationMinutes;
      }
      if (typeof tr.durationHours === "number" && tr.durationHours > 0) {
        return Math.round(tr.durationHours * 60);
      }
      if (typeof tr.durationDays === "number" && tr.durationDays > 0) {
        return Math.round(tr.durationDays * 1440);
      }
      if (typeof tr.maxDays === "number" && tr.maxDays > 0) {
        return Math.round(tr.maxDays * 1440);
      }
      if (typeof tr.durationSeconds === "number" && tr.durationSeconds > 0) {
        return Math.max(1, Math.round(tr.durationSeconds / 60));
      }
      return 60;
    };
    const normalizedTimedRules = (constitution.timedRules ?? [])
      .filter((tr) => Boolean(tr?.ruleName))
      .map((tr, idx) => {
        const raw = tr as unknown as Record<string, unknown>;
        return {
          id: tr.id || `tr_${idx + 1}`,
          ruleName: String(tr.ruleName).slice(0, 48),
          triggerPredicate: tr.triggerPredicate ?? ("exists_status" as const),
          ...(tr.triggerValues?.length ? { triggerValues: tr.triggerValues } : {}),
          durationMinutes: resolveDurationMinutes(raw),
          expiryConsequenceNote: String(
            tr.expiryConsequenceNote ||
              (typeof raw.trigger === "string" ? raw.trigger : "") ||
              tr.ruleName,
          ).slice(0, 64),
        };
      });

    const compact: CrystallizedBlueprintDraft["constitution"] = {
      worldLaws: dedupe(constitution.worldLaws),
      scaleAnchors: dedupe(constitution.scaleAnchors),
      protagonistCore: dedupe(constitution.protagonistCore),
      styleGuide: dedupe(constitution.styleGuide),
      taboos: dedupe(constitution.taboos),
      ...(normalizedTimedRules.length > 0
        ? { timedRules: normalizedTimedRules }
        : {}),
      updatedAtChapter: constitution.updatedAtChapter,
    };

    // If stripping verbose truthBible-only timedRules fields already brings constitution within budget,
    // return immediately WITHOUT truncating any worldLaw / scaleAnchor / protagonistCore text!
    if (estimateTokens(JSON.stringify(compact)) <= maxTokens) {
      return compact;
    }

    const trimLine = (line: string | undefined, maxChars: number): string => {
      const safe = typeof line === "string" ? line : "";
      if (!safe) return "";
      const noParen = safe.replace(/[（(][^）)]{14,}[）)]/g, "").trim();
      const base = noParen.length >= 12 ? noParen : safe;
      if (base.length <= maxChars) return base;
      const firstClause = base.split(/[；;。]/)[0]?.trim() ?? base;
      if (firstClause.length >= 12 && firstClause.length <= maxChars) {
        return firstClause;
      }
      return `${base.slice(0, Math.max(12, maxChars - 1)).trim()}…`;
    };

    const charCaps = [85, 65, 50, 38, 28];
    for (const cap of charCaps) {
      if (estimateTokens(JSON.stringify(compact)) <= safeTarget) break;
      compact.styleGuide = compact.styleGuide.slice(0, 5).map((s) => trimLine(s, cap));
      compact.taboos = compact.taboos.slice(0, 6).map((s) => trimLine(s, cap));
      compact.scaleAnchors = compact.scaleAnchors.slice(0, 6).map((s) => trimLine(s, cap));
      compact.protagonistCore = compact.protagonistCore.slice(0, 6).map((s) => trimLine(s, cap));
      compact.worldLaws = compact.worldLaws.slice(0, 8).map((s) => trimLine(s, cap));
      if (compact.timedRules?.length) {
        compact.timedRules = compact.timedRules.map((tr) => ({
          ...tr,
          expiryConsequenceNote: trimLine(tr.expiryConsequenceNote, Math.max(36, cap)),
        }));
      }
    }
    return compact;
  }

  private async finalizeCrystallizedDraft(
    run: BlueprintRunRecord,
    draft: CrystallizedBlueprintDraft,
    signal?: AbortSignal,
    conflictRetryDepth = 0,
  ): Promise<BlueprintRunRecord> {
    this.transitionStage(run, "CRYSTALLIZING");
    if (run.mode === "genesis") {
      draft.constitution = this.compactConstitutionToBudget(
        draft.constitution,
        this.config.budgets.constitutionMaxTokens,
      );
    }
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

      if (run.interactionMode === "autopilot_test") {
        const activeIndexText =
          this.contextCompiler.renderActiveIndexSection(run.baseChapter).text;
        const simDecision =
          await this.roleRunner.runSimulatedAuthorConflictResolution({
            mode: run.mode,
            reason:
              run.triggerSource === "time_budget_drift"
                ? "故事时间跨度或节奏偏离原定预算"
                : "蓝图变更与前文存在硬冲突",
            conflictReport,
            activeIndexText,
            baseChapter: run.baseChapter,
            signal,
            onStream: this.emitStream(run.runId),
          });
        run.dialogueHistory.push({
          role: "author",
          content: `[模拟作者冲突裁决] strategy=${simDecision.choice.strategy} | ${simDecision.rationale}`,
          timestamp: Date.now(),
        });
        run.simulatedAuthorNotes = [
          ...(run.simulatedAuthorNotes ?? []),
          `冲突裁决(${simDecision.choice.strategy}): ${simDecision.rationale}`,
        ];
        this.store.saveBlueprintRun(run);

        const resolved = await this.resolveConflict(
          run.runId,
          simDecision.choice,
          signal,
        );
        if (resolved.stage === "PREFLIGHT_REVIEW") {
          return await this.approveAndCommit(run.runId);
        }
        const prevReviseCount = (resolved.simulatedAuthorNotes ?? []).filter((n) =>
          n.startsWith("冲突裁决(revise_proposal)"),
        ).length;
        if (resolved.stage === "IDEATING" && conflictRetryDepth < 1 && prevReviseCount <= 1) {
          if (
            resolved.mode === "inter_volume_genesis" &&
            resolved.selectedPitchId &&
            simDecision.choice.strategy === "revise_proposal"
          ) {
            return await this.selectPitch(
              resolved.runId,
              resolved.selectedPitchId,
              `[前文冲突修订要求] ${simDecision.choice.authorFeedback}`,
              resolved.resolvedDepth,
              signal,
            );
          }
          draft.constitution = this.compactConstitutionToBudget(
            draft.constitution,
            this.config.budgets.constitutionMaxTokens,
          );
          return await this.finalizeCrystallizedDraft(
            resolved,
            draft,
            signal,
            conflictRetryDepth + 1,
          );
        }
        // Final safety net in unattended autopilot_test: if a second revise_proposal still stayed in IDEATING,
        // apply a diegetic bridge directive rather than deadlocking the automated run.
        if (resolved.stage === "IDEATING") {
          this.transitionStage(resolved, "RESOLVING_CONFLICT");
          const bridged = await this.resolveConflict(
            resolved.runId,
            {
              strategy: "diegetic_bridge",
              bridgeDirective: `在后续章节开头自然交代并统一时间与设定口径：${simDecision.rationale}`,
            },
            signal,
          );
          if (bridged.stage === "PREFLIGHT_REVIEW") {
            return await this.approveAndCommit(bridged.runId);
          }
          return bridged;
        }
        return resolved;
      }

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
    this.assertSemanticCommitReady(run);
    this.syncArcRequiredDeltasFromAuditedCards(
      run.crystallizedDraft.arcPlans,
      run.dryRunCards,
    );
    if (
      run.semanticTriage &&
      !run.crystallizedDraft.authorProfile.narrativeFocus
    ) {
      run.crystallizedDraft.authorProfile.narrativeFocus =
        run.semanticTriage.narrativeFocus;
    }

    this.transitionStage(run, "COMMITTING_BLUEPRINT");

    const rewindOpt =
      run.resolutionChoice?.strategy === "controlled_rewind_or_retcon"
        ? {
            rewindToChapter: run.resolutionChoice.rewindToChapter,
            rewindReason: run.resolutionChoice.reason,
          }
        : {};

    const stagedRegistry = this.stagedRegistries.get(runId);
    const committed = this.store.commitBlueprintRun(
      runId,
      run.crystallizedDraft,
      {
        ...rewindOpt,
        pendingDiegeticBridge: run.pendingDiegeticBridge,
        constitutionPatch: run.constitutionPatch,
        outlineRegistry: stagedRegistry,
      },
    );
    this.stagedRegistries.delete(runId);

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

  /**
   * Triggered automatically when rolling chapter execution detects severe time-budget
   * or schedule drift (`time_budget_drift`). Locks chapter generation and enters
   * `amendment` ideation/conflict resolution (simulated by SimulatedAuthorAgent in autopilot_test).
   */
  async handleTimeBudgetDrift(options: {
    driftReason: string;
    chapterNumber: number;
    interactionMode: GenesisInteractionMode;
    signal?: AbortSignal;
  }): Promise<BlueprintRunRecord> {
    const run = await this.startRun(
      {
        mode: "amendment",
        triggerSource: "time_budget_drift",
        initialInput: `[时间跨度与节奏偏离预警 @ 第${options.chapterNumber}章] ${options.driftReason}。请评估是否需要调整后续幕时间预算与节拍、插入过渡桥段追平时间，或回滚重写最近章节。`,
        interactionMode: options.interactionMode,
      },
      options.signal,
    );

    if (options.interactionMode === "autopilot_test") {
      const activeIndexText = this.contextCompiler.renderActiveIndexSection(
        options.chapterNumber,
      ).text;
      const simDecision =
        await this.roleRunner.runSimulatedAuthorConflictResolution({
          mode: "amendment",
          reason: options.driftReason,
          timeDriftReason: options.driftReason,
          activeIndexText,
          baseChapter: options.chapterNumber,
          signal: options.signal,
          onStream: this.emitStream(run.runId),
        });
      run.dialogueHistory.push({
        role: "author",
        content: `[模拟作者时间漂移讨论] strategy=${simDecision.choice.strategy} | ${simDecision.rationale}`,
        timestamp: Date.now(),
      });
      run.simulatedAuthorNotes = [
        ...(run.simulatedAuthorNotes ?? []),
        `时间偏离裁决(${simDecision.choice.strategy}): ${simDecision.rationale}`,
      ];
      this.store.saveBlueprintRun(run);

      if (simDecision.choice.strategy === "diegetic_bridge") {
        run.pendingDiegeticBridge = simDecision.choice.bridgeDirective;
        this.store.saveBlueprintRun(run);
        // Apply diegetic bridge directly without wiping existing roadmap
        const currentProfile = this.store.getAuthorProfile();
        const currentConstitution = this.store.getConstitution();
        const currentRoadmap = this.store.getBookRoadmap();
        if (currentProfile && currentConstitution && currentRoadmap) {
          // v8 fix: shift future unplanned arcs' timeSpanBudget to match actual day after diegetic bridge
          const latestChRec = this.store.getChapter(options.chapterNumber);
          const actualDay = latestChRec?.storyTime?.day ?? 1;
          const allArcs = this.store.getArcPlans();
          const adjustedArcs = allArcs.map((arc) => {
            if (arc.chapterRange[1] <= options.chapterNumber || !arc.timeSpanBudget) {
              return arc;
            }
            const origSpan = Math.max(
              1,
              arc.timeSpanBudget.expectedEndDay - arc.timeSpanBudget.expectedStartDay,
            );
            const nextStart = Math.max(actualDay, arc.timeSpanBudget.expectedStartDay);
            return {
              ...arc,
              timeSpanBudget: {
                ...arc.timeSpanBudget,
                expectedStartDay: nextStart,
                expectedEndDay: Math.max(nextStart + origSpan, arc.timeSpanBudget.expectedEndDay),
              },
            };
          });
          run.crystallizedDraft = {
            effectiveFromChapter: options.chapterNumber + 1,
            authorProfile: currentProfile,
            constitution: currentConstitution,
            facetRegistry: this.store.getFacetRegistry(),
            bookRoadmap: currentRoadmap,
            volumePlans: this.store.getVolumePlans(),
            arcPlans: adjustedArcs,
            seedEntities: [],
            seedFacts: [],
            seedForeshadowing: [],
            seedWikiPages: [],
          };
          this.transitionStage(run, "PREFLIGHT_REVIEW");
          return await this.approveAndCommit(run.runId);
        }
      } else if (simDecision.choice.strategy === "controlled_rewind_or_retcon") {
        const currentProfile = this.store.getAuthorProfile();
        const currentConstitution = this.store.getConstitution();
        const currentRoadmap = this.store.getBookRoadmap();
        if (currentProfile && currentConstitution && currentRoadmap) {
          run.resolutionChoice = simDecision.choice;
          run.crystallizedDraft = {
            effectiveFromChapter: simDecision.choice.rewindToChapter + 1,
            authorProfile: currentProfile,
            constitution: currentConstitution,
            facetRegistry: this.store.getFacetRegistry(),
            bookRoadmap: currentRoadmap,
            volumePlans: this.store.getVolumePlans(),
            arcPlans: this.store.getArcPlans(),
            seedEntities: [],
            seedFacts: [],
            seedForeshadowing: [],
            seedWikiPages: [],
          };
          this.transitionStage(run, "PREFLIGHT_REVIEW");
          return await this.approveAndCommit(run.runId);
        }
      }

      // Default: revise_proposal -> re-crystallize and audit
      await this.submitDialogueTurn(
        run.runId,
        simDecision.choice.strategy === "revise_proposal"
          ? simDecision.choice.authorFeedback
          : options.driftReason,
        "author",
        options.signal,
      );
      const afterCryst = await this.crystallizeAndAudit(run.runId, options.signal);
      if (afterCryst.stage === "PREFLIGHT_REVIEW") {
        return await this.approveAndCommit(afterCryst.runId);
      }
      return afterCryst;
    }

    return run;
  }

  /**
   * v7.5 (3.1 & 3.4): Builds the completed volume's Balance Sheet (surviving core cast,
   * deceased blacklist, cold LongArcVault hooks to awaken, and recent 3 volumes' macro archetype
   * signatures blacklisted against structural repetition) for Inter-Volume Fractal Genesis.
   */
  buildVolumeBalanceSheet(completedVolumeNumber: number): VolumeBalanceSheet {
    const latestCh = this.store.getLatestCommittedChapterNumber();
    const volPlan = this.store
      .getVolumePlans()
      .find((v) => v.volumeNumber === completedVolumeNumber);
    const completedRange: [number, number] = volPlan?.chapterRange ?? [
      1,
      Math.max(1, latestCh),
    ];

    const allEntities = this.store.listEntities();
    const survivingCoreEntities = allEntities
      .filter(
        (e) =>
          e.type === "character" &&
          e.lifecycle === "active" &&
          (e.tier === "protagonist" || e.tier === "major"),
      )
      .slice(0, 16)
      .map((e) => ({
        id: e.id,
        name: e.canonicalName,
        tier: e.tier,
        briefCard: e.briefCard,
      }));
    const deceasedEntityIds = allEntities
      .filter((e) => e.lifecycle === "deceased")
      .map((e) => e.id);

    // Fair LongArcVault rotation: deprioritize hooks already awakened/planned in the completed volume
    const completedVolArcs = this.store.getArcPlans(completedVolumeNumber);
    const recentlyAwakenedIds = new Set<string>(
      completedVolArcs.flatMap((a) => a.expectedPayoffForeshadowingIds ?? []),
    );
    const longArcVaultToAwaken = this.memory
      .getLongArcVaultCandidates(latestCh, 60, { recentlyAwakenedIds })
      .slice(0, 5)
      .map((f) => ({
        id: f.id,
        title: f.title,
        plantedChapter: f.plantedChapter,
        plantedSummary: f.plantedSummary,
        expectedPayoffMinChapter: f.expectedPayoffMinChapter,
        expectedPayoffMaxChapter: f.expectedPayoffMaxChapter,
      }));

    // Auto-extract data-driven high-frequency mechanic terms from completed volumes if not already stored
    const allNamesForStop = allEntities.map((e) => e.canonicalName);
    const allCards = this.store.getOutlineChapterCards();
    const volumeSummaries = this.store.listVolumeSummaries();
    const recentVolumeArchetypeBlacklist = volumeSummaries
      .slice(-3)
      .filter((vs) => Boolean(vs.archetypeSignature))
      .map((vs) => {
        const sig = vs.archetypeSignature!;
        let terms = sig.highFreqMechanicTerms;
        if (!terms || terms.length === 0) {
          const volCards = allCards.filter(
            (c) =>
              c.chapterNumber >= vs.chapterRange[0] &&
              c.chapterNumber <= vs.chapterRange[1],
          );
          terms = extractVolumeMechanicTerms(volCards, {
            excludeNames: allNamesForStop,
            maxTerms: 5,
          });
        }
        return {
          volumeNumber: vs.volumeNumber,
          structureArchetype: sig.structureArchetype,
          conflictEngine: sig.conflictEngine,
          antagonistTactic: sig.antagonistTactic,
          payoffStyle: sig.payoffStyle,
          ...(sig.coreResolutionPattern
            ? { coreResolutionPattern: sig.coreResolutionPattern }
            : {}),
          ...(terms.length > 0 ? { highFreqMechanicTerms: terms } : {}),
          ...(sig.climaxMechanism ? { climaxMechanism: sig.climaxMechanism } : {}),
        };
      });

    // Smoothly redistribute remaining book TimeHorizon days across remaining volumes (prevents artificial end-of-book padding)
    const profile = this.store.getAuthorProfile();
    const roadmap = this.store.getBookRoadmap();
    const horizon = profile?.timeHorizon ?? roadmap?.timeHorizon;
    const lastChapter = latestCh > 0 ? this.store.getChapter(latestCh) : undefined;
    const currentActualDay =
      lastChapter?.storyTime?.day ?? volPlan?.actualEndDay ?? volPlan?.timeSpanBudget?.expectedEndDay ?? 1;
    let recommendedTimeSpanDays: number | undefined;
    if (horizon?.estimatedTotalDays && horizon.estimatedTotalDays > currentActualDay) {
      const totalTargetCh = profile?.targetTotalChapters || 300;
      const remainingCh = Math.max(1, totalTargetCh - latestCh);
      const avgVolSpan = Math.max(
        25,
        volPlan ? volPlan.chapterRange[1] - volPlan.chapterRange[0] + 1 : 45,
      );
      const estRemainingVols = Math.max(1, Math.round(remainingCh / avgVolSpan));
      recommendedTimeSpanDays = Math.max(
        7,
        Math.round((horizon.estimatedTotalDays - currentActualDay) / estRemainingVols),
      );
    }

    const prevSummary = volumeSummaries.find(
      (vs) => vs.volumeNumber === completedVolumeNumber,
    )?.summary;

    return {
      completedVolumeNumber,
      nextVolumeNumber: completedVolumeNumber + 1,
      completedChapterRange: completedRange,
      survivingCoreEntities,
      deceasedEntityIds,
      longArcVaultToAwaken,
      recentVolumeArchetypeBlacklist,
      ...(recommendedTimeSpanDays !== undefined ? { recommendedTimeSpanDays } : {}),
      scaleAlerts: this.store.getScaleAlerts(),
      ...(prevSummary ? { previousVolumeSummary: prevSummary } : {}),
    };
  }

  /**
   * v8 (Plan A): Intra-volume rolling ArcPlanner state machine (`mode = "arc_planning"`).
   * Generates the next ArcPlan + validated ChapterOutlineCards inside the active volume
   * using a constant-budget live PlanningCanonSnapshot and host-controlled OutlineRegistry.
   */
  async planNextArcInVolume(
    options?: {
      volumeNumber?: number;
      authorHint?: string;
      triggerSource?: BlueprintTriggerSource;
    },
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const existingActive = this.store.getActiveBlueprintRun();
    if (existingActive && existingActive.stage !== "PAUSED") {
      throw new Error(
        `已存在活跃蓝图流程 (${existingActive.runId}, stage=${existingActive.stage})，无法同时执行卷内滚幕。`,
      );
    }

    const authorProfile = this.store.getAuthorProfile();
    const constitution = this.store.getConstitution();
    const bookRoadmap = this.store.getBookRoadmap();
    if (!authorProfile || !constitution || !bookRoadmap) {
      throw new Error("尚未完成开书立项，无法执行卷内滚幕规划。");
    }

    const volumePlans = this.store.getVolumePlans();
    const latestCommitted = this.store.getLatestCommittedChapterNumber();
    const targetVolume =
      (options?.volumeNumber !== undefined
        ? volumePlans.find((v) => v.volumeNumber === options.volumeNumber)
        : volumePlans.find(
            (v) =>
              latestCommitted + 1 >= v.chapterRange[0] &&
              latestCommitted + 1 <= v.chapterRange[1],
          )) ?? volumePlans[volumePlans.length - 1];

    if (!targetVolume) {
      throw new Error("未找到可用的目标卷计划 (VolumePlan)。");
    }

    const existingArcsInVol = this.store.getArcPlans(targetVolume.volumeNumber);
    const volEnd = targetVolume.chapterRange[1];
    const nextCursorCh = Math.max(targetVolume.chapterRange[0], latestCommitted + 1);
    const preSketchedArc = existingArcsInVol.find(
      (a) =>
        nextCursorCh >= a.chapterRange[0] &&
        nextCursorCh <= a.chapterRange[1] &&
        !this.store.getOutlineChapterCard(nextCursorCh),
    );

    const maxChaptersPerArc = this.config.genesis?.maxChaptersPerArc ?? 12;
    let startCh: number;
    let endCh: number;
    let nextArcOrderInVolume: number;

    if (preSketchedArc) {
      startCh = preSketchedArc.chapterRange[0];
      endCh = Math.min(volEnd, preSketchedArc.chapterRange[1]);
      const idxInVol = existingArcsInVol.findIndex(
        (a) => a.arcId === preSketchedArc.arcId,
      );
      const parsedVolOrder = /^arc_v\d+_(\d+)$/.exec(preSketchedArc.arcId);
      // NEVER use preSketchedArc.arcOrder here: arcOrder is book-global across volumes,
      // whereas formatCanonicalArcId(volumeNumber, nextArcOrderInVolume) requires volume-local index!
      nextArcOrderInVolume = parsedVolOrder
        ? Number(parsedVolOrder[1])
        : idxInVol >= 0
          ? idxInVol + 1
          : 1;
    } else {
      const highestArcEnd = existingArcsInVol.reduce(
        (max, a) => Math.max(max, a.chapterRange[1]),
        targetVolume.chapterRange[0] - 1,
      );
      startCh = Math.max(targetVolume.chapterRange[0], highestArcEnd + 1);
      if (startCh > volEnd) {
        throw new Error(
          `第 ${targetVolume.volumeNumber} 卷 [${targetVolume.chapterRange[0]}..${volEnd}] 所有章节均已排满，请执行卷末 Dreaming 并启动跨卷立项 (startNextVolumeGenesis)。`,
        );
      }

      const remainingInVol = volEnd - startCh + 1;
      let arcSpan: number;
      if (remainingInVol <= maxChaptersPerArc) {
        arcSpan = remainingInVol;
      } else if (remainingInVol <= maxChaptersPerArc + 4) {
        // Avoid leaving a tiny 1..4 chapter stub arc at the end of the volume
        arcSpan = Math.ceil(remainingInVol / 2);
      } else {
        arcSpan = Math.min(10, maxChaptersPerArc);
      }
      endCh = Math.min(volEnd, startCh + arcSpan - 1);
      nextArcOrderInVolume = existingArcsInVol.length + 1;
    }

    const precedingArcsInVol = existingArcsInVol.filter(
      (a) => a.chapterRange[1] < startCh,
    );
    const effectiveAuthorHint = [
      options?.authorHint?.trim(),
      preSketchedArc
        ? `【原卷级草图参考（须基于最新 Canon 快照与 carryoverDeltas 刷新细化）】原定幕名：《${preSketchedArc.title}》｜原定核心问题：${preSketchedArc.coreProblem}｜原定出幕目标：${preSketchedArc.exitGoal}`
        : undefined,
    ]
      .filter(Boolean)
      .join("\n");
    const template = getGenreBeatTemplate(
      authorProfile.templateId ?? bookRoadmap.templateId,
    );

    const now = Date.now();
    const run: BlueprintRunRecord = {
      runId: `bp_arc_v${targetVolume.volumeNumber}_${nextArcOrderInVolume}_${now}_${randomUUID().slice(0, 6)}`,
      mode: "arc_planning",
      interactionMode: "autopilot_test",
      templateId: template.templateId,
      baseChapter: latestCommitted,
      targetVolumeNumber: targetVolume.volumeNumber,
      triggerSource: options?.triggerSource ?? "arc_boundary",
      stage: "INIT",
      dialogueHistory: [],
      createdAt: now,
      updatedAt: now,
    };
    this.store.saveBlueprintRun(run);

    try {
      const planningSnapshot = this.contextCompiler.compilePlanningCanonSnapshot(
        latestCommitted,
        targetVolume.volumeNumber,
        { targetChapterRange: [startCh, endCh] },
      );
      const deceasedSet = new Set(
        this.store
          .listEntities()
          .filter((entity) => entity.lifecycle === "deceased")
          .map((entity) => entity.id),
      );
      const facetRegistry = this.store.getFacetRegistry();
      const baseRegistry =
        this.store.getOutlineRegistry() ??
        createInitialOutlineRegistry(template, latestCommitted);

      let stampedArc: ArcPlan | undefined;
      let nextRegistry: OutlineRegistry | undefined;
      let newEntities: CrystallizedBlueprintDraft["seedEntities"] = [];
      let newStages: NonNullable<CrystallizedBlueprintDraft["authorProfile"]["stageCatalog"]> = [];
      let newForeshadowing: CrystallizedBlueprintDraft["seedForeshadowing"] = [];
      let repairFeedback: string[] | undefined;

      for (let attempt = 1; attempt <= 3; attempt++) {
        this.transitionStage(run, "PLANNING_ARC");
        const generated = await this.roleRunner.runArcPlanner({
          planningSnapshot,
          template,
          facetRegistry,
          targetVolume,
          targetChapterRange: [startCh, endCh],
          nextArcOrderInVolume,
          existingArcsInVolume: precedingArcsInVol,
          authorHint: effectiveAuthorHint || undefined,
          repairFeedback,
          signal,
          onStream: this.emitStream(run.runId),
        });

        const workingRegistry = structuredClone(baseRegistry);
        const preserveIds = new Set(
          planningSnapshot.carryoverDeltas.map((d) => d.id),
        );
        const registeredFacetKeys = new Set(
          facetRegistry.map((f) => f.facetKey),
        );
        const milestoneIds = new Set<string>([
          ...(targetVolume.milestoneDeltas ?? []).map((d) => d.id),
          ...(planningSnapshot.activePhase?.milestoneDeltas ?? []).map((d) => d.id),
        ]);
        if (preSketchedArc?.arcOrder !== undefined) {
          generated.arcPlan.arcOrder = preSketchedArc.arcOrder;
        }
        const stamped = stampArcWithRegistry(
          workingRegistry,
          generated.arcPlan,
          nextArcOrderInVolume,
          { preserveDeltaIds: preserveIds, registeredFacetKeys, milestoneIds },
        );
        stampedArc = stamped.arc;
        nextRegistry = workingRegistry;
        // Full-lifecycle canonicalName dedup (active + dormant + deceased) prevents cross-volume ghost clones
        const anyNameToEntity = new Map<string, { id: string; lifecycle: string }>();
        for (const existingEnt of this.store.listEntities()) {
          if (existingEnt.canonicalName.trim()) {
            anyNameToEntity.set(
              `${existingEnt.type}::${existingEnt.canonicalName.trim()}`,
              { id: existingEnt.id, lifecycle: existingEnt.lifecycle },
            );
          }
        }
        const dupIdRemap = new Map<string, string>();
        newEntities = [];
        for (const ent of generated.newEntities) {
          const dupKey = `${ent.type}::${ent.canonicalName.trim()}`;
          const existing = anyNameToEntity.get(dupKey);
          if (existing && existing.id !== ent.id) {
            if (existing.lifecycle !== "deceased") {
              dupIdRemap.set(ent.id, existing.id);
            }
            continue;
          }
          newEntities.push(ent);
          if (ent.canonicalName.trim()) {
            anyNameToEntity.set(dupKey, { id: ent.id, lifecycle: ent.lifecycle });
          }
        }
        if (dupIdRemap.size > 0 && stampedArc.requiredDeltas) {
          for (const d of stampedArc.requiredDeltas) {
            if (dupIdRemap.has(d.subjectId)) {
              d.subjectId = dupIdRemap.get(d.subjectId)!;
            }
            if (d.objectId && dupIdRemap.has(d.objectId)) {
              d.objectId = dupIdRemap.get(d.objectId)!;
            }
          }
        }
        newStages = generated.newStages;
        newForeshadowing = generated.newForeshadowing;

        // Incremental SlotGate for rolling arc
        this.transitionStage(run, "SLOT_GATING");
        const existingArcZones = new Set(
          (authorProfile.stageCatalog ?? [])
            .map((s) => s.zoneGroup?.trim().toLowerCase())
            .filter((z): z is string => Boolean(z)),
        );
        const arcRequiresZone = existingArcZones.size >= 2;
        const arcStagesMissingZone = arcRequiresZone
          ? newStages.filter((s) => !s.zoneGroup?.trim())
          : [];
        const arcCharsMissingGender = newEntities.filter(
          (e) =>
            e.type === "character" &&
            (!e.gender || e.gender === "unspecified"),
        );
        const knownStageIds = new Set([
          ...planningSnapshot.activeStages.map((stage) => stage.entityId),
          ...newStages.map((stage) => stage.entityId),
        ]);
        const invalidStageAccess = newStages.filter((stage) => {
          const invalidDiscovery = (stage.discoveryPredicates ?? []).some(
            (assertion) =>
              !assertion ||
              typeof assertion !== "object" ||
              typeof assertion.subjectId !== "string" ||
              typeof assertion.predicate !== "string" ||
              typeof assertion.op !== "string",
          );
          const validConnections = (stage.connections ?? []).filter(
            (connection) =>
              connection &&
              typeof connection.toStageId === "string" &&
              knownStageIds.has(connection.toStageId),
          );
          const hasOutgoing = validConnections.length > 0;
          const hasIncoming = planningSnapshot.activeStages.some((existing) =>
            existing.connections?.some(
              (connection) => connection.toStageId === stage.entityId,
            ),
          );
          return (
            invalidDiscovery ||
            (planningSnapshot.activeStages.length > 0 && !hasOutgoing && !hasIncoming)
          );
        });
        const span = stampedArc.chapterRange[1] - stampedArc.chapterRange[0] + 1;
        const hardDeltas = (stampedArc.requiredDeltas ?? []).filter(
          (d) => d.irreversibility !== "elastic",
        );
        const minExpectedDay = Math.max(
          planningSnapshot.currentStoryTime?.day ?? 1,
          precedingArcsInVol[precedingArcsInVol.length - 1]?.timeSpanBudget
            ?.expectedEndDay ?? 1,
        );
        const volStartDay = targetVolume.timeSpanBudget?.expectedStartDay ?? 1;
        const volRefEndDay =
          targetVolume.plannedExpectedEndDay ??
          targetVolume.timeSpanBudget?.expectedEndDay;
        const plannedVolSpanDays =
          volRefEndDay !== undefined ? Math.max(1, volRefEndDay - volStartDay + 1) : 0;
        const isClosingArcInVol = endCh >= volEnd;
        const closingArcMinEndDay =
          isClosingArcInVol && plannedVolSpanDays >= 90
            ? volStartDay + Math.floor(plannedVolSpanDays * 0.5)
            : undefined;
        const arcTimeContinuityOk =
          Boolean(stampedArc.timeSpanBudget) &&
          stampedArc.timeSpanBudget!.expectedStartDay >= minExpectedDay &&
          stampedArc.timeSpanBudget!.expectedEndDay >=
            stampedArc.timeSpanBudget!.expectedStartDay &&
          (closingArcMinEndDay === undefined ||
            stampedArc.timeSpanBudget!.expectedEndDay >= closingArcMinEndDay);
        const allPreviousArcsForGuard = this.store
          .getArcPlans()
          .filter((a) => a.chapterRange[1] < startCh);
        const arcConflictGuard = computeConflictEngineGuards({
          allPreviousArcs: allPreviousArcsForGuard,
          currentVolumeArcs: precedingArcsInVol,
          previousVolumes: this.store
            .getVolumePlans()
            .filter((v) => v.volumeNumber < targetVolume.volumeNumber),
          templateId: template.templateId,
        });
        const arcConflictEngineCheck = evaluateArcConflictEngineCompliance({
          arc: stampedArc,
          guard: arcConflictGuard,
          currentVolumeArcs: precedingArcsInVol,
          isClosingArcInVolume: isClosingArcInVol,
          templateId: template.templateId,
        });
        const checks = [
          {
            slotId: "arc_span_and_deltas",
            label: `幕长与变化量 (${startCh}..${endCh})`,
            passed:
              span >= 3 &&
              span <= maxChaptersPerArc &&
              (stampedArc.requiredDeltas?.length ?? 0) >= span &&
              hardDeltas.length >= Math.ceil(span * 0.6),
            detail: `章数=${span}，requiredDeltas=${stampedArc.requiredDeltas?.length ?? 0}（不可逆/信息差=${hardDeltas.length}）`,
          },
          {
            slotId: "arc_time_continuity",
            label: "幕时间预算连续性与收卷跨度",
            passed: arcTimeContinuityOk,
            detail:
              closingArcMinEndDay !== undefined &&
              (stampedArc.timeSpanBudget?.expectedEndDay ?? 0) < closingArcMinEndDay
                ? `收卷尾幕终点仅至 Day ${stampedArc.timeSpanBudget?.expectedEndDay ?? "?"}，远低于本卷原定跨度 ${plannedVolSpanDays} 天的 50%（至少应推进至 Day ${closingArcMinEndDay}，请合理安排闭关/行旅等时间跨越）`
                : `预算 Day ${stampedArc.timeSpanBudget?.expectedStartDay ?? "?"}..${stampedArc.timeSpanBudget?.expectedEndDay ?? "?"}（下限 Day ${minExpectedDay}）`,
          },
          {
            slotId: "arc_conflict_engine_rotation",
            label: "幕级冲突引擎与宏观族轮换冷却",
            passed: arcConflictEngineCheck.passed,
            detail: arcConflictEngineCheck.detail,
          },
          {
            slotId: "arc_no_deceased",
            label: "亡者禁入校验",
            passed:
              !newEntities.some((e) => deceasedSet.has(e.id)) &&
              !(stampedArc.requiredDeltas ?? []).some((d) =>
                deceasedSet.has(d.subjectId),
              ),
            detail: "不得在幕规划中复活已死亡实体",
          },
          {
            slotId: "arc_carryover",
            label: "上幕未完成变化结转",
            passed:
              planningSnapshot.carryoverDeltas.length === 0 ||
              planningSnapshot.carryoverDeltas.every((cd) =>
                (stampedArc!.requiredDeltas ?? []).some(
                  (d) =>
                    d.id === cd.id ||
                    (d.subjectId === cd.subjectId &&
                      d.dimension === cd.dimension &&
                      d.facetKey === cd.facetKey &&
                      d.objectId === cd.objectId &&
                      d.toState === cd.toState),
                ),
              ),
            detail: `待结转 ${planningSnapshot.carryoverDeltas.length} 条`,
          },
          ...(arcRequiresZone
            ? [
                {
                  slotId: "arc_stage_zone_group",
                  label: "多区舞台 zoneGroup 完备性",
                  passed: arcStagesMissingZone.length === 0,
                  detail:
                    arcStagesMissingZone.length === 0
                      ? `本幕新增 ${newStages.length} 处舞台均已声明 zoneGroup`
                      : `以下新增舞台缺少 zoneGroup：${arcStagesMissingZone.map((s) => `${s.name}(${s.entityId})`).join("、")}`,
                },
              ]
            : []),
          {
            slotId: "arc_stage_access_contract",
            label: "新增舞台发现与连通性",
            passed: invalidStageAccess.length === 0,
            detail:
              invalidStageAccess.length === 0
                ? "新增舞台发现谓词合法，且均与既有舞台形成双向可达连接"
                : `以下新增舞台发现谓词非法或缺少双向连接：${invalidStageAccess.map((stage) => `${stage.name}(${stage.entityId})`).join("、")}；必须为相互抵达的舞台补充 connections.toStageId/minTravelMinutes`,
          },
          {
            slotId: "arc_character_gender",
            label: "新登场角色性别锚定",
            passed: arcCharsMissingGender.length === 0,
            detail:
              arcCharsMissingGender.length === 0
                ? "新增角色均已明确 gender"
                : `以下新增角色缺少 gender（请填 male|female|other）：${arcCharsMissingGender.map((e) => `${e.canonicalName}(${e.id})`).join("、")}`,
          },
        ];
        const missingSlotIds = checks
          .filter((c) => !c.passed)
          .map((c) => c.slotId);
        run.slotGateReport = {
          passed: missingSlotIds.length === 0,
          checks,
          missingSlotIds,
        };
        this.store.saveBlueprintRun(run);
        if (missingSlotIds.length === 0) {
          break;
        }
        repairFeedback = checks
          .filter((c) => !c.passed)
          .map((c) => `${c.label}: ${c.detail}`);
        if (attempt === 3) {
          throw new Error(
            `卷内滚幕门禁连续 3 轮未通过：${repairFeedback.join("；")}`,
          );
        }
      }

      if (!stampedArc || !nextRegistry) {
        throw new Error("卷内滚幕未产出有效 ArcPlan");
      }

      const stageEntitiesFromNewStages = newStages.map((s) => ({
        id: s.entityId,
        type: "location" as const,
        canonicalName: s.name,
        aliases: [],
        tier: "supporting" as const,
        lifecycle: "active" as const,
        scopeVolume: targetVolume.volumeNumber,
        firstSeenChapter: startCh,
        lastSeenChapter: startCh,
        briefCard: `${s.name}（${s.category}）：${s.sensoryDetails.join("、")}`,
      }));

      const draft: CrystallizedBlueprintDraft = {
        effectiveFromChapter: startCh,
        authorProfile: {
          ...authorProfile,
          stageCatalog: [...(authorProfile.stageCatalog ?? []), ...newStages],
        },
        constitution,
        facetRegistry,
        bookRoadmap,
        volumePlans: [],
        arcPlans: [stampedArc],
        seedEntities: [...newEntities, ...stageEntitiesFromNewStages],
        seedFacts: [],
        seedForeshadowing: newForeshadowing,
        seedWikiPages: [],
      };

      // Enrich planning snapshot with newly added arc entities/stages so DryRunChecker v2 recognizes them
      const enrichedSnapshot: PlanningCanonSnapshot = {
        ...planningSnapshot,
        activeEntities: [
          ...planningSnapshot.activeEntities,
          ...newEntities.map((e) => ({
            id: e.id,
            canonicalName: e.canonicalName,
            type: e.type,
            tier: e.tier,
            lifecycle: e.lifecycle,
            scopeVolume: e.scopeVolume,
            briefCard: e.briefCard,
          })),
        ],
        activeStages: [...planningSnapshot.activeStages, ...newStages],
      };

      this.stagedRegistries.set(run.runId, nextRegistry);
      run.crystallizedDraft = draft;
      this.store.saveBlueprintRun(run);
      await this.runDryOutlineGate(
        run,
        draft,
        template.templateId,
        this.config.genesis?.maxConsecutiveSameStage ?? 2,
        signal,
        {
          targetArcs: [stampedArc],
          planningSnapshot: enrichedSnapshot,
          outlineRegistry: nextRegistry,
          volumePlan: targetVolume,
          enforceArcDeltaAllocation: true,
        },
      );
      if (run.stage === "NEEDS_HUMAN") return run;

      this.syncArcRequiredDeltasFromAuditedCards(draft.arcPlans, run.dryRunCards);
      run.crystallizedDraft = draft;
      this.assertSemanticCommitReady(run);
      this.transitionStage(run, "COMMITTING_BLUEPRINT");
      const finalRegistry = this.stagedRegistries.get(run.runId) ?? nextRegistry;
      const committed = this.store.commitBlueprintRun(run.runId, draft, {
        outlineRegistry: finalRegistry,
      });
      this.stagedRegistries.delete(run.runId);

      // Persist newly added stages into author_profile.stageCatalog without touching other profile fields
      if (newStages.length > 0) {
        const freshProfile = this.store.getAuthorProfile();
        if (freshProfile) {
          const existingStageIds = new Set(
            (freshProfile.stageCatalog ?? []).map((s) => s.entityId),
          );
          const additions = newStages.filter(
            (s) => !existingStageIds.has(s.entityId),
          );
          if (additions.length > 0) {
            this.store.setSingleton(
              "author_profile",
              {
                ...freshProfile,
                stageCatalog: [...(freshProfile.stageCatalog ?? []), ...additions],
              },
              startCh,
            );
          }
        }
      }

      const outboxSyncedCount = this.config.workspace.autoMaterializeOutbox
        ? this.outboxProjector.flushOutbox()
        : 0;
      this.eventBus.emit({
        type: "canon.committed",
        commitKind: "blueprint",
        runId: committed.runId,
        asOfChapter: this.store.getLatestCommittedChapterNumber(),
        outboxSyncedCount,
        timestamp: Date.now(),
      });
      return committed;
    } catch (err) {
      this.stagedRegistries.delete(run.runId);
      if (signal?.aborted) {
        this.transitionStage(run, "PAUSED");
        return run;
      }
      run.lastError = err instanceof Error ? err.message : String(err);
      this.transitionStage(run, "ABORTED");
      throw err;
    }
  }

  /**
   * v7.5 (3.1) + v8 (Plan A): Starts an Inter-Volume Fractal Genesis run to plan Volume V+1
   * based on Volume V's Balance Sheet, awakened LongArcVault hooks, and anti-repetition archetype blacklist.
   */
  async startNextVolumeGenesis(
    options: {
      completedVolumeNumber: number;
      authorNextVolumeDirection?: string;
      interactionMode?: GenesisInteractionMode;
      blueprintDepth?: BlueprintDepthMode;
      creativeLiberty?: CreativeLibertyLevel;
      volumeSkillIds?: string[];
    },
    signal?: AbortSignal,
  ): Promise<{
    balanceSheet: VolumeBalanceSheet;
    run: BlueprintRunRecord;
  }> {
    const completedVolume = this.store
      .getVolumePlans()
      .find((volume) => volume.volumeNumber === options.completedVolumeNumber);
    if (!completedVolume) {
      throw new Error(`找不到第 ${options.completedVolumeNumber} 卷，无法执行跨卷立项。`);
    }
    const volumeReport = this.store
      .getVolumeReconciliations()
      .find((report) => report.volumeNumber === options.completedVolumeNumber);
    if (volumeReport?.status !== "reconciled") {
      throw new Error(
        `第 ${options.completedVolumeNumber} 卷尚未通过卷级对账（当前=${volumeReport?.status ?? "missing"}），禁止直接开启下一卷。`,
      );
    }
    const balanceSheet = this.buildVolumeBalanceSheet(
      options.completedVolumeNumber,
    );
    const roadmap = this.store.getBookRoadmap();
    const nextVolStart = balanceSheet.completedChapterRange[1] + 1;
    const targetPhase =
      roadmap?.phases.find(
        (p) =>
          nextVolStart >= p.estimatedChapterSpan[0] &&
          nextVolStart <= p.estimatedChapterSpan[1],
      ) ??
      roadmap?.phases.find(
        (p) => p.phaseIndex === balanceSheet.nextVolumeNumber,
      ) ??
      roadmap?.phases[balanceSheet.nextVolumeNumber - 1];
    const futureReservedPhases = (roadmap?.phases ?? []).filter(
      (p) => targetPhase && p.phaseIndex > targetPhase.phaseIndex,
    );

    const seedLines = [
      `【分形跨卷立项 · 规划第 ${balanceSheet.nextVolumeNumber} 卷（承接第 ${balanceSheet.completedVolumeNumber} 卷 Ch.${balanceSheet.completedChapterRange[0]}..${balanceSheet.completedChapterRange[1]}）】`,
      ...(roadmap
        ? [
            `全书宏观母题与终局灯塔：母题「${roadmap.coreTheme}」｜终局愿景「${roadmap.endgameVision}」`,
          ]
        : []),
      ...(targetPhase
        ? [
            `【全书宏观灯塔硬锚点 (BookRoadmap Phase ${targetPhase.phaseIndex}，author_given 不可偏离!)】：本卷所有提案与世界观必须严格紧扣《${targetPhase.title}》（预估 Ch.${targetPhase.estimatedChapterSpan[0]}..${targetPhase.estimatedChapterSpan[1]}，约 ${targetPhase.estimatedTimeSpanDays ?? "按卷预算"} 天）｜核心阶段目标：${targetPhase.thematicGoal}｜尺度上限：${targetPhase.scaleLimitNote}${
              targetPhase.milestoneDeltas?.length
                ? `｜阶段关键里程碑：${targetPhase.milestoneDeltas.map((d) => `${d.subjectId}:${d.fromState}->${d.toState}`).join("；")}`
                : ""
            }`,
          ]
        : []),
      ...(futureReservedPhases.length > 0
        ? [
            `【后续远期卷预留题材与舞台（本卷严禁提前透支或撞车！）】：${futureReservedPhases.map((p) => `Phase ${p.phaseIndex}《${p.title}》`).join("；")}`,
          ]
        : []),
      ...(options.authorNextVolumeDirection?.trim()
        ? [`作者对新一卷的方向指示：${options.authorNextVolumeDirection.trim()}`]
        : []),
      ...(balanceSheet.previousVolumeSummary
        ? [`上一卷终结梗概：${balanceSheet.previousVolumeSummary}`]
        : []),
      `存活核心角色（延续成长与关系债务）：${balanceSheet.survivingCoreEntities.map((e) => `${e.name}(${e.id})`).join("、") || "无"}`,
      ...(balanceSheet.deceasedEntityIds.length > 0
        ? [
            `已死亡/不可复活黑名单（严禁新卷重用）：${balanceSheet.deceasedEntityIds.join("、")}`,
          ]
        : []),
      ...(balanceSheet.longArcVaultToAwaken.length > 0
        ? [
            `需在本卷优先呼应或回收的跨卷主线伏笔（来自 LongArcVault）：${balanceSheet.longArcVaultToAwaken.map((f) => `[${f.id}] ${f.title}(埋于Ch.${f.plantedChapter})`).join("；")}`,
          ]
        : []),
      ...(balanceSheet.recommendedTimeSpanDays !== undefined
        ? [
            `【平滑时间跨度建议】：按剩余全书时间盘子与剩余卷数平滑均摊，本卷建议跨度约 ${balanceSheet.recommendedTimeSpanDays} 天（允许按真实剧情弹性浮动 ±20%，严禁为凑整天数而在卷末单章突跳注水）。`,
          ]
        : []),
      ...(balanceSheet.recentVolumeArchetypeBlacklist.length > 0
        ? [
            `【跨卷开放式“已写黑名单” —— 以下为前卷实际已用过的破局方式与高频手段，本卷严禁换皮雷同，必须明写差异化路径！】：${balanceSheet.recentVolumeArchetypeBlacklist
              .map(
                (b) =>
                  `第${b.volumeNumber}卷=${b.structureArchetype}（破局方式：${b.coreResolutionPattern ?? b.conflictEngine}；反派手法：${b.antagonistTactic}${b.highFreqMechanicTerms?.length ? `；已用高频手段禁区：[${b.highFreqMechanicTerms.join("、")}]` : ""}）`,
              )
              .join("；")}`,
          ]
        : []),
      ...(balanceSheet.scaleAlerts.length > 0
        ? [`尺度防通胀告警：${balanceSheet.scaleAlerts.join("；")}`]
        : []),
    ];

    const run = await this.startRun(
      {
        mode: "inter_volume_genesis",
        triggerSource: "volume_boundary",
        initialInput: seedLines.join("\n"),
        interactionMode: options.interactionMode ?? "proposal_first",
        blueprintDepth: options.blueprintDepth ?? "auto",
        creativeLiberty: options.creativeLiberty ?? "expansive",
        templateId: this.store.getAuthorProfile()?.templateId,
        skillIds: options.volumeSkillIds,
      },
      signal,
    );
    return { balanceSheet, run };
  }

  async revalidateCurrentCandidate(
    runId: string,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    this.revalidatingRuns.add(runId);
    try {
      return await this.resumeFromDryRun(runId, signal);
    } finally {
      this.revalidatingRuns.delete(runId);
    }
  }

  async resolveOutlineSemanticReview(
    runId: string,
    overrides: Array<{
      fingerprint: string;
      reason: string;
      approvedBy: "author" | "simulated_author";
    }>,
    signal?: AbortSignal,
  ): Promise<BlueprintRunRecord> {
    const run = this.requireRun(runId);
    if (run.stage !== "NEEDS_HUMAN" || !run.semanticAudit || !run.crystallizedDraft) {
      throw new Error("当前蓝图没有待裁决的规划语义问题。");
    }
    if (!run.crystallizedDraft.authorProfile.planningSemanticPolicy?.allowHumanOverride) {
      throw new Error("本书为严格规划语义模式，不允许 override，必须修复候选章卡。");
    }
    const validFingerprints = new Set(
      run.semanticAudit.issues
        .filter((issue) => issue.severity === "warning")
        .map((issue) => issue.fingerprint),
    );
    const now = Date.now();
    const accepted = overrides.map((override) => {
      if (!validFingerprints.has(override.fingerprint) || override.reason.trim().length < 6) {
        throw new Error("override 必须对应当前 warning fingerprint，并提供至少 6 字裁决理由。");
      }
      return { ...override, createdAt: now };
    });
    const byFingerprint = new Map(
      (run.semanticOverrides ?? []).map((override) => [override.fingerprint, override] as const),
    );
    for (const override of accepted) byFingerprint.set(override.fingerprint, override);
    run.semanticOverrides = Array.from(byFingerprint.values());
    run.semanticAudit = await this.evaluateSemanticCandidate(
      run,
      run.crystallizedDraft,
      run.dryRunCards,
      signal,
    );
    this.store.saveBlueprintRun(run);
    if (!run.semanticAudit.passed) {
      this.transitionStage(run, "NEEDS_HUMAN");
      return run;
    }
    return await this.resumeFromDryRun(runId, signal);
  }

  abortRun(runId: string): BlueprintRunRecord {
    const run = this.requireRun(runId);
    if (run.stage === "COMMITTED") {
      throw new Error(`蓝图流程 ${runId} 已提交，无法取消。`);
    }
    this.transitionStage(run, "ABORTED");
    return run;
  }

  private syncArcRequiredDeltasFromAuditedCards(
    arcPlans: ArcPlan[] | undefined,
    dryRunCards: ChapterOutlineCard[] | undefined,
  ): void {
    if (!arcPlans?.length || !dryRunCards?.length) return;
    for (const arc of arcPlans) {
      if (!arc.requiredDeltas?.length) continue;
      const cardsInArc = dryRunCards.filter(
        (c) =>
          c.chapterNumber >= arc.chapterRange[0] &&
          c.chapterNumber <= arc.chapterRange[1],
      );
      if (cardsInArc.length === 0) continue;
      const cardDeltaById = new Map<string, StateDeltaSpec>();
      for (const card of cardsInArc) {
        for (const d of card.plannedDeltas ?? []) {
          cardDeltaById.set(d.id, d);
        }
      }
      arc.requiredDeltas = arc.requiredDeltas.map((spec) => {
        const audited = cardDeltaById.get(spec.id);
        if (!audited) return spec;
        // Preserve milestone lineage on arc spec while syncing audited Patcher refinements
        const fulfillsMilestoneIds =
          spec.fulfillsMilestoneIds?.length
            ? spec.fulfillsMilestoneIds
            : audited.fulfillsMilestoneIds;
        return {
          ...audited,
          ...(fulfillsMilestoneIds?.length ? { fulfillsMilestoneIds } : {}),
        };
      });
    }
  }

  private requireRun(runId: string): BlueprintRunRecord {
    const run = this.store.getBlueprintRun(runId);
    if (!run) {
      throw new Error(`未找到蓝图流程: ${runId}`);
    }
    return run;
  }
}
