import type { DomainThinkingLevel } from "./config.js";

export type EvaluationJudgeFocus =
  | "ai_forensic"
  | "logic_continuity"
  | "veteran_reader";

export interface EvaluationJudgeConfig {
  id: string;
  name: string;
  focus: EvaluationJudgeFocus;
  enabled: boolean;
  /** Relative weight in Layer 2 weighted consensus (auto-normalized across active judges). */
  weight: number;
  /** Optional provider override (defaults to `roles.auditor.provider` when empty/omitted). */
  provider?: string;
  /** Optional model override (defaults to `roles.auditor.modelId` when empty/omitted). */
  modelId?: string;
  thinkingLevel?: DomainThinkingLevel;
  temperature?: number;
  samplingParams?: Record<string, string | number | boolean>;
  maxTokens?: number;
  headers?: Record<string, string | null>;
}

export interface EvaluationConfig {
  enabled: boolean;
  /** Automatically trigger full-book evaluation at the end of a multi-chapter batch run. */
  autoRunAfterBatch: boolean;
  /** Automatically trigger incremental arc evaluation + feedback loop after each arc-end Dreaming. */
  autoRunAfterArc?: boolean;
  /** Enable Class-A local surgical repair during incremental arc evaluation (guarded by SafeStylePatch + ACID tx). */
  enableSurgicalRepair?: boolean;
  /** Hard cap on Class-A surgical repair sites per arc to prevent over-editing (default: 8). */
  maxSurgicalRepairsPerArc?: number;
  /** Chapters per Map chunk for full-book reading (never samples; reads 100% of chapters). */
  chunkSizeChapters: number;
  /** Max concurrent judges running in parallel. */
  maxConcurrentJudges: number;
  judges: EvaluationJudgeConfig[];
}

export type EvaluationScope = "full_book" | "arc_incremental";

export type EvaluationRunStage =
  | "LAYER1_DETERMINISTIC"
  | "LAYER2_MAP_CHUNKS"
  | "LAYER2_REDUCE_JUDGES"
  | "CALIBRATING"
  | "SURGICAL_REPAIRING"
  | "COMPLETED"
  | "FAILED";

export type CanonicalDetailLockCategory =
  | "body_side"
  | "location_floor"
  | "numeric_rule"
  | "physiological"
  | "prop_state";

export interface CanonicalDetailLock {
  lockId: string;
  subjectEntityId?: string;
  subjectName: string;
  category: CanonicalDetailLockCategory;
  /** Optional canonical field/value pair for deterministic consumers; free text remains display-only. */
  facetKey?: string;
  facetValue?: string;
  /** Objective, source-verifiable physical fact; never a style judgement or repair instruction. */
  detailFact: string;
  /** Exact prose evidence establishing this fact. Required for newly extracted locks. */
  evidenceQuote?: string;
  sourceChapter: number;
  validFromChapter?: number;
  validToChapter?: number;
  supersededBy?: string;
  updatedAt: number;
}

export type TropeFingerprintKind =
  | "morphological_family"
  | "semantic_function"
  | "scene_structure";

export interface TropeFingerprint {
  kind: TropeFingerprintKind;
  pattern: string;
  narrativeFunction: string;
  requiredNewEffect?: string;
  cooldownUntilChapter?: number;
  evidenceChapterRange?: [number, number];
}

export type NarrativeObligationStatus =
  | "open"
  | "scheduled"
  | "addressed"
  | "resolved"
  | "intentionally_abandoned";

export interface NarrativeObligation {
  obligationId: string;
  summary: string;
  relatedEntityIds: string[];
  relatedForeshadowingIds: string[];
  sourceEvaluationRunId: string;
  sourceChapter: number;
  dueByChapter: number;
  status: NarrativeObligationStatus;
  scheduledChapter?: number;
  addressedChapter?: number;
  resolutionEvidenceQuote?: string;
  resolutionNote?: string;
  updatedAt: number;
}

export interface NarrativeObligationUpdate {
  obligationId: string;
  status: "resolved" | "intentionally_abandoned" | "still_open";
  chapterNumber: number;
  evidenceQuote: string;
  note: string;
}

export interface NextArcSteeringPatch {
  patchId: string;
  sourceEvaluationRunId: string;
  generatedAfterChapter: number;
  targetArcRange?: [number, number];
  /** High-frequency book-original catchphrases / sensory tics to cool down in next arc (entity-protected). */
  extraCooledPhrases: string[];
  /** Repetitive plot/persuasion/confrontation formulas banned from repeating verbatim in next arc. */
  bannedFormulaLoops: string[];
  /** Dormant subplots or unfulfilled character promises to wake up in next arc. */
  staleThreadReminders: string[];
  /** Structured replacements for raw phrase-only cooldown instructions. */
  tropeFingerprints?: TropeFingerprint[];
  /** Newly established fine-grained immutable physical details merged into book-level detail locks. */
  newDetailLocks: CanonicalDetailLock[];
  updatedAt: number;
}

