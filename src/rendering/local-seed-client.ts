import type { LocalStyleSeedEndpointConfig } from "../domain/index.js";
import { resolveEffectiveApiKey } from "../embedding/index.js";

export interface LocalStyleSeedCandidate {
  seedIndex: number;
  seed: number;
  text: string;
  finishReason?: string;
  completionTokens?: number;
}

export interface LocalStyleSeedBatchResult {
  candidates: LocalStyleSeedCandidate[];
  elapsedMs: number;
  modelId: string;
}

export interface StyleSeedSampler {
  sampleSeeds(input: {
    prompt: string;
    seedCount?: number;
    baseSeed?: number;
    maxTokens?: number;
    temperature?: number;
    signal?: AbortSignal;
  }): Promise<LocalStyleSeedBatchResult>;
}

// OpenAI Chat Completions schema enforces at most 4 stop sequences
const DEFAULT_STOP_SEQUENCES = [
  "<|endoftext|>",
  "<|im_end|>",
  "\n[位置]",
  "\n<|style:",
];

function cleanCandidateText(raw: string): string {
  return (raw ?? "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*\[正文\]\s*/g, "")
    .trim();
}

function estimatePromptTokensConservative(prompt: string): number {
  // Conservative estimate for mixed CJK + punctuation + special tokens
  return Math.ceil(prompt.length * 1.15) + 48;
}

function clampMaxTokensForModelLen(
  prompt: string,
  requestedMaxTokens: number,
  maxModelLen: number,
): number {
  const estPrompt = estimatePromptTokensConservative(prompt);
  const available = maxModelLen - estPrompt - 32;
  if (available < 160) {
    return Math.max(128, available);
  }
  return Math.min(requestedMaxTokens, available);
}

interface OpenAiChoiceLike {
  index?: number;
  text?: string;
  message?: {
    content?: string | null;
  };
  finish_reason?: string | null;
}

interface OpenAiResponseLike {
  model?: string;
  choices?: OpenAiChoiceLike[];
  usage?: {
    completion_tokens?: number;
  };
}

/**
 * OpenAI-compatible multi-seed sampler for self-hosted 14B style LoRA servers (e.g. 4x T10 vLLM).
 * Supports both `/chat/completions` (default) and `/completions`, using batched `n = seedCount`
 * for continuous-batching throughput with automatic parallel fallback if a backend rejects `n > 1`.
 */
export class OpenAiLocalStyleSeedClient implements StyleSeedSampler {
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(private readonly config: LocalStyleSeedEndpointConfig) {
    this.apiKey =
      resolveEffectiveApiKey(config.apiKey ?? "", config.apiKeyEnv) ?? "";
    this.baseUrl = (config.baseUrl || "http://127.0.0.1:8000/v1").replace(
      /\/+$/,
      "",
    );
  }

  private endpointUrl(): string {
    const mode = this.config.apiMode ?? "chat";
    if (mode === "completions") {
      return this.baseUrl.endsWith("/completions")
        ? this.baseUrl
        : `${this.baseUrl}/completions`;
    }
    return this.baseUrl.endsWith("/chat/completions")
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;
  }

  private async postOnce(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; status: number; data?: OpenAiResponseLike; errorText?: string }> {
    const timeoutMs = this.config.timeoutMs ?? 90_000;
    const url = this.endpointUrl();

    for (let attempt = 1; attempt <= 2; attempt++) {
      signal?.throwIfAborted();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onExternalAbort = () => controller.abort();
      signal?.addEventListener("abort", onExternalAbort, { once: true });

      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          if ((res.status === 429 || res.status >= 500) && attempt < 2) {
            await new Promise((r) => setTimeout(r, 1200 * attempt));
            continue;
          }
          return { ok: false, status: res.status, errorText: errText.slice(0, 400) };
        }

        const data = (await res.json()) as OpenAiResponseLike;
        return { ok: true, status: res.status, data };
      } catch (err) {
        if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 1200 * attempt));
          continue;
        }
        return {
          ok: false,
          status: 0,
          errorText: err instanceof Error ? err.message : String(err),
        };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onExternalAbort);
      }
    }

    return { ok: false, status: 0, errorText: "Exhausted retries" };
  }

  private buildRequestBody(input: {
    prompt: string;
    n: number;
    seed: number;
    maxTokens: number;
    temperature: number;
  }): Record<string, unknown> {
    const mode = this.config.apiMode ?? "chat";
    const base: Record<string, unknown> = {
      model: this.config.modelId,
      max_tokens: input.maxTokens,
      temperature: input.temperature,
      top_p: this.config.topP ?? 0.95,
      min_p: this.config.minP ?? 0.06,
      repetition_penalty: this.config.repetitionPenalty ?? 1.06,
      stop: DEFAULT_STOP_SEQUENCES,
      seed: input.seed,
      ...(input.n > 1 ? { n: input.n } : {}),
    };
    if (mode === "completions") {
      return {
        ...base,
        prompt: input.prompt,
      };
    }
    return {
      ...base,
      messages: [{ role: "user", content: input.prompt }],
    };
  }

  async sampleSeeds(input: {
    prompt: string;
    seedCount?: number;
    baseSeed?: number;
    maxTokens?: number;
    temperature?: number;
    signal?: AbortSignal;
  }): Promise<LocalStyleSeedBatchResult> {
    const seedCount = Math.max(1, Math.min(8, input.seedCount ?? this.config.seedCount ?? 3));
    const baseSeed = input.baseSeed ?? this.config.baseSeed ?? 42;
    const temperature = input.temperature ?? this.config.temperature ?? 0.82;
    const requestedMaxTokens = input.maxTokens ?? this.config.maxTokens ?? 480;
    const maxModelLen = this.config.maxModelLen ?? 2048;
    const maxTokens = clampMaxTokensForModelLen(
      input.prompt,
      requestedMaxTokens,
      maxModelLen,
    );

    const startedAt = Date.now();
    const batchedBody = this.buildRequestBody({
      prompt: input.prompt,
      n: seedCount,
      seed: baseSeed,
      maxTokens,
      temperature,
    });
    const batchedRes = await this.postOnce(batchedBody, input.signal);

    if (batchedRes.ok && Array.isArray(batchedRes.data?.choices) && batchedRes.data.choices.length >= seedCount) {
      const candidates: LocalStyleSeedCandidate[] = batchedRes.data.choices
        .slice(0, seedCount)
        .map((choice, idx) => ({
          seedIndex: idx,
          seed: baseSeed + idx,
          text: cleanCandidateText(choice.message?.content ?? choice.text ?? ""),
          finishReason: choice.finish_reason ?? undefined,
        }))
        .filter((c) => c.text.length > 0);
      if (candidates.length > 0) {
        return {
          candidates,
          elapsedMs: Date.now() - startedAt,
          modelId: batchedRes.data.model ?? this.config.modelId,
        };
      }
    }

    // Automatic fallback: parallel single-choice calls (for servers that reject n > 1 or return partial choices)
    if (seedCount > 1) {
      const parallelResults = await Promise.all(
        Array.from({ length: seedCount }, async (_unused, idx) => {
          const seed = baseSeed + idx;
          const singleBody = this.buildRequestBody({
            prompt: input.prompt,
            n: 1,
            seed,
            maxTokens,
            temperature,
          });
          const res = await this.postOnce(singleBody, input.signal);
          if (!res.ok || !res.data?.choices?.[0]) {
            return null;
          }
          const choice = res.data.choices[0];
          const text = cleanCandidateText(choice.message?.content ?? choice.text ?? "");
          if (!text) return null;
          const cand: LocalStyleSeedCandidate = {
            seedIndex: idx,
            seed,
            text,
            ...(choice.finish_reason ? { finishReason: choice.finish_reason } : {}),
          };
          return cand;
        }),
      );
      const valid: LocalStyleSeedCandidate[] = parallelResults.filter(
        (item): item is LocalStyleSeedCandidate => item !== null,
      );
      if (valid.length > 0) {
        return {
          candidates: valid,
          elapsedMs: Date.now() - startedAt,
          modelId: this.config.modelId,
        };
      }
    }

    throw new Error(
      `[LocalStyleSeedClient] 本地风格种子采样失败 (${this.config.modelId} @ ${this.endpointUrl()}): HTTP ${batchedRes.status} ${batchedRes.errorText ?? ""}`,
    );
  }
}
