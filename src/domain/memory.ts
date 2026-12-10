export type DomainJsonValue =
  | null
  | boolean
  | number
  | string
  | DomainJsonValue[]
  | { [key: string]: DomainJsonValue };

// ============================================================================
// Layer 0: Immutable Raw Transcripts (chapters)
// ============================================================================

export interface StoryTimeCoordinate {
  day: number;
  period?: string;
  /** Monotonic ordinal within the given period label; intra-day conventions may use 0..5, while longer eras use their own non-negative sequence. */
  periodOrder?: number;
  /** Structured elapsed minutes within an hour-scale event/day (e.g. 0..720 for a 12-hour dungeon) */
  elapsedMinutes?: number;
  /** Structured calendar month (1..12) for deterministic continuity checks without regex guessing */
  calendarMonth?: number;
  label: string;
  /** Optional genre-agnostic calendar/season/era anchor, e.g. "九月下旬·初秋" or "太初历三千二百年" */
  calendarHint?: string;
}

export type TimeHorizonUnit =
  | "hours"
  | "days"
  | "months"
  | "years"
  | "centuries"
  | "millennia";

export interface TimeHorizonSpec {
  totalValue: number;
  unit: TimeHorizonUnit;
  estimatedTotalDays: number;
  startCalendarLabel: string;
  rationale: string;
  source?: ProvenanceTag;
}

export interface TimeSpanBudget {
  expectedStartDay: number;
  expectedEndDay: number;
  startCalendarLabel: string;
  endCalendarLabel: string;
  startCalendarMonth?: number;
  endCalendarMonth?: number;
  rationale?: string;
}

export interface ContinuityExitState {
  locationId: string;
  presentEntityIds: string[];
  ongoingAction: string;
  emotionalTone: string;
  lastLineOrMoment: string;
  storyTime: StoryTimeCoordinate;
  unresolvedBeatHook: string;
}

export interface ChapterRecord {
  chapterNumber: number;
  volumeNumber: number;
  arcId: string;
  title: string;
  content: string;
  wordCount: number;
  storyTime: StoryTimeCoordinate;
  exitAnchor: ContinuityExitState;
  contentHash: string;
  createdAt: number;
}

// ============================================================================
// Layer 1: Constitution & Genre-Agnostic Facet Registry
// ============================================================================

export interface TimedRuleSpec {
  id: string;
  ruleName: string;
  /** Fact predicate whose activation starts the countdown (e.g. "exists_status", "custom_facet:truce_state") */
  triggerPredicate: FactPredicate;
  /** Optional normalized string values matching the trigger (e.g. ["dead", "eliminated"]) */
  triggerValues?: string[];
  /** Countdown duration in story minutes (e.g. 60 for 1 hour, 1440 for 24 hours) */
  durationMinutes: number;
  /** Genre-neutral expiration consequence note (supports {{entityName}}, {{triggerChapter}}, {{triggerTime}}, {{elapsedDesc}}) */
  expiryConsequenceNote: string;
}

export interface ConstitutionRecord {
  worldLaws: string[];
  scaleAnchors: string[];
  protagonistCore: string[];
  styleGuide: string[];
  taboos: string[];
  /** Data-driven timed world rules (replaces hardcoded genre-specific countdown heuristics) */
  timedRules?: TimedRuleSpec[];
  updatedAtChapter: number;
}

export type EntityType =
  | "character"
  | "faction"
  | "location"
  | "artifact"
  | "concept";

export type EntityTier = "protagonist" | "major" | "supporting" | "minor";

export type EntityLifecycle = "active" | "dormant" | "resolved" | "deceased";

export type FacetValueType =
  | "ordered_enum"
  | "number_range"
  | "string"
  | "json_object";

export type FacetCardinality = "single" | "multi";

export interface ScaleGovernanceRule {
  globalCeiling?: string | number;
  maxDeltaPerArc?: number;
  minChaptersPerStep?: number;
  volumeCaps?: Record<number, string | number>;
  costSymmetry?: string;
}

export interface FacetTransitionRule {
  forbidWhenStatuses?: string[];
  maxStepJump?: number;
  requireCausalEvent?: boolean;
}

export interface FacetDefinition {
  facetKey: string;
  label: string;
  description: string;
  targetEntityTypes: EntityType[];
  valueType: FacetValueType;
  orderedValues?: string[];
  numericBounds?: {
    min?: number;
    max?: number;
  };
  cardinality: FacetCardinality;
  transitionRule?: FacetTransitionRule;
  scaleGovernance?: ScaleGovernanceRule;
}

// ============================================================================
// Layer 1.5: Author Profile, StateDelta & Macro Blueprint ("远粗近细" v2)
// ============================================================================

export type ProvenanceTag =
  | "author_given"
  | "agent_proposed"
  | "agent_embellished"
  | "template_default";

export type StateDeltaDimension =
  | "relationship"
  | "knowledge"
  | "belief"
  | "location"
  | "possession"
  | "standing"
  | "vitality"
  | "facet";

export type DeltaIrreversibility = "irreversible" | "elastic" | "info_shift";

export type KnowledgeLifecycleStage =
  | "unknown"
  | "aware"
  | "suspected"
  | "believed"
  | "confirmed"
  | "refuted";

export type PlanningEventPresentation = "onscreen" | "reported_offscreen";

export interface PlanningEventSpec {
  eventKey: string;
  actorIds: string[];
  summary: string;
  stageId?: string;
  presentation: PlanningEventPresentation;
  witnessOrReporterIds?: string[];
  sourceEventKeys?: string[];
  shockType?: TimelineShockType;
}

