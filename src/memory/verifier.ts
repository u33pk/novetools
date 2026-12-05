import type {
  CanonConflictItem,
  ChapterBrief,
  ChapterMemoryProposal,
  ContextAndPipelineBudgets,
  CrystallizedBlueprintDraft,
  FacetDefinition,
  StoryTimeCoordinate,
  VerificationIssue,
  VerificationResult,
} from "../domain/index.js";
import {
  estimateTokens,
  normalizeCanonicalVitalStatus,
  type NovelSqliteStore,
} from "../storage/index.js";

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

/**
 * Extracts elapsed intra-day minutes.
 * Priority 1: structured `coord.elapsedMinutes` (zero regex guessing).
 * Priority 2: fallback parsing for legacy/freeform `HH:MM`, `第X小时Y分`, or Chinese clock expressions (`零点五十分`, `一点半`, `三点一刻`).
 */
export function extractStoryMinutes(coord: StoryTimeCoordinate): number | undefined {
  if (
    typeof coord.elapsedMinutes === "number" &&
    Number.isFinite(coord.elapsedMinutes) &&
    coord.elapsedMinutes >= 0
  ) {
    return coord.elapsedMinutes;
  }

  const rawText = `${coord.period ?? ""} ${coord.label ?? ""} ${coord.calendarHint ?? ""}`;
  // Strip explicit countdown clauses so "倒计时10:30" is not confused with elapsed time
  const cleaned = rawText.replace(/(?:倒计时|剩余|还剩)[^，,。；;）)\s]*/g, " ");

  const hhmm = /(?:^|[^\d])(\d{1,2})\s*[:：]\s*(\d{2})(?!\d)/.exec(cleaned);
  if (hhmm && hhmm[1] && hhmm[2]) {
    const h = Number(hhmm[1]);
    const m = Number(hhmm[2]);
    if (h >= 0 && h <= 48 && m >= 0 && m < 60) {
      return h * 60 + m;
    }
  }

  // Chinese clock expressions: e.g. "午夜零点五十分", "凌晨一点二十分", "两点半", "三点一刻"
  const cnClock = /(?:午夜|子夜|凌晨|清晨|上午|中午|下午|傍晚|晚上|深夜)?\s*([零〇一二两三四五六七八九十\d]{1,3})\s*点(?:\s*(半|一刻|三刻|([零〇一二两三四五六七八九十\d]{1,3})\s*分?))?/.exec(
    cleaned,
  );
  if (cnClock && cnClock[1]) {
    const h = parseCnOrArabicInt(cnClock[1]);
    if (h !== undefined && h >= 0 && h <= 24) {
      let m = 0;
      if (cnClock[2] === "半") m = 30;
      else if (cnClock[2] === "一刻") m = 15;
      else if (cnClock[2] === "三刻") m = 45;
      else if (cnClock[3]) m = parseCnOrArabicInt(cnClock[3]) ?? 0;
      if (m >= 0 && m < 60) {
        return h * 60 + m;
      }
    }
  }

  const nthHour = /(?:第\s*)([零〇一二两三四五六七八九十\d]{1,3})\s*(?:小时|个?时辰)(?:\s*([零〇一二两三四五六七八九十\d]{1,3})\s*分)?/.exec(
    cleaned,
  );
  if (nthHour && nthHour[1]) {
    const h = parseCnOrArabicInt(nthHour[1]);
    const m = nthHour[2] ? (parseCnOrArabicInt(nthHour[2]) ?? 0) : 0;
    if (h !== undefined) {
      const baseHour = Math.max(0, h - 1);
      return baseHour * 60 + m;
    }
  }

  const elapsedHour = /(?:开本|进入|已过|耗时)\s*([零〇一二两三四五六七八九十\d]{1,3})\s*小时(?:\s*([零〇一二两三四五六七八九十\d]{1,3})\s*分)?/.exec(
    cleaned,
  );
  if (elapsedHour && elapsedHour[1]) {
    const h = parseCnOrArabicInt(elapsedHour[1]);
    const m = elapsedHour[2] ? (parseCnOrArabicInt(elapsedHour[2]) ?? 0) : 0;
    if (h !== undefined) {
      return h * 60 + m;
    }
  }

  return undefined;
}

/**
 * Deterministically converts elapsed minutes (0..1440) into exact HH:MM, optional remaining minutes,
 * and accurate traditional Chinese shichen + ke (初/正 + 整/一刻/二刻/三刻) so LLMs never miscalculate
 * e.g. 09:45 ("巳初三刻", NOT "巳正").
 */
