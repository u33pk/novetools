import {
  AgentRuntimeInvoker,
  type RoleStreamObserver,
} from "./agent-invoker.js";
import type { NovelModelRuntime } from "./model-runtime.js";
import { AutopilotReviewRoles } from "./roles/autopilot-roles.js";
import { ChapterProductionRoles } from "./roles/chapter-roles.js";
import { EvaluationRoles } from "./roles/evaluation-roles.js";
import { GenesisBlueprintRoles } from "./roles/genesis-roles.js";
import { MemoryConsolidationRoles } from "./roles/memory-roles.js";
import { WritersRoomRoles } from "./roles/writers-room-roles.js";

export type { RoleExecutionOverrides, RoleStreamObserver } from "./agent-invoker.js";

/**
 * Thin Facade preserving 100% backwards-compatible `IsolatedRoleAgentRunner` API
 * while delegating every role family to dedicated cohesive modules under `src/agents/roles/`.
 */
export class IsolatedRoleAgentRunner {
  readonly invoker: AgentRuntimeInvoker;
  readonly autopilot: AutopilotReviewRoles;
  readonly writersRoom: WritersRoomRoles;
  readonly genesis: GenesisBlueprintRoles;
  readonly chapter: ChapterProductionRoles;
  readonly memory: MemoryConsolidationRoles;
  readonly evaluation: EvaluationRoles;

  constructor(runtime: NovelModelRuntime) {
    this.invoker = new AgentRuntimeInvoker(runtime);
    this.autopilot = new AutopilotReviewRoles(this.invoker);
    this.writersRoom = new WritersRoomRoles(this.invoker);
    this.genesis = new GenesisBlueprintRoles(this.invoker);
    this.chapter = new ChapterProductionRoles(this.invoker);
    this.memory = new MemoryConsolidationRoles(this.invoker);
    this.evaluation = new EvaluationRoles(this.invoker);
  }

  runIdeationTurn(
    ...args: Parameters<AutopilotReviewRoles["runIdeationTurn"]>
  ): ReturnType<AutopilotReviewRoles["runIdeationTurn"]> {
    return this.autopilot.runIdeationTurn(...args);
  }

  runSimulatedAuthorPitchReview(
    ...args: Parameters<AutopilotReviewRoles["runSimulatedAuthorPitchReview"]>
  ): ReturnType<AutopilotReviewRoles["runSimulatedAuthorPitchReview"]> {
    return this.autopilot.runSimulatedAuthorPitchReview(...args);
  }

  runSimulatedAuthorTruthBibleReview(
    ...args: Parameters<AutopilotReviewRoles["runSimulatedAuthorTruthBibleReview"]>
  ): ReturnType<AutopilotReviewRoles["runSimulatedAuthorTruthBibleReview"]> {
    return this.autopilot.runSimulatedAuthorTruthBibleReview(...args);
  }

  runSimulatedAuthorSampleReview(
    ...args: Parameters<AutopilotReviewRoles["runSimulatedAuthorSampleReview"]>
  ): ReturnType<AutopilotReviewRoles["runSimulatedAuthorSampleReview"]> {
    return this.autopilot.runSimulatedAuthorSampleReview(...args);
  }

  runSimulatedAuthorConflictResolution(
    ...args: Parameters<AutopilotReviewRoles["runSimulatedAuthorConflictResolution"]>
  ): ReturnType<AutopilotReviewRoles["runSimulatedAuthorConflictResolution"]> {
    return this.autopilot.runSimulatedAuthorConflictResolution(...args);
  }

  runSimulatedAuthorPreflightReview(
    ...args: Parameters<AutopilotReviewRoles["runSimulatedAuthorPreflightReview"]>
  ): ReturnType<AutopilotReviewRoles["runSimulatedAuthorPreflightReview"]> {
    return this.autopilot.runSimulatedAuthorPreflightReview(...args);
  }

  runShowrunnerTruthBible(
    ...args: Parameters<WritersRoomRoles["runShowrunnerTruthBible"]>
  ): ReturnType<WritersRoomRoles["runShowrunnerTruthBible"]> {
    return this.writersRoom.runShowrunnerTruthBible(...args);
  }

  runFactionRedTeamer(
    ...args: Parameters<WritersRoomRoles["runFactionRedTeamer"]>
  ): ReturnType<WritersRoomRoles["runFactionRedTeamer"]> {
    return this.writersRoom.runFactionRedTeamer(...args);
  }

  runBlindDetectiveAudit(
    ...args: Parameters<WritersRoomRoles["runBlindDetectiveAudit"]>
  ): ReturnType<WritersRoomRoles["runBlindDetectiveAudit"]> {
    return this.writersRoom.runBlindDetectiveAudit(...args);
  }

  runGenesisPitchGenerator(
    ...args: Parameters<GenesisBlueprintRoles["runGenesisPitchGenerator"]>
  ): ReturnType<GenesisBlueprintRoles["runGenesisPitchGenerator"]> {
    return this.genesis.runGenesisPitchGenerator(...args);
  }

  runBlueprintLayerExpander(
    ...args: Parameters<GenesisBlueprintRoles["runBlueprintLayerExpander"]>
  ): ReturnType<GenesisBlueprintRoles["runBlueprintLayerExpander"]> {
    return this.genesis.runBlueprintLayerExpander(...args);
  }

  runSampleProseWriter(
    ...args: Parameters<GenesisBlueprintRoles["runSampleProseWriter"]>
  ): ReturnType<GenesisBlueprintRoles["runSampleProseWriter"]> {
    return this.genesis.runSampleProseWriter(...args);
  }

