import type { ChapterOutlineCard, StageLocationSpec, StoryTimeCoordinate } from "../domain/index.js";

function addStoryMinutes(time: StoryTimeCoordinate, minutes: number): StoryTimeCoordinate {
  const previousDay = time.day;
  const total = time.day * 1440 +
    (time.elapsedMinutes ?? (time.periodOrder ?? 0) * 120) +
    Math.max(0, Math.ceil(minutes));
  const day = Math.floor(total / 1440);
  const elapsedMinutes = total % 1440;
  const calendarMonth = time.calendarMonth === undefined
    ? undefined
    : ((time.calendarMonth - 1 + Math.floor((day - previousDay) / 30)) % 12 + 12) % 12 + 1;
  return {
    ...time,
    day,
    periodOrder: Math.floor(elapsedMinutes / 120),
    elapsedMinutes,
    ...(calendarMonth !== undefined ? { calendarMonth } : {}),
    label: `第${day}天`,
    ...(calendarMonth !== undefined && day !== previousDay
      ? { calendarHint: `第${calendarMonth}月` }
      : {}),
  };
}

export function normalizeTimeTransitions(
  cards: ChapterOutlineCard[],
  previousCommittedCard?: ChapterOutlineCard,
  stageCatalog?: StageLocationSpec[],
): ChapterOutlineCard[] {
  const normalized = cards.map((card) => ({ ...card }));
  const initialPrevious = previousCommittedCard
    ? { ...previousCommittedCard }
    : undefined;
  for (let index = 0; index < normalized.length; index++) {
    const card = normalized[index]!;
    const previous = index > 0 ? normalized[index - 1] : initialPrevious;
    if (!previous?.targetStoryTime || !card.targetStoryTime) continue;
    const previousTime = previous.targetStoryTime;
    const currentTime = { ...card.targetStoryTime };
    if (currentTime.day < previousTime.day) {
      currentTime.day = previousTime.day;
      currentTime.calendarMonth = previousTime.calendarMonth;
      currentTime.calendarHint = previousTime.calendarHint;
    }
    if (
      currentTime.day === previousTime.day &&
      currentTime.periodOrder !== undefined &&
      previousTime.periodOrder !== undefined &&
      currentTime.periodOrder < previousTime.periodOrder
    ) {
      currentTime.periodOrder = previousTime.periodOrder;
      currentTime.period = previousTime.period;
      currentTime.label = previousTime.label;
      currentTime.calendarMonth = previousTime.calendarMonth;
      currentTime.calendarHint = previousTime.calendarHint;
    }
    const previousStage = stageCatalog?.find((stage) => stage.entityId === previous.stageId);
    const currentStage = stageCatalog?.find((stage) => stage.entityId === card.stageId);
    const connection = previousStage?.connections?.find(
      (candidate) => candidate.toStageId === card.stageId,
    ) ?? currentStage?.connections?.find(
      (candidate) => candidate.toStageId === previous.stageId,
    );
    if (connection?.minTravelMinutes !== undefined) {
      const elapsed =
        currentTime.day * 1440 +
        (currentTime.elapsedMinutes ?? (currentTime.periodOrder ?? 0) * 120) -
        (previousTime.day * 1440 +
          (previousTime.elapsedMinutes ?? (previousTime.periodOrder ?? 0) * 120));
      if (elapsed < connection.minTravelMinutes) {
        card.targetStoryTime = addStoryMinutes(
          currentTime,
          connection.minTravelMinutes - elapsed,
        );
      } else {
        card.targetStoryTime = currentTime;
      }
    } else {
      card.targetStoryTime = currentTime;
    }
    const dayGap = card.targetStoryTime.day - previous.targetStoryTime.day;
    if (dayGap > 2 && card.timeFlowMode === "continuous_cluster") {
      card.timeFlowMode = dayGap >= 7 ? "time_jump_montage" : "routine_skip";
    }
    if (
      card.timeFlowMode !== "continuous_cluster" &&
      (previous.endingMode === "dramatic_hook" ||
        previous.endingMode === "unresolved_action")
    ) {
      previous.endingMode = "quiet_cut";
    }
  }
  return normalized;
}
