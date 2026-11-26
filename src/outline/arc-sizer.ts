import type { ArcPlan, StateDeltaSpec } from "../domain/index.js";

/**
 * Automatically sizes and splits ArcPlans from their `requiredDeltas` so no arc
 * exceeds `maxChaptersPerArc` (default 12), preventing 20-chapter single-arc stalls.
 */
export function sizeAndSplitArcs(
  arcs: ArcPlan[],
  options?: {
    maxChaptersPerArc?: number;
    minChaptersPerArc?: number;
    deltasPerChapterTarget?: number;
  },
): ArcPlan[] {
  const maxChapters = Math.max(6, options?.maxChaptersPerArc ?? 12);
  const minChapters = Math.max(3, options?.minChaptersPerArc ?? 5);
  const deltasPerChapter = options?.deltasPerChapterTarget ?? 1.25;

  const normalized: ArcPlan[] = [];
  let cursorChapter = arcs[0]?.chapterRange[0] ?? 1;

  for (const arc of arcs) {
    const deltas = arc.requiredDeltas ?? [];
    const currentSpan = Math.max(1, arc.chapterRange[1] - arc.chapterRange[0] + 1);
    const desiredSpan =
      deltas.length > 0
        ? currentSpan <= maxChapters && deltas.length >= currentSpan
          ? Math.max(minChapters, currentSpan)
          : Math.max(
              minChapters,
              Math.min(currentSpan, Math.ceil(deltas.length / deltasPerChapter)),
            )
        : Math.min(currentSpan, maxChapters);

    if (desiredSpan <= maxChapters && currentSpan <= maxChapters) {
      const start = cursorChapter;
      const end = start + desiredSpan - 1;
      normalized.push({
        ...arc,
        chapterRange: [start, end],
        maxChaptersLimit: maxChapters,
      });
      cursorChapter = end + 1;
      continue;
    }

    // Split oversized arc into balanced chunks <= maxChapters
    const totalToSplit = Math.min(Math.max(desiredSpan, minChapters), Math.max(currentSpan, desiredSpan));
    const chunks = Math.max(2, Math.ceil(totalToSplit / maxChapters));
    const chunkBaseLen = Math.floor(totalToSplit / chunks);
    const remainder = totalToSplit % chunks;

    let deltaOffset = 0;
    for (let i = 0; i < chunks; i++) {
      const len = Math.min(maxChapters, Math.max(minChapters, chunkBaseLen + (i < remainder ? 1 : 0)));
      const start = cursorChapter;
      const end = start + len - 1;
      cursorChapter = end + 1;

      const deltaCountForChunk =
        i === chunks - 1
          ? deltas.length - deltaOffset
          : Math.max(len, Math.floor((deltas.length * len) / totalToSplit));
      const chunkDeltas: StateDeltaSpec[] = deltas.slice(
        deltaOffset,
        deltaOffset + Math.max(0, deltaCountForChunk),
      );
      deltaOffset += Math.max(0, deltaCountForChunk);

      const chunkCurve = (arc.emotionCurve ?? []).slice(0, len).map((e, idx) => ({
        ...e,
        chapterNumber: start + idx,
      }));

      normalized.push({
        ...arc,
        arcId: `${arc.arcId}_p${i + 1}`,
        title: `${arc.title}（${i + 1}/${chunks}）`,
        chapterRange: [start, end],
        requiredDeltas: chunkDeltas,
        emotionCurve: chunkCurve.length > 0 ? chunkCurve : arc.emotionCurve,
        maxChaptersLimit: maxChapters,
      });
    }
  }

  return normalized;
}
