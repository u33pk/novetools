import type {
  ChapterDigestRecord,
  ChapterRecord,
  MotifBudgetItem,
  StageLocationSpec,
  StageRotationPolicy,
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

const WILD_PROP_STOP_WORDS = new Set([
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
  "什么意思",
  "怎么回事",
  "手机屏",
  "下一秒",
]);

function detectWildOverusedProps(
  recentChapters: ChapterRecord[],
  knownExcludedNames: string[],
): string[] {
  if (recentChapters.length < 3) return [];
  const sorted = recentChapters
    .slice()
    .sort((a, b) => a.chapterNumber - b.chapterNumber)
    .slice(-5);
  const excludes = knownExcludedNames.filter((n) => n && n.length >= 2);
  const phraseChapters = new Map<string, Set<number>>();
  const stopCharRe =
    /[的了着过在是我你他她它们这那就有不也没都还要会能说看听想做去来把被让给向从又才只很太更最与和及并而或但却将把为以之其所]/;

  for (const ch of sorted) {
    const runs = ch.content.match(/[\u4e00-\u9fa5]{3,}/g) ?? [];
    for (const run of runs) {
      for (let len = 4; len >= 3; len--) {
        for (let i = 0; i <= run.length - len; i++) {
          const tok = run.slice(i, i + len);
          if (WILD_PROP_STOP_WORDS.has(tok) || stopCharRe.test(tok)) continue;
          if (excludes.some((name) => tok.includes(name) || name.includes(tok))) {
            continue;
          }
          let set = phraseChapters.get(tok);
          if (!set) {
            set = new Set<number>();
            phraseChapters.set(tok, set);
          }
          set.add(ch.chapterNumber);
        }
      }
    }
  }

  const lastThreeIds = sorted.slice(-3).map((c) => c.chapterNumber);
  const candidates: Array<{ phrase: string; count: number }> = [];
  for (const [phrase, chSet] of phraseChapters.entries()) {
    const inAllLastThree =
      lastThreeIds.length === 3 &&
      lastThreeIds.every((id) => chSet.has(id));
    if (inAllLastThree || chSet.size >= 4) {
      candidates.push({ phrase, count: chSet.size });
    }
  }

  // Prefer longer 4-char phrases over their 3-char substrings with equal/lower count
  candidates.sort((a, b) => b.count - a.count || b.phrase.length - a.phrase.length);
  const deduped: string[] = [];
  for (const c of candidates) {
    if (deduped.some((kept) => kept.includes(c.phrase) || c.phrase.includes(kept))) {
      continue;
    }
    deduped.push(c.phrase);
    if (deduped.length >= 4) break;
  }
  return deduped;
}

/**
 * Computes deterministic runtime guards from recent chapters/digests so the Director
 * cannot repeat signature actions, stale room locations, unregistered wild props,
 * or volume-level major set-pieces.
 */
export function computeRuntimeOutlineGuards(options: {
  targetChapterNumber: number;
  recentChapters: ChapterRecord[];
  recentDigests: ChapterDigestRecord[];
  volumeDigests?: ChapterDigestRecord[];
  knownEntityNames?: string[];
  stageCatalog?: StageLocationSpec[];
  motifBudget?: MotifBudgetItem[];
  maxConsecutiveSameStage?: number;
  stagePolicy?: StageRotationPolicy;
}): RuntimeOutlineGuards {
  const targetCh = options.targetChapterNumber;
  const maxSameStage = options.maxConsecutiveSameStage ?? 2;
  const stagePolicy: StageRotationPolicy =
    options.stagePolicy ?? "rotating_locations";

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

  // 1.5 Genre-agnostic volume-level major set-piece deduplication via structured `setpieceKey` & `SETPIECE:*` tags
  const ledgerDigests = options.volumeDigests ?? options.recentDigests;
  for (const digest of ledgerDigests) {
    if (digest.chapterNumber >= targetCh) continue;
    if (digest.setpieceKey?.trim()) {
      bannedActions.add(
        `SETPIECE:${digest.setpieceKey.trim()} (本卷第 ${digest.chapterNumber} 章已演过该大型公共场面，同卷严禁换皮重演！)`,
      );
    }
    for (const tag of digest.tropeTags ?? []) {
      const upper = tag.trim().toUpperCase();
      if (upper.startsWith("SETPIECE:") || upper.startsWith("MAJOR_REVEAL:")) {
        bannedActions.add(
          `${upper} (本卷第 ${digest.chapterNumber} 章已使用，同卷严禁重复上演！)`,
        );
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
  if (stagePolicy === "anchored_arena") {
    // Anchored arena: allow returning/staying in the main arena, only suggest switching dramatic focus zone
    if (recentStageIds.length >= 3) {
      const tail3 = recentStageIds.slice(-3);
      if (tail3.every((id) => id === tail3[0])) {
        forcedStageCandidates = [
          "当前处于固定主舞台模式（anchored_arena）：允许继续驻留主会场，但本章须切换戏剧焦点区（如演示台/茶歇走廊/后台密室/边缘席位）或转换议程节奏以防审美疲劳",
        ];
      }
    }
  } else if (recentStageIds.length >= maxSameStage) {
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

  // 3.5 Auto-cooldown for unregistered wild props spamming >=3 consecutive chapters
  const excludedNames = [
    ...(options.knownEntityNames ?? []),
    ...(options.stageCatalog ?? []).map((s) => s.name),
  ];
  for (const wildProp of detectWildOverusedProps(sortedChapters, excludedNames)) {
    cooledMotifs.add(wildProp);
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
      forceTimeSkipDirective = `前序章节已连续滞留在第 ${c2.exitAnchor.storyTime.day} 天（${c2.exitAnchor.storyTime.period ?? c2.exitAnchor.storyTime.label}）。除非大纲预演章卡明确标为 continuous_cluster 连续事件簇，否则请按大纲时间预算推进至新的日期与阶段，并切换生活或行动舞台。`;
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
