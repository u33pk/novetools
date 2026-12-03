import type { ArcPlan, StateDeltaSpec, TimeSpanBudget } from "../domain/index.js";

function splitTimeSpanBudget(
  budget: TimeSpanBudget | undefined,
  chunkIndex: number,
  totalChunks: number,
  chunkLengths: number[],
): TimeSpanBudget | undefined {
  if (!budget) return undefined;
  const totalChapters = chunkLengths.reduce((sum, n) => sum + n, 0) || 1;
  const totalDays = Math.max(0, budget.expectedEndDay - budget.expectedStartDay);
  const priorChapters = chunkLengths
    .slice(0, chunkIndex)
    .reduce((sum, n) => sum + n, 0);
  const currentChapters = chunkLengths[chunkIndex] ?? 1;

  const startOffset =
    chunkIndex === 0
      ? 0
      : Math.floor((totalDays * priorChapters) / totalChapters);
  const endOffset =
    chunkIndex === totalChunks - 1
      ? totalDays
      : Math.max(
          startOffset,
          Math.floor(
            (totalDays * (priorChapters + currentChapters)) / totalChapters,
          ),
        );

  const expectedStartDay = budget.expectedStartDay + startOffset;
  const expectedEndDay = Math.max(
    expectedStartDay,
    budget.expectedStartDay + endOffset,
  );
  return {
    expectedStartDay,
    expectedEndDay,
    startCalendarLabel:
      chunkIndex === 0
        ? budget.startCalendarLabel
        : `第${expectedStartDay}天（${budget.startCalendarLabel}段延续）`,
    endCalendarLabel:
      chunkIndex === totalChunks - 1
        ? budget.endCalendarLabel
        : `第${expectedEndDay}天（向${budget.endCalendarLabel}推进）`,
    rationale: budget.rationale,
  };
}

/**
 * Automatically sizes and splits ArcPlans from their `requiredDeltas` so no arc
 * exceeds `maxChaptersPerArc` (default 12), preventing 20-chapter single-arc stalls.
 *
 * v8 fixes:
 * 1. Historical arcs ending before `minEditableChapter` are preserved verbatim (never re-indexed).
 * 2. Emotion curves are sliced sequentially by `curveOffset` instead of repeating `.slice(0, len)`.
 * 3. `timeSpanBudget` is split proportionally across split chunks with continuous day bounds.
 * 4. Monotonic `arcOrder` is stamped on every arc for deterministic numeric sorting.
 */
export function sizeAndSplitArcs(
  arcs: ArcPlan[],
  options?: {
    maxChaptersPerArc?: number;
    minChaptersPerArc?: number;
    deltasPerChapterTarget?: number;
    /** Chapters strictly below this number belong to immutable committed history. */
    minEditableChapter?: number;
    /** Optional starting chapter cursor for the first editable arc. */
    startChapterCursor?: number;
    /** Optional starting arcOrder counter. */
    startArcOrder?: number;
  },
): ArcPlan[] {
  if (arcs.length === 0) return [];
  const maxChapters = Math.max(6, options?.maxChaptersPerArc ?? 12);
  const minChapters = Math.max(3, options?.minChaptersPerArc ?? 5);
  const deltasPerChapter = options?.deltasPerChapterTarget ?? 1.25;
  const minEditableChapter = options?.minEditableChapter ?? 1;

  const sortedInput = [...arcs].sort((a, b) => {
    if (a.volumeNumber !== b.volumeNumber) {
      return a.volumeNumber - b.volumeNumber;
    }
    return (a.chapterRange?.[0] ?? 0) - (b.chapterRange?.[0] ?? 0);
  });

  const normalized: ArcPlan[] = [];
  let cursorChapter =
    options?.startChapterCursor ?? sortedInput[0]?.chapterRange[0] ?? 1;
  let orderCounter = options?.startArcOrder ?? 1;

  for (const arc of sortedInput) {
    // Protect historical arcs from mutation during amendment/inter-volume runs
    if (arc.chapterRange[1] < minEditableChapter) {
      normalized.push({
        ...arc,
        arcOrder: arc.arcOrder ?? orderCounter,
      });
      orderCounter = Math.max(orderCounter + 1, (arc.arcOrder ?? orderCounter) + 1);
      cursorChapter = Math.max(cursorChapter, arc.chapterRange[1] + 1);
      continue;
    }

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
      const start = Math.max(cursorChapter, minEditableChapter);
      const end = start + desiredSpan - 1;
      const reindexedCurve = (arc.emotionCurve ?? [])
        .slice(0, desiredSpan)
        .map((e, idx) => ({
          ...e,
          chapterNumber: start + idx,
        }));
      normalized.push({
        ...arc,
        arcOrder: orderCounter++,
        chapterRange: [start, end],
        emotionCurve:
          reindexedCurve.length > 0 ? reindexedCurve : arc.emotionCurve,
        maxChaptersLimit: maxChapters,
      });
      cursorChapter = end + 1;
      continue;
    }

    // Split oversized arc into balanced chunks <= maxChapters
    const totalToSplit = Math.min(
      Math.max(desiredSpan, minChapters),
      Math.max(currentSpan, desiredSpan),
    );
    const chunks = Math.max(2, Math.ceil(totalToSplit / maxChapters));
    const chunkBaseLen = Math.floor(totalToSplit / chunks);
    const remainder = totalToSplit % chunks;
    const chunkLengths = Array.from({ length: chunks }, (_, i) =>
      Math.min(maxChapters, Math.max(minChapters, chunkBaseLen + (i < remainder ? 1 : 0))),
    );

    let deltaOffset = 0;
    let curveOffset = 0;
    const rawCurve = arc.emotionCurve ?? [];

    for (let i = 0; i < chunks; i++) {
      const len = chunkLengths[i]!;
      const start = Math.max(cursorChapter, minEditableChapter);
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

      // Slice emotionCurve sequentially rather than repeating slice(0, len)
      const slicedCurve = rawCurve.slice(curveOffset, curveOffset + len);
      curveOffset += len;
      const chunkCurve = Array.from({ length: len }, (_, idx) => {
        const src = slicedCurve[idx] ?? rawCurve[Math.min(rawCurve.length - 1, idx)];
        return src
          ? { ...src, chapterNumber: start + idx }
          : {
              chapterNumber: start + idx,
              primaryEmotion: idx === len - 1 ? "阶段高潮转折" : "蓄势推进",
              intensity: (idx === len - 1 ? 4 : idx % 2 === 0 ? 2 : 3) as 1 | 2 | 3 | 4 | 5,
              readerPayoff: "推进本段核心变化",
            };
      });

      const splitBudget = splitTimeSpanBudget(
        arc.timeSpanBudget,
        i,
        chunks,
        chunkLengths,
      );

      normalized.push({
        ...arc,
        arcId: `${arc.arcId}_p${i + 1}`,
        arcOrder: orderCounter++,
        title: `${arc.title}（${i + 1}/${chunks}）`,
        chapterRange: [start, end],
        requiredDeltas: chunkDeltas,
        emotionCurve: chunkCurve,
        timeSpanBudget: splitBudget,
        entryPredicates: i === 0 ? arc.entryPredicates : undefined,
        exitPredicates: i === chunks - 1 ? arc.exitPredicates : undefined,
        maxChaptersLimit: maxChapters,
      });
    }
  }

  return normalized;
}