export interface RevealCharacterProgress {
  entityId: string;
  stageAfter: RevealLifecycleStage;
  sourceEventKey?: string;
}

export interface RevealProgressUpdate {
  topicKey: string;
  readerStageAfter?: RevealLifecycleStage;
  characterProgress?: RevealCharacterProgress[];
  sourceEventKeys?: string[];
}

export interface PlanningActorDecisionOption {
  optionKey: string;
  summary: string;
  expectedCost?: string;
  expectedPayoff?: string;
}

export interface PlanningActorDecision {
  actorId: string;
  goal: string;
  knownTrackKeys: string[];
  options: PlanningActorDecisionOption[];
  selectedOptionKey: string;
  constraints: string[];
  rationale: string;
  resultEventKey: string;
}

export interface KeyEventRealization {
  functionKeys: string[];
  participantIds: string[];
  inputTrackKeys: string[];
  outputTrackKeys: string[];
  causalEventKeys: string[];
  targetDeltaIds: string[];
}

export interface StateDeltaSpec {
  id: string;
  dimension: StateDeltaDimension;
  facetKey?: string;
  subjectId: string;
  objectId?: string;
  fromState: string;
  toState: string;
  irreversibility: DeltaIrreversibility;
  costOrTrigger: string;
  trackKey?: string;
  fromStateKey?: string;
  toStateKey?: string;
  causedByEventKeys?: string[];
  source?: ProvenanceTag;
  /** Roadmap/Volume milestone IDs fulfilled by this independently identified arc delta. */
  fulfillsMilestoneIds?: string[];
  /** Scene indexes that must actually execute this delta, not merely mention it in planning. */
  realizedBySceneIndexes?: number[];
}

export interface ObservedStateDelta {
  plannedDeltaId?: string;
  dimension: StateDeltaDimension;
  facetKey?: string;
  trackKey?: string;
  subjectId: string;
  objectId?: string;
  fromState: string;
  toState: string;
  fromStateKey?: string;
  toStateKey?: string;
  irreversibility: DeltaIrreversibility;
  fulfillsMilestoneIds?: string[];
  evidenceQuote: string;
}

export interface TabooDirectivePair {
  taboo: string;
  positiveDirective: string;
  source?: ProvenanceTag;
}

export type ConflictEngine =
  | "investigation"
  | "survival_escape"
  | "trial_competition"
  | "negotiation_politics"
  | "infiltration_heist"
  | "defense_escort"
  | "expedition_discovery"
  | "direct_confrontation"
  | "relational_dilemma";

export type ConflictEngineFamily =
  | "cerebral"
  | "kinetic"
  | "character_arena";

export type ArcOutcomePolarity =
  | "decisive_win"
  | "costly_advance"
  | "partial_setback"
  | "strategic_retreat";

/**
 * Genre-agnostic world-texture contract anchored at Genesis per book.
 * Prevents LLM pretraining priors (e.g. corporate finance, supply-chain auditing,
 * cyber/software jargon) from leaking into incompatible worlds (e.g. xianxia/historical).
 */
export interface DiegeticGrammar {
  /** Native conflict & negotiation vehicles authentic to this world (e.g., 3~6 items) */
  nativeConflictVehicles: string[];
  /** Cross-genre / anachronistic jargon & plot tropes strictly forbidden in this world */
  anachronismBlacklist: string[];
  /** Authentic path for major breakthroughs / climactic resolution in this world */
  nativeBreakthroughPath?: string;
  source?: ProvenanceTag;
}

export interface ConflictEngineGuard {
  recentArcEngines: Array<{
    arcId: string;
    volumeNumber: number;
    conflictEngine: ConflictEngine;
    family: ConflictEngineFamily;
    protagonistOutcome?: ArcOutcomePolarity;
  }>;
  bannedEnginesForNextArc: ConflictEngine[];
  bannedFamiliesForNextArc: ConflictEngineFamily[];
  recommendedEnginesForNextArc: ConflictEngine[];
  usedEnginesInCurrentVolume: ConflictEngine[];
  usedFamiliesInCurrentVolume: ConflictEngineFamily[];
  usedOutcomesInCurrentVolume: ArcOutcomePolarity[];
  bannedPrimaryEnginesForNextVolume: ConflictEngine[];
  bannedPrimaryFamiliesForNextVolume: ConflictEngineFamily[];
  guidanceNote: string;
}

export interface ReaderContract {
  logline: string;
  coreEmotionalPayoff: string;
  highlightScenes: string[];
  toneBenchmarks: string[];
  /** Genre-agnostic anchor defining the world medium, real stakes of failure/death, and diegetic character behavior norm */
  worldMediumAnchor?: string;
  /** Genre-agnostic naming culture matching the world medium (e.g. quirky gamer handles vs historical/modern realism) */
  namingCulture?: string;
  /** World-native conflict vehicles & anachronism blacklist anchored at genesis */
  diegeticGrammar?: DiegeticGrammar;
  tabooDirectivePairs: TabooDirectivePair[];
  source?: ProvenanceTag;
}

export type CharacterGender = "male" | "female" | "other" | "unspecified";

export interface DiegeticNicknamePlan {
  nickname: string;
  /** called_by_peers: 他人对话吐槽/叫阵中自然喊出 | earned_in_scene: 经由具体高光或社死事件现场催生 */
  origin: "called_by_peers" | "earned_in_scene";
  /** 谁在什么情境或事件后喊出这个外号 */
  triggerOrCallerHint: string;
}

