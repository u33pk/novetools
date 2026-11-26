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

const TYPE_WEIGHT: Record<EntityRecord["type"], number> = {
  character: 0,
  location: 1,
  faction: 2,
  concept: 3,
  artifact: 4,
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
    const targetCh = latestCh + 1;

    const matchedVolumePlan =
      volumePlans.find(
        (v) =>
          targetCh >= v.chapterRange[0] &&
          targetCh <= v.chapterRange[1],
      ) ??
      volumePlans.find((v) => v.volumeNumber === lastChapterRecord?.volumeNumber) ??
      volumePlans[volumePlans.length - 1];

    const currentVolume =
      matchedVolumePlan?.volumeNumber ??
      lastChapterRecord?.volumeNumber ??
      1;

    // Resolve currentArc by targetCh range FIRST so crossing an arc boundary (e.g. Ch.20 -> Ch.21) never locks into lastChapterRecord.arcId
    let currentArc =
      arcPlans.find(
        (a) =>
          targetCh >= a.chapterRange[0] &&
          targetCh <= a.chapterRange[1],
      ) ??
      arcPlans.find(
        (a) =>
          a.arcId === lastChapterRecord?.arcId &&
          targetCh <= a.chapterRange[1],
      ) ??
      arcPlans.find((a) => a.chapterRange[0] >= targetCh) ??
      arcPlans[arcPlans.length - 1];

    // Check which requiredDeltas in currentArc have already been completed
    const completedDeltaIds = new Set<string>();
    if (currentArc) {
      const arcStart = currentArc.chapterRange[0];
      for (let ch = arcStart; ch <= latestCh; ch++) {
        const chRun = this.store
          .listChapterRuns(ch)
          .find((r) => r.stage === "COMMITTED");
        for (const obs of chRun?.memoryProposal?.observedDeltas ?? []) {
          if (obs.plannedDeltaId) {
            completedDeltaIds.add(obs.plannedDeltaId);
          }
        }
        for (const pd of chRun?.brief?.plannedDeltas ?? []) {
          if (pd.id) {
            completedDeltaIds.add(pd.id);
          }
        }
      }

      // If all requiredDeltas of currentArc are already completed and there is a next arc, advance early
      const reqDeltas = currentArc.requiredDeltas ?? [];
      if (
        reqDeltas.length > 0 &&
        reqDeltas.every((d) => completedDeltaIds.has(d.id))
      ) {
        const nextArc = arcPlans.find(
          (a) => a.chapterRange[0] > currentArc!.chapterRange[0],
        );
        if (nextArc) {
          currentArc = nextArc;
          completedDeltaIds.clear();
        }
      }
    }

    const currentArcId = currentArc?.arcId ?? "arc_1";
    const currentArcGoal =
      currentArc?.coreProblem ?? "推进开篇核心矛盾与主线钩子";

    const volRange = matchedVolumePlan?.chapterRange ?? [1, 100];
    const volSpan = Math.max(1, volRange[1] - volRange[0] + 1);
    const volDone = Math.max(0, Math.min(volSpan, latestCh - volRange[0] + 1));
    const volumeProgressText = `第 ${currentVolume} 卷${matchedVolumePlan?.title ? `《${matchedVolumePlan.title}》` : ""} [${volRange[0]}..${volRange[1]}章]：已完成 ${volDone}/${volSpan} 章 (${Math.round((volDone / volSpan) * 100)}%)`;

    const arcRange = currentArc?.chapterRange ?? [1, 10];
    const arcSpan = Math.max(1, arcRange[1] - arcRange[0] + 1);
    const arcStep = Math.max(1, Math.min(arcSpan, targetCh - arcRange[0] + 1));
    const arcRemaining = Math.max(0, arcRange[1] - targetCh);
    const arcProgressText = `当前幕 ${currentArcId}${currentArc?.title ? `《${currentArc.title}》` : ""} [${arcRange[0]}..${arcRange[1]}章]：即将撰写本幕第 ${arcStep}/${arcSpan} 章（距出幕收束还剩 ${arcRemaining} 章 | 出幕目标：${currentArc?.exitGoal ?? "完成阶段转折"}）`;

    const remainingDeltas = (currentArc?.requiredDeltas ?? []).filter(
      (d) => !completedDeltaIds.has(d.id),
    );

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

    // Recent 4 ChapterDigests + last 6 chapters resolvedProblems blacklist
    const recentSixDigests =
      latestCh > 0
        ? this.store.listChapterDigests([Math.max(1, latestCh - 5), latestCh])
        : [];
    const allDigests = recentSixDigests.slice(-4);
    const recentResolvedProblems = Array.from(
      new Set(
        recentSixDigests.flatMap((d) =>
          (d.resolvedProblems ?? []).map((p) => `[Ch.${d.chapterNumber}已解决] ${p}`),
        ),
      ),
    ).slice(-10);

    // Active entities only (Active forgetting: dormant/resolved/deceased are excluded; deprioritize disposable artifacts)
    const activeCandidates = allEntities
      .filter((e) => e.lifecycle === "active")
      .sort((a, b) => {
        const typeDiff =
          (TYPE_WEIGHT[a.type] ?? 3) - (TYPE_WEIGHT[b.type] ?? 3);
        if (typeDiff !== 0 && (a.type === "artifact" || b.type === "artifact")) {
          return typeDiff;
        }
        const tierDiff = TIER_WEIGHT[a.tier] - TIER_WEIGHT[b.tier];
        if (tierDiff !== 0) return tierDiff;
        if (typeDiff !== 0) return typeDiff;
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
      volumeProgressText,
      arcProgressText,
      completedDeltaIds: Array.from(completedDeltaIds),
      remainingDeltas,
      recentResolvedProblems,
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