  runCastRosterExpander(
    ...args: Parameters<GenesisBlueprintRoles["runCastRosterExpander"]>
  ): ReturnType<GenesisBlueprintRoles["runCastRosterExpander"]> {
    return this.genesis.runCastRosterExpander(...args);
  }

  runEntityDossierExpander(
    ...args: Parameters<GenesisBlueprintRoles["runEntityDossierExpander"]>
  ): ReturnType<GenesisBlueprintRoles["runEntityDossierExpander"]> {
    return this.genesis.runEntityDossierExpander(...args);
  }

  runOutlineDryRunner(
    ...args: Parameters<GenesisBlueprintRoles["runOutlineDryRunner"]>
  ): ReturnType<GenesisBlueprintRoles["runOutlineDryRunner"]> {
    return this.genesis.runOutlineDryRunner(...args);
  }

  runOutlineDryRunnerWithSession(
    ...args: Parameters<GenesisBlueprintRoles["runOutlineDryRunnerWithSession"]>
  ): ReturnType<GenesisBlueprintRoles["runOutlineDryRunnerWithSession"]> {
    return this.genesis.runOutlineDryRunnerWithSession(...args);
  }

  runOutlineCardPatcher(
    ...args: Parameters<GenesisBlueprintRoles["runOutlineCardPatcher"]>
  ): ReturnType<GenesisBlueprintRoles["runOutlineCardPatcher"]> {
    return this.genesis.runOutlineCardPatcher(...args);
  }

  runArcPlanner(
    ...args: Parameters<GenesisBlueprintRoles["runArcPlanner"]>
  ): ReturnType<GenesisBlueprintRoles["runArcPlanner"]> {
    return this.genesis.runArcPlanner(...args);
  }

  runNextVolumeLayerExpander(
    ...args: Parameters<GenesisBlueprintRoles["runNextVolumeLayerExpander"]>
  ): ReturnType<GenesisBlueprintRoles["runNextVolumeLayerExpander"]> {
    return this.genesis.runNextVolumeLayerExpander(...args);
  }

  runCrystallizer(
    ...args: Parameters<GenesisBlueprintRoles["runCrystallizer"]>
  ): ReturnType<GenesisBlueprintRoles["runCrystallizer"]> {
    return this.genesis.runCrystallizer(...args);
  }

  runCanonReAuditor(
    ...args: Parameters<GenesisBlueprintRoles["runCanonReAuditor"]>
  ): ReturnType<GenesisBlueprintRoles["runCanonReAuditor"]> {
    return this.genesis.runCanonReAuditor(...args);
  }

  runCharacterChoiceSimulation(
    ...args: Parameters<ChapterProductionRoles["runCharacterChoiceSimulation"]>
  ): ReturnType<ChapterProductionRoles["runCharacterChoiceSimulation"]> {
    return this.chapter.runCharacterChoiceSimulation(...args);
  }

  runDirector(
    ...args: Parameters<ChapterProductionRoles["runDirector"]>
  ): ReturnType<ChapterProductionRoles["runDirector"]> {
    return this.chapter.runDirector(...args);
  }

  runWriter(
    ...args: Parameters<ChapterProductionRoles["runWriter"]>
  ): ReturnType<ChapterProductionRoles["runWriter"]> {
    return this.chapter.runWriter(...args);
  }

  runStyleEditor(
    ...args: Parameters<ChapterProductionRoles["runStyleEditor"]>
  ): ReturnType<ChapterProductionRoles["runStyleEditor"]> {
    return this.chapter.runStyleEditor(...args);
  }

  runSurgicalDetailRepair(
    ...args: Parameters<ChapterProductionRoles["runSurgicalDetailRepair"]>
  ): ReturnType<ChapterProductionRoles["runSurgicalDetailRepair"]> {
    return this.chapter.runSurgicalDetailRepair(...args);
  }

  runLocalizedSceneRepair(
    ...args: Parameters<ChapterProductionRoles["runLocalizedSceneRepair"]>
  ): ReturnType<ChapterProductionRoles["runLocalizedSceneRepair"]> {
    return this.chapter.runLocalizedSceneRepair(...args);
  }

  runAuditor(
    ...args: Parameters<ChapterProductionRoles["runAuditor"]>
  ): ReturnType<ChapterProductionRoles["runAuditor"]> {
    return this.chapter.runAuditor(...args);
  }

  runExtractor(
    ...args: Parameters<MemoryConsolidationRoles["runExtractor"]>
  ): ReturnType<MemoryConsolidationRoles["runExtractor"]> {
    return this.memory.runExtractor(...args);
  }

  runDreamer(
    ...args: Parameters<MemoryConsolidationRoles["runDreamer"]>
  ): ReturnType<MemoryConsolidationRoles["runDreamer"]> {
    return this.memory.runDreamer(...args);
  }

  runJudgeChunkAudit(
    ...args: Parameters<EvaluationRoles["runJudgeChunkAudit"]>
  ): ReturnType<EvaluationRoles["runJudgeChunkAudit"]> {
    return this.evaluation.runJudgeChunkAudit(...args);
  }

  runJudgeReduceSynthesis(
    ...args: Parameters<EvaluationRoles["runJudgeReduceSynthesis"]>
  ): ReturnType<EvaluationRoles["runJudgeReduceSynthesis"]> {
    return this.evaluation.runJudgeReduceSynthesis(...args);
  }

  runPlanningSemanticAudit(
    ...args: Parameters<EvaluationRoles["runPlanningSemanticAudit"]>
  ): ReturnType<EvaluationRoles["runPlanningSemanticAudit"]> {
    return this.evaluation.runPlanningSemanticAudit(...args);
  }
}