export interface CharacterDeepCard {
  entityId: string;
  name: string;
  gender?: CharacterGender;
  /** True for the 4~6 book-wide spotlight characters whose names/IDs must be effortlessly memorable */
  isSpotlight?: boolean;
  /** Diegetic nickname plan: strictly introduced via dialogue or earned in a scene, NEVER in narrator bio dumps */
  diegeticNicknamePlan?: DiegeticNicknamePlan;
  roleType: "protagonist" | "love_interest" | "antagonist" | "ally_or_foil";
  want: string;
  fear: string;
  misbelief: string;
  /** Three-layer psychological core (P0 three-track upgrade, backward-compatible with `misbelief`) */
  hardBoundary?: string;
  habitualDefense?: string;
  evolvingMisbelief?: string;
  stakes: string;
  voiceSample: string;
  quirkOrSubtext?: string;
  source?: ProvenanceTag;
}

export interface RelationshipArcEdge {
  id: string;
  fromEntityId: string;
  toEntityId: string;
  relationLabel: string;
  entryState: string;
  volumeExitTarget: string;
  coreTension: string;
  source?: ProvenanceTag;
}

export interface StageConnectionSpec {
  toStageId: string;
  minTravelMinutes?: number;
}

export interface StageLocationSpec {
  entityId: string;
  name: string;
  category: string;
  /** Optional genre-agnostic spatial isolation zone (e.g. "hub" vs "zone_v1", "island" vs "mainland"). Unused in single-zone books. */
  zoneGroup?: string;
  discoveryPredicates?: StatePredicateAssertion[];
  connections?: StageConnectionSpec[];
  sensoryDetails: string[];
  dramaticAffordance: string;
  source?: ProvenanceTag;
}

export interface NarrativeKeyEventPolicy {
  eventKey: string;
  allowedChapterRanges: Array<[number, number]>;
  maxOccurrences: number;
  requiredMilestoneId?: string;
  requiredDeltaId?: string;
  requiredConflictTypes?: string[];
  /** Book-defined semantic functions the scene must causally realize, not merely name. */
  requiredSceneFunctions?: string[];
  requiredDeltaTarget?: {
    dimension: StateDeltaDimension;
    facetKey?: string;
    subjectId: string;
    objectId?: string;
    toState: string;
  };
}

export interface MotifBudgetItem {
  label: string;
  maxAppearancesPer30Chapters: number;
  cooldownChapters: number;
  alternativePool: string[];
  source?: ProvenanceTag;
}

export interface StyleDnaSpec {
  narrativeDistance: string;
  dialogueRatioRange: [number, number];
  sentenceRhythm: string;
  sensoryPriority: string[];
  subtextRule: string;
  source?: ProvenanceTag;
}

export interface ChapterEmotionTarget {
  chapterNumber?: number;
  primaryEmotion: string;
  intensity: 1 | 2 | 3 | 4 | 5;
  readerPayoff: string;
}

export interface GenreBeatDefinition {
  beatId: string;
  orderIndex: number;
  name: string;
  relativeWindow: [number, number];
  narrativePurpose: string;
  requiredDeltaPatterns: Array<{
    dimension: StateDeltaDimension;
    facetKey?: string;
    direction: "increase" | "decrease" | "shift" | "reveal";
    irreversibility: DeltaIrreversibility;
  }>;
  emotionTarget: {
    primaryEmotion: string;
    intensityRange: [number, number];
    readerPayoff: string;
  };
  stageHint: string;
  antiPatterns: string[];
}

export type StageRotationPolicy = "rotating_locations" | "anchored_arena";

export interface GenreBeatTemplate {
  templateId: string;
  genreLabel: string;
  requiredFacetSeeds: FacetDefinition[];
  beats: GenreBeatDefinition[];
  structuralRules: {
    maxChaptersWithoutPrimaryDelta: number;
    maxConsecutiveSameConflictType: number;
    minLeadInteractionRatio: number;
    emotionCurveMinPeakPerArc: number;
    maxConsecutiveFlatEmotionChapters: number;
    minDistinctStagesPerArc?: number;
    /** Controls whether dry-run & runtime guards rotate physical rooms or rotate focus zones inside an anchored arena */
    stagePolicy?: StageRotationPolicy;
  };
}

export interface SpineBeatMarker {
  beatId: string;
  name: string;
  relativeWindow: [number, number];
  targetSummary: string;
}

export interface NarrativeSpine {
  templateId: string;
  spineBeats: SpineBeatMarker[];
  mainThreadSummary: string;
  relationshipThreadSummary: string;
  mysteryThreadSummary: string;
}

export type TimeFlowMode =
  | "continuous_cluster"
  | "routine_skip"
  | "time_jump_montage";

export type ChapterPacingRole =
  | "daily_breather"
  | "buildup"
  | "climax_cluster"
  | "aftermath";

export type ChapterOpeningMode =
  | "mid_action"
  | "dialogue_cut_in"
  | "aftermath_cut"
  | "slice_of_life_detail";

export type ChapterEndingMode =
  | "quiet_cut"
  | "dialogue_cutoff"
  | "unresolved_action"
  | "dramatic_hook";

export type ChapterPovMode =
  | "main_lead"
  | "co_lead"
  | "parallel_cutaway";

export interface ChapterPovConfig {
  povEntityId: string;
  povMode: ChapterPovMode;
  reason?: string;
}

export type NarrativeFramingMode =
  | "straight"
  | "half_revealed_clue"
  | "misdirection_framing";

