import type {
  ChapterDigestRecord,
  ChapterRecord,
  ConfirmedRevealRecord,
  ConstitutionRecord,
  MotifBudgetItem,
  RepetitionGuardReport,
  StageLocationSpec,
  StageRotationPolicy,
} from "../domain/index.js";
import { computeRuntimeOutlineGuards } from "../outline/index.js";

const COMMON_CLICHE_CANDIDATES = [
  "嘴角微扬",
  "倒吸一口凉气",
  "恐怖如斯",
  "眼中闪过一丝",
  "空气仿佛凝固",
  "瞳孔骤缩",
  "冷笑一声",
  "不可思议",
  "微不可察地",
  "指节泛白",
  "下颌线紧绷",
  "眼皮都没抬",
];

const RECURRING_STOP_CHARS_RE =
  /[的了是在不我有他她它这那就都也还又把被给让对从到和与及之而但可要会能去来个一二三四五六七八九十百千万两没无很最更已却正只才刚便并所于以因为所以如果虽然]/;

/**
 * Genre-agnostic detector for character signature props or verbal/action tics
 * repeated across >= 4 of the last 6 chapters (e.g. "黄铜怀表", "怀表咔哒", "结了厚冰").
 */
function detectOverusedSignatureTics(
  recentChapters: ChapterRecord[],
  knownEntityNames: string[] = [],
): Array<{ phrase: string; chapterCount: number }> {
  const windowChs = recentChapters.slice(-6);
  if (windowChs.length < 4) return [];

  const entitySet = new Set(
    knownEntityNames.map((n) => n.trim()).filter((n) => n.length >= 2),
  );
  const docFreq = new Map<string, number>();

  for (const ch of windowChs) {
    const seenInChapter = new Set<string>();
    const runs = ch.content.match(/[\u4e00-\u9fa5]{3,10}/g) ?? [];
    for (const run of runs) {
      for (const n of [4, 3]) {
        if (run.length < n) continue;
        for (let i = 0; i <= run.length - n; i++) {
          const gram = run.slice(i, i + n);
          if (seenInChapter.has(gram)) continue;
          if (RECURRING_STOP_CHARS_RE.test(gram)) continue;
          let overlapsEntity = false;
          for (const ename of entitySet) {
            if (ename.includes(gram) || gram.includes(ename)) {
              overlapsEntity = true;
              break;
            }
          }
          if (overlapsEntity) continue;
          seenInChapter.add(gram);
          docFreq.set(gram, (docFreq.get(gram) ?? 0) + 1);
        }
      }
    }
  }

  const threshold = Math.max(4, Math.ceil(windowChs.length * 0.67));
  const candidates = Array.from(docFreq.entries())
    .filter(([, count]) => count >= threshold)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);

  // Deduplicate overlapping substrings (sharing any >=2 consecutive chars) & prefer tail-aligned nouns/props
  const sharesTwoGram = (a: string, b: string): boolean => {
    for (let i = 0; i <= a.length - 2; i++) {
      if (b.includes(a.slice(i, i + 2))) return true;
    }
    return false;
  };
  const picked: Array<{ phrase: string; chapterCount: number }> = [];
  for (const [phrase, chapterCount] of candidates) {
    if (picked.length >= 5) break;
    if (picked.some((p) => sharesTwoGram(p.phrase, phrase))) {
      continue;
    }
    picked.push({ phrase, chapterCount });
  }
  return picked;
}

export class RepetitionGuardAnalyzer {
  computeRepetitionGuard(options: {
    targetChapterNumber?: number;
    recentDigests: ChapterDigestRecord[];
    volumeDigests?: ChapterDigestRecord[];
    knownEntityNames?: string[];
    recentChapters: ChapterRecord[];
    constitution?: ConstitutionRecord;
    stageCatalog?: StageLocationSpec[];
    motifBudget?: MotifBudgetItem[];
    maxConsecutiveSameStage?: number;
    stagePolicy?: StageRotationPolicy;
    confirmedReveals?: ConfirmedRevealRecord[];
  }): RepetitionGuardReport {
    const tropeCounts = new Map<string, number>();
    const recentOpenings: string[] = [];
    const recentEndings: string[] = [];

    for (const d of options.recentDigests.slice(-8)) {
      for (const tag of d.tropeTags) {
        tropeCounts.set(tag, (tropeCounts.get(tag) ?? 0) + 1);
      }
      if (d.openingPattern) {
        recentOpenings.push(`[Ch.${d.chapterNumber}] ${d.openingPattern}`);
      }
      if (d.endingHookType) {
        recentEndings.push(`[Ch.${d.chapterNumber}] ${d.endingHookType}`);
      }
    }

    const recentTropeTagsToAvoid = Array.from(tropeCounts.entries())
      .filter(([, count]) => count >= 2)
      .map(([tag, count]) => `${tag} (近8章已出现${count}次)`);

    const overusedPhrasesToBan = new Set<string>(
      options.constitution?.taboos ?? [],
    );

    const combinedRecentProse = options.recentChapters
      .map((c) => c.content)
      .join("\n");
    for (const phrase of COMMON_CLICHE_CANDIDATES) {
      const matches = combinedRecentProse.split(phrase).length - 1;
      if (matches >= 3) {
        overusedPhrasesToBan.add(`${phrase} (近期高频出现${matches}次，本章禁用)`);
      }
    }

    const targetChapterNumber =
      options.targetChapterNumber ??
      (options.recentDigests[options.recentDigests.length - 1]?.chapterNumber ?? 0) + 1;

    const outlineGuards = computeRuntimeOutlineGuards({
      targetChapterNumber,
      recentChapters: options.recentChapters,
      recentDigests: options.recentDigests,
      volumeDigests: options.volumeDigests,
      knownEntityNames: options.knownEntityNames,
      stageCatalog: options.stageCatalog,
      motifBudget: options.motifBudget,
      maxConsecutiveSameStage: options.maxConsecutiveSameStage,
      stagePolicy: options.stagePolicy,
    });

    for (const motif of outlineGuards.cooledMotifLabels) {
      overusedPhrasesToBan.add(`${motif} (意象冷却期内，本章禁止出现)`);
    }

    const overusedTics = detectOverusedSignatureTics(
      options.recentChapters,
      options.knownEntityNames,
    );
    for (const tic of overusedTics) {
      overusedPhrasesToBan.add(
        `${tic.phrase} (近期连续${tic.chapterCount}章高频打卡，本章禁用特写，改用眼神、口令或全新动作带过)`,
      );
    }

    const confirmedRevealsDoNotReplay = (options.confirmedReveals ?? []).map(
      (r) =>
        `[Ch.${r.confirmedChapter}已确认/${r.stage}] ${r.title}：${r.semanticSummary}（严禁退回重新公审或科普解说，只可写后续后果与人物代价）`,
    );

    return {
      recentTropeTagsToAvoid,
      recentOpeningPatternsToAvoid: recentOpenings.slice(-3),
      recentEndingHooksToAvoid: recentEndings.slice(-3),
      overusedPhrasesToBan: Array.from(overusedPhrasesToBan),
      bannedActionTags: outlineGuards.bannedActionTags,
      forcedStageCandidates: outlineGuards.forcedStageCandidates,
      cooledMotifLabels: outlineGuards.cooledMotifLabels,
      ...(confirmedRevealsDoNotReplay.length > 0
        ? { confirmedRevealsDoNotReplay }
        : {}),
    };
  }
}
