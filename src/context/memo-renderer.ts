import type {
  ActiveIndexSnapshot,
  AuthorProfile,
  CanonicalDetailLock,
  ChapterBrief,
  ChapterRecord,
  EntityTemporalView,
  NextArcSteeringPatch,
  StageLocationSpec,
  TimeHorizonSpec,
} from "../domain/index.js";
import { formatElapsedMinutesToChineseShichen } from "../memory/index.js";
import { recommendSamplePointers } from "../quality/index.js";
import { estimateTokens } from "../storage/index.js";

/**
 * Strips transient weather/consumable prop anchors from static location cards so
 * returning to a location does not freeze the weather or props across 20 chapters.
 */
export function sanitizeStaticLocationCard(text: string): string {
  return text
    .replace(/\*\*场景锚\*\*：[^\n]+/g, "")
    .replace(/暴雨夜核心舞台：/g, "核心室内空间：")
    .replace(/、?冰咖啡(水痕)?/g, "")
    .replace(/外暴雨压城，?/g, "")
    .trim();
}

const SENSORY_QUIRK_KEY_RE =
  /(?:sensoryquirk|quirk|mannerism|physicaltic|verbaltic|habit|visualsignature|tactile|tic)/i;
const DESTROYED_STATE_RE =
  /(?:已毁|损毁|踩碎|粉碎|粉末|烧毁|折断|破碎|报废|丢失|遗失|被夺|耗尽|destroyed|broken|shattered|lost)/i;

function extractDestroyedPropTokens(
  facts: EntityTemporalView["activeFacts"],
): string[] {
  const tokens: string[] = [];
  for (const f of facts) {
    const serialized =
      typeof f.value === "string" ? f.value : JSON.stringify(f.value);
    const quote = f.provenance?.evidenceQuote ?? "";
    if (DESTROYED_STATE_RE.test(serialized) || DESTROYED_STATE_RE.test(quote)) {
      const m = /([\u4e00-\u9fa5]{2,8}?)(?:已毁|损毁|踩碎|粉碎|化作粉末|成粉末|烧毁|折断|破碎|报废|丢失|遗失|耗尽)/.exec(
        `${serialized} ${quote}`,
      );
      if (m && m[1] && m[1].length >= 2) {
        tokens.push(m[1]);
      }
    }
  }
  return Array.from(new Set(tokens));
}

function formatFactValueForWriter(
  predicate: string,
  value: unknown,
  options: { includeQuirk: boolean; destroyedTokens: string[] },
): string {
  if (
    predicate.startsWith("custom_facet:") &&
    value &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    const obj = value as Record<string, unknown>;
    const filtered: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (!options.includeQuirk && SENSORY_QUIRK_KEY_RE.test(k)) {
        filtered[k] = "（本轮冷却中：本章禁止特写该感官癖好机械打卡）";
        continue;
      }
      if (
        options.destroyedTokens.length > 0 &&
        /(?:item|equip|prop|gear|artifact|weapon|tool)/i.test(k)
      ) {
        const s = typeof v === "string" ? v : JSON.stringify(v);
        const hit = options.destroyedTokens.find((t) => s.includes(t));
        if (hit) {
          filtered[k] = `${s}【警告：其中「${hit}」在前文已损毁/遗失，绝不可再次完好使用！】`;
          continue;
        }
      }
      filtered[k] = v;
    }
    return JSON.stringify(filtered);
  }
  return JSON.stringify(value);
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

export interface WriterMemoRenderParams {
  chNum: number;
  prevChNum: number;
  brief: ChapterBrief;
  invariants: string;
  activeIndex: ActiveIndexSnapshot;
  authorProfile?: AuthorProfile;
  timeHorizon?: TimeHorizonSpec;
  lastChapter?: ChapterRecord;
  stageCatalogById: Map<string, StageLocationSpec>;
  neededEntityIds: Set<string>;
  expandedViews: EntityTemporalView[];
  resolveName: (id: string) => string;
  isCharacterEntity: (id: string) => boolean;
  /** Optional multi-hop parent hierarchy resolver (`belongs_to` / `part_of`) */
  resolveHierarchyPath?: (entityId: string) => string[];
  /** Book-level immutable fine-grained physical detail locks pinned by incremental blind evaluation */
  canonicalDetailLocks?: CanonicalDetailLock[];
  /** Feed-forward steering patch from prior arc incremental blind evaluation */
  nextArcSteeringPatch?: NextArcSteeringPatch;
}

