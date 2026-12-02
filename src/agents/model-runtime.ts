import { randomUUID } from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import type { StreamFn } from "@earendil-works/pi-agent-core";

// Prevent Node's 250ms Happy Eyeballs timeout from failing when IPv6 is unreachable and IPv4 handshake > 250ms
try {
  dns.setDefaultResultOrder("ipv4first");
  net.setDefaultAutoSelectFamilyAttemptTimeout(5000);
} catch {
  // Ignore if unsupported in restricted runtimes
}
import {
  type Api,
  createProvider,
  envApiKeyAuth,
  type Model,
  type MutableModels,
  type Provider,
  type ProviderHeaders,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type {
  AgentRoleName,
  NoveConfig,
  ProviderCredentialConfig,
  RoleModelProfile,
} from "../domain/index.js";
import { resolveEffectiveApiKey } from "../embedding/index.js";

export interface ResolvedRoleExecutionConfig {
  role: AgentRoleName;
  profile: RoleModelProfile;
  model: Model<Api>;
  sessionId: string;
  streamFn: StreamFn;
  getApiKey: (providerId: string) => string | undefined;
}

/**
 * Expands dynamic template tokens in custom header values:
 * - `{{sessionId}}`: current Agent session ID (e.g., for `x-opencode-session`)
 * - `{{role}}`: current agent role name
 * - `{{uuid}}`: fresh UUID v4
 * - `{{env:VAR_NAME}}`: environment variable lookup
 */
export function expandHeaderTemplates(
  rawHeaders: Record<string, string | null> | undefined,
  context: {
    sessionId: string;
    role: AgentRoleName;
  },
): ProviderHeaders | undefined {
  if (!rawHeaders) return undefined;
  const result: ProviderHeaders = {};
  for (const [key, val] of Object.entries(rawHeaders)) {
    if (val === null) {
      result[key] = null;
      continue;
    }
    result[key] = val
      .replace(/\{\{\s*sessionId\s*\}\}/g, context.sessionId)
      .replace(/\{\{\s*role\s*\}\}/g, context.role)
      .replace(/\{\{\s*uuid\s*\}\}/g, () => randomUUID())
      .replace(/\{\{\s*env:([A-Za-z0-9_]+)\s*\}\}/g, (_m, envName: string) => {
        return process.env[envName] ?? "";
      });
  }
  return result;
}

/**
 * Case-insensitive header dictionary merger (later entries override earlier ones).
 */
export function mergeCustomHeaders(
  ...sources: Array<ProviderHeaders | undefined>
): ProviderHeaders | undefined {
  let merged: ProviderHeaders | undefined;
  for (const src of sources) {
    if (!src) continue;
    merged = merged ?? {};
    for (const [key, val] of Object.entries(src)) {
      const lower = key.toLowerCase();
      for (const existingKey of Object.keys(merged)) {
        if (existingKey.toLowerCase() === lower) {
          delete merged[existingKey];
        }
      }
      merged[key] = val;
    }
  }
  return merged;
}

function hasHeaderCaseInsensitive(
  headers: ProviderHeaders | undefined,
  targetName: string,
): boolean {
  if (!headers) return false;
  const expected = targetName.toLowerCase();
  return Object.entries(headers).some(
    ([k, v]) =>
      k.toLowerCase() === expected && v !== null && String(v).trim().length > 0,
  );
}

export class NovelModelRuntime {
  readonly models: MutableModels;

  constructor(private readonly config: NoveConfig) {
    this.models = builtinModels();
    this.registerConfiguredCustomProviders();
  }

  /**
   * Registers any user-defined custom provider keys in `.nove/config.json`
   * that are not already part of `pi-ai`'s built-in provider catalog.
   */
  private registerConfiguredCustomProviders(): void {
    for (const [providerId, cfg] of Object.entries(this.config.providers)) {
      if (this.models.getProvider(providerId)) {
        continue;
      }
      const apiKind = cfg.api ?? "openai-completions";
      const delegateProviderId =
        apiKind === "anthropic-messages"
          ? "anthropic"
          : apiKind === "google-generative-ai"
            ? "google"
            : "openai";
      const delegate = this.models.getProvider(delegateProviderId);
      if (!delegate) continue;

      const customProvider = createProvider({
        id: providerId,
        name: providerId,
        baseUrl: cfg.baseUrl?.trim() || delegate.baseUrl,
        headers: cfg.headers,
        auth: {
          apiKey: envApiKeyAuth(`${providerId} API key`, [
            cfg.apiKeyEnv || "CUSTOM_OPENAI_API_KEY",
          ]),
        },
        models: [],
        api: {
          stream: (m, c, o) => delegate.stream(m, c, o),
          streamSimple: (m, c, o) => delegate.streamSimple(m, c, o),
        },
      });
      this.models.setProvider(customProvider);
    }
  }

  registerProvider(provider: Provider): void {
    this.models.setProvider(provider);
  }

  resolveApiKey(providerId: string): string | undefined {
    const providerCfg = this.config.providers[providerId];
    if (!providerCfg) {
      return undefined;
    }
    return resolveEffectiveApiKey(providerCfg.apiKey, providerCfg.apiKeyEnv);
  }

  getProviderConfig(providerId: string): ProviderCredentialConfig | undefined {
    return this.config.providers[providerId];
  }

  resolveModelForRole(
    role: AgentRoleName,
    modelIdOverride?: string,
    providerOverride?: string,
    maxTokensOverride?: number,
    thinkingLevelOverride?: RoleModelProfile["thinkingLevel"],
  ): Model<Api> {
    const profile = this.config.roles[role];
    const effectiveProvider = providerOverride?.trim() || profile.provider;
    const effectiveModelId = modelIdOverride?.trim() || profile.modelId;
    const effectiveThinking = thinkingLevelOverride ?? profile.thinkingLevel;
    const effectiveMaxTokens = maxTokensOverride ?? profile.maxTokens;
    const providerCfg = this.config.providers[effectiveProvider];
    const found = this.models.getModel(effectiveProvider, effectiveModelId);

    const isGeminiModel = /gemini/i.test(effectiveModelId);
    const defaultContextWindow = isGeminiModel ? 1048576 : 262144;
    const defaultMaxTokens = 131072;

    if (found) {
      const upgradedMaxTokens =
        effectiveMaxTokens ??
        Math.max(found.maxTokens ?? 0, defaultMaxTokens);
      return {
        ...found,
        ...(providerCfg?.baseUrl && providerCfg.baseUrl.trim().length > 0
          ? { baseUrl: providerCfg.baseUrl.trim() }
          : {}),
        maxTokens: upgradedMaxTokens,
      };
    }

    const apiKind =
      providerCfg?.api ??
      (effectiveProvider === "anthropic"
        ? "anthropic-messages"
        : "openai-completions");

    return {
      id: effectiveModelId,
      name: effectiveModelId,
      api: apiKind,
      provider: effectiveProvider,
      baseUrl:
        providerCfg?.baseUrl && providerCfg.baseUrl.trim().length > 0
          ? providerCfg.baseUrl.trim()
          : apiKind === "anthropic-messages"
            ? "https://api.anthropic.com"
            : "https://api.openai.com/v1",
      reasoning: effectiveThinking !== "off",
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: defaultContextWindow,
      maxTokens: effectiveMaxTokens ?? defaultMaxTokens,
    };
  }

  /**
   * Resolves the role's model and wraps `streamFn` to inject:
   * - role-specific `temperature`, `samplingParams`, `maxTokens`, `cacheRetention`
   * - provider-level and role-level custom `headers` (with `{{sessionId}}`, `{{role}}`, `{{uuid}}`, `{{env:...}}` expansion)
   * - automatic `x-opencode-session` header injection for `opencode-go` / `opencode`
   */
  resolveRoleExecution(
    role: AgentRoleName,
    runSessionId?: string,
    overrides?: {
      providerOverride?: string;
      thinkingLevel?: RoleModelProfile["thinkingLevel"];
      modelIdOverride?: string;
      temperature?: number;
      samplingParams?: Record<string, string | number | boolean>;
      maxTokens?: number;
      headers?: Record<string, string | null>;
    },
  ): ResolvedRoleExecutionConfig {
    const baseProfile = this.config.roles[role];
    const profile: RoleModelProfile = {
      ...baseProfile,
      ...(overrides?.providerOverride?.trim()
        ? { provider: overrides.providerOverride.trim() }
        : {}),
      ...(overrides?.modelIdOverride?.trim()
        ? { modelId: overrides.modelIdOverride.trim() }
        : {}),
      ...(overrides?.thinkingLevel
        ? { thinkingLevel: overrides.thinkingLevel }
        : {}),
      ...(overrides?.temperature !== undefined
        ? { temperature: overrides.temperature }
        : {}),
      ...(overrides?.samplingParams
        ? { samplingParams: { ...baseProfile.samplingParams, ...overrides.samplingParams } }
        : {}),
      ...(overrides?.maxTokens !== undefined
        ? { maxTokens: overrides.maxTokens }
        : {}),
      ...(overrides?.headers
        ? { headers: { ...baseProfile.headers, ...overrides.headers } }
        : {}),
    };
    const providerCfg = this.config.providers[profile.provider];
    const model = this.resolveModelForRole(
      role,
      profile.modelId,
      profile.provider,
      profile.maxTokens,
      profile.thinkingLevel,
    );
    const sessionId =
      runSessionId ??
      profile.sessionId ??
      `nove_${role}_${randomUUID()}`;

    const streamFn: StreamFn = (reqModel, context, options) => {
      const effectiveSessionId = options?.sessionId ?? sessionId;

      const providerHeaders = expandHeaderTemplates(providerCfg?.headers, {
        sessionId: effectiveSessionId,
        role,
      });
      const roleHeaders = expandHeaderTemplates(profile.headers, {
        sessionId: effectiveSessionId,
        role,
      });
      let mergedHeaders = mergeCustomHeaders(
        providerHeaders,
        roleHeaders,
        options?.headers,
      );

      // Guarantee `x-opencode-session` for opencode-go / opencode even on custom proxy baseUrls
      if (
        (reqModel.provider === "opencode-go" ||
          reqModel.provider === "opencode") &&
        !hasHeaderCaseInsensitive(mergedHeaders, "x-opencode-session")
      ) {
        mergedHeaders = mergeCustomHeaders(mergedHeaders, {
          "x-opencode-session": effectiveSessionId,
        });
      }

      const sanitizedSampling = sanitizeSamplingParamsForModel(
        reqModel.id,
        profile.temperature,
        profile.samplingParams as Record<string, unknown> | undefined,
      );

      const mergedOptions: SimpleStreamOptions = {
        maxRetries: 4,
        timeoutMs: 300000,
        ...options,
        sessionId: effectiveSessionId,
        ...(mergedHeaders ? { headers: mergedHeaders } : {}),
        ...(sanitizedSampling.temperature !== undefined
          ? { temperature: sanitizedSampling.temperature }
          : {}),
        ...(sanitizedSampling.samplingParams !== undefined
          ? { samplingParams: sanitizedSampling.samplingParams }
          : {}),
        ...(profile.maxTokens !== undefined
          ? { maxTokens: profile.maxTokens }
          : {}),
        ...(profile.cacheRetention !== undefined
          ? { cacheRetention: profile.cacheRetention }
          : {}),
      };
      return this.models.streamSimple(reqModel, context, mergedOptions);
    };

    return {
      role,
      profile,
      model,
      sessionId,
      streamFn,
      getApiKey: (providerId: string) => this.resolveApiKey(providerId),
    };
  }
}

export function modelIgnoresSamplingParams(modelId: string): boolean {
  return /^(?:gemini-(?:3\.8|4)|gpt-6-luna)(?:-|$)/i.test(modelId);
}

export function sanitizeSamplingParamsForModel(
  modelId: string,
  temperature: number | undefined,
  samplingParams: Record<string, unknown> | undefined,
): {
  temperature?: number;
  samplingParams?: Record<string, unknown>;
} {
  if (!modelIgnoresSamplingParams(modelId)) {
    return {
      ...(temperature !== undefined ? { temperature } : {}),
      ...(samplingParams !== undefined ? { samplingParams } : {}),
    };
  }
  const filtered: Record<string, unknown> = {};
  if (samplingParams) {
    for (const [k, v] of Object.entries(samplingParams)) {
      const lower = k.toLowerCase();
      if (lower === "temperature" || lower === "top_p" || lower === "top_k") {
        continue;
      }
      filtered[k] = v;
    }
  }
  return {
    ...(Object.keys(filtered).length > 0 ? { samplingParams: filtered } : {}),
  };
}
