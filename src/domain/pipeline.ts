import type { RoleModelProfile } from "./config.js";
import type {
  ActiveIndexSnapshot,
  AftershockDebt,
  ArcPlan,
  ArcReconciliationReport,
  ArcSummaryRecord,
  AuthorProfile,
  BookRoadmap,
  ChapterDigestRecord,
  ChapterEmotionTarget,
  ChapterEndingMode,
  ChapterOpeningMode,
  ChapterOutlineCard,
  ChapterPacingRole,
  ChapterPovConfig,
  ConstitutionPatch,
  ConstitutionRecord,
  ContinuityExitState,
  DomainJsonValue,
  EntityLifecycle,
  EntityRecord,
  FacetDefinition,
  FactPredicate,
  ForeshadowingPriority,
  ForeshadowingRecord,
  ForeshadowingStatus,
  ForeshadowingType,
  NarrativeFramingMode,
  NarrativeFocus,
  ObservedStateDelta,
  PersonalityPhaseNote,
  ProvenanceTag,
  ReaderLoadBudget,
  RevealLifecycleStage,
  SceneExperienceGoal,
  StateDeltaSpec,
  StoryTimeCoordinate,
  TemporalFactRecord,
  TimeFlowMode,
  TimeHorizonSpec,
  TimelineEventRecord,
  TruthBibleRecord,
  VolumePlan,
  VolumeSummaryRecord,
  WikiPageRecord,
} from "./memory.js";

// ============================================================================
// Book-Level & Run State Machines
// ============================================================================

export type BookGlobalStatus =
  | "UNINITIALIZED"
  | "IDLE"
  | "BLUEPRINT_LOCKED"
  | "CHAPTER_RUNNING"
  | "DREAMING_RUNNING"
  | "PAUSED"
  | "NEEDS_HUMAN";

export type BlueprintRunMode =
  | "genesis"
  | "amendment"
  | "inter_volume_genesis"
  | "arc_planning";

export interface VolumeBalanceSheet {
  completedVolumeNumber: number;
  nextVolumeNumber: number;
  completedChapterRange: [number, number];
  survivingCoreEntities: Array<{
    id: string;
    name: string;
    tier: EntityRecord["tier"];
    briefCard: string;
  }>;
  deceasedEntityIds: string[];
  longArcVaultToAwaken: Array<{
    id: string;
    title: string;
    plantedChapter: number;
    plantedSummary: string;
    expectedPayoffMinChapter?: number;
    expectedPayoffMaxChapter?: number;
  }>;
  recentVolumeArchetypeBlacklist: Array<{
    volumeNumber: number;
    structureArchetype: string;
    conflictEngine: string;
    antagonistTactic: string;
    payoffStyle: string;
    coreResolutionPattern?: string;
    highFreqMechanicTerms?: string[];
    climaxMechanism?: string;
  }>;
  /** Suggested smoothed story-day span for next volume based on remaining book TimeHorizon */
  recommendedTimeSpanDays?: number;
  scaleAlerts: string[];
  previousVolumeSummary?: string;
}

export type BlueprintTriggerSource =
  | "author"
  | "editor"
  | "escalated_human"
  | "time_budget_drift"
  | "arc_reconciliation_drift"
  | "arc_boundary"
  | "volume_boundary";

export type GenesisInteractionMode = "proposal_first" | "autopilot_test" | "guided";

export type BlueprintDepthMode = "auto" | "light" | "writers_room";

export type CreativeLibertyLevel = "conservative" | "balanced" | "expansive";

export interface GenesisWorkstreamAssessment {
  archetype:
    | "romance_dual_lead"
    | "ensemble_intrigue_action"
    | "dialectic_arena_summit"
    | "solo_progression";
  archetypeConfidence: number;
  narrativeFocus: NarrativeFocus;
  narrativeFocusConfidence: number;
  needsWritersRoomProb: number;
  requiresPerCharLoadoutProb: number;
  needsRuleBibleProb: number;
  needsFairPlayAuditProb: number;
  needsLongRangeProgressionAuditProb: number;
  needsMultiFactionRedTeamProb: number;
  requestedMinCast?: number;
  requestedMinFactions?: number;
  timeHorizonScale: "hours" | "days" | "months_or_years";
  timeHorizonConfidence: number;
}

