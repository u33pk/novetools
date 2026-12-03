import type {
  ActiveIndexSnapshot,
  ArcPlan,
  ArcSummaryRecord,
  AuthorProfile,
  BookRoadmap,
  ChapterDigestRecord,
  ChapterRecord,
  ConstitutionRecord,
  ContextAndPipelineBudgets,
  DormantForeshadowingAlert,
  EntityRecord,
  EntityTemporalView,
  FacetDefinition,
  ForeshadowingRecord,
  MemoryQueryFacade,
  TemporalFactRecord,
  TimelineEventRecord,
  VolumePlan,
  VolumeSummaryRecord,
  WikiPageRecord,
} from "../domain/index.js";
import type {
  DerivedEmbeddingIndexer,
  HybridSearchHit,
} from "../embedding/index.js";
import type { NovelSqliteStore } from "../storage/index.js";
import { ActiveIndexBuilder } from "./active-index.js";
import { CanonVerifier } from "./verifier.js";

export class MemoryService implements MemoryQueryFacade {
  readonly activeIndexBuilder: ActiveIndexBuilder;
  readonly verifier: CanonVerifier;

  constructor(
    readonly store: NovelSqliteStore,
    readonly embeddingIndexer: DerivedEmbeddingIndexer,
    readonly budgets: ContextAndPipelineBudgets,
  ) {
    this.activeIndexBuilder = new ActiveIndexBuilder(store, budgets);
    this.verifier = new CanonVerifier(store, budgets);
  }

  getConstitution(): ConstitutionRecord | undefined {
    return this.store.getConstitution();
  }

  getFacetRegistry(): FacetDefinition[] {
    return this.store.getFacetRegistry();
  }

  getAuthorProfile(): AuthorProfile | undefined {
    return this.store.getAuthorProfile();
  }

  getBookRoadmap(): BookRoadmap | undefined {
    return this.store.getBookRoadmap();
  }

  getVolumePlans(): VolumePlan[] {
    return this.store.getVolumePlans();
  }

  getArcPlans(volumeNumber?: number): ArcPlan[] {
    return this.store.getArcPlans(volumeNumber);
  }

  getActiveIndex(atChapter?: number): ActiveIndexSnapshot {
    return this.activeIndexBuilder.buildActiveIndex(atChapter);
  }

  /**
   * Returns the entity's current (or as-of `atChapter`) temporal snapshot + bounded Wiki page.
   * Expired facts (`valid_to_chapter <= atChapter`) are deterministically filtered out.
   */
  getEntityView(
    entityIdOrName: string,
    atChapter?: number,
  ): EntityTemporalView | undefined {
    const entity = this.store.findEntityByIdOrName(entityIdOrName);
    if (!entity) return undefined;

    const activeFacts = this.store.listTemporalFacts({
      subjectId: entity.id,
      atChapter,
    });
    const wikiPage = this.store.getWikiPage(entity.id);

    return {
      entity,
      activeFacts,
      wikiPage,
    };
  }

  listEntities(filter?: {
    type?: EntityRecord["type"];
    lifecycle?: EntityRecord["lifecycle"];
  }): EntityRecord[] {
    return this.store.listEntities(filter);
  }

  listTemporalFacts(filter?: {
    subjectId?: string;
    predicate?: string;
    atChapter?: number;
    includeHistorical?: boolean;
  }): TemporalFactRecord[] {
    return this.store.listTemporalFacts(filter);
  }

  listForeshadowing(filter?: {
    status?: ForeshadowingRecord["status"];
    priority?: ForeshadowingRecord["priority"];
  }): ForeshadowingRecord[] {
    return this.store.listForeshadowing(filter);
  }

  listTimelineEvents(chapterRange?: [number, number]): TimelineEventRecord[] {
    return this.store.listTimelineEvents(chapterRange);
  }

  getChapter(chapterNumber: number): ChapterRecord | undefined {
    return this.store.getChapter(chapterNumber);
  }

  listChapters(): ChapterRecord[] {
    return this.store.listChapters();
  }

