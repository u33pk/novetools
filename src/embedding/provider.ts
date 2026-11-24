import { randomUUID } from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import type { EmbeddingConfig } from "../domain/index.js";

try {
  dns.setDefaultResultOrder("ipv4first");
  net.setDefaultAutoSelectFamilyAttemptTimeout(5000);
} catch {
  // Ignore
}

export interface EmbeddingProvider {
  readonly modelSignature: string;
  readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]>;
}

export function isPlaceholderApiKey(key: string | undefined): boolean {
  if (!key) return true;
  const trimmed = key.trim();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith("YOUR_") ||
    trimmed.includes("_API_KEY_HERE")
  );
}

export function resolveEffectiveApiKey(
  directKey: string | undefined,
  envVarName: string | undefined,
): string | undefined {
  if (directKey && !isPlaceholderApiKey(directKey)) {
    return directKey.trim();
  }
  if (envVarName && process.env[envVarName]) {
    const envVal = process.env[envVarName]!.trim();
    if (!isPlaceholderApiKey(envVal)) {
      return envVal;
    }
  }
  return undefined;
}

/**
 * Character & word n-gram L2-normalized feature-hashing embedding provider.
 * Zero network dependency, deterministic, works offline for CJK & English semantic overlap.
 */
export class DeterministicNgramEmbeddingProvider implements EmbeddingProvider {
  readonly modelSignature: string;
  readonly dimensions: number;

  constructor(dimensions = 256) {
    this.dimensions = dimensions;
    this.modelSignature = `local-hash-fallback:ngram:${dimensions}`;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    return texts.map((text) => {
      signal?.throwIfAborted();
      const vec = new Float32Array(this.dimensions);
      const cleaned = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (!cleaned) return vec;

      // Character unigrams, bigrams, trigrams (effective for Chinese motif/entity/imagery recall)
      for (let i = 0; i < cleaned.length; i++) {
        this.accumulateFeature(vec, cleaned.slice(i, i + 1), 0.5);
        if (i + 1 < cleaned.length) {
          this.accumulateFeature(vec, cleaned.slice(i, i + 2), 1.2);
        }
        if (i + 2 < cleaned.length) {
          this.accumulateFeature(vec, cleaned.slice(i, i + 3), 1.5);
        }
      }

      return l2Normalize(vec);
    });
  }

  private accumulateFeature(
    vec: Float32Array,
    feature: string,
    weight: number,
  ): void {
    let h1 = 2166136261;
    let h2 = 0x811c9dc5 ^ 0x5bd1e995;
    for (let i = 0; i < feature.length; i++) {
      const c = feature.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 16777619);
      h2 ^= c;
      h2 = Math.imul(h2, 1540483477);
    }
    const idx = Math.abs(h1) % this.dimensions;
    const sign = (h2 & 1) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  }
}

export class OpenAICompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly modelSignature: string;
  readonly dimensions: number;
  private readonly fallback: DeterministicNgramEmbeddingProvider;
  private readonly sessionId = `nove_embed_${randomUUID()}`;

  constructor(private readonly config: EmbeddingConfig) {
    this.dimensions = config.dimensions || 1024;
    this.modelSignature = `${config.provider}:${config.modelId}:${this.dimensions}`;
    this.fallback = new DeterministicNgramEmbeddingProvider(this.dimensions);
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const baseUrl = this.config.baseUrl.replace(/\/+$/, "");
    const apiKey = resolveEffectiveApiKey(
      this.config.apiKey,
      this.config.apiKeyEnv,
    );

    const expandedCustomHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.config.headers ?? {})) {
      expandedCustomHeaders[k] = v
        .replace(/\{\{\s*sessionId\s*\}\}/g, this.sessionId)
        .replace(/\{\{\s*uuid\s*\}\}/g, () => randomUUID())
        .replace(
          /\{\{\s*env:([A-Za-z0-9_]+)\s*\}\}/g,
          (_m, envName: string) => process.env[envName] ?? "",
        );
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(baseUrl.includes("opencode.ai")
        ? { "x-opencode-session": this.sessionId }
        : {}),
      ...expandedCustomHeaders,
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const endpoint =
      this.config.provider === "ollama" && !baseUrl.endsWith("/v1")
        ? `${baseUrl}/api/embed`
        : `${baseUrl}/embeddings`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(
        endpoint.endsWith("/api/embed")
          ? { model: this.config.modelId, input: texts }
          : {
              model: this.config.modelId,
              input: texts,
              dimensions: this.config.dimensions,
            },
      ),
      signal,
    });

    if (!response.ok) {
      throw new Error(
        `Embedding HTTP ${response.status}: ${await response.text()}`,
      );
    }

    const payload = (await response.json()) as {
      data?: Array<{ embedding: number[] }>;
      embeddings?: number[][];
    };

    const rawVectors =
      payload.data?.map((d) => d.embedding) ?? payload.embeddings;
    if (!rawVectors || rawVectors.length !== texts.length) {
      return this.fallback.embed(texts, signal);
    }

    return rawVectors.map((arr) => l2Normalize(Float32Array.from(arr)));
  }
}

export function l2Normalize(vec: Float32Array): Float32Array {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq <= 1e-12) return vec;
  const invNorm = 1 / Math.sqrt(normSq);
  for (let i = 0; i < vec.length; i++) {
    vec[i] = (vec[i] ?? 0) * invNorm;
  }
  return vec;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  for (let i = 0; i < len; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

export function createEmbeddingProvider(
  config: EmbeddingConfig,
): EmbeddingProvider {
  if (config.provider === "local-hash-fallback") {
    return new DeterministicNgramEmbeddingProvider(config.dimensions || 256);
  }
  return new OpenAICompatibleEmbeddingProvider(config);
}
