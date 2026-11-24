import type {
  ChapterDigestRecord,
  ChapterRecord,
  ConstitutionRecord,
  RepetitionGuardReport,
} from "../domain/index.js";

const COMMON_CLICHE_CANDIDATES = [
  "嘴角微扬",
  "倒吸一口凉气",
  "恐怖如斯",
  "眼中闪过一丝",
  "空气仿佛凝固",
  "瞳孔骤缩",
  "冷笑一声",
  "不可思议",
];

export class RepetitionGuardAnalyzer {
  computeRepetitionGuard(options: {
    recentDigests: ChapterDigestRecord[];
    recentChapters: ChapterRecord[];
    constitution?: ConstitutionRecord;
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

    return {
      recentTropeTagsToAvoid,
      recentOpeningPatternsToAvoid: recentOpenings.slice(-3),
      recentEndingHooksToAvoid: recentEndings.slice(-3),
      overusedPhrasesToBan: Array.from(overusedPhrasesToBan),
    };
  }
}