export interface ChapterOutlineCard {
  chapterNumber: number;
  arcId: string;
  workingTitle: string;
  stageId: string;
  /** Optional sub-zone / agenda focal area inside an anchored arena (e.g. "演示台", "茶歇走廊", "闭门理事室") */
  dramaticFocusZone?: string;
  participantIds: string[];
  /** Core characters driving plot/relationship changes in this chapter */
  focusCastIds?: string[];
  /** Non-persisted background/crowd roles providing ensemble atmosphere */
  ambientCast?: string[];
  conflictType: string;
  plannedDeltas: StateDeltaSpec[];
  emotionTarget: ChapterEmotionTarget;
  signatureActionTags: string[];
  motifLabelsUsed: string[];
  hookType: string;
  summary: string;
  timeFlowMode?: TimeFlowMode;
  targetStoryTime?: StoryTimeCoordinate;
  pacingRole?: ChapterPacingRole;
  openingMode?: ChapterOpeningMode;
  endingMode?: ChapterEndingMode;
  povConfig?: ChapterPovConfig;
  narrativeFraming?: NarrativeFramingMode;
  surfacePresentation?: string;
  underlyingTruth?: string;
  /** Optional genre-agnostic key identifying a major public set-piece to prevent same-volume replay */
  setpieceKey?: string;
  /** Optional topic key identifying a major truth reveal to prevent duplicate public trials */
  revealTopicKey?: string;
  /** Book-defined key event governed by NarrativeKeyEventPolicy. */
  keyEventKey?: string;
  /** Concise narrative note explaining how this chapter's key event fulfills its declared cognitive/plot function. */
  keyEventBeatNote?: string;
  planningEvents?: PlanningEventSpec[];
  revealUpdates?: RevealProgressUpdate[];
  actorDecisions?: PlanningActorDecision[];
  keyEventRealization?: KeyEventRealization;
  /** Structured shock marker used for sequel scheduling; summaries are never scanned for it. */
  shockType?: TimelineShockType;
  /** Explicit flag indicating a key character dilemma/turning point warranting P2 CharacterChoiceSimulation */
  requiresCharacterSim?: boolean;
  obligationIds?: string[];
  obligationResolutionNotes?: string[];
}

export type NarrativeFocus = "single_protagonist" | "dual_lead" | "ensemble";

export interface AuthorProfile {
  coreHooks: string[];
  taboos: string[];
  narrativePerspective: string;
  pacingPreference: string;
  romancePolicy: string;
  toneBenchmarks: string[];
  targetTotalChapters: number;
  targetChapterWords: {
    min: number;
    max: number;
  };
  updatedAtChapter: number;
  templateId?: string;
  narrativeFocus?: NarrativeFocus;
  /** Optional stage rotation mode: "rotating_locations" (default) vs "anchored_arena" (summits, courts, fixed halls) */
  stagePolicy?: StageRotationPolicy;
  timeHorizon?: TimeHorizonSpec;
  readerContract?: ReaderContract;
  styleDna?: StyleDnaSpec;
  characterCards?: CharacterDeepCard[];
  relationshipGraph?: RelationshipArcEdge[];
  stageCatalog?: StageLocationSpec[];
  keyEventPolicies?: NarrativeKeyEventPolicy[];
  planningSemanticPolicy?: {
    strict: boolean;
    allowHumanOverride: boolean;
  };
  motifBudget?: MotifBudgetItem[];
  detailBank?: string[];
  narrativeSpine?: NarrativeSpine;
  /** Book-level active Genre Craft Skill IDs loaded on demand per phase (max 1 structure + 2 flavor) */
  activeSkillIds?: string[];
}

export interface StatePredicateAssertion {
  id: string;
  subjectId: string;
  predicate: FactPredicate | "lifecycle";
  objectEntityId?: string;
  op: "eq" | "neq" | "gte" | "lte" | "in" | "exists";
  expectedValue: DomainJsonValue;
  label: string;
}

export interface ArcReconciliationReport {
  evidenceBasis?: "observed" | "projected";
  arcId: string;
  volumeNumber: number;
  chapterRange: [number, number];
  plannedDeltaCount: number;
  completedDeltaIds: string[];
  missedDeltaIds: string[];
  carryoverDeltas: StateDeltaSpec[];
  predicateResults: Array<{
    assertionId: string;
    label: string;
    passed: boolean;
    actualSummary: string;
  }>;
  timeBudgetDeltaDays: number;
  timeBudgetHardDrift?: boolean;
  status: "reconciled" | "carryover_required" | "drift_escalated";
  reconciledAtChapter: number;
  createdAt: number;
}

export interface VolumeReconciliationReport {
  evidenceBasis?: "observed" | "projected";
  volumeNumber: number;
  chapterRange: [number, number];
  plannedDeltaCount: number;
  completedDeltaIds: string[];
  missedDeltaIds: string[];
  fulfilledMilestoneIds: string[];
  missedMilestoneIds: string[];
  carryoverDeltas: StateDeltaSpec[];
  predicateResults: Array<{
    assertionId: string;
    label: string;
    passed: boolean;
    actualSummary: string;
  }>;
  timeBudgetDeltaDays: number;
  timeBudgetHardDrift?: boolean;
  status: "reconciled" | "carryover_required" | "drift_escalated";
  reconciledAtChapter: number;
  createdAt: number;
}

export interface ProjectedStateDelta extends ObservedStateDelta {
  basis: "outline_projection";
}

export interface OutlineProjectionChapterRecord {
  runId: string;
  chapter: ChapterRecord;
  digest: ChapterDigestRecord;
  projectedDeltas: ProjectedStateDelta[];
  timelineEvents: TimelineEventRecord[];
  createdAt: number;
}