export function formatElapsedMinutesToChineseShichen(
  elapsedMinutes: number,
  startHour = 0,
  totalHours?: number,
): { hhmm: string; shichen: string; remainingMinutes?: number } {
  const safeMin = Math.max(0, Math.round(elapsedMinutes));
  const totalClockMins = (startHour * 60 + safeMin) % 1440;
  const hh = Math.floor(totalClockMins / 60);
  const mm = totalClockMins % 60;
  const hhmm = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;

  // Traditional 12 shichen: 23:00-00:59 子, 01:00-02:59 丑, 03:00-04:59 寅, ...
  const branches = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"];
  const shiftedMins = (totalClockMins + 60) % 1440;
  const branchIdx = Math.floor(shiftedMins / 120) % 12;
  const inBranchMins = shiftedMins % 120;
  const half = inBranchMins < 60 ? "初" : "正";
  const inHourMins = inBranchMins % 60;
  const keLabels = ["整", "一刻", "二刻", "三刻"];
  const ke = keLabels[Math.floor(inHourMins / 15)] ?? "整";
  const shichen = `${branches[branchIdx]}${half}${ke}`;

  const remainingMinutes =
    typeof totalHours === "number" && totalHours > 0
      ? Math.max(0, Math.round(totalHours * 60 - safeMin))
      : undefined;

  return { hhmm, shichen, remainingMinutes };
}

export function inferStoryPeriodOrder(coord: StoryTimeCoordinate): number {
  const mins = extractStoryMinutes(coord);
  if (mins !== undefined) {
    // Preserve high-resolution monotonic ordering (1000+ namespace separates minute clocks from 0..6 coarse periods)
    return 1000 + mins;
  }
  if (typeof coord.periodOrder === "number" && !Number.isNaN(coord.periodOrder)) {
    return coord.periodOrder;
  }
  const text = `${coord.period ?? ""} ${coord.label ?? ""}`;
  if (/凌晨|破晓|拂晓/.test(text)) return 0;
  if (/清晨|早晨|早/.test(text)) return 1;
  if (/上午/.test(text)) return 2;
  if (/中午|正午|午间/.test(text)) return 3;
  if (/下午|午后/.test(text)) return 4;
  if (/傍晚|黄昏|日暮/.test(text)) return 5;
  if (/夜|晚|子时|深夜/.test(text)) return 6;
  return 3;
}

export class CanonVerifier {
  constructor(
    private readonly store: NovelSqliteStore,
    private readonly budgets: ContextAndPipelineBudgets,
  ) {}

