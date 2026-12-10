import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { AgentRoleName, NoveConfig } from "../domain/index.js";
import { resolveEffectiveApiKey } from "../embedding/index.js";

export const DEFAULT_NOVE_CONFIG: NoveConfig = {
  version: 1,
  project: {
    title: "未命名长篇小说",
    targetTotalChapters: 1000,
    targetChapterWords: {
      min: 2500,
      max: 3500,
    },
  },
  workspace: {
    dataDir: ".nove",
    sqlitePath: ".nove/novel.sqlite",
    exportDir: ".nove/exports",
    autoMaterializeOutbox: true,
  },
  providers: {
    anthropic: {
      apiKey: "YOUR_ANTHROPIC_API_KEY_HERE",
      apiKeyEnv: "ANTHROPIC_API_KEY",
      baseUrl: "",
      headers: {},
    },
    openai: {
      apiKey: "YOUR_OPENAI_API_KEY_HERE",
      apiKeyEnv: "OPENAI_API_KEY",
      baseUrl: "",
      headers: {},
    },
    "opencode-go": {
      apiKey: "YOUR_OPENCODE_API_KEY_HERE",
      apiKeyEnv: "OPENCODE_API_KEY",
      baseUrl: "",
      headers: {
        "x-opencode-session": "{{sessionId}}",
      },
    },
    deepseek: {
      apiKey: "YOUR_DEEPSEEK_API_KEY_HERE",
      apiKeyEnv: "DEEPSEEK_API_KEY",
      baseUrl: "https://api.deepseek.com/v1",
      headers: {},
    },
    openrouter: {
      apiKey: "YOUR_OPENROUTER_API_KEY_HERE",
      apiKeyEnv: "OPENROUTER_API_KEY",
      baseUrl: "https://openrouter.ai/api/v1",
      headers: {},
    },
    custom_openai: {
      apiKey: "YOUR_CUSTOM_API_KEY_HERE",
      apiKeyEnv: "CUSTOM_OPENAI_API_KEY",
      baseUrl: "https://api.openai.com/v1",
      api: "openai-completions",
      headers: {},
    },
  },
  roles: {
    ideation: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "low",
      temperature: 0.75,
      cacheRetention: "short",
    },
    simulatedAuthor: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "medium",
      temperature: 0.55,
      cacheRetention: "none",
    },
    crystallizer: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "medium",
      temperature: 0.2,
      allowFallbackDowngrade: false,
      cacheRetention: "none",
    },
    outlinePlanner: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "high",
      temperature: 0.2,
      allowFallbackDowngrade: false,
      cacheRetention: "none",
    },
    canonReAuditor: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "high",
      temperature: 0.1,
      allowFallbackDowngrade: false,
      cacheRetention: "none",
    },
    director: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "medium",
      temperature: 0.3,
      allowFallbackDowngrade: false,
      cacheRetention: "none",
    },
    writer: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "low",
      temperature: 0.8,
      samplingParams: {
        repetition_penalty: 1.05,
      },
      cacheRetention: "short",
    },
    styleEditor: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "low",
      temperature: 0.3,
      samplingParams: {
        repetition_penalty: 1.05,
      },
      cacheRetention: "none",
    },
    auditor: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "high",
      temperature: 0.1,
      cacheRetention: "none",
    },
    extractor: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "medium",
      temperature: 0.1,
      cacheRetention: "none",
    },
    dreamer: {
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingLevel: "high",
      temperature: 0.2,
      cacheRetention: "none",
    },
  },
  embedding: {
    enabled: true,
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: "YOUR_EMBEDDING_API_KEY_OR_EMPTY_FOR_LOCAL",
    apiKeyEnv: "EMBEDDING_API_KEY",
    modelId: "bge-m3",
    dimensions: 1024,
    enableTierBProseChunks: false,
    batchSize: 16,
  },
  decision: {
    enabled: false,
    provider: "systemone",
    baseUrl: "https://opencode.ai/inference/go/systemone/v1/systemone",
    apiKey: "YOUR_OPENCODE_API_KEY_HERE",
    apiKeyEnv: "OPENCODE_API_KEY",
    modelId: "jev-1.14",
    timeoutMs: 12000,
  },
  evaluation: {
    enabled: true,
    autoRunAfterBatch: false,
    autoRunAfterArc: true,
    enableSurgicalRepair: true,
    maxSurgicalRepairsPerArc: 8,
    chunkSizeChapters: 10,
    maxConcurrentJudges: 3,
    judges: [
      {
        id: "judge_ai_forensic",
        name: "去滤镜 AI 文案法医",
        focus: "ai_forensic",
        enabled: true,
        weight: 0.35,
        thinkingLevel: "medium",
        temperature: 0.15,
      },
      {
        id: "judge_logic_continuity",
        name: "硬核连续性与设定考据官",
        focus: "logic_continuity",
        enabled: true,
        weight: 0.35,
        thinkingLevel: "high",
        temperature: 0.1,
      },
      {
        id: "judge_veteran_reader",
        name: "20年毒舌老书虫总编",
        focus: "veteran_reader",
        enabled: true,
        weight: 0.3,
        thinkingLevel: "medium",
        temperature: 0.3,
      },
    ],
  },
  budgets: {
    constitutionMaxTokens: 1200,
    activeIndexMaxTokens: 2500,
    majorWikiMaxTokens: 800,
    minorWikiMaxTokens: 300,
    recentFullChaptersCount: 2,
    chapterDigestMaxTokens: 250,
    arcSummaryMaxTokens: 600,
    volumeSummaryMaxTokens: 800,
    toolResultMaxChars: 4000,
    maxRevisionsPerChapter: 3,
    maxReplansPerChapter: 2,
    dreamingIntervalChapters: 20,
    dormantForeshadowingGapChapters: 80,
  },
  directorChallenge: {
    enabled: false,
  },
  styleRenderer: {
    mode: "off",
    cluster: "style_zhanghui",
    localSeed: {
      baseUrl: "http://127.0.0.1:8000/v1",
      apiKey: "",
      apiKeyEnv: "STYLE_RENDERER_API_KEY",
      modelId: "style-zhanghui",
      apiMode: "chat",
      seedCount: 3,
      baseSeed: 42,
      temperature: 0.82,
      topP: 0.95,
      minP: 0.06,
      repetitionPenalty: 1.06,
      maxTokens: 480,
      maxModelLen: 2048,
      timeoutMs: 90000,
    },
    targetCharsRange: [150, 320],
    maxRepairAttempts: 2,
    enableSystemOneGuard: true,
  },
  genesis: {
    defaultInteractionMode: "proposal_first",
    creativeLiberty: "expansive",
    defaultTemplateId: "romance_v1",
    maxChaptersPerArc: 12,
    maxConsecutiveSameStage: 2,
    sampleProseWordRange: [800, 1200],
  },
};

