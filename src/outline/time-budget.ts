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
  if (volBudget && options.volumePlan && options.isArcBoundary) {
    const [vStartCh, vEndCh] = options.volumePlan.chapterRange;
    const vProgress =
      (options.currentChapter - vStartCh + 1) / Math.max(1, vEndCh - vStartCh + 1);
    const expectedVolDays = Math.max(
      1,
      volBudget.expectedEndDay - volBudget.expectedStartDay,
    );
    const actualVolDays = Math.max(
      0,
      currentDay - volBudget.expectedStartDay,
    );
    if (
      vProgress >= 0.6 &&
      expectedVolDays >= 30 &&
      actualVolDays < Math.max(5, Math.floor(expectedVolDays * 0.18))
    ) {
      return {
        drifted: true,
        severity: "hard_drift",
        reason: `第 ${options.volumePlan.volumeNumber} 卷已推进 ${Math.round(vProgress * 100)}% 篇幅，预算跨度 ${expectedVolDays} 天却仅走了 ${actualVolDays} 天，急需在下一幕补齐时间跳步或重修时间跨度`,
        currentDay,
        expectedRange: [volBudget.expectedStartDay, volBudget.expectedEndDay],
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
