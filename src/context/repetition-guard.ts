import type {
  ChapterDigestRecord,
  ChapterRecord,
  ConfirmedRevealRecord,
  ConstitutionRecord,
  MotifBudgetItem,
  RepetitionGuardReport,
  StageLocationSpec,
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
];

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
    });

    for (const motif of outlineGuards.cooledMotifLabels) {
      overusedPhrasesToBan.add(`${motif} (意象冷却期内，本章禁止出现)`);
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
