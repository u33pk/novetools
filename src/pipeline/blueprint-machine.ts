import { randomUUID } from "node:crypto";
import type { IsolatedRoleAgentRunner } from "../agents/index.js";
import type { ContextCompiler } from "../context/index.js";
import type {
  BlueprintDepthMode,
  BlueprintRunMode,
  BlueprintRunRecord,
  BlueprintRunStage,
  BlueprintTriggerSource,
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
  TruthBibleRecord,
  VolumeBalanceSheet,
  WritersRoomCritiqueReport,
} from "../domain/index.js";
import type { TypedDecisionProvider } from "../decision/index.js";
import type { DerivedEmbeddingIndexer } from "../embedding/index.js";
import type { MemoryService } from "../memory/index.js";
import {
  checkOutlineDryRun,
  evaluateBlueprintComplexity,
  evaluateGenesisSlotGate,
  extractRequestedMinCast,
  getGenreBeatTemplate,
  inferTemplateIdFromSeed,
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
      options.templateId ??
      (options.initialInput
        ? inferTemplateIdFromSeed(options.initialInput)
        : undefined) ??
      this.config.genesis?.defaultTemplateId ??
      "romance_v1";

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
          : semanticTriage.archetype === "dialectic_arena_summit"
            ? "dialectic_arena_v1"
            : "general_ensemble_v1";
    }

    const now = Date.now();
    const run: BlueprintRunRecord = {
      runId: `bp_${now}_${randomUUID().slice(0, 8)}`,
      mode: options.mode,
      interactionMode,
      blueprintDepth: options.blueprintDepth ?? "auto",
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
        const generated = await this.roleRunner.runGenesisPitchGenerator({
          seedInput,
          template,
          creativeLiberty,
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
        });
        if (semanticTriage) {
          if (semanticTriage.needsWritersRoomProb >= 0.75) {
            initialTriage.recommendedDepth = "writers_room";
            initialTriage.score = Math.max(initialTriage.score, 6);
            initialTriage.hardTriggers.push(
              `System One 语义分诊触发编剧室 (p=${semanticTriage.needsWritersRoomProb.toFixed(2)}, archetype=${semanticTriage.archetype}, timeScale=${semanticTriage.timeHorizonScale})`,
            );
          }
          if (semanticTriage.requiresPerCharLoadoutProb >= 0.75) {
            initialTriage.softSignals.push(
              `System One 语义分诊确认全员技能/物品/特性追踪需求 (p=${semanticTriage.requiresPerCharLoadoutProb.toFixed(2)})`,
            );
          }
        }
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
      });
      const resolvedDepth: "light" | "writers_room" =
        depthOverride ??
        (run.blueprintDepth === "light" || run.blueprintDepth === "writers_room"
          ? run.blueprintDepth
          : triage.recommendedDepth);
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
          slotRepairFeedback: repairFeedback,
          signal,
          onStream: this.emitStream(run.runId),
        });

        // Apply ArcSizer immediately to enforce <= maxChaptersPerArc
        draft.arcPlans = sizeAndSplitArcs(draft.arcPlans, {
          maxChaptersPerArc,
        });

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
        const requestedMinCast = Math.max(
          extractRequestedMinCast(seedInput),
          triage.requestedMinCast,
        );
        const charDossierFacet = draft.facetRegistry.find(
          (f) =>
            f.valueType === "json_object" &&
            f.targetEntityTypes.includes("character"),
        );
        const requiresLegacyLoadout =
          charDossierFacet?.facetKey === "character_loadout" &&
          (template.templateId === "general_ensemble_v1" ||
            /技能列表|物品列表|门派特性|完整配置/.test(seedInput));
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
      // If round 2 still didn't converge, do one final Showrunner synthesis incorporating Round 2 feedback without adding a 3rd critique loop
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
    let previousCardsSummary: string | undefined;

    for (let attempt = 1; attempt <= 3; attempt++) {
      this.transitionStage(run, "DRY_RUNNING_OUTLINE");
      const cards = await this.roleRunner.runOutlineDryRunner({
        draft,
        template,
        repairViolations,
        previousCardsSummary,
        signal,
        onStream: this.emitStream(run.runId),
      });

      const report = checkOutlineDryRun(cards, draft.arcPlans.slice(0, 2), template, {
        maxConsecutiveSameStage,
        stagePolicy:
          draft.authorProfile.stagePolicy ?? template.structuralRules.stagePolicy,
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
      previousCardsSummary = cards
        .map(
          (c) =>
            `Ch.${c.chapterNumber}: int=${c.emotionTarget?.intensity ?? "?"}, role=${c.pacingRole ?? "?"}, stage=${c.stageId}, day=${c.targetStoryTime?.day ?? "?"}, open=${c.openingMode ?? "?"}, end=${c.endingMode ?? "?"}`,
        )
        .join(" | ");
      if (attempt === 3) {
        // Deterministic safe self-healing for pure jump-seam closure leftovers (e.g. across parallel_cutaway)
        const unclosedJumpBlockers = repairViolations.filter(
          (v) => v.ruleId === "TIME_JUMP_UNCLOSED_PREV_HOOK" && v.chapterNumber,
        );
        if (
          unclosedJumpBlockers.length > 0 &&
          unclosedJumpBlockers.length === repairViolations.length
        ) {
          const fixChNums = new Set(
            unclosedJumpBlockers.map((v) => v.chapterNumber!),
          );
          const healedCards = cards.map((c) =>
            fixChNums.has(c.chapterNumber)
              ? { ...c, endingMode: "quiet_cut" as const }
              : c,
          );
          const recheck = checkOutlineDryRun(
            healedCards,
            draft.arcPlans.slice(0, 2),
            template,
            {
              maxConsecutiveSameStage,
              stagePolicy:
                draft.authorProfile.stagePolicy ??
                template.structuralRules.stagePolicy,
              motifBudget: draft.authorProfile.motifBudget,
              leadEntityIds: leadIds,
            },
          );
          recheck.attempts = attempt;
          if (recheck.passed) {
            run.dryRunCards = healedCards;
            run.dryRunReport = recheck;
            this.store.saveBlueprintRun(run);
            return;
          }
        }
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
          run.crystallizedDraft = {
            effectiveFromChapter: options.chapterNumber + 1,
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

    const longArcVaultToAwaken = this.memory
      .getLongArcVaultCandidates(latestCh, 60)
      .slice(0, 5)
      .map((f) => ({
        id: f.id,
        title: f.title,
        plantedChapter: f.plantedChapter,
        plantedSummary: f.plantedSummary,
        expectedPayoffMinChapter: f.expectedPayoffMinChapter,
        expectedPayoffMaxChapter: f.expectedPayoffMaxChapter,
      }));

    const volumeSummaries = this.store.listVolumeSummaries();
    const recentVolumeArchetypeBlacklist = volumeSummaries
      .slice(-3)
      .filter((vs) => Boolean(vs.archetypeSignature))
      .map((vs) => ({
        volumeNumber: vs.volumeNumber,
        structureArchetype: vs.archetypeSignature!.structureArchetype,
        conflictEngine: vs.archetypeSignature!.conflictEngine,
        antagonistTactic: vs.archetypeSignature!.antagonistTactic,
        payoffStyle: vs.archetypeSignature!.payoffStyle,
      }));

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
      scaleAlerts: this.store.getScaleAlerts(),
      ...(prevSummary ? { previousVolumeSummary: prevSummary } : {}),
    };
  }

  /**
   * v7.5 (3.1): Starts an Inter-Volume Fractal Genesis run to plan Volume V+1
   * based on Volume V's Balance Sheet, awakened LongArcVault hooks, and anti-repetition archetype blacklist.
   */
  async startNextVolumeGenesis(
    options: {
      completedVolumeNumber: number;
      authorNextVolumeDirection?: string;
      interactionMode?: GenesisInteractionMode;
      blueprintDepth?: BlueprintDepthMode;
      creativeLiberty?: CreativeLibertyLevel;
    },
    signal?: AbortSignal,
  ): Promise<{
    balanceSheet: VolumeBalanceSheet;
    run: BlueprintRunRecord;
  }> {
    const balanceSheet = this.buildVolumeBalanceSheet(
      options.completedVolumeNumber,
    );
    const seedLines = [
      `【分形跨卷立项 · 规划第 ${balanceSheet.nextVolumeNumber} 卷（承接第 ${balanceSheet.completedVolumeNumber} 卷 Ch.${balanceSheet.completedChapterRange[0]}..${balanceSheet.completedChapterRange[1]}）】`,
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
      ...(balanceSheet.recentVolumeArchetypeBlacklist.length > 0
        ? [
            `【跨卷结构防同构黑名单 —— 本卷严禁重复以下前卷桥段原型！】：${balanceSheet.recentVolumeArchetypeBlacklist.map((b) => `第${b.volumeNumber}卷=${b.structureArchetype}(${b.conflictEngine} / ${b.antagonistTactic})`).join("；")}`,
          ]
        : []),
      ...(balanceSheet.scaleAlerts.length > 0
        ? [`尺度防通胀告警：${balanceSheet.scaleAlerts.join("；")}`]
        : []),
    ];

    const run = await this.startRun(
      {
        mode: "inter_volume_genesis",
        triggerSource: "author",
        initialInput: seedLines.join("\n"),
        interactionMode: options.interactionMode ?? "proposal_first",
        blueprintDepth: options.blueprintDepth ?? "auto",
        creativeLiberty: options.creativeLiberty ?? "expansive",
        templateId: this.store.getAuthorProfile()?.templateId,
      },
      signal,
    );
    return { balanceSheet, run };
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
