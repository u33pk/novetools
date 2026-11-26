import type {
  ArcPlan,
  ChapterOutlineCard,
  DryRunOutlineReport,
  DryRunViolation,
  GenreBeatTemplate,
  MotifBudgetItem,
} from "../domain/index.js";

/**
 * Pure deterministic outline dry-run checker.
 * Validates chapter cards BEFORE any prose chapter is written:
 * 1. Every chapter must advance >= 1 irreversible or info_shift StateDelta
 * 2. Action cooldown (e.g., SIGN_AGREEMENT >= 5 ch, INTRUSION >= 6 ch)
 * 3. Stage rotation (no same physical room > maxConsecutiveSameStage chapters; >=4 distinct stages)
 * 4. Emotion curve wave (no 3 consecutive flat intensity chapters; >=1 peak >=4 per arc)
 * 5. Genre structural rules (e.g. romance_v1 lead interaction >=60%, no >2 consecutive 0-romance chapters)
 * 6. Motif budget cooldown
 */
export function checkOutlineDryRun(
  cards: ChapterOutlineCard[],
  arcs: ArcPlan[],
  template: GenreBeatTemplate,
  options?: {
    maxConsecutiveSameStage?: number;
    motifBudget?: MotifBudgetItem[];
    leadEntityIds?: string[];
  },
): DryRunOutlineReport {
  const violations: DryRunViolation[] = [];
  const sortedCards = [...cards].sort((a, b) => a.chapterNumber - b.chapterNumber);
  const maxSameStage = options?.maxConsecutiveSameStage ?? 2;

  if (sortedCards.length === 0) {
    return {
      passed: false,
      attempts: 1,
      totalChaptersChecked: 0,
      distinctStagesCount: 0,
      leadInteractionRatio: 0,
      irreversibleDeltaRatio: 0,
      violations: [
        {
          ruleId: "EMPTY_DRY_RUN",
          severity: "blocker",
          message: "大纲预演未产出任何 ChapterOutlineCard",
        },
      ],
    };
  }

  // 1. StateDelta irreversibility coverage
  let chaptersWithNonElastic = 0;
  for (const card of sortedCards) {
    const nonElastic = (card.plannedDeltas ?? []).filter(
      (d) => d.irreversibility !== "elastic",
    );
    if (nonElastic.length >= 1) {
      chaptersWithNonElastic += 1;
    } else {
      violations.push({
        ruleId: "CHAPTER_NO_IRREVERSIBLE_DELTA",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章缺少不可逆变化或实质信息差推进 (plannedDeltas 均为 elastic 或为空)`,
      });
    }
  }

  // 2. Stage rotation & distinct stages
  const distinctStages = new Set<string>();
  let consecutiveStageCount = 0;
  let prevStageId = "";
  for (const card of sortedCards) {
    if (card.stageId) {
      distinctStages.add(card.stageId);
    }
    if (card.stageId && card.stageId === prevStageId) {
      consecutiveStageCount += 1;
      if (consecutiveStageCount > maxSameStage) {
        violations.push({
          ruleId: "STAGE_STAGNATION",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `舞台 "${card.stageId}" 连续停留 ${consecutiveStageCount} 章，超出上限 ${maxSameStage} 章`,
        });
      }
    } else {
      prevStageId = card.stageId;
      consecutiveStageCount = 1;
    }
  }

  const minDistinctStages = sortedCards.length >= 8 ? 4 : Math.min(3, sortedCards.length);
  if (distinctStages.size < minDistinctStages) {
    violations.push({
      ruleId: "INSUFFICIENT_STAGE_DIVERSITY",
      severity: "blocker",
      message: `预演覆盖 ${sortedCards.length} 章仅使用了 ${distinctStages.size} 个不同舞台（至少需 ${minDistinctStages} 个）`,
    });
  }

  // 3. Signature action cooldowns
  const lastActionChapter = new Map<string, number>();
  const actionCooldownRules: Record<string, number> = {
    SIGN_AGREEMENT: 5,
    THIRD_PARTY_INTRUSION: 6,
    PUBLIC_CONFRONTATION: 4,
    CONFESSION_OR_KISS: 5,
    HOSPITAL_OR_RESCUE: 6,
  };
  for (const card of sortedCards) {
    for (const rawTag of card.signatureActionTags ?? []) {
      const tag = rawTag.trim().toUpperCase();
      if (!tag) continue;
      const cooldown = actionCooldownRules[tag] ?? 4;
      const prevCh = lastActionChapter.get(tag);
      if (prevCh !== undefined && card.chapterNumber - prevCh < cooldown) {
        violations.push({
          ruleId: "ACTION_COOLDOWN_VIOLATED",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `核心动作标签 ${tag} 在第 ${prevCh} 章刚使用过，第 ${card.chapterNumber} 章复现未满冷却期 (${cooldown} 章)`,
        });
      }
      lastActionChapter.set(tag, card.chapterNumber);
    }
  }

  // 4. Emotion curve wave checks
  let flatCount = 1;
  for (let i = 1; i < sortedCards.length; i++) {
    const prev = sortedCards[i - 1]!;
    const curr = sortedCards[i]!;
    const prevInt = prev.emotionTarget?.intensity ?? 2;
    const currInt = curr.emotionTarget?.intensity ?? 2;
    if (currInt === prevInt) {
      flatCount += 1;
      if (flatCount > template.structuralRules.maxConsecutiveFlatEmotionChapters) {
        violations.push({
          ruleId: "EMOTION_CURVE_FLAT",
          chapterNumber: curr.chapterNumber,
          arcId: curr.arcId,
          severity: "blocker",
          message: `连续 ${flatCount} 章情绪强度停滞在 ${currInt} 级，缺乏波浪起伏`,
        });
      }
    } else {
      flatCount = 1;
    }

    if (
      curr.conflictType &&
      curr.conflictType === prev.conflictType &&
      template.structuralRules.maxConsecutiveSameConflictType <= 1
    ) {
      violations.push({
        ruleId: "CONSECUTIVE_SAME_CONFLICT",
        chapterNumber: curr.chapterNumber,
        arcId: curr.arcId,
        severity: "warning",
        message: `第 ${curr.chapterNumber} 章与前章冲突类型同构 (${curr.conflictType})`,
      });
    }
  }

  // Per-arc emotion peak check
  for (const arc of arcs) {
    const arcCards = sortedCards.filter(
      (c) =>
        c.arcId === arc.arcId ||
        (c.chapterNumber >= arc.chapterRange[0] &&
          c.chapterNumber <= arc.chapterRange[1]),
    );
    if (arcCards.length === 0) continue;
    const peakCount = arcCards.filter(
      (c) => (c.emotionTarget?.intensity ?? 0) >= 4,
    ).length;
    if (peakCount < template.structuralRules.emotionCurveMinPeakPerArc) {
      violations.push({
        ruleId: "ARC_MISSING_EMOTION_PEAK",
        arcId: arc.arcId,
        severity: "blocker",
        message: `幕 "${arc.title}" (${arc.arcId}) 缺乏情绪峰值章节 (intensity >= 4)`,
      });
    }
  }

  // 5. Romance/lead interaction & primary delta cadence
  const leads = options?.leadEntityIds ?? [];
  let leadInteractionCount = 0;
  let consecutiveNoPrimaryDelta = 0;
  const primaryFacetKeys = new Set(
    template.requiredFacetSeeds.map((f) => f.facetKey),
  );

  for (const card of sortedCards) {
    const participants = Array.isArray(card.participantIds)
      ? card.participantIds
      : [];
    const hasBothLeads =
      leads.length >= 2
        ? leads.slice(0, 2).every((id) => participants.includes(id))
        : participants.length >= 2;
    if (hasBothLeads) {
      leadInteractionCount += 1;
    }

    const advancesPrimary = (card.plannedDeltas ?? []).some(
      (d) =>
        d.dimension === "relationship" ||
        (d.facetKey !== undefined && primaryFacetKeys.has(d.facetKey)),
    );
    if (advancesPrimary) {
      consecutiveNoPrimaryDelta = 0;
    } else {
      consecutiveNoPrimaryDelta += 1;
      if (
        consecutiveNoPrimaryDelta >
        template.structuralRules.maxChaptersWithoutPrimaryDelta
      ) {
        violations.push({
          ruleId: "PRIMARY_THREAD_STALLED",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `连续 ${consecutiveNoPrimaryDelta} 章未推进核心关系/情感主轴 Delta（防止纯事业线跑偏空转）`,
        });
      }
    }
  }

  const leadInteractionRatio =
    sortedCards.length > 0 ? leadInteractionCount / sortedCards.length : 0;
  if (leadInteractionRatio < template.structuralRules.minLeadInteractionRatio) {
    violations.push({
      ruleId: "LOW_LEAD_INTERACTION_RATIO",
      severity: "blocker",
      message: `双主角有效互动占比仅 ${(leadInteractionRatio * 100).toFixed(0)}%，低于模板要求 ${(template.structuralRules.minLeadInteractionRatio * 100).toFixed(0)}%`,
    });
  }

  // 6. Motif cooldown check
  const motifCooldowns = new Map<string, number>();
  for (const m of options?.motifBudget ?? []) {
    motifCooldowns.set(m.label, m.cooldownChapters);
  }
  const lastMotifChapter = new Map<string, number>();
  for (const card of sortedCards) {
    for (const label of card.motifLabelsUsed ?? []) {
      const cd = motifCooldowns.get(label) ?? 3;
      const prev = lastMotifChapter.get(label);
      if (prev !== undefined && card.chapterNumber - prev < cd) {
        violations.push({
          ruleId: "MOTIF_COOLDOWN_VIOLATED",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "warning",
          message: `意象 "${label}" 在第 ${prev} 章后仅隔 ${card.chapterNumber - prev} 章再次安排（建议冷却 >= ${cd} 章）`,
        });
      }
      lastMotifChapter.set(label, card.chapterNumber);
    }
  }

  const hasBlocker = violations.some((v) => v.severity === "blocker");
  return {
    passed: !hasBlocker,
    attempts: 1,
    totalChaptersChecked: sortedCards.length,
    distinctStagesCount: distinctStages.size,
    leadInteractionRatio: Math.round(leadInteractionRatio * 100) / 100,
    irreversibleDeltaRatio:
      Math.round((chaptersWithNonElastic / sortedCards.length) * 100) / 100,
    violations,
  };
}
