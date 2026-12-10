import type {
  ChapterBrief,
  CharacterChoiceSimResult,
  CompiledContextBundle,
  CompiledSkillGuidance,
  ContextAndPipelineBudgets,
  EntityTemporalView,
  GenreSkillPhase,
  ObservedStateDelta,
  PlanningCanonSnapshot,
  ProtectedSurvivalAnchor,
  RepetitionGuardReport,
} from "../domain/index.js";
import type { MemoryService } from "../memory/index.js";
import {
  computeConflictEngineGuards,
  computeRuntimeOutlineGuards,
  createInitialOutlineRegistry,
  getGenreBeatTemplate,
  isObservedDeltaFulfilled,
  sanitizeDeltaAgainstFacets,
} from "../outline/index.js";
import {
  createGenreSkillRegistry,
  type GenreSkillRegistry,
} from "../skills/index.js";
import {
  estimateTokens,
  inferCanonicalEntityType,
} from "../storage/index.js";
import {
  compactWikiForWriterContext,
  renderWriterContextPayload,
} from "./memo-renderer.js";
import { RepetitionGuardAnalyzer } from "./repetition-guard.js";

export { compactWikiForWriterContext };

export class ContextCompiler {
  readonly repetitionAnalyzer = new RepetitionGuardAnalyzer();
  readonly skillRegistry: GenreSkillRegistry;

  constructor(
    private readonly memory: MemoryService,
    private readonly budgets: ContextAndPipelineBudgets,
    skillRegistry?: GenreSkillRegistry,
  ) {
    this.skillRegistry = skillRegistry ?? createGenreSkillRegistry();
  }

  /**
   * Compiles the active Genre Craft Skill slice for a specific pipeline phase,
   * combining book-level `authorProfile.activeSkillIds` and optional volume-level `volumeSkillIds`.
   */
  compileGenreSkillSlice(
    phase: GenreSkillPhase,
    options?: {
      volumeNumber?: number;
      bookSkillIds?: string[];
      volumeSkillIds?: string[];
      maxTotalTokens?: number;
    },
  ): CompiledSkillGuidance {
    const profile = this.memory.getAuthorProfile();
    const bookSkillIds = options?.bookSkillIds ?? profile?.activeSkillIds ?? [];
    const volPlan =
      options?.volumeNumber !== undefined
        ? this.memory
            .getVolumePlans()
            .find((v) => v.volumeNumber === options.volumeNumber)
        : undefined;
    const volumeSkillIds =
      options?.volumeSkillIds ?? volPlan?.volumeSkillIds ?? [];
    return this.skillRegistry.compilePhaseGuidance({
      phase,
      bookSkillIds,
      volumeSkillIds,
      maxTotalTokens: options?.maxTotalTokens,
    });
  }

  /**
   * Builds pinned Layer 1 invariants text (never compressed, pinned at top of SystemMessage.sections).
   */
  renderPinnedInvariantsSection(): string {
    const c = this.memory.getConstitution();
    const p = this.memory.getAuthorProfile();
    const facets = this.memory.getFacetRegistry();
    const timeHorizon = p?.timeHorizon ?? this.memory.getBookRoadmap()?.timeHorizon;

    const lines: string[] = [
      "<pinned_constitution>",
      "【不可协商的世界底层铁律 (World Laws)】",
      ...(c?.worldLaws.map((x) => `- ${x}`) ?? ["- 保持世界观内在因果严密"]),
      ...(timeHorizon?.unit === "hours"
        ? [
            `- 【小时级封闭时钟换算铁律】：本故事总跨度为 ${timeHorizon.totalValue} 小时（注意：古代 1 个时辰 = 2 小时，故 12 小时 = 6 个时辰，严禁将 12 小时错写成“十二个时辰”或“一天一夜”！）；非平行视角章时间必须按分钟单调推进。`,
          ]
        : []),
      "",
      "【全书尺度与破坏力/数值天花板标尺 (Scale Anchors)】",
      ...(c?.scaleAnchors.map((x) => `- ${x}`) ?? ["- 严禁数值与破坏力无序膨胀"]),
      "",
      "【主角核心底线与视角 (Protagonist Core)】",
      ...(c?.protagonistCore.map((x) => `- ${x}`) ?? []),
      ...(p ? [`- 叙事视角：${p.narrativePerspective} | 节奏偏好：${p.pacingPreference}`] : []),
      ...(p?.readerContract
        ? [
            `- 读者情绪契约（核心爽感/心动承诺）：${p.readerContract.coreEmotionalPayoff}`,
            ...(p.readerContract.worldMediumAnchor
              ? [
                  `- 【世界观媒介与角色行为常态锚定（硬红线，绝不可漂移）】：${p.readerContract.worldMediumAnchor}`,
                ]
              : []),
            ...(p.readerContract.namingCulture
              ? [
                  `- 【世界观媒介命名文化（硬红线）】：${p.readerContract.namingCulture}`,
                ]
              : []),
          ]
        : []),
      "- 【戏内自然生长外号铁律】：角色外号只能由他人在对话吐槽/叫阵中自然喊出，或在具体高光/社死名场面现场由旁观者起哄喊出；严禁在人物首次出场旁白里写“他外号叫XXX”的简历式介绍！",
      ...(p?.styleDna
        ? [
            `- 叙事风格 DNA：叙述距离=${p.styleDna.narrativeDistance} | 对白占比=${Math.round(p.styleDna.dialogueRatioRange[0] * 100)}%-${Math.round(p.styleDna.dialogueRatioRange[1] * 100)}% | 句式节奏=${p.styleDna.sentenceRhythm} | 潜台词准则=${p.styleDna.subtextRule}`,
          ]
        : []),
      "",
      "【文风规范、正向替代准则与绝对禁区】",
      ...(c?.styleGuide.map((x) => `- ${x}`) ?? []),
      ...(p?.readerContract?.tabooDirectivePairs?.map(
        (pair) => `- [避免] ${pair.taboo} -> [正面替代写法] ${pair.positiveDirective}`,
      ) ?? []),
      ...(c?.taboos.map((x) => `- [严禁] ${x}`) ?? []),
    ];

    if (facets.length > 0) {
      lines.push("", "【已注册题材动态属性与尺度护栏 (Facet Registry)】");
      for (const f of facets) {
        const govParts: string[] = [];
        if (f.scaleGovernance?.globalCeiling !== undefined) {
          govParts.push(`全书硬顶=${String(f.scaleGovernance.globalCeiling)}`);
        }
        if (f.scaleGovernance?.maxDeltaPerArc !== undefined) {
          govParts.push(`单步最大跨度=${f.scaleGovernance.maxDeltaPerArc}`);
        }
        if (f.orderedValues?.length) {
          govParts.push(`序列=[${f.orderedValues.join(" -> ")}]`);
        }
        lines.push(
          `- custom_facet:${f.facetKey} (${f.label}, ${f.valueType}, ${f.cardinality}) ${govParts.join(" | ")}`,
        );
      }
    }

    lines.push("</pinned_constitution>");
    return lines.join("\n");
  }

