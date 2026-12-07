import type { StoryTimeCoordinate } from "./memory.js";

function parseCnOrArabicInt(raw: string): number | undefined {
  if (/^\d+$/.test(raw)) return Number(raw);
  const map: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
  };
  if (raw in map) return map[raw];
  if (raw.startsWith("十") && raw.length === 2 && raw[1] && raw[1] in map) {
    return 10 + map[raw[1]]!;
  }
  if (raw.endsWith("十") && raw.length === 2 && raw[0] && raw[0] in map) {
    return map[raw[0]]! * 10;
  }
  if (raw.length === 3 && raw[1] === "十" && raw[0] && raw[2] && raw[0] in map && raw[2] in map) {
    return map[raw[0]]! * 10 + map[raw[2]]!;
  }
  return undefined;
}

/** Migration-only parser. New planning and commit gates must use calendarMonth. */
export function parseLegacyCalendarMonth(label?: string): number | undefined {
  if (!label) return undefined;
  const num = /(\d{1,2})\s*月/.exec(label);
  if (num) {
    const month = Number(num[1]);
    if (month >= 1 && month <= 12) return month;
  }
  const map: Record<string, number> = {
    正: 1,
    一: 1,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
    十一: 11,
    十二: 12,
    腊: 12,
  };
  const cn = /(十二|十一|[正一二三四五六七八九十腊])月/.exec(label);
  return cn?.[1] ? map[cn[1]] : undefined;
}

/** Migration-only parser. New planning and commit gates must use elapsedMinutes. */
export function extractLegacyStoryMinutes(
  coord: StoryTimeCoordinate,
): number | undefined {
  if (typeof coord.elapsedMinutes === "number" && Number.isFinite(coord.elapsedMinutes)) {
    return coord.elapsedMinutes;
  }
  const rawText = `${coord.period ?? ""} ${coord.label ?? ""} ${coord.calendarHint ?? ""}`;
  const cleaned = rawText.replace(/(?:倒计时|剩余|还剩)[^，,。；;）)\s]*/g, " ");
  const hhmm = /(?:^|[^\d])(\d{1,2})\s*[:：]\s*(\d{2})(?!\d)/.exec(cleaned);
  if (hhmm?.[1] && hhmm[2]) {
    const hour = Number(hhmm[1]);
    const minute = Number(hhmm[2]);
    if (hour >= 0 && hour <= 48 && minute >= 0 && minute < 60) {
      return hour * 60 + minute;
    }
  }
  const cnClock = /(?:午夜|子夜|凌晨|清晨|上午|中午|下午|傍晚|晚上|深夜)?\s*([零〇一二两三四五六七八九十\d]{1,3})\s*点(?:\s*(半|一刻|三刻|([零〇一二两三四五六七八九十\d]{1,3})\s*分?))?/.exec(cleaned);
  if (cnClock?.[1]) {
    const hour = parseCnOrArabicInt(cnClock[1]);
    if (hour !== undefined && hour >= 0 && hour <= 24) {
      let minute = 0;
      if (cnClock[2] === "半") minute = 30;
      else if (cnClock[2] === "一刻") minute = 15;
      else if (cnClock[2] === "三刻") minute = 45;
      else if (cnClock[3]) minute = parseCnOrArabicInt(cnClock[3]) ?? 0;
      if (minute >= 0 && minute < 60) return hour * 60 + minute;
    }
  }
  const nthHour = /(?:第\s*)([零〇一二两三四五六七八九十\d]{1,3})\s*(?:小时|个?时辰)(?:\s*([零〇一二两三四五六七八九十\d]{1,3})\s*分)?/.exec(cleaned);
  if (nthHour?.[1]) {
    const hour = parseCnOrArabicInt(nthHour[1]);
    const minute = nthHour[2] ? (parseCnOrArabicInt(nthHour[2]) ?? 0) : 0;
    if (hour !== undefined) return Math.max(0, hour - 1) * 60 + minute;
  }
  const elapsedHour = /(?:开本|进入|已过|耗时)\s*([零〇一二两三四五六七八九十\d]{1,3})\s*小时(?:\s*([零〇一二两三四五六七八九十\d]{1,3})\s*分)?/.exec(cleaned);
  if (elapsedHour?.[1]) {
    const hour = parseCnOrArabicInt(elapsedHour[1]);
    const minute = elapsedHour[2] ? (parseCnOrArabicInt(elapsedHour[2]) ?? 0) : 0;
    if (hour !== undefined) return hour * 60 + minute;
  }
  return undefined;
}

/** Migration-only period inference. Runtime callers must not treat its fallback as canonical. */
export function inferLegacyStoryPeriodOrder(coord: StoryTimeCoordinate): number {
  const minutes = extractLegacyStoryMinutes(coord);
  if (minutes !== undefined) return 1000 + minutes;
  if (typeof coord.periodOrder === "number") return coord.periodOrder;
  const text = `${coord.period ?? ""} ${coord.label ?? ""}`;
  if (/凌晨|破晓|拂晓/.test(text)) return 0;
  if (/清晨|早晨|早/.test(text)) return 1;
  if (/上午/.test(text)) return 2;
  if (/中午|正午|午间/.test(text)) return 3;
  if (/下午|午后/.test(text)) return 4;
  if (/傍晚|黄昏|日暮/.test(text)) return 5;
  if (/夜|晚|子时|深夜/.test(text)) return 6;
  return Number.NaN;
}
