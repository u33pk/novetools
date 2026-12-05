import type {
  ActiveIndexSnapshot,
  AftershockDebt,
  ConfirmedRevealRecord,
  ContextAndPipelineBudgets,
  EntityRecord,
  ExpiredTimedRuleAlert,
  ForeshadowingRecord,
  RevealLifecycleStage,
  TimedRuleSpec,
} from "../domain/index.js";
import {
  estimateTokens,
  normalizeCanonicalVitalStatus,
  type NovelSqliteStore,
} from "../storage/index.js";
import { extractStoryMinutes, inferStoryPeriodOrder } from "./verifier.js";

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
    const authorProfileEarly = this.store.getAuthorProfile();
    const bookRoadmapEarly = this.store.getBookRoadmap();
    const targetTotalChapters = authorProfileEarly?.targetTotalChapters ?? 1000;

    const exactVolumePlan = volumePlans.find(
      (v) => targetCh >= v.chapterRange[0] && targetCh <= v.chapterRange[1],
    );
    const highestPlannedVolEnd = volumePlans.reduce(
      (max, v) => Math.max(max, v.chapterRange[1]),
      0,
    );
    const crossesVolumeBoundary =
      !exactVolumePlan &&
      volumePlans.length > 0 &&
      targetCh > highestPlannedVolEnd &&
      targetCh <= targetTotalChapters;
    const completedVolumeNumber = crossesVolumeBoundary
      ? volumePlans[volumePlans.length - 1]?.volumeNumber
      : undefined;
    const completedVolumeReport = completedVolumeNumber !== undefined
      ? this.store
          .getVolumeReconciliations()
          .find((report) => report.volumeNumber === completedVolumeNumber)
      : undefined;
    const needsVolumeReconciliation =
      crossesVolumeBoundary && completedVolumeReport?.status !== "reconciled";
    const needsNextVolumeGenesis =
      crossesVolumeBoundary && !needsVolumeReconciliation;

    const matchedVolumePlan =
      exactVolumePlan ??
      volumePlans.find((v) => v.volumeNumber === lastChapterRecord?.volumeNumber) ??
      volumePlans[volumePlans.length - 1];

    const currentVolume =
      matchedVolumePlan?.volumeNumber ??
      lastChapterRecord?.volumeNumber ??
      1;

    // Resolve currentArc strictly by targetCh range FIRST.
    // v8 fix: Do NOT silently fall back to the last finished arc pretending 0 chapters remain;
    // emit explicit `needsArcPlanning` signal so the pipeline launches ArcPlanner.
    const exactArc = arcPlans.find(
      (a) => targetCh >= a.chapterRange[0] && targetCh <= a.chapterRange[1],
    );
    const volumeArcs = arcPlans.filter((a) => a.volumeNumber === currentVolume);
    const highestVolumeArcEnd = volumeArcs.reduce(
      (max, a) => Math.max(max, a.chapterRange[1]),
      0,
    );
    // v8 fix: Trigger rolling ArcPlanner both when targetCh has no ArcPlan yet AND when Genesis
    // pre-sketched a future ArcPlan (e.g. Arc 3..5) that has not yet been canon-refreshed & dry-run.
    const targetOutlineCardExists = Boolean(
      this.store.getOutlineChapterCard(targetCh),
    );
    const needsArcPlanning =
      !needsNextVolumeGenesis &&
      matchedVolumePlan !== undefined &&
      targetCh <= matchedVolumePlan.chapterRange[1] &&
      ((!exactArc && targetCh > highestVolumeArcEnd) ||
        (exactArc !== undefined && !targetOutlineCardExists));

    let currentArc =
      exactArc ??
      arcPlans.find(
        (a) =>
          a.arcId === lastChapterRecord?.arcId &&
          targetCh <= a.chapterRange[1],
      ) ??
      arcPlans.find((a) => a.chapterRange[0] >= targetCh) ??
      arcPlans[arcPlans.length - 1];

    // Check which requiredDeltas in currentArc have ACTUALLY been observed & verified in Canon.
    // v8 fix: NEVER count unverified `brief.plannedDeltas` as completed!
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
      }

      // If all requiredDeltas of currentArc are genuinely observed and there is a next arc, advance early
      const reqDeltas = currentArc.requiredDeltas ?? [];
      if (
        !needsArcPlanning &&
        !needsNextVolumeGenesis &&
        reqDeltas.length > 0 &&
        reqDeltas.every((d) => completedDeltaIds.has(d.id))
      ) {
        const nextArc = arcPlans.find(
          (a) =>
            a.volumeNumber === currentVolume &&
            a.chapterRange[0] > currentArc!.chapterRange[0] &&
            targetCh >= a.chapterRange[0] &&
            targetCh <= a.chapterRange[1],
        );
        if (nextArc) {
          currentArc = nextArc;
          completedDeltaIds.clear();
        }
      }
    }

    // Collect unfulfilled carryoverDeltas from the most recent reconciled arc (if any)
    const reconciliations = this.store.getArcReconciliations();
    const latestReconciliation = reconciliations[reconciliations.length - 1];
    const carryoverDeltas = (latestReconciliation?.carryoverDeltas ?? []).filter(
      (d) => !completedDeltaIds.has(d.id),
    );

    const activePhase = (bookRoadmapEarly?.phases ?? []).find(
      (p) =>
        targetCh >= p.estimatedChapterSpan[0] &&
        targetCh <= p.estimatedChapterSpan[1],
    );
    const activePhaseSummary = activePhase
      ? `阶段${activePhase.phaseIndex}《${activePhase.title}》[${activePhase.estimatedChapterSpan[0]}..${activePhase.estimatedChapterSpan[1]}章]：${activePhase.thematicGoal}（尺度约束：${activePhase.scaleLimitNote}）`
      : undefined;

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

    const authorProfile = this.store.getAuthorProfile();
    const bookRoadmap = this.store.getBookRoadmap();
    const horizon = authorProfile?.timeHorizon ?? bookRoadmap?.timeHorizon;
    const arcTimeBudget = currentArc?.timeSpanBudget;
    const volTimeBudget = matchedVolumePlan?.timeSpanBudget;
    const currentDay = lastChapterRecord?.storyTime?.day ?? 1;
    const timeBudgetParts: string[] = [];
    if (horizon) {
      timeBudgetParts.push(
        `全书跨度=${horizon.totalValue}${horizon.unit}(约${horizon.estimatedTotalDays}天, 起点:${horizon.startCalendarLabel})`,
      );
    }
    if (volTimeBudget) {
      timeBudgetParts.push(
        `本卷时间=[Day ${volTimeBudget.expectedStartDay}..${volTimeBudget.expectedEndDay} / ${volTimeBudget.startCalendarLabel}->${volTimeBudget.endCalendarLabel}]`,
      );
    }
    if (arcTimeBudget) {
      timeBudgetParts.push(
        `本幕时间=[Day ${arcTimeBudget.expectedStartDay}..${arcTimeBudget.expectedEndDay} / ${arcTimeBudget.startCalendarLabel}->${arcTimeBudget.endCalendarLabel}]`,
      );
    }
    timeBudgetParts.push(
      `当前故事日历=第${currentDay}天${lastChapterRecord?.storyTime?.calendarHint ? `(${lastChapterRecord.storyTime.calendarHint})` : ""}`,
    );
    const timeBudgetText = timeBudgetParts.join(" | ");

    const remainingDeltas = (currentArc?.requiredDeltas ?? []).filter(
      (d) => !completedDeltaIds.has(d.id),
    );

    // Protagonist(s) location & current state summary (include ALL protagonists, e.g. dual leads)
    const allEntities = this.store.listEntities();
    const protagonists = allEntities.filter(
      (e) => e.tier === "protagonist" && e.lifecycle === "active",
    );
    const primaryProtagonist = protagonists[0] ?? allEntities.find((e) => e.tier === "protagonist");
    let protagonistLocationId = lastChapterRecord?.exitAnchor.locationId;
    let protagonistStateSummary = "待登场 / 初始状态";

    if (protagonists.length > 0) {
      const summaries: string[] = [];
      for (const p of protagonists.slice(0, 3)) {
        const pFacts = this.store.listTemporalFacts({
          subjectId: p.id,
          atChapter: latestCh,
        });
        if (p.id === primaryProtagonist?.id) {
          const locFact = pFacts.find((f) => f.predicate === "located_at");
          if (locFact?.objectEntityId) {
            protagonistLocationId = locFact.objectEntityId;
          } else if (typeof locFact?.value === "string") {
            protagonistLocationId = locFact.value;
          }
        }
        const stateParts = pFacts.slice(0, 6).map((f) => {
          const valStr = f.objectEntityId
            ? `${f.objectEntityId}(${JSON.stringify(f.value)})`
            : JSON.stringify(f.value);
          return `${f.predicate}=${valStr}`;
        });
        summaries.push(
          stateParts.length > 0
            ? `${p.canonicalName}: ${stateParts.join(", ")}`
            : `${p.canonicalName}: ${p.briefCard.slice(0, 60)}`,
        );
      }
      protagonistStateSummary = summaries.join(" || ");
    }

    // Recent 4 ChapterDigests + last 6 chapters resolvedProblems blacklist (deduped & capped)
    const recentSixDigests =
      latestCh > 0
        ? this.store.listChapterDigests([Math.max(1, latestCh - 5), latestCh])
        : [];
    const allDigests = recentSixDigests.slice(-4);
    const seenResolvedNorm = new Set<string>();
    const recentResolvedProblems: string[] = [];
    for (const d of recentSixDigests) {
      for (const p of d.resolvedProblems ?? []) {
        const clean = p.trim();
        if (!clean) continue;
        const normKey = clean.slice(0, 14);
        if (seenResolvedNorm.has(normKey)) continue;
        seenResolvedNorm.add(normKey);
        recentResolvedProblems.push(`[Ch.${d.chapterNumber}已解决] ${clean.slice(0, 48)}`);
      }
    }
    const cappedResolvedProblems = recentResolvedProblems.slice(-6);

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
      .slice(0, 28);

    const allForeshadowing = this.store.listForeshadowing();

    // Reconstruct foreshadowing status strictly as-of latestCh (supports accurate time-travel snapshots)
    const inferStatusAsOf = (f: ForeshadowingRecord): ForeshadowingRecord["status"] => {
      const upsAsOf = f.updates.filter((u) => u.chapter <= latestCh);
      if (upsAsOf.length > 0) {
        return upsAsOf[upsAsOf.length - 1]!.statusAfter;
      }
      if (f.updates.length === 0) return f.status;
      return "open";
    };

    // v7.5 (3.3): Two-tier foreshadowing ledger:
    // - LongArcVault (cold ledger): main_plot threads whose payoff window is > 15 chapters away AND not touched in last 10 chapters
    // - ActiveArcForeshadowing (hot ledger): current-arc / imminent / recently touched threads (max 10)
    const allOpenOrHinted = allForeshadowing.filter((f) => {
      if (f.plantedChapter > latestCh) return false;
      const st = inferStatusAsOf(f);
      return st === "open" || st === "hinted";
    });
    const isColdLongArc = (f: ForeshadowingRecord): boolean => {
      if (f.priority !== "main_plot") return false;
      const minPayoff = f.expectedPayoffMinChapter;
      if (minPayoff === undefined || minPayoff <= targetCh + 15) return false;
      const lastTouchCh =
        f.updates.length > 0
          ? f.updates[f.updates.length - 1]!.chapter
          : f.plantedChapter;
      return targetCh - lastTouchCh > 10;
    };
    const longArcVaultItems = allOpenOrHinted.filter(isColdLongArc);
    const openForeshadowing = allOpenOrHinted
      .filter((f) => !isColdLongArc(f))
      .sort((a, b) => {
        const prioDiff =
          PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
        if (prioDiff !== 0) return prioDiff;
        return a.plantedChapter - b.plantedChapter;
      })
      .slice(0, 10);

    // Book-wide confirmed reveals blacklist (prevents replaying already-adjudicated reveals)
    const inferRevealStage = (f: ForeshadowingRecord): RevealLifecycleStage => {
      if (latestCh <= 0) return "seeded";
      const upsAsOf = f.updates.filter((u) => u.chapter <= latestCh);
      const latestUp = upsAsOf.slice(-1)[0];
      if (latestUp?.revealStageAfter) return latestUp.revealStageAfter;
      const statusAsOf = inferStatusAsOf(f);
      if (statusAsOf === "paid_off") return "confirmed";
      if (
        latestUp &&
        /揭穿|证实|坐实|公审|曝光|拆穿|定罪|铁证|兑现|撕开/.test(latestUp.note)
      ) {
        return "confirmed";
      }
      if (statusAsOf === "hinted" && upsAsOf.length > 0) return "noticed";
      return "seeded";
    };

    const confirmedReveals: ConfirmedRevealRecord[] = [];
    if (latestCh > 0) {
      for (const f of allForeshadowing) {
        if (f.plantedChapter > latestCh) continue;
        const statusAsOf = inferStatusAsOf(f);
        if (statusAsOf === "abandoned") continue;
        const stage = inferRevealStage(f);
        if (
          stage === "confirmed" ||
          stage === "acted_upon" ||
          stage === "metabolized"
        ) {
          const relevantUpdates = f.updates.filter((u) => u.chapter <= latestCh);
          const confirmCh =
            relevantUpdates.length > 0
              ? relevantUpdates[relevantUpdates.length - 1]!.chapter
              : f.plantedChapter;
          if (confirmCh <= 0 || confirmCh > latestCh) continue;
          confirmedReveals.push({
            id: f.id,
            title: f.title,
            confirmedChapter: confirmCh,
            stage,
            semanticSummary: (
              relevantUpdates[relevantUpdates.length - 1]?.note ||
              f.underlyingTruth ||
              f.plantedSummary
            ).slice(0, 72),
          });
        }
      }
    }
    confirmedReveals.sort((a, b) => b.confirmedChapter - a.confirmedChapter);

    // Derive pending Scene-Sequel AftershockDebts: prefer structured `ev.shockType`, fallback to weight>=3
    const pendingAftershockDebts: AftershockDebt[] = [];
    if (latestCh > 0) {
      const lookbackStart = Math.max(1, latestCh - 2);
      const recentMajorEvents = this.store
        .listTimelineEvents([lookbackStart, latestCh])
        .filter((ev) =>
          ev.shockType !== undefined
            ? ev.shockType !== "none"
            : ev.weight >= 3,
        );

      const metabolizedIds = new Set<string>();
      const aftershockChapters = new Set<number>();
      for (let ch = lookbackStart; ch <= latestCh; ch++) {
        const committedRun = this.store
          .listChapterRuns(ch)
          .find((r) => r.stage === "COMMITTED");
        for (const mid of committedRun?.memoryProposal?.metabolizedAftershockIds ?? []) {
          metabolizedIds.add(mid);
        }
        const goal = committedRun?.brief?.chapterTarget.primaryExperienceGoal;
        const hasAftershockScene =
          goal === "process_aftershock" ||
          goal === "farewell" ||
          committedRun?.brief?.beats.scenes.some(
            (s) => s.primaryExperienceGoal === "process_aftershock",
          );
        if (hasAftershockScene) {
          aftershockChapters.add(ch);
        }
      }

      for (const ev of recentMajorEvents) {
        const debtId = `aftershock_${ev.id}`;
        if (metabolizedIds.has(debtId)) continue;
        const alreadyDigestedLater = Array.from(aftershockChapters).some(
          (c) => c > ev.chapter,
        );
        if (alreadyDigestedLater) continue;
        pendingAftershockDebts.push({
          id: debtId,
          triggerChapter: ev.chapter,
          triggerSummary: ev.summary.slice(0, 72),
          affectedEntityIds: ev.participantIds.slice(0, 5),
          dueByChapter: ev.chapter + 2,
          status: "pending",
        });
      }
    }

    // Count consecutive high-intensity chapters immediately preceding targetCh
    let consecutiveHighIntensityCount = 0;
    for (let ch = latestCh; ch >= Math.max(1, latestCh - 4); ch--) {
      const committedRun = this.store
        .listChapterRuns(ch)
        .find((r) => r.stage === "COMMITTED");
      const intensity = committedRun?.brief?.emotionTarget?.intensity ?? 0;
      const pacingRole = committedRun?.brief?.chapterTarget.pacingRole;
      const goal = committedRun?.brief?.chapterTarget.primaryExperienceGoal;
      const isSequelOrBreather =
        goal === "process_aftershock" ||
        goal === "slice_of_life" ||
        goal === "farewell" ||
        pacingRole === "daily_breather" ||
        pacingRole === "aftermath";
      if (!isSequelOrBreather && (intensity >= 4 || pacingRole === "climax_cluster")) {
        consecutiveHighIntensityCount += 1;
      } else {
        break;
      }
    }

    // Derive data-driven expired timed-rule alerts (strictly configured via ConstitutionRecord.timedRules),
    // plus active physical isolation groups, deceased/eliminated roster, and `part_of` hierarchy topology digest.
    const expiredTimedRuleAlerts: ExpiredTimedRuleAlert[] = [];
    const deceasedOrEliminatedEntities: NonNullable<
      ActiveIndexSnapshot["deceasedOrEliminatedEntities"]
    > = [];
    const isolatedGroupBuckets = new Map<
      string,
      {
        groupId: string;
        barrier: string;
        memberEntityIds: string[];
        memberNames: string[];
        sinceChapter: number;
      }
    >();

    const constitution = this.store.getConstitution();
    const effectiveTimedRules: TimedRuleSpec[] = [
      ...(constitution?.timedRules ?? []),
    ];
    // Legacy compatibility fallback ONLY when an older IDB explicitly mentions a timed corpse-protection law without structured timedRules
    if (
      effectiveTimedRules.length === 0 &&
      (constitution?.worldLaws ?? []).some((law) =>
        /尸体保护期|保护期.{0,12}(?:小时|分钟)|(?:1|一)\s*小时.{0,8}保护/.test(law),
      )
    ) {
      effectiveTimedRules.push({
        id: "legacy_corpse_protection",
        ruleName: "1小时尸体保护期",
        triggerPredicate: "exists_status",
        triggerValues: ["dead", "eliminated"],
        durationMinutes: 60,
        expiryConsequenceNote:
          "【{{entityName}}】已于第 {{triggerChapter}} 章（{{triggerTime}}）阵亡/出局，距今{{elapsedDesc}}——其 1 小时尸体保护期早已届满失效（按世界规则已结束保护/回收出局），严禁再写保护期倒计时或遗体滞留！",
      });
    }

    const entitiesById = new Map(allEntities.map((e) => [e.id, e]));
    const hierarchyChildrenByParent = new Map<string, string[]>();

    for (const ent of allEntities) {
      const facts = this.store.listTemporalFacts({
        subjectId: ent.id,
        atChapter: latestCh,
      });

      // Collect `part_of` hierarchical topology links (strictly genre-agnostic: alliance -> main polity -> sub-region/branch)
      if (ent.lifecycle === "active") {
        for (const f of facts) {
          if (f.predicate !== "part_of" || f.validToChapter !== null) continue;
          const parentId =
            f.objectEntityId ??
            (typeof f.value === "string" ? f.value.trim() : "");
          if (!parentId || parentId === ent.id) continue;
          const children = hierarchyChildrenByParent.get(parentId) ?? [];
          if (!children.includes(ent.canonicalName)) {
            children.push(ent.canonicalName);
            hierarchyChildrenByParent.set(parentId, children);
          }
        }
      }

      if (ent.type === "character") {
        const statusFact = facts.find((f) => f.predicate === "exists_status");
        const normVital = normalizeCanonicalVitalStatus(statusFact?.value);
        const isDead =
          ent.lifecycle === "deceased" ||
          normVital === "dead" ||
          normVital === "eliminated";

        if (isDead) {
          const sinceCh =
            statusFact?.validFromChapter ?? ent.lastSeenChapter ?? latestCh;
          deceasedOrEliminatedEntities.push({
            id: ent.id,
            canonicalName: ent.canonicalName,
            status: normVital ?? "deceased",
            sinceChapter: sinceCh,
          });
        } else {
          // Track active physical isolation groups only for surviving/active characters
          const isoFact = facts.find((f) => f.predicate === "isolated_group");
          if (isoFact && isoFact.validToChapter === null) {
            let groupId = "";
            let barrier = "物理阻隔失联";
            if (typeof isoFact.value === "string") {
              groupId = isoFact.value.trim();
              barrier = isoFact.provenance.evidenceQuote.slice(0, 48) || groupId;
            } else if (
              isoFact.value &&
              typeof isoFact.value === "object" &&
              !Array.isArray(isoFact.value)
            ) {
              const obj = isoFact.value as Record<string, unknown>;
              groupId = String(obj.groupId ?? obj.group ?? obj.zone ?? "").trim();
              barrier = String(
                obj.barrier ?? obj.reason ?? isoFact.provenance.evidenceQuote ?? groupId,
              ).slice(0, 60);
            }
            if (groupId) {
              const bucket = isolatedGroupBuckets.get(groupId) ?? {
                groupId,
                barrier,
                memberEntityIds: [],
                memberNames: [],
                sinceChapter: isoFact.validFromChapter,
              };
              if (!bucket.memberEntityIds.includes(ent.id)) {
                bucket.memberEntityIds.push(ent.id);
                bucket.memberNames.push(ent.canonicalName);
              }
              bucket.sinceChapter = Math.min(
                bucket.sinceChapter,
                isoFact.validFromChapter,
              );
              isolatedGroupBuckets.set(groupId, bucket);
            }
          }
        }
      }

      // Evaluate data-driven TimedRuleSpecs against this entity's active facts
      if (
        latestCh > 0 &&
        lastChapterRecord?.storyTime &&
        effectiveTimedRules.length > 0
      ) {
        const curDay = lastChapterRecord.storyTime.day;
        const curMin = extractStoryMinutes(lastChapterRecord.storyTime);
        const curPeriod = inferStoryPeriodOrder(lastChapterRecord.storyTime);

        for (const rule of effectiveTimedRules) {
          const matchedFact = facts.find((f) => {
            if (f.predicate !== rule.triggerPredicate) return false;
            if (!rule.triggerValues || rule.triggerValues.length === 0) {
              return true;
            }
            const allowed = new Set(
              rule.triggerValues.map((v) => v.trim().toLowerCase()),
            );
            if (f.predicate === "exists_status") {
              const nv = normalizeCanonicalVitalStatus(f.value);
              return nv !== undefined && allowed.has(nv);
            }
            const rawStr =
              typeof f.value === "string"
                ? f.value.trim().toLowerCase()
                : JSON.stringify(f.value).toLowerCase();
            return allowed.has(rawStr);
          });
          if (!matchedFact) continue;

          const triggerCh = matchedFact.validFromChapter;
          if (triggerCh <= 0 || triggerCh > latestCh) continue;
          const triggerChapterRec = this.store.getChapter(triggerCh);
          if (!triggerChapterRec?.storyTime) continue;

          const triggerDay = triggerChapterRec.storyTime.day;
          const triggerMin = extractStoryMinutes(triggerChapterRec.storyTime);
          const triggerPeriod = inferStoryPeriodOrder(triggerChapterRec.storyTime);
          const dayDiff = curDay - triggerDay;
          let elapsedMinutesEstimate: number;
          if (dayDiff > 0) {
            elapsedMinutesEstimate =
              curMin !== undefined && triggerMin !== undefined
                ? dayDiff * 1440 + (curMin - triggerMin)
                : dayDiff * 1440;
          } else if (curMin !== undefined && triggerMin !== undefined) {
            elapsedMinutesEstimate = curMin - triggerMin;
          } else {
            elapsedMinutesEstimate = Math.max(0, (curPeriod - triggerPeriod) * 120);
          }

          if (elapsedMinutesEstimate >= rule.durationMinutes) {
            const elapsedDesc =
              dayDiff >= 1
                ? `已过去至少 ${dayDiff} 天（超出规则时限 ${rule.durationMinutes} 分钟）`
                : `已过去约 ${elapsedMinutesEstimate} 分钟（已满规则时限 ${rule.durationMinutes} 分钟）`;
            const triggerTimeLabel =
              triggerChapterRec.storyTime.label || `第${triggerDay}天`;
            const templateText =
              rule.expiryConsequenceNote?.trim() ||
              `【{{entityName}}】在第 {{triggerChapter}} 章（{{triggerTime}}）触发的定时规则「${rule.ruleName}」距今{{elapsedDesc}}，早已届满失效，严禁再按未过期状态描写！`;
            const renderedAlert = templateText
              .replace(/\{\{entityName\}\}/g, ent.canonicalName)
              .replace(/\{\{triggerChapter\}\}/g, String(triggerCh))
              .replace(/\{\{triggerTime\}\}/g, triggerTimeLabel)
              .replace(/\{\{elapsedDesc\}\}/g, elapsedDesc);

            expiredTimedRuleAlerts.push({
              ruleId: rule.id,
              ruleName: rule.ruleName,
              entityId: ent.id,
              entityName: ent.canonicalName,
              deathChapter: triggerCh,
              deathStoryTimeLabel: triggerTimeLabel,
              alertText: renderedAlert,
            });
          }
        }
      }
    }

    const hierarchyDigest: string[] = [];
    for (const [parentId, children] of hierarchyChildrenByParent.entries()) {
      const parentEnt = entitiesById.get(parentId);
      const parentLabel = parentEnt
        ? `${parentEnt.canonicalName}[${parentEnt.id}]`
        : parentId;
      hierarchyDigest.push(
        `${parentLabel} <- 下辖/依附(${children.length}): ${children.slice(0, 6).join("、")}${children.length > 6 ? " 等" : ""}`,
      );
      if (hierarchyDigest.length >= 10) break;
    }

    const isolatedGroups = Array.from(isolatedGroupBuckets.values());
    const scaleAlerts = this.store.getScaleAlerts();

    const snapshot: ActiveIndexSnapshot = {
      asOfChapter: latestCh,
      currentVolume,
      currentArcId,
      currentArcGoal,
      volumeProgressText,
      arcProgressText,
      timeBudgetText,
      completedDeltaIds: Array.from(completedDeltaIds),
      remainingDeltas,
      recentResolvedProblems: cappedResolvedProblems,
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
        status: inferStatusAsOf(f),
        revealStage: inferRevealStage(f),
        plantedChapter: f.plantedChapter,
        plantedSummary: f.isMisdirection
          ? `${f.plantedSummary} [表面误导线索${f.underlyingTruth ? `·后台真实底牌: ${f.underlyingTruth}` : ""}]`
          : f.plantedSummary,
      })),
      confirmedReveals: confirmedReveals.slice(0, 10),
      pendingAftershockDebts: pendingAftershockDebts.slice(0, 4),
      consecutiveHighIntensityCount,
      expiredTimedRuleAlerts: expiredTimedRuleAlerts.slice(0, 6),
      ...(isolatedGroups.length > 0 ? { isolatedGroups } : {}),
      ...(deceasedOrEliminatedEntities.length > 0
        ? { deceasedOrEliminatedEntities: deceasedOrEliminatedEntities.slice(0, 12) }
        : {}),
      ...(hierarchyDigest.length > 0
        ? { hierarchyDigest }
        : {}),
      ...(longArcVaultItems.length > 0
        ? { longArcVaultCount: longArcVaultItems.length }
        : {}),
      ...(needsArcPlanning ? { needsArcPlanning: true } : {}),
      ...(needsVolumeReconciliation ? { needsVolumeReconciliation: true } : {}),
      ...(needsNextVolumeGenesis ? { needsNextVolumeGenesis: true } : {}),
      ...(carryoverDeltas.length > 0 ? { carryoverDeltas } : {}),
      ...(activePhaseSummary ? { activePhaseSummary } : {}),
      scaleAlerts,
      tokenEstimate: 0,
    };

    // Enforce hard token cap by progressively trimming lower-priority sections until <= activeIndexMaxTokens
    const maxTokens = this.budgets.activeIndexMaxTokens;
    let guardSteps = 0;
    while (estimateTokens(JSON.stringify(snapshot)) > maxTokens && guardSteps < 40) {
      guardSteps += 1;
      if (snapshot.activeEntities.length > 8) {
        snapshot.activeEntities.pop();
      } else if (snapshot.activeForeshadowing.length > 4) {
        snapshot.activeForeshadowing.pop();
      } else if ((snapshot.recentResolvedProblems?.length ?? 0) > 3) {
        snapshot.recentResolvedProblems!.shift();
      } else if (snapshot.recentDigests.length > 2) {
        snapshot.recentDigests.shift();
      } else if ((snapshot.remainingDeltas?.length ?? 0) > 4) {
        snapshot.remainingDeltas!.pop();
      } else if (snapshot.activeEntities.some((e) => e.briefCard.length > 48)) {
        for (const e of snapshot.activeEntities) {
          if (e.briefCard.length > 48) {
            e.briefCard = `${e.briefCard.slice(0, 45)}…`;
          }
        }
      } else if (snapshot.activeForeshadowing.some((f) => f.plantedSummary.length > 60)) {
        for (const f of snapshot.activeForeshadowing) {
          if (f.plantedSummary.length > 60) {
            f.plantedSummary = `${f.plantedSummary.slice(0, 57)}…`;
          }
        }
      } else if (snapshot.recentDigests.length > 1) {
        snapshot.recentDigests.shift();
      } else {
        break;
      }
    }

    snapshot.tokenEstimate = estimateTokens(JSON.stringify(snapshot));
    return snapshot;
  }
}