export interface RepairCandidateItem {
  repairClass: "class_a_local" | "class_b_structural";
  repairLevel?: "L1_OBJECTIVE_SPAN" | "L2_SCENE_REWRITE" | "L3_STRUCTURAL_REPLAN";
  chapterNumber: number;
  sceneIndex?: number;
  quote: string;
  issueSummary: string;
  canonicalFactOrFix: string;
  sourceJudgeId?: string;
}

export interface ArcRepairEntry {
  chapterNumber: number;
  original: string;
  revised: string;
  reason: string;
  applied: boolean;
  rejectReason?: string;
  repairedAt: number;
}

export interface StructuralRepairTicket {
  ticketId: string;
  chapterNumber: number;
  issueSummary: string;
  recommendedAction: "diegetic_bridge" | "amendment_review";
  appliedBridgeText?: string;
  createdAt: number;
}

export interface TropeFingerprintLedger {
  entries: Array<{
    kind?: TropeFingerprintKind;
    pattern: string;
    narrativeFunction?: string;
    requiredNewEffect?: string;
    cooldownUntilChapter?: number;
    count: number;
    lastSeenChapter: number;
  }>;
  compactSummary: string;
  updatedAtChapter: number;
  updatedAt: number;
}

export interface QualityEcgPoint {
  runId: string;
  arcId?: string;
  chapterRange: [number, number];
  layer1Score: number;
  aiForensicScore?: number;
  logicContinuityScore?: number;
  veteranReaderScore?: number;
  finalScore: number;
  blockerTotal: number;
  repairedCount: number;
  createdAt: number;
}

export interface JudgeSteeringRecommendations {
  extraCooledPhrases: string[];
  bannedFormulaLoops: string[];
  staleThreadReminders: string[];
  tropeFingerprints: string[];
  structuredFingerprints?: TropeFingerprint[];
  obligationUpdates?: NarrativeObligationUpdate[];
}

export type EvaluationEvidenceDimension =
  | "prose"
  | "emotion"
  | "continuity"
  | "consistency"
  | "pacing";

export interface JudgeEvidenceItem {
  dimension: EvaluationEvidenceDimension;
  chapterNumber: number;
  quote: string;
  delta: number;
  severity: "blocker" | "major" | "minor" | "merit";
  reason: string;
}

export interface JudgeChunkAuditResult {
  chunkIndex: number;
  chapterRange: [number, number];
  summary: string;
  evidenceItems: JudgeEvidenceItem[];
}

export interface JudgeAuditReport {
  judgeId: string;
  judgeName: string;
  focus: EvaluationJudgeFocus;
  weight: number;
  provider: string;
  modelId: string;
  thinkingLevel: DomainThinkingLevel;
  temperature?: number;
  status: "completed" | "failed";
  error?: string;
  chunksAudited: number;
  rubricScore: number;
  blockerCount: number;
  majorCount: number;
  meritCount: number;
  verdictSummary: string;
  topDefects: string[];
  topMerits: string[];
  evidenceItems: JudgeEvidenceItem[];
  chunkResults?: JudgeChunkAuditResult[];
  steeringRecommendations?: JudgeSteeringRecommendations;
  extractedDetailLocks?: Array<
    Omit<CanonicalDetailLock, "lockId" | "updatedAt">
  >;
  repairCandidates?: RepairCandidateItem[];
  durationMs: number;
}

export interface BookEvaluationRunRecord {
  runId: string;
  scope?: EvaluationScope;
  arcId?: string;
  stage: EvaluationRunStage;
  chapterRange: [number, number];
  totalChaptersEvaluated: number;
  triggerReason: "manual" | "arc_end" | "batch_complete" | "cli";
  /** Serialized Layer 1 BookDeterministicMetrics snapshot */
  deterministicMetrics: Record<string, unknown>;
  judgeReports: JudgeAuditReport[];
  layer1Score: number;
  layer2WeightedScore: number;
  blendedUncappedScore: number;
  appliedCeilingCap: number;
  ceilingReasons: string[];
  finalScore: number;
  steeringPatch?: NextArcSteeringPatch;
  repairLog?: ArcRepairEntry[];
  structuralTickets?: StructuralRepairTicket[];
  markdownReportPath?: string;
  jsonReportPath?: string;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface RunBookEvaluationOptions {
  scope?: EvaluationScope;
  arcId?: string;
  chapterRange?: [number, number];
  triggerReason?: "manual" | "arc_end" | "batch_complete" | "cli";
  judgeIds?: string[];
  judgesOverride?: EvaluationJudgeConfig[];
  chunkSizeChapters?: number;
  /** Pure Layer 1 deterministic evaluation without calling Layer 2 LLM judges */
  skipLayer2?: boolean;
  /** Persist steeringPatch / detailLocks / tropeLedger / ECG (default true for arc_incremental, false for full_book) */
  applyFeedbackLoop?: boolean;
  /** Run Class-A surgical repair + Class-B bridge ticketing (default follows config when applyFeedbackLoop is true) */
  enableSurgicalRepair?: boolean;
}
