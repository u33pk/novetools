import type {
  ChapterBrief,
  CharacterChoiceSimResult,
  CompiledContextBundle,
  ContextAndPipelineBudgets,
  EntityTemporalView,
  ProtectedSurvivalAnchor,
} from "../domain/index.js";
import {
  formatElapsedMinutesToChineseShichen,
  type MemoryService,
} from "../memory/index.js";
import { computeRuntimeOutlineGuards } from "../outline/index.js";
import { recommendSamplePointers } from "../quality/index.js";
import {
  estimateTokens,
  inferCanonicalEntityType,
} from "../storage/index.js";
import { RepetitionGuardAnalyzer } from "./repetition-guard.js";

/**
 * Strips transient weather/consumable prop anchors from static location cards so
 * returning to a location does not freeze the weather or props across 20 chapters.
 */
function sanitizeStaticLocationCard(text: string): string {
  return text
    .replace(/\*\*场景锚\*\*：[^\n]+/g, "")
    .replace(/暴雨夜核心舞台：/g, "核心室内空间：")
    .replace(/、?冰咖啡(水痕)?/g, "")
    .replace(/外暴雨压城，?/g, "")
    .trim();
}

/**
 * Hard-bounds an entity's Wiki markdown before injecting into Writer context:
 * always preserves the core character bio header + at most the last 3 `[第X章]` observations,
 * capped at `maxTokens` (default 320 tokens) so context size stays constant at 1000+ chapters.
 */
export function compactWikiForWriterContext(
  markdown: string,
  maxTokens = 320,
): string {
  const raw = (markdown ?? "").trim();
  if (!raw) return "";

  const lines = raw.split(/\r?\n/);
  const headerLines: string[] = [];
  const chapterNoteBlocks: string[] = [];
  let currentNote: string[] | null = null;

  for (const line of lines) {
    if (/^-\s*\[第\s*\d+\s*章\]/.test(line.trim())) {
      if (currentNote) {
        chapterNoteBlocks.push(currentNote.join("\n").trim());
      }
      currentNote = [line];
    } else if (currentNote) {
      if (line.trim().length > 0) {
        currentNote.push(line);
      }
    } else {
      headerLines.push(line);
    }
  }
  if (currentNote) {
    chapterNoteBlocks.push(currentNote.join("\n").trim());
  }

  const keptNotes = chapterNoteBlocks.slice(-3);
  let assembled = [
    headerLines.join("\n").trim(),
    ...(keptNotes.length > 0
      ? ["", "【近期关键状态演进（仅保留最近3条）】", ...keptNotes]
      : []),
  ]
    .filter(Boolean)
    .join("\n");

  while (estimateTokens(assembled) > maxTokens && assembled.length > 180) {
    assembled = `${assembled.slice(0, Math.floor(assembled.length * 0.85)).trim()}…`;
  }
  return assembled;
}

export class ContextCompiler {
  readonly repetitionAnalyzer = new RepetitionGuardAnalyzer();