export interface OutlineProjectionState {
  mode: "outline_projection";
  chapters: OutlineProjectionChapterRecord[];
  facts: TemporalFactRecord[];
  foreshadowingById: Record<string, ForeshadowingRecord>;
  entityLifecycleById: Record<string, EntityLifecycle>;
  updatedAtChapter: number;
}

export interface OutlineLookaheadCandidateRecord {
  runId: string;
  arcId: string;
  firstChapterNumber: number;
  sourceCommitChapter: number;
  sourceChapterHash?: string;
  cards: ChapterOutlineCard[];
  outlineRegistry: OutlineRegistry;
  semanticAudit?: import("./pipeline.js").OutlineSemanticGateReport;
  createdAt: number;
}

export interface OutlineRegistry {
  version: number;
  counters: {
    deltaSeq: number;
    arcOrderSeq: number;
    predicateSeq: number;
    revealSeq: number;
    setpieceSeq: number;
  };
  revealTopics: Array<{
    topicKey: string;
    canonicalLabel: string;
    relatedForeshadowingIds: string[];
    status: "planned" | "confirmed" | "metabolized";
    readerStage?: RevealLifecycleStage;
    characterStages?: Record<string, {
      stage: RevealLifecycleStage;
      chapterNumber: number;
      sourceEventKey?: string;
    }>;
    confirmedChapter?: number;
  }>;
  setpieces: Array<{
    setpieceKey: string;
    canonicalLabel: string;
    volumeNumber: number;
    chapterNumber?: number;
  }>;
  keyEvents?: Array<{
    eventKey: string;
    chapterNumber: number;
  }>;
  allowedActionTags: string[];
  allowedConflictTypes: string[];
  updatedAtChapter: number;
}

export interface ConstitutionPatch {
  addWorldLaws?: string[];
  addScaleAnchors?: string[];
  addProtagonistCore?: string[];
  addStyleGuide?: string[];
  addTaboos?: string[];
  addTimedRules?: TimedRuleSpec[];
  explicitRemovals?: Array<{
    field:
      | "worldLaws"
      | "scaleAnchors"
      | "protagonistCore"
      | "styleGuide"
      | "taboos";
    exactText: string;
    reason: string;
    approvedBy: "author" | "simulated_author";
  }>;
}

export interface PlanningCanonSnapshot {
  asOfChapter: number;
  targetVolumeNumber: number;
  targetChapterRange?: [number, number];
  timeHorizon?: TimeHorizonSpec;
  currentStoryTime?: StoryTimeCoordinate;
  activePhase?: RoadmapPhase;
  endgameVision?: string;
  coreTheme?: string;
  currentVolumePlan?: VolumePlan;
  remainingVolumeMilestones: StateDeltaSpec[];
  completedDeltaIds: string[];
  carryoverDeltas: StateDeltaSpec[];
  carryoverTotalCount?: number;
  recentArcSummaries: ArcSummaryRecord[];
  recentDigests: ChapterDigestRecord[];
  lastArcReconciliation?: ArcReconciliationReport;
  activeEntities: Array<{
    id: string;
    canonicalName: string;
    type: EntityType;
    tier: EntityTier;
    lifecycle: EntityLifecycle;
    scopeVolume?: number;
    briefCard: string;
    latestArcNote?: string;
  }>;
  deceasedEntityIds: string[];
  activeCharacterCards: CharacterDeepCard[];
  activeStages: StageLocationSpec[];
  keyEventPolicies?: NarrativeKeyEventPolicy[];
  activeForeshadowing: Array<{
    id: string;
    title: string;
    priority: ForeshadowingPriority;
    status: ForeshadowingStatus;
    revealStage?: RevealLifecycleStage;
    plantedChapter: number;
    plantedSummary: string;
    expectedPayoffMinChapter?: number;
    expectedPayoffMaxChapter?: number;
    isMisdirection?: boolean;
  }>;
  awakenedVaultHooks: Array<{
    id: string;
    title: string;
    plantedChapter: number;
    plantedSummary: string;
    expectedPayoffMinChapter?: number;
    expectedPayoffMaxChapter?: number;
  }>;
  currentFactSnapshots: Array<{
    subjectId: string;
    predicate: FactPredicate;
    objectEntityId?: string;
    value: DomainJsonValue;
    validFromChapter?: number;
  }>;
  outlineRegistry: OutlineRegistry;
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
  pendingAftershockDebts: AftershockDebt[];
  confirmedRevealKeys: string[];
  /** Active Genre Craft Skill IDs resolved for this volume/arc (book-level + optional volume-level) */
  activeSkillIds?: string[];
  /** Bounded `planning` phase slice compiled from active Genre Craft Skills */
  planningSkillGuidance?: string;
  /** World medium & stakes anchor pinned into planning context (never stripped by compression) */
  worldMediumAnchor?: string;
  /** World-native conflict vehicles & anachronism blacklist pinned into planning context */
  diegeticGrammar?: DiegeticGrammar;
  /** Deterministic conflict-engine cooldown & diversity guard for next arc / next volume */
  conflictEngineGuard?: ConflictEngineGuard;
  tokenEstimate: number;
}

export interface RoadmapPhase {
  phaseIndex: number;
  title: string;
  estimatedChapterSpan: [number, number];
  estimatedTimeSpanDays?: number;
  thematicGoal: string;
  scaleLimitNote: string;
  targetVolumeRange?: [number, number];
  milestoneDeltas?: StateDeltaSpec[];
  exitPredicates?: StatePredicateAssertion[];
  requiredPayoffVaultIds?: string[];
}

export interface TruthBibleRuleExploit {
  ruleName: string;
  tacticalUse: string;
  targetChaptersHint: string;
}