export interface ComplexityTriageReport {
  recommendedDepth: "light" | "writers_room";
  score: number;
  hardTriggers: string[];
  softSignals: string[];
  requestedMinCast: number;
  /** Optional minimum number of factions/polities requested in seed (e.g. 28 star systems) */
  requestedMinFactions?: number;
  /** True when seed explicitly describes nested political/organizational hierarchies */
  requiresHierarchyTopology?: boolean;
  workstreams?: GenesisWorkstreamAssessment;
  semanticReviewStatus?: "passed" | "needs_author_review" | "unavailable";
  rationale: string;
}

export const DISMISSIBLE_OUTLINE_WARNING_RULES = new Set([
  "CONSECUTIVE_SAME_CONFLICT",
  "ACTOR_DECISION_KNOWLEDGE_UNKNOWN",
  "DELTA_RELATIONAL_STATE_CHAIN_BREAK",
  "REVEAL_CHARACTER_REPLAY",
  "SEMANTIC_NORMALIZATION_LOW_CONFIDENCE",
]);

export interface PlanningSemanticIssue {
  chapterNumber: number;
  category:
    | "key_event"
    | "discovery"
    | "narrative_focus"
    | "actor_decision"
    | "state_continuity"
    | "reveal_replay"
    | "world_medium_drift";
  severity: "warning" | "blocker";
  message: string;
  evidence: string;
  path?: string;
  repairScope?: "objective_patch" | "single_scene" | "structural_replan";
  fingerprint?: string;
}

export interface PlanningSemanticOverride {
  fingerprint: string;
  reason: string;
  approvedBy: "author" | "simulated_author";
  createdAt: number;
}

export interface OutlineSemanticGateReport {
  inputHash: string;
  cardsHash: string;
  status: "completed" | "unavailable" | "needs_human";
  passed: boolean;
  reviewedChapterCount: number;
  issues: PlanningSemanticIssue[];
  summary: string;
  systemOneSignals?: Record<string, number>;
  appliedOverrideFingerprints?: string[];
  dismissedRuleIds?: string[];
}

export interface PlanningSemanticAuditReport {
  reviewedChapterCount: number;
  issues: PlanningSemanticIssue[];
  dismissedRuleIds?: string[];
  summary: string;
}

export interface WritersRoomSideCritique {
  sideId: string;
  sideName: string;
  blockerFlaws: string[];
  counterMoves: string[];
}

export interface BlindDetectiveAuditReport {
  firstImpressionTheory: string;
  misdirectionWorked: boolean;
  deducedTruthAfterHint: string;
  deductionCoverageRatio: number;
  missingClueGaps: string[];
  fairPlayPassed: boolean;
  summary: string;
}

export interface WritersRoomCritiqueReport {
  round: number;
  sideCritiques: WritersRoomSideCritique[];
  blindDetective: BlindDetectiveAuditReport;
  converged: boolean;
}

export type BlueprintRunStage =
  | "INIT"
  | "IDEATING"
  | "PROPOSING_PITCHES"
  | "WRITERS_ROOM"
  | "PLANNING_ARC"
  | "EXPANDING_LAYERS"
  | "SLOT_GATING"
  | "SAMPLING_PROSE"
  | "DRY_RUNNING_OUTLINE"
  | "AUDITING_OUTLINE_SEMANTICS"
  | "NEEDS_HUMAN"
  | "CRYSTALLIZING"
  | "REAUDITING_CANON"
  | "RESOLVING_CONFLICT"
  | "PREFLIGHT_REVIEW"
  | "COMMITTING_BLUEPRINT"
  | "COMMITTED"
  | "PAUSED"
  | "ABORTED";

export type ChapterRunStage =
  | "CREATED"
  | "PLANNING_BEAT"
  | "VALIDATING_BRIEF"
  | "SELECTING_BRIEF"
  | "COMPILING_CONTEXT"
  | "DRAFTING"
  | "RENDERING_STYLE"
  | "STYLE_SCANNING"
  | "STYLE_EDITING"
  | "AUDITING"
  | "REVISING"
  | "EXTRACTING_DELTA"
  | "VERIFYING_DELTA"
  | "COMMITTING"
  | "COMMITTED"
  | "NEEDS_HUMAN"
  | "PAUSED"
  | "SUPERSEDED_BY_AMENDMENT"
  | "ABORTED";

export type DreamingRunStage =
  | "CREATED"
  | "TRIAGING_FORESHADOWING"
  | "AUDITING_CHARACTER_AND_MAP"
  | "RECONCILING_FACTS_AND_SCALE"
  | "COMPRESSING_WIKI_AND_SUMMARIES"
  | "COMMITTING"
  | "COMMITTED"
  | "PAUSED"
  | "ABORTED";