  constructor(
    private readonly memory: MemoryService,
    private readonly budgets: ContextAndPipelineBudgets,
  ) {}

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
      lines.push("", "【已过期定时规则硬警示（严禁再写刚体读秒或保护期未解）】");
      for (const ex of snapshot.expiredTimedRuleAlerts) {
        lines.push(`- ${ex.alertText}`);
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
    const repetitionGuard = this.repetitionAnalyzer.computeRepetitionGuard({
      targetChapterNumber,
      recentDigests,
      volumeDigests,
      knownEntityNames,
      recentChapters,
      constitution: this.memory.getConstitution(),
      stageCatalog: authorProfile?.stageCatalog,
      motifBudget: authorProfile?.motifBudget,
      confirmedReveals: snapshot.confirmedReveals,
    });
    const dormantAlerts = this.memory.detectDormantForeshadowing(prevChNum);
    const pendingBridges = this.memory.store.getPendingDiegeticBridges();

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
            "【世界轨 · 已过期定时规则硬拦截（严禁在分镜里再次编写已失效的保护期/刚体读秒）】",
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
                sides: truthBible.sides.map((s) => ({
                  name: s.name,
                  surfaceGoal: s.surfaceGoal,
                  hiddenConspiracy: s.hiddenConspiracy,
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
            "【可用物理舞台目录 (StageCatalog —— 必须从中切换 stageId，严禁困死在同一房间)】",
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

    return {
      invariantsSection,
      activeIndexSection,
      userPrompt: promptLines.join("\n"),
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

    // Progressive disclosure: load full temporal views ONLY for participating entities
    const expandedViews: EntityTemporalView[] = [];
    const entityNameMap = new Map<string, string>();
    const entityTypeMap = new Map<string, string>();
    for (const s of authorProfile?.stageCatalog ?? []) {
      entityNameMap.set(s.entityId, s.name);
      entityTypeMap.set(s.entityId, "location");
    }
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

    // Build natural-language author scene memo instead of raw machine JSON
    const totalWeight = brief.beats.scenes.reduce(
      (sum, s) => sum + (s.weightRatio || 1),
      0,
    );
    const targetMidWords = Math.round(
      (brief.chapterTarget.targetWordRange[0] +
        brief.chapterTarget.targetWordRange[1]) /
        2,
    );

    const stageInfo = stageCatalogById.get(
      brief.stageId ?? brief.activeStageMap.currentLocationId,
    );
    const openingMode = brief.continuityAnchor.openingMode ?? "mid_action";
    const endingMode = brief.continuityAnchor.endingMode ?? "quiet_cut";
    const targetTime = brief.continuityAnchor.targetStoryTime;
    const pov = brief.povConfig;
    const recentChapters = this.memory.store.getRecentChapters(1, prevChNum);
    const lastChapter = recentChapters[recentChapters.length - 1];
    const isParallelCutaway = pov?.povMode === "parallel_cutaway";
    const dayGap =
      !isParallelCutaway &&
      targetTime?.day !== undefined &&
      lastChapter?.storyTime?.day !== undefined
        ? targetTime.day - lastChapter.storyTime.day
        : 0;
    const isBigTimeJump =
      !isParallelCutaway &&
      (dayGap >= 7 || brief.continuityAnchor.timeFlowMode === "time_jump_montage");

    const openingDirectiveMap: Record<string, string> = {
      mid_action: "【动作进行中直接切入】开篇第一句直接落在正在进行的动作、身体移动或突发状况中，严禁先写两段天气/光影/建筑环境描写！",
      dialogue_cut_in: "【对话直接切入】开篇第一段必须直接由人物开口说台词引出冲突或互动，严禁在第一句说话前铺垫大段风景或背景介绍！",
      aftermath_cut: "【结果/余波切入】跳过过程直接切入事情发生后的现场或反应，用只言片语交代时间跨度。",
      slice_of_life_detail: "【生活细部切入】用一个具体物件、动作或生活小麻烦引出场景（环境描写限 2 句以内，禁止抒情空镜头）。",
    };
    const endingDirectiveMap: Record<string, string> = {
      quiet_cut: "【平静自然收束】写完本场最后一个真实动作或念头即可收笔，禁止强行拔高主题、禁止用‘在这一刻/拉开了序幕/命运’收尾。",
      dialogue_cutoff: "【对白截断收尾】停在某句带潜台词或轻巧斗嘴的对白上，不要再补两段心理独白解释。",
      unresolved_action: "【未决动作/信息差收尾】停在一个刚露头的小动作或没说完的半句话上，留白给读者想象。",
      dramatic_hook: "【强悬念折点钩子】本章为关键情绪峰值或折点，章末落在一个实打实的新变故/危机/揭秘上。",
    };

    const timeHorizonForMemo =
      authorProfile?.timeHorizon ?? this.memory.getBookRoadmap()?.timeHorizon;
    let exactHourClockNote = "";
    if (
      timeHorizonForMemo?.unit === "hours" &&
      typeof targetTime?.elapsedMinutes === "number" &&
      Number.isFinite(targetTime.elapsedMinutes)
    ) {
      const calc = formatElapsedMinutesToChineseShichen(
        targetTime.elapsedMinutes,
        0,
        timeHorizonForMemo.totalValue,
      );
      exactHourClockNote = ` | 【宿主精确校时（严禁自行心算错位）】：当前 ${calc.hhmm}${
        calc.remainingMinutes !== undefined
          ? `，距 ${timeHorizonForMemo.totalValue} 小时总死线精确剩余 ${calc.remainingMinutes} 分钟`
          : ""
      }；若文中需提传统时辰，此时间严格对应「${calc.shichen}」`;
    }

    const memoLines: string[] = [
      `### 1. 章节目标、时间坐标与分镜总要求`,
      `- 拟定标题：《${brief.chapterTarget.workingTitle}》`,
      ...(activeIndex.volumeProgressText && activeIndex.arcProgressText
        ? [
            `- 全书进度坐标：${activeIndex.volumeProgressText} | ${activeIndex.arcProgressText}`,
          ]
        : []),
      `- 本章时间坐标：${
        targetTime
          ? `第 ${targetTime.day} 天 · ${targetTime.period ?? targetTime.label}${targetTime.calendarHint ? `（${targetTime.calendarHint}）` : ""}`
          : brief.continuityAnchor.timeGap
      }（时间过渡：${brief.continuityAnchor.timeGap}）${exactHourClockNote}`,
      ...(pov
        ? [
            `- 本章叙事视角 (POV)：由【${resolveName(pov.povEntityId)}】主视角推进（模式：${pov.povMode}${pov.reason ? `，用途：${pov.reason}` : ""}）`,
          ]
        : []),
      `- 建议正文字数：${brief.chapterTarget.targetWordRange[0]} ~ ${brief.chapterTarget.targetWordRange[1]} 字（中心目标约 ${targetMidWords} 字；靠对话交锋、具体小动作与留白撑足戏份，严禁靠心理独白和景物凑字数）`,
      `- 节奏基调：${brief.chapterTarget.pacingGoal}${brief.chapterTarget.pacingRole ? `（节拍角色：${brief.chapterTarget.pacingRole}）` : ""}`,
      ...(brief.chapterTarget.primaryExperienceGoal
        ? [
            `- 【本章前台唯一主导体验目标】：${brief.chapterTarget.primaryExperienceGoal}（请把笔墨重心放在这一件事上：写活人情、抉择或余波；下方的阴谋线索、技能物品与世界规则仅作【后台不得违背的事实约束】，绝不要在正文里逐项背诵或做侦探报告！）`,
          ]
        : []),
      `- 本章核心戏剧矛盾：${brief.beats.coreProblemToSolve}`,
      ...(brief.pendingAftershockDebts && brief.pendingAftershockDebts.length > 0
        ? [
            `- 本章须留出呼吸承接的近期重创余波（用小动作、停顿、旧物或嘴硬表达，严禁写成空洞心理说教）：${brief.pendingAftershockDebts.map((d) => `第${d.triggerChapter}章「${d.triggerSummary}」`).join("；")}`,
          ]
        : []),
      ...(brief.characterChoiceSims && brief.characterChoiceSims.length > 0
        ? [
            "- 本章核心人物真实内驱抉择底色（仅供把握动作、停顿与不完美的人性反应，绝不可让角色直白宣讲心理分析）：",
            ...brief.characterChoiceSims.map(
              (s) =>
                `  * 【${s.characterName}】此刻最想护住/得到：${s.trueDesireNow}；有代价的真实行动倾向：${s.likelyFlawedOrCostlyAction}；藏在嘴边的潜台词质感：“${s.unspokenLine}”`,
            ),
          ]
        : []),
      ...(brief.emotionTarget
        ? [
            `- 本章核心情绪与读者体验：${brief.emotionTarget.primaryEmotion}（张力强度 ${brief.emotionTarget.intensity}/5）—— 必须让读者感受到：${brief.emotionTarget.readerPayoff}`,
          ]
        : []),
      ...(brief.plannedDeltas && brief.plannedDeltas.length > 0
        ? [
            "- 本章必须真实发生的关系/局势转折：",
            ...brief.plannedDeltas.map(
              (d) =>
                `  * ${resolveName(d.subjectId)}${d.objectId ? ` ↔ ${resolveName(d.objectId)}` : ""}：从「${d.fromState}」推进到「${d.toState}」（推动力：${d.costOrTrigger}）`,
            ),
          ]
        : []),
      ...(stageInfo && openingMode === "slice_of_life_detail"
        ? [
            `- 本章主舞台空间参照（${stageInfo.name}，仅作背景用，禁止大段写景）：${stageInfo.dramaticAffordance}`,
          ]
        : []),
      "",
      `### 2. 开篇切入与收尾落点硬指令`,
      `- 开篇切入（${openingMode}）：${openingDirectiveMap[openingMode] ?? openingDirectiveMap.mid_action}`,
      `- 开头接点：${
        isBigTimeJump
          ? `【大时间跨越切入 · 严禁原地续写】距第 ${lastChapter?.chapterNumber ?? prevChNum} 章已过去 ${dayGap >= 7 ? `${dayGap} 天` : "数周/数月"}（新时间坐标：第 ${targetTime?.day ?? "?"} 天${targetTime?.calendarHint ? ` · ${targetTime.calendarHint}` : ""}）。上一章的场景与即时动作早已结束，请直接在新时间点与新舞台起戏，严禁把上一章最后一秒的动作或倒计时硬接到本章开头！`
          : brief.continuityAnchor.threadPrevExitState
            ? `【跨线回切承接】上一章切去别处，但本叙事线上一次（第 ${brief.continuityAnchor.threadPrevChapterNumber ?? "?"} 章）挂起在「${resolveName(brief.continuityAnchor.threadPrevExitState.locationId)}」（状态：${brief.continuityAnchor.threadPrevExitState.ongoingAction}，末刻：${brief.continuityAnchor.threadPrevExitState.lastLineOrMoment}），开篇必须自然交代本线如何走出该险境/僵局，严禁悬念蒸发！`
            : brief.continuityAnchor.prevExitState
              ? `承接上一章定格（地点：${resolveName(brief.continuityAnchor.prevExitState.locationId)}，在场：${brief.continuityAnchor.prevExitState.presentEntityIds.map(resolveName).join("、")}，状态：${brief.continuityAnchor.prevExitState.ongoingAction}）`
              : "卷首开篇切入"
      }`,
      `- 章末收尾（${endingMode}）：${endingDirectiveMap[endingMode] ?? endingDirectiveMap.quiet_cut}（落点：${brief.continuityAnchor.targetExitHook}）`,
      "",
      `### 3. 逐镜分镜脚本（对照分镜“看图拍戏”）`,
    ];

    brief.beats.scenes.forEach((s, idx) => {
      const sceneWords = Math.round(
        targetMidWords * ((s.weightRatio || 1) / (totalWeight || 1)),
      );
      const focusIds = (
        s.focusCastIds && s.focusCastIds.length > 0
          ? s.focusCastIds
          : s.participantIds
      ).filter(isCharacterEntity);
      const supportParticipants = s.participantIds
        .filter(isCharacterEntity)
        .filter((id) => !focusIds.includes(id));
      const sceneStage = stageCatalogById.get(s.locationId);
      memoLines.push(
        `#### 分镜 ${idx + 1}：${resolveName(s.locationId)}（建议篇幅约 ${sceneWords} 字）`,
        ...(s.primaryExperienceGoal
          ? [`- 本镜唯一前台主导任务：${s.primaryExperienceGoal}`]
          : []),
        `- 核心焦点人物：${(focusIds.length > 0 ? focusIds : s.participantIds).map(resolveName).join("、") || "主角"}`,
        ...(supportParticipants.length > 0
          ? [`- 同场配角：${supportParticipants.map(resolveName).join("、")}`]
          : []),
        ...(s.ambientCast && s.ambientCast.length > 0
          ? [
              `- 现场群演/氛围角色（仅营造多人烟火感与旁观反应，勿写复杂内心戏）：${s.ambientCast.join("、")}`,
            ]
          : []),
        ...(s.shotEntryPoint ? [`- 镜头切入点：${s.shotEntryPoint}`] : []),
        ...(sceneStage ? [`- 空间可借力支点：${sceneStage.dramaticAffordance}`] : []),
        `- 场景戏剧目标：${s.sceneGoal}`,
        `- 核心冲突与张力：${s.conflictAndTension}`,
        ...(s.emotionalTurn ? [`- 人物情绪/态度微转折：${s.emotionalTurn}`] : []),
        ...(s.unspokenTension ? [`- 不可挑明的关系暗流：${s.unspokenTension}`] : []),
        ...(s.backgroundConstraints && s.backgroundConstraints.length > 0
          ? [
              `- 【后台不得违背的事实约束（不需主动播报，只须不写穿帮）】：${s.backgroundConstraints.join("；")}`,
            ]
          : []),
        ...(s.shotExitPoint ? [`- 镜头切出点：${s.shotExitPoint}`] : []),
      );

      if (s.narrativeFraming && s.narrativeFraming !== "straight") {
        memoLines.push(
          `- 叙事留白/误导提示（${s.narrativeFraming}）：`,
          ...(s.surfacePresentation
            ? [`  * 镜头表象（写一半留一半/表面误导）：${s.surfacePresentation}`]
            : []),
          ...(s.underlyingTruth
            ? [`  * 后台客观底牌（不可直接戳破但严禁写违背）：${s.underlyingTruth}`]
            : []),
        );
      }

      if (s.characterMotivations && s.characterMotivations.length > 0) {
        memoLines.push("- 人物即时动机与潜台词（潜台词仅供理解心理底色，绝不可让角色当面背诵）：");
        for (const m of s.characterMotivations) {
          memoLines.push(
            `  * 【${m.characterName}】即时目标：${m.immediateGoal}${
              m.misunderstandingOrBlindspot
                ? ` | 认知误区/盲区：${m.misunderstandingOrBlindspot}`
                : ""
            }${
              m.unspokenSubtext
                ? ` | 藏在心底绝不可直说的潜台词（禁止角色用排比辩论腔说出口，只能通过顾左右而言他/小动作侧面流露）：${m.unspokenSubtext}`
                : ""
            }`,
          );
        }
      }
      memoLines.push("");
    });

    if (
      brief.foreshadowingDirectives.mustPlant.length > 0 ||
      brief.foreshadowingDirectives.mustHint.length > 0 ||
      brief.foreshadowingDirectives.mustPayOff.length > 0
    ) {
      memoLines.push("### 4. 叙事线索与疑点交代");
      if (brief.foreshadowingDirectives.mustPlant.length > 0) {
        memoLines.push("- 需顺带留下的新线索/隐患（不刻意点破，融入环境或言语微反应）：");
        for (const p of brief.foreshadowingDirectives.mustPlant) {
          memoLines.push(`  * ${p.title}：${p.instruction}`);
        }
      }
      if (brief.foreshadowingDirectives.mustHint.length > 0) {
        memoLines.push("- 需推进的历史疑点（暗线呼应）：");
        for (const h of brief.foreshadowingDirectives.mustHint) {
          memoLines.push(`  * ${h.title}：${h.instruction}`);
        }
      }
      if (brief.foreshadowingDirectives.mustPayOff.length > 0) {
        memoLines.push("- 本章回收揭晓的谜底/交代：");
        for (const r of brief.foreshadowingDirectives.mustPayOff) {
          memoLines.push(`  * ${r.title}：${r.instruction}`);
        }
      }
      memoLines.push("");
    }

    if (brief.epistemicBoundaries.length > 0) {
      memoLines.push("### 5. 关键信息差红线（防角色全知剧透）");
      for (const eb of brief.epistemicBoundaries) {
        const unknownNames = eb.unknownToEntityIds.map(resolveName).join("、");
        memoLines.push(
          `- 【严禁泄露】角色 [${unknownNames}] 对“${eb.secretSummary}”毫不知情，绝不可在台词或心理活动中露出端倪！`,
        );
      }
      memoLines.push("");
    }

    const activeProtectedInChapter = (brief.protectedSurvivalEntities ?? []).filter(
      (p) => neededEntityIds.has(p.entityId),
    );
    const deadInBook = activeIndex.deceasedOrEliminatedEntities ?? [];
    const activeBarriers = brief.activeIsolatedGroups ?? activeIndex.isolatedGroups ?? [];
    if (
      activeProtectedInChapter.length > 0 ||
      deadInBook.length > 0 ||
      activeBarriers.length > 0
    ) {
      memoLines.push("### 5.5 存活红线、已出局黑名单与物理空间阻隔（绝对不可违背）");
      if (activeProtectedInChapter.length > 0) {
        memoLines.push(
          "- 【严禁提前写死/出局与抢演后章高潮】以下本章出场角色在后续章节仍有既定关键戏份或最终退场戏——**本章绝对禁止将其写死、禁止写“血条归零/系统回收/化光出局/沉入流沙身亡”，也禁止提前抢演其后续章卡核心事件**（最多重伤、败退或被截断计划）：",
        );
        for (const p of activeProtectedInChapter.slice(0, 8)) {
          memoLines.push(`  * 【${p.name}】后续节点：${p.futureEventHint}`);
        }
      }
      if (deadInBook.length > 0) {
        memoLines.push(
          `- 【已死亡/已淘汰出局黑名单（绝不可原地复活或再开口行动）】：${deadInBook
            .map((d) => `${d.canonicalName}(Ch.${d.sinceChapter}已${d.status})`)
            .join("、")}`,
        );
      }
      if (activeBarriers.length > 0) {
        memoLines.push(
          "- 【当前物理阻隔分组（未写出明确破壁/暗道绕行/机关重开合流前，严禁将不同组人物直接写进同一房间对话交手）】：",
        );
        for (const g of activeBarriers) {
          memoLines.push(
            `  * 隔离组 [${g.groupId}]（阻隔：${g.barrier}）：${g.memberNames.join("、")}`,
          );
        }
      }
      memoLines.push("");
    }

    // 6. Render repetitionGuard & recentResolvedProblems directly into authorSceneMemo
    const rg = brief.repetitionGuard;
    const hasGuardItems =
      (rg?.recentOpeningPatternsToAvoid?.length ?? 0) > 0 ||
      (rg?.recentEndingHooksToAvoid?.length ?? 0) > 0 ||
      (rg?.recentTropeTagsToAvoid?.length ?? 0) > 0 ||
      (rg?.cooledMotifLabels?.length ?? 0) > 0 ||
      (rg?.bannedActionTags?.length ?? 0) > 0 ||
      (activeIndex.recentResolvedProblems?.length ?? 0) > 0 ||
      (activeIndex.confirmedReveals?.length ?? 0) > 0 ||
      (activeIndex.expiredTimedRuleAlerts?.length ?? 0) > 0;
    if (hasGuardItems) {
      memoLines.push("### 6. 开篇/收尾节奏、意象新鲜度与禁重演清单");
      if (rg?.bannedActionTags?.length) {
        memoLines.push(
          `- 本卷/近期禁用大场面与动作（严禁换皮重演）：${rg.bannedActionTags.join("；")}`,
        );
      }
      if (rg?.recentOpeningPatternsToAvoid?.length) {
        memoLines.push(
          `- 本章开篇避重（近期已用过以下开场，请换全新动作或生活切口入戏）：${rg.recentOpeningPatternsToAvoid.join("；")}`,
        );
      }
      if (rg?.recentEndingHooksToAvoid?.length) {
        memoLines.push(
          `- 本章收尾避重（近期已用过以下章末定格，请换不同情绪或行动落点）：${rg.recentEndingHooksToAvoid.join("；")}`,
        );
      }
      if (rg?.cooledMotifLabels?.length) {
        const replacements = (authorProfile?.motifBudget ?? [])
          .filter((m) => rg.cooledMotifLabels!.includes(m.label))
          .flatMap((m) => m.alternativePool);
        memoLines.push(
          `- 处于冷却期的道具/天气意象（本章请勿再写）：[${rg.cooledMotifLabels.join("、")}]${
            replacements.length > 0
              ? ` -> 推荐改用新鲜生活细节：[${replacements.slice(0, 5).join("、")}]`
              : ""
          }`,
        );
      }
      const recurringTicBans = (rg?.overusedPhrasesToBan ?? []).filter((p) =>
        p.includes("高频打卡"),
      );
      if (recurringTicBans.length > 0) {
        memoLines.push(
          `- 【人物招牌道具/动作口癖冷却禁令（严禁每章机械打卡报幕！）】：${recurringTicBans.join("；")}`,
        );
      }
      if (activeIndex.recentResolvedProblems?.length) {
        memoLines.push(
          `- 前章已彻底解决的旧事项（本章严禁翻出来重签/重演）：${activeIndex.recentResolvedProblems.slice(-4).join("；")}`,
        );
      }
      if (activeIndex.confirmedReveals?.length) {
        memoLines.push(
          `- 全书已确立真相（读者早已知道，严禁人物再次当众科普或重演公审，只写它带来的新困境与人情代价）：${activeIndex.confirmedReveals
            .slice(0, 6)
            .map((r) => `Ch.${r.confirmedChapter}「${r.title}」`)
            .join("、")}`,
        );
      }
      if (activeIndex.expiredTimedRuleAlerts?.length) {
        memoLines.push(
          `- 【已失效规则硬红线】：${activeIndex.expiredTimedRuleAlerts.map((e) => e.alertText).join("；")}`,
        );
      }
      memoLines.push("");
    }

    const naturalMemo = memoLines.join("\n");
    brief.authorSceneMemo = naturalMemo;

    // Build Classic Sample Pointers (Pointers + Emotional Demand + Line Range, NO direct raw text dump!)
    const primaryGoal =
      brief.chapterTarget.primaryExperienceGoal ??
      brief.beats.scenes[0]?.primaryExperienceGoal;
    const firstSceneType =
      primaryGoal === "process_aftershock"
        ? "aftershock"
        : primaryGoal === "farewell"
          ? "farewell"
          : primaryGoal === "deepen_bond" || primaryGoal === "slice_of_life"
            ? "bond"
            : primaryGoal === "duel"
              ? "action"
              : brief.beats.scenes[0]?.conflictAndTension.includes("打") ||
                  brief.beats.scenes[0]?.conflictAndTension.includes("战") ||
                  brief.beats.scenes[0]?.conflictAndTension.includes("奔")
                ? "action"
                : brief.beats.scenes[0]?.conflictAndTension.includes("谈") ||
                    brief.beats.scenes[0]?.conflictAndTension.includes("审") ||
                    brief.beats.scenes[0]?.conflictAndTension.includes("怼")
                  ? "dialogue"
                  : "tension";
    const recentExploredRefs = activeIndex.recentDigests.flatMap(
      (d) => d.exploredSampleRefs ?? [],
    );
    const samplePointers = recommendSamplePointers({
      genre: `${authorProfile?.templateId ?? ""} ${invariants}`,
      sceneType: firstSceneType,
      primaryEmotion:
        brief.emotionTarget?.primaryEmotion ?? brief.chapterTarget.pacingGoal,
      intensity: brief.emotionTarget?.intensity ?? 3,
      excludeRefs: recentExploredRefs,
      chapterNumber: chNum,
    });

    const stageRules = [
      "<writer_stage_rules>",
      `1. 本章正文字数严守区间：${brief.chapterTarget.targetWordRange[0]} ~ ${brief.chapterTarget.targetWordRange[1]} 字（中心约 ${targetMidWords} 字，**绝对不得超过 ${Math.round(brief.chapterTarget.targetWordRange[1] * 1.15)} 字**）。请对照分镜表“看图拍戏”，写完所有分镜后干脆收笔，严禁注水凑长！`,
      "2. 句法克制与去用力过猛铁律：",
      "   - **拒绝多重定语堆砌**：允许使用干净的裸名词和平实动词，一个名词前最多保留 1 个最核心的修饰特征，绝不写连串两三个“的”压弯句子；",
      "   - **日常戏克制情绪烈度**：非生死高潮时用自然平实的动作描写，避免每个小动作都配“极为/格外/骤然/死死/重重”；",
      "   - **潜台词绝不直说**：吵架或拉扯时，让角色通过顾左右而言他、停顿、具体小事交锋，严禁角色像辩论赛一样用排比句直接剖析彼此动机；保持充分灵动的人物对话占比（目标 >= 26%）；",
      "   - 严格执行分镜指定的『开篇切入方式』与『章末收尾方式』：未要求风景起手时直接用动作或台词入戏；未要求强悬念时自然收笔，禁止每章结尾用“窗外暮色/夜风+感悟总结”收尾；",
      "3. 严格遵守信息差、硬事实与误导隔离：未知秘密的角色绝不能流露全知视角；写一半留一半或误导镜头只按表象演出；回忆早期关键场景（如初见地点、信物来历、人物年级）前，须调用 1 次 `search_memory` 或 `read_chapter_excerpt` 核实，禁止凭空改写历史事实；",
      "4. 经典样本探索与工具纪律：动笔前可调用 1 次 `explore_classic_samples` 工具，按下方『经典文学样本库探索指针』阅读真人名作切片体会白描留白与对白节奏；正文完成后调用 `submit_draft` 提交，正文内严禁出现任何“本卷终/任务完成/注：”等非小说元话术。",
      "</writer_stage_rules>",
    ].join("\n");

    const payloadLines: string[] = [
      `# 第 ${chNum} 章创作任务包（拟题：《${brief.chapterTarget.workingTitle}》）`,
      "",
      "## 一、本章分镜叙事备忘录（对着分镜“看图拍戏”）",
      naturalMemo,
      "",
      "## 二、本章出场人物与环境档案（三层分级披露 · 百科已定长裁剪）",
    ];

    for (const view of expandedViews) {
      const deepCard = authorProfile?.characterCards?.find(
        (c) => c.entityId === view.entity.id || c.name === view.entity.canonicalName,
      );
      const isLoc = view.entity.type === "location";
      const isCoreCharacter =
        view.entity.type === "character" &&
        (view.entity.tier === "protagonist" || view.entity.tier === "major");
      const briefCardText = isLoc
        ? sanitizeStaticLocationCard(view.entity.briefCard)
        : view.entity.briefCard;

      const genderTag =
        (deepCard?.gender ?? view.entity.gender) === "male"
          ? " [男]"
          : (deepCard?.gender ?? view.entity.gender) === "female"
            ? " [女]"
            : "";
      const existingAliases = (view.entity.aliases ?? []).filter(
        (a) => a && a !== view.entity.canonicalName,
      );
      const aliasTag =
        existingAliases.length > 0 ? `（常用简称/外号：${existingAliases.join(" / ")}）` : "";
      const pendingNickname =
        deepCard?.diegeticNicknamePlan &&
        !existingAliases.includes(deepCard.diegeticNicknamePlan.nickname)
          ? deepCard.diegeticNicknamePlan
          : undefined;
      const belongsFact = view.activeFacts.find(
        (f) => f.predicate === "belongs_to",
      );
      const loadoutFact = view.activeFacts.find(
        (f) =>
          f.predicate === "custom_facet:character_loadout" ||
          f.predicate === "custom_facet:loadout" ||
          f.predicate === "custom_facet:sect",
      );
      const badgeParts: string[] = [];
      if (belongsFact) {
        const factionLabel = belongsFact.objectEntityId
          ? resolveName(belongsFact.objectEntityId)
          : typeof belongsFact.value === "string"
            ? belongsFact.value.trim()
            : "";
        if (factionLabel) {
          badgeParts.push(`所属阵营：${factionLabel}`);
        }
      }
      if (
        loadoutFact?.value &&
        typeof loadoutFact.value === "object" &&
        !Array.isArray(loadoutFact.value)
      ) {
        const vObj = loadoutFact.value as Record<string, unknown>;
        if (typeof vObj.sect === "string" && vObj.sect.trim()) {
          badgeParts.push(`门派/流派：${vObj.sect.trim()}`);
        }
      }
      const sectBadge =
        badgeParts.length > 0
          ? ` [${badgeParts.join(" | ")}，严禁写串阵营或职业！]`
          : "";

      if (view.entity.type === "character" && !isCoreCharacter) {
        // Lightweight supporting / minor card: preserve ALL loadout/affiliation/item/status facts so combat & intrigue never hallucinate
        const criticalFacts = view.activeFacts.filter(
          (f) =>
            f.predicate.startsWith("custom_facet:") ||
            f.predicate === "belongs_to" ||
            f.predicate === "controls_or_holds" ||
            f.predicate === "exists_status" ||
            f.predicate === "isolated_group",
        );
        const factsToShow =
          criticalFacts.length > 0 ? criticalFacts : view.activeFacts.slice(0, 4);
        const stateSummary =
          factsToShow.length > 0
            ? factsToShow
                .map((f) =>
                  f.objectEntityId && f.objectEntityId !== view.entity.id
                    ? `${f.predicate} -> ${resolveName(f.objectEntityId)} (${JSON.stringify(f.value)})`
                    : `${f.predicate}=${JSON.stringify(f.value)}`,
                )
                .join("；")
            : "常规日常态";
        payloadLines.push(
          `### 【${view.entity.canonicalName}】${genderTag}${sectBadge}${aliasTag}(配角/${view.entity.tier})`,
          `- 定位与性格：${briefCardText}${deepCard?.voiceSample ? ` | 声线：${deepCard.voiceSample}` : ""}`,
          ...(pendingNickname
            ? [
                `- 戏内待自然触发外号「${pendingNickname.nickname}」（来源：${pendingNickname.origin === "earned_in_scene" ? "需经由现场高光/社死事件由旁观者起哄喊出" : "由他人对话吐槽/叫阵中自然喊出"}；情境提示：${pendingNickname.triggerOrCallerHint}；严禁旁白硬介绍“外号叫XX”！）`,
              ]
            : []),
          `- 实时状态与完整配置（技能/物品/所属/生死）：${stateSummary}`,
          "",
        );
        continue;
      }

      const includeQuirk = chNum % 3 === 1 || chNum <= 2;
      payloadLines.push(
        `### 【${view.entity.canonicalName}】${genderTag}${sectBadge}${aliasTag}(${view.entity.type} / 阶位:${view.entity.tier})`,
        `- 设定定位：${briefCardText}`,
        ...(pendingNickname
          ? [
              `- 戏内待自然触发外号「${pendingNickname.nickname}」（来源：${pendingNickname.origin === "earned_in_scene" ? "需经由现场高光/社死事件由旁观者起哄喊出" : "由他人对话吐槽/叫阵中自然喊出"}；情境提示：${pendingNickname.triggerOrCallerHint}；严禁旁白硬介绍“外号叫XX”！）`,
            ]
          : []),
        ...(deepCard && isCoreCharacter
          ? [
              `- 三层心理内核：渴望「${deepCard.want}」| 恐惧「${deepCard.fear}」| 可演化误区「${deepCard.evolvingMisbelief ?? deepCard.misbelief}」${deepCard.habitualDefense ? ` | 压力下惯性防御/易错点「${deepCard.habitualDefense}」` : ""}${deepCard.hardBoundary ? ` | 真正底线「${deepCard.hardBoundary}」` : ""}`,
              `- 说话腔调样本：${deepCard.voiceSample}${includeQuirk && deepCard.quirkOrSubtext ? `（偶用微习惯，切勿每章重复：${deepCard.quirkOrSubtext}）` : ""}`,
            ]
          : []),
        `- 当前生效状态：${
          view.activeFacts.length > 0
            ? view.activeFacts
                .map((f) =>
                  f.objectEntityId && f.objectEntityId !== view.entity.id
                    ? `${f.predicate} -> ${resolveName(f.objectEntityId)} (${JSON.stringify(f.value)})`
                    : `${f.predicate} = ${JSON.stringify(f.value)}`,
                )
                .join("；")
            : "无特殊动态变化"
        }`,
      );
      if (view.wikiPage && (isCoreCharacter || isLoc)) {
        const rawWiki = isLoc
          ? sanitizeStaticLocationCard(view.wikiPage.contentMarkdown)
          : view.wikiPage.contentMarkdown;
        const compactedWiki = compactWikiForWriterContext(
          rawWiki,
          isLoc ? 120 : 280,
        );
        if (compactedWiki) {
          payloadLines.push(`- 叙事百科档案：\n${compactedWiki}`);
        }
      }
      payloadLines.push("");
    }

    if (samplePointers.length > 0) {
      const emoDemand = brief.emotionTarget
        ? `${brief.emotionTarget.primaryEmotion}（强度 ${brief.emotionTarget.intensity}/5，读者体验目标：${brief.emotionTarget.readerPayoff}）`
        : brief.chapterTarget.pacingGoal;
      payloadLines.push(
        "## 三、经典文学样本库探索指针（指明小说路径 + 情感需求 + 样例范围，可调用 explore_classic_samples 探索）",
        `- **本章情感与张力需求**：${emoDemand}`,
        "- **推荐探索的经典小说路径与行号范围**（不直接投喂原文，防止句式固化；请按需调用 `explore_classic_samples(mode=\"read_range\", novelPath=..., lineStart=..., lineEnd=...)` 读取或前后滑动行号探索）：",
        ...samplePointers.map(
          (p, i) =>
            `  ${i + 1}. 路径: \`${p.novelPath}\` | 作品：《${p.sourceWork}》（${p.author}，${p.year}） | 章节段：${p.sectionTitle}\n     推荐样例范围：\`lineStart=${p.recommendedLineRange[0]}, lineEnd=${p.recommendedLineRange[1]}\`（全文件共 ${p.totalLines} 行，可自由调整范围探索）\n     匹配情感标签：[${p.emotionTags.join("、")}] | 节奏参考要领：${p.rhythmNotes}`,
        ),
        "",
      );
    }

    if (lastChapter) {
      if (isBigTimeJump) {
        payloadLines.push(
          "## 四、时间跨越过渡说明（大跳步隔离：已主动屏蔽上章末 700 字原文以防错误续写）",
          `- 上一章（第 ${lastChapter.chapterNumber} 章《${lastChapter.title}》）停留在第 ${lastChapter.storyTime?.day ?? "?"} 天${lastChapter.storyTime?.calendarHint ? `（${lastChapter.storyTime.calendarHint}）` : ""}，情绪余温：${lastChapter.exitAnchor.emotionalTone}。`,
          `- 本章已跃迁至第 ${targetTime?.day ?? "?"} 天${targetTime?.calendarHint ? `（${targetTime.calendarHint}）` : ""}（跨越约 ${dayGap >= 7 ? `${dayGap} 天` : "数周"}）。请直接在新时间与新场景开镜，用一两句日常动作或对话自然带过已过去的时间，严禁接续上一章当晚的未完动作！`,
          "",
        );
      } else {
        // Truncate to last 600-800 characters to prevent AI echo-chamber self-reinforcement
        const tailProse =
          lastChapter.content.length > 700
            ? "……（前文略）……\n" + lastChapter.content.slice(-700).trim()
            : lastChapter.content.trim();
        payloadLines.push(
          "## 四、上一章结尾镜头定格（仅供物理位置与情绪微衔接，避免重复前文文风口癖）",
          `第 ${lastChapter.chapterNumber} 章《${lastChapter.title}》末尾：`,
          tailProse,
          "",
        );
      }
    }

    const userPromptPayload = payloadLines.join("\n");
    const estimatedTokens =
      estimateTokens(invariants) +
      estimateTokens(activeIndexText) +
      estimateTokens(stageRules) +
      estimateTokens(userPromptPayload);

    return {
      chapterNumber: chNum,
      systemSections: {
        invariants,
        active_index: activeIndexText,
        stage_rules: stageRules,
      },
      userPromptPayload,
      activeIndex,
      estimatedTokens,
    };
  }
}