  /**
   * Deterministically verifies a ChapterMemoryProposal against current canon_state,
   * FacetRegistry, scaleGovernance ceilings, and temporal monotonicity before ACID commit.
   */
  verifyChapterProposal(
    chapterNumber: number,
    volumeNumber: number,
    proposal: ChapterMemoryProposal,
    brief?: ChapterBrief,
  ): VerificationResult {
    const issues: VerificationIssue[] = [];

    const existingEntities = new Map(
      this.store.listEntities().map((e) => [e.id, e]),
    );
    for (const ne of proposal.newEntities) {
      existingEntities.set(ne.id, ne);
    }

    const facetsByKey = new Map(
      this.store.getFacetRegistry().map((f) => [f.facetKey, f]),
    );
    const volumePlan = this.store
      .getVolumePlans()
      .find((v) => v.volumeNumber === volumeNumber);

    // 1. Story time monotonicity check (day + intra-day periodOrder) against previous chapter
    //    Parallel cutaway POVs are allowed a bounded lookback overlap (-1 day or earlier same-day period).
    const isParallelCutaway = brief?.povConfig?.povMode === "parallel_cutaway";
    const prevChapter = this.store.getChapter(chapterNumber - 1);
    if (prevChapter) {
      const prevDay = prevChapter.exitAnchor.storyTime.day;
      const nextDay = proposal.exitAnchor.storyTime.day;
      if (isParallelCutaway) {
        if (nextDay < prevDay - 1) {
          issues.push({
            code: "STORY_TIME_REGRESSION",
            message: `平行视角插叙越界倒流：上一章为第 ${prevDay} 天，平行切入最多允许回溯 1 天，本章却退回第 ${nextDay} 天`,
          });
        }
      } else if (nextDay < prevDay) {
        issues.push({
          code: "STORY_TIME_REGRESSION",
          message: `故事内时间倒流：上一章(第${chapterNumber - 1}章)为第 ${prevDay} 天，本章提案为第 ${nextDay} 天`,
        });
      } else if (nextDay === prevDay) {
        const prevMin = extractStoryMinutes(prevChapter.exitAnchor.storyTime);
        const nextMin = extractStoryMinutes(proposal.exitAnchor.storyTime);
        if (prevMin !== undefined && nextMin !== undefined) {
          if (nextMin < prevMin) {
            issues.push({
              code: "STORY_TIME_PERIOD_REGRESSION",
              message: `同日小时/分钟时钟倒流：上一章结束于 "${prevChapter.exitAnchor.storyTime.label}" (${prevMin}分)，本章却退回至 "${proposal.exitAnchor.storyTime.label}" (${nextMin}分)`,
            });
          }
        } else if (prevMin === undefined && nextMin === undefined) {
          const prevPeriod = inferStoryPeriodOrder(prevChapter.exitAnchor.storyTime);
          const nextPeriod = inferStoryPeriodOrder(proposal.exitAnchor.storyTime);
          if (nextPeriod < prevPeriod) {
            issues.push({
              code: "STORY_TIME_PERIOD_REGRESSION",
              message: `同一天内时段倒流：第 ${prevDay} 天上一章结束于 "${prevChapter.exitAnchor.storyTime.period ?? prevChapter.exitAnchor.storyTime.label}" (序数 ${prevPeriod})，本章却退回至 "${proposal.exitAnchor.storyTime.period ?? proposal.exitAnchor.storyTime.label}" (序数 ${nextPeriod})`,
            });
          }
        }
      }
    }

    // 1.2 Enforce targetStoryTime when explicitly planned by Outline/Director (prevents silent time swallowing)
    const targetTime = brief?.continuityAnchor?.targetStoryTime;
    if (targetTime && !isParallelCutaway) {
      const nextDay = proposal.exitAnchor.storyTime.day;
      if (nextDay < targetTime.day) {
        issues.push({
          code: "STORY_TIME_TARGET_MISMATCH",
          message: `本章大纲/分镜预定故事时间为第 ${targetTime.day} 天（${targetTime.calendarHint ?? targetTime.label}），但抽取落盘停留在第 ${nextDay} 天，未兑现预定时间推进`,
        });
      }
    }

    // 1.3 Hour-scale clock hygiene (v6.5): require numeric elapsedMinutes & forbid "十二个时辰" (24h) conflation with 12h
    const authorProfile = this.store.getAuthorProfile();
    const timeHorizon =
      authorProfile?.timeHorizon ?? this.store.getBookRoadmap()?.timeHorizon;
    if (timeHorizon?.unit === "hours") {
      const resolvedMins = extractStoryMinutes(proposal.exitAnchor.storyTime);
      if (resolvedMins === undefined) {
        issues.push({
          code: "HOUR_CLOCK_MISSING_MINUTES",
          message: `本作品为小时级封闭时钟（总计 ${timeHorizon.totalValue} 小时），但 exitAnchor.storyTime 缺少数值 elapsedMinutes 且无法解析出明确分钟数`,
        });
      } else if (
        typeof proposal.exitAnchor.storyTime.elapsedMinutes !== "number" ||
        !Number.isFinite(proposal.exitAnchor.storyTime.elapsedMinutes)
      ) {
        proposal.exitAnchor.storyTime.elapsedMinutes = resolvedMins;
      }

      const timeLabelBlob = `${proposal.exitAnchor.storyTime.label ?? ""} ${proposal.exitAnchor.storyTime.period ?? ""} ${proposal.exitAnchor.storyTime.calendarHint ?? ""}`;
      if (timeHorizon.totalValue === 12 && /十二个?时辰/.test(timeLabelBlob)) {
        issues.push({
          code: "HOUR_CLOCK_UNIT_CONFLICT",
          message: `小时级时间单位换算冲突：12 小时等于 6 个时辰，严禁写成“十二个时辰（24 小时）”（当前标注：${timeLabelBlob.trim()}）`,
        });
      }
    }

    // 1.5 Planned vs Observed StateDelta reconciliation (anti-loop check)
    //     Exempt Scene-Sequel / human-breath chapters when they genuinely metabolize aftershock or shift character arc.
    const plannedNonElastic = (brief?.plannedDeltas ?? []).filter(
      (d) => d.irreversibility !== "elastic",
    );
    const chapterGoal = brief?.chapterTarget.primaryExperienceGoal;
    const isHumanExperienceChapter =
      chapterGoal === "process_aftershock" ||
      chapterGoal === "slice_of_life" ||
      chapterGoal === "farewell" ||
      chapterGoal === "deepen_bond" ||
      Boolean(
        brief?.beats.scenes.some(
          (s) =>
            s.primaryExperienceGoal === "process_aftershock" ||
            s.primaryExperienceGoal === "slice_of_life" ||
            s.primaryExperienceGoal === "farewell",
        ),
      );
    const hasHumanMeaningProgress =
      (proposal.metabolizedAftershockIds?.length ?? 0) > 0 ||
      (proposal.characterArcShifts?.length ?? 0) > 0 ||
      (isHumanExperienceChapter &&
        (proposal.wikiNotes.length > 0 ||
          Boolean(proposal.chapterDigest.emotionalResidue?.trim())));

    if (plannedNonElastic.length > 0 && !hasHumanMeaningProgress) {
      const observedCount =
        (proposal.observedDeltas?.length ?? 0) +
        proposal.factTransitions.length +
        proposal.foreshadowingUpdates.length +
        proposal.timelineEvents.filter((ev) => ev.weight >= 2).length;
      if (observedCount === 0) {
        issues.push({
          code: "DELTA_MISSED",
          message: `本章计划推进 ${plannedNonElastic.length} 项不可逆/信息差变化 (${plannedNonElastic.map((d) => `${d.subjectId}:${d.dimension}->${d.toState}`).join("；")})，但抽取结果未产生任何实质状态跃迁或关键事件`,
        });
      }
    }

    // 2. Foreshadowing provenance check
    for (const fs of proposal.foreshadowingUpdates) {
      if (!fs.evidenceQuote || fs.evidenceQuote.trim().length === 0) {
        issues.push({
          code: "MISSING_EVIDENCE_QUOTE",
          message: `伏笔变更 "${fs.title}" 缺少原文证据引用 (evidenceQuote)`,
        });
      }
    }

    // Track exclusive artifact holders within this batch
    const artifactHoldersInBatch = new Map<string, string>();

    const misdirectionSurfaceSnippets = (brief?.beats.scenes ?? [])
      .filter((s) => s.narrativeFraming === "misdirection_framing" && s.surfacePresentation)
      .map((s) => ({
        surface: s.surfacePresentation!.trim(),
        truth: (s.underlyingTruth ?? "").trim(),
      }));

    // 3. Fact transitions check
    for (const ft of proposal.factTransitions) {
      if (
        !ft.predicate.startsWith("custom_facet:") &&
        facetsByKey.has(ft.predicate)
      ) {
        ft.predicate = `custom_facet:${ft.predicate}`;
      }

      if (
        misdirectionSurfaceSnippets.length > 0 &&
        ft.predicate !== "belief" &&
        ft.predicate !== "located_at"
      ) {
        const valText =
          typeof ft.value === "string" ? ft.value : JSON.stringify(ft.value);
        const quoteText = ft.evidenceQuote ?? "";
        for (const ms of misdirectionSurfaceSnippets) {
          const matchedSurface =
            ms.surface.length >= 6 &&
            (valText.includes(ms.surface.slice(0, 10)) ||
              quoteText.includes(ms.surface.slice(0, 10)));
          const matchesTruth =
            ms.truth.length >= 4 && valText.includes(ms.truth.slice(0, 8));
          if (matchedSurface && !matchesTruth) {
            issues.push({
              code: "MISDIRECTION_AS_OBJECTIVE_FACT",
              message: `严禁将误导镜头表象（"${ms.surface.slice(0, 24)}…"）作为客观事实写入 ${ft.predicate}；误导与假象只能以 predicate="belief" 或带 isMisdirection 标记的伏笔保存`,
              subjectId: ft.subjectId,
              predicate: ft.predicate,
            });
          }
        }
      }

      if (!ft.evidenceQuote || ft.evidenceQuote.trim().length === 0) {
        issues.push({
          code: "MISSING_EVIDENCE_QUOTE",
          message: `事实变更 (${ft.subjectId} -> ${ft.predicate}) 缺少原文证据引用 (evidenceQuote)`,
          subjectId: ft.subjectId,
          predicate: ft.predicate,
        });
      }

      const subject = existingEntities.get(ft.subjectId);
      if (!subject) {
        issues.push({
          code: "UNKNOWN_ENTITY",
          message: `事实主体实体未注册：${ft.subjectId}`,
          subjectId: ft.subjectId,
          predicate: ft.predicate,
        });
        continue;
      }

      if (ft.objectEntityId && !existingEntities.has(ft.objectEntityId)) {
        issues.push({
          code: "UNKNOWN_ENTITY",
          message: `事实客体实体未注册：${ft.objectEntityId}`,
          subjectId: ft.subjectId,
          predicate: ft.predicate,
        });
      }

      // Check deceased / eliminated status
      const activeFacts = this.store.listTemporalFacts({
        subjectId: ft.subjectId,
      });
      const statusFact = activeFacts.find((f) => f.predicate === "exists_status");
      const currentVital = normalizeCanonicalVitalStatus(statusFact?.value);
      const isCurrentlyDeceased =
        subject.lifecycle === "deceased" ||
        currentVital === "dead" ||
        currentVital === "eliminated";

      if (
        isCurrentlyDeceased &&
        ft.predicate !== "exists_status" &&
        ft.predicate !== "relation"
      ) {
        issues.push({
          code: "DECEASED_ENTITY_ACTION",
          message: `实体 "${subject.canonicalName}" (${ft.subjectId}) 已处于死亡/淘汰出局状态，禁止产生新的 ${ft.predicate} 变更`,
          subjectId: ft.subjectId,
          predicate: ft.predicate,
        });
      }

      // v6.5: Strict exists_status enum normalization + protected survival guard + auto lifecycle sync
      if (
        ft.predicate === "exists_status" &&
        ft.action === "upsert_and_close_previous"
      ) {
        const normNextVital = normalizeCanonicalVitalStatus(ft.value);
        if (!normNextVital) {
          issues.push({
            code: "INVALID_EXISTS_STATUS_ENUM",
            message: `实体 "${subject.canonicalName}" 的 exists_status 值 "${String(ft.value).slice(0, 40)}" 不是规范枚举，必须严格使用 "alive" | "injured" | "incapacitated" | "dead" | "eliminated"（细节写入 evidenceQuote 或 wikiNotes）`,
            subjectId: ft.subjectId,
            predicate: ft.predicate,
          });
        } else {
          ft.value = normNextVital;
          if (normNextVital === "dead" || normNextVital === "eliminated") {
            const protectedAnchor = (brief?.protectedSurvivalEntities ?? []).find(
              (p) =>
                p.entityId === ft.subjectId &&
                chapterNumber < p.futureMilestoneChapter,
            );
            if (protectedAnchor) {
              issues.push({
                code: "PROTECTED_CHARACTER_KILLED_EARLY",
                message: `角色 "${subject.canonicalName}" (${ft.subjectId}) 在后续章节仍有既定关键戏份（${protectedAnchor.futureEventHint}），严禁在第 ${chapterNumber} 章提前写死或淘汰出局！`,
                subjectId: ft.subjectId,
                predicate: ft.predicate,
              });
            } else {
              // Auto-ensure lifecycleUpdates locks this character as deceased so they can never resurrect
              const hasDeceasedUpdate = (proposal.lifecycleUpdates ?? []).some(
                (lc) => lc.entityId === ft.subjectId && lc.lifecycle === "deceased",
              );
              if (!hasDeceasedUpdate) {
                proposal.lifecycleUpdates = [
                  ...(proposal.lifecycleUpdates ?? []),
                  { entityId: ft.subjectId, lifecycle: "deceased" },
                ];
              }
            }
          }
        }
      }

      // Check exclusive artifact ownership
      if (
        ft.action === "upsert_and_close_previous" &&
        ft.predicate === "controls_or_holds" &&
        ft.objectEntityId
      ) {
        const objEntity = existingEntities.get(ft.objectEntityId);
        if (objEntity?.type === "artifact") {
          const priorHolder = artifactHoldersInBatch.get(ft.objectEntityId);
          if (priorHolder && priorHolder !== ft.subjectId) {
            issues.push({
              code: "EXCLUSIVE_HOLDER_CONFLICT",
              message: `唯一器物/道具 "${objEntity.canonicalName}" (${ft.objectEntityId}) 在同章被多个主体 (${priorHolder}, ${ft.subjectId}) 同时声明持有`,
              subjectId: ft.subjectId,
              predicate: ft.predicate,
            });
          }
          artifactHoldersInBatch.set(ft.objectEntityId, ft.subjectId);
        }
      }

      // 4. Custom Facet & Scale Governance check
      if (
        ft.action === "upsert_and_close_previous" &&
        ft.predicate.startsWith("custom_facet:")
      ) {
        const facetKey = ft.predicate.slice("custom_facet:".length);
        const facetDef = facetsByKey.get(facetKey);
        if (facetDef) {
          const histValues = this.store
            .listTemporalFacts({
              subjectId: ft.subjectId,
              includeHistorical: true,
            })
            .filter((f) => f.predicate === ft.predicate)
            .map((f) => f.value);
          this.verifyCustomFacetTransition(
            facetDef,
            ft.subjectId,
            ft.value,
            activeFacts.find((f) => f.predicate === ft.predicate)?.value,
            volumeNumber,
            volumePlan?.facetCaps?.[facetKey],
            proposal,
            issues,
            brief,
            histValues,
          );
        }
      }
    }

    // 5. v6.5: Lifecycle updates protected survival guard + prevent deceased characters appearing active in exitAnchor
    for (const lc of proposal.lifecycleUpdates ?? []) {
      if (lc.lifecycle === "deceased") {
        const protectedAnchor = (brief?.protectedSurvivalEntities ?? []).find(
          (p) =>
            p.entityId === lc.entityId &&
            chapterNumber < p.futureMilestoneChapter,
        );
        if (protectedAnchor) {
          const entName =
            existingEntities.get(lc.entityId)?.canonicalName ?? lc.entityId;
          const alreadyReported = issues.some(
            (i) =>
              i.code === "PROTECTED_CHARACTER_KILLED_EARLY" &&
              i.subjectId === lc.entityId,
          );
          if (!alreadyReported) {
            issues.push({
              code: "PROTECTED_CHARACTER_KILLED_EARLY",
              message: `角色 "${entName}" (${lc.entityId}) 在后续章节仍有既定关键戏份（${protectedAnchor.futureEventHint}），严禁在第 ${chapterNumber} 章提前写死或淘汰出局！`,
              subjectId: lc.entityId,
              predicate: "exists_status",
            });
          }
        }
      }
    }

    // 6. v6.5: Physical isolation barrier enforcement (forbid cross-group co-presence without closing isolated_group)
    const closedOrChangedIsolationSubjects = new Set(
      proposal.factTransitions
        .filter((ft) => ft.predicate === "isolated_group")
        .map((ft) => ft.subjectId),
    );
    const activeIsolationByEntity = new Map<
      string,
      { groupId: string; barrier: string }
    >();
    const allOpenIsolationFacts = this.store.listTemporalFacts({
      predicate: "isolated_group",
    });
    for (const iso of allOpenIsolationFacts) {
      if (iso.validToChapter !== null) continue;
      if (closedOrChangedIsolationSubjects.has(iso.subjectId)) continue;
      let groupId = "";
      let barrier = "物理阻隔";
      if (typeof iso.value === "string") {
        groupId = iso.value.trim();
      } else if (
        iso.value &&
        typeof iso.value === "object" &&
        !Array.isArray(iso.value)
      ) {
        const obj = iso.value as Record<string, unknown>;
        groupId = String(obj.groupId ?? obj.group ?? "").trim();
        barrier = String(obj.barrier ?? obj.reason ?? "物理阻隔");
      }
      if (groupId) {
        activeIsolationByEntity.set(iso.subjectId, { groupId, barrier });
      }
    }

    if (activeIsolationByEntity.size > 0) {
      const presentChars = (proposal.exitAnchor.presentEntityIds ?? []).filter(
        (id) => existingEntities.get(id)?.type === "character",
      );
      if (presentChars.length >= 2) {
        const presentGroups = new Map<string, string[]>();
        const unisolatedPresent: string[] = [];
        for (const cid of presentChars) {
          const iso = activeIsolationByEntity.get(cid);
          if (iso) {
            const arr = presentGroups.get(iso.groupId) ?? [];
            arr.push(cid);
            presentGroups.set(iso.groupId, arr);
          } else {
            unisolatedPresent.push(cid);
          }
        }
        const hasCrossGroupBreach =
          presentGroups.size >= 2 ||
          (presentGroups.size >= 1 && unisolatedPresent.length >= 1);
        if (hasCrossGroupBreach && closedOrChangedIsolationSubjects.size === 0) {
          const isoDesc = Array.from(presentGroups.entries())
            .map(
              ([gid, ids]) =>
                `隔离组[${gid}](${ids.map((id) => existingEntities.get(id)?.canonicalName ?? id).join("、")})`,
            )
            .join(" 与 ");
          const outsideDesc =
            unisolatedPresent.length > 0
              ? ` 与 隔离区外(${unisolatedPresent.map((id) => existingEntities.get(id)?.canonicalName ?? id).join("、")})`
              : "";
          issues.push({
            code: "ISOLATED_GROUP_BREACH",
            message: `物理阻隔穿帮：${isoDesc}${outsideDesc} 仍处于未解除的物理隔离状态，却在本章 exitAnchor 中未经破壁/合流（未关闭 isolated_group 事实）直接同场！`,
            predicate: "isolated_group",
          });
        }
      }
    }

    return {
      passed: issues.length === 0,
      issues,
    };
  }

