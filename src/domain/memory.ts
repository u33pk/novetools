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
  label: string;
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

export interface ConstitutionRecord {
  worldLaws: string[];
  scaleAnchors: string[];
  protagonistCore: string[];
  styleGuide: string[];
  taboos: string[];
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
// Layer 1.5: Author Profile & Macro Blueprint ("远粗近细")
// ============================================================================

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
}

export interface RoadmapPhase {
  phaseIndex: number;
  title: string;
  estimatedChapterSpan: [number, number];
  thematicGoal: string;
  scaleLimitNote: string;
}

export interface BookRoadmap {
  coreTheme: string;
  endgameVision: string;
  majorMysteries: string[];
  phases: RoadmapPhase[];
  updatedAtChapter: number;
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
}

export interface ArcPlan {
  arcId: string;
  volumeNumber: number;
  title: string;
  chapterRange: [number, number];
  coreProblem: string;
  expectedPayoffForeshadowingIds: string[];
  expectedPlantForeshadowingTitles: string[];
  exitGoal: string;
  effectiveFromChapter: number;
  revisionVersion: number;
}

// ============================================================================
// Layer 2: Temporal Canon State (entities, temporal_facts, foreshadowing, timeline)
// ============================================================================

export interface EntityRecord {
  id: string;
  type: EntityType;
  canonicalName: string;
  aliases: string[];
  tier: EntityTier;
  lifecycle: EntityLifecycle;
  homeRegionId?: string;
  firstSeenChapter: number;
  lastSeenChapter: number;
  briefCard: string;
}

export type UniversalPredicate =
  | "exists_status"
  | "located_at"
  | "belongs_to"
  | "controls_or_holds"
  | "relation"
  | "knows"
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

export interface ForeshadowingUpdateItem {
  chapter: number;
  note: string;
  evidenceQuote: string;
  statusAfter: ForeshadowingStatus;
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
  status: ForeshadowingStatus;
  priority: ForeshadowingPriority;
  updates: ForeshadowingUpdateItem[];
}

export type TimelineEventWeight = 1 | 2 | 3;

export interface TimelineEventRecord {
  id: string;
  chapter: number;
  storyTime: StoryTimeCoordinate;
  summary: string;
  participantIds: string[];
  locationId?: string;
  causalParentIds: string[];
  weight: TimelineEventWeight;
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
  foreshadowingTouchedIds: string[];
  tropeTags: string[];
  openingPattern: string;
  endingHookType: string;
  tokenEstimate: number;
}

export interface ArcSummaryRecord {
  arcId: string;
  volumeNumber: number;
  chapterRange: [number, number];
  summary: string;
  milestoneEventIds: string[];
  tokenEstimate: number;
  createdAtChapter: number;
}

export interface VolumeSummaryRecord {
  volumeNumber: number;
  chapterRange: [number, number];
  summary: string;
  milestoneEventIds: string[];
  tokenEstimate: number;
  createdAtChapter: number;
}

export interface ActiveIndexSnapshot {
  asOfChapter: number;
  currentVolume: number;
  currentArcId: string;
  currentArcGoal: string;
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
    plantedChapter: number;
    plantedSummary: string;
  }>;
  scaleAlerts: string[];
  tokenEstimate: number;
}