export function loadOrInitNoveConfig(options?: {
  projectRootDir?: string;
  configPath?: string;
}): {
  configPath: string;
  config: NoveConfig;
} {
  const rootDir = resolve(options?.projectRootDir ?? process.cwd());
  const configPath = options?.configPath
    ? resolve(rootDir, options.configPath)
    : join(rootDir, ".nove", "config.json");

  if (!existsSync(configPath)) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(
      configPath,
      `${JSON.stringify(DEFAULT_NOVE_CONFIG, null, 2)}\n`,
      "utf8",
    );
  }

  const raw = JSON.parse(readFileSync(configPath, "utf8")) as Partial<NoveConfig>;
  const merged: NoveConfig = {
    version: 1,
    project: {
      ...DEFAULT_NOVE_CONFIG.project,
      ...raw.project,
    },
    workspace: {
      ...DEFAULT_NOVE_CONFIG.workspace,
      ...raw.workspace,
    },
    providers: {
      ...DEFAULT_NOVE_CONFIG.providers,
      ...raw.providers,
    },
    roles: {
      ...DEFAULT_NOVE_CONFIG.roles,
      ...(raw.roles?.writer && !raw.roles?.styleEditor
        ? {
            styleEditor: {
              ...raw.roles.writer,
              thinkingLevel: "low" as const,
              temperature: 0.3,
            },
          }
        : {}),
      ...(raw.roles?.ideation && !raw.roles?.simulatedAuthor
        ? {
            simulatedAuthor: {
              ...raw.roles.ideation,
              thinkingLevel: "medium" as const,
              temperature: 0.55,
            },
          }
        : {}),
      ...(raw.roles?.director && !raw.roles?.outlinePlanner
        ? {
            outlinePlanner: {
              ...raw.roles.director,
              thinkingLevel: "high" as const,
              temperature: 0.2,
              allowFallbackDowngrade: false,
            },
          }
        : {}),
      ...raw.roles,
    },
    embedding: {
      ...DEFAULT_NOVE_CONFIG.embedding,
      ...raw.embedding,
    },
    decision: {
      ...DEFAULT_NOVE_CONFIG.decision!,
      ...raw.decision,
    },
    evaluation: {
      ...DEFAULT_NOVE_CONFIG.evaluation!,
      ...raw.evaluation,
      judges:
        Array.isArray(raw.evaluation?.judges) && raw.evaluation.judges.length > 0
          ? raw.evaluation.judges
          : DEFAULT_NOVE_CONFIG.evaluation!.judges,
    },
    budgets: {
      ...DEFAULT_NOVE_CONFIG.budgets,
      ...raw.budgets,
    },
    directorChallenge: {
      ...DEFAULT_NOVE_CONFIG.directorChallenge!,
      ...raw.directorChallenge,
    },
    styleRenderer: {
      ...DEFAULT_NOVE_CONFIG.styleRenderer!,
      ...raw.styleRenderer,
      localSeed: {
        ...DEFAULT_NOVE_CONFIG.styleRenderer!.localSeed,
        ...raw.styleRenderer?.localSeed,
      },
    },
    genesis: {
      ...DEFAULT_NOVE_CONFIG.genesis!,
      ...raw.genesis,
    },
  };

  // Resolve relative workspace paths against rootDir unless sqlitePath is ":memory:"
  if (
    merged.workspace.sqlitePath !== ":memory:" &&
    !isAbsolute(merged.workspace.sqlitePath)
  ) {
    merged.workspace.sqlitePath = resolve(rootDir, merged.workspace.sqlitePath);
  }
  if (!isAbsolute(merged.workspace.exportDir)) {
    merged.workspace.exportDir = resolve(rootDir, merged.workspace.exportDir);
  }
  if (!isAbsolute(merged.workspace.dataDir)) {
    merged.workspace.dataDir = resolve(rootDir, merged.workspace.dataDir);
  }

  return { configPath, config: merged };
}

export interface ConfigReadinessStatus {
  configPath: string;
  allRolesConfigured: boolean;
  roleCredentials: Record<
    AgentRoleName,
    {
      provider: string;
      modelId: string;
      hasValidApiKey: boolean;
    }
  >;
}

export function checkConfigReadiness(
  config: NoveConfig,
  configPath = ".nove/config.json",
): ConfigReadinessStatus {
  const roleNames = Object.keys(config.roles) as AgentRoleName[];
  const roleCredentials = {} as ConfigReadinessStatus["roleCredentials"];
  let allRolesConfigured = true;

  for (const role of roleNames) {
    const profile = config.roles[role];
    const provCfg = config.providers[profile.provider];
    const resolvedKey = resolveEffectiveApiKey(
      provCfg?.apiKey,
      provCfg?.apiKeyEnv,
    );
    const hasValidApiKey = Boolean(resolvedKey);
    if (!hasValidApiKey) {
      allRolesConfigured = false;
    }
    roleCredentials[role] = {
      provider: profile.provider,
      modelId: profile.modelId,
      hasValidApiKey,
    };
  }

  return {
    configPath,
    allRolesConfigured,
    roleCredentials,
  };
}