  /**
   * Renders the compact ActiveIndex section (pointers only, bounded within activeIndexMaxTokens).
   */
  renderActiveIndexSection(atChapter?: number): {
    text: string;
    snapshot: CompiledContextBundle["activeIndex"];
  } {
    const snapshot = this.memory.getActiveIndex(atChapter);
    const lines: string[] = [
      "<active_index>",
      "<story_progress_dashboard>",
      `当前坐标：第 ${snapshot.currentVolume} 卷 / 幕 ${snapshot.currentArcId} / 已完成至第 ${snapshot.asOfChapter} 章${snapshot.storyTime ? ` | 故事时间：第 ${snapshot.storyTime.day} 天·${snapshot.storyTime.period ?? snapshot.storyTime.label}${snapshot.storyTime.calendarHint ? `（${snapshot.storyTime.calendarHint}）` : ""}` : ""}`,
      ...(snapshot.timeBudgetText ? [`时间跨度预算：${snapshot.timeBudgetText}`] : []),
      ...(snapshot.volumeProgressText ? [`卷级进度：${snapshot.volumeProgressText}`] : []),
      ...(snapshot.arcProgressText ? [`幕级进度：${snapshot.arcProgressText}`] : []),
      `当前幕核心目标：${snapshot.currentArcGoal}`,
      `主角当前状态摘要：${snapshot.protagonistStateSummary}`,
      ...(snapshot.remainingDeltas && snapshot.remainingDeltas.length > 0
        ? [
            `本幕待推进的状态变化 (${snapshot.remainingDeltas.length} 项未完成)：${snapshot.remainingDeltas
              .slice(0, 4)
              .map(
                (d) =>
                  `[${d.id}] ${d.subjectId}(${d.facetKey ?? d.dimension}: ${d.fromState}->${d.toState})`,
              )
              .join("；")}`,
          ]
        : []),
      ...(snapshot.recentResolvedProblems && snapshot.recentResolvedProblems.length > 0
        ? [
            `近期已销账事项（禁止在本章换皮重演）：${snapshot.recentResolvedProblems.slice(-6).join(" | ")}`,
          ]
        : []),
      "</story_progress_dashboard>",
    ];

    if (snapshot.scaleAlerts.length > 0) {
      lines.push("", "【跨卷尺度防通胀强制告警】");
      for (const alert of snapshot.scaleAlerts) {
        lines.push(`- ${alert}`);
      }
    }

    if (snapshot.expiredTimedRuleAlerts && snapshot.expiredTimedRuleAlerts.length > 0) {
      lines.push("", "【已过期定时规则硬警示（严禁再写已届满失效的倒计时/限时状态）】");
      for (const ex of snapshot.expiredTimedRuleAlerts) {
        lines.push(`- ${ex.alertText}`);
      }
    }

    if (snapshot.hierarchyDigest && snapshot.hierarchyDigest.length > 0) {
      lines.push("", "【当前层级组织/势力拓扑概览 (part_of Hierarchy Digest)】");
      for (const h of snapshot.hierarchyDigest) {
        lines.push(`- ${h}`);
      }
    }

    if (
      snapshot.deceasedOrEliminatedEntities &&
      snapshot.deceasedOrEliminatedEntities.length > 0
    ) {
      lines.push(
        "",
        "【已死亡/已淘汰出局角色黑名单 (Deceased/Eliminated —— 严禁再排入活人行动或重新参战！)】",
      );
      for (const d of snapshot.deceasedOrEliminatedEntities) {
        lines.push(
          `- [${d.id}] ${d.canonicalName}（自第${d.sinceChapter}章起状态=${d.status}，已彻底出局/死亡）`,
        );
      }
    }

    if (snapshot.isolatedGroups && snapshot.isolatedGroups.length > 0) {
      lines.push(
        "",
        "【当前物理阻隔/分队失联状态 (Active Isolated Groups —— 未写出破壁/绕行/机关重开合流前，严禁跨组同台！)】",
      );
      for (const g of snapshot.isolatedGroups) {
        lines.push(
          `- 隔离组 [${g.groupId}]（自第${g.sinceChapter}章，阻隔：${g.barrier}）：成员=${g.memberNames.join("、")} (${g.memberEntityIds.join(", ")})`,
        );
      }
    }

    if (snapshot.pendingAftershockDebts && snapshot.pendingAftershockDebts.length > 0) {
      lines.push("", "【未消化情绪余波债务 (Pending Aftershock Debts —— 必须在 1~2 章内消化反应与两难)】");
      for (const debt of snapshot.pendingAftershockDebts) {
        lines.push(
          `- [${debt.id}] 触发于第${debt.triggerChapter}章（最迟第${debt.dueByChapter}章消化）：${debt.triggerSummary}`,
        );
      }
    }

    if (snapshot.confirmedReveals && snapshot.confirmedReveals.length > 0) {
      lines.push("", "【全书已确认揭示黑名单 (Confirmed Reveals —— 严禁退回重新公审或科普复述，只能推进新代价/余波)】");
      for (const rev of snapshot.confirmedReveals.slice(0, 8)) {
        lines.push(
          `- [${rev.id}] (Ch.${rev.confirmedChapter}已确认/${rev.stage}) ${rev.title}：${rev.semanticSummary}`,
        );
      }
    }

    if (snapshot.recentDigests.length > 0) {
      lines.push("", "【近期章节梗概 (Recent Digests —— 事件推进 + 情感/关系变化双轴)】");
      for (const d of snapshot.recentDigests) {
        const relNote = d.relationshipShift
          ? ` | 情感/关系推进：${d.relationshipShift}`
          : "";
        const resNote = d.emotionalResidue
          ? ` | 留存余温：${d.emotionalResidue}`
          : "";
        lines.push(
          `- 第${d.chapterNumber}章《${d.title}》：${d.oneLineHook}（已解决：${d.resolvedProblems.join("；") || "推进局势"}${relNote}${resNote}）`,
        );
      }
    }

    lines.push("", "【当前活跃实体指针目录 (Active Roster Pointers)】");
    for (const e of snapshot.activeEntities) {
      lines.push(`- [${e.id}] ${e.canonicalName} (${e.type}/${e.tier}): ${e.briefCard}`);
    }

    lines.push("", "【当前活跃伏笔指针目录 (Active Foreshadowing Pointers)】");
    for (const f of snapshot.activeForeshadowing) {
      lines.push(
        `- [${f.id}] (${f.priority}/${f.status}, 埋于第${f.plantedChapter}章) ${f.title}: ${f.plantedSummary}`,
      );
    }

    lines.push("</active_index>");
    return {
      text: lines.join("\n"),
      snapshot,
    };
  }

  /**
   * Scans future planned ChapterOutlineCards (> targetChapterNumber) to identify
   * surviving characters with scheduled later milestones/exits so neither Director
   * nor Writer kills or eliminates them prematurely.
   */
  deriveProtectedSurvivalEntities(
    targetChapterNumber: number,
  ): ProtectedSurvivalAnchor[] {
    const futureCards = this.memory.store
      .getOutlineChapterCards()
      .filter((c) => c.chapterNumber > targetChapterNumber)
      .sort((a, b) => a.chapterNumber - b.chapterNumber);
    if (futureCards.length === 0) return [];

    const entitiesById = new Map(
      this.memory.store.listEntities().map((e) => [e.id, e]),
    );
    const anchorsById = new Map<string, ProtectedSurvivalAnchor>();

    for (const card of futureCards) {
      const candidateIds = new Set<string>([
        ...(card.focusCastIds ?? []),
        ...(card.participantIds ?? []),
        ...(card.povConfig?.povEntityId ? [card.povConfig.povEntityId] : []),
        ...(card.plannedDeltas ?? []).map((d) => d.subjectId),
      ]);
      const hasVitalityExit = (card.plannedDeltas ?? []).some(
        (d) => d.dimension === "vitality" && d.irreversibility === "irreversible",
      );
      for (const eid of candidateIds) {
        const ent = entitiesById.get(eid);
        if (!ent || ent.type !== "character" || ent.lifecycle === "deceased") {
          continue;
        }
        const existing = anchorsById.get(eid);
        const hint = `Ch.${card.chapterNumber}《${card.workingTitle}》：${card.summary.slice(0, 36)}`;
        // Prefer recording the future chapter with an explicit vitality/exit milestone, or the furthest future appearance
        if (
          !existing ||
          hasVitalityExit ||
          card.chapterNumber > existing.futureMilestoneChapter
        ) {
          anchorsById.set(eid, {
            entityId: eid,
            name: ent.canonicalName,
            futureMilestoneChapter: card.chapterNumber,
            futureEventHint: hint,
          });
        }
      }
    }

    return Array.from(anchorsById.values()).sort(
      (a, b) => b.futureMilestoneChapter - a.futureMilestoneChapter,
    );
  }

