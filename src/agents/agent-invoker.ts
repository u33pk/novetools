import {
  Agent,
  type AgentOptions,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, SystemMessage, Usage } from "@earendil-works/pi-ai";
import type { AgentRoleName, DomainThinkingLevel } from "../domain/index.js";
import { extractStructuredJson } from "./json-extract.js";
import type { NovelModelRuntime } from "./model-runtime.js";

export type RoleStreamObserver = (delta: {
  role: AgentRoleName;
  deltaType: "text" | "thinking" | "tool_start" | "tool_end";
  textDelta?: string;
  toolName?: string;
}) => void;

export type RoleUsageListener = (usage: Usage) => void;

export interface RoleExecutionOverrides {
  providerOverride?: string;
  thinkingLevel?: DomainThinkingLevel;
  modelIdOverride?: string;
  temperature?: number;
  samplingParams?: Record<string, string | number | boolean>;
  maxTokens?: number;
  headers?: Record<string, string | null>;
}

/**
 * Isolated per-call runtime invoker shared across all role modules.
 * Guarantees fresh Agent transcript state, SystemMessage.sections support,
 * transient retry, JSON self-repair, and full AbortSignal propagation.
 */
export class AgentRuntimeInvoker {
  private readonly usageListeners = new Set<
    (event: {
      role: AgentRoleName;
      provider: string;
      modelId: string;
      durationMs: number;
      usage: Usage;
    }) => void
  >();

  constructor(readonly runtime: NovelModelRuntime) {}

  onUsage(
    listener: (event: {
      role: AgentRoleName;
      provider: string;
      modelId: string;
      durationMs: number;
      usage: Usage;
    }) => void,
  ): () => void {
    this.usageListeners.add(listener);
    return () => this.usageListeners.delete(listener);
  }

  async runIsolatedAgent(options: {
    role: AgentRoleName;
    baseSystemPrompt: string;
    systemSections?: Record<string, string | null>;
    userPrompt: string;
    tools?: AgentTool<any>[];
    afterToolCall?: AgentOptions["afterToolCall"];
    executionOverrides?: RoleExecutionOverrides;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
    onUsage?: RoleUsageListener;
  }): Promise<string> {
    const maxAttempts = 3;
    let downgradeHighForFinalAttempt = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      options.signal?.throwIfAborted();

      let effectiveOverrides = options.executionOverrides;
      if (downgradeHighForFinalAttempt) {
        const baseResolved = this.runtime.resolveRoleExecution(
          options.role,
          undefined,
          options.executionOverrides,
        );
        const isPlanningRole =
          options.role === "crystallizer" ||
          options.role === "outlinePlanner" ||
          options.role === "director" ||
          options.role === "canonReAuditor";
        const allowDowngrade =
          baseResolved.profile.allowFallbackDowngrade ?? !isPlanningRole;
        if (allowDowngrade && baseResolved.profile.thinkingLevel === "high") {
          const downgradedModelId = /-high$/i.test(baseResolved.model.id)
            ? baseResolved.model.id.replace(/-high$/i, "-medium")
            : undefined;
          effectiveOverrides = {
            ...options.executionOverrides,
            thinkingLevel: "medium",
            ...(downgradedModelId ? { modelIdOverride: downgradedModelId } : {}),
          };
        }
      }

      const execCfg = this.runtime.resolveRoleExecution(
        options.role,
        undefined,
        effectiveOverrides,
      );
      const leadingSystemMessage: SystemMessage = {
        role: "system",
        content: options.baseSystemPrompt,
        ...(options.systemSections ? { sections: options.systemSections } : {}),
        timestamp: Date.now(),
      };

      const agent = new Agent({
        initialState: {
          model: execCfg.model,
          thinkingLevel: execCfg.profile.thinkingLevel,
          tools: options.tools ?? [],
          messages: [leadingSystemMessage],
        },
        sessionId: execCfg.sessionId,
        streamFn: execCfg.streamFn,
        getApiKey: execCfg.getApiKey,
        afterToolCall: options.afterToolCall,
      });

      const onAbort = () => {
        agent.abort();
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const unsubscribe = agent.subscribe((event) => {
        if (event.type === "message_update") {
          if (event.assistantMessageEvent.type === "text_delta") {
            options.onStream?.({
              role: options.role,
              deltaType: "text",
              textDelta: event.assistantMessageEvent.delta,
            });
          } else if (event.assistantMessageEvent.type === "thinking_delta") {
            options.onStream?.({
              role: options.role,
              deltaType: "thinking",
              textDelta: event.assistantMessageEvent.delta,
            });
          }
        } else if (event.type === "tool_execution_start") {
          options.onStream?.({
            role: options.role,
            deltaType: "tool_start",
            toolName: event.toolName,
          });
        } else if (event.type === "tool_execution_end") {
          options.onStream?.({
            role: options.role,
            deltaType: "tool_end",
            toolName: event.toolName,
          });
        }
      });

      const callStartedAt = Date.now();
      try {
        await agent.prompt(options.userPrompt);
        await agent.waitForIdle();
      } finally {
        unsubscribe();
        options.signal?.removeEventListener("abort", onAbort);
      }
      const callDurationMs = Math.max(0, Date.now() - callStartedAt);

      options.signal?.throwIfAborted();

      if (agent.state.errorMessage) {
        const errMsg = agent.state.errorMessage;
        const isTransient =
          /Connection error|ETIMEDOUT|ECONNRESET|EAI_AGAIN|fetch failed|502|503|504|429|rate limit|Response incomplete|Stream ended without finish_reason|interrupted|socket hang up|Premature close|other side closed|terminated/i.test(
            errMsg,
          );
        const isTimeoutInterruption =
          /Response incomplete|Stream ended without finish_reason|interrupted|ETIMEDOUT|504|Premature close|terminated/i.test(
            errMsg,
          );
        if (isTransient && attempt < maxAttempts) {
          if (isTimeoutInterruption && attempt === maxAttempts - 1) {
            downgradeHighForFinalAttempt = true;
          }
          await new Promise((r) => setTimeout(r, 2000 * attempt));
          continue;
        }
        throw new Error(
          `[${options.role}] Agent execution failed: ${errMsg}`,
        );
      }

      const assistantMessages = agent.state.messages.filter(
        (m): m is AssistantMessage => m.role === "assistant",
      );
      for (const assistant of assistantMessages) {
        if (!assistant.usage) continue;
        options.onUsage?.(assistant.usage);
        for (const listener of this.usageListeners) {
          listener({
            role: options.role,
            provider: String(execCfg.model.provider ?? "unknown"),
            modelId: execCfg.model.id,
            durationMs: callDurationMs,
            usage: assistant.usage,
          });
        }
      }
      const lastAssistant = assistantMessages[assistantMessages.length - 1];
      if (!lastAssistant) {
        return "";
      }

      return lastAssistant.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n")
        .trim();
    }

    throw new Error(`[${options.role}] Exhausted retry attempts.`);
  }

