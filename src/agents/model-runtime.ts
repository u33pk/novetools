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

  resolveModelForRole(role: AgentRoleName): Model<Api> {
    const profile = this.config.roles[role];
    const providerCfg = this.config.providers[profile.provider];
    const found = this.models.getModel(profile.provider, profile.modelId);

    if (found) {
      if (providerCfg?.baseUrl && providerCfg.baseUrl.trim().length > 0) {
        return {
          ...found,
          baseUrl: providerCfg.baseUrl.trim(),
        };
      }
      return found;
    }

    const apiKind =
      providerCfg?.api ??
      (profile.provider === "anthropic"
        ? "anthropic-messages"
        : "openai-completions");

    return {
      id: profile.modelId,
      name: profile.modelId,
      api: apiKind,
      provider: profile.provider,
      baseUrl:
        providerCfg?.baseUrl && providerCfg.baseUrl.trim().length > 0
          ? providerCfg.baseUrl.trim()
          : apiKind === "anthropic-messages"
            ? "https://api.anthropic.com"
            : "https://api.openai.com/v1",
      reasoning: profile.thinkingLevel !== "off",
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: profile.maxTokens ?? 16384,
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
  ): ResolvedRoleExecutionConfig {
    const profile = this.config.roles[role];
    const providerCfg = this.config.providers[profile.provider];
    const model = this.resolveModelForRole(role);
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

      const mergedOptions: SimpleStreamOptions = {
        maxRetries: 4,
        timeoutMs: 300000,
        ...options,
        sessionId: effectiveSessionId,
        ...(mergedHeaders ? { headers: mergedHeaders } : {}),
        ...(profile.temperature !== undefined
          ? { temperature: profile.temperature }
          : {}),
        ...(profile.samplingParams !== undefined
          ? { samplingParams: profile.samplingParams }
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
