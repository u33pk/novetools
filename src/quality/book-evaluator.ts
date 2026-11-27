import type { ChapterOutlineCard, ChapterRecord } from "../domain/index.js";
import type { NovelSqliteStore } from "../storage/index.js";
import { detectMetaLeaks } from "./lexicon.js";
import { ProseStyleScanner } from "./style-metrics.js";

export interface BookDeterministicMetrics {
  totalChapters: number;
  avgWordCount: number;
  targetWordRange: [number, number];
  wordCountOverflowChapters: number[];
  avgDialogueRatio: number;
  lowDialogueChapters: number[];
  avgAiToneScore: number;
  avgModifierStackPer1k: number;
  avgIntensifierPer1k: number;
  avgMelodramaVerbPer1k: number;
  metaLeakChapters: Array<{ chapterNumber: number; excerpts: string[] }>;
  timeJumpHookCollisions: Array<{
    prevChapter: number;
    nextChapter: number;
    dayGap: number;
    reason: string;
  }>;
  calendarDiscontinuities: Array<{
    prevChapter: number;
    nextChapter: number;
    detail: string;
  }>;
  onomatopoeiaOpeningCount: number;
  scenerySummaryEndingCount: number;
  wildPropSpams: Array<{ phrase: string; chapterCount: number; ratio: number }>;
  cardDayMatchRate: number;
  /** Layer 1 deterministic score (0..10), weight 40% */
  deterministicBaseScore: number;
  /** Layer 3 hard ceiling cap (null means uncapped = 10) */
  hardCeilingCap: number;
  ceilingReasons: string[];
  deductionBreakdown: Array<{ item: string; delta: number; detail: string }>;
}

export interface EvidenceAdjustmentItem {
  dimension: "prose" | "emotion" | "continuity" | "consistency" | "pacing";
  chapterNumber: number;
  quote: string;
  delta: number; // negative for defect deduction, positive (<= +0.2) for standout merit
  reason: string;
}

export interface CalibratedBookEvaluation {
  deterministicReport: BookDeterministicMetrics;
  rubricRawScore: number;
  blendedUncappedScore: number;
  finalScore: number;
  appliedCeilingCap: number;
  ceilingReasons: string[];
}

const ONOMATOPOEIA_RE =
  /^.{0,36}(?:[“"「](?:咔哒|咔嚓|砰|啪|叮|咚|嗡|刺啦|哗啦|吱呀|滴答|噼啪|哐当|咚咚)[”"」]|一声(?:脆响|闷响|轻响|巨响|清响))/;
const SCENERY_ENDING_RE =
  /(?:窗外|暮色|夜风|晚风|夕阳|余晖|月光|路灯|天边|微风|灯光|霓虹|夜色)[^\n]{0,65}(?:才刚刚开始|悄然|慢慢|终将|注定|新的开始|落在|温柔|漫长|远方|心头|心底|静静|洒在|蔓延|拉长|温暖|未完|序幕|悄无声息)/;
const IMMEDIATE_ACTION_TAIL_RE =
  /(?:抓起|推开门|冲出门|奔出门|推入|推向|今晚十点|倒计时|立刻|马上|推开.{0,6}门|往.{0,8}冲|赶去|跑去)/;
const CONTINUING_IMMEDIATE_OPEN_RE =
  /(?:今晚十点|同一时刻|话音刚落|推门而入|冲进|喘着气|脚步未停|刚推开)/;

const COMMON_STOP_NGRAMS = new Set([
  "的声音",
  "的时候",
  "的事情",
  "不知道",
  "一个人",
  "两个人",
  "这一刻",
  "一瞬间",
  "忍不住",
  "没有说",
  "看着他",
  "看着她",
  "抬起头",
  "低下头",
  "回过头",
  "转过头",
  "伸出手",
  "点点头",
  "摇摇头",
  "笑了笑",
  "深呼吸",
  "听见了",
  "看了一眼",
  "什么意思",
  "怎么回事",
  "广播台",
  "民乐团",
  "排练室",
  "主控室",
  "录音间",
]);

