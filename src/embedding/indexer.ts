import type { EmbeddingConfig } from "../domain/index.js";
import type { EmbeddingDocumentRow, NovelSqliteStore } from "../storage/index.js";
import {
  cosineSimilarity,
  createEmbeddingProvider,
  DeterministicNgramEmbeddingProvider,
  type EmbeddingProvider,
  l2Normalize,
} from "./provider.js";

export interface HybridSearchHit {
  docId: string;
  tier: "tier_a" | "tier_b";
  sourceType: string;
  sourceId: string;
  chapterNumber: number;
  title: string;
  snippet: string;
  score: number;
  matchOrigin: "fts" | "vector" | "hybrid";
}

export class DerivedEmbeddingIndexer {
  private provider: EmbeddingProvider;
  private readonly fallbackProvider: DeterministicNgramEmbeddingProvider;

  constructor(
    private readonly store: NovelSqliteStore,
    private readonly config: EmbeddingConfig,
  ) {
    this.provider = createEmbeddingProvider(config);
    this.fallbackProvider = new DeterministicNgramEmbeddingProvider(
      config.dimensions || 256,
    );
  }

  get modelSignature(): string {
    return this.provider.modelSignature;
  }

  /**
   * Asynchronously catches up pending or stale derived embeddings outside ACID commit transactions.
   * Respects AbortSignal between batches. Falls back gracefully if remote endpoint is unavailable.
   */
  async syncPending(options?: {
    signal?: AbortSignal;
    useFallbackOnNetworkError?: boolean;
    onProgress?: (progress: {
      pendingCount: number;
      processedCount: number;
      modelSignature: string;
    }) => void;
  }): Promise<{
    tierAReady: number;
    tierAPending: number;
    tierBReady: number;
    tierBPending: number;
    modelSignature: string;
  }> {
    if (!this.config.enabled) {
      return this.store.getEmbeddingStats(this.provider.modelSignature);
    }

    const batchSize = Math.max(1, this.config.batchSize || 16);
    let processedCount = 0;

    while (!options?.signal?.aborted && this.store.isOpen) {
      const pendingBatch = this.store.listPendingEmbeddingDocs(
        this.provider.modelSignature,
        batchSize,
      );
      if (pendingBatch.length === 0) break;

      const texts = pendingBatch.map((d) => `${d.title}\n${d.textContent}`);
      let vectors: Float32Array[];
      let activeSig = this.provider.modelSignature;

      try {
        vectors = await this.provider.embed(texts, options?.signal);
      } catch (err) {
        if (options?.signal?.aborted || !this.store.isOpen) break;
        if (options?.useFallbackOnNetworkError !== false) {
          this.provider = this.fallbackProvider;
          activeSig = this.provider.modelSignature;
          vectors = await this.fallbackProvider.embed(texts, options?.signal);
        } else {
          throw err;
        }
      }

      if (options?.signal?.aborted || !this.store.isOpen) break;

      try {
        this.store.withTransaction(() => {
          for (let i = 0; i < pendingBatch.length; i++) {
            const doc = pendingBatch[i]!;
            const vec = vectors[i];
            if (vec) {
              this.store.saveEmbeddingVector(
                doc.docId,
                doc.contentHash,
                activeSig,
                vec,
              );
            }
          }
        });
      } catch (err) {
        if (!this.store.isOpen || options?.signal?.aborted) break;
        throw err;
      }

      processedCount += pendingBatch.length;
      if (!this.store.isOpen) break;
      const stats = this.store.getEmbeddingStats(this.provider.modelSignature);
      options?.onProgress?.({
        pendingCount: stats.tierAPending + stats.tierBPending,
        processedCount,
        modelSignature: this.provider.modelSignature,
      });
    }

    if (!this.store.isOpen) {
      return {
        tierAReady: 0,
        tierAPending: 0,
        tierBReady: 0,
        tierBPending: 0,
        modelSignature: this.provider.modelSignature,
      };
    }

    return this.store.getEmbeddingStats(this.provider.modelSignature);
  }

  /**
   * Hybrid search across Tier A (default lightweight semantic index) or Tier B (scene prose chunks).
   * Never mixes Tier A and Tier B in the same pool unless explicitly queried per tier.
   */
  async searchHybrid(
    query: string,
    options?: {
      tier?: "tier_a" | "tier_b";
      chapterRange?: [number, number];
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<HybridSearchHit[]> {
    const tier = options?.tier ?? "tier_a";
    const limit = options?.limit ?? 8;

    const ftsRows = this.store.searchFts(query, {
      tier,
      chapterRange: options?.chapterRange,
      limit: limit * 2,
    });

    const merged = new Map<string, HybridSearchHit>();
    ftsRows.forEach((row, rankIdx) => {
      const rrfScore = 1 / (60 + rankIdx + 1);
      merged.set(row.docId, {
        docId: row.docId,
        tier: row.tier,
        sourceType: row.sourceType,
        sourceId: row.sourceId,
        chapterNumber: row.chapterNumber,
        title: row.title,
        snippet: row.body,
        score: rrfScore,
        matchOrigin: "fts",
      });
    });

    if (this.config.enabled) {
      const readyDocs = this.store.listReadyEmbeddingDocs({
        tier,
        modelSignature: this.provider.modelSignature,
        chapterRange: options?.chapterRange,
      });

      if (readyDocs.length > 0) {
        let queryVec: Float32Array | undefined;
        try {
          const [embedded] = await this.provider.embed([query], options?.signal);
          queryVec = embedded;
        } catch {
          // Graceful degradation to FTS if embedding provider is offline
          queryVec = undefined;
        }

        if (queryVec) {
          const scoredVectors: Array<{
            doc: EmbeddingDocumentRow;
            sim: number;
          }> = [];
          for (const doc of readyDocs) {
            if (!doc.vectorBlob) continue;
            const docVec = blobToFloat32Array(doc.vectorBlob);
            const sim = cosineSimilarity(queryVec, docVec);
            if (sim > 0.05) {
              scoredVectors.push({ doc, sim });
            }
          }
          scoredVectors.sort((a, b) => b.sim - a.sim);

          scoredVectors.slice(0, limit * 2).forEach(({ doc, sim }, rankIdx) => {
            const rrfVecScore = 1 / (60 + rankIdx + 1) + sim * 0.25;
            const existing = merged.get(doc.docId);
            if (existing) {
              existing.score += rrfVecScore;
              existing.matchOrigin = "hybrid";
            } else {
              merged.set(doc.docId, {
                docId: doc.docId,
                tier: doc.tier,
                sourceType: doc.sourceType,
                sourceId: doc.sourceId,
                chapterNumber: doc.chapterNumber,
                title: doc.title,
                snippet: doc.textContent,
                score: rrfVecScore,
                matchOrigin: "vector",
              });
            }
          });
        }
      }
    }

    return Array.from(merged.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}

function blobToFloat32Array(blob: Uint8Array): Float32Array {
  const aligned = new Uint8Array(blob.byteLength);
  aligned.set(blob);
  return l2Normalize(new Float32Array(aligned.buffer));
}
