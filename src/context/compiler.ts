import type {
  ChapterBrief,
  ChapterDraftPayload,
  CompiledContextBundle,
  ContextAndPipelineBudgets,
  EntityTemporalView,
} from "../domain/index.js";
import type { MemoryService } from "../memory/index.js";
import { findMatchingExemplar } from "../quality/index.js";
import { estimateTokens } from "../storage/index.js";
import { RepetitionGuardAnalyzer } from "./repetition-guard.js";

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
      "",
      "【文风规范与绝对禁区 (Style & Taboos)】",
      ...(c?.styleGuide.map((x) => `- ${x}`) ?? []),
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
      `当前坐标：第 ${snapshot.currentVolume} 卷 / 幕 ${snapshot.currentArcId} / 已完成至第 ${snapshot.asOfChapter} 章`,
      `当前幕核心目标：${snapshot.currentArcGoal}`,
      `主角当前状态摘要：${snapshot.protagonistStateSummary}`,
    ];

    if (snapshot.scaleAlerts.length > 0) {
      lines.push("", "【跨卷尺度防通胀强制告警】");
      for (const alert of snapshot.scaleAlerts) {
        lines.push(`- ${alert}`);
      }
    }

    if (snapshot.recentDigests.length > 0) {
      lines.push("", "【近期章节梗概 (Recent Digests)】");
      for (const d of snapshot.recentDigests) {
        lines.push(
          `- 第${d.chapterNumber}章《${d.title}》：${d.oneLineHook}（解决：${d.resolvedProblems.join("；") || "推进局势"}）`,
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
      2,
      prevChNum,
    );
    const repetitionGuard = this.repetitionAnalyzer.computeRepetitionGuard({
      recentDigests,
      recentChapters,
      constitution: this.memory.getConstitution(),
    });
    const dormantAlerts = this.memory.detectDormantForeshadowing(prevChNum);
    const pendingBridges = this.memory.store.getPendingDiegeticBridges();

    const volumePlan = this.memory
      .getVolumePlans()
      .find((v) => v.volumeNumber === snapshot.currentVolume);
    const arcPlan = this.memory
      .getArcPlans(snapshot.currentVolume)
      .find((a) => a.arcId === snapshot.currentArcId);

    const promptLines: string[] = [
      `请为第 ${targetChapterNumber} 章规划结构化 ChapterBrief JSON。`,
      `当前所属卷：第 ${snapshot.currentVolume} 卷 ${volumePlan ? `《${volumePlan.title}》（核心冲突：${volumePlan.coreConflict}，卷级属性锁：${JSON.stringify(volumePlan.facetCaps)}）` : ""}`,
      `当前所属幕：${snapshot.currentArcId} ${arcPlan ? `《${arcPlan.title}》（核心问题：${arcPlan.coreProblem}，出幕目标：${arcPlan.exitGoal}）` : ""}`,
      "",
      "【上一章结尾定格锚点 (prevExitState)】",
      prevChapter
        ? JSON.stringify(prevChapter.exitAnchor, null, 2)
        : "本章为全书第 1 章（开篇黄金切入点，无上一章锚点）",
      "",
      "【反套路冷却雷达 (RepetitionGuard)】",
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

    const invariants = this.renderPinnedInvariantsSection();
    const { text: activeIndexText, snapshot: activeIndex } =
      this.renderActiveIndexSection(prevChNum);

    // Collect participating entity IDs across all scenes + stage location + local factions
    const neededEntityIds = new Set<string>();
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
    for (const eid of neededEntityIds) {
      const view = this.memory.getEntityView(eid, prevChNum);
      if (view) {
        expandedViews.push(view);
        entityNameMap.set(eid, view.entity.canonicalName);
      }
    }

    // Helper to resolve entity/location IDs to natural human names
    const resolveName = (id: string): string => entityNameMap.get(id) ?? id;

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

    const memoLines: string[] = [
      `### 1. 章节目标与篇幅规划`,
      `- 拟定标题：《${brief.chapterTarget.workingTitle}》`,
      `- 建议正文字数：${brief.chapterTarget.targetWordRange[0]} ~ ${brief.chapterTarget.targetWordRange[1]} 字（中心目标约 ${targetMidWords} 字，充分展开细节、动作与对白）`,
      `- 节奏基调：${brief.chapterTarget.pacingGoal}`,
      `- 本章核心戏剧矛盾：${brief.beats.coreProblemToSolve}`,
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
      memoLines.push(
        `#### 场景 ${idx + 1}：${resolveName(s.locationId)}（建议篇幅约 ${sceneWords} 字）`,
        `- 在场出场人物：${s.participantIds.map(resolveName).join("、") || "主角独角戏"}`,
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

    const naturalMemo = memoLines.join("\n");
    brief.authorSceneMemo = naturalMemo;

    // Retrieve pre-2015 human exemplar matching chapter atmosphere/scene
    const firstSceneType =
      brief.beats.scenes[0]?.conflictAndTension.includes("打") ||
      brief.beats.scenes[0]?.conflictAndTension.includes("战")
        ? "action"
        : brief.beats.scenes[0]?.conflictAndTension.includes("谈") ||
            brief.beats.scenes[0]?.conflictAndTension.includes("审")
          ? "dialogue"
          : "tension";
    const exemplar = findMatchingExemplar({
      genre: invariants,
      sceneType: firstSceneType,
    });

    const stageRules = [
      "<writer_stage_rules>",
      `1. 本章正文字数区间：${brief.chapterTarget.targetWordRange[0]} ~ ${brief.chapterTarget.targetWordRange[1]} 字（中心约 ${targetMidWords} 字）。请从容展开动作、环境感知与对白拉扯，严禁提纲式概括剧情！`,
      "2. 语言与文风禁忌：",
      "   - 严禁病态精确数字量化（如'四点十七分'、'走四十二步'、'相距三厘米'），多用视觉、体感与参照物描写；",
      "   - 严禁滥用'仿佛'、'嘴角微扬'、'倒吸凉气'、'深吸一口气'、'眼底闪过一丝'等AI口癖；",
      "   - 严禁使用'不是……而是……'说教转折句式，严禁在句末突兀拔高总结；",
      "   - 角色说话必须有潜台词，避免直接交代心理答案，通过Show（动作/犹豫/反应）而非Tell；",
      "3. 严格遵守信息差红线：未知秘密的角色绝不能流露全知视角；",
      "4. 如需核实极少数未展开档案，最多只调用 1 次查询工具；正文写完后调用 submit_draft 提交。",
      "</writer_stage_rules>",
    ].join("\n");

    const recentChapters = this.memory.store.getRecentChapters(1, prevChNum);

    const payloadLines: string[] = [
      `# 第 ${chNum} 章创作任务包（拟题：《${brief.chapterTarget.workingTitle}》）`,
      "",
      "## 一、本章叙事场景备忘录（作者创作任务单）",
      naturalMemo,
      "",
      "## 二、本章出场人物与环境档案（最新生效时序状态）",
    ];

    for (const view of expandedViews) {
      payloadLines.push(
        `### 【${view.entity.canonicalName}】(${view.entity.type} / 阶位:${view.entity.tier})`,
        `- 人物设定：${view.entity.briefCard}`,
        `- 当前生效状态：${
          view.activeFacts.length > 0
            ? view.activeFacts
                .map((f) =>
                  f.objectEntityId
                    ? `${f.predicate} -> ${resolveName(f.objectEntityId)} (${JSON.stringify(f.value)})`
                    : `${f.predicate} = ${JSON.stringify(f.value)}`,
                )
                .join("；")
            : "无特殊动态变化"
        }`,
      );
      if (view.wikiPage) {
        payloadLines.push(
          `- 叙事百科档案：\n${view.wikiPage.contentMarkdown.trim()}`,
        );
      }
      payloadLines.push("");
    }

    if (exemplar) {
      payloadLines.push(
        "## 三、经典语言节奏样本（仅供体会真人文学呼吸感与留白张力，严禁抄袭内容）",
        `> 参考作品：《${exemplar.sourceWork}》（${exemplar.author}，${exemplar.year}年经典）`,
        `> 节奏特征：${exemplar.rhythmNotes}`,
        "",
        exemplar.text.trim(),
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