export interface TruthBibleInternalFaction {
  subFactionName: string;
  stance: string;
  leverageOrSplitPoint: string;
}

export interface TruthBibleSidePlan {
  sideId: string;
  name: string;
  /** Optional parent sideId for hierarchical satellite/vassal/sub-unit topologies */
  parentSideId?: string;
  /** Optional coalition/voting/bargaining weight in multi-party arenas */
  coalitionWeight?: string;
  surfaceGoal: string;
  hiddenConspiracy: string;
  executionChain: string[];
  keySkillsOrItemsUsed: string[];
  /** Optional bargaining chips, proposals, or rule exploits held by this side */
  bargainingChips?: string[];
  /** Optional internal cracks/sub-factions showing this side is NOT monolithic */
  internalFactions?: TruthBibleInternalFaction[];
  fatalFlaw: string;
}

export interface TruthBibleConceptShowcase {
  id: string;
  name: string;
  ownerSideId?: string;
  hookPrinciple: string;
  dramaticDemoHint: string;
  counterOrCost: string;
  targetChaptersHint?: string;
}

export interface TruthBibleMisdirectionItem {
  id: string;
  surfacePresentation: string;
  intendedReaderMisbelief: string;
  underlyingTruth: string;
  objectiveCounterClues: string[];
  revealWindowHint: string;
}

export interface TruthBibleFairClue {
  clueId: string;
  title: string;
  chapterWindowHint: string;
  visibleDetailInProse: string;
  pointsToTruth: string;
  isMisdirection: boolean;
}

export interface TruthBibleCastSlot {
  slotId: string;
  suggestedName?: string;
  factionName: string;
  narrativeFunction: string;
  personalityAnchor: string;
  keySkillOrItemHook: string;
}

/**
 * Read-only blueprint-level master conspiracy, rule-exploit & fair-play clue bible.
 * Produced by the Adversarial Writers' Room during complex genesis.
 * STRICT ISOLATION: fed ONLY to OutlineDryRun and Director — NEVER dumped into Writer context!
 */
export interface TruthBibleRecord {
  version: number;
  coreRuleExploits: TruthBibleRuleExploit[];
  /** Optional structured timed rules synced into ConstitutionRecord.timedRules */
  timedRules?: TimedRuleSpec[];
  /** Optional ledger of high-concept devices/weapons/proposals/mechanics meant for vivid on-stage demos */
  conceptShowcaseLedger?: TruthBibleConceptShowcase[];
  sides: TruthBibleSidePlan[];
  misdirectionPlan: TruthBibleMisdirectionItem[];
  fairClueLedger: TruthBibleFairClue[];
  castRoleSlots: TruthBibleCastSlot[];
}

export interface BookRoadmap {
  coreTheme: string;
  endgameVision: string;
  majorMysteries: string[];
  phases: RoadmapPhase[];
  updatedAtChapter: number;
  templateId?: string;
  timeHorizon?: TimeHorizonSpec;
  narrativeSpine?: NarrativeSpine;
  truthBible?: TruthBibleRecord;
}

export interface VolumePlan {
  volumeNumber: number;
  title: string;
  chapterRange: [number, number];
  coreConflict: string;
  climaxTarget: string;
  facetCaps: Record<string, string | number>;
  effectiveFromChapter: number;
  revisionVersion: number;
  relationshipExitGoal?: string;
  assignedBeatIds?: string[];
  timeSpanBudget?: TimeSpanBudget;
  phaseIndex?: number;
  milestoneDeltas?: StateDeltaSpec[];
  entryPredicates?: StatePredicateAssertion[];
  exitPredicates?: StatePredicateAssertion[];
  targetArcCountRange?: [number, number];
  /** Optional volume-scoped Genre Craft Skill IDs (e.g., per-world flavor skill in fast-travel books) */
  volumeSkillIds?: string[];
  /** Open-ended structural differentiation plan for this volume vs previous volumes */
  archetypePlan?: MacroArchetypeSignature;
  /** Structured primary conflict engine for cross-volume rotation cooldown */
  primaryConflictEngine?: ConflictEngine;
  /** Actual committed end story day recorded on volume settlement (preserves original planned budget in timeSpanBudget) */
  actualEndDay?: number;
  /** Original planned end day preserved when timeSpanBudget.expectedEndDay is synced to actualEndDay on settlement */
  plannedExpectedEndDay?: number;
  status?: "planned" | "active" | "completed";
}

export interface ArcPlan {
  arcId: string;
  arcOrder?: number;
  volumeNumber: number;
  title: string;
  chapterRange: [number, number];
  coreProblem: string;
  expectedPayoffForeshadowingIds: string[];
  expectedPlantForeshadowingTitles: string[];
  exitGoal: string;
  effectiveFromChapter: number;
  revisionVersion: number;
  entryStateSnapshot?: Record<string, string>;
  exitStateSnapshot?: Record<string, string>;
  entryPredicates?: StatePredicateAssertion[];
  exitPredicates?: StatePredicateAssertion[];
  requiredDeltas?: StateDeltaSpec[];
  carryoverDeltaIds?: string[];
  targetBeatIds?: string[];
  emotionCurve?: ChapterEmotionTarget[];
  stageRotation?: {
    allowedStageIds: string[];
    maxConsecutiveSameStage: number;
  };
  maxChaptersLimit?: number;
  timeSpanBudget?: TimeSpanBudget;
  /** Genre-agnostic dramatic conflict engine for arc-to-arc & family-level rotation cooldown */
  conflictEngine?: ConflictEngine;
  /** Arc ending polarity (prevents monotonous "every arc is a narrow costly survival" fatigue) */
  protagonistOutcome?: ArcOutcomePolarity;
  reconciliationStatus?: "pending" | "reconciled" | "carryover" | "drifted";
}