  /**
   * Clean-slate compilation for the Director Agent before planning Chapter N.
   */
  compileDirectorInput(
    targetChapterNumber: number,
    options?: {
      characterChoiceSims?: CharacterChoiceSimResult[];
    },
  ): {
    invariantsSection: string;
    activeIndexSection: string;
    userPrompt: string;
    repetitionGuard: RepetitionGuardReport;
  } {
    const prevChNum = targetChapterNumber - 1;
    const invariantsSection = this.renderPinnedInvariantsSection();
    const { text: activeIndexSection, snapshot } =
      this.renderActiveIndexSection(prevChNum);

    const volumePlan = this.memory
      .getVolumePlans()
      .find((v) => v.volumeNumber === snapshot.currentVolume);
    const arcPlan = this.memory
      .getArcPlans(snapshot.currentVolume)
      .find((a) => a.arcId === snapshot.currentArcId);

    const prevChapter =
      prevChNum > 0 ? this.memory.getChapter(prevChNum) : undefined;
    const recentDigests = this.memory.listChapterDigests([
      Math.max(1, targetChapterNumber - 8),
      prevChNum,
    ]);
    const volumeDigests =
      prevChNum > 0
        ? this.memory.listChapterDigests([
            volumePlan?.chapterRange[0] ?? 1,
            prevChNum,
          ])
        : [];
    const knownEntityNames = this.memory.store
      .listEntities()
      .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])]);
    const recentChapters = this.memory.store.getRecentChapters(
      6,
      prevChNum,
    );
    const authorProfile = this.memory.getAuthorProfile();
    const resolvedStagePolicy = authorProfile?.stagePolicy;
    const repetitionGuard = this.repetitionAnalyzer.computeRepetitionGuard({
      targetChapterNumber,
      recentDigests,
      volumeDigests,
      knownEntityNames,
      recentChapters,
      constitution: this.memory.getConstitution(),
      stageCatalog: authorProfile?.stageCatalog,
      motifBudget: authorProfile?.motifBudget,
      stagePolicy: resolvedStagePolicy,
      confirmedReveals: snapshot.confirmedReveals,
    });
    const dormantAlerts = this.memory.detectDormantForeshadowing(prevChNum);
    const pendingBridges = this.memory.store.getPendingDiegeticBridges();
    const steeringPatch = this.memory.store.getNextArcSteeringPatch();
    const canonicalDetailLocks = this.memory.store.getCanonicalDetailLocks();
    const narrativeObligations = this.memory.store
      .getNarrativeObligations()
      .filter(
        (o) =>
          o.status === "open" ||
          o.status === "scheduled" ||
          o.status === "addressed",
      );

    if (steeringPatch?.extraCooledPhrases?.length) {
      const entityNameSet = knownEntityNames
        .map((n) => n.trim())
        .filter((n) => n.length >= 2);
      const safeExtraCooled = steeringPatch.extraCooledPhrases.filter(
        (phrase) =>
          phrase.length >= 2 &&
          !entityNameSet.some(
            (en) => phrase === en || phrase.includes(en) || en.includes(phrase),
          ),
      );
      repetitionGuard.cooledMotifLabels = Array.from(
        new Set([
          ...(repetitionGuard.cooledMotifLabels ?? []),
          ...safeExtraCooled,
        ]),
      ).slice(0, 18);
      repetitionGuard.overusedPhrasesToBan = Array.from(
        new Set([
          ...(repetitionGuard.overusedPhrasesToBan ?? []),
          ...safeExtraCooled.map((p) => `跨幕盲审高频打卡冷却：「${p}」`),
        ]),
      ).slice(0, 18);
    }

    const arcEmotionTarget = arcPlan?.emotionCurve?.find(
      (e) => e.chapterNumber === targetChapterNumber,
    ) ?? arcPlan?.emotionCurve?.[
      Math.max(0, (targetChapterNumber - (arcPlan?.chapterRange[0] ?? 1)) % Math.max(1, arcPlan?.emotionCurve?.length ?? 1))
    ];

    const prePlannedCard =
      this.memory.store.getOutlineChapterCard(targetChapterNumber);
    const runtimeGuards = computeRuntimeOutlineGuards({
      targetChapterNumber,
      recentChapters,
      recentDigests,
      volumeDigests,
      knownEntityNames,
      stageCatalog: authorProfile?.stageCatalog,
      motifBudget: authorProfile?.motifBudget,
      stagePolicy: resolvedStagePolicy,
    });
    const remainingDeltas = snapshot.remainingDeltas ?? [];
    const timeHorizon =
      authorProfile?.timeHorizon ?? this.memory.getBookRoadmap()?.timeHorizon;
    const truthBible = this.memory.getBookRoadmap()?.truthBible;

    // P0: Reader Load Budget & Aftershock Debt tracking (Reader Experience Track)
    const consecutiveHighIntensity = snapshot.consecutiveHighIntensityCount ?? 0;
    const pendingDebts = snapshot.pendingAftershockDebts ?? [];
    const mustInsertSequel =
      pendingDebts.some((d) => targetChapterNumber >= d.dueByChapter) ||
      consecutiveHighIntensity >= 2;
    const readerLoadBudget = {
      maxNewCoreClues: 1,
      maxExplicitDeductionsPerScene: 1,
      maxDecorativeNumbers: 0,
      maxRedundantEmotionCues: 1,
      maxFullDescriptionParagraphStreak: 2,
      consecutiveHighIntensityChapters: consecutiveHighIntensity,
      mustInsertSequel,
      confirmedRevealsDoNotReplay:
        repetitionGuard.confirmedRevealsDoNotReplay ?? [],
    };

    // P0: Thread-level exit anchor lookup (prevents dropping a suspended cliffhanger after parallel cutaway chapters)
    let threadPrevExitState: { chapterNumber: number; exitAnchor: NonNullable<typeof prevChapter>["exitAnchor"] } | undefined;
    if (prevChapter && prePlannedCard) {
      const targetPovId = prePlannedCard.povConfig?.povEntityId;
      const targetStageId = prePlannedCard.stageId;
      const prevAnchor = prevChapter.exitAnchor;
      const prevMatchesThread =
        (targetStageId && prevAnchor.locationId === targetStageId) ||
        (targetPovId && prevAnchor.presentEntityIds.includes(targetPovId));
      if (!prevMatchesThread) {
        const earlierCandidates = recentChapters
          .filter((c) => c.chapterNumber < prevChapter.chapterNumber)
          .sort((a, b) => b.chapterNumber - a.chapterNumber);
        const matchedEarlier = earlierCandidates.find(
          (c) =>
            (targetStageId && c.exitAnchor.locationId === targetStageId) ||
            (targetPovId && c.exitAnchor.presentEntityIds.includes(targetPovId)),
        );
        if (matchedEarlier) {
          threadPrevExitState = {
            chapterNumber: matchedEarlier.chapterNumber,
            exitAnchor: matchedEarlier.exitAnchor,
          };
        }
      }
    }

    // P0: Core characters' Three-Layer Psychological Core injected UPFRONT into Director
    const coreCharacterTrack = (authorProfile?.characterCards ?? [])
      .filter(
        (c) =>
          c.roleType === "protagonist" ||
          c.roleType === "antagonist" ||
          c.roleType === "love_interest" ||
          (prePlannedCard?.povConfig?.povEntityId &&
            c.entityId === prePlannedCard.povConfig.povEntityId),
      )
      .slice(0, 6)
      .map((c) => ({
        entityId: c.entityId,
        name: c.name,
        gender: c.gender,
        ...(c.isSpotlight ? { isSpotlight: true } : {}),
        ...(c.diegeticNicknamePlan
          ? { diegeticNicknamePlan: c.diegeticNicknamePlan }
          : {}),
        roleType: c.roleType,
        want: c.want,
        fear: c.fear,
        hardBoundary:
          c.hardBoundary ??
          "极少数绝不可逾越的核心底线（其余规则在高压下允许被现实动摇）",
        habitualDefense:
          c.habitualDefense ??
          `在受挫或恐惧「${c.fear}」时容易触发的惯性防御或犯错倾向`,
        evolvingMisbelief: c.evolvingMisbelief ?? c.misbelief,
        stakes: c.stakes,
        voiceSample: c.voiceSample,
      }));

    const choiceSims = options?.characterChoiceSims ?? [];
    const protectedSurvivalEntities =
      this.deriveProtectedSurvivalEntities(targetChapterNumber);

    // Track unintroduced registered cast members so large ensembles achieve full coverage
    const allRegisteredChars = this.memory.store
      .listEntities()
      .filter((e) => e.type === "character" && e.lifecycle === "active");
    const totalPlannedCh =
      volumePlan?.chapterRange[1] ?? authorProfile?.targetTotalChapters ?? 30;
    const unintroducedChars =
      allRegisteredChars.length >= 10 &&
      targetChapterNumber >= Math.max(4, Math.floor(totalPlannedCh * 0.3))
        ? allRegisteredChars
            .filter((e) => e.lastSeenChapter <= 0)
            .slice(0, 8)
            .map((e) => `[${e.id}] ${e.canonicalName}（${e.briefCard.slice(0, 42)}）`)
        : [];

    const promptLines: string[] = [
      `请为第 ${targetChapterNumber} 章做【三轨叙事分镜编排】（世界轨退为后台不得违背的事实约束，人物轨与读者体验轨升格为前台目标），输出结构化 ChapterBrief JSON（2~4 个分镜，每场戏只设 1 个唯一 primaryExperienceGoal）。`,
      `当前所属卷：${snapshot.volumeProgressText ?? `第 ${snapshot.currentVolume} 卷`} ${volumePlan ? `（核心冲突：${volumePlan.coreConflict}，关系目标：${volumePlan.relationshipExitGoal ?? "推进人物关系与代价"}，卷级属性锁：${JSON.stringify(volumePlan.facetCaps)}）` : ""}`,
      `当前所属幕：${snapshot.arcProgressText ?? snapshot.currentArcId} ${arcPlan ? `（核心问题：${arcPlan.coreProblem}，出幕目标：${arcPlan.exitGoal}）` : ""}`,
      ...(timeHorizon || volumePlan?.timeSpanBudget || arcPlan?.timeSpanBudget
        ? [
            `时间跨度盘子：${timeHorizon ? `全书=${timeHorizon.totalValue}${timeHorizon.unit}(起点:${timeHorizon.startCalendarLabel})` : ""} ${volumePlan?.timeSpanBudget ? `| 本卷=[Day ${volumePlan.timeSpanBudget.expectedStartDay}..${volumePlan.timeSpanBudget.expectedEndDay}, ${volumePlan.timeSpanBudget.startCalendarLabel}->${volumePlan.timeSpanBudget.endCalendarLabel}]` : ""} ${arcPlan?.timeSpanBudget ? `| 本幕=[Day ${arcPlan.timeSpanBudget.expectedStartDay}..${arcPlan.timeSpanBudget.expectedEndDay}, ${arcPlan.timeSpanBudget.startCalendarLabel}->${arcPlan.timeSpanBudget.endCalendarLabel}]` : ""}`,
          ]
        : []),
      ...(coreCharacterTrack.length > 0
        ? [
            "",
            "【人物轨 · 核心人物三层心理内核（必须由此驱动人物选择、动摇、犯错与代价，而非把人物当走流程棋子！）】",
            JSON.stringify(coreCharacterTrack, null, 2),
          ]
        : []),
      ...(choiceSims.length > 0
        ? [
            "",
            "【人物轨 P2 · 关键抉择点隔离角色预演（CharacterChoiceSimulation —— 请直接以此作为本章核心分镜驱动力，允许角色在信息差与弱点下做出有代价、不完美却像真人的抉择！）】",
            JSON.stringify(choiceSims, null, 2),
          ]
        : []),
      "",
      "【读者体验轨 · 认知负荷预算与 Scene-Sequel 余波债务（必须严格遵守）】",
      JSON.stringify(
        {
          readerLoadBudget,
          pendingAftershockDebts: pendingDebts,
          directive: mustInsertSequel
            ? "【强制 Sequel / 余波呼吸指令】前方已积累未消化重大余波或已连打高强度章，本章必须安排至少 1 场核心的 process_aftershock / deepen_bond / slice_of_life 戏份（通过具体动作、停顿与两难呈现人情停留与现实代价），严禁再叠加新一轮同级大揭示！"
            : "每场戏只设定 1 个唯一主导体验目标（primaryExperienceGoal），把技能冷却、门派面板与真相底牌退为后台不得违背约束，禁止让角色在对话里背诵推理报告或复述已确认真相。",
        },
        null,
        2,
      ),
      ...(snapshot.expiredTimedRuleAlerts && snapshot.expiredTimedRuleAlerts.length > 0
        ? [
            "",
            "【世界轨 · 已过期定时规则硬拦截（严禁在分镜里再次编写已届满失效的倒计时/限时状态）】",
            ...snapshot.expiredTimedRuleAlerts.map((ex) => `- ${ex.alertText}`),
          ]
        : []),
      ...(protectedSurvivalEntities.length > 0
        ? [
            "",
            "【世界轨 · 未来存活与未到高潮红线（以下角色在后续章节仍有既定关键戏份或最终退场戏——本章严禁将其写死、严禁写血条归零/系统回收出局，也严禁提前抢演其后章核心标志事件！）】",
            ...protectedSurvivalEntities
              .slice(0, 12)
              .map(
                (p) =>
                  `- [${p.entityId}] ${p.name}（后续预定节点：${p.futureEventHint}）`,
              ),
          ]
        : []),
      ...(snapshot.isolatedGroups && snapshot.isolatedGroups.length > 0
        ? [
            "",
            "【空间轨 · 当前物理阻隔分组（未安排明确破壁/绕行/机关重开合流分镜前，严禁将不同隔绝组的角色排入同一物理场景！）】",
            ...snapshot.isolatedGroups.map(
              (g) =>
                `- 隔离组 [${g.groupId}]（阻隔：${g.barrier}，自第${g.sinceChapter}章）：${g.memberNames.join("、")}`,
            ),
          ]
        : []),
      ...(unintroducedChars.length > 0
        ? [
            "",
            "【群像全员轮换覆盖提醒（以下建档角色至今尚未登场，若与本场阵营/舞台自然契合，请优先抽调 1~2 人入戏发挥作用，避免全卷遗漏！）】",
            ...unintroducedChars.map((c) => `- ${c}`),
          ]
        : []),
      ...(truthBible
        ? [
            "",
            "【后台世界轨 · 编剧室真相圣经（仅作后台不得违背之事实参照，严禁当成每章必交 KPI 强行倾倒，严禁整份透传给写手！）】",
            JSON.stringify(
              {
                coreRuleExploits: truthBible.coreRuleExploits,
                ...(truthBible.conceptShowcaseLedger?.length
                  ? { conceptShowcaseLedger: truthBible.conceptShowcaseLedger }
                  : {}),
                sides: truthBible.sides.map((s) => ({
                  sideId: s.sideId,
                  name: s.name,
                  ...(s.parentSideId ? { parentSideId: s.parentSideId } : {}),
                  ...(s.coalitionWeight ? { coalitionWeight: s.coalitionWeight } : {}),
                  surfaceGoal: s.surfaceGoal,
                  hiddenConspiracy: s.hiddenConspiracy,
                  ...(s.bargainingChips?.length ? { bargainingChips: s.bargainingChips } : {}),
                  ...(s.internalFactions?.length ? { internalFactions: s.internalFactions } : {}),
                  fatalFlaw: s.fatalFlaw,
                })),
                misdirectionPlan: truthBible.misdirectionPlan,
                fairClueLedger: truthBible.fairClueLedger,
              },
              null,
              2,
            ),
          ]
        : []),
      ...(prePlannedCard
        ? [
            "",
            mustInsertSequel
              ? "【本章大纲俯瞰排片基准卡（三轨覆盖权已激活：请保留 targetStoryTime、openingMode、endingMode、povConfig，但因当前存在强制 Sequel/余波债务或已确认揭示冲突，你拥有最高优先权改写旧章卡事件，将本章重心切换为余波停留/新两难抉择，严禁机械照搬旧章卡重演公审或连续高强度轰炸！）】"
              : "【本章大纲俯瞰排片基准卡 (Pre-Planned ChapterOutlineCard —— 严格遵循 targetStoryTime、openingMode、endingMode、povConfig；但若章卡与 confirmedReveals 黑名单冲突，你必须主动行使三轨覆盖权，把重演公审升级为新两难或代价后果！)】",
            JSON.stringify(prePlannedCard, null, 2),
          ]
        : []),
      ...(remainingDeltas.length > 0
        ? [
            "",
            "【当前幕剩余待完成的状态变化池（若本章主打 process_aftershock/deepen_bond/farewell，可暂缓世界轨推进，优先兑现人物信念/余波变化）】",
            JSON.stringify(remainingDeltas, null, 2),
          ]
        : [
            "",
            "【本幕核心 StateDelta 已全部推进完成】",
            "- 本幕既定 `requiredDeltas` 已在先前章节消耗完毕！严禁把已解决的旧里程碑翻出来再演一遍；本章请围绕人物代价、未决余波或出幕告别拆解分镜。",
          ]),
      ...(snapshot.recentResolvedProblems && snapshot.recentResolvedProblems.length > 0
        ? [
            "",
            "【近期已销账事项黑名单 (Resolved Checklist —— 严禁在本章再次当作核心矛盾重复上演！)】",
            ...snapshot.recentResolvedProblems.map((p) => `- ${p}`),
          ]
        : []),
      ...(threadPrevExitState
        ? [
            "",
            `【同叙事线程上一次挂起锚点（来自第 ${threadPrevExitState.chapterNumber} 章 —— 本章回切本线时必须先交代/承接该挂起动作，严禁悬念蒸发！）】`,
            JSON.stringify(threadPrevExitState.exitAnchor, null, 2),
          ]
        : []),
      ...(runtimeGuards.forceTimeSkipDirective
        ? [
            "",
            "【强制时间与空间推进指令 (Anti-Time-Freeze —— 必须执行)】",
            `- ${runtimeGuards.forceTimeSkipDirective}`,
          ]
        : []),
      ...(arcEmotionTarget
        ? [
            "",
            "【本章情绪曲线目标 (EmotionTarget)】",
            JSON.stringify(arcEmotionTarget, null, 2),
          ]
        : []),
      ...(authorProfile?.stageCatalog?.length
        ? [
            "",
            resolvedStagePolicy === "anchored_arena"
              ? "【可用物理舞台目录 (StageCatalog · 固定主舞台模式：允许驻留主会场，但必须用 dramaticFocusZone 切换戏剧焦点区并穿插后台密室/走廊)】"
              : "【可用物理舞台目录 (StageCatalog —— 必须从中切换 stageId，严禁困死在同一房间)】",
            JSON.stringify(
              authorProfile.stageCatalog.map((s) => ({
                entityId: s.entityId,
                name: s.name,
                category: s.category,
                sensoryDetails: s.sensoryDetails,
              })),
              null,
              2,
            ),
          ]
        : []),
      ...(authorProfile?.relationshipGraph?.length
        ? [
            "",
            "【核心关系轨迹 (RelationshipGraph)】",
            JSON.stringify(authorProfile.relationshipGraph, null, 2),
          ]
        : []),
      "",
      "【上一章结尾定格锚点 (prevExitState)】",
      prevChapter
        ? JSON.stringify(prevChapter.exitAnchor, null, 2)
        : "本章为全书第 1 章（开篇黄金切入点，无上一章锚点）",
      "",
      "【反套路与动作/舞台/意象冷却雷达 (RepetitionGuard)】",
      JSON.stringify(repetitionGuard, null, 2),
    ];

    if (dormantAlerts.length > 0) {
      promptLines.push(
        "",
        "【沉睡/临期伏笔提醒】",
        JSON.stringify(dormantAlerts.slice(0, 5), null, 2),
      );
    }

    if (pendingBridges.length > 0) {
      promptLines.push(
        "",
        "【强制剧情圆谎指令 (Mandatory Diegetic Bridges)】",
        ...pendingBridges.map((b) => `- ${b}`),
      );
    }

    if (
      steeringPatch &&
      (steeringPatch.bannedFormulaLoops.length > 0 ||
        steeringPatch.staleThreadReminders.length > 0 ||
        steeringPatch.extraCooledPhrases.length > 0)
    ) {
      promptLines.push(
        "",
        "【跨幕异构外脑纠偏令 (NextArcSteeringPatch —— 必须在本章分镜落实，禁止沿用上幕审疲套路！）】",
        ...(steeringPatch.bannedFormulaLoops.length > 0
          ? [
              `- 本幕禁止复演的同构剧情/劝降/对峙公式（必须换招或升级策略）：${steeringPatch.bannedFormulaLoops.join("；")}`,
            ]
          : []),
        ...(steeringPatch.staleThreadReminders.length > 0
          ? [
              `- 沉睡/待兑现支线唤醒提醒（择机自然接入推进）：${steeringPatch.staleThreadReminders.join("；")}`,
            ]
          : []),
        ...(steeringPatch.extraCooledPhrases.length > 0
          ? [
              `- 强制冷却的本书高频原创口癖/道具梗（分镜中勿再安排打卡）：${steeringPatch.extraCooledPhrases.join("、")}`,
            ]
          : []),
      );
    }

    if (canonicalDetailLocks.length > 0) {
      const directorReference = JSON.stringify({
        prePlannedCard,
        coreCharacterTrack,
        stageCatalog: authorProfile?.stageCatalog?.map((s) => s.name),
      });
      const relevantLocks = canonicalDetailLocks.filter((lock) =>
        directorReference.includes(lock.subjectName),
      );
      if (relevantLocks.length > 0) {
        promptLines.push(
          "",
          "【本章相关客观物理事实锁（只含原文验真事实，严禁写反）】",
          ...relevantLocks
            .slice(0, 16)
            .map(
              (l) =>
                `- [${l.subjectName} | ${l.category} | Ch.${l.sourceChapter}] ${l.detailFact}`,
            ),
        );
      }
    }

    if (narrativeObligations.length > 0) {
      promptLines.push(
        "",
        "【叙事欠账（必须在 addressedObligationIds 中登记本章实际兑现项；只安排真实场景，不得用一句二手转述糊弄）】",
        ...narrativeObligations.slice(0, 10).map(
          (o) =>
            `- [${o.obligationId} | ${o.status} | due Ch.${o.dueByChapter}${o.scheduledChapter ? ` | scheduled Ch.${o.scheduledChapter}` : ""}] ${o.summary}`,
        ),
      );
    }

    return {
      invariantsSection,
      activeIndexSection,
      userPrompt: promptLines.join("\n"),
      repetitionGuard,
    };
  }

  /**
   * Clean-slate compilation for the Writer Agent.
   * Implements progressive disclosure: expands ONLY participating entities, active stage map,
   * targeted foreshadowing, and the last 1-2 full chapters for micro-continuity.
   */
  compileWriterContext(brief: ChapterBrief): CompiledContextBundle {
    const chNum = brief.chapterTarget.chapterNumber;
    const prevChNum = chNum - 1;

    // Defensive host hydration: guarantee prevExitState is always populated for Ch.2+
    if (chNum > 1 && !brief.continuityAnchor.prevExitState) {
      const prevChapter = this.memory.getChapter(prevChNum);
      if (prevChapter?.exitAnchor) {
        brief.continuityAnchor.prevExitState = prevChapter.exitAnchor;
      }
    }

    const invariants = this.renderPinnedInvariantsSection();
    const { text: activeIndexText, snapshot: activeIndex } =
      this.renderActiveIndexSection(prevChNum);

    // Defensive host hydration: always attach future survival redlines & active physical barriers to brief
    if (!brief.protectedSurvivalEntities || brief.protectedSurvivalEntities.length === 0) {
      brief.protectedSurvivalEntities = this.deriveProtectedSurvivalEntities(chNum);
    }
    if (!brief.activeIsolatedGroups && activeIndex.isolatedGroups?.length) {
      brief.activeIsolatedGroups = activeIndex.isolatedGroups;
    }

    const authorProfile = this.memory.getAuthorProfile();
    const stageCatalogById = new Map(
      (authorProfile?.stageCatalog ?? []).map((s) => [s.entityId, s]),
    );

    // Collect participating entity IDs across all scenes + stage location + local factions
    const neededEntityIds = new Set<string>();
    if (brief.stageId) {
      neededEntityIds.add(brief.stageId);
    }
    if (brief.povConfig?.povEntityId) {
      neededEntityIds.add(brief.povConfig.povEntityId);
    }
    if (brief.activeStageMap.currentLocationId) {
      neededEntityIds.add(brief.activeStageMap.currentLocationId);
    }
    for (const fid of brief.activeStageMap.activeLocalFactionIds) {
      neededEntityIds.add(fid);
    }
    for (const scene of brief.beats.scenes) {
      if (scene.locationId) neededEntityIds.add(scene.locationId);
      for (const pid of scene.participantIds) {
        neededEntityIds.add(pid);
      }
      for (const fid of scene.focusCastIds ?? []) {
        neededEntityIds.add(fid);
      }
    }

    // Progressive disclosure: load full temporal views ONLY for participating entities,
    // plus build a lightweight entityNameMap & parent-chain lookup for `belongs_to` / `part_of` breadcrumbs.
    const expandedViews: EntityTemporalView[] = [];
    const entityNameMap = new Map<string, string>();
    const entityTypeMap = new Map<string, string>();
    const hierarchyParentMap = new Map<string, string>();
    for (const ent of this.memory.store.listEntities()) {
      entityNameMap.set(ent.id, ent.canonicalName);
      entityTypeMap.set(ent.id, ent.type);
    }
    for (const s of authorProfile?.stageCatalog ?? []) {
      entityNameMap.set(s.entityId, s.name);
      entityTypeMap.set(s.entityId, "location");
    }
    const resolveParentChain = (startId: string): string[] => {
      const chain: string[] = [];
      const visited = new Set<string>([startId]);
      let curId = startId;
      for (let hop = 0; hop < 3; hop++) {
        let parentId = hierarchyParentMap.get(curId);
        if (parentId === undefined) {
          const curFacts = this.memory.store.listTemporalFacts({
            subjectId: curId,
            atChapter: prevChNum,
          });
          const pFact = curFacts.find(
            (f) =>
              (f.predicate === "part_of" || f.predicate === "belongs_to") &&
              f.validToChapter === null,
          );
          parentId =
            pFact?.objectEntityId ??
            (typeof pFact?.value === "string" ? pFact.value.trim() : "");
          hierarchyParentMap.set(curId, parentId);
        }
        if (!parentId || visited.has(parentId)) break;
        visited.add(parentId);
        chain.push(entityNameMap.get(parentId) ?? parentId);
        curId = parentId;
      }
      return chain;
    };
    for (const eid of neededEntityIds) {
      const view = this.memory.getEntityView(eid, prevChNum);
      if (view) {
        const canonicalType = inferCanonicalEntityType(
          view.entity.id,
          view.entity.canonicalName,
          view.entity.type,
        );
        view.entity.type = canonicalType;
        expandedViews.push(view);
        entityNameMap.set(eid, view.entity.canonicalName);
        entityTypeMap.set(eid, canonicalType);
      }
    }

    // Helper to resolve entity/location IDs to natural human names
    const resolveName = (id: string): string => entityNameMap.get(id) ?? id;
    const isCharacterEntity = (id: string): boolean => {
      const t = entityTypeMap.get(id) ?? inferCanonicalEntityType(id, resolveName(id));
      return t === "character";
    };


    const recentChapters = this.memory.store.getRecentChapters(1, prevChNum);
    const lastChapter = recentChapters[recentChapters.length - 1];
    const timeHorizon =
      authorProfile?.timeHorizon ?? this.memory.getBookRoadmap()?.timeHorizon;

    const { stageRules, userPromptPayload } = renderWriterContextPayload({
      chNum,
      prevChNum,
      brief,
      invariants,
      activeIndex,
      authorProfile,
      timeHorizon,
      lastChapter,
      stageCatalogById,
      neededEntityIds,
      expandedViews,
      resolveName,
      isCharacterEntity,
      resolveHierarchyPath: resolveParentChain,
      canonicalDetailLocks: this.memory.store
        .getCanonicalDetailLocks()
        .filter((lock) => {
          const reference = JSON.stringify({
            scenes: brief.beats.scenes,
            entities: expandedViews.map((v) => ({
              id: v.entity.id,
              name: v.entity.canonicalName,
              aliases: v.entity.aliases,
            })),
          });
          return (
            neededEntityIds.has(lock.subjectEntityId ?? "") ||
            reference.includes(lock.subjectName)
          );
        }),
      nextArcSteeringPatch: this.memory.store.getNextArcSteeringPatch(),
    });

    const writingSkillSlice = this.compileGenreSkillSlice("writing", {
      volumeNumber: brief.chapterTarget.volumeNumber,
      maxTotalTokens: 550,
    });
    const combinedStageRules = writingSkillSlice.text
      ? `${stageRules}\n\n${writingSkillSlice.text}`
      : stageRules;

    const estimatedTokens =
      estimateTokens(invariants) +
      estimateTokens(activeIndexText) +
      estimateTokens(combinedStageRules) +
      estimateTokens(userPromptPayload);

    return {
      chapterNumber: chNum,
      systemSections: {
        invariants,
        active_index: activeIndexText,
        stage_rules: combinedStageRules,
      },
      userPromptPayload,
      activeIndex,
      estimatedTokens,
    };
  }

  /**
   * v8 (Plan A): Compiles a constant-budget (<= 4500 tokens) live Canon snapshot
   * specifically for ArcPlanner, OutlineDryRunner, and inter_volume_genesis.
   * Guarantees planning at Ch.300/Ch.500 uses real Canon state, live lifecycles,
   * all-path foreshadowing + LongArcVault hooks, and host-controlled OutlineRegistry.
   */
  compilePlanningCanonSnapshot(
    asOfChapter: number,
    targetVolumeNumber: number,
    options?: {
      targetChapterRange?: [number, number];
      maxTokens?: number;
    },
  ): PlanningCanonSnapshot {
    const store = this.memory.store;
    const authorProfile = this.memory.getAuthorProfile();
    const bookRoadmap = this.memory.getBookRoadmap();
    const template = getGenreBeatTemplate(
      authorProfile?.templateId ?? bookRoadmap?.templateId,
    );
    const activeIndex = this.memory.getActiveIndex(asOfChapter);
    const lastChapter =
      asOfChapter > 0 ? this.memory.getChapter(asOfChapter) : undefined;
    const targetStartCh = options?.targetChapterRange?.[0] ?? asOfChapter + 1;

    const volumePlans = this.memory.getVolumePlans();
    const currentVolumePlan =
      volumePlans.find((v) => v.volumeNumber === targetVolumeNumber) ??
      volumePlans[volumePlans.length - 1];

    const activePhase = (bookRoadmap?.phases ?? []).find(
      (p) =>
        (currentVolumePlan?.phaseIndex !== undefined &&
          p.phaseIndex === currentVolumePlan.phaseIndex) ||
        (targetStartCh >= p.estimatedChapterSpan[0] &&
          targetStartCh <= p.estimatedChapterSpan[1]),
    );

    // Collect genuinely verified observed delta IDs and their independent milestone lineage.
    const volStart = currentVolumePlan?.chapterRange[0] ?? 1;
    const milestoneIdsByDeltaId = new Map<string, string[]>();
    for (const arc of store.getArcPlans(targetVolumeNumber)) {
      for (const delta of arc.requiredDeltas ?? []) {
        if (delta.fulfillsMilestoneIds?.length) {
          milestoneIdsByDeltaId.set(delta.id, delta.fulfillsMilestoneIds);
        }
      }
    }
    const completedDeltaIds = new Set<string>();
    const fulfilledMilestoneIds = new Set<string>();
    const volumeDeltasForLineage: ObservedStateDelta[] = [];
    const projectionChaptersByNum = new Map(
      (store.getOutlineProjectionState()?.chapters ?? []).map((rec) => [
        rec.chapter.chapterNumber,
        rec.projectedDeltas ?? [],
      ]),
    );
    for (let ch = volStart; ch <= asOfChapter; ch++) {
      const committedRun = store
        .listChapterRuns(ch)
        .find((r) => r.stage === "COMMITTED");
      const chapterDeltas: ObservedStateDelta[] = committedRun
        ? (committedRun.memoryProposal?.observedDeltas ?? [])
        : (projectionChaptersByNum.get(ch) ?? []);
      for (const obs of chapterDeltas) {
        volumeDeltasForLineage.push(obs);
        if (obs.plannedDeltaId) {
          completedDeltaIds.add(obs.plannedDeltaId);
          for (const milestoneId of milestoneIdsByDeltaId.get(obs.plannedDeltaId) ?? []) {
            fulfilledMilestoneIds.add(milestoneId);
          }
        }
        for (const milestoneId of obs.fulfillsMilestoneIds ?? []) {
          fulfilledMilestoneIds.add(milestoneId);
        }
      }
    }
    const reconciliations = store.getArcReconciliations();
    for (const rec of reconciliations) {
      if (rec.volumeNumber !== targetVolumeNumber) continue;
      for (const id of rec.completedDeltaIds ?? []) {
        completedDeltaIds.add(id);
        for (const milestoneId of milestoneIdsByDeltaId.get(id) ?? []) {
          fulfilledMilestoneIds.add(milestoneId);
        }
      }
    }

    const facetRegistry = this.memory.getFacetRegistry();
    const registeredFacetKeys = new Set(facetRegistry.map((f) => f.facetKey));
    const remainingVolumeMilestones = (
      currentVolumePlan?.milestoneDeltas ?? []
    )
      .filter(
        (m) =>
          !fulfilledMilestoneIds.has(m.id) &&
          !isObservedDeltaFulfilled(m, volumeDeltasForLineage, facetRegistry, {
            ignorePlannedDeltaId: true,
          }),
      )
      .map((m) => sanitizeDeltaAgainstFacets(m, registeredFacetKeys));

    const lastArcReconciliationRaw = reconciliations[reconciliations.length - 1];
    const allCarryoverDeltas = (lastArcReconciliationRaw?.carryoverDeltas ?? [])
      .filter((d) => !completedDeltaIds.has(d.id))
      .map((d) => sanitizeDeltaAgainstFacets(d, registeredFacetKeys));
    const carryoverDeltas = allCarryoverDeltas.slice(0, 3);
    // Avoid duplicating carryoverDeltas inside lastArcReconciliation (keeps snapshot O(1) constant!)
    const lastArcReconciliation = lastArcReconciliationRaw
      ? {
          ...lastArcReconciliationRaw,
          carryoverDeltas: [],
        }
      : undefined;

    const recentArcSummaries = this.memory
      .listArcSummaries()
      .slice(-2)
      .map((summary) => ({
        arcId: summary.arcId,
        volumeNumber: summary.volumeNumber,
        chapterRange: summary.chapterRange,
        summary: summary.summary.slice(0, 120),
        milestoneEventIds: (summary.milestoneEventIds ?? []).slice(0, 6),
        tokenEstimate: summary.tokenEstimate,
        createdAtChapter: summary.createdAtChapter,
      }));
    const recentDigests =
      asOfChapter > 0
        ? this.memory
            .listChapterDigests([Math.max(1, asOfChapter - 4), asOfChapter])
            .slice(-5)
        : [];

    const allEntities = store.listEntities();
    const wikiByEntity = new Map(
      store.listWikiPages().map((w) => [w.entityId, w]),
    );
    const deceasedEntityIds = allEntities
      .filter((e) => e.lifecycle === "deceased")
      .map((e) => e.id)
      .slice(-24);

    const scopedActiveEntities = allEntities
      .filter(
        (e) =>
          e.lifecycle === "active" &&
          (e.tier === "protagonist" ||
            e.tier === "major" ||
            e.scopeVolume === undefined ||
            e.scopeVolume === targetVolumeNumber),
      )
      .sort((a, b) => {
        const tierRank = { protagonist: 0, major: 1, supporting: 2, minor: 3 };
        const diff = tierRank[a.tier] - tierRank[b.tier];
        if (diff !== 0) return diff;
        return (b.lastSeenChapter ?? 0) - (a.lastSeenChapter ?? 0);
      })
      .slice(0, 28)
      .map((e) => {
        const wiki = wikiByEntity.get(e.id);
        const lastPhase =
          wiki?.personalityPhases?.[wiki.personalityPhases.length - 1];
        const isUnderutilizedChar =
          e.type === "character" &&
          asOfChapter >= 12 &&
          (e.lastSeenChapter ?? 0) < asOfChapter - 8 &&
          (e.tier === "major" || e.tier === "supporting");
        const genderPrefix =
          e.type === "character" && e.gender && e.gender !== "unspecified"
            ? `[${e.gender === "male" ? "男" : e.gender === "female" ? "女" : e.gender}]`
            : "";
        const rawBrief = e.briefCard.trim();
        const briefWithHints = `${genderPrefix && !rawBrief.startsWith(genderPrefix) ? genderPrefix : ""}${rawBrief}${isUnderutilizedChar ? "（近1幕未出场，优先调度勿掉线）" : ""}`;
        return {
          id: e.id,
          canonicalName: e.canonicalName,
          type: e.type,
          tier: e.tier,
          lifecycle: e.lifecycle,
          ...(e.scopeVolume !== undefined ? { scopeVolume: e.scopeVolume } : {}),
          briefCard: briefWithHints,
          ...(lastPhase
            ? {
                latestArcNote: `Ch.${lastPhase.fromChapter} ${lastPhase.traitSummary}`,
              }
            : {}),
        };
      });

    const activeEntityIdSet = new Set(scopedActiveEntities.map((e) => e.id));
    const entityById = new Map(allEntities.map((entity) => [entity.id, entity]));
    const rolePriority = {
      protagonist: 0,
      love_interest: 1,
      antagonist: 2,
      ally_or_foil: 3,
    } as const;
    const activeCharacterCards = (authorProfile?.characterCards ?? [])
      .filter((card) => {
        const entity = entityById.get(card.entityId);
        return (
          entity?.lifecycle === "active" &&
          (entity.scopeVolume === undefined || entity.scopeVolume === targetVolumeNumber)
        );
      })
      .sort((a, b) => {
        const roleDiff = rolePriority[a.roleType] - rolePriority[b.roleType];
        if (roleDiff !== 0) return roleDiff;
        return (
          (entityById.get(b.entityId)?.lastSeenChapter ?? 0) -
          (entityById.get(a.entityId)?.lastSeenChapter ?? 0)
        );
      })
      .map((c) => {
        const wiki = wikiByEntity.get(c.entityId);
        const lastPhase =
          wiki?.personalityPhases?.[wiki.personalityPhases.length - 1];
        return lastPhase
          ? {
              ...c,
              evolvingMisbelief: `${c.evolvingMisbelief ?? c.misbelief}（最新演进@Ch.${lastPhase.fromChapter}：${lastPhase.traitSummary.slice(0, 60)}）`,
            }
          : { ...c };
      })
      .slice(0, 12);

    const activeStages = (authorProfile?.stageCatalog ?? [])
      .filter((s) => {
        const ent = store.getEntityById(s.entityId);
        if (!ent) return true;
        return (
          ent.lifecycle === "active" &&
          (ent.scopeVolume === undefined || ent.scopeVolume === targetVolumeNumber)
        );
      })
      .sort((a, b) => {
        const aCurrent = entityById.get(a.entityId)?.scopeVolume === targetVolumeNumber ? 0 : 1;
        const bCurrent = entityById.get(b.entityId)?.scopeVolume === targetVolumeNumber ? 0 : 1;
        if (aCurrent !== bCurrent) return aCurrent - bCurrent;
        return (
          (entityById.get(b.entityId)?.lastSeenChapter ?? 0) -
          (entityById.get(a.entityId)?.lastSeenChapter ?? 0)
        );
      })
      .map((stage) => ({
        ...stage,
        sensoryDetails: [...stage.sensoryDetails],
      }));

    // All-path foreshadowing (NEVER gated on truthBible!)
    const allOpenFs = store
      .listForeshadowing()
      .filter((f) => f.status === "open" || f.status === "hinted");
    const foreshadowingPriority = { main_plot: 0, arc: 1, flavor: 2 } as const;
    const lastForeshadowingTouch = (f: (typeof allOpenFs)[number]): number =>
      f.updates.length > 0
        ? Math.max(...f.updates.map((update) => update.chapter))
        : f.plantedChapter;
    const activeForeshadowing = allOpenFs
      .sort((a, b) => {
        const priorityDiff = foreshadowingPriority[a.priority] - foreshadowingPriority[b.priority];
        if (priorityDiff !== 0) return priorityDiff;
        const aDue = a.expectedPayoffMinChapter ?? Number.MAX_SAFE_INTEGER;
        const bDue = b.expectedPayoffMinChapter ?? Number.MAX_SAFE_INTEGER;
        if (aDue !== bDue) return aDue - bDue;
        const touchDiff = lastForeshadowingTouch(b) - lastForeshadowingTouch(a);
        if (touchDiff !== 0) return touchDiff;
        return b.plantedChapter - a.plantedChapter;
      })
      .slice(0, 14)
      .map((f) => ({
        id: f.id,
        title: f.title,
        priority: f.priority,
        status: f.status,
        revealStage: f.revealStage,
        plantedChapter: f.plantedChapter,
        plantedSummary: f.plantedSummary,
        ...(f.expectedPayoffMinChapter !== undefined
          ? { expectedPayoffMinChapter: f.expectedPayoffMinChapter }
          : {}),
        ...(f.expectedPayoffMaxChapter !== undefined
          ? { expectedPayoffMaxChapter: f.expectedPayoffMaxChapter }
          : {}),
        ...(f.isMisdirection ? { isMisdirection: true } : {}),
      }));

    const awakenedVaultHooks = this.memory
      .getLongArcVaultCandidates(asOfChapter, 25)
      .slice(0, 4)
      .map((f) => ({
        id: f.id,
        title: f.title,
        plantedChapter: f.plantedChapter,
        plantedSummary: f.plantedSummary,
        ...(f.expectedPayoffMinChapter !== undefined
          ? { expectedPayoffMinChapter: f.expectedPayoffMinChapter }
          : {}),
        ...(f.expectedPayoffMaxChapter !== undefined
          ? { expectedPayoffMaxChapter: f.expectedPayoffMaxChapter }
          : {}),
      }));

    const factEntityPriority = new Map(
      scopedActiveEntities.map((entity, index) => [entity.id, index] as const),
    );
    const currentFactSnapshots = store
      .listTemporalFacts({ atChapter: asOfChapter })
      .filter(
        (f) =>
          activeEntityIdSet.has(f.subjectId) &&
          f.predicate !== "custom_facet:character_loadout",
      )
      .sort((a, b) => {
        const entityDiff =
          (factEntityPriority.get(a.subjectId) ?? Number.MAX_SAFE_INTEGER) -
          (factEntityPriority.get(b.subjectId) ?? Number.MAX_SAFE_INTEGER);
        if (entityDiff !== 0) return entityDiff;
        const predicatePriority = (predicate: string): number =>
          predicate === "located_at"
            ? 0
            : predicate.startsWith("custom_facet:")
              ? 1
              : predicate === "exists_status"
                ? 2
                : predicate === "relation"
                  ? 3
                  : predicate === "knows" || predicate === "belief"
                    ? 4
                    : predicate === "controls_or_holds"
                      ? 5
                      : 6;
        const predicateDiff =
          predicatePriority(a.predicate) - predicatePriority(b.predicate);
        if (predicateDiff !== 0) return predicateDiff;
        const freshnessDiff = b.validFromChapter - a.validFromChapter;
        if (freshnessDiff !== 0) return freshnessDiff;
        return a.predicate.localeCompare(b.predicate);
      })
      .slice(0, 32)
      .map((f) => ({
        subjectId: f.subjectId,
        predicate: f.predicate,
        ...(f.objectEntityId ? { objectEntityId: f.objectEntityId } : {}),
        value: f.value,
        validFromChapter: f.validFromChapter,
      }));

    const outlineRegistry =
      store.getOutlineRegistry() ??
      createInitialOutlineRegistry(template, asOfChapter);

    const recentVolumeArchetypeBlacklist = this.memory
      .listVolumeSummaries()
      .slice(-3)
      .filter((vs) => Boolean(vs.archetypeSignature))
      .map((vs) => ({
        volumeNumber: vs.volumeNumber,
        structureArchetype: vs.archetypeSignature!.structureArchetype,
        conflictEngine: vs.archetypeSignature!.conflictEngine,
        antagonistTactic: vs.archetypeSignature!.antagonistTactic,
        payoffStyle: vs.archetypeSignature!.payoffStyle,
        ...(vs.archetypeSignature!.coreResolutionPattern
          ? { coreResolutionPattern: vs.archetypeSignature!.coreResolutionPattern }
          : {}),
        ...(vs.archetypeSignature!.highFreqMechanicTerms?.length
          ? { highFreqMechanicTerms: vs.archetypeSignature!.highFreqMechanicTerms }
          : {}),
        ...(vs.archetypeSignature!.climaxMechanism
          ? { climaxMechanism: vs.archetypeSignature!.climaxMechanism }
          : {}),
      }));

    const confirmedRevealKeys = outlineRegistry.revealTopics
      .filter((t) => t.status === "confirmed" || t.status === "metabolized")
      .map((t) => t.topicKey)
      .slice(-24);

    const planningSkillSlice = this.compileGenreSkillSlice("planning", {
      volumeNumber: targetVolumeNumber,
      maxTotalTokens: 300,
    });
    const allStoredArcs = store.getArcPlans();
    const precedingAllArcs = allStoredArcs.filter(
      (a) => a.chapterRange[1] < targetStartCh,
    );
    const precedingVolArcs = precedingAllArcs.filter(
      (a) => a.volumeNumber === targetVolumeNumber,
    );
    const previousVolumesForGuard = volumePlans.filter(
      (v) => v.volumeNumber < targetVolumeNumber,
    );
    const conflictEngineGuard = computeConflictEngineGuards({
      allPreviousArcs: precedingAllArcs,
      currentVolumeArcs: precedingVolArcs,
      previousVolumes: previousVolumesForGuard,
      templateId: template.templateId,
    });
    const worldMediumAnchor = authorProfile?.readerContract?.worldMediumAnchor?.trim() || undefined;
    const diegeticGrammar = authorProfile?.readerContract?.diegeticGrammar;

    const policyWindowStart = Math.max(
      1,
      (options?.targetChapterRange?.[0] ?? currentVolumePlan?.chapterRange[0] ?? asOfChapter + 1) - 10,
    );
    const policyWindowEnd =
      (currentVolumePlan?.chapterRange[1] ?? options?.targetChapterRange?.[1] ?? asOfChapter + 60) + 15;
    const scopedKeyEventPolicies = (authorProfile?.keyEventPolicies ?? []).filter(
      (policy) =>
        !policy.allowedChapterRanges?.length ||
        policy.allowedChapterRanges.some(
          ([start, end]) => end >= policyWindowStart && start <= policyWindowEnd,
        ),
    );

    const snapshot: PlanningCanonSnapshot = {
      asOfChapter,
      targetVolumeNumber,
      ...(options?.targetChapterRange
        ? { targetChapterRange: options.targetChapterRange }
        : {}),
      timeHorizon: authorProfile?.timeHorizon ?? bookRoadmap?.timeHorizon,
      currentStoryTime: lastChapter?.storyTime ?? activeIndex.storyTime,
      ...(activePhase
        ? {
            activePhase: {
              ...activePhase,
              milestoneDeltas: activePhase.milestoneDeltas?.map((delta) => ({
                ...delta,
                costOrTrigger: (delta.costOrTrigger ?? "").slice(0, 60),
              })),
            },
          }
        : {}),
      endgameVision: bookRoadmap?.endgameVision,
      coreTheme: bookRoadmap?.coreTheme,
      ...(currentVolumePlan
        ? {
            currentVolumePlan: {
              ...currentVolumePlan,
              ...(currentVolumePlan.timeSpanBudget
                ? { timeSpanBudget: { ...currentVolumePlan.timeSpanBudget } }
                : {}),
            },
          }
        : {}),
      remainingVolumeMilestones,
      completedDeltaIds: Array.from(completedDeltaIds).slice(-40),
      carryoverDeltas,
      carryoverTotalCount: allCarryoverDeltas.length,
      recentArcSummaries,
      recentDigests,
      ...(lastArcReconciliation ? { lastArcReconciliation } : {}),
      activeEntities: scopedActiveEntities,
      deceasedEntityIds,
      activeCharacterCards,
      activeStages,
      ...(scopedKeyEventPolicies.length > 0
        ? { keyEventPolicies: scopedKeyEventPolicies }
        : {}),
      activeForeshadowing,
      awakenedVaultHooks,
      currentFactSnapshots,
      outlineRegistry,
      recentVolumeArchetypeBlacklist,
      pendingAftershockDebts: activeIndex.pendingAftershockDebts ?? [],
      confirmedRevealKeys,
      ...(planningSkillSlice.appliedSkillIds.length > 0
        ? {
            activeSkillIds: planningSkillSlice.appliedSkillIds,
            planningSkillGuidance: planningSkillSlice.text,
          }
        : {}),
      ...(worldMediumAnchor ? { worldMediumAnchor } : {}),
      ...(diegeticGrammar ? { diegeticGrammar } : {}),
      conflictEngineGuard,
      tokenEstimate: 0,
    };

    // Enforce hard O(1) constant budget (default <= 7500 tokens even at Ch.500+,
    // preserving core cast cards incl. protagonist/leads/antagonist and reachable stage graph)
    const maxTokens = options?.maxTokens ?? 7500;
    let steps = 0;
    while (estimateTokens(JSON.stringify(snapshot)) > maxTokens && steps < 120) {
      steps += 1;
      if (snapshot.currentVolumePlan?.milestoneDeltas) {
        delete snapshot.currentVolumePlan.milestoneDeltas;
      } else if (snapshot.activePhase?.milestoneDeltas?.length) {
        delete snapshot.activePhase.milestoneDeltas;
      } else if (snapshot.currentVolumePlan?.archetypePlan) {
        delete snapshot.currentVolumePlan.archetypePlan;
      } else if (snapshot.currentFactSnapshots.length > 10) {
        snapshot.currentFactSnapshots = snapshot.currentFactSnapshots.slice(0, 10);
      } else if (snapshot.recentDigests.length > 2) {
        snapshot.recentDigests = snapshot.recentDigests.slice(-2);
      } else if (snapshot.activeEntities.length > 14) {
        snapshot.activeEntities = snapshot.activeEntities.slice(0, 14);
      } else if (snapshot.activeForeshadowing.length > 8) {
        snapshot.activeForeshadowing = snapshot.activeForeshadowing.slice(0, 8);
      } else if (snapshot.recentArcSummaries.length > 1) {
        snapshot.recentArcSummaries = snapshot.recentArcSummaries.slice(-1);
      } else if (snapshot.activeCharacterCards.length > 6) {
        snapshot.activeCharacterCards = snapshot.activeCharacterCards.slice(0, 6);
      } else if (snapshot.activeStages.length > 8) {
        snapshot.activeStages = snapshot.activeStages.slice(0, 8);
      } else if (snapshot.outlineRegistry.revealTopics.length > 12) {
        snapshot.outlineRegistry.revealTopics =
          snapshot.outlineRegistry.revealTopics.slice(-12);
      } else if (snapshot.outlineRegistry.setpieces.length > 12) {
        snapshot.outlineRegistry.setpieces =
          snapshot.outlineRegistry.setpieces.slice(-12);
      } else if (snapshot.activeCharacterCards.some((c) => (c.voiceSample?.length ?? 0) > 24)) {
        for (const c of snapshot.activeCharacterCards) {
          c.voiceSample = (c.voiceSample ?? "").slice(0, 16);
          c.quirkOrSubtext = (c.quirkOrSubtext ?? "").slice(0, 20);
          c.want = (c.want ?? "").slice(0, 24);
          c.fear = (c.fear ?? "").slice(0, 24);
          c.misbelief = (c.misbelief ?? "").slice(0, 24);
        }
      } else if (snapshot.activeEntities.some((e) => e.briefCard.length > 44)) {
        for (const e of snapshot.activeEntities) {
          if (e.briefCard.length > 44) {
            e.briefCard = `${e.briefCard.slice(0, 41)}…`;
          }
        }
      } else if (snapshot.activeStages.some((s) => s.sensoryDetails.length > 1)) {
        for (const s of snapshot.activeStages) {
          s.sensoryDetails = s.sensoryDetails.slice(0, 1);
          s.dramaticAffordance = s.dramaticAffordance.slice(0, 32);
        }
      } else if (snapshot.completedDeltaIds.length > 6) {
        snapshot.completedDeltaIds = snapshot.completedDeltaIds.slice(-6);
      } else if (snapshot.confirmedRevealKeys.length > 12) {
        snapshot.confirmedRevealKeys = snapshot.confirmedRevealKeys.slice(-12);
      } else if (snapshot.recentVolumeArchetypeBlacklist.length > 2) {
        snapshot.recentVolumeArchetypeBlacklist =
          snapshot.recentVolumeArchetypeBlacklist.slice(-2);
      } else if (snapshot.awakenedVaultHooks.length > 2) {
        snapshot.awakenedVaultHooks = snapshot.awakenedVaultHooks.slice(0, 2);
      } else if (snapshot.pendingAftershockDebts.length > 1) {
        snapshot.pendingAftershockDebts = snapshot.pendingAftershockDebts.slice(0, 1);
      } else if (snapshot.recentArcSummaries.some((summary) => summary.summary.length > 240)) {
        snapshot.recentArcSummaries = snapshot.recentArcSummaries.map((summary) => ({
          ...summary,
          summary: summary.summary.slice(0, 240),
          milestoneEventIds: (summary.milestoneEventIds ?? []).slice(0, 6),
        }));
      } else if (snapshot.recentDigests.some((digest) => digest.sceneBreakdown.length > 1)) {
        snapshot.recentDigests = snapshot.recentDigests.map((digest) => ({
          ...digest,
          sceneBreakdown: digest.sceneBreakdown
            .slice(0, 1)
            .map((scene) => scene.slice(0, 80)),
          oneLineHook: digest.oneLineHook.slice(0, 60),
          resolvedProblems: digest.resolvedProblems
            .slice(0, 2)
            .map((problem) => problem.slice(0, 60)),
          foreshadowingTouchedIds: (digest.foreshadowingTouchedIds ?? []).slice(0, 2),
          tropeTags: (digest.tropeTags ?? []).slice(0, 2),
        }));
      } else if (
        (snapshot.lastArcReconciliation?.completedDeltaIds.length ?? 0) > 4 ||
        (snapshot.lastArcReconciliation?.missedDeltaIds.length ?? 0) > 4
      ) {
        snapshot.lastArcReconciliation!.completedDeltaIds =
          snapshot.lastArcReconciliation!.completedDeltaIds.slice(0, 4);
        snapshot.lastArcReconciliation!.missedDeltaIds =
          snapshot.lastArcReconciliation!.missedDeltaIds.slice(0, 4);
      } else if (snapshot.activeEntities.length > 8) {
        snapshot.activeEntities = snapshot.activeEntities.slice(0, 8);
      } else if (snapshot.activeCharacterCards.length > 4) {
        snapshot.activeCharacterCards = snapshot.activeCharacterCards.slice(0, 4);
      } else if (snapshot.activeForeshadowing.length > 4) {
        snapshot.activeForeshadowing = snapshot.activeForeshadowing.slice(0, 4);
      } else if (snapshot.outlineRegistry.revealTopics.length > 6) {
        snapshot.outlineRegistry.revealTopics =
          snapshot.outlineRegistry.revealTopics.slice(-6);
      } else if (snapshot.outlineRegistry.setpieces.length > 6) {
        snapshot.outlineRegistry.setpieces =
          snapshot.outlineRegistry.setpieces.slice(-6);
      } else if (snapshot.activeEntities.some((entity) => entity.briefCard.length > 28)) {
        for (const entity of snapshot.activeEntities) {
          if (entity.briefCard.length > 28) {
            entity.briefCard = `${entity.briefCard.slice(0, 25)}…`;
          }
        }
      } else if (snapshot.activeForeshadowing.some((item) => item.plantedSummary.length > 32)) {
        for (const item of snapshot.activeForeshadowing) {
          item.plantedSummary = item.plantedSummary.slice(0, 32);
        }
      } else if (snapshot.recentVolumeArchetypeBlacklist.length > 1) {
        snapshot.recentVolumeArchetypeBlacklist =
          snapshot.recentVolumeArchetypeBlacklist.slice(-1);
      } else if (snapshot.recentArcSummaries.some((summary) => summary.archetypeSignature)) {
        for (const summary of snapshot.recentArcSummaries) {
          delete summary.archetypeSignature;
        }
      } else if (snapshot.recentDigests.length > 1) {
        snapshot.recentDigests = snapshot.recentDigests.slice(-1);
      } else if (snapshot.currentVolumePlan &&
        ((snapshot.currentVolumePlan.coreConflict?.length ?? 0) > 72 ||
          (snapshot.currentVolumePlan.climaxTarget?.length ?? 0) > 72)) {
        snapshot.currentVolumePlan.title = snapshot.currentVolumePlan.title.slice(0, 32);
        snapshot.currentVolumePlan.coreConflict =
          snapshot.currentVolumePlan.coreConflict.slice(0, 72);
        snapshot.currentVolumePlan.climaxTarget =
          snapshot.currentVolumePlan.climaxTarget.slice(0, 72);
        snapshot.currentVolumePlan.relationshipExitGoal =
          snapshot.currentVolumePlan.relationshipExitGoal?.slice(0, 60);
        if (snapshot.currentVolumePlan.timeSpanBudget) {
          snapshot.currentVolumePlan.timeSpanBudget.rationale =
            snapshot.currentVolumePlan.timeSpanBudget.rationale?.slice(0, 72);
        }
        snapshot.currentVolumePlan.entryPredicates =
          snapshot.currentVolumePlan.entryPredicates?.map((assertion) => ({
            ...assertion,
            label: assertion.label.slice(0, 72),
          }));
        snapshot.currentVolumePlan.exitPredicates =
          snapshot.currentVolumePlan.exitPredicates?.map((assertion) => ({
            ...assertion,
            label: assertion.label.slice(0, 72),
          }));
      } else if (snapshot.activeCharacterCards.some((card) =>
        [card.stakes, card.hardBoundary, card.habitualDefense, card.evolvingMisbelief]
          .some((value) => (value?.length ?? 0) > 28),
      )) {
        for (const card of snapshot.activeCharacterCards) {
          card.stakes = card.stakes.slice(0, 20);
          card.hardBoundary = card.hardBoundary?.slice(0, 20);
          card.habitualDefense = card.habitualDefense?.slice(0, 20);
          card.evolvingMisbelief = card.evolvingMisbelief?.slice(0, 20);
        }
      } else if (snapshot.activeCharacterCards.some((card) =>
        card.diegeticNicknamePlan || card.source,
      )) {
        for (const card of snapshot.activeCharacterCards) {
          delete card.diegeticNicknamePlan;
          delete card.source;
        }
      } else if (snapshot.activePhase &&
        ((snapshot.activePhase.thematicGoal?.length ?? 0) > 100 ||
          (snapshot.activePhase.scaleLimitNote?.length ?? 0) > 100)) {
        snapshot.activePhase.title = snapshot.activePhase.title.slice(0, 40);
        snapshot.activePhase.thematicGoal = snapshot.activePhase.thematicGoal.slice(0, 100);
        snapshot.activePhase.scaleLimitNote = snapshot.activePhase.scaleLimitNote.slice(0, 100);
      } else if (snapshot.activeStages.length > 4) {
        snapshot.activeStages = snapshot.activeStages.slice(0, 4);
      } else if (snapshot.activeEntities.length > 4) {
        snapshot.activeEntities = snapshot.activeEntities.slice(0, 4);
      } else if ((snapshot.lastArcReconciliation?.predicateResults.length ?? 0) > 2) {
        snapshot.lastArcReconciliation!.predicateResults =
          snapshot.lastArcReconciliation!.predicateResults.slice(0, 2);
      } else if (snapshot.confirmedRevealKeys.length > 4) {
        snapshot.confirmedRevealKeys = snapshot.confirmedRevealKeys.slice(-4);
      } else if (snapshot.outlineRegistry.revealTopics.length > 4) {
        snapshot.outlineRegistry.revealTopics =
          snapshot.outlineRegistry.revealTopics.slice(-4);
      } else if (snapshot.outlineRegistry.setpieces.length > 4) {
        snapshot.outlineRegistry.setpieces =
          snapshot.outlineRegistry.setpieces.slice(-4);
      } else if (snapshot.currentFactSnapshots.length > 6) {
        snapshot.currentFactSnapshots = snapshot.currentFactSnapshots.slice(0, 6);
      } else if (
        snapshot.remainingVolumeMilestones.some(
          (delta) => (delta.costOrTrigger?.length ?? 0) > 40,
        )
      ) {
        snapshot.remainingVolumeMilestones = snapshot.remainingVolumeMilestones.map((delta) => ({
          ...delta,
          costOrTrigger: (delta.costOrTrigger ?? "").slice(0, 40),
        }));
      } else if (
        snapshot.carryoverDeltas.some((delta) => (delta.costOrTrigger?.length ?? 0) > 40)
      ) {
        snapshot.carryoverDeltas = snapshot.carryoverDeltas.map((delta) => ({
          ...delta,
          costOrTrigger: (delta.costOrTrigger ?? "").slice(0, 40),
        }));
      } else {
        break;
      }
    }
    snapshot.tokenEstimate = estimateTokens(JSON.stringify(snapshot));
    if (snapshot.tokenEstimate > maxTokens) {
      throw new Error(
        `PlanningCanonSnapshot 超出硬预算：${snapshot.tokenEstimate} > ${maxTokens} tokens；强制保留内容过多，必须先压缩书级里程碑/债务或调整显式预算，禁止带病规划。`,
      );
    }
    return snapshot;
  }
}