// ============================================================================
// Blueprint (Genesis & Mid-Book Amendment) Contracts
// ============================================================================

export interface IdeationTurnRecord {
  role: "author" | "agent" | "editor";
  content: string;
  timestamp: number;
}

export interface AuthorIntentDelta {
  coreHooks: string[];
  taboos: string[];
  loadBearingRules: string[];
  preferenceNotes: Partial<AuthorProfile>;
  worldAndPlotIntents: string[];
  openQuestionsForAuthor: string[];
  readyToCrystallize: boolean;
}

export interface CrystallizedBlueprintDraft {
  effectiveFromChapter: number;
  authorProfile: AuthorProfile;
  constitution: ConstitutionRecord;
  facetRegistry: FacetDefinition[];
  bookRoadmap: BookRoadmap;
  volumePlans: VolumePlan[];
  arcPlans: ArcPlan[];
  seedEntities: EntityRecord[];
  seedFacts: TemporalFactRecord[];
  seedForeshadowing: ForeshadowingRecord[];
  seedWikiPages: WikiPageRecord[];
  truthBible?: TruthBibleRecord;
}

export type ConflictSeverity = "hard_conflict" | "soft_warning";

export interface CanonConflictItem {
  id: string;
  severity: ConflictSeverity;
  category:
    | "constitution_law"
    | "facet_governance"
    | "entity_vital_or_state"
    | "foreshadowing_contradiction"
    | "timeline_or_epistemic"
    | "prose_continuity";
  conflictingChapter: number;
  evidenceQuote: string;
  description: string;
  blastRadiusEntityIds: string[];
  blastRadiusForeshadowingIds: string[];
  suggestedBridge?: string;
}

export interface CanonConflictReport {
  compatible: boolean;
  items: CanonConflictItem[];
  recommendedResolution?: ConflictResolutionChoice["strategy"];
}

export type ConflictResolutionChoice =
  | {
      strategy: "revise_proposal";
      authorFeedback: string;
    }
  | {
      strategy: "diegetic_bridge";
      bridgeDirective: string;
    }
  | {
      strategy: "controlled_rewind_or_retcon";
      rewindToChapter: number;
      reason: string;
    };

export interface GenesisPitchOption {
  pitchId: string;
  title: string;
  logline: string;
  coreEmotionalPayoff: string;
  leadDynamic: string;
  keyTwistOrContrast: string;
  timeHorizon?: TimeHorizonSpec;
  recommended: boolean;
  embellishmentHighlights: string[];
  /** Recommended Genre Craft Skill IDs selected from the loaded catalog */
  recommendedSkillIds?: string[];
  source: ProvenanceTag;
}