// ============================================================================
// Layer 2: Temporal Canon State (entities, temporal_facts, foreshadowing, timeline)
// ============================================================================

export interface EntityRecord {
  id: string;
  type: EntityType;
  canonicalName: string;
  aliases: string[];
  gender?: CharacterGender;
  tier: EntityTier;
  lifecycle: EntityLifecycle;
  homeRegionId?: string;
  /** v7.5 (3.2): Volume-scoped roster isolation for 1000+ chapter scale */
  scopeVolume?: number;
  activeRegionId?: string;
  retiredAtVolume?: number;
  firstSeenChapter: number;
  lastSeenChapter: number;
  briefCard: string;
}

export type CanonicalVitalStatus =
  | "alive"
  | "injured"
  | "incapacitated"
  | "dead"
  | "eliminated";

export type UniversalPredicate =
  | "exists_status"
  | "located_at"
  | "isolated_group"
  | "belongs_to"
  | "part_of"
  | "controls_or_holds"
  | "relation"
  | "knows"
  | "belief"
  | "personality_phase";

export type FactPredicate = UniversalPredicate | `custom_facet:${string}`;

export interface FactProvenance {
  sourceChapter: number;
  evidenceQuote: string;
}

export interface TemporalFactRecord {
  id: string;
  subjectId: string;
  predicate: FactPredicate;
  objectEntityId?: string;
  value: DomainJsonValue;
  validFromChapter: number;
  validToChapter: number | null;
  provenance: FactProvenance;
}

export type ForeshadowingType =
  | "mystery"
  | "chekhov_gun"
  | "promise"
  | "prophecy"
  | "grudge_or_debt";

export type ForeshadowingStatus =
  | "open"
  | "hinted"
  | "paid_off"
  | "abandoned";

export type ForeshadowingPriority = "main_plot" | "arc" | "flavor";

export type RevealLifecycleStage =
  | "seeded"
  | "noticed"
  | "interpreted"
  | "confirmed"
  | "acted_upon"
  | "metabolized";

export type SceneExperienceGoal =
  | "advance_plot"
  | "expose_character"
  | "deepen_bond"
  | "moral_choice"
  | "process_aftershock"
  | "slice_of_life"
  | "duel"
  | "farewell";

export interface AftershockDebt {
  id: string;
  triggerChapter: number;
  triggerSummary: string;
  affectedEntityIds: string[];
  dueByChapter: number;
  status: "pending" | "metabolized";
  metabolizedAtChapter?: number;
}

export interface ConfirmedRevealRecord {
  id: string;
  title: string;
  confirmedChapter: number;
  stage: RevealLifecycleStage;
  semanticSummary: string;
}

export interface ReaderLoadBudget {
  maxNewCoreClues: number;
  maxExplicitDeductionsPerScene: number;
  maxDecorativeNumbers: number;
  maxRedundantEmotionCues?: number;
  maxFullDescriptionParagraphStreak?: number;
  consecutiveHighIntensityChapters: number;
  mustInsertSequel: boolean;
  confirmedRevealsDoNotReplay: string[];
}

export interface ExpiredTimedRuleAlert {
  ruleId?: string;
  ruleName?: string;
  entityId: string;
  entityName: string;
  deathChapter: number;
  deathStoryTimeLabel: string;
  alertText: string;
}

export interface ForeshadowingUpdateItem {
  chapter: number;
  note: string;
  evidenceQuote: string;
  statusAfter: ForeshadowingStatus;
  revealStageAfter?: RevealLifecycleStage;
}

export interface ForeshadowingRecord {
  id: string;
  title: string;
  type: ForeshadowingType;
  plantedChapter: number;
  plantedSummary: string;
  involvedEntityIds: string[];
  expectedPayoffMinChapter?: number;
  expectedPayoffMaxChapter?: number;
  expectedArcHint?: string;
  isMisdirection?: boolean;
  underlyingTruth?: string;
  status: ForeshadowingStatus;
  revealStage?: RevealLifecycleStage;
  priority: ForeshadowingPriority;
  updates: ForeshadowingUpdateItem[];
}

export type TimelineEventWeight = 1 | 2 | 3;

export type TimelineShockType =
  | "none"
  | "loss_or_exit"
  | "betrayal"
  | "rupture"
  | "major_reversal";

export interface TimelineEventRecord {
  id: string;
  chapter: number;
  storyTime: StoryTimeCoordinate;
  summary: string;
  participantIds: string[];
  locationId?: string;
  causalParentIds: string[];
  weight: TimelineEventWeight;
  /** Structured emotional/dramatic shock marker replacing keyword regex heuristics */
  shockType?: TimelineShockType;
  facetTargetKeys?: string[];
}

// ============================================================================
// Layer 3: Story Wiki (Bounded Markdown Dossiers)
// ============================================================================

export interface PersonalityPhaseNote {
  phaseIndex: number;
  fromChapter: number;
  triggerEventId?: string;
  traitSummary: string;
  speechAndBehaviorNote: string;
}

export interface WikiPageRecord {
  entityId: string;
  pageType: EntityType;
  contentMarkdown: string;
  personalityPhases: PersonalityPhaseNote[];
  tokenEstimate: number;
  updatedAtChapter: number;
  contentHash: string;
}

// ============================================================================
// Layer 4: Multi-Resolution Summaries & ActiveIndex
// ============================================================================