function extractChineseMonth(hint?: string): number | undefined {
  if (!hint) return undefined;
  const numMatch = /(\d{1,2})\s*月/.exec(hint);
  if (numMatch) {
    const m = Number(numMatch[1]);
    if (m >= 1 && m <= 12) return m;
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
  const cnMatch = /(十二|十一|[正一二三四五六七八九十腊])月/.exec(hint);
  if (cnMatch && cnMatch[1] && map[cnMatch[1]]) {
    return map[cnMatch[1]];
  }
  return undefined;
}

function monthForwardGap(prevMonth: number, nextMonth: number): number {
  const diff = nextMonth - prevMonth;
  return diff >= 0 ? diff : diff + 12;
}

function getBodyParagraphs(content: string): string[] {
  return content
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(
      (p) =>
        p.length > 0 &&
        !p.startsWith("#") &&
        !/^第[零一二三四五六七八九十百千\d]+章/.test(p),
    );
}

/**
 * Pure deterministic Layer 1 + Layer 3 book evaluator.
 * Produces repeatable, objective baseline metrics and hard ceiling caps immune to LLM halo bias.
 */
export function evaluateBookDeterministicMetrics(
  store: NovelSqliteStore,
  options?: { targetWordRange?: [number, number] },
): BookDeterministicMetrics {
  const chapters: ChapterRecord[] = store.listChapters();
  const profile = store.getAuthorProfile();
  const targetWordRange: [number, number] =
    options?.targetWordRange ??
    (profile?.targetChapterWords
      ? [profile.targetChapterWords.min, profile.targetChapterWords.max]
      : [2200, 2800]);
  const scanner = new ProseStyleScanner();

  if (chapters.length === 0) {
    return {
      totalChapters: 0,
      avgWordCount: 0,
      targetWordRange,
      wordCountOverflowChapters: [],
      avgDialogueRatio: 0,
      lowDialogueChapters: [],
      avgAiToneScore: 0,
      avgModifierStackPer1k: 0,
      avgIntensifierPer1k: 0,
      avgMelodramaVerbPer1k: 0,
      metaLeakChapters: [],
      timeJumpHookCollisions: [],
      calendarDiscontinuities: [],
      onomatopoeiaOpeningCount: 0,
      scenerySummaryEndingCount: 0,
      wildPropSpams: [],
      cardDayMatchRate: 1,
      deterministicBaseScore: 0,
      hardCeilingCap: 0,
      ceilingReasons: ["尚无已提交章节"],
      deductionBreakdown: [],
    };
  }

  const cardsByCh = new Map<number, ChapterOutlineCard>();
  for (const ch of chapters) {
    const card = store.getOutlineChapterCard(ch.chapterNumber);
    if (card) cardsByCh.set(ch.chapterNumber, card);
  }

  const entities = store.listEntities();
  const entityNames = new Set(
    entities.flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])]).filter(Boolean),
  );
  const stageNames = new Set(
    (profile?.stageCatalog ?? []).map((s) => s.name).filter(Boolean),
  );

  let totalWords = 0;
  let totalDialogue = 0;
  let totalAiScore = 0;
  let totalMod1k = 0;
  let totalInt1k = 0;
  let totalMelo1k = 0;
  let onomatopoeiaOpeningCount = 0;
  let scenerySummaryEndingCount = 0;
  let cardDatedCount = 0;
  let cardDayMatched = 0;

  const wordCountOverflowChapters: number[] = [];
  const lowDialogueChapters: number[] = [];
  const metaLeakChapters: Array<{ chapterNumber: number; excerpts: string[] }> = [];
  const timeJumpHookCollisions: BookDeterministicMetrics["timeJumpHookCollisions"] = [];
  const calendarDiscontinuities: BookDeterministicMetrics["calendarDiscontinuities"] = [];

  // Track 3-4 char concrete noun-like n-grams across chapters to spot unregistered wild prop spam
  const ngramChapterPresence = new Map<string, Set<number>>();

  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i]!;
    const card = cardsByCh.get(ch.chapterNumber);
    const report = scanner.scan(ch.content, {
      targetWordRange,
      pacingRole: card?.pacingRole,
      expectedOpeningMode: card?.openingMode,
      expectedEndingMode: card?.endingMode,
    });

    totalWords += ch.wordCount;
    totalDialogue += report.dialogueRatio;
    totalAiScore += report.aiToneScore;
    totalMod1k += report.modifierStackPerThousandWords ?? 0;
    totalInt1k += report.intensifierPerThousandWords ?? 0;
    totalMelo1k += report.melodramaVerbPerThousandWords ?? 0;

    if (ch.wordCount > Math.round(targetWordRange[1] * 1.2)) {
      wordCountOverflowChapters.push(ch.chapterNumber);
    }
    if (report.dialogueRatio < 0.22) {
      lowDialogueChapters.push(ch.chapterNumber);
    }

    const leaks = detectMetaLeaks(ch.content);
    if (leaks.length > 0) {
      metaLeakChapters.push({
        chapterNumber: ch.chapterNumber,
        excerpts: leaks.map((l) => l.text),
      });
    }

    if (card?.targetStoryTime?.day !== undefined) {
      cardDatedCount += 1;
      if (ch.storyTime?.day === card.targetStoryTime.day) {
        cardDayMatched += 1;
      }
    }

    const paras = getBodyParagraphs(ch.content);
    const firstPara = paras[0] ?? "";
    const lastPara = paras[paras.length - 1] ?? "";
    if (ONOMATOPOEIA_RE.test(firstPara)) {
      onomatopoeiaOpeningCount += 1;
    }
    if (SCENERY_ENDING_RE.test(lastPara)) {
      scenerySummaryEndingCount += 1;
    }

    // Cross-chapter time jump vs unclosed hook & calendar continuity checks
    if (i > 0) {
      const prev = chapters[i - 1]!;
      const prevCard = cardsByCh.get(prev.chapterNumber);
      const isParallel = card?.povConfig?.povMode === "parallel_cutaway";
      const prevDay = prev.storyTime?.day;
      const currDay = ch.storyTime?.day;

      if (
        !isParallel &&
        typeof prevDay === "number" &&
        typeof currDay === "number"
      ) {
        const dayGap = currDay - prevDay;
        const prevTail = prev.content.slice(-360);
        const currHead = ch.content.slice(0, 420);

        if (dayGap >= 7) {
          const prevEndedOpenAction =
            prevCard?.endingMode === "dramatic_hook" ||
            prevCard?.endingMode === "unresolved_action" ||
            IMMEDIATE_ACTION_TAIL_RE.test(prevTail);
          const currHardContinued = CONTINUING_IMMEDIATE_OPEN_RE.test(currHead);
          if (prevEndedOpenAction && (currHardContinued || dayGap >= 30)) {
            timeJumpHookCollisions.push({
              prevChapter: prev.chapterNumber,
              nextChapter: ch.chapterNumber,
              dayGap,
              reason: currHardContinued
                ? `跨越 ${dayGap} 天却在开篇继续承接前章即时动作/死线`
                : `前章以未收口即时动作收尾，下章直接大跨度跳步 +${dayGap} 天导致悬念蒸发`,
            });
          }
        }

        const prevMonth = extractChineseMonth(prev.storyTime?.calendarHint);
        const currMonth = extractChineseMonth(ch.storyTime?.calendarHint);
        if (prevMonth !== undefined && currMonth !== undefined) {
          const mGap = monthForwardGap(prevMonth, currMonth);
          if (dayGap <= 5 && mGap >= 2 && mGap <= 10) {
            calendarDiscontinuities.push({
              prevChapter: prev.chapterNumber,
              nextChapter: ch.chapterNumber,
              detail: `Day ${prevDay}(${prev.storyTime?.calendarHint}) -> Day ${currDay}(${ch.storyTime?.calendarHint})：仅隔 ${dayGap} 天却跨越 ${mGap} 个月`,
            });
          }
        }
      }
    }

    // Extract overlapping 3-4 char concrete phrases in narration to detect unregistered prop spam
    const stopCharRe =
      /[的了着过在是我你他她它们这那就有不也没都还要会能说看听想做去来把被让给向从又才只很太更最与和及并而或但却将把为以之其所]/;
    const runs = ch.content.match(/[\u4e00-\u9fa5]{3,}/g) ?? [];
    for (const run of runs) {
      for (let len = 4; len >= 3; len--) {
        for (let idx = 0; idx <= run.length - len; idx++) {
          const token = run.slice(idx, idx + len);
          if (COMMON_STOP_NGRAMS.has(token) || stopCharRe.test(token)) continue;
          let isKnownName = false;
          for (const name of entityNames) {
            if (name.length >= 2 && (token.includes(name) || name.includes(token))) {
              isKnownName = true;
              break;
            }
          }
          if (!isKnownName) {
            for (const sName of stageNames) {
              if (sName.length >= 2 && (token.includes(sName) || sName.includes(token))) {
                isKnownName = true;
                break;
              }
            }
          }
          if (isKnownName) continue;
          let set = ngramChapterPresence.get(token);
          if (!set) {
            set = new Set<number>();
            ngramChapterPresence.set(token, set);
          }
          set.add(ch.chapterNumber);
        }
      }
    }
  }

  const n = chapters.length;
  const avgWordCount = Math.round(totalWords / n);
  const avgDialogueRatio = Math.round((totalDialogue / n) * 1000) / 1000;
  const avgAiToneScore = Math.round((totalAiScore / n) * 10) / 10;
  const avgModifierStackPer1k = Math.round((totalMod1k / n) * 100) / 100;
  const avgIntensifierPer1k = Math.round((totalInt1k / n) * 100) / 100;
  const avgMelodramaVerbPer1k = Math.round((totalMelo1k / n) * 100) / 100;
  const cardDayMatchRate =
    cardDatedCount > 0 ? Math.round((cardDayMatched / cardDatedCount) * 100) / 100 : 1;

  const rawWildProps = Array.from(ngramChapterPresence.entries())
    .map(([phrase, chSet]) => ({
      phrase,
      chapterCount: chSet.size,
      ratio: Math.round((chSet.size / n) * 100) / 100,
    }))
    .filter((item) => item.chapterCount >= Math.max(4, Math.ceil(n * 0.4)))
    .sort((a, b) => b.chapterCount - a.chapterCount || b.phrase.length - a.phrase.length);

  const wildPropSpams: Array<{ phrase: string; chapterCount: number; ratio: number }> = [];
  for (const cand of rawWildProps) {
    if (
      wildPropSpams.some(
        (k) => k.phrase.includes(cand.phrase) || cand.phrase.includes(k.phrase),
      )
    ) {
      continue;
    }
    wildPropSpams.push(cand);
    if (wildPropSpams.length >= 8) break;
  }

  // Layer 1 Deterministic Base Score (0..10, start from 10.0 and deduct proportionally)
  let baseScore = 10.0;
  const deductionBreakdown: Array<{ item: string; delta: number; detail: string }> = [];
  const addDeduction = (item: string, delta: number, detail: string) => {
    if (delta <= 0) return;
    const rounded = Math.round(delta * 100) / 100;
    baseScore = Math.max(0, baseScore - rounded);
    deductionBreakdown.push({ item, delta: -rounded, detail });
  };

  if (metaLeakChapters.length > 0) {
    addDeduction(
      "元话术泄露",
      Math.min(1.5, metaLeakChapters.length * 0.9),
      `共 ${metaLeakChapters.length} 章泄露非正文元话术 (Ch.${metaLeakChapters.map((m) => m.chapterNumber).join(",")})`,
    );
  }
  if (timeJumpHookCollisions.length > 0) {
    addDeduction(
      "跳步撞钩断层",
      Math.min(1.6, timeJumpHookCollisions.length * 0.55),
      `共 ${timeJumpHookCollisions.length} 处大跳步与前章即时悬念冲突`,
    );
  }
  if (calendarDiscontinuities.length > 0) {
    addDeduction(
      "日历与天数断层",
      Math.min(1.0, calendarDiscontinuities.length * 0.5),
      `共 ${calendarDiscontinuities.length} 处相邻章日历月份与天数差不自洽`,
    );
  }
  if (avgModifierStackPer1k > 1.5) {
    addDeduction(
      "多重定语堆砌（用力过猛）",
      Math.min(1.5, (avgModifierStackPer1k - 1.5) * 0.55),
      `全书均值 ${avgModifierStackPer1k}/千字（健康线 <= 1.5）`,
    );
  }
  if (avgIntensifierPer1k > 1.6 || avgMelodramaVerbPer1k > 3.2) {
    const excess =
      Math.max(0, avgIntensifierPer1k - 1.6) * 0.4 +
      Math.max(0, avgMelodramaVerbPer1k - 3.2) * 0.3;
    addDeduction(
      "程度副词与动作过载",
      Math.min(1.2, excess),
      `程度副词 ${avgIntensifierPer1k}/千字，高烈度动词 ${avgMelodramaVerbPer1k}/千字`,
    );
  }
  if (avgDialogueRatio < 0.26) {
    addDeduction(
      "对白占比偏低",
      Math.min(1.0, ((0.26 - avgDialogueRatio) / 0.1) * 0.7),
      `全书均值 ${Math.round(avgDialogueRatio * 100)}%（健康线 >= 26%，共 ${lowDialogueChapters.length} 章低于 22%）`,
    );
  }
  const overflowRatio = wordCountOverflowChapters.length / n;
  if (overflowRatio > 0.15) {
    addDeduction(
      "字数超标注水",
      Math.min(0.8, (overflowRatio - 0.15) * 1.1),
      `${wordCountOverflowChapters.length}/${n} 章超过上限 1.2x（均字数 ${avgWordCount} vs 上限 ${targetWordRange[1]}）`,
    );
  }
  const openingRatio = onomatopoeiaOpeningCount / n;
  const endingRatio = scenerySummaryEndingCount / n;
  if (openingRatio > 0.3 || endingRatio > 0.3) {
    addDeduction(
      "开篇/收尾高度同质化",
      Math.min(1.0, Math.max(0, openingRatio - 0.3) * 1.4 + Math.max(0, endingRatio - 0.3) * 1.4),
      `拟声词开篇 ${onomatopoeiaOpeningCount}/${n} 章，窗外暮色/总结收尾 ${scenerySummaryEndingCount}/${n} 章`,
    );
  }
  if (wildPropSpams.length > 0 && wildPropSpams[0]!.ratio >= 0.45) {
    addDeduction(
      "野生道具跨章霸屏",
      Math.min(0.8, wildPropSpams.slice(0, 3).length * 0.25),
      `高频复用词：${wildPropSpams.slice(0, 3).map((w) => `${w.phrase}(${w.chapterCount}/${n}章)`).join("、")}`,
    );
  }

  // Layer 3 Hard Ceiling Caps (木桶封顶律)
  let hardCeilingCap = 10.0;
  const ceilingReasons: string[] = [];
  if (metaLeakChapters.length > 0) {
    hardCeilingCap = Math.min(hardCeilingCap, 6.0);
    ceilingReasons.push(
      `触发元话术泄露硬封顶(<=6.0)：Ch.${metaLeakChapters.map((m) => m.chapterNumber).join(",")}`,
    );
  }
  if (timeJumpHookCollisions.length > 0) {
    hardCeilingCap = Math.min(hardCeilingCap, 6.0);
    ceilingReasons.push(
      `触发跳步吞悬念硬封顶(<=6.0)：${timeJumpHookCollisions.map((c) => `Ch.${c.prevChapter}->${c.nextChapter}`).join(",")}`,
    );
  }
  if (avgModifierStackPer1k > 3.2 || avgIntensifierPer1k > 3.0) {
    hardCeilingCap = Math.min(hardCeilingCap, 6.2);
    ceilingReasons.push(
      `触发用力过猛/修饰过载封顶(<=6.2)：定语链 ${avgModifierStackPer1k}/千字，程度副词 ${avgIntensifierPer1k}/千字`,
    );
  }
  if (endingRatio > 0.5) {
    hardCeilingCap = Math.min(hardCeilingCap, 6.2);
    ceilingReasons.push(
      `触发收尾同质化封顶(<=6.2)：${scenerySummaryEndingCount}/${n} 章落入暮色/总结模板`,
    );
  }

  return {
    totalChapters: n,
    avgWordCount,
    targetWordRange,
    wordCountOverflowChapters,
    avgDialogueRatio,
    lowDialogueChapters,
    avgAiToneScore,
    avgModifierStackPer1k,
    avgIntensifierPer1k,
    avgMelodramaVerbPer1k,
    metaLeakChapters,
    timeJumpHookCollisions,
    calendarDiscontinuities,
    onomatopoeiaOpeningCount,
    scenerySummaryEndingCount,
    wildPropSpams,
    cardDayMatchRate,
    deterministicBaseScore: Math.round(baseScore * 100) / 100,
    hardCeilingCap,
    ceilingReasons,
    deductionBreakdown,
  };
}

