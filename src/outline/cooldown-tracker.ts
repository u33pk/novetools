import type {
  ChapterDigestRecord,
  ChapterRecord,
  MotifBudgetItem,
  StageLocationSpec,
} from "../domain/index.js";

export interface RuntimeOutlineGuards {
  bannedActionTags: string[];
  cooledMotifLabels: string[];
  forcedStageCandidates: string[];
  recentStageIds: string[];
  forceTimeSkipDirective?: string;
}

const DEFAULT_ACTION_COOLDOWNS: Record<string, number> = {
  SIGN_AGREEMENT: 5,
  THIRD_PARTY_INTRUSION: 6,
  PUBLIC_CONFRONTATION: 4,
  CONFESSION_OR_KISS: 5,
  HOSPITAL_OR_RESCUE: 6,
};

/**
 * Computes deterministic runtime guards from recent chapters/digests so the Director
 * cannot repeat signature actions, stale room locations, or depleted motifs.
 */
export function computeRuntimeOutlineGuards(options: {
  targetChapterNumber: number;
  recentChapters: ChapterRecord[];
  recentDigests: ChapterDigestRecord[];
  stageCatalog?: StageLocationSpec[];
  motifBudget?: MotifBudgetItem[];
  maxConsecutiveSameStage?: number;
}): RuntimeOutlineGuards {
  const targetCh = options.targetChapterNumber;
  const maxSameStage = options.maxConsecutiveSameStage ?? 2;

  // 1. Action cooldowns from recent digests tropeTags
  const bannedActions = new Set<string>();
  for (const digest of options.recentDigests) {
    const gap = targetCh - digest.chapterNumber;
    for (const rawTag of digest.tropeTags ?? []) {
      const normalized = rawTag.trim().toUpperCase();
      const cooldown = DEFAULT_ACTION_COOLDOWNS[normalized];
      if (cooldown !== undefined && gap < cooldown) {
        bannedActions.add(`${normalized} (Ch.${digest.chapterNumber}已用，冷却${cooldown}章)`);
      }
      if (
        (rawTag.includes("签") || rawTag.includes("协议")) &&
        gap < DEFAULT_ACTION_COOLDOWNS.SIGN_AGREEMENT!
      ) {
        bannedActions.add(`SIGN_AGREEMENT (Ch.${digest.chapterNumber}刚签署协议，禁止连续签约)`);
      }
      if (
        (rawTag.includes("推门") || rawTag.includes("搅局") || rawTag.includes("闯入")) &&
        gap < DEFAULT_ACTION_COOLDOWNS.THIRD_PARTY_INTRUSION!
      ) {
        bannedActions.add(`THIRD_PARTY_INTRUSION (Ch.${digest.chapterNumber}刚反派打断)`);
      }
    }
  }

  // 2. Stage rotation from recent chapters exitAnchor.locationId
  const recentStageIds = options.recentChapters
    .slice()
    .sort((a, b) => a.chapterNumber - b.chapterNumber)
    .map((c) => c.exitAnchor.locationId)
    .filter(Boolean);

  let forcedStageCandidates: string[] = [];
  if (recentStageIds.length >= maxSameStage) {
    const tail = recentStageIds.slice(-maxSameStage);
    const allSame = tail.every((id) => id === tail[0]);
    if (allSame && tail[0]) {
      const saturatedStage = tail[0];
      const candidates = (options.stageCatalog ?? [])
        .filter((s) => s.entityId !== saturatedStage)
        .map((s) => `${s.entityId}(${s.name})`);
      forcedStageCandidates =
        candidates.length > 0
          ? candidates
          : [`必须迁出已连续停留 ${maxSameStage} 章的舞台 ${saturatedStage}`];
    }
  }

  // 3. Motif cooldown / budget exhaustion from recent chapters prose
  const cooledMotifs = new Set<string>();
  const sortedChapters = options.recentChapters
    .slice()
    .sort((a, b) => a.chapterNumber - b.chapterNumber);
  const lastTwoChapters = sortedChapters.slice(-2);

  for (const motif of options.motifBudget ?? []) {
    const hitInLastTwo = lastTwoChapters.filter((c) =>
      c.content.includes(motif.label),
    ).length;
    if (hitInLastTwo >= 2) {
      cooledMotifs.add(motif.label);
      continue;
    }

    const totalRecentHits = sortedChapters
      .slice(-Math.max(motif.cooldownChapters, 6))
      .filter((c) => c.content.includes(motif.label)).length;
    if (
      totalRecentHits >=
      Math.max(2, Math.ceil(motif.maxAppearancesPer30Chapters / 2))
    ) {
      cooledMotifs.add(motif.label);
    }
  }

  // 4. Time-stagnation guard: prevent staying in the same day/period across >2 consecutive chapters
  let forceTimeSkipDirective: string | undefined;
  if (lastTwoChapters.length >= 2) {
    const c1 = lastTwoChapters[0]!;
    const c2 = lastTwoChapters[1]!;
    const sameDay = c1.exitAnchor.storyTime.day === c2.exitAnchor.storyTime.day;
    const samePeriod =
      (c1.exitAnchor.storyTime.period ?? c1.exitAnchor.storyTime.label) ===
      (c2.exitAnchor.storyTime.period ?? c2.exitAnchor.storyTime.label);
    const threeOnSameDay =
      sortedChapters.length >= 3 &&
      sortedChapters
        .slice(-3)
        .every(
          (c) =>
            c.exitAnchor.storyTime.day ===
            c2.exitAnchor.storyTime.day,
        );
    if ((sameDay && samePeriod) || threeOnSameDay) {
      forceTimeSkipDirective = `前序章节已连续滞留在第 ${c2.exitAnchor.storyTime.day} 天（${c2.exitAnchor.storyTime.period ?? c2.exitAnchor.storyTime.label}），本章严禁再写“0秒/几分钟无缝衔接”！必须设计合理的时间留白（推进至下一时段或第 ${c2.exitAnchor.storyTime.day + 1} 天）并切换至新的生活或行动舞台。`;
    }
  }

  return {
    bannedActionTags: Array.from(bannedActions),
    cooledMotifLabels: Array.from(cooledMotifs),
    forcedStageCandidates,
    recentStageIds,
    forceTimeSkipDirective,
  };
}