  private verifyCustomFacetTransition(
    facetDef: FacetDefinition,
    subjectId: string,
    nextVal: unknown,
    prevVal: unknown,
    volumeNumber: number,
    volumePlanCap: string | number | undefined,
    proposal: ChapterMemoryProposal,
    issues: VerificationIssue[],
    brief?: ChapterBrief,
    historicalValues?: unknown[],
  ): void {
    const predicate = `custom_facet:${facetDef.facetKey}`;
    const gov = facetDef.scaleGovernance;

    // Require causal timeline event when configured
    if (facetDef.transitionRule?.requireCausalEvent) {
      const hasCausal =
        proposal.timelineEvents.length > 0 &&
        proposal.timelineEvents.some(
          (ev) =>
            ev.participantIds.includes(subjectId) ||
            ev.facetTargetKeys?.includes(facetDef.facetKey) ||
            proposal.timelineEvents.length >= 1,
        );
      if (!hasCausal) {
        issues.push({
          code: "FACET_MISSING_CAUSAL_EVENT",
          message: `属性 "${facetDef.label}" (${facetDef.facetKey}) 发生变更，但本章缺少关联的因果事件 (TimelineEvent)`,
          subjectId,
          predicate,
        });
      }
    }

    if (facetDef.valueType === "ordered_enum" && facetDef.orderedValues) {
      const order = facetDef.orderedValues;
      const nextIdx = order.indexOf(String(nextVal));
      if (nextIdx === -1) {
        issues.push({
          code: "FACET_TYPE_INVALID",
          message: `属性 "${facetDef.label}" 的值 "${String(nextVal)}" 不在有序枚举 [${order.join(", ")}] 中`,
          subjectId,
          predicate,
        });
        return;
      }

      // Global ceiling check
      if (gov?.globalCeiling !== undefined) {
        const ceilingIdx = order.indexOf(String(gov.globalCeiling));
        if (ceilingIdx !== -1 && nextIdx > ceilingIdx) {
          issues.push({
            code: "FACET_GLOBAL_CEILING_EXCEEDED",
            message: `属性 "${facetDef.label}" 拟变更为 "${String(nextVal)}"，超出全书硬天花板 "${String(gov.globalCeiling)}"`,
            subjectId,
            predicate,
          });
        }
      }

      // Volume cap check
      const effectiveVolCap =
        volumePlanCap ?? gov?.volumeCaps?.[volumeNumber];
      if (effectiveVolCap !== undefined) {
        const capIdx = order.indexOf(String(effectiveVolCap));
        if (capIdx !== -1 && nextIdx > capIdx) {
          issues.push({
            code: "FACET_VOLUME_CAP_EXCEEDED",
            message: `属性 "${facetDef.label}" 拟变更为 "${String(nextVal)}"，超出第 ${volumeNumber} 卷上限锁 "${String(effectiveVolCap)}"`,
            subjectId,
            predicate,
          });
        }
      }

      // Max step jump check (recovering an already-achieved historical tier after a setback is permitted;
      // collective/epistemic facets like faction/concept conspiracy_exposure can also align to an already-established book peer tier)
      if (prevVal !== undefined && prevVal !== null) {
        const prevIdx = order.indexOf(String(prevVal));
        const maxHistoricalIdx = (historicalValues ?? []).reduce<number>(
          (best, hv) => Math.max(best, order.indexOf(String(hv))),
          -1,
        );
        const isRecoveringPriorPeak =
          maxHistoricalIdx !== -1 && nextIdx <= maxHistoricalIdx;

        const isCollectiveOrEpistemicFacet =
          facetDef.targetEntityTypes.includes("faction") ||
          facetDef.targetEntityTypes.includes("concept");
        let isAligningToEstablishedPeerTier = false;
        if (isCollectiveOrEpistemicFacet && !isRecoveringPriorPeak) {
          const allSameFacetFacts = this.store.listTemporalFacts({
            predicate,
            includeHistorical: true,
          });
          const peerMaxIdx = allSameFacetFacts.reduce<number>(
            (best, f) => Math.max(best, order.indexOf(String(f.value))),
            -1,
          );
          if (peerMaxIdx !== -1 && nextIdx <= peerMaxIdx) {
            isAligningToEstablishedPeerTier = true;
          }
        }

        const baseMaxJump =
          facetDef.transitionRule?.maxStepJump ?? gov?.maxDeltaPerArc;
        const isClimaxOrAftermath =
          brief?.chapterTarget.pacingRole === "climax_cluster" ||
          brief?.chapterTarget.pacingRole === "aftermath";
        const effectiveMaxJump =
          baseMaxJump !== undefined
            ? baseMaxJump +
              (isCollectiveOrEpistemicFacet && isClimaxOrAftermath ? 1 : 0)
            : undefined;
        if (
          !isRecoveringPriorPeak &&
          !isAligningToEstablishedPeerTier &&
          prevIdx !== -1 &&
          effectiveMaxJump !== undefined &&
          nextIdx - prevIdx > effectiveMaxJump
        ) {
          issues.push({
            code: "FACET_STEP_OVERFLOW",
            message: `属性 "${facetDef.label}" 从 "${String(prevVal)}" 跨级跳变至 "${String(nextVal)}"（跨度 ${nextIdx - prevIdx} > 允许上限 ${effectiveMaxJump}）`,
            subjectId,
            predicate,
          });
        }
        const minChaptersPerStep = gov?.minChaptersPerStep;
        if (
          minChaptersPerStep !== undefined &&
          !isRecoveringPriorPeak &&
          nextIdx > prevIdx
        ) {
          const currentChapter = proposal.chapterDigest.chapterNumber;
          const previousFact = this.store
            .listTemporalFacts({
              subjectId,
              predicate,
              includeHistorical: true,
            })
            .filter(
              (fact) =>
                String(fact.value) === String(prevVal) &&
                fact.validFromChapter < currentChapter,
            )
            .at(-1);
          const elapsedChapters = previousFact
            ? currentChapter - previousFact.validFromChapter
            : Number.POSITIVE_INFINITY;
          if (elapsedChapters < minChaptersPerStep) {
            issues.push({
              code: "FACET_STEP_TOO_SOON",
              message: `属性 "${facetDef.label}" 距上次提升仅 ${elapsedChapters} 章，低于最小间隔 ${minChaptersPerStep} 章`,
              subjectId,
              predicate,
            });
          }
        }
      }
    } else if (facetDef.valueType === "number_range") {
      if (typeof nextVal === "string" && nextVal.trim() !== "" && !Number.isNaN(Number(nextVal))) {
        nextVal = Number(nextVal);
      }
      if (typeof prevVal === "string" && prevVal.trim() !== "" && !Number.isNaN(Number(prevVal))) {
        prevVal = Number(prevVal);
      }
      if (typeof nextVal !== "number" || Number.isNaN(nextVal)) {
        issues.push({
          code: "FACET_TYPE_INVALID",
          message: `属性 "${facetDef.label}" 要求数值类型，收到：${String(nextVal)}`,
          subjectId,
          predicate,
        });
        return;
      }

      if (
        (facetDef.numericBounds?.min !== undefined &&
          nextVal < facetDef.numericBounds.min) ||
        (facetDef.numericBounds?.max !== undefined &&
          nextVal > facetDef.numericBounds.max)
      ) {
        issues.push({
          code: "FACET_TYPE_INVALID",
          message: `属性 "${facetDef.label}" 数值 ${nextVal} 超出定义区间`,
          subjectId,
          predicate,
        });
      }

      if (
        typeof gov?.globalCeiling === "number" &&
        nextVal > gov.globalCeiling
      ) {
        issues.push({
          code: "FACET_GLOBAL_CEILING_EXCEEDED",
          message: `属性 "${facetDef.label}" 数值 ${nextVal} 超出全书天花板 ${gov.globalCeiling}`,
          subjectId,
          predicate,
        });
      }

      const effectiveVolCap =
        volumePlanCap ?? gov?.volumeCaps?.[volumeNumber];
      if (typeof effectiveVolCap === "number" && nextVal > effectiveVolCap) {
        issues.push({
          code: "FACET_VOLUME_CAP_EXCEEDED",
          message: `属性 "${facetDef.label}" 数值 ${nextVal} 超出第 ${volumeNumber} 卷上限锁 ${effectiveVolCap}`,
          subjectId,
          predicate,
        });
      }

      if (
        typeof prevVal === "number" &&
        gov?.maxDeltaPerArc !== undefined
      ) {
        const isExplicitlyPlanned = Boolean(
          brief?.plannedDeltas?.some(
            (d) =>
              d.facetKey === facetDef.facetKey &&
              (d.subjectId === subjectId || d.objectId === subjectId),
          ),
        );
        const hasWeight2Causal = proposal.timelineEvents.some(
          (ev) => ev.weight >= 2,
        );
        const effectiveMaxDelta = isExplicitlyPlanned
          ? Math.max(gov.maxDeltaPerArc * 2, gov.maxDeltaPerArc + 1)
          : hasWeight2Causal
            ? Math.max(Math.ceil(gov.maxDeltaPerArc * 1.5), gov.maxDeltaPerArc + 1)
            : gov.maxDeltaPerArc;

        if (Math.abs(nextVal - prevVal) > effectiveMaxDelta) {
          issues.push({
            code: "FACET_STEP_OVERFLOW",
            message: `属性 "${facetDef.label}" 单步数值跳变 (${prevVal} -> ${nextVal}) 超出膨胀阈值 ${effectiveMaxDelta}`,
            subjectId,
            predicate,
          });
        }
      }
    }
  }