  listChapterDigests(chapterRange?: [number, number]): ChapterDigestRecord[] {
    return this.store.listChapterDigests(chapterRange);
  }

  listArcSummaries(): ArcSummaryRecord[] {
    return this.store.listArcSummaries();
  }

  listVolumeSummaries(): VolumeSummaryRecord[] {
    return this.store.listVolumeSummaries();
  }

  listWikiPages(): WikiPageRecord[] {
    return this.store.listWikiPages();
  }

  getScaleAlerts(): string[] {
    return this.store.getScaleAlerts();
  }

  getPendingDiegeticBridges(): string[] {
    return this.store.getPendingDiegeticBridges();
  }

  getOutlineRegistry() {
    return this.store.getOutlineRegistry();
  }

  getArcReconciliations() {
    return this.store.getArcReconciliations();
  }

  /**
   * Scoped semantic + FTS5 hybrid search across Tier A (default) or Tier B (prose chunks).
   */
  async searchMemory(
    query: string,
    options?: {
      scope?:
        | "all"
        | "chapter_digest"
        | "timeline_event"
        | "foreshadowing"
        | "wiki"
        | "prose_chunk";
      chapterRange?: [number, number];
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<HybridSearchHit[]> {
    const scope = options?.scope ?? "all";
    const tier = scope === "prose_chunk" ? "tier_b" : "tier_a";
    const rawHits = await this.embeddingIndexer.searchHybrid(query, {
      tier,
      chapterRange: options?.chapterRange,
      limit: (options?.limit ?? 6) * 2,
      signal: options?.signal,
    });

    const filtered =
      scope === "all" || scope === "prose_chunk"
        ? rawHits
        : rawHits.filter((h) => h.sourceType === scope);

    return filtered.slice(0, options?.limit ?? 6);
  }

  /**
   * Safely reads a bounded excerpt from a committed chapter with head/window truncation
   * and explicit `[Truncated ...]` markers (Iron Law: never dump unbounded chapter text via tools).
   */
  readChapterExcerpt(
    chapterNumber: number,
    queryOrSection?: string,
    maxChars = this.budgets.toolResultMaxChars,
  ): {
    found: boolean;
    chapterNumber: number;
    title?: string;
    excerpt: string;
    truncated: boolean;
  } {
    const chapter = this.store.getChapter(chapterNumber);
    if (!chapter) {
      return {
        found: false,
        chapterNumber,
        excerpt: `未找到已提交的第 ${chapterNumber} 章原文。`,
        truncated: false,
      };
    }

    const fullText = chapter.content;
    const cap = Math.max(400, maxChars);

    if (queryOrSection && queryOrSection.trim().length > 0) {
      const idx = fullText
        .toLowerCase()
        .indexOf(queryOrSection.trim().toLowerCase());
      if (idx !== -1) {
        const half = Math.floor(cap / 2);
        const start = Math.max(0, idx - half);
        const end = Math.min(fullText.length, idx + half);
        const prefix = start > 0 ? `[Truncated leading ${start} chars]\n` : "";
        const suffix =
          end < fullText.length
            ? `\n[Truncated trailing ${fullText.length - end} chars]`
            : "";
        return {
          found: true,
          chapterNumber,
          title: chapter.title,
          excerpt: `${prefix}${fullText.slice(start, end)}${suffix}`,
          truncated: start > 0 || end < fullText.length,
        };
      }
    }

    if (fullText.length <= cap) {
      return {
        found: true,
        chapterNumber,
        title: chapter.title,
        excerpt: fullText,
        truncated: false,
      };
    }

    // Head-and-tail truncation as specified in the Context Management Paradigm
    const headLen = Math.floor(cap * 0.6);
    const tailLen = cap - headLen;
    const omitted = fullText.length - headLen - tailLen;
    return {
      found: true,
      chapterNumber,
      title: chapter.title,
      excerpt: `${fullText.slice(0, headLen)}\n\n[Truncated ${omitted} chars — pass a narrower queryOrSection to inspect middle paragraphs]\n\n${fullText.slice(fullText.length - tailLen)}`,
      truncated: true,
    };
  }

  /**
   * Detects open/hinted foreshadowing entries that have been untouched for >= gapThreshold chapters.
   */
  detectDormantForeshadowing(
    asOfChapter = this.store.getLatestCommittedChapterNumber(),
    gapThreshold = this.budgets.dormantForeshadowingGapChapters,
  ): DormantForeshadowingAlert[] {
    const activeList = this.store
      .listForeshadowing()
      .filter((f) => f.status === "open" || f.status === "hinted");
    const alerts: DormantForeshadowingAlert[] = [];

    for (const fs of activeList) {
      const lastTouch =
        fs.updates.length > 0
          ? Math.max(...fs.updates.map((u) => u.chapter))
          : fs.plantedChapter;
      const gap = asOfChapter - lastTouch;
      const overdueByWindow =
        fs.expectedPayoffMaxChapter !== undefined &&
        asOfChapter >= fs.expectedPayoffMaxChapter;

      if (gap >= gapThreshold || overdueByWindow) {
        alerts.push({
          foreshadowingId: fs.id,
          title: fs.title,
          plantedChapter: fs.plantedChapter,
          chaptersSinceLastUpdate: gap,
          priority: fs.priority,
          recommendation: overdueByWindow
            ? `已到达预期最大回收章 (${fs.expectedPayoffMaxChapter})，需尽快安排回收或推进`
            : `已连续 ${gap} 章未触及，建议在近期章节安排暗线提示 (mustHint) 或回收`,
        });
      }
    }

    return alerts;
  }

  /**
   * v7.5 (3.3): Retrieves cross-volume main-plot foreshadowing held in cold LongArcVault
   * that are either approaching their payoff window or untouched for >= 50 chapters,
   * so Inter-Volume Genesis and rolling arc outline runs periodically awaken them.
   */
  getLongArcVaultCandidates(
    atChapter = this.store.getLatestCommittedChapterNumber(),
    lookaheadChapters = 30,
    options?: {
      recentlyAwakenedIds?: Set<string>;
    },
  ): ForeshadowingRecord[] {
    const allOpen = this.store
      .listForeshadowing()
      .filter((f) => f.status === "open" || f.status === "hinted");
    const recentlyAwakened = options?.recentlyAwakenedIds ?? new Set<string>();
    const lastTouchOf = (f: ForeshadowingRecord): number =>
      f.updates.length > 0
        ? Math.max(...f.updates.map((u) => u.chapter))
        : f.plantedChapter;

    return allOpen
      .filter((f) => {
        if (f.priority !== "main_plot") return false;
        const lastTouch = lastTouchOf(f);
        const untouchedLong = atChapter - lastTouch >= 40;
        const approachingWindow =
          f.expectedPayoffMinChapter !== undefined &&
          f.expectedPayoffMinChapter <= atChapter + lookaheadChapters;
        return untouchedLong || approachingWindow;
      })
      .sort((a, b) => {
        // 1. Fair rotation: deprioritize hooks already awakened in the immediately preceding volume
        const aRecent = recentlyAwakened.has(a.id) ? 1 : 0;
        const bRecent = recentlyAwakened.has(b.id) ? 1 : 0;
        if (aRecent !== bRecent) return aRecent - bRecent;

        // 2. Prioritize hooks approaching their expected payoff window
        const aDue =
          a.expectedPayoffMinChapter !== undefined &&
          a.expectedPayoffMinChapter <= atChapter + lookaheadChapters
            ? 0
            : 1;
        const bDue =
          b.expectedPayoffMinChapter !== undefined &&
          b.expectedPayoffMinChapter <= atChapter + lookaheadChapters
            ? 0
            : 1;
        if (aDue !== bDue) return aDue - bDue;

        // 3. Oldest lastTouch first (fairly rotates through later-planted hooks too)
        const touchDiff = lastTouchOf(a) - lastTouchOf(b);
        if (touchDiff !== 0) return touchDiff;
        return a.plantedChapter - b.plantedChapter;
      });
  }
}
