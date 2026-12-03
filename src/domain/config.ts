import type { EvaluationConfig } from "./evaluation.js";
import type { CreativeLibertyLevel, GenesisInteractionMode } from "./pipeline.js";

export type DomainThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export type DomainCacheRetention = "none" | "short" | "long";

export type AgentRoleName =
  | "ideation"
  | "simulatedAuthor"
  | "crystallizer"
  | "outlinePlanner"
  | "canonReAuditor"
  | "director"
  | "writer"
  | "styleEditor"
  | "auditor"
  | "extractor"
  | "dreamer";

export interface ProviderCredentialConfig {
  apiKey: string;
  apiKeyEnv?: string;
  baseUrl?: string;
  api?:
    | "openai-completions"
    | "openai-responses"
    | "anthropic-messages"
    | "google-generative-ai";
  /**
   * Custom HTTP headers sent on every request to this provider.
   * Supports dynamic placeholders: `{{sessionId}}`, `{{role}}`, `{{uuid}}`, `{{env:VAR_NAME}}`.
   * Set a header value to `null` to suppress a provider default header.
   */
  headers?: Record<string, string | null>;
}

export interface RoleModelProfile {
  provider: string;
  modelId: string;
  thinkingLevel: DomainThinkingLevel;
  temperature?: number;
  samplingParams?: Record<string, string | number | boolean>;
  maxTokens?: number;
  cacheRetention?: DomainCacheRetention;
  /** Optional pinned session ID (forwarded to `x-opencode-session` etc.); auto-generated per run if omitted. */
  sessionId?: string;
  /** Role-specific custom HTTP headers merged over `providers[provider].headers`. */
  headers?: Record<string, string | null>;
  /**
   * Whether timeout retries may silently downgrade thinkingLevel / modelId suffix (`-high` -> `-medium`).
   * Defaults to `false` for planning roles (`crystallizer`, `outlinePlanner`, `director`, `canonReAuditor`)
   * to prevent cross-arc model drift.
   */
  allowFallbackDowngrade?: boolean;
}

export type EmbeddingProviderKind =
  | "openai-compatible"
  | "ollama"
  | "local-hash-fallback";

export interface EmbeddingConfig {
  enabled: boolean;
  provider: EmbeddingProviderKind;
  baseUrl: string;
  apiKey: string;
  apiKeyEnv?: string;
  modelId: string;
  dimensions: number;
  enableTierBProseChunks: boolean;
  batchSize: number;
  headers?: Record<string, string>;
}

export type DecisionProviderKind = "systemone" | "disabled";

export interface DecisionConfig {
  enabled: boolean;
  provider: DecisionProviderKind;
  /** Standard System One endpoint, e.g. OpenCode Go `https://opencode.ai/inference/go/systemone/v1/systemone` or self-hosted Laya */
  baseUrl: string;
  apiKey: string;
  apiKeyEnv?: string;
  /** e.g. `jev-1.14`, `gemini-decision-1`, `gpt-6-luna-decision`, or local `laya-multilingual` */
  modelId: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface ContextAndPipelineBudgets {
  constitutionMaxTokens: number;
  activeIndexMaxTokens: number;
  majorWikiMaxTokens: number;
  minorWikiMaxTokens: number;
  recentFullChaptersCount: number;
  chapterDigestMaxTokens: number;
  arcSummaryMaxTokens: number;
  volumeSummaryMaxTokens: number;
  toolResultMaxChars: number;
  maxRevisionsPerChapter: number;
  maxReplansPerChapter: number;
  dreamingIntervalChapters: number;
  dormantForeshadowingGapChapters: number;
}

export interface WorkspacePathConfig {
  dataDir: string;
  sqlitePath: string;
  exportDir: string;
  autoMaterializeOutbox: boolean;
  /** Optional custom directory containing `<skill-id>/SKILL.md` genre craft skills */
  skillsDir?: string;
}

export interface ProjectMetaConfig {
  title: string;
  targetTotalChapters: number;
  targetChapterWords: {
    min: number;
    max: number;
  };
}

export interface GenesisConfig {
  defaultInteractionMode: GenesisInteractionMode;
  creativeLiberty: CreativeLibertyLevel;
  defaultTemplateId: string;
  maxChaptersPerArc: number;
  maxConsecutiveSameStage: number;
  sampleProseWordRange: [number, number];
  /** Whether volume-end commit automatically launches Dreaming + inter_volume_genesis */
  autoAdvanceVolume?: boolean;
}

export interface DirectorChallengeConfig {
  enabled: boolean;
  challenger?: RoleModelProfile;
  reviewer?: RoleModelProfile;
  candidateTimeoutMs?: number;
  maxModelCalls?: number;
}

export interface NoveConfig {
  version: 1;
  project: ProjectMetaConfig;
  workspace: WorkspacePathConfig;
  providers: Record<string, ProviderCredentialConfig>;
  roles: Record<AgentRoleName, RoleModelProfile>;
  embedding: EmbeddingConfig;
  decision?: DecisionConfig;
  evaluation?: EvaluationConfig;
  budgets: ContextAndPipelineBudgets;
  directorChallenge?: DirectorChallengeConfig;
  genesis?: GenesisConfig;
}
