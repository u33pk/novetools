import type { ArcPlan, StoryTimeCoordinate, TimeHorizonSpec, VolumePlan } from "../domain/index.js";

export interface TimeBudgetDriftResult {
  drifted: boolean;
  severity: "none" | "warning" | "hard_drift";
  reason: string;
  currentDay: number;
  expectedRange?: [number, number];
  suggestedAction?: "revise_outline" | "diegetic_bridge" | "rewind_and_rewrite";
}

/**
 * Evaluates whether the realized `storyTime` at chapter `currentChapter` has drifted
 * unacceptably far from the VolumePlan / ArcPlan `timeSpanBudget` (either compressing
 * a multi-month/multi-year story into a few days, or blowing past the volume ceiling).
 */
export function evaluateTimeBudgetDrift(options: {
  currentChapter: number;
  storyTime?: StoryTimeCoordinate;
  timeHorizon?: TimeHorizonSpec;
  volumePlan?: VolumePlan;
  arcPlan?: ArcPlan;
  isArcBoundary?: boolean;
}): TimeBudgetDriftResult {
  const currentDay = options.storyTime?.day ?? 1;
  const volBudget = options.volumePlan?.timeSpanBudget;
  const arcBudget = options.arcPlan?.timeSpanBudget;

  if (!volBudget && !arcBudget) {
    return {
      drifted: false,
      severity: "none",
      reason: "当前卷/幕未配置时间预算，跳过漂移校验",
      currentDay,
    };
  }

  // 1. Check Volume ceiling overshoot while chapters remain
  if (volBudget && options.volumePlan) {
    const volEndCh = options.volumePlan.chapterRange[1];
    const remainingVolCh = Math.max(0, volEndCh - options.currentChapter);
    if (
      remainingVolCh >= 2 &&
      currentDay > volBudget.expectedEndDay * 1.25 + 7
    ) {
      return {
        drifted: true,
        severity: "hard_drift",
        reason: `第 ${options.currentChapter} 章故事时间已推进至第 ${currentDay} 天，超出第 ${options.volumePlan.volumeNumber} 卷预算上限（${volBudget.expectedEndDay} 天），且本卷尚余 ${remainingVolCh} 章`,
        currentDay,
        expectedRange: [volBudget.expectedStartDay, volBudget.expectedEndDay],
        suggestedAction: "revise_outline",
      };
    }
  }

  // 2. Check Arc-level compression or overshoot at arc boundary / late arc
  if (arcBudget && options.arcPlan) {
    const [arcStartCh, arcEndCh] = options.arcPlan.chapterRange;
    const arcSpanCh = Math.max(1, arcEndCh - arcStartCh + 1);
    const arcProgress =
      (options.currentChapter - arcStartCh + 1) / arcSpanCh;
    const expectedArcDays = Math.max(
      1,
      arcBudget.expectedEndDay - arcBudget.expectedStartDay,
    );
    const actualArcDays = Math.max(
      0,
      currentDay - arcBudget.expectedStartDay,
    );

    if (
      (options.isArcBoundary || arcProgress >= 0.9) &&
      expectedArcDays >= 14 &&
      actualArcDays < Math.max(3, Math.floor(expectedArcDays * 0.25))
    ) {
      return {
        drifted: true,
        severity: "hard_drift",
        reason: `幕 ${options.arcPlan.arcId} 预算时间跨度为 ${expectedArcDays} 天（${arcBudget.startCalendarLabel} -> ${arcBudget.endCalendarLabel}），但推进至第 ${options.currentChapter} 章仅实际消耗 ${actualArcDays} 天，出现严重时间塌缩`,
        currentDay,
        expectedRange: [arcBudget.expectedStartDay, arcBudget.expectedEndDay],
        suggestedAction: "diegetic_bridge",
      };
    }

    if (
      currentDay > arcBudget.expectedEndDay + Math.max(14, Math.ceil(expectedArcDays * 0.5)) &&
      options.currentChapter < arcEndCh
    ) {
      return {
        drifted: true,
        severity: "hard_drift",
        reason: `幕 ${options.arcPlan.arcId} 在第 ${options.currentChapter} 章已耗时至第 ${currentDay} 天，大幅超出本幕预算终点（第 ${arcBudget.expectedEndDay} 天）`,
        currentDay,
        expectedRange: [arcBudget.expectedStartDay, arcBudget.expectedEndDay],
        suggestedAction: "revise_outline",
      };
    }
  }

  // 3. Check Volume-level severe time compression after 60%+ chapters
  // Use original `plannedExpectedEndDay` when available so `syncVolumeActualEndDay` cannot mask compression.
  if (volBudget && options.volumePlan && options.isArcBoundary) {
    const [vStartCh, vEndCh] = options.volumePlan.chapterRange;
    const vProgress =
      (options.currentChapter - vStartCh + 1) / Math.max(1, vEndCh - vStartCh + 1);
    const referenceVolEndDay =
      options.volumePlan.plannedExpectedEndDay ?? volBudget.expectedEndDay;
    const expectedVolDays = Math.max(
      1,
      referenceVolEndDay - volBudget.expectedStartDay,
    );
    const actualVolDays = Math.max(
      0,
      currentDay - volBudget.expectedStartDay,
    );
    const minRatio = vProgress >= 0.85 ? 0.35 : 0.2;
    if (
      vProgress >= 0.6 &&
      expectedVolDays >= 30 &&
      actualVolDays < Math.max(5, Math.floor(expectedVolDays * minRatio))
    ) {
      return {
        drifted: true,
        severity: "hard_drift",
        reason: `第 ${options.volumePlan.volumeNumber} 卷已推进 ${Math.round(vProgress * 100)}% 篇幅，原定预算跨度 ${expectedVolDays} 天却仅走了 ${actualVolDays} 天（低于最低门槛 ${Math.round(minRatio * 100)}%），急需在下一幕补齐时间跳步或重修时间跨度`,
        currentDay,
        expectedRange: [volBudget.expectedStartDay, referenceVolEndDay],
        suggestedAction: "revise_outline",
      };
    }
  }

  return {
    drifted: false,
    severity: "none",
    reason: "时间进度处于卷/幕预算区间内",
    currentDay,
    expectedRange: arcBudget
      ? [arcBudget.expectedStartDay, arcBudget.expectedEndDay]
      : volBudget
        ? [volBudget.expectedStartDay, volBudget.expectedEndDay]
        : undefined,
  };
}