/**
 * Pure Markdown renderer for Writer stage rules, natural-language Author Scene Memo,
 * progressive entity dossiers, classic sample pointers, and continuity tail.
 * Zero DB I/O — fully unit-testable in isolation.
 */
export function renderWriterContextPayload(params: WriterMemoRenderParams): {
  naturalMemo: string;
  stageRules: string;
  userPromptPayload: string;
} {
  const {
    chNum,
    prevChNum,
    brief,
    invariants,
    activeIndex,
    authorProfile,
    stageCatalogById,
    neededEntityIds,
    expandedViews,
    resolveName,
    isCharacterEntity,
  } = params;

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
    const lastChapter = params.lastChapter;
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

    const timeHorizonForMemo = params.timeHorizon;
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
      `- 建议正文字数：${brief.chapterTarget.targetWordRange[0]} ~ ${brief.chapterTarget.targetWordRange[1]} 字（中心目标约 ${targetMidWords} 字；完成既定分镜和状态变化即可收束，**严禁为达到字数给动作补声音、给物品补材质、给情绪补生理反应或给对白补心理解释**）`,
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
      const dp = s.descriptionPlan;
      const modeDirective: Record<string, string> = {
        close_up: "【决定性特写】仅围绕 focalDetail 放慢并聚焦，允许丰富描写，但不得平均描写所有物件和动作。",
        selective: "【精选细节】只保留 1 个能改变画面、行动或关系的细节，其余用动作和对白推进。",
        skeletal: "【骨架略写】这是过渡/已知场景，只写动作骨架与必要信息，不写装饰性环境、材质和生理反应。",
        ellipsis: "【省略留白】读者可以推断的过程、情绪或结果直接省略；可以不解释、不补心理、不补环境，甚至整段不写。",
      };
      const descriptionMode = dp?.descriptionMode ?? "selective";
      memoLines.push(
        `#### 分镜 ${idx + 1}：${resolveName(s.locationId)}${s.dramaticFocusZone ? ` · 焦点区【${s.dramaticFocusZone}】` : ""}（建议篇幅约 ${sceneWords} 字；完成本镜目标即可提前收镜）`,
        `- 本镜详略模式（${descriptionMode}）：${modeDirective[descriptionMode]}`,
        ...(dp?.focalDetail ? [`- 唯一允许放大的叙事焦点：${dp.focalDetail}`] : []),
        ...(dp?.readerCanInfer?.length ? [`- 读者已知/可推断，正文不得再解释：${dp.readerCanInfer.join("；")}`] : []),
        ...(dp?.mustRemainUnsaid?.length ? [`- 必须保留的空白（不得用动作、生理反应或旁白变相说破）：${dp.mustRemainUnsaid.join("；")}`] : []),
        ...(dp?.offscreenEvents?.length ? [`- 可直接省略的过程：${dp.offscreenEvents.join("；")}`] : []),
        ...(dp?.stopWhen ? [`- 收镜硬条件：${dp.stopWhen}。到达此点立即停，不补意义总结或环境余韵。`] : []),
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

    const detailLocks = params.canonicalDetailLocks ?? [];
    if (detailLocks.length > 0) {
      memoLines.push(
        "### 5.6 书级细粒度物理细节钉子（CanonicalDetailLocks · 严禁写反左右手/伤位/楼层/硬数字/道具状态！）",
      );
      for (const lock of detailLocks.slice(0, 24)) {
        memoLines.push(
          `- 【${lock.subjectName}】（${lock.category} · Ch.${lock.sourceChapter}确立）：${lock.detailFact}`,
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
      (rg?.bannedActionTags?.length ?? 0) > 0 ||
      (params.nextArcSteeringPatch?.bannedFormulaLoops?.length ?? 0) > 0 ||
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
      const structuralAvoids = [
        ...(rg?.recentTropeTagsToAvoid ?? []).slice(0, 2),
        ...(params.nextArcSteeringPatch?.bannedFormulaLoops ?? []).slice(0, 2),
      ];
      if (structuralAvoids.length > 0) {
        memoLines.push(
          `- 【结构避重，不是禁词表】以下叙事功能已经用老：${structuralAvoids.join("；")}。若本章必须再涉及同一人物/道具，必须带来新信息、新代价、关系变化或不同结果；否则直接省略，**不要只换近义词、动作或明喻重写一遍。**`,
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

    const isDialecticArena =
      authorProfile?.templateId === "dialectic_arena_v1" ||
      authorProfile?.stagePolicy === "anchored_arena";
    const stageRules = [
      "<writer_stage_rules>",
      `1. 本章正文字数严守区间：${brief.chapterTarget.targetWordRange[0]} ~ ${brief.chapterTarget.targetWordRange[1]} 字（中心约 ${targetMidWords} 字，**绝对不得超过 ${Math.round(brief.chapterTarget.targetWordRange[1] * 1.15)} 字**）。请对照分镜表“看图拍戏”，写完所有分镜后干脆收笔，严禁注水凑长！`,
      "2. 句法克制与去用力过猛铁律：",
      "   - **拒绝多重定语堆砌**：允许使用干净的裸名词和平实动词，一个名词前最多保留 1 个最核心的修饰特征，绝不写连串两三个“的”压弯句子；",
      "   - **日常戏克制情绪烈度**：非生死高潮时用自然平实的动作描写，避免每个小动作都配“极为/格外/骤然/死死/重重”；",
      "   - **潜台词绝不直说**：吵架或拉扯时，让角色通过顾左右而言他、停顿、具体小事交锋，严禁角色像辩论赛一样用排比句直接剖析彼此动机；保持充分灵动的人物对话占比（目标 >= 26%）；",
      "   - 严格执行分镜指定的『开篇切入方式』与『章末收尾方式』：未要求风景起手时直接用动作或台词入戏；未要求强悬念时自然收笔，禁止每章结尾用“窗外暮色/夜风+感悟总结”收尾；",
      ...(isDialecticArena
        ? [
            "   - **【议会/多方文戏微节奏变奏铁律】**：严禁连续 3 段写成枯燥的官腔发言稿或互相背书干吵！每一轮严肃交锋之间必须刻意穿插**停顿寂静、异质生理/职业小动作、轻松吐槽或同传乌龙、旁席窃笑/倒吸冷气与全场喝彩**；展示奇观武器或物理规则装置时，必须用**肉眼可见的舞台震撼画面与反应**演出，严禁写成物理教科书公式推导！",
          ]
        : []),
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
      const badgeParts: string[] = [];
      const hierarchyChain = params.resolveHierarchyPath?.(view.entity.id) ?? [];
      if (hierarchyChain.length > 0) {
        badgeParts.push(
          hierarchyChain.length > 1
            ? `所属拓扑：${hierarchyChain.join(" -> ")}`
            : `所属阵营/上级：${hierarchyChain[0]}`,
        );
      } else {
        const belongsFact = view.activeFacts.find(
          (f) => f.predicate === "belongs_to" || f.predicate === "part_of",
        );
        if (belongsFact) {
          const factionLabel = belongsFact.objectEntityId
            ? resolveName(belongsFact.objectEntityId)
            : typeof belongsFact.value === "string"
              ? belongsFact.value.trim()
              : "";
          if (factionLabel) {
            badgeParts.push(`所属阵营/上级：${factionLabel}`);
          }
        }
      }
      // Genre-agnostic identity summary extraction from any structured custom_facet:* object
      const structuredFacet = view.activeFacts.find(
        (f) =>
          f.predicate.startsWith("custom_facet:") &&
          f.value &&
          typeof f.value === "object" &&
          !Array.isArray(f.value),
      );
      if (structuredFacet?.value && typeof structuredFacet.value === "object") {
        const vObj = structuredFacet.value as Record<string, unknown>;
        const identityKeys: Array<[string, string]> = [
          ["sect", "门派/流派"],
          ["seatTier", "席位层级"],
          ["tier", "层级"],
          ["division", "内部划分"],
          ["species", "种族/生态"],
          ["speciesTraits", "感官特征"],
          ["factionRole", "派系定位"],
          ["stance", "立场"],
        ];
        for (const [k, label] of identityKeys) {
          const rawVal = vObj[k];
          if (typeof rawVal === "string" && rawVal.trim()) {
            badgeParts.push(`${label}：${rawVal.trim().slice(0, 28)}`);
            if (badgeParts.length >= 3) break;
          }
        }
      }
      const sectBadge =
        badgeParts.length > 0
          ? ` [${badgeParts.join(" | ")}，严禁写串阵营/层级或身份特征！]`
          : "";

      const includeQuirk = chNum % 3 === 1 || chNum <= 2;
      const destroyedTokens = extractDestroyedPropTokens(view.activeFacts);

      if (view.entity.type === "character" && !isCoreCharacter) {
        // Lightweight supporting / minor card: preserve ALL loadout/affiliation/item/status facts so combat & intrigue never hallucinate
        const criticalFacts = view.activeFacts.filter(
          (f) =>
            f.predicate.startsWith("custom_facet:") ||
            f.predicate === "belongs_to" ||
            f.predicate === "part_of" ||
            f.predicate === "controls_or_holds" ||
            f.predicate === "exists_status" ||
            f.predicate === "isolated_group",
        );
        const factsToShow =
          criticalFacts.length > 0 ? criticalFacts : view.activeFacts.slice(0, 4);
        const stateSummary =
          factsToShow.length > 0
            ? factsToShow
                .map((f) => {
                  const formattedVal = formatFactValueForWriter(
                    f.predicate,
                    f.value,
                    { includeQuirk, destroyedTokens },
                  );
                  return f.objectEntityId && f.objectEntityId !== view.entity.id
                    ? `${f.predicate} -> ${resolveName(f.objectEntityId)} (${formattedVal})`
                    : `${f.predicate}=${formattedVal}`;
                })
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
          ...(destroyedTokens.length > 0
            ? [
                `- 【已损毁/遗失物件禁复生红线】：${destroyedTokens.join("、")}（前文已毁，严禁在本章凭空复原使用！）`,
              ]
            : []),
          `- 实时状态与完整配置（技能/物品/所属/生死）：${stateSummary}`,
          "",
        );
        continue;
      }

      payloadLines.push(
        `### 【${view.entity.canonicalName}】${genderTag}${sectBadge}${aliasTag}(${view.entity.type} / 阶位:${view.entity.tier})`,
        `- 设定定位：${briefCardText}`,
        ...(pendingNickname
          ? [
              `- 戏内待自然触发外号「${pendingNickname.nickname}」（来源：${pendingNickname.origin === "earned_in_scene" ? "需经由现场高光/社死事件由旁观者起哄喊出" : "由他人对话吐槽/叫阵中自然喊出"}；情境提示：${pendingNickname.triggerOrCallerHint}；严禁旁白硬介绍“外号叫XX”！）`,
            ]
          : []),
        ...(destroyedTokens.length > 0
          ? [
              `- 【已损毁/遗失物件禁复生红线】：${destroyedTokens.join("、")}（前文已毁，严禁在本章凭空复原使用！）`,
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
                .map((f) => {
                  const formattedVal = formatFactValueForWriter(
                    f.predicate,
                    f.value,
                    { includeQuirk, destroyedTokens },
                  );
                  return f.objectEntityId && f.objectEntityId !== view.entity.id
                    ? `${f.predicate} -> ${resolveName(f.objectEntityId)} (${formattedVal})`
                    : `${f.predicate} = ${formattedVal}`;
                })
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

  return { naturalMemo, stageRules, userPromptPayload };
}