export interface ChapterDigestRecord {
  chapterNumber: number;
  volumeNumber: number;
  arcId: string;
  title: string;
  oneLineHook: string;
  sceneBreakdown: string[];
  resolvedProblems: string[];
  relationshipShift?: string;
  emotionalResidue?: string;
  exploredSampleRefs?: string[];
  foreshadowingTouchedIds: string[];
  tropeTags: string[];
  /** Genre-agnostic key of any major public set-piece staged in this chapter */
  setpieceKey?: string;
  openingPattern: string;
  endingHookType: string;
  tokenEstimate: number;
}

export interface MacroArchetypeSignature {
  /** e.g. "closed_timed_dungeon", "sect_tournament_betrayal", "diplomatic_summit" */
  structureArchetype: string;
  /** Core conflict driver of this volume/arc */
  conflictEngine: string;
  /** Primary antagonist strategy pattern */
  antagonistTactic: string;
  /** Dominant reader payoff mode */
  payoffStyle: string;
  /** Open-ended natural-language summary of how this volume's protagonist solved the core crisis */
  coreResolutionPattern?: string;
  /** Data-driven high-frequency mechanic/tactic terms observed in this volume (used to block reskinned repeats) */
  highFreqMechanicTerms?: string[];
  /** Open-ended description of the climax twist/reversal mechanism */
  climaxMechanism?: string;
  /** Explicit statement explaining how this volume departs from the previous volumes' patterns */
  differentiationNote?: string;
}

export interface LlmUsageLedgerEntry {
  id?: number;
  runId?: string;
  role: string;
  provider: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  durationMs: number;
  createdAt: number;
}

export interface LlmUsageSummary {
  totalCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  totalDurationMs: number;
  byRole: Record<
    string,
    {
      calls: number;
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      durationMs: number;
    }
  >;
}

export interface ArcSummaryRecord {
  arcId: string;
  volumeNumber: number;
  chapterRange: [number, number];
  summary: string;
  milestoneEventIds: string[];
  /** v7.5 (3.4): Macro structure fingerprint to prevent multi-volume repetition */
  archetypeSignature?: MacroArchetypeSignature;
  tokenEstimate: number;
  createdAtChapter: number;
}

export interface VolumeSummaryRecord {
  volumeNumber: number;
  chapterRange: [number, number];
  summary: string;
  milestoneEventIds: string[];
  /** v7.5 (3.4): Volume-level macro structure fingerprint blacklisted for the next 2 volumes */
  archetypeSignature?: MacroArchetypeSignature;
  tokenEstimate: number;
  createdAtChapter: number;
}

export interface ActiveIndexSnapshot {
  asOfChapter: number;
  currentVolume: number;
  currentArcId: string;
  currentArcGoal: string;
  volumeProgressText?: string;
  arcProgressText?: string;
  timeBudgetText?: string;
  completedDeltaIds?: string[];
  remainingDeltas?: StateDeltaSpec[];
  recentResolvedProblems?: string[];
  storyTime?: StoryTimeCoordinate;
  protagonistLocationId?: string;
  protagonistStateSummary: string;
  recentDigests: ChapterDigestRecord[];
  activeEntities: Array<{
    id: string;
    canonicalName: string;
    type: EntityType;
    tier: EntityTier;
    briefCard: string;
  }>;
  activeForeshadowing: Array<{
    id: string;
    title: string;
    priority: ForeshadowingPriority;
    status: ForeshadowingStatus;
    revealStage?: RevealLifecycleStage;
    plantedChapter: number;
    plantedSummary: string;
  }>;
  /** Book-wide confirmed reveals that must NOT be replayed/re-adjudicated as new discoveries */
  confirmedReveals?: ConfirmedRevealRecord[];
  /** Unmetabolized Scene-Sequel aftershock debts from recent major events */
  pendingAftershockDebts?: AftershockDebt[];
  /** Number of consecutive high-intensity chapters immediately preceding asOfChapter */
  consecutiveHighIntensityCount?: number;
  /** Expired timed rules (e.g., 1-hour corpse protection already elapsed days ago) */
  expiredTimedRuleAlerts?: ExpiredTimedRuleAlert[];
  /** Active physical separation / sealed group barriers that forbid cross-group reunion without an explicit breach */
  isolatedGroups?: Array<{
    groupId: string;
    barrier: string;
    memberEntityIds: string[];
    memberNames: string[];
    sinceChapter: number;
  }>;
  /** Compact roster of already deceased / eliminated characters so Director/Writer/Auditor never resurrect them */
  deceasedOrEliminatedEntities?: Array<{
    id: string;
    canonicalName: string;
    status: string;
    sinceChapter: number;
  }>;
  /** Compact hierarchical topology digest derived from `part_of` facts (omitted when unused) */
  hierarchyDigest?: string[];
  /** v7.5 (3.3): Number of main-plot cross-volume foreshadowing items held in cold LongArcVault (excluded from hot ActiveIndex) */
  longArcVaultCount?: number;
  /** v8 (Plan A): True when target chapter exceeds all planned arcs in the current volume */
  needsArcPlanning?: boolean;
  /** True when the volume boundary is reached but deterministic volume reconciliation has not passed. */
  needsVolumeReconciliation?: boolean;
  /** v8 (Plan A): True when target chapter exceeds current volume range and book is not finished */
  needsNextVolumeGenesis?: boolean;
  /** v8 (Plan A): Unfulfilled hard deltas carried over from previous arc reconciliation */
  carryoverDeltas?: StateDeltaSpec[];
  /** v8 (Plan A): Compact summary of active RoadmapPhase lighthouse & remaining milestones */
  activePhaseSummary?: string;
  scaleAlerts: string[];
  tokenEstimate: number;
}