  /**
   * Deterministically checks a CrystallizedBlueprintDraft against committed canon (`1..baseChapter`)
   * and token budget invariants during `REAUDITING_CANON`.
   */
  verifyBlueprintDraftAgainstCanon(
    baseChapter: number,
    draft: CrystallizedBlueprintDraft,
  ): CanonConflictItem[] {
    const conflicts: CanonConflictItem[] = [];

    const constitutionText = JSON.stringify(draft.constitution);
    const constitutionTokens = estimateTokens(constitutionText);
    if (constitutionTokens > this.budgets.constitutionMaxTokens) {
      conflicts.push({
        id: "conflict_constitution_budget",
        severity: "hard_conflict",
        category: "constitution_law",
        conflictingChapter: baseChapter,
        evidenceQuote: `Constitution token estimate = ${constitutionTokens}`,
        description: `硬设定铁律 (constitution) 估算 Token 数 (${constitutionTokens}) 超过常驻上限 (${this.budgets.constitutionMaxTokens})，必须进一步精简`,
        blastRadiusEntityIds: [],
        blastRadiusForeshadowingIds: [],
      });
    }

    if (baseChapter <= 0) {
      return conflicts;
    }

    // Mid-book amendment conflict scan against committed 1..baseChapter canon
    const existingEntities = new Map(
      this.store.listEntities().map((e) => [e.id, e]),
    );
    const activeFacts = this.store.listTemporalFacts({
      atChapter: baseChapter,
    });

    for (const seedEntity of draft.seedEntities) {
      const prior = existingEntities.get(seedEntity.id);
      if (
        prior &&
        prior.lifecycle === "deceased" &&
        seedEntity.lifecycle === "active"
      ) {
        const deathFact = activeFacts.find(
          (f) =>
            f.subjectId === seedEntity.id &&
            f.predicate === "exists_status" &&
            f.value === "deceased",
        );
        conflicts.push({
          id: `conflict_deceased_${seedEntity.id}`,
          severity: "hard_conflict",
          category: "entity_vital_or_state",
          conflictingChapter:
            deathFact?.provenance.sourceChapter ?? prior.lastSeenChapter,
          evidenceQuote:
            deathFact?.provenance.evidenceQuote ??
            `${prior.canonicalName} 已标记为 deceased`,
          description: `修订草案试图将已死角色/实体 "${prior.canonicalName}" (${seedEntity.id}) 直接设为 active`,
          blastRadiusEntityIds: [seedEntity.id],
          blastRadiusForeshadowingIds: [],
          suggestedBridge:
            "若需该角色回归，请采用 diegetic_bridge 在后续章节交代假死/替身/残魂机制，或受控回滚至死亡章节之前",
        });
      }
    }

    const existingForeshadowing = new Map(
      this.store.listForeshadowing().map((f) => [f.id, f]),
    );
    for (const seedFs of draft.seedForeshadowing) {
      const priorFs = existingForeshadowing.get(seedFs.id);
      if (priorFs && priorFs.status === "paid_off" && seedFs.status === "open") {
        const lastUpd = priorFs.updates[priorFs.updates.length - 1];
        conflicts.push({
          id: `conflict_fs_reopen_${seedFs.id}`,
          severity: "hard_conflict",
          category: "foreshadowing_contradiction",
          conflictingChapter: lastUpd?.chapter ?? priorFs.plantedChapter,
          evidenceQuote: lastUpd?.evidenceQuote ?? priorFs.plantedSummary,
          description: `伏笔 "${priorFs.title}" (${priorFs.id}) 已在第 ${lastUpd?.chapter ?? priorFs.plantedChapter} 章完成回收 (paid_off)，修订草案试图将其重置为 open`,
          blastRadiusEntityIds: priorFs.involvedEntityIds,
          blastRadiusForeshadowingIds: [priorFs.id],
          suggestedBridge: "请新建一条衍生二阶段伏笔，而非推翻已回收的旧伏笔",
        });
      }
    }

    return conflicts;
  }
}
