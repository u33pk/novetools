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
  /** Chapters per Map chunk for full-book reading (never samples; reads 100% of chapters). */
  chunkSizeChapters: number;
  /** Max concurrent judges running in parallel. */
  maxConcurrentJudges: number;
  judges: EvaluationJudgeConfig[];
}

export type EvaluationRunStage =
  | "LAYER1_DETERMINISTIC"
  | "LAYER2_MAP_CHUNKS"
  | "LAYER2_REDUCE_JUDGES"
  | "CALIBRATING"
  | "COMPLETED"
  | "FAILED";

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
  durationMs: number;
}

export interface BookEvaluationRunRecord {
  runId: string;
  stage: EvaluationRunStage;
  chapterRange: [number, number];
  totalChaptersEvaluated: number;
  triggerReason: "manual" | "batch_complete" | "cli";
  /** Serialized Layer 1 BookDeterministicMetrics snapshot */
  deterministicMetrics: Record<string, unknown>;
  judgeReports: JudgeAuditReport[];
  layer1Score: number;
  layer2WeightedScore: number;
  blendedUncappedScore: number;
  appliedCeilingCap: number;
  ceilingReasons: string[];
  finalScore: number;
  markdownReportPath?: string;
  jsonReportPath?: string;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface RunBookEvaluationOptions {
  chapterRange?: [number, number];
  triggerReason?: "manual" | "batch_complete" | "cli";
  judgeIds?: string[];
  judgesOverride?: EvaluationJudgeConfig[];
  chunkSizeChapters?: number;
  /** Pure Layer 1 deterministic evaluation without calling Layer 2 LLM judges */
  skipLayer2?: boolean;
}