  async runIsolatedStructuredJson<T>(options: {
    role: AgentRoleName;
    baseSystemPrompt: string;
    systemSections?: Record<string, string | null>;
    userPrompt: string;
    tools?: AgentTool<any>[];
    afterToolCall?: AgentOptions["afterToolCall"];
    executionOverrides?: RoleExecutionOverrides;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
    onUsage?: RoleUsageListener;
    maxJsonAttempts?: number;
    /** Optional runtime schema validator (e.g. pi-schema). Rejections trigger targeted self-repair instead of silent fallback defaults. */
    validate?: (
      parsed: unknown,
    ) => { ok: true; value: T } | { ok: false; errors: string[] };
  }): Promise<T> {
    const maxJsonAttempts = options.maxJsonAttempts ?? 3;
    let lastError: unknown;
    let currentPrompt = options.userPrompt;

    for (let attempt = 1; attempt <= maxJsonAttempts; attempt++) {
      const raw = await this.runIsolatedAgent({
        ...options,
        userPrompt: currentPrompt,
      });
      try {
        const parsed = extractStructuredJson<T>(raw, options.role);
        if (options.validate) {
          const checked = options.validate(parsed);
          if (!checked.ok) {
            throw new Error(
              `Schema 校验失败：\n${checked.errors.map((e) => `- ${e}`).join("\n")}`,
            );
          }
          return checked.value;
        }
        return parsed;
      } catch (err) {
        lastError = err;
        if (attempt >= maxJsonAttempts || options.signal?.aborted) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        currentPrompt = `${options.userPrompt}\n\n[系统结构契约纠错 #${attempt}] 上一次输出未通过 JSON 解析或 Schema 硬校验：\n${msg}\n请严格按字段名、类型与枚举值修复以上错误，并输出**单行紧凑无缩进**的严格合法 JSON（禁止省略必填字段、禁止自造枚举、字符串内引用请用中文弯引号“”）。`;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`[${options.role}] Structured JSON parse failed.`);
  }
}