/**
 * Combines Layer 1 deterministic base (40%) + Layer 2 evidence-anchored rubric (60%, base 7.0)
 * + Layer 3 hard ceiling caps. Eliminates subjective LLM halo/anchoring drift.
 */
export function combineObjectiveBookScore(
  deterministicReport: BookDeterministicMetrics,
  evidenceAdjustments: EvidenceAdjustmentItem[],
): CalibratedBookEvaluation {
  // Enforce evidence validity: ignore items without real quote or chapterNumber
  const validAdjustments = evidenceAdjustments.filter(
    (item) =>
      Number.isInteger(item.chapterNumber) &&
      item.chapterNumber >= 1 &&
      item.quote.trim().length >= 4 &&
      Number.isFinite(item.delta),
  );

  // Cap positive bonus per chapter to +0.2 AND cap negative deduction per dimension to -1.5
  // so 30-chapter long-form audits don't double-count or linearly collapse to zero.
  const chapterPositiveCap = new Map<number, number>();
  const dimensionNegativeUsed = new Map<string, number>();
  let rubricScore = 7.0;
  for (const adj of validAdjustments) {
    if (adj.delta > 0) {
      const used = chapterPositiveCap.get(adj.chapterNumber) ?? 0;
      const allowed = Math.max(0, Math.min(0.2 - used, adj.delta));
      rubricScore += allowed;
      chapterPositiveCap.set(adj.chapterNumber, used + allowed);
    } else {
      const dim = adj.dimension;
      const usedNeg = dimensionNegativeUsed.get(dim) ?? 0;
      const remainingCap = Math.max(0, 1.5 - usedNeg);
      const deduction = Math.min(remainingCap, Math.abs(adj.delta));
      rubricScore -= deduction;
      dimensionNegativeUsed.set(dim, usedNeg + deduction);
    }
  }
  rubricScore = Math.max(0, Math.min(10, Math.round(rubricScore * 100) / 100));

  const blendedUncapped =
    Math.round(
      (deterministicReport.deterministicBaseScore * 0.4 + rubricScore * 0.6) *
        100,
    ) / 100;
  const finalScore = Math.min(
    blendedUncapped,
    deterministicReport.hardCeilingCap,
  );

  return {
    deterministicReport,
    rubricRawScore: rubricScore,
    blendedUncappedScore: blendedUncapped,
    finalScore: Math.round(finalScore * 100) / 100,
    appliedCeilingCap: deterministicReport.hardCeilingCap,
    ceilingReasons: deterministicReport.ceilingReasons,
  };
}

