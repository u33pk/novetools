import type {
  ChapterBrief,
  CompiledContextBundle,
  ContextAndPipelineBudgets,
  EntityTemporalView,
} from "../domain/index.js";
import type { MemoryService } from "../memory/index.js";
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

    const lines: string[] = [
      "<pinned_constitution>",
      "【不可协商的世界底层铁律 (World Laws)】",
      ...(c?.worldLaws.map((x) => `- ${x}`) ?? ["- 保持世界观内在因果严密"]),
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
          ]
        : []),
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
      `当前坐标：第 ${snapshot.currentVolume} 卷 / 幕 ${snapshot.currentArcId} / 已完成至第 ${snapshot.asOfChapter} 章${snapshot.storyTime ? ` | 故事时间：第 ${snapshot.storyTime.day} 天·${snapshot.storyTime.period ?? snapshot.storyTime.label}` : ""}`,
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
   * Clean-slate compilation for the Director Agent before planning Chapter N.
   */
  compileDirectorInput(targetChapterNumber: number): {
    invariantsSection: string;
    activeIndexSection: string;
    userPrompt: string;
  } {
    const prevChNum = targetChapterNumber - 1;
    const invariantsSection = this.renderPinnedInvariantsSection();
    const { text: activeIndexSection, snapshot } =
      this.renderActiveIndexSection(prevChNum);

    const prevChapter =
      prevChNum > 0 ? this.memory.getChapter(prevChNum) : undefined;
    const recentDigests = this.memory.listChapterDigests([
      Math.max(1, targetChapterNumber - 8),
      prevChNum,
    ]);
    const recentChapters = this.memory.store.getRecentChapters(
      6,
      prevChNum,
    );
    const authorProfile = this.memory.getAuthorProfile();
    const repetitionGuard = this.repetitionAnalyzer.computeRepetitionGuard({
      targetChapterNumber,
      recentDigests,
      recentChapters,
      constitution: this.memory.getConstitution(),
      stageCatalog: authorProfile?.stageCatalog,
      motifBudget: authorProfile?.motifBudget,
    });
    const dormantAlerts = this.memory.detectDormantForeshadowing(prevChNum);
    const pendingBridges = this.memory.store.getPendingDiegeticBridges();

    const volumePlan = this.memory
      .getVolumePlans()
      .find((v) => v.volumeNumber === snapshot.currentVolume);
    const arcPlan = this.memory
      .getArcPlans(snapshot.currentVolume)
      .find((a) => a.arcId === snapshot.currentArcId);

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
      stageCatalog: authorProfile?.stageCatalog,
      motifBudget: authorProfile?.motifBudget,
    });
    const remainingDeltas =
      snapshot.remainingDeltas && snapshot.remainingDeltas.length > 0
        ? snapshot.remainingDeltas
        : arcPlan?.requiredDeltas ?? [];

    const promptLines: string[] = [
      `请为第 ${targetChapterNumber} 章规划结构化 ChapterBrief JSON（必须包含 plannedDeltas、emotionTarget、stageId、signatureActions）。`,
      `当前所属卷：${snapshot.volumeProgressText ?? `第 ${snapshot.currentVolume} 卷`} ${volumePlan ? `（核心冲突：${volumePlan.coreConflict}，关系目标：${volumePlan.relationshipExitGoal ?? "推进感情主轴"}，卷级属性锁：${JSON.stringify(volumePlan.facetCaps)}）` : ""}`,
      `当前所属幕：${snapshot.arcProgressText ?? snapshot.currentArcId} ${arcPlan ? `（核心问题：${arcPlan.coreProblem}，出幕目标：${arcPlan.exitGoal}）` : ""}`,
      ...(prePlannedCard
        ? [
            "",
            "【本章大纲预演基准卡 (Pre-Planned ChapterOutlineCard —— 请优先遵循该章预排的变化量、舞台与情绪强度)】",
            JSON.stringify(prePlannedCard, null, 2),
          ]
        : []),
      ...(remainingDeltas.length > 0
        ? [
            "",
            "【当前幕剩余待完成的状态变化池 (Remaining Arc StateDeltas —— 本章必须从中认领并完成至少 1 条非 elastic 不可逆变化)】",
            JSON.stringify(remainingDeltas, null, 2),
          ]
        : []),
      ...(snapshot.recentResolvedProblems && snapshot.recentResolvedProblems.length > 0
        ? [
            "",
            "【近期已销账事项黑名单 (Resolved Checklist —— 以下事项已在前章解决，严禁在本章再次当作核心矛盾重复上演！)】",
            ...snapshot.recentResolvedProblems.map((p) => `- ${p}`),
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

    const authorProfile = this.memory.getAuthorProfile();
    const stageCatalogById = new Map(
      (authorProfile?.stageCatalog ?? []).map((s) => [s.entityId, s]),
    );

    // Collect participating entity IDs across all scenes + stage location + local factions
    const neededEntityIds = new Set<string>();
    if (brief.stageId) {
      neededEntityIds.add(brief.stageId);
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

    const memoLines: string[] = [
      `### 1. 章节目标、全局进度与篇幅规划`,
      `- 拟定标题：《${brief.chapterTarget.workingTitle}》`,
      ...(activeIndex.volumeProgressText && activeIndex.arcProgressText
        ? [
            `- 全书进度坐标：${activeIndex.volumeProgressText} | ${activeIndex.arcProgressText}`,
          ]
        : []),
      `- 建议正文字数：${brief.chapterTarget.targetWordRange[0]} ~ ${brief.chapterTarget.targetWordRange[1]} 字（中心目标约 ${targetMidWords} 字，充分展开细节、动作与对白）`,
      `- 节奏基调：${brief.chapterTarget.pacingGoal}`,
      `- 本章核心戏剧矛盾：${brief.beats.coreProblemToSolve}`,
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
      ...(stageInfo
        ? [
            `- 本章主舞台质感提示（${stageInfo.name}）：可调动感官细节 [${stageInfo.sensoryDetails.join("、")}]，利用空间特征制造互动：${stageInfo.dramaticAffordance}`,
          ]
        : []),
      "",
      `### 2. 前后镜头衔接切入点`,
      `- 时间跨度：${brief.continuityAnchor.timeGap}`,
      `- 开头接点：必须承接上一章最后的现场（${
        brief.continuityAnchor.prevExitState
          ? `地点：${resolveName(brief.continuityAnchor.prevExitState.locationId)}，在场：${brief.continuityAnchor.prevExitState.presentEntityIds.map(resolveName).join("、")}，状态：${brief.continuityAnchor.prevExitState.ongoingAction}，情绪温度：${brief.continuityAnchor.prevExitState.emotionalTone}`
          : "卷首开篇切入"
      }）`,
      `- 本章收尾钩子：${brief.continuityAnchor.targetExitHook}`,
      "",
      `### 3. 分幕场景详略与人物动机潜台词`,
    ];

    brief.beats.scenes.forEach((s, idx) => {
      const sceneWords = Math.round(
        targetMidWords * ((s.weightRatio || 1) / (totalWeight || 1)),
      );
      const charOnlyParticipants = s.participantIds.filter(isCharacterEntity);
      const sceneStage = stageCatalogById.get(s.locationId);
      memoLines.push(
        `#### 场景 ${idx + 1}：${resolveName(s.locationId)}（建议篇幅约 ${sceneWords} 字）`,
        `- 在场出场人物：${(charOnlyParticipants.length > 0 ? charOnlyParticipants : s.participantIds).map(resolveName).join("、") || "主角独角戏"}`,
        ...(sceneStage
          ? [
              `- 场景空间感官与动作支点：${sceneStage.sensoryDetails.join("、")}（互动可借力：${sceneStage.dramaticAffordance}）`,
            ]
          : []),
        `- 场景戏剧目标：${s.sceneGoal}`,
        `- 核心冲突与张力：${s.conflictAndTension}`,
      );

      if (s.characterMotivations && s.characterMotivations.length > 0) {
        memoLines.push("- 人物即时动机与潜台词：");
        for (const m of s.characterMotivations) {
          memoLines.push(
            `  * 【${m.characterName}】即时目标：${m.immediateGoal}${
              m.misunderstandingOrBlindspot
                ? ` | 认知误区/盲区：${m.misunderstandingOrBlindspot}`
                : ""
            }${m.unspokenSubtext ? ` | 潜台词/未明说的企图：${m.unspokenSubtext}` : ""}`,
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

    // 6. Render repetitionGuard & recentResolvedProblems directly into authorSceneMemo
    const rg = brief.repetitionGuard;
    const hasGuardItems =
      (rg?.recentOpeningPatternsToAvoid?.length ?? 0) > 0 ||
      (rg?.recentEndingHooksToAvoid?.length ?? 0) > 0 ||
      (rg?.recentTropeTagsToAvoid?.length ?? 0) > 0 ||
      (rg?.cooledMotifLabels?.length ?? 0) > 0 ||
      (activeIndex.recentResolvedProblems?.length ?? 0) > 0;
    if (hasGuardItems) {
      memoLines.push("### 6. 开篇/收尾节奏、意象新鲜度与禁重演清单");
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
      if (activeIndex.recentResolvedProblems?.length) {
        memoLines.push(
          `- 前章已彻底解决的旧事项（本章严禁翻出来重签/重演）：${activeIndex.recentResolvedProblems.slice(-4).join("；")}`,
        );
      }
      memoLines.push("");
    }

    const naturalMemo = memoLines.join("\n");
    brief.authorSceneMemo = naturalMemo;

    // Build Classic Sample Pointers (Pointers + Emotional Demand + Line Range, NO direct raw text dump!)
    const firstSceneType =
      brief.beats.scenes[0]?.conflictAndTension.includes("打") ||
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
      `1. 本章正文字数区间：${brief.chapterTarget.targetWordRange[0]} ~ ${brief.chapterTarget.targetWordRange[1]} 字（中心约 ${targetMidWords} 字）。请从容展开人物动作、空间温度感知与对白交锋，严禁提纲式概括剧情！`,
      "2. 叙事质感与潜台词准则：",
      "   - 用视觉、触觉、环境参照物传递空间与时间变化，不写尺子式的厘米/毫米测量与机械报时；",
      "   - 角色说话必须带潜台词与性格声线，通过具体的小动作、停顿、视线错位（Show）展现内心波澜，不靠旁白直接替角色下结论（Tell）；",
      "   - 必须真实兑现本章的『核心情绪体验』与『必须发生的关系/局势转折 (plannedDeltas)』；",
      "3. 严格遵守信息差红线：未知秘密的角色绝不能流露全知视角；",
      "4. 经典样本探索与工具纪律：动笔前可调用 1 次 `explore_classic_samples` 工具，按下方『经典文学样本库探索指针』中的小说路径与行号范围（也可前后滑动行号或按情感关键词检索）阅读真人名作切片体会节奏；如需核对设定最多调用 1 次 `lookup_entity` 或 `search_memory`；正文完成后调用 `submit_draft` 提交。",
      "</writer_stage_rules>",
    ].join("\n");

    const recentChapters = this.memory.store.getRecentChapters(1, prevChNum);

    const payloadLines: string[] = [
      `# 第 ${chNum} 章创作任务包（拟题：《${brief.chapterTarget.workingTitle}》）`,
      "",
      "## 一、本章叙事场景备忘录（作者创作任务单）",
      naturalMemo,
      "",
      "## 二、本章出场人物与环境档案（最新生效时序状态 · 百科已定长裁剪）",
    ];

    for (const view of expandedViews) {
      const deepCard = authorProfile?.characterCards?.find(
        (c) => c.entityId === view.entity.id || c.name === view.entity.canonicalName,
      );
      const isLoc = view.entity.type === "location";
      const briefCardText = isLoc
        ? sanitizeStaticLocationCard(view.entity.briefCard)
        : view.entity.briefCard;
      payloadLines.push(
        `### 【${view.entity.canonicalName}】(${view.entity.type} / 阶位:${view.entity.tier})`,
        `- 设定定位：${briefCardText}`,
        ...(deepCard
          ? [
              `- 欲望与弱点：渴望「${deepCard.want}」| 恐惧「${deepCard.fear}」| 内在误区「${deepCard.misbelief}」`,
              `- 说话腔调样本：${deepCard.voiceSample}${deepCard.quirkOrSubtext ? `（潜台词习惯：${deepCard.quirkOrSubtext}）` : ""}`,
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
      if (view.wikiPage) {
        const rawWiki = isLoc
          ? sanitizeStaticLocationCard(view.wikiPage.contentMarkdown)
          : view.wikiPage.contentMarkdown;
        const compactedWiki = compactWikiForWriterContext(
          rawWiki,
          isLoc ? 140 : 320,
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

    if (recentChapters.length > 0) {
      const lastChapter = recentChapters[recentChapters.length - 1]!;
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
