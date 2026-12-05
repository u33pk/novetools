import type { NarrativeKeyEventPolicy } from "../domain/index.js";

export function normalizeKeyEventPolicies(
  policies?: NarrativeKeyEventPolicy[],
): NarrativeKeyEventPolicy[] | undefined {
  return policies?.map((policy) => {
    const rawRanges: unknown =
      policy.allowedChapterRanges ??
      (policy as NarrativeKeyEventPolicy & { chapterWindow?: [number, number] })
        .chapterWindow;
    const allowedChapterRanges: NarrativeKeyEventPolicy["allowedChapterRanges"] =
      Array.isArray(rawRanges) &&
      rawRanges.length === 2 &&
      rawRanges.every((chapter) => typeof chapter === "number")
        ? [[Number(rawRanges[0]), Number(rawRanges[1])]]
        : (rawRanges as NarrativeKeyEventPolicy["allowedChapterRanges"]);
    return {
      ...policy,
      allowedChapterRanges,
      requiredMilestoneId:
        policy.requiredMilestoneId ??
        (policy as NarrativeKeyEventPolicy & { milestoneId?: string }).milestoneId,
    };
  });
}
