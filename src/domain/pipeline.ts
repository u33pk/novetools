import type {
  ActiveIndexSnapshot,
  ArcPlan,
  ArcSummaryRecord,
  AuthorProfile,
  BookRoadmap,
  ChapterDigestRecord,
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
  PersonalityPhaseNote,
  StoryTimeCoordinate,
  TemporalFactRecord,
  TimelineEventRecord,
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

export type BlueprintRunMode = "genesis" | "amendment";

export type BlueprintTriggerSource = "author" | "editor" | "escalated_human";

export type BlueprintRunStage =
  | "INIT"
  | "IDEATING"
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
  | "COMPILING_CONTEXT"
  | "DRAFTING"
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

export interface BlueprintRunRecord {
  runId: string;
  mode: BlueprintRunMode;
  baseChapter: number;
  triggerSource: BlueprintTriggerSource;
  stage: BlueprintRunStage;
  dialogueHistory: IdeationTurnRecord[];
  intentDelta?: AuthorIntentDelta;
  crystallizedDraft?: CrystallizedBlueprintDraft;
  conflictReport?: CanonConflictReport;
  resolutionChoice?: ConflictResolutionChoice;
  pendingDiegeticBridge?: string;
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

export interface SceneBeat {
  sceneIndex: number;
  locationId: string;
  participantIds: string[];
  sceneGoal: string;
  conflictAndTension: string;
  weightRatio: number;
  characterMotivations?: CharacterMotivation[];
  targetWordsEstimated?: number;
}

export interface ForeshadowingDirectiveItem {
  foreshadowingId?: string;
  title: string;
  instruction: string;
  originSummaryOrChain?: string;
  expectedPayoffWindow?: [number, number];
  priority?: ForeshadowingPriority;
  type?: ForeshadowingType;
}

export interface EpistemicBoundaryRule {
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
}

export interface ChapterBrief {
  chapterTarget: {
    chapterNumber: number;
    volumeNumber: number;
    arcId: string;
    workingTitle: string;
    targetWordRange: [number, number];
    pacingGoal: string;
  };
  continuityAnchor: {
    prevExitState?: ContinuityExitState;
    timeGap: string;
    targetExitHook: string;
  };
  beats: {
    coreProblemToSolve: string;
    scenes: SceneBeat[];
  };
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
    | "preachy_narrator"
    | "repetitive_syntax";
  severity: "blocker" | "major" | "minor";
  diagnostic: string;
}

export interface ProseQualityReport {
  aiToneScore: number; // 0 (clean human) to 100 (pure AI cliche)
  wordCount: number;
  clicheCount: number;
  clichePerThousandWords: number;
  pathologicalNumberCount: number;
  bannedPatternHits: number;
  sentenceLengthStdDev: number;
  singleSentenceParagraphRatio: number;
  dialogueRatio: number;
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

export interface AuditViolation {
  category: AuditViolationCategory;
  severity: "blocker" | "major" | "minor";
  locationHint: string;
  description: string;
  fixInstruction: string;
}

export interface AuditReport {
  verdict: AuditVerdict;
  summary: string;
  violations: AuditViolation[];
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
  note: string;
  evidenceQuote: string;
}

export interface WikiNoteProposal {
  entityId: string;
  appendObservation: string;
  personalityPhaseChange?: PersonalityPhaseNote;
}

export interface ChapterMemoryProposal {
  chapterDigest: ChapterDigestRecord;
  exitAnchor: ContinuityExitState;
  newEntities: EntityRecord[];
  lifecycleUpdates: Array<{
    entityId: string;
    lifecycle: EntityLifecycle;
  }>;
  timelineEvents: TimelineEventRecord[];
  factTransitions: FactTransitionProposal[];
  foreshadowingUpdates: ForeshadowingUpdateProposal[];
  wikiNotes: WikiNoteProposal[];
}

export interface VerificationIssue {
  code:
    | "UNKNOWN_ENTITY"
    | "DECEASED_ENTITY_ACTION"
    | "EXCLUSIVE_HOLDER_CONFLICT"
    | "FACET_TYPE_INVALID"
    | "FACET_STEP_OVERFLOW"
    | "FACET_VOLUME_CAP_EXCEEDED"
    | "FACET_GLOBAL_CEILING_EXCEEDED"
    | "FACET_MISSING_CAUSAL_EVENT"
    | "STORY_TIME_REGRESSION"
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

export interface ChapterRunRecord {
  runId: string;
  chapterNumber: number;
  volumeNumber: number;
  arcId: string;
  stage: ChapterRunStage;
  revisionCount: number;
  replanCount: number;
  brief?: ChapterBrief;
  compiledContext?: CompiledContextBundle;
  draft?: ChapterDraftPayload;
  initialAiToneScore?: number;
  styleQualityReport?: ProseQualityReport;
  styleEditRound?: number;
  styleReplacements?: StyleEditReplacement[];
  auditReport?: AuditReport;
  memoryProposal?: ChapterMemoryProposal;
  verificationResult?: VerificationResult;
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
