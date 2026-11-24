import type {
  ActiveIndexSnapshot,
  ContextAndPipelineBudgets,
  EntityRecord,
  ForeshadowingRecord,
} from "../domain/index.js";
import { estimateTokens, type NovelSqliteStore } from "../storage/index.js";

const TIER_WEIGHT: Record<EntityRecord["tier"], number> = {
  protagonist: 0,
  major: 1,
  supporting: 2,
  minor: 3,
};

const PRIORITY_WEIGHT: Record<ForeshadowingRecord["priority"], number> = {
  main_plot: 0,
  arc: 1,
  flavor: 2,
};

export class ActiveIndexBuilder {
  constructor(
    private readonly store: NovelSqliteStore,
    private readonly budgets: ContextAndPipelineBudgets,
  ) {}

  /**
   * Builds a strictly bounded ActiveIndexSnapshot (Layer 4, <= budgets.activeIndexMaxTokens).
   * Excludes dormant, resolved, and deceased entities/foreshadowing to keep constant context size at 1000+ chapters.
   */
  buildActiveIndex(atChapter?: number): ActiveIndexSnapshot {
    const latestCh = atChapter ?? this.store.getLatestCommittedChapterNumber();
    const lastChapterRecord =
      latestCh > 0 ? this.store.getChapter(latestCh) : undefined;

    const volumePlans = this.store.getVolumePlans();
    const arcPlans = this.store.getArcPlans();

    const currentVolume =
      lastChapterRecord?.volumeNumber ??
      volumePlans.find(
        (v) =>
          latestCh + 1 >= v.chapterRange[0] &&
          latestCh + 1 <= v.chapterRange[1],
      )?.volumeNumber ??
      1;

    const currentArc =
      arcPlans.find((a) => a.arcId === lastChapterRecord?.arcId) ??
      arcPlans.find(
        (a) =>
          latestCh + 1 >= a.chapterRange[0] &&
          latestCh + 1 <= a.chapterRange[1],
      ) ??
      arcPlans[0];

    const currentArcId = currentArc?.arcId ?? "arc_1";
    const currentArcGoal =
      currentArc?.coreProblem ?? "推进开篇核心矛盾与主线钩子";

    // Protagonist location & current state summary
    const allEntities = this.store.listEntities();
    const protagonist = allEntities.find((e) => e.tier === "protagonist");
    let protagonistLocationId = lastChapterRecord?.exitAnchor.locationId;
    let protagonistStateSummary = "待登场 / 初始状态";

    if (protagonist) {
      const pFacts = this.store.listTemporalFacts({
        subjectId: protagonist.id,
        atChapter: latestCh,
      });
      const locFact = pFacts.find((f) => f.predicate === "located_at");
      if (locFact?.objectEntityId) {
        protagonistLocationId = locFact.objectEntityId;
      } else if (typeof locFact?.value === "string") {
        protagonistLocationId = locFact.value;
      }
      const stateParts = pFacts.map((f) => {
        const valStr = f.objectEntityId
          ? `${f.objectEntityId}(${JSON.stringify(f.value)})`
          : JSON.stringify(f.value);
        return `${f.predicate}=${valStr}`;
      });
      protagonistStateSummary =
        stateParts.length > 0
          ? `${protagonist.canonicalName}: ${stateParts.join(", ")}`
          : `${protagonist.canonicalName}: ${protagonist.briefCard}`;
    }

    // Recent 4 ChapterDigests
    const allDigests = this.store.listChapterDigests([
      Math.max(1, latestCh - 3),
      latestCh,
    ]);

    // Active entities only (Active forgetting: dormant/resolved/deceased are excluded from ActiveIndex)
    const activeCandidates = allEntities
      .filter((e) => e.lifecycle === "active")
      .sort((a, b) => {
        const tierDiff = TIER_WEIGHT[a.tier] - TIER_WEIGHT[b.tier];
        if (tierDiff !== 0) return tierDiff;
        const aInRegion =
          protagonistLocationId && a.homeRegionId === protagonistLocationId
            ? 0
            : 1;
        const bInRegion =
          protagonistLocationId && b.homeRegionId === protagonistLocationId
            ? 0
            : 1;
        if (aInRegion !== bInRegion) return aInRegion - bInRegion;
        return b.lastSeenChapter - a.lastSeenChapter;
      })
      .slice(0, 22);

    // Open / Hinted foreshadowing only
    const openForeshadowing = this.store
      .listForeshadowing()
      .filter((f) => f.status === "open" || f.status === "hinted")
      .sort((a, b) => {
        const prioDiff =
          PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
        if (prioDiff !== 0) return prioDiff;
        return a.plantedChapter - b.plantedChapter;
      })
      .slice(0, 12);

    const scaleAlerts = this.store.getScaleAlerts();

    const snapshot: ActiveIndexSnapshot = {
      asOfChapter: latestCh,
      currentVolume,
      currentArcId,
      currentArcGoal,
      storyTime: lastChapterRecord?.storyTime,
      protagonistLocationId,
      protagonistStateSummary,
      recentDigests: allDigests,
      activeEntities: activeCandidates.map((e) => ({
        id: e.id,
        canonicalName: e.canonicalName,
        type: e.type,
        tier: e.tier,
        briefCard: e.briefCard,
      })),
      activeForeshadowing: openForeshadowing.map((f) => ({
        id: f.id,
        title: f.title,
        priority: f.priority,
        status: f.status,
        plantedChapter: f.plantedChapter,
        plantedSummary: f.plantedSummary,
      })),
      scaleAlerts,
      tokenEstimate: 0,
    };

    // Enforce token cap by trimming lower-priority items if needed
    while (
      estimateTokens(JSON.stringify(snapshot)) >
        this.budgets.activeIndexMaxTokens &&
      (snapshot.activeEntities.length > 5 ||
        snapshot.activeForeshadowing.length > 4)
    ) {
      if (snapshot.activeEntities.length > 8) {
        snapshot.activeEntities.pop();
      } else if (snapshot.activeForeshadowing.length > 4) {
        snapshot.activeForeshadowing.pop();
      } else {
        break;
      }
    }

    snapshot.tokenEstimate = estimateTokens(JSON.stringify(snapshot));
    return snapshot;
  }
}