export interface VolumeTimeSpanScaleCheckResult {
  passed: boolean;
  detail: string;
  plannedSpanDays: number;
  minExpectedSpanDays?: number;
  maxExpectedSpanDays?: number;
}

/**
 * Pure deterministic gate for inter-volume `VolumePlan.timeSpanBudget` scale:
 * Prevents multi-year / multi-century books (e.g. 350-year xianxia) from silently collapsing
 * into 100-day volumes, while respecting geometric early-slow / late-fast phase ramps
 * and exempting hour-scale / short-span stories.
 */
export function evaluateInterVolumeTimeSpanScale(options: {
  volumePlan: VolumePlan;
  timeHorizon?: TimeHorizonSpec;
  phaseEstimatedDays?: number;
  recommendedTimeSpanDays?: number;
  isFinalVolume?: boolean;
}): VolumeTimeSpanScaleCheckResult {
  const budget = options.volumePlan.timeSpanBudget;
  if (!budget) {
    return {
      passed: false,
      detail: `第 ${options.volumePlan.volumeNumber} 卷缺少 timeSpanBudget`,
      plannedSpanDays: 0,
    };
  }
  const plannedSpanDays = Math.max(
    1,
    budget.expectedEndDay - budget.expectedStartDay + 1,
  );
  const horizon = options.timeHorizon;
  if (!horizon || horizon.unit === "hours" || horizon.estimatedTotalDays < 90) {
    return {
      passed: true,
      detail: `本卷跨度 ${plannedSpanDays} 天（短周期/小时级作品不设长程下限）`,
      plannedSpanDays,
    };
  }

  const anchors: number[] = [];
  if (
    typeof options.phaseEstimatedDays === "number" &&
    Number.isFinite(options.phaseEstimatedDays) &&
    options.phaseEstimatedDays > 0
  ) {
    anchors.push(options.phaseEstimatedDays);
  }
  if (
    typeof options.recommendedTimeSpanDays === "number" &&
    Number.isFinite(options.recommendedTimeSpanDays) &&
    options.recommendedTimeSpanDays > 0
  ) {
    anchors.push(options.recommendedTimeSpanDays);
  }
  if (anchors.length === 0) {
    return {
      passed: true,
      detail: `本卷跨度 ${plannedSpanDays} 天（Day ${budget.expectedStartDay}..${budget.expectedEndDay}）`,
      plannedSpanDays,
    };
  }

  // Use the gentler anchor for the floor so geometric early-slow/late-fast roadmaps
  // (e.g., Phase 1=3y, Phase 2=7y, Phase 3=20y, Phase 4=40y) are respected rather than flattened.
  const floorAnchor = Math.min(...anchors);
  const ceilingAnchor = Math.max(...anchors);
  const minExpectedSpanDays =
    floorAnchor >= 60 ? Math.max(30, Math.floor(floorAnchor * 0.35)) : undefined;
  const maxExpectedSpanDays =
    ceilingAnchor >= 60 ? Math.ceil(ceilingAnchor * 2.5) : undefined;

  if (minExpectedSpanDays !== undefined && plannedSpanDays < minExpectedSpanDays) {
    return {
      passed: false,
      detail: `第 ${options.volumePlan.volumeNumber} 卷规划跨度仅 ${plannedSpanDays} 天（Day ${budget.expectedStartDay}..${budget.expectedEndDay}），严重塌缩于全书 ${horizon.totalValue}${horizon.unit} 节奏基准（参考跨度 ${Math.round(floorAnchor)} 天，最低须 >= ${minExpectedSpanDays} 天）`,
      plannedSpanDays,
      minExpectedSpanDays,
      maxExpectedSpanDays,
    };
  }
  if (maxExpectedSpanDays !== undefined && plannedSpanDays > maxExpectedSpanDays) {
    return {
      passed: false,
      detail: `第 ${options.volumePlan.volumeNumber} 卷规划跨度 ${plannedSpanDays} 天（Day ${budget.expectedStartDay}..${budget.expectedEndDay}）过度膨胀（上限 <= ${maxExpectedSpanDays} 天）`,
      plannedSpanDays,
      minExpectedSpanDays,
      maxExpectedSpanDays,
    };
  }
  if (
    options.isFinalVolume &&
    horizon.estimatedTotalDays >= 180 &&
    budget.expectedEndDay < Math.floor(horizon.estimatedTotalDays * 0.75)
  ) {
    return {
      passed: false,
      detail: `终局卷终点仅至 Day ${budget.expectedEndDay}，远未达到全书约定总跨度 ${horizon.estimatedTotalDays} 天的 75%（须 >= Day ${Math.floor(horizon.estimatedTotalDays * 0.75)}）`,
      plannedSpanDays,
      minExpectedSpanDays,
      maxExpectedSpanDays,
    };
  }
  return {
    passed: true,
    detail: `本卷跨度 ${plannedSpanDays} 天（Day ${budget.expectedStartDay}..${budget.expectedEndDay}，对齐参考基准 ${Math.round(floorAnchor)} 天）`,
    plannedSpanDays,
    minExpectedSpanDays,
    maxExpectedSpanDays,
  };
}