export interface GenesisSlotCheckItem {
  slotId: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface GenesisSlotGateReport {
  passed: boolean;
  checks: GenesisSlotCheckItem[];
  missingSlotIds: string[];
}

export interface SampleProseArtifact {
  sceneTitle: string;
  content: string;
  wordCount: number;
  aiToneScore: number;
  dialogueRatio: number;
  styleSummary: string;
  revisionRound: number;
  approved: boolean;
  authorFeedback?: string;
}

export interface DryRunViolation {
  ruleId: string;
  chapterNumber?: number;
  arcId?: string;
  severity: "blocker" | "warning";
  message: string;
}

export interface DryRunOutlineReport {
  passed: boolean;
  attempts: number;
  totalChaptersChecked: number;
  distinctStagesCount: number;
  leadInteractionRatio: number;
  irreversibleDeltaRatio: number;
  violations: DryRunViolation[];
}

export interface BlueprintRunRecord {
  runId: string;
  mode: BlueprintRunMode;
  interactionMode?: GenesisInteractionMode;
  blueprintDepth?: BlueprintDepthMode;
  resolvedDepth?: "light" | "writers_room";
  complexityTriage?: ComplexityTriageReport;
  semanticTriage?: GenesisWorkstreamAssessment;
  semanticTriageInputHash?: string;
  truthBible?: TruthBibleRecord;
  writersRoomReports?: WritersRoomCritiqueReport[];
  creativeLiberty?: CreativeLibertyLevel;
  templateId?: string;
  /** Active Genre Craft Skill IDs selected/pinned for this blueprint run */
  activeSkillIds?: string[];
  baseChapter: number;
  triggerSource: BlueprintTriggerSource;
  stage: BlueprintRunStage;
  lastActiveStage?: BlueprintRunStage;
  dialogueHistory: IdeationTurnRecord[];
  pitchOptions?: GenesisPitchOption[];
  selectedPitchId?: string;
  intentDelta?: AuthorIntentDelta;
  crystallizedDraft?: CrystallizedBlueprintDraft;
  slotGateReport?: GenesisSlotGateReport;
  sampleProse?: SampleProseArtifact;
  dryRunCards?: ChapterOutlineCard[];
  dryRunReport?: DryRunOutlineReport;
  semanticAudit?: OutlineSemanticGateReport;
  semanticOverrides?: PlanningSemanticOverride[];
  conflictReport?: CanonConflictReport;
  resolutionChoice?: ConflictResolutionChoice;
  simulatedAuthorNotes?: string[];
  pendingDiegeticBridge?: string;
  constitutionPatch?: ConstitutionPatch;
  arcReconciliation?: ArcReconciliationReport;
  targetVolumeNumber?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

// ============================================================================
// Single-Chapter Handoff Contracts (ChapterBrief / AuditReport / MemoryProposal)
// ============================================================================

export interface CharacterMotivation {
  characterName: string;
  characterId?: string;
  immediateGoal: string;
  misunderstandingOrBlindspot?: string;
  unspokenSubtext?: string;
}

/**
 * Single-round isolated role-play simulation output at key decision points (P2).
 * Generated before Director finalizes scenes so characters drive plot choices rather than executing outlines mechanically.
 */
export interface CharacterChoiceSimResult {
  entityId: string;
  characterName: string;
  trueDesireNow: string;
  fearOfLosing: string;
  mostTemptingMove: string;
  selfJustification: string;
  likelyFlawedOrCostlyAction: string;
  unspokenLine: string;
}

export interface SceneDescriptionPlan {
  descriptionMode: "close_up" | "selective" | "skeletal" | "ellipsis";
  focalDetail?: string;
  readerCanInfer: string[];
  mustRemainUnsaid: string[];
  offscreenEvents?: string[];
  stopWhen: string;
  maxDetailClusters?: number;
  maxFullDescriptionParagraphStreak?: number;
}

export type SceneActionType =
  | "conceal"
  | "destroy"
  | "injure"
  | "transfer"
  | "inspect"
  | "send"
  | "disclose";

export interface SceneAction {
  actionId?: string;
  type: SceneActionType;
  actorId: string;
  targetId: string;
  fromLocationId?: string;
  toLocationId?: string;
  bodyFacet?: string;
  knowledgeKey?: string;
  recipientIds?: string[];
  fulfillsDeltaIds?: string[];
}

export interface SceneBeat {
  sceneIndex: number;
  descriptionPlan?: SceneDescriptionPlan;
  locationId: string;
  /** Optional focal sub-zone / agenda stage inside an anchored arena */
  dramaticFocusZone?: string;
  participantIds: string[];
  focusCastIds?: string[];
  ambientCast?: string[];
  /** Single primary foreground goal for this scene (P0 Three-Track) */
  primaryExperienceGoal?: SceneExperienceGoal;
  sceneGoal: string;
  conflictAndTension: string;
  emotionalTurn?: string;
  unspokenTension?: string;
  backgroundConstraints?: string[];
  weightRatio: number;
  shotEntryPoint?: string;
  shotExitPoint?: string;
  narrativeFraming?: NarrativeFramingMode;
  surfacePresentation?: string;
  underlyingTruth?: string;
  characterMotivations?: CharacterMotivation[];
  targetWordsEstimated?: number;
  actions?: SceneAction[];
  fulfillsDeltaIds?: string[];
  fulfillsObligationIds?: string[];
}

export interface ForeshadowingDirectiveItem {
  foreshadowingId?: string;
  title: string;
  instruction: string;
  originSummaryOrChain?: string;
  expectedPayoffWindow?: [number, number];
  priority?: ForeshadowingPriority;
  type?: ForeshadowingType;
  isMisdirection?: boolean;
  underlyingTruth?: string;
}

export interface EpistemicBoundaryRule {
  secretId?: string;
  secretSummary: string;
  knownByEntityIds: string[];
  unknownToEntityIds: string[];
  leakForbiddenNote: string;
}

export interface ActiveStageMapContext {
  currentLocationId: string;
  locationName: string;
  connectedLocationIds: string[];
  travelAndRuleConstraints: string[];
  activeLocalFactionIds: string[];
}

export interface RepetitionGuardReport {
  recentTropeTagsToAvoid: string[];
  recentOpeningPatternsToAvoid: string[];
  recentEndingHooksToAvoid: string[];
  overusedPhrasesToBan: string[];
  bannedActionTags?: string[];
  forcedStageCandidates?: string[];
  cooledMotifLabels?: string[];
  recentOpeningModesToAvoid?: ChapterOpeningMode[];
  recentEndingModesToAvoid?: ChapterEndingMode[];
  confirmedRevealsDoNotReplay?: string[];
}

export interface ProtectedSurvivalAnchor {
  entityId: string;
  name: string;
  futureMilestoneChapter: number;
  futureEventHint: string;
}

export interface ChapterBrief {
  chapterTarget: {
    chapterNumber: number;
    volumeNumber: number;
    arcId: string;
    workingTitle: string;
    targetWordRange: [number, number];
    pacingGoal: string;
    pacingRole?: ChapterPacingRole;
    primaryExperienceGoal?: SceneExperienceGoal;
  };
  continuityAnchor: {
    prevExitState?: ContinuityExitState;
    /** If previous chapter switched away to another thread/location, the latest exit anchor on THIS thread */
    threadPrevExitState?: ContinuityExitState;
    threadPrevChapterNumber?: number;
    timeGap: string;
    timeFlowMode?: TimeFlowMode;
    targetStoryTime?: StoryTimeCoordinate;
    openingMode?: ChapterOpeningMode;
    endingMode?: ChapterEndingMode;
    targetExitHook: string;
  };
  povConfig?: ChapterPovConfig;
  beats: {
    coreProblemToSolve: string;
    scenes: SceneBeat[];
  };
  plannedDeltas?: StateDeltaSpec[];
  addressedObligationIds?: string[];
  contractOverrideReason?: string;
  deferredObligations?: Array<{
    obligationId: string;
    reason: string;
    carryToChapter: number;
  }>;
  emotionTarget?: ChapterEmotionTarget;
  stageId?: string;
  signatureActions?: string[];
  readerLoadBudget?: ReaderLoadBudget;
  pendingAftershockDebts?: AftershockDebt[];
  characterChoiceSims?: CharacterChoiceSimResult[];
  /** Characters with scheduled future milestone/exit chapters that MUST NOT be killed or eliminated prematurely */
  protectedSurvivalEntities?: ProtectedSurvivalAnchor[];
  /** Active physical barrier separations as of the start of this chapter */
  activeIsolatedGroups?: ActiveIndexSnapshot["isolatedGroups"];
  backgroundConstraints?: string[];
  foreshadowingDirectives: {
    mustPlant: ForeshadowingDirectiveItem[];
    mustHint: ForeshadowingDirectiveItem[];
    mustPayOff: ForeshadowingDirectiveItem[];
  };
  epistemicBoundaries: EpistemicBoundaryRule[];
  activeStageMap: ActiveStageMapContext;
  repetitionGuard: RepetitionGuardReport;
  mandatoryBridgeDirectives?: string[];
  scaleConstraintNotes: string[];
  /** Natural-language author scene memorandum formatted for human pacing rather than raw machine JSON */
  authorSceneMemo?: string;
}

export interface OffendingSpan {
  start: number;
  end: number;
  originalText: string;
  category:
    | "cliche"
    | "pathological_number"
    | "decorative_number"
    | "exposition_dump"
    | "jargon_overload"
    | "medium_drift"
    | "preachy_narrator"
    | "repetitive_syntax"
    | "low_dialogue"
    | "structural_pacing"
    | "modifier_overload"
    | "narrative_saturation"
    | "intensifier_overload"
    | "meta_leak"
    | "word_count_overflow";
  severity: "blocker" | "major" | "minor";
  diagnostic: string;
}

export interface ProseQualityReport {
  aiToneScore: number; // 0 (clean human) to 100 (pure AI cliche)
  wordCount: number;
  clicheCount: number;
  clichePerThousandWords: number;
  pathologicalNumberCount: number;
  decorativeNumberCount?: number;
  decorativeNumberPerThousandWords?: number;
  expositionDumpCount?: number;
  comfortZoneHitCount?: number;
  comfortZonePerThousandWords?: number;
  bannedPatternHits: number;
  sentenceLengthStdDev: number;
  singleSentenceParagraphRatio: number;
  dialogueRatio: number;
  modifierStackCount?: number;
  modifierStackPerThousandWords?: number;
  intensifierPerThousandWords?: number;
  melodramaVerbPerThousandWords?: number;
  metaLeakHits?: number;
  wordCountOverflowRatio?: number;
  semanticAuditorHints?: string[];
  semanticNaturalnessScore?: number;
  redundantEmotionCueClusters?: number;
  denseDescriptionParagraphCount?: number;
  maxDenseDescriptionParagraphStreak?: number;
  /** S-1: per-chunk dramatic rhythm labels from System One */
  scenePacingSequence?: string[];
  /** S-1: alert triggered when >= 3 consecutive chunks stall in stagnant_bickering */
  stagnantBickeringAlert?: string;
  offendingSpans: OffendingSpan[];
  summary: string;
}

export interface StyleEditReplacement {
  original: string;
  revised: string;
  reason: string;
}

export interface StyleEditProposal {
  replacements: StyleEditReplacement[];
  overallRationale?: string;
}

export interface ChapterDraftPayload {
  title: string;
  content: string;
  wordCount: number;
  exitAnchor: ContinuityExitState;
}

export type AuditVerdict = "PASS" | "MINOR_REVISION" | "REJECT_STRUCTURAL";

export type AuditViolationCategory =
  | "continuity"
  | "ooc"
  | "epistemic_leak"
  | "hard_law"
  | "foreshadowing"
  | "pacing_or_cliche"
  | "scale_inflation";

export type AuditRepairScope =
  | "objective_patch"
  | "single_scene"
  | "structural_replan";

export interface AuditViolation {
  category: AuditViolationCategory;
  severity: "blocker" | "major" | "minor";
  locationHint: string;
  description: string;
  fixInstruction: string;
  repairScope?: AuditRepairScope;
}

export interface AuditReport {
  verdict: AuditVerdict;
  summary: string;
  violations: AuditViolation[];
  /** Optional 0..10 calibrated rubric score anchored at 7.0 baseline */
  auditScore?: number;
  /** Applied hard ceiling cap reason if any blocker/structural flaw capped the score */
  ceilingCapApplied?: string;
}

export interface FactTransitionProposal {
  action: "upsert_and_close_previous" | "close_only";
  subjectId: string;
  predicate: FactPredicate;
  objectEntityId?: string;
  value: DomainJsonValue;
  evidenceQuote: string;
}

export interface ForeshadowingUpdateProposal {
  action: "plant" | "hint" | "pay_off" | "abandon";
  foreshadowingId?: string;
  title: string;
  type?: ForeshadowingType;
  priority?: ForeshadowingPriority;
  involvedEntityIds?: string[];
  expectedPayoffMinChapter?: number;
  expectedPayoffMaxChapter?: number;
  expectedArcHint?: string;
  isMisdirection?: boolean;
  underlyingTruth?: string;
  revealStageAfter?: RevealLifecycleStage;
  note: string;
  evidenceQuote: string;
}

export interface WikiNoteProposal {
  entityId: string;
  appendObservation: string;
  personalityPhaseChange?: PersonalityPhaseNote;
}

export interface CharacterArcShiftProposal {
  entityId: string;
  beliefOrDefenseShift: string;
  costPaid: string;
  evidenceQuote: string;
}

export interface AliasAdditionProposal {
  entityId: string;
  alias: string;
  evidenceQuote: string;
}

export interface ChapterMemoryProposal {
  chapterDigest: ChapterDigestRecord;
  exitAnchor: ContinuityExitState;
  newEntities: EntityRecord[];
  lifecycleUpdates: Array<{
    entityId: string;
    lifecycle: EntityLifecycle;
  }>;
  /** Newly coined/called diegetic nicknames observed in dialogue that should persist in entities.aliases */
  aliasAdditions?: AliasAdditionProposal[];
  timelineEvents: TimelineEventRecord[];
  factTransitions: FactTransitionProposal[];
  foreshadowingUpdates: ForeshadowingUpdateProposal[];
  wikiNotes: WikiNoteProposal[];
  observedDeltas?: ObservedStateDelta[];
  metabolizedAftershockIds?: string[];
  characterArcShifts?: CharacterArcShiftProposal[];
  detectedActionTags?: string[];
  detectedMotifLabels?: string[];
}

export interface VerificationIssue {
  code:
    | "UNKNOWN_ENTITY"
    | "DECEASED_ENTITY_ACTION"
    | "INVALID_EXISTS_STATUS_ENUM"
    | "PROTECTED_CHARACTER_KILLED_EARLY"
    | "ISOLATED_GROUP_BREACH"
    | "HOUR_CLOCK_MISSING_MINUTES"
    | "HOUR_CLOCK_UNIT_CONFLICT"
    | "EXCLUSIVE_HOLDER_CONFLICT"
    | "FACET_TYPE_INVALID"
    | "FACET_STEP_OVERFLOW"
    | "FACET_STEP_TOO_SOON"
    | "FACET_VOLUME_CAP_EXCEEDED"
    | "FACET_GLOBAL_CEILING_EXCEEDED"
    | "FACET_MISSING_CAUSAL_EVENT"
    | "STORY_TIME_REGRESSION"
    | "STORY_TIME_STRUCTURE_MISSING"
    | "STORY_TIME_PERIOD_REGRESSION"
    | "STORY_TIME_TARGET_MISMATCH"
    | "MISDIRECTION_AS_OBJECTIVE_FACT"
    | "DELTA_MISSED"
    | "MISSING_EVIDENCE_QUOTE";
  message: string;
  subjectId?: string;
  predicate?: string;
}

export interface VerificationResult {
  passed: boolean;
  issues: VerificationIssue[];
}

export interface CompiledContextBundle {
  chapterNumber: number;
  systemSections: {
    invariants: string;
    active_index: string;
    stage_rules: string;
  };
  userPromptPayload: string;
  activeIndex: ActiveIndexSnapshot;
  estimatedTokens: number;
}

export interface BriefGateViolation {
  code: string;
  severity: "blocker" | "major" | "minor";
  repairScope: AuditRepairScope;
  path: string;
  message: string;
  suggestion: string;
}

export interface BriefGateReport {
  passed: boolean;
  violations: BriefGateViolation[];
  semanticAlerts: string[];
  semanticReviewStatus?: "not_run" | "unavailable" | "completed";
  semanticSignals?: Record<string, number>;
  checkedAt: number;
}

export interface BriefCandidateSnapshot {
  capturedAt: number;
  repairCount: number;
  replanCount: number;
  brief: ChapterBrief;
  report: BriefGateReport;
}

export interface DirectorChallengeRiskProfile {
  triggered: boolean;
  reasons: string[];
  dueAftershockCount: number;
  irreversibleDeltaCount: number;
  parallelPov: boolean;
  complexSecrets: boolean;
  climaxOrExit: boolean;
}

export type DirectorCandidateRole = "main" | "challenger";
export type DirectorCandidateStatus =
  | "pending"
  | "generated"
  | "gate_failed"
  | "repairing"
  | "passed"
  | "rejected"
  | "error";

export interface DirectorCandidateUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
  costFromProvider: boolean;
}

export interface DirectorReviewViolation extends BriefGateViolation {
  evidence: string;
}

export interface DirectorCandidateReviewReport {
  passed: boolean;
  violations: DirectorReviewViolation[];
  discardedClaims: string[];
  reviewerProvider: string;
  reviewerModelId: string;
  checkedAt: number;
}

export interface DirectorCandidateRecord {
  candidateId: string;
  role: DirectorCandidateRole;
  provider: string;
  modelId: string;
  profile?: RoleModelProfile;
  status: DirectorCandidateStatus;
  brief?: ChapterBrief;
  gateReport?: BriefGateReport;
  reviewReport?: DirectorCandidateReviewReport;
  reviewError?: string;
  pendingRequest?: { fresh: boolean; feedback?: string };
  briefCandidateHistory: BriefCandidateSnapshot[];
  briefRepairCount: number;
  replanCount: number;
  modelCalls: number;
  directorCalls: number;
  reviewCalls: number;
  latencyMs: number;
  reviewLatencyMs: number;
  usage: DirectorCandidateUsage;
  directorUsage: DirectorCandidateUsage;
  reviewUsage: DirectorCandidateUsage;
  lastError?: string;
}

export interface DirectorChallengeSelection {
  decision: "KEEP_MAIN" | "ADOPT_CHALLENGER" | "REPAIR_SELECTED" | "NEEDS_HUMAN";
  winnerCandidateId?: string;
  reason: string;
  evidence: string[];
  degraded: boolean;
}

export interface DirectorChallengeRunRecord {
  inputHash: string;
  reviewerProfile?: RoleModelProfile;
  risk: DirectorChallengeRiskProfile;
  status: "active" | "selected" | "exhausted";
  candidates: DirectorCandidateRecord[];
  selection?: DirectorChallengeSelection;
  selectionRepairCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChapterCandidateSnapshot {
  capturedAt: number;
  revisionCount: number;
  replanCount: number;
  brief: ChapterBrief;
  draft: ChapterDraftPayload;
  styleQualityReport?: ProseQualityReport;
  auditReport: AuditReport;
}

export type StyleRenderSegmentPosition =
  | "chapter_open"
  | "body"
  | "chapter_close";

export interface StyleRenderSegmentTelemetry {
  segmentId: string;
  segmentPos: StyleRenderSegmentPosition;
  source: "local_direct" | "seed_integrated" | "local_repaired" | "fallback_best_effort";
  charCount: number;
  inLengthRange: boolean;
  seedCount: number;
  selectedSeedIndex?: number;
  repairAttempts: number;
  l0Passed: boolean;
  l0Violations: string[];
  systemOneChecked: boolean;
  systemOnePassed: boolean;
  systemOneFlags: string[];
  factJudgePassed: boolean;
  factJudgeMissingBeats: string[];
  elapsedMs: number;
}

export interface StyleRenderReport {
  mode: "seed_integrated" | "select_first_with_fallback" | "local_only";
  cluster: string;
  localModelId: string;
  integratorModelId?: string;
  totalSegments: number;
  inLengthRangeCount: number;
  bodyClicheLeakCount: number;
  crossSegmentRepeatCount: number;
  factPassedCount: number;
  systemOneFlaggedCount: number;
  localDirectAdoptedCount: number;
  stageDSurgicalEditsApplied: number;
  totalChars: number;
  totalElapsedMs: number;
  segments: StyleRenderSegmentTelemetry[];
  warnings: string[];
}

export interface ChapterRunRecord {
  runId: string;
  chapterNumber: number;
  volumeNumber: number;
  arcId: string;
  stage: ChapterRunStage;
  lastActiveStage?: ChapterRunStage;
  /** Cumulative across local repairs, replans, and human gates; never reset to reopen budget. */
  revisionCount: number;
  /** Cumulative across local repairs, replans, and human gates; never reset to reopen budget. */
  replanCount: number;
  extractRepairCount?: number;
  characterChoiceSims?: CharacterChoiceSimResult[];
  brief?: ChapterBrief;
  compiledContext?: CompiledContextBundle;
  draft?: ChapterDraftPayload;
  /** Preserved Writer plain-prose draft prior to RENDERING_STYLE so pause/resume is idempotent */
  rawDraftBeforeStyleRender?: string;
  styleRenderReport?: StyleRenderReport;
  initialAiToneScore?: number;
  styleQualityReport?: ProseQualityReport;
  styleEditRound?: number;
  styleReplacements?: StyleEditReplacement[];
  auditReport?: AuditReport;
  memoryProposal?: ChapterMemoryProposal;
  verificationResult?: VerificationResult;
  candidateHistory?: ChapterCandidateSnapshot[];
  briefCandidateHistory?: BriefCandidateSnapshot[];
  briefGateReport?: BriefGateReport;
  briefRepairCount?: number;
  directorChallenge?: DirectorChallengeRunRecord;
  directorFeedback?: string;
  directorModelCalls?: number;
  directorLatencyMs?: number;
  directorUsage?: DirectorCandidateUsage;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

// ============================================================================
// Cross-Volume Dreaming Contracts
// ============================================================================

export interface DormantForeshadowingAlert {
  foreshadowingId: string;
  title: string;
  plantedChapter: number;
  chaptersSinceLastUpdate: number;
  priority: ForeshadowingPriority;
  recommendation: string;
}

export interface ScaleInflationAlert {
  facetOrDimension: string;
  observedTrend: string;
  lateralTensionDirective: string;
}

export interface DreamingProposal {
  chapterRange: [number, number];
  dormantAlerts: DormantForeshadowingAlert[];
  abandonedForeshadowingIds: string[];
  hintUpgrades: ForeshadowingUpdateProposal[];
  lifecycleChanges: Array<{
    entityId: string;
    fromLifecycle: EntityLifecycle;
    toLifecycle: EntityLifecycle;
    reason: string;
  }>;
  reconciledFactTransitions: FactTransitionProposal[];
  compactedWikiPages: WikiPageRecord[];
  scaleInflationAlerts: ScaleInflationAlert[];
  arcSummary?: ArcSummaryRecord;
  volumeSummary?: VolumeSummaryRecord;
}

export interface DreamingRunRecord {
  runId: string;
  triggerReason: "arc_end" | "volume_end" | "interval" | "acon_signal" | "manual";
  chapterRange: [number, number];
  stage: DreamingRunStage;
  lastActiveStage?: DreamingRunStage;
  proposal?: DreamingProposal;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CanonSnapshotRecord {
  snapshotId: string;
  rewindToChapter: number;
  fromChapter: number;
  reason: string;
  archivedPayloadJson: string;
  createdAt: number;
}
