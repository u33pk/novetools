import type { ChapterOutlineCard } from "../domain/index.js";

export function normalizeTimeTransitions(
  cards: ChapterOutlineCard[],
  previousCommittedCard?: ChapterOutlineCard,
): ChapterOutlineCard[] {
  const normalized = cards.map((card) => ({ ...card }));
  const initialPrevious = previousCommittedCard
    ? { ...previousCommittedCard }
    : undefined;
  for (let index = 0; index < normalized.length; index++) {
    const card = normalized[index]!;
    const previous = index > 0 ? normalized[index - 1] : initialPrevious;
    if (!previous?.targetStoryTime || !card.targetStoryTime) continue;
    const dayGap = card.targetStoryTime.day - previous.targetStoryTime.day;
    if (dayGap > 2 && card.timeFlowMode === "continuous_cluster") {
      card.timeFlowMode = dayGap >= 7 ? "time_jump_montage" : "routine_skip";
    }
    if (
      dayGap >= 2 &&
      card.timeFlowMode !== "continuous_cluster" &&
      (previous.endingMode === "dramatic_hook" ||
        previous.endingMode === "unresolved_action")
    ) {
      previous.endingMode = "quiet_cut";
    }
  }
  return normalized;
}
