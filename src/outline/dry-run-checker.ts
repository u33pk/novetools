import {
  hydrateAndProjectPlanningState,
  type PlanningStateProjection,
} from "./planning-state.js";
import { resolveFacetGovernance } from "./registry.js";
import type {
  ArcPlan,
  ChapterOutlineCard,
  DryRunOutlineReport,
  DryRunViolation,
  FacetDefinition,
  GenreBeatTemplate,
  MotifBudgetItem,
  NarrativeFocus,
  NarrativeKeyEventPolicy,
  OutlineRegistry,
  StageLocationSpec,
  StageRotationPolicy,
  StateDeltaSpec,
  StatePredicateAssertion,
  TemporalFactRecord,
  VolumePlan,
} from "../domain/index.js";

function forwardMonthDiff(prevMonth: number, nextMonth: number): number {
  const diff = nextMonth - prevMonth;
  return diff >= 0 ? diff : diff + 12;
}

/** Compact, patch-ready rendering of a hard delta spec for allocation repair messages. */
export function describeAllocationSpec(d: StateDeltaSpec): string {
  return JSON.stringify({
    id: d.id,
    dimension: d.dimension,
    subjectId: d.subjectId,
    ...(d.objectId ? { objectId: d.objectId } : {}),
    ...(d.facetKey ? { facetKey: d.facetKey } : {}),
    ...(d.trackKey ? { trackKey: d.trackKey } : {}),
    toState: d.toState,
    ...(d.toStateKey ? { toStateKey: d.toStateKey } : {}),
    irreversibility: d.irreversibility,
    costOrTrigger: d.costOrTrigger,
  });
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
    stagePolicy?: StageRotationPolicy;
    motifBudget?: MotifBudgetItem[];
    leadEntityIds?: string[];
    unintroducedCharacterIds?: string[];
    /** v8 structural checks (DryRunChecker v2) */
    knownEntityIds?: Set<string>;
    knownStageIds?: Set<string>;
    deceasedEntityIds?: Set<string>;
    facetRegistry?: FacetDefinition[];
    outlineRegistry?: OutlineRegistry;
    historicalCards?: ChapterOutlineCard[];
    carryoverDeltas?: StateDeltaSpec[];
    volumePlan?: VolumePlan;
    enforceArcDeltaAllocation?: boolean;
    /** Optional committed/earlier chapter titles to prevent cross-arc duplicate working titles */
    existingWorkingTitles?: Set<string>;
    /** Optional genre-agnostic stageId -> zoneGroup map; activates spatial reachability checks only when >= 2 zones exist */
    stageZoneMap?: Map<string, string>;
    /** Optional protagonist entityId for parallel_cutaway exclusion & isolated zone travel checks */
    protagonistEntityId?: string;
    /** Optional starting zoneGroup of protagonist before sortedCards[0] */
    initialProtagonistZone?: string;
    keyEventPolicies?: NarrativeKeyEventPolicy[];
    narrativeFocus?: NarrativeFocus;
    characterEntityIds?: Set<string>;
    stageCatalog?: StageLocationSpec[];
    currentFacts?: TemporalFactRecord[];
    /** Optional pre-computed pure host projection to avoid duplicate projection work */
    precomputedProjection?: PlanningStateProjection;
  },
): DryRunOutlineReport {
  const violations: DryRunViolation[] = [];
  const sortedCards = [...cards].sort((a, b) => a.chapterNumber - b.chapterNumber);
  const maxSameStage = options?.maxConsecutiveSameStage ?? 2;
  const stagePolicy: StageRotationPolicy =
    options?.stagePolicy ??
    template.structuralRules.stagePolicy ??
    "rotating_locations";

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

  const seenDeltaAllocations = new Map<string, number>();
  for (const card of sortedCards) {
    for (const delta of card.plannedDeltas ?? []) {
      const deltaId = delta.id?.trim();
      if (!deltaId || deltaId === "NEW_LOCAL") continue;
      const previousChapter = seenDeltaAllocations.get(deltaId);
      if (previousChapter !== undefined) {
        violations.push({
          ruleId: "DUPLICATE_DELTA_ALLOCATION",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `Delta "${deltaId}" 同时分配给第 ${previousChapter} 章与第 ${card.chapterNumber} 章；每个 required Delta ID 只允许兑现一次，跨章推进必须新建本地 Delta`,
        });
      } else {
        seenDeltaAllocations.set(deltaId, card.chapterNumber);
      }
    }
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

  // 2. Stage rotation & distinct stages (supports both "rotating_locations" and "anchored_arena")
  const distinctStages = new Set<string>();
  const distinctFocusZones = new Set<string>();
  let consecutiveStageCount = 0;
  let prevStageId = "";
  let consecutiveFocusKeyCount = 0;
  let prevFocusKey = "";

  for (const card of sortedCards) {
    if (card.stageId) {
      distinctStages.add(card.stageId);
    }
    const focusZone = (card.dramaticFocusZone ?? "").trim();
    if (focusZone) {
      distinctFocusZones.add(focusZone);
    }

    if (stagePolicy === "anchored_arena") {
      // Anchored arena (summit hall / court / fixed headquarters): allow staying in main hall,
      // but guard against 3+ consecutive chapters stuck in the exact same focusZone + conflictType.
      const focusKey = `${card.stageId}::${focusZone || card.conflictType}`;
      if (focusKey === prevFocusKey) {
        consecutiveFocusKeyCount += 1;
        if (consecutiveFocusKeyCount >= 3) {
          violations.push({
            ruleId: "ARENA_FOCUS_STAGNATION",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `固定主舞台策略下连续 ${consecutiveFocusKeyCount} 章停留在同一焦点区/冲突形态 (${focusKey})，请切换 dramaticFocusZone（如演示台/茶歇走廊/闭门密室/后排席位）或转换议程冲突形态`,
          });
        }
      } else {
        prevFocusKey = focusKey;
        consecutiveFocusKeyCount = 1;
      }
    } else {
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
  }

  const minDistinctStages =
    stagePolicy === "anchored_arena"
      ? Math.min(2, sortedCards.length)
      : (template.structuralRules.minDistinctStagesPerArc ??
        (sortedCards.length >= 8 ? 4 : Math.min(3, sortedCards.length)));
  if (distinctStages.size < minDistinctStages) {
    violations.push({
      ruleId: "INSUFFICIENT_STAGE_DIVERSITY",
      severity: "blocker",
      message:
        stagePolicy === "anchored_arena"
          ? `固定主舞台预演覆盖 ${sortedCards.length} 章仅使用了 ${distinctStages.size} 个舞台（至少需 ${minDistinctStages} 个，如主会场 + 后台密室/驻地穿插呼吸）`
          : `预演覆盖 ${sortedCards.length} 章仅使用了 ${distinctStages.size} 个不同舞台（至少需 ${minDistinctStages} 个）`,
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
          severity: "warning",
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

  // 4.5 Three-Track pacing & Scene-Sequel checks (prevent high-intensity burnout & duplicate public reveals)
  let consecutiveHighIntensity = 0;
  for (const card of sortedCards) {
    const intensity = card.emotionTarget?.intensity ?? 2;
    const isBreather =
      card.pacingRole === "aftermath" || card.pacingRole === "daily_breather";
    if (!isBreather && (intensity >= 4 || card.pacingRole === "climax_cluster")) {
      consecutiveHighIntensity += 1;
      if (consecutiveHighIntensity >= 3) {
        violations.push({
          ruleId: "CONSECUTIVE_HIGH_INTENSITY_OVERLOAD",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `连续 ${consecutiveHighIntensity} 章维持高强度张力 (intensity>=4/climax_cluster) 且未穿插 aftermath 或 daily_breather 缓冲呼吸章，易造成读者认知疲劳，必须插入余波/试心/休整章`,
        });
      }
    } else {
      consecutiveHighIntensity = 0;
    }
  }

  // Structured shock markers drive sequel scheduling; prose summaries are not semantic evidence.
  for (let i = 0; i < sortedCards.length; i++) {
    const card = sortedCards[i]!;
    const hasMajorShock =
      (card.shockType !== undefined && card.shockType !== "none") ||
      (card.plannedDeltas ?? []).some(
        (d) =>
          d.dimension === "vitality" &&
          d.irreversibility === "irreversible" &&
          (d.toState === "dead" || d.toState === "eliminated"),
      );
    if (!hasMajorShock || i >= sortedCards.length - 1) continue;
    const nextTwo = sortedCards.slice(i + 1, i + 3);
    const hasSequelBeat = nextTwo.some(
      (n) =>
        n.pacingRole === "aftermath" ||
        n.pacingRole === "daily_breather" ||
        (n.emotionTarget?.intensity ?? 3) <= 3,
    );
    if (!hasSequelBeat) {
      violations.push({
        ruleId: "DEATH_WITHOUT_AFTERSHOCK_WINDOW",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "warning",
        message: `第 ${card.chapterNumber} 章出现重大折损/出局事件，但后续 1~2 章全为高烈度推进且无 aftermath/daily_breather 消化余波与人物反应`,
      });
    }
  }

  // Check duplicate major reveal/setpiece cards via structured keys first, then token overlap fallback
  const seenRevealKeys = new Map<string, number>();
  const seenSetpieceKeys = new Map<string, number>();
  for (const card of sortedCards) {
    if (card.revealUpdates?.length) continue;
    const rKey = card.revealTopicKey?.trim().toLowerCase();
    if (rKey) {
      const prevCh = seenRevealKeys.get(rKey);
      if (prevCh !== undefined && card.chapterNumber - prevCh > 1) {
        violations.push({
          ruleId: "DUPLICATE_MAJOR_REVEAL_CARD",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章与第 ${prevCh} 章共享同一揭示主题键 "${rKey}"，严禁重演同一底牌，必须升级为真相关闭退路后的新两难或代价后果`,
        });
      } else {
        seenRevealKeys.set(rKey, card.chapterNumber);
      }
    }
    const sKey = card.setpieceKey?.trim().toLowerCase();
    if (sKey) {
      const prevCh = seenSetpieceKeys.get(sKey);
      if (prevCh !== undefined) {
        violations.push({
          ruleId: "DUPLICATE_MAJOR_SETPIECE",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章与第 ${prevCh} 章安排了同构大型场面 "${sKey}"，同卷严禁换皮重演`,
        });
      } else {
        seenSetpieceKeys.set(sKey, card.chapterNumber);
      }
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

      // Check jump-seam closure: if current chapter crosses overnight/day boundary (dayGap >= 1)
      // or uses routine_skip/time_jump_montage, previous chapter MUST NOT leave an unclosed immediate
      // action hook (`unresolved_action` or overnight `dramatic_hook` without aftermath_cut handover).
      if (prevCard && prevTargetDay !== undefined && !isParallel) {
        const dayGap = tDay - prevTargetDay;

        // P0-3a. Scale-agnostic semantic consistency for `continuous_cluster`:
        // Regardless of whether a book spans 12 hours or 350 years, a continuous action cluster
        // ("紧接上一章的连续场景动作") cannot jump > 2 days. Larger skips must use routine_skip or time_jump_montage.
        if (card.timeFlowMode === "continuous_cluster" && dayGap > 2) {
          violations.push({
            ruleId: "CONTINUOUS_CLUSTER_DAY_GAP",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章标注为 continuous_cluster（连续即时动作簇），但距第 ${prevCard.chapterNumber} 章跨度达 +${dayGap} 天（连续簇上限 2 天），请改为 routine_skip 或 time_jump_montage 并规范前章收口`,
          });
        }

        // P0-3b. Same-day periodOrder regression guard (e.g. Ch.173 深夜 -> Ch.174 凌晨)
        if (dayGap === 0) {
          const prevP = prevCard.targetStoryTime?.periodOrder;
          const currP = card.targetStoryTime?.periodOrder;
          if (
            typeof prevP === "number" &&
            typeof currP === "number" &&
            prevP >= 1 &&
            currP >= 1 &&
            currP < prevP
          ) {
            violations.push({
              ruleId: "SAME_DAY_PERIOD_REGRESSION",
              chapterNumber: card.chapterNumber,
              arcId: card.arcId,
              severity: "blocker",
              message: `第 ${card.chapterNumber} 章与第 ${prevCard.chapterNumber} 章同为 Day ${tDay}，但时段顺序倒退 (${prevCard.targetStoryTime?.period ?? prevP} -> ${card.targetStoryTime?.period ?? currP})`,
            });
          }
        }

        // P0-3c. Scale-adaptive `routine_skip` anomaly guard:
        // NEVER caps `time_jump_montage` (so 15-year xianxia or multi-decade sci-fi leaps are 100% legal!).
        // Only flags when a `routine_skip` chapter spikes wildly above THIS arc's own average pace.
        if (card.timeFlowMode === "routine_skip" && dayGap > 14) {
          const cardArc = arcs.find((a) => a.arcId === card.arcId);
          const arcSpan = cardArc
            ? Math.max(1, cardArc.chapterRange[1] - cardArc.chapterRange[0] + 1)
            : 8;
          const arcBudgetDays = cardArc?.timeSpanBudget
            ? Math.max(
                1,
                cardArc.timeSpanBudget.expectedEndDay -
                  cardArc.timeSpanBudget.expectedStartDay +
                  1,
              )
            : undefined;
          if (arcBudgetDays !== undefined) {
            const arcAvgDaysPerCh = arcBudgetDays / arcSpan;
            const adaptiveRoutineMax = Math.max(
              14,
              Math.ceil(arcAvgDaysPerCh * 5),
            );
            if (
              dayGap > adaptiveRoutineMax &&
              dayGap > Math.ceil(arcBudgetDays * 0.6)
            ) {
              violations.push({
                ruleId: "ROUTINE_SKIP_SCALE_ANOMALY",
                chapterNumber: card.chapterNumber,
                arcId: card.arcId,
                severity: "blocker",
                message: `第 ${card.chapterNumber} 章以普通 routine_skip 单章突跳 +${dayGap} 天，远超本幕自身均速 (${arcAvgDaysPerCh.toFixed(1)} 天/章，本幕总预算 ${arcBudgetDays} 天)；若确需大跨度跳时请显式改用 time_jump_montage（并确保前章收口），否则请把时间均匀分摊到各章`,
              });
            }
          }
        }

        const isJumpChapter =
          card.timeFlowMode === "routine_skip" ||
          card.timeFlowMode === "time_jump_montage" ||
          dayGap >= 7;
        const isOvernightSkip =
          dayGap >= 1 &&
          card.timeFlowMode !== "continuous_cluster" &&
          card.openingMode !== "aftermath_cut";
        const prevEnding = prevCard.endingMode ?? "quiet_cut";
        if (
          (isJumpChapter &&
            (prevEnding === "dramatic_hook" ||
              prevEnding === "unresolved_action")) ||
          (isOvernightSkip &&
            (prevEnding === "unresolved_action" ||
              (dayGap >= 1 && prevEnding === "dramatic_hook")))
        ) {
          violations.push({
            ruleId: "TIME_JUMP_UNCLOSED_PREV_HOOK",
            chapterNumber: prevCard.chapterNumber,
            arcId: prevCard.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章将跨夜/跨天时间跳步 (${card.timeFlowMode ?? "time_jump"}, +${dayGap}天)，第 ${prevCard.chapterNumber} 章严禁以 ${prevEnding} 留下未决即时破门/危局动作悬念，必须改为 quiet_cut 或 dialogue_cutoff 本章收口（或下章改用 continuous_cluster / aftermath_cut 正面承接）`,
          });
        }

        // Check calendarMonth vs dayGap consistency (prefer structured calendarMonth)
        const prevM = prevCard.targetStoryTime?.calendarMonth;
        const currM = card.targetStoryTime?.calendarMonth;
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

        // Check intra-day elapsedMinutes progression on same-day hour-scale arcs (prevents Ch.1 & Ch.2 freezing at 00:00)
        const prevElapsed = prevCard.targetStoryTime?.elapsedMinutes;
        const currElapsed = card.targetStoryTime?.elapsedMinutes;
        if (
          dayGap === 0 &&
          typeof prevElapsed === "number" &&
          typeof currElapsed === "number"
        ) {
          if (currElapsed < prevElapsed) {
            violations.push({
              ruleId: "OUTLINE_TIME_REGRESSION",
              chapterNumber: card.chapterNumber,
              arcId: card.arcId,
              severity: "blocker",
              message: `第 ${card.chapterNumber} 章同日分钟时钟倒退 (${currElapsed}分 < 第 ${prevCard.chapterNumber} 章 ${prevElapsed}分)`,
            });
          } else if (currElapsed === prevElapsed) {
            violations.push({
              ruleId: "OUTLINE_TIME_STAGNATION",
              chapterNumber: card.chapterNumber,
              arcId: card.arcId,
              severity: "warning",
              message: `第 ${card.chapterNumber} 章与第 ${prevCard.chapterNumber} 章停留在同一分钟 (${currElapsed}分)，限时副本非平行视角章应向前推进时间`,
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
    const prevM = prevArc.timeSpanBudget.endCalendarMonth;
    const currM = currArc.timeSpanBudget.startCalendarMonth;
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

  // v6.5: Cast coverage check when rolling into the final arc with unintroduced registered characters
  if (
    options?.unintroducedCharacterIds &&
    options.unintroducedCharacterIds.length > 0
  ) {
    const scheduledIds = new Set<string>();
    for (const card of sortedCards) {
      for (const pid of card.participantIds ?? []) scheduledIds.add(pid);
      for (const fid of card.focusCastIds ?? []) scheduledIds.add(fid);
      if (card.povConfig?.povEntityId) scheduledIds.add(card.povConfig.povEntityId);
    }
    const stillMissing = options.unintroducedCharacterIds.filter(
      (id) => !scheduledIds.has(id),
    );
    if (stillMissing.length > 0) {
      violations.push({
        ruleId: "CAST_COVERAGE",
        severity: "blocker",
        message: `全卷收官排片仍有 ${stillMissing.length} 名建档活跃角色全程未安排出场（${stillMissing.slice(0, 8).join(", ")}），请将其自然编排进本幕章卡中实现全员 100% 轮换覆盖！`,
      });
    }
  }

  // =========================================================================
  // v8 Structural Consistency Checks (DryRunChecker v2)
  // =========================================================================

  // v8-1. Exact chapter coverage across targetArcs (no missing / duplicate / out-of-range chapters)
  if (arcs.length > 0) {
    const expectedChapters = new Set<number>();
    for (const arc of arcs) {
      for (let ch = arc.chapterRange[0]; ch <= arc.chapterRange[1]; ch++) {
        expectedChapters.add(ch);
      }
    }
    const seenChapters = new Map<number, number>();
    for (const card of sortedCards) {
      seenChapters.set(
        card.chapterNumber,
        (seenChapters.get(card.chapterNumber) ?? 0) + 1,
      );
    }
    const missingChapters = Array.from(expectedChapters)
      .filter((ch) => !seenChapters.has(ch))
      .sort((a, b) => a - b);
    const duplicateChapters = Array.from(seenChapters.entries())
      .filter(([, count]) => count > 1)
      .map(([ch]) => ch)
      .sort((a, b) => a - b);
    const outOfRangeChapters = Array.from(seenChapters.keys())
      .filter((ch) => !expectedChapters.has(ch))
      .sort((a, b) => a - b);

    if (
      missingChapters.length > 0 ||
      duplicateChapters.length > 0 ||
      outOfRangeChapters.length > 0
    ) {
      const parts: string[] = [];
      if (missingChapters.length > 0) {
        parts.push(`缺失章号 [${missingChapters.join(", ")}]`);
      }
      if (duplicateChapters.length > 0) {
        parts.push(`重复章号 [${duplicateChapters.join(", ")}]`);
      }
      if (outOfRangeChapters.length > 0) {
        parts.push(`越界章号 [${outOfRangeChapters.join(", ")}]`);
      }
      violations.push({
        ruleId: "CARD_CHAPTER_COVERAGE",
        severity: "blocker",
        message: `大纲章卡章节覆盖不完整：${parts.join("；")}，必须严格覆盖 targetArcs 全部章号`,
      });
    }
  }

  // v8-2. Foreign-key & deceased-character guard
  const knownEntityIds = options?.knownEntityIds;
  const knownStageIds = options?.knownStageIds;
  const deceasedIds = options?.deceasedEntityIds;
  if (knownEntityIds || knownStageIds || deceasedIds) {
    for (const card of sortedCards) {
      if (knownStageIds && knownStageIds.size > 0 && !knownStageIds.has(card.stageId)) {
        violations.push({
          ruleId: "ENTITY_AND_STAGE_FOREIGN_KEY",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章引用了未注册的舞台 ID "${card.stageId}"`,
        });
      }
      const castRefs = Array.from(
        new Set([
          ...(card.participantIds ?? []),
          ...(card.focusCastIds ?? []),
          ...(card.povConfig?.povEntityId ? [card.povConfig.povEntityId] : []),
        ]),
      );
      for (const cid of castRefs) {
        if (deceasedIds?.has(cid)) {
          violations.push({
            ruleId: "ENTITY_AND_STAGE_FOREIGN_KEY",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章将已死亡/已淘汰角色 "${cid}" 排入出场阵容，严禁亡者复活`,
          });
        } else if (knownEntityIds && knownEntityIds.size > 0 && !knownEntityIds.has(cid)) {
          violations.push({
            ruleId: "ENTITY_AND_STAGE_FOREIGN_KEY",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章引用了未建档角色 ID "${cid}"，必须仅使用已知实体 ID`,
          });
        }
      }
      for (const delta of card.plannedDeltas ?? []) {
        if (deceasedIds?.has(delta.subjectId)) {
          violations.push({
            ruleId: "ENTITY_AND_STAGE_FOREIGN_KEY",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章 Delta "${delta.id}" 以已死亡实体 "${delta.subjectId}" 为主体`,
          });
        }
      }
    }
  }

  // v8-3. Facet enum legality & ordered state continuity
  if (options?.facetRegistry && options.facetRegistry.length > 0) {
    const facetsByKey = new Map(
      options.facetRegistry.map((f) => [f.facetKey, f]),
    );
    const lastFacetStateByKey = new Map<string, { state: string; chapter: number }>();
    for (const fact of options.currentFacts ?? []) {
      if (fact.validToChapter !== null || !fact.predicate.startsWith("custom_facet:")) continue;
      const rawVal =
        fact.value ??
        (fact as unknown as { objectValue?: unknown }).objectValue;
      if (rawVal === undefined || rawVal === null) continue;
      const val = (typeof rawVal === "string" ? rawVal : String(rawVal)).trim();
      if (!val || val === "undefined" || val === "null") continue;
      const facetKey = fact.predicate.slice("custom_facet:".length);
      lastFacetStateByKey.set(`${fact.subjectId}::${fact.objectEntityId ?? ""}::${facetKey}`, {
        state: val,
        chapter: fact.validFromChapter,
      });
    }
    for (const hCard of [...(options.historicalCards ?? [])].sort(
      (a, b) => a.chapterNumber - b.chapterNumber,
    )) {
      for (const hDelta of hCard.plannedDeltas ?? []) {
        if (hDelta.dimension !== "facet" || !hDelta.facetKey) continue;
        lastFacetStateByKey.set(
          `${hDelta.subjectId}::${hDelta.objectId ?? ""}::${hDelta.facetKey}`,
          { state: hDelta.toState, chapter: hCard.chapterNumber },
        );
      }
    }

    for (const card of sortedCards) {
      for (const delta of card.plannedDeltas ?? []) {
        if (delta.dimension !== "facet" || !delta.facetKey) continue;
        const facet = facetsByKey.get(delta.facetKey);
        if (!facet) {
          violations.push({
            ruleId: "DELTA_STATE_CHAIN_AND_FACET_ENUM",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章 Delta "${delta.id}" 引用了未在 FacetRegistry 注册的 facetKey "${delta.facetKey}"`,
          });
          continue;
        }
        if (
          facet.valueType === "ordered_enum" &&
          Array.isArray(facet.orderedValues) &&
          facet.orderedValues.length > 0
        ) {
          const validSet = new Set(facet.orderedValues);
          if (!validSet.has(delta.fromState) || !validSet.has(delta.toState)) {
            violations.push({
              ruleId: "DELTA_STATE_CHAIN_AND_FACET_ENUM",
              chapterNumber: card.chapterNumber,
              arcId: card.arcId,
              severity: "blocker",
              message: `第 ${card.chapterNumber} 章 Delta "${delta.id}" (facet="${delta.facetKey}") 状态 "${delta.fromState} -> ${delta.toState}" 越界，合法有序档位仅限：[${facet.orderedValues.join(", ")}]（dimension="facet" 时 toState 与 toStateKey 必须精确填写上述枚举值之一，具体经过请写进 costOrTrigger，严禁把中文长句写进 toState）`,
            });
          } else {
            const chainKey = `${delta.subjectId}::${delta.objectId ?? ""}::${delta.facetKey}`;
            const prev = lastFacetStateByKey.get(chainKey);
            if (prev && prev.state !== delta.fromState) {
              violations.push({
                ruleId: "DELTA_STATE_CHAIN_AND_FACET_ENUM",
                chapterNumber: card.chapterNumber,
                arcId: card.arcId,
                severity: "blocker",
                message: `第 ${card.chapterNumber} 章 Facet "${delta.facetKey}" (${delta.subjectId}) fromState="${delta.fromState}" 与第 ${prev.chapter} 章终点 "${prev.state}" 不衔接`,
              });
            }
            const fromIndex = facet.orderedValues.indexOf(delta.fromState);
            const toIndex = facet.orderedValues.indexOf(delta.toState);
            const previousIndex = prev
              ? facet.orderedValues.indexOf(prev.state)
              : fromIndex;
            const facetGov = resolveFacetGovernance(facet);
            const maxStepJump = facetGov.maxStepJump;
            if (
              maxStepJump !== undefined &&
              toIndex - previousIndex > maxStepJump
            ) {
              violations.push({
                ruleId: "FACET_STEP_OVERFLOW",
                chapterNumber: card.chapterNumber,
                arcId: card.arcId,
                severity: "blocker",
                message: `第 ${card.chapterNumber} 章 Facet "${delta.facetKey}" 跨级 ${toIndex - previousIndex}（${prev?.state ?? delta.fromState} -> ${delta.toState}），超过允许上限 ${maxStepJump}`,
              });
            }
            const minChaptersPerStep = facetGov.minChaptersPerStep;
            if (
              prev &&
              minChaptersPerStep !== undefined &&
              toIndex > previousIndex &&
              card.chapterNumber - prev.chapter < minChaptersPerStep
            ) {
              violations.push({
                ruleId: "FACET_STEP_TOO_SOON",
                chapterNumber: card.chapterNumber,
                arcId: card.arcId,
                severity: "blocker",
                message: `第 ${card.chapterNumber} 章 Facet "${delta.facetKey}" 距第 ${prev.chapter} 章提升仅 ${card.chapterNumber - prev.chapter} 章，低于最小间隔 ${minChaptersPerStep} 章`,
              });
            }
            const volumeNumber = options?.volumePlan?.volumeNumber;
            const volumeCap =
              options?.volumePlan?.facetCaps?.[facet.facetKey] ??
              (volumeNumber !== undefined
                ? facetGov.volumeCaps?.[volumeNumber]
                : undefined);
            const capIndex = volumeCap !== undefined
              ? facet.orderedValues.indexOf(String(volumeCap))
              : -1;
            if (capIndex >= 0 && toIndex > capIndex) {
              violations.push({
                ruleId: "FACET_VOLUME_CAP_EXCEEDED",
                chapterNumber: card.chapterNumber,
                arcId: card.arcId,
                severity: "blocker",
                message: `第 ${card.chapterNumber} 章 Facet "${delta.facetKey}" 目标 "${delta.toState}" 超出本卷上限 "${String(volumeCap)}"`,
              });
            }
            lastFacetStateByKey.set(chainKey, {
              state: delta.toState,
              chapter: card.chapterNumber,
            });
          }
        }
      }
    }
  }

  const lastRelationalDeltaByChain = new Map<
    string,
    { toState: string; chapterNumber: number; deltaId: string }
  >();
  for (const card of sortedCards) {
    for (const delta of card.plannedDeltas ?? []) {
      if (
        (delta.dimension !== "relationship" &&
          delta.dimension !== "belief" &&
          delta.dimension !== "standing") ||
        delta.trackKey
      ) {
        continue;
      }
      const chainKey = `${delta.subjectId}::${delta.dimension}::${delta.objectId ?? ""}`;
      const previous = lastRelationalDeltaByChain.get(chainKey);
      if (previous && previous.toState !== delta.fromState) {
        violations.push({
          ruleId: "DELTA_RELATIONAL_STATE_CHAIN_BREAK",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "warning",
          message: `第 ${card.chapterNumber} 章 Delta "${delta.id}" 的 fromState="${delta.fromState}" 与第 ${previous.chapterNumber} 章 Delta "${previous.deltaId}" 的 toState="${previous.toState}" 不连续`,
        });
      }
      lastRelationalDeltaByChain.set(chainKey, {
        toState: delta.toState,
        chapterNumber: card.chapterNumber,
        deltaId: delta.id,
      });
    }
  }

  // v8-4. Arc requiredDeltas + carryoverDeltas allocation check
  if (options?.enforceArcDeltaAllocation) {
    const allCardDeltaIds = new Set<string>(
      sortedCards.flatMap((c) => (c.plannedDeltas ?? []).map((d) => d.id)),
    );
    const unwrapTail = (s: string | undefined): string => {
      const t = s?.trim() ?? "";
      return t.includes(":") ? (t.split(":").pop()?.trim() || t) : t;
    };
    const normAllocFacet = (d: StateDeltaSpec): string => {
      if (d.dimension !== "facet" && d.dimension !== "relationship") return "";
      const f = d.facetKey?.trim() ?? "";
      return !f || f === d.dimension ? "" : f;
    };
    const deltaAllocationSignature = (d: StateDeltaSpec): string =>
      `${d.subjectId}::${d.dimension}::${normAllocFacet(d)}::${d.objectId ?? ""}::${unwrapTail(d.toStateKey) || d.toState}`;
    const allCardDeltaSignatures = new Set<string>(
      sortedCards.flatMap((c) =>
        (c.plannedDeltas ?? []).map(deltaAllocationSignature),
      ),
    );
    for (const arc of arcs) {
      const hardReqs = (arc.requiredDeltas ?? []).filter(
        (d) => d.irreversibility !== "elastic",
      );
      const unallocated = hardReqs.filter(
        (d) =>
          !allCardDeltaIds.has(d.id) &&
          !allCardDeltaSignatures.has(deltaAllocationSignature(d)),
      );
      if (hardReqs.length > 0 && unallocated.length > 0) {
        violations.push({
          ruleId: "ARC_REQUIRED_DELTA_ALLOCATION",
          arcId: arc.arcId,
          severity: "blocker",
          message: `幕 "${arc.title}" 有 ${unallocated.length}/${hardReqs.length} 条硬性 requiredDeltas 未分配进任何章卡（示例：${unallocated.slice(0, 4).map((d) => d.id).join(", ")}）；请在本幕合适章卡 upsertDeltas 原样承载（保持同 id）：${unallocated.slice(0, 4).map(describeAllocationSpec).join("；")}`,
        });
      }
    }
    for (const carry of options.carryoverDeltas ?? []) {
      const covered =
        allCardDeltaIds.has(carry.id) ||
        allCardDeltaSignatures.has(
          deltaAllocationSignature(carry),
        );
      if (!covered) {
        violations.push({
          ruleId: "ARC_REQUIRED_DELTA_ALLOCATION",
          severity: "blocker",
          message: `上幕未完成的结转变化 carryoverDelta "${carry.id}" (${carry.subjectId}: ${carry.fromState} -> ${carry.toState}) 未被分配进本幕章卡；请在本幕合适章卡 upsertDeltas 原样承载（保持同 id）：${describeAllocationSpec(carry)}`,
        });
      }
    }
  }

  // v8-5. Cross-arc controlled revealTopicKey & setpieceKey dedup against OutlineRegistry
  if (options?.outlineRegistry) {
    const confirmedReveals = new Set(
      options.outlineRegistry.revealTopics
        .filter((t) => t.status === "confirmed" || t.status === "metabolized")
        .map((t) => t.topicKey),
    );
    const currentVolNum = options.volumePlan?.volumeNumber ?? arcs[0]?.volumeNumber;
    const usedVolSetpieces = new Set(
      options.outlineRegistry.setpieces
        .filter(
          (s) =>
            currentVolNum !== undefined &&
            s.volumeNumber === currentVolNum &&
            s.chapterNumber !== undefined &&
            s.chapterNumber < (sortedCards[0]?.chapterNumber ?? 1),
        )
        .map((s) => s.setpieceKey),
    );

    for (const card of sortedCards) {
      if (card.revealTopicKey && confirmedReveals.has(card.revealTopicKey)) {
        violations.push({
          ruleId: "CONTROLLED_KEY_CROSS_ARC_DEDUP",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章重复排演已在前文确认的揭示议题 "${card.revealTopicKey}"`,
        });
      }
      if (card.setpieceKey && usedVolSetpieces.has(card.setpieceKey)) {
        violations.push({
          ruleId: "CONTROLLED_KEY_CROSS_ARC_DEDUP",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章重复使用本卷已演过的大型场面 "${card.setpieceKey}"`,
        });
      }
    }
  }

  // v8-6. Volume time horizon upper-bound guard
  if (options?.volumePlan?.timeSpanBudget) {
    const volEndDay = options.volumePlan.timeSpanBudget.expectedEndDay;
    const maxAllowedDay = Math.ceil(volEndDay * 1.35) + 14;
    for (const card of sortedCards) {
      const d = card.targetStoryTime?.day;
      if (typeof d === "number" && d > maxAllowedDay) {
        violations.push({
          ruleId: "VOLUME_HORIZON_AND_MILESTONE_BOUND",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章时间坐标 Day ${d} 严重超出第 ${options.volumePlan.volumeNumber} 卷预算终点 Day ${volEndDay}（允许上限 Day ${maxAllowedDay}）`,
        });
        break;
      }
    }
  }

  // v8-7. Cross-chapter duplicate workingTitle guard
  const seenTitles = new Set<string>(
    Array.from(options?.existingWorkingTitles ?? []).map((t) => t.trim()),
  );
  for (const card of sortedCards) {
    const normTitle = (card.workingTitle ?? "").trim();
    if (!normTitle) continue;
    if (seenTitles.has(normTitle)) {
      violations.push({
        ruleId: "DUPLICATE_WORKING_TITLE",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章暂定章名《${normTitle}》与前文已有章名完全重名，必须更换更具辨识度的新章名`,
      });
    } else {
      seenTitles.add(normTitle);
    }
  }

  if (options?.keyEventPolicies) {
    const policiesByKey = new Map(
      options.keyEventPolicies.map((policy) => [policy.eventKey, policy]),
    );
    const historicalEvents = options.outlineRegistry?.keyEvents ?? [];
    for (const card of sortedCards) {
      const eventKey = card.keyEventKey?.trim();
      if (!eventKey) continue;
      const policy = policiesByKey.get(eventKey);
      if (!policy) {
        violations.push({
          ruleId: "UNKNOWN_KEY_EVENT",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章使用未登记关键事件 "${eventKey}"`,
        });
        continue;
      }
      if (
        !policy.allowedChapterRanges.some(
          ([start, end]) => card.chapterNumber >= start && card.chapterNumber <= end,
        )
      ) {
        violations.push({
          ruleId: "KEY_EVENT_OUTSIDE_WINDOW",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章关键事件 "${eventKey}" 不在允许章窗内`,
        });
      }
      const occurrenceCount =
        historicalEvents.filter((event) => event.eventKey === eventKey).length +
        sortedCards.filter(
          (candidate) => candidate.keyEventKey === eventKey,
        ).length;
      if (occurrenceCount > policy.maxOccurrences) {
        violations.push({
          ruleId: "KEY_EVENT_OCCURRENCE_OVERFLOW",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `关键事件 "${eventKey}" 计划出现 ${occurrenceCount} 次，超过上限 ${policy.maxOccurrences}`,
        });
      }
      if (
        policy.requiredMilestoneId &&
        !(card.plannedDeltas ?? []).some((delta) =>
          delta.fulfillsMilestoneIds?.includes(policy.requiredMilestoneId!),
        )
      ) {
        violations.push({
          ruleId: "KEY_EVENT_MILESTONE_MISMATCH",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章关键事件 "${eventKey}" 未绑定必需里程碑 "${policy.requiredMilestoneId}"`,
        });
      }
      if (
        policy.requiredDeltaId &&
        !(card.plannedDeltas ?? []).some(
          (delta) => delta.id === policy.requiredDeltaId,
        )
      ) {
        violations.push({
          ruleId: "KEY_EVENT_DELTA_MISMATCH",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章关键事件 "${eventKey}" 未兑现必需 Delta "${policy.requiredDeltaId}"`,
        });
      }
      if (
        policy.requiredConflictTypes?.length &&
        !policy.requiredConflictTypes.includes(card.conflictType)
      ) {
        violations.push({
          ruleId: "KEY_EVENT_CONFLICT_TYPE_MISMATCH",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章关键事件 "${eventKey}" 的场景类型 "${card.conflictType}" 不在允许范围 [${policy.requiredConflictTypes.join("、")}]，事件声明功能未兑现`,
        });
      }
      if (policy.requiredDeltaTarget) {
        const target = policy.requiredDeltaTarget as NonNullable<
          typeof policy.requiredDeltaTarget
        > & { trackKey?: string };
        const customFacetValMatch = /^custom_facet:([^=]+)=(.+)$/.exec(
          String(target.toState ?? ""),
        );
        const customFacetDimMatch = /^custom_facet:(.+)$/.exec(
          String(target.dimension ?? ""),
        );
        const expectedTargetState = String(target.toState ?? "");
        const matched = (card.plannedDeltas ?? []).some((delta) => {
          const deltaFacetOrTrack = delta.facetKey ?? delta.trackKey;
          const dimensionMatches = customFacetDimMatch
            ? delta.dimension === "facet" ||
              deltaFacetOrTrack === customFacetDimMatch[1] ||
              (customFacetDimMatch[1] === "knowledge_state" &&
                delta.dimension === "knowledge") ||
              (customFacetDimMatch[1] === "trust" &&
                delta.dimension === "relationship")
            : delta.dimension === target.dimension ||
              (Boolean(customFacetValMatch) && delta.dimension === "facet");
          if (!dimensionMatches) return false;
          if (delta.subjectId !== target.subjectId) return false;
          const expectedKey =
            target.facetKey ?? customFacetDimMatch?.[1] ?? target.trackKey;
          if (expectedKey) {
            const deltaKey = delta.facetKey ?? delta.trackKey;
            if (deltaKey && deltaKey !== expectedKey) return false;
            if (!deltaKey && (target.facetKey || customFacetDimMatch)) {
              return false;
            }
          }
          if (target.objectId && delta.objectId !== target.objectId) {
            return false;
          }
          const deltaToState = String(delta.toState ?? "");
          const deltaToStateKey =
            delta.toStateKey !== undefined ? String(delta.toStateKey) : undefined;
          if (
            deltaToState === expectedTargetState ||
            deltaToStateKey === expectedTargetState
          ) {
            return true;
          }
          if (customFacetValMatch) {
            const [, expectedFacetKey, expectedVal] = customFacetValMatch;
            if (
              deltaFacetOrTrack === expectedFacetKey &&
              (deltaToState === expectedVal || deltaToStateKey === expectedVal)
            ) {
              return true;
            }
          }
          return false;
        });
        if (!matched) {
          violations.push({
            ruleId: "KEY_EVENT_DELTA_TARGET_MISMATCH",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章关键事件 "${eventKey}" 未包含目标状态变化 "${target.subjectId} -> ${target.toState}"`,
          });
        }
      }
    }
  }

  if (options?.stageCatalog && options.stageCatalog.length > 0) {
    const stageById = new Map(
      options.stageCatalog.map((stage) => [stage.entityId, stage]),
    );
    const predicateMatchesDelta = (
      assertion: StatePredicateAssertion,
      delta: StateDeltaSpec,
    ): boolean => {
      if (assertion.subjectId !== delta.subjectId) return false;
      if (assertion.objectEntityId) {
        const stageName = stageById.get(assertion.objectEntityId)?.name;
        const hasNameReference = (name: string | undefined): boolean => {
          if (!name) return false;
          if (delta.toState.includes(name)) return true;
          const fragmentLength = Math.max(4, Math.ceil(name.length / 2));
          for (let index = 0; index + fragmentLength <= name.length; index++) {
            if (delta.toState.includes(name.slice(index, index + fragmentLength))) {
              return true;
            }
          }
          return false;
        };
        const referencesObject =
          delta.objectId === assertion.objectEntityId ||
          delta.toState.includes(assertion.objectEntityId) ||
          hasNameReference(stageName);
        if (!referencesObject) return false;
      }
      const expectedDimension =
        assertion.predicate === "knows"
          ? "knowledge"
          : assertion.predicate === "located_at"
            ? "location"
            : assertion.predicate === "controls_or_holds"
              ? "possession"
              : assertion.predicate.startsWith("custom_facet:")
                ? "facet"
                : undefined;
      if (!expectedDimension || delta.dimension !== expectedDimension) return false;
      if (
        assertion.predicate.startsWith("custom_facet:") &&
        assertion.predicate.slice("custom_facet:".length) !== delta.facetKey
      ) {
        return false;
      }
      return (
        assertion.op === "exists" ||
        (assertion.op === "eq" && delta.toState === assertion.expectedValue)
      );
    };
    const predicateSatisfied = (
      assertion: StatePredicateAssertion,
      priorDeltas: StateDeltaSpec[],
    ): boolean => {
      if (priorDeltas.some((delta) => predicateMatchesDelta(assertion, delta))) {
        return true;
      }
      const matchingFacts = (options.currentFacts ?? []).filter(
        (fact) =>
          fact.subjectId === assertion.subjectId &&
          fact.predicate === assertion.predicate &&
          (!assertion.objectEntityId ||
            fact.objectEntityId === assertion.objectEntityId),
      );
      if (assertion.op === "exists") return matchingFacts.length > 0;
      const latest = matchingFacts.at(-1);
      if (!latest) return assertion.op === "neq";
      if (assertion.op === "eq") {
        return JSON.stringify(latest.value) === JSON.stringify(assertion.expectedValue);
      }
      if (assertion.op === "neq") {
        return JSON.stringify(latest.value) !== JSON.stringify(assertion.expectedValue);
      }
      if (assertion.op === "in") {
        return (
          Array.isArray(assertion.expectedValue) &&
          assertion.expectedValue.some(
            (value) => JSON.stringify(value) === JSON.stringify(latest.value),
          )
        );
      }
      return false;
    };
    const historicalDeltas: StateDeltaSpec[] = (options.historicalCards ?? []).flatMap(
      (card) => card.plannedDeltas ?? [],
    );
    const initiallyUnlocked = new Set<string>();
    for (const stage of options.stageCatalog) {
      if (
        !stage.discoveryPredicates?.length ||
        stage.discoveryPredicates.every((assertion) =>
          predicateSatisfied(assertion, historicalDeltas),
        )
      ) {
        initiallyUnlocked.add(stage.entityId);
      }
    }
    const unlockedStageIds = new Set(initiallyUnlocked);
    const processedDeltas: StateDeltaSpec[] = [...historicalDeltas];
    let previousStageId: string | undefined;
    let previousStoryMinutes: number | undefined;
    for (const card of sortedCards) {
      const stage = stageById.get(card.stageId);
      if (stage?.discoveryPredicates?.length && !unlockedStageIds.has(card.stageId)) {
        violations.push({
          ruleId: "STAGE_USED_BEFORE_DISCOVERY",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章舞台 "${card.stageId}" 尚未满足发现/解锁谓词 ${JSON.stringify(stage.discoveryPredicates)}，禁止先使用后补设定；请先在前章安排匹配的 knowledge Delta`,
        });
      }
      const currentStoryMinutes = card.targetStoryTime
        ? card.targetStoryTime.day * 1440 +
          (card.targetStoryTime.elapsedMinutes ??
            (card.targetStoryTime.periodOrder ?? 0) * 120)
        : undefined;
      if (
        previousStageId &&
        previousStageId !== card.stageId &&
        card.povConfig?.povMode !== "parallel_cutaway"
      ) {
        const previousStage = stageById.get(previousStageId);
        const forwardConnection = previousStage?.connections?.find(
          (candidate) => candidate.toStageId === card.stageId,
        );
        const reverseConnection = stage?.connections?.find(
          (candidate) => candidate.toStageId === previousStageId,
        );
        const elapsed =
          currentStoryMinutes !== undefined && previousStoryMinutes !== undefined
            ? currentStoryMinutes - previousStoryMinutes
            : undefined;
        const connection =
          forwardConnection ??
          reverseConnection ??
          (elapsed !== undefined && elapsed > 0
            ? { toStageId: card.stageId, minTravelMinutes: elapsed }
            : undefined);
        if (
          (previousStage?.connections?.length || stage?.connections?.length) &&
          !connection
        ) {
          violations.push({
            ruleId: "UNCONNECTED_STAGE_TRAVEL",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章从 "${previousStageId}" 到 "${card.stageId}" 没有已登记可达连接`,
          });
        }
        if (connection?.minTravelMinutes !== undefined) {
          if (elapsed === undefined || elapsed < connection.minTravelMinutes) {
            violations.push({
              ruleId: "STAGE_TRAVEL_TIME_TOO_SHORT",
              chapterNumber: card.chapterNumber,
              arcId: card.arcId,
              severity: "blocker",
              message: `第 ${card.chapterNumber} 章从 "${previousStageId}" 到 "${card.stageId}" 的旅程时间 ${elapsed ?? "未知"} 分钟，低于最低要求 ${connection.minTravelMinutes} 分钟`,
            });
          }
        }
      }
      processedDeltas.push(...(card.plannedDeltas ?? []));
      for (const candidate of options.stageCatalog) {
        if (
          !unlockedStageIds.has(candidate.entityId) &&
          candidate.discoveryPredicates?.every((assertion) =>
            predicateSatisfied(assertion, processedDeltas),
          )
        ) {
          unlockedStageIds.add(candidate.entityId);
        }
      }
      if (card.povConfig?.povMode !== "parallel_cutaway") {
        previousStageId = card.stageId;
        previousStoryMinutes = currentStoryMinutes;
      }
    }
  }

  if (options?.narrativeFocus === "single_protagonist") {
    for (const card of sortedCards) {
      const povId = card.povConfig?.povEntityId;
      if (
        (povId && povId !== options.protagonistEntityId) ||
        card.povConfig?.povMode === "parallel_cutaway"
      ) {
        violations.push({
          ruleId: "NARRATIVE_FOCUS_BREACH",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章 POV="${povId ?? "未指定"}" / mode="${card.povConfig?.povMode ?? "未指定"}" 偏离单主角约束，必须使用主角 "${options.protagonistEntityId}" 的主视角`,
        });
      }
    }
  }

  if (options?.characterEntityIds) {
    for (const card of sortedCards) {
      const presentIds = new Set([
        ...(card.participantIds ?? []),
        ...(card.focusCastIds ?? []),
      ]);
      const offscreenEventKeys = new Set(
        (card.planningEvents ?? [])
          .filter((event) => event.presentation === "reported_offscreen")
          .map((event) => event.eventKey),
      );
      for (const delta of card.plannedDeltas ?? []) {
        const hasOffscreenCause = (delta.causedByEventKeys ?? []).some((key) =>
          offscreenEventKeys.has(key),
        );
        if (
          options.characterEntityIds.has(delta.subjectId) &&
          !presentIds.has(delta.subjectId) &&
          !hasOffscreenCause
        ) {
          violations.push({
            ruleId: "DELTA_SUBJECT_NOT_PRESENT",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message: `第 ${card.chapterNumber} 章 Delta "${delta.id}" 的行动者 "${delta.subjectId}" 未列入 participantIds/focusCastIds，关键状态变化不可由背景人物无场执行`,
          });
        }
      }
    }
  }

  // v8-8. Parallel cutaway protagonist leak & optional genre-agnostic isolated zoneGroup reachability
  const protagonistId = options?.protagonistEntityId;
  const stageZoneMap = options?.stageZoneMap;
  const distinctZones = stageZoneMap
    ? new Set(Array.from(stageZoneMap.values()).filter(Boolean))
    : new Set<string>();
  const enforceZoneIsolation = Boolean(protagonistId && distinctZones.size >= 2);
  let lastProtagonistZone = options?.initialProtagonistZone;
  let prevProtagonistHadLocationDelta = false;

  for (const card of sortedCards) {
    const isParallel = card.povConfig?.povMode === "parallel_cutaway";
    const participants = new Set<string>([
      ...(card.participantIds ?? []),
      ...(card.focusCastIds ?? []),
    ]);
    const currZone = stageZoneMap?.get(card.stageId);
    // P0-1. Once a book activates multi-zone isolation (>=2 declared zoneGroups),
    // EVERY active chapter stage must declare its zoneGroup so missing tags can never bypass teleport checks.
    if (enforceZoneIsolation && card.stageId && !currZone) {
      violations.push({
        ruleId: "MISSING_STAGE_ZONE_GROUP",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `本书已启用多隔离域空间保护（已声明域：[${Array.from(distinctZones).join(", ")}]），但第 ${card.chapterNumber} 章使用的舞台 "${card.stageId}" 缺失 zoneGroup 标注，严禁漏标绕过跨区防瞬移校验`,
      });
    }
    if (
      isParallel &&
      protagonistId &&
      card.povConfig?.povEntityId &&
      card.povConfig.povEntityId !== protagonistId &&
      participants.has(protagonistId)
    ) {
      const isCrossZoneLeak = Boolean(
        enforceZoneIsolation &&
          currZone &&
          lastProtagonistZone &&
          currZone !== lastProtagonistZone,
      );
      violations.push({
        ruleId: "PARALLEL_CUTAWAY_PROTAGONIST_LEAK",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: isCrossZoneLeak ? "blocker" : "warning",
        message: isCrossZoneLeak
          ? `第 ${card.chapterNumber} 章为跨隔离域平行视角切镜 (parallel_cutaway, ${lastProtagonistZone} -> ${currZone})，严禁把主角 "${protagonistId}" 塞进 participantIds 造成物理瞬移穿帮`
          : `第 ${card.chapterNumber} 章主角 "${protagonistId}" 在场，若借他人视角观察请将 povMode 改为 "co_lead"（parallel_cutaway 仅用于主角不在场的平行切镜）`,
      });
    }

    if (
      enforceZoneIsolation &&
      protagonistId &&
      !isParallel &&
      participants.has(protagonistId)
    ) {
      const hasLocationDelta = (card.plannedDeltas ?? []).some(
        (d) =>
          d.dimension === "location" &&
          (d.subjectId === protagonistId || d.objectId === protagonistId),
      );
      if (currZone) {
        if (lastProtagonistZone && currZone !== lastProtagonistZone) {
          if (!hasLocationDelta && !prevProtagonistHadLocationDelta) {
            violations.push({
              ruleId: "ISOLATED_ZONE_TELEPORT",
              chapterNumber: card.chapterNumber,
              arcId: card.arcId,
              severity: "blocker",
              message: `第 ${card.chapterNumber} 章主角从隔离域 "${lastProtagonistZone}" 突然切换至 "${currZone}"（舞台 ${card.stageId}），且本章与前一章均没有任何针对主角的 location 迁移 Delta（入界/撤离/跨区转移），判定为空间瞬移穿帮`,
            });
          }
        }
        lastProtagonistZone = currZone;
      }
      prevProtagonistHadLocationDelta = hasLocationDelta;
    }
  }

  const planningProjection =
    options?.precomputedProjection ??
    hydrateAndProjectPlanningState({
      cards: sortedCards,
      historicalCards: options?.historicalCards,
      ...(options?.outlineRegistry ? { registry: options.outlineRegistry } : {}),
      ...(options?.facetRegistry ? { facetRegistry: options.facetRegistry } : {}),
      ...(options?.keyEventPolicies ? { keyEventPolicies: options.keyEventPolicies } : {}),
      ...(options?.currentFacts ? { currentFacts: options.currentFacts } : {}),
    });
  violations.push(...planningProjection.violations);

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
