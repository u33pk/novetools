import type {
  ArcPlan,
  ChapterOutlineCard,
  DryRunOutlineReport,
  DryRunViolation,
  GenreBeatTemplate,
  MotifBudgetItem,
} from "../domain/index.js";

function parseCalendarMonth(label?: string): number | undefined {
  if (!label) return undefined;
  const num = /(\d{1,2})\s*月/.exec(label);
  if (num) {
    const m = Number(num[1]);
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
  const cn = /(十二|十一|[正一二三四五六七八九十腊])月/.exec(label);
  if (cn && cn[1] && map[cn[1]]) {
    return map[cn[1]];
  }
  return undefined;
}

function forwardMonthDiff(prevMonth: number, nextMonth: number): number {
  const diff = nextMonth - prevMonth;
  return diff >= 0 ? diff : diff + 12;
}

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

  // 5. Lead / Ensemble interaction & primary delta cadence
  const leads = options?.leadEntityIds ?? [];
  const isRomanceTemplate = template.templateId === "romance_v1";
  let leadInteractionCount = 0;
  let consecutiveNoPrimaryDelta = 0;
  const primaryFacetKeys = new Set(
    template.requiredFacetSeeds.map((f) => f.facetKey),
  );

  for (const card of sortedCards) {
    const participants = Array.isArray(card.participantIds)
      ? card.participantIds
      : [];
    const hasInteraction = isRomanceTemplate
      ? leads.length >= 2
        ? leads.slice(0, 2).every((id) => participants.includes(id))
        : participants.length >= 2
      : participants.length >= 2;
    if (hasInteraction) {
      leadInteractionCount += 1;
    }

    const advancesPrimary = (card.plannedDeltas ?? []).some((d) =>
      isRomanceTemplate
        ? d.dimension === "relationship" ||
          (d.facetKey !== undefined && primaryFacetKeys.has(d.facetKey))
        : d.irreversibility !== "elastic" &&
          (d.dimension === "standing" ||
            d.dimension === "knowledge" ||
            d.dimension === "belief" ||
            d.dimension === "possession" ||
            d.dimension === "vitality" ||
            d.dimension === "relationship" ||
            (d.facetKey !== undefined && primaryFacetKeys.has(d.facetKey))),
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
          message: isRomanceTemplate
            ? `连续 ${consecutiveNoPrimaryDelta} 章未推进核心关系/情感主轴 Delta（防止纯事业线跑偏空转）`
            : `连续 ${consecutiveNoPrimaryDelta} 章未推进核心主线/势力/情报/冲突 Delta（防止剧情原地空转）`,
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
      message: isRomanceTemplate
        ? `双主角有效互动占比仅 ${(leadInteractionRatio * 100).toFixed(0)}%，低于模板要求 ${(template.structuralRules.minLeadInteractionRatio * 100).toFixed(0)}%`
        : `多角色有效对手戏占比仅 ${(leadInteractionRatio * 100).toFixed(0)}%，低于模板要求 ${(template.structuralRules.minLeadInteractionRatio * 100).toFixed(0)}%`,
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

  // 7. Time progression, opening/ending variety, jump-seam closure, calendar continuity & arc timeSpanBudget adherence
  let prevTargetDay: number | undefined;
  let prevCard: ChapterOutlineCard | undefined;
  let consecutiveSameOpening = 0;
  let prevOpeningMode = "";
  let consecutiveDramaticHook = 0;
  let consecutiveSceneryOpening = 0;

  for (const card of sortedCards) {
    const isParallel = card.povConfig?.povMode === "parallel_cutaway";
    const tDay = card.targetStoryTime?.day;
    if (typeof tDay === "number" && !Number.isNaN(tDay)) {
      if (prevTargetDay !== undefined && !isParallel && tDay < prevTargetDay) {
        violations.push({
          ruleId: "OUTLINE_TIME_REGRESSION",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章非平行视角切入，但 targetStoryTime.day=${tDay} 倒退至前一章 (${prevTargetDay}) 之前`,
        });
      }

      // Check jump-seam closure: if current chapter jumps >= 7 days or uses routine_skip/time_jump_montage,
      // previous chapter MUST close its immediate scene instead of leaving dramatic_hook / unresolved_action.
      if (prevCard && prevTargetDay !== undefined && !isParallel) {
        const dayGap = tDay - prevTargetDay;
        const isJumpChapter =
          card.timeFlowMode === "routine_skip" ||
          card.timeFlowMode === "time_jump_montage" ||
          dayGap >= 7;
        const prevEnding = prevCard.endingMode ?? "quiet_cut";
        if (
          isJumpChapter &&
          (prevEnding === "dramatic_hook" || prevEnding === "unresolved_action")
        ) {
          violations.push({
            ruleId: "TIME_JUMP_UNCLOSED_PREV_HOOK",
            chapterNumber: prevCard.chapterNumber,
            arcId: prevCard.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章将进行时间跳步 (${card.timeFlowMode ?? "time_jump"}, +${dayGap}天)，第 ${prevCard.chapterNumber} 章严禁以 ${prevEnding} 留下未决即时动作悬念，必须改为 quiet_cut 或 dialogue_cutoff 本章收口`,
          });
        }

        // Check calendarHint month vs dayGap consistency
        const prevM = parseCalendarMonth(prevCard.targetStoryTime?.calendarHint);
        const currM = parseCalendarMonth(card.targetStoryTime?.calendarHint);
        if (prevM !== undefined && currM !== undefined) {
          const mGap = forwardMonthDiff(prevM, currM);
          if (dayGap <= 5 && mGap >= 2 && mGap <= 10) {
            violations.push({
              ruleId: "CALENDAR_DAY_DISCONTINUITY",
              chapterNumber: card.chapterNumber,
              arcId: card.arcId,
              severity: "blocker",
              message: `第 ${prevCard.chapterNumber} 章 (${prevCard.targetStoryTime?.calendarHint}, Day ${prevTargetDay}) 到第 ${card.chapterNumber} 章 (${card.targetStoryTime?.calendarHint}, Day ${tDay}) 仅隔 ${dayGap} 天却跨越 ${mGap} 个月，日历标签与天数断层`,
            });
          }
        }
      }

      if (!isParallel) {
        prevTargetDay = tDay;
      }
    }
    if (!isParallel) {
      prevCard = card;
    }

    const op = card.openingMode ?? "mid_action";
    if (op === prevOpeningMode) {
      consecutiveSameOpening += 1;
      if (consecutiveSameOpening >= 3) {
        violations.push({
          ruleId: "REPETITIVE_OPENING_MODE",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `连续 ${consecutiveSameOpening} 章开篇模式同为 "${op}"，必须穿插动作中段/对话切入/结果切入`,
        });
      }
    } else {
      prevOpeningMode = op;
      consecutiveSameOpening = 1;
    }

    if (op === "slice_of_life_detail") {
      consecutiveSceneryOpening += 1;
      if (consecutiveSceneryOpening >= 2) {
        violations.push({
          ruleId: "CONSECUTIVE_SLICE_OPENING",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "warning",
          message: `第 ${card.chapterNumber} 章连续采用生活细节起手，建议改用对话直入或动作进行中开场`,
        });
      }
    } else {
      consecutiveSceneryOpening = 0;
    }

    const ed = card.endingMode ?? "quiet_cut";
    if (ed === "dramatic_hook") {
      consecutiveDramaticHook += 1;
      if (consecutiveDramaticHook >= 3) {
        violations.push({
          ruleId: "FORCED_CONSECUTIVE_HOOKS",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `连续 ${consecutiveDramaticHook} 章强行以 dramatic_hook 收尾，连续叙事日常/过渡章应使用 quiet_cut 或 dialogue_cutoff`,
        });
      }
    } else {
      consecutiveDramaticHook = 0;
    }
  }

  for (const arc of arcs) {
    const budget = arc.timeSpanBudget;
    if (!budget) continue;
    const expectedSpan = budget.expectedEndDay - budget.expectedStartDay;
    if (expectedSpan < 10) continue;
    const arcCards = sortedCards.filter(
      (c) =>
        c.arcId === arc.arcId ||
        (c.chapterNumber >= arc.chapterRange[0] &&
          c.chapterNumber <= arc.chapterRange[1]),
    );
    const datedDays = arcCards
      .map((c) => c.targetStoryTime?.day)
      .filter((d): d is number => typeof d === "number" && !Number.isNaN(d));
    if (datedDays.length >= 2) {
      const coveredSpan = Math.max(...datedDays) - Math.min(...datedDays);
      if (coveredSpan < Math.max(3, Math.floor(expectedSpan * 0.35))) {
        violations.push({
          ruleId: "ARC_TIME_COLLAPSE",
          arcId: arc.arcId,
          severity: "blocker",
          message: `幕 "${arc.title}" 预算跨越 ${expectedSpan} 天，但章卡 targetStoryTime 仅推进 ${coveredSpan} 天，必须安排 routine_skip / time_jump_montage 拉开真实时间感`,
        });
      }
    }
  }

  for (let i = 1; i < arcs.length; i++) {
    const prevArc = arcs[i - 1]!;
    const currArc = arcs[i]!;
    if (!prevArc.timeSpanBudget || !currArc.timeSpanBudget) continue;
    const dayGap =
      currArc.timeSpanBudget.expectedStartDay -
      prevArc.timeSpanBudget.expectedEndDay;
    const prevM = parseCalendarMonth(prevArc.timeSpanBudget.endCalendarLabel);
    const currM = parseCalendarMonth(currArc.timeSpanBudget.startCalendarLabel);
    if (prevM !== undefined && currM !== undefined) {
      const mGap = forwardMonthDiff(prevM, currM);
      if (dayGap <= 5 && mGap >= 2 && mGap <= 10) {
        violations.push({
          ruleId: "CALENDAR_DAY_DISCONTINUITY",
          arcId: currArc.arcId,
          severity: "blocker",
          message: `跨幕日历断层：${prevArc.arcId} 结束于 Day ${prevArc.timeSpanBudget.expectedEndDay}(${prevArc.timeSpanBudget.endCalendarLabel})，${currArc.arcId} 始于 Day ${currArc.timeSpanBudget.expectedStartDay}(${currArc.timeSpanBudget.startCalendarLabel})，仅隔 ${dayGap} 天却跨越 ${mGap} 个月`,
        });
      }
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