/**
 * Renders the standardized Layer 2 Evidence-Anchored Deduction Rubric prompt for external
 * multi-agent blind audits so every reviewer uses the exact same calibrated yardstick.
 */
export function buildCalibratedAuditRubricPrompt(
  deterministicReport: BookDeterministicMetrics,
): string {
  return [
    "【客观校准评审协议（废除主观印象打分，严格执行基准 7.0 证据扣分制）】",
    "1. 你是缺陷取证官，禁止先凭总体印象打 8~9 分或 3~4 分！所有评审统一从基准分 **7.0 分** 起算。",
    "2. 任何加分或扣分都**必须**附上精确 `[Ch.X + 原文逐字引用]`，无原文证据的增减分一律作废。",
    "3. 统一扣分/加分档位：",
    "   - 检出 1 处多重定语堆砌/用力过猛/语义冲突修饰（如'隐约...极为显眼的浅酒窝'）: -0.3",
    "   - 检出 1 处潜台词变辩论赛/排比说教吵架（角色替作者剖析动机）: -0.5",
    "   - 检出 1 处跨章动作悬念蒸发或大跳步硬接前晚即时动作: -1.5",
    "   - 检出 1 处前后硬设定矛盾（道具来历互斥、年级错乱、同卷重复大场面如两次全校广播喊话）: -1.0",
    "   - 检出 1 处极具留白张力/非套路生动对话或真实心动细节: +0.2（每章封顶 +0.2）",
    "4. Layer 1 程序确定性底座已测出以下不可篡改客观指标（占最终总分 40%）：",
    `   - 底座分：${deterministicReport.deterministicBaseScore}/10 | 木桶硬封顶：${deterministicReport.hardCeilingCap}/10`,
    `   - 均字数 ${deterministicReport.avgWordCount}（上限 ${deterministicReport.targetWordRange[1]}，超标 ${deterministicReport.wordCountOverflowChapters.length} 章）| 对白均值 ${Math.round(deterministicReport.avgDialogueRatio * 100)}%`,
    `   - 多重定语 ${deterministicReport.avgModifierStackPer1k}/千字 | 程度副词 ${deterministicReport.avgIntensifierPer1k}/千字 | 高烈度动词 ${deterministicReport.avgMelodramaVerbPer1k}/千字`,
    `   - 元话术泄露 ${deterministicReport.metaLeakChapters.length} 章 | 跳步断层 ${deterministicReport.timeJumpHookCollisions.length} 处 | 日历断层 ${deterministicReport.calendarDiscontinuities.length} 处`,
    ...(deterministicReport.ceilingReasons.length > 0
      ? [`   - 生效封顶项：${deterministicReport.ceilingReasons.join("；")}`]
      : []),
  ].join("\n");
}
