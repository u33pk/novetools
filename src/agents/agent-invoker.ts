import {
  Agent,
  type AgentOptions,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, SystemMessage } from "@earendil-works/pi-ai";
import type { AgentRoleName, DomainThinkingLevel } from "../domain/index.js";
import { extractStructuredJson } from "./json-extract.js";
import type { NovelModelRuntime } from "./model-runtime.js";

export type RoleStreamObserver = (delta: {
  role: AgentRoleName;
  deltaType: "text" | "thinking" | "tool_start" | "tool_end";
  textDelta?: string;
  toolName?: string;
}) => void;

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
  constructor(readonly runtime: NovelModelRuntime) {}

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
  }): Promise<string> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      options.signal?.throwIfAborted();

      const execCfg = this.runtime.resolveRoleExecution(
        options.role,
        undefined,
        options.executionOverrides,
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

      try {
        await agent.prompt(options.userPrompt);
        await agent.waitForIdle();
      } finally {
        unsubscribe();
        options.signal?.removeEventListener("abort", onAbort);
      }

      options.signal?.throwIfAborted();

      if (agent.state.errorMessage) {
        const errMsg = agent.state.errorMessage;
        const isTransient =
          /Connection error|ETIMEDOUT|ECONNRESET|EAI_AGAIN|fetch failed|502|503|504|429|rate limit|Response incomplete|interrupted|socket hang up|Premature close|other side closed|terminated/i.test(
            errMsg,
          );
        if (isTransient && attempt < maxAttempts) {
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
    maxJsonAttempts?: number;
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
        return extractStructuredJson<T>(raw, options.role);
      } catch (err) {
        lastError = err;
        if (attempt >= maxJsonAttempts || options.signal?.aborted) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        currentPrompt = `${options.userPrompt}\n\n[系统格式纠正] 上一次输出的 JSON 解析失败（${msg}）。请务必输出**单行紧凑无缩进**（minified，不要换行缩进空格）的严格合法 JSON，精简冗长说明以免触发长度截断：不要省略逗号、不要留尾随逗号、字符串值内部引用请使用中文弯引号“”或转义 \\" 。`;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`[${options.role}] Structured JSON parse failed.`);
  }
}
