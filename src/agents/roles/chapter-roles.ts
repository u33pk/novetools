import { randomUUID } from "node:crypto";
import type { AgentOptions, AgentTool } from "@earendil-works/pi-agent-core";
import type {
  AuditReport,
  AuthorIntentDelta,
  BlindDetectiveAuditReport,
  BlueprintRunMode,
  CanonConflictItem,
  CanonConflictReport,
  CanonicalDetailLock,
  ChapterBrief,
  CharacterChoiceSimResult,
  CharacterDeepCard,
  ChapterDigestRecord,
  ChapterDraftPayload,
  ChapterEmotionTarget,
  ChapterEndingMode,
  ChapterMemoryProposal,
  ChapterOpeningMode,
  ChapterOutlineCard,
  ChapterPacingRole,
  ChapterPovConfig,
  CompiledContextBundle,
  ComplexityTriageReport,
  ConflictResolutionChoice,
  ConstitutionRecord,
  CreativeLibertyLevel,
  CrystallizedBlueprintDraft,
  DormantForeshadowingAlert,
  DreamingProposal,
  DryRunOutlineReport,
  DryRunViolation,
  EntityRecord,
  FacetDefinition,
  ForeshadowingRecord,
  GenesisPitchOption,
  GenesisSlotGateReport,
  GenreBeatTemplate,
  IdeationTurnRecord,
  NarrativeFramingMode,
  ObservedStateDelta,
  ProseQualityReport,
  RepetitionGuardReport,
  SampleProseArtifact,
  StateDeltaSpec,
  StoryTimeCoordinate,
  StyleEditProposal,
  TemporalFactRecord,
  TimeFlowMode,
  TimeHorizonSpec,
  TimelineEventRecord,
  TruthBibleRecord,
  WikiPageRecord,
  WritersRoomCritiqueReport,
  WritersRoomSideCritique,
} from "../../domain/index.js";
import { extractStoryMinutes, inferStoryPeriodOrder } from "../../memory/index.js";
import {
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  normalizeCanonicalVitalStatus,
} from "../../storage/index.js";
import type { AgentRuntimeInvoker, RoleExecutionOverrides, RoleStreamObserver, RoleUsageListener } from "../agent-invoker.js";
import { extractStructuredJson } from "../json-extract.js";

export class ChapterProductionRoles {
  constructor(private readonly invoker: AgentRuntimeInvoker) {}


  // ==========================================================================
  // 3.9 Character Choice Simulation (P2: 关键抉择点单轮隔离角色预演)
  // ==========================================================================

  async runCharacterChoiceSimulation(input: {
    targetChapterNumber: number;
    character: CharacterDeepCard;
    worldMediumAnchor?: string;
    currentSituation: string;
    knownFactsForCharacter: string[];
    explicitBlindspots: string[];
    availableChoicesOrPressures: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<CharacterChoiceSimResult> {
    const c = input.character;
    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<CharacterChoiceSimResult>>({
      role: "director",
      baseSystemPrompt: [
        `你现在完全代入角色【${c.name}】进行单轮隔离心理抉择推演。你**不是**上帝视角的大纲执行者，你只能站在【${c.name}】此刻有限的认知、偏见、欲望与惯性防御里做决定。`,
        "【角色推演铁律】",
        "1. 严格忠于本角色的三层内核：只有在触及 `hardBoundary`（极少数真正底线）时才会寸步不让；其余时候，压力会触发你的 `habitualDefense`（惯性防御/易犯错反应）并受限于你的 `evolvingMisbelief`（当前尚未被完全打破的误区）。",
        "2. 严禁使用你不知道的信息！你绝不知道 `explicitBlindspots` 中的对手底牌，禁止开上帝视角算无遗策。",
        "3. 允许且鼓励你做出**不完美、有私心、嘴硬、犹豫甚至事后会后悔却完全符合你人设的真实决定**——真实人物不是永远正确的道德标兵。",
        ...(input.worldMediumAnchor
          ? [`4. 严守世界观媒介与真实筹码：${input.worldMediumAnchor}`]
          : []),
        "只输出合法 JSON：",
        JSON.stringify(
          {
            entityId: c.entityId,
            characterName: c.name,
            trueDesireNow: "此刻真正最想保住或拿到的东西（20~45字）",
            fearOfLosing: "此刻最害怕暴露或失去的代价（20~45字）",
            mostTemptingMove: "眼下最有诱惑力但也带风险或私心的念头（20~50字）",
            selfJustification: "你会用什么看似合理的理由说服自己这么做（20~50字）",
            likelyFlawedOrCostlyAction: "最终你最可能采取的具体有代价行动（允许嘴硬/偏心/暂压证据/冒进等真实人性反应，30~70字）",
            unspokenLine: "一句极符合你说话口吻、藏在喉咙里未必说出口的短台词（10~28字）",
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          targetChapterNumber: input.targetChapterNumber,
          characterCore: {
            name: c.name,
            gender: c.gender,
            roleType: c.roleType,
            want: c.want,
            fear: c.fear,
            hardBoundary: c.hardBoundary ?? "极少数不可逾越的底线",
            habitualDefense: c.habitualDefense ?? `面临「${c.fear}」时的惯性防御反应`,
            evolvingMisbelief: c.evolvingMisbelief ?? c.misbelief,
            stakes: c.stakes,
            voiceSample: c.voiceSample,
          },
          currentSituation: input.currentSituation,
          knownFactsForCharacter: input.knownFactsForCharacter,
          explicitBlindspots: input.explicitBlindspots,
          availableChoicesOrPressures: input.availableChoicesOrPressures,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      entityId: c.entityId,
      characterName: c.name,
      trueDesireNow: String(parsed.trueDesireNow || c.want),
      fearOfLosing: String(parsed.fearOfLosing || c.fear),
      mostTemptingMove: String(parsed.mostTemptingMove || "在压力下优先保全眼前最看重的筹码"),
      selfJustification: String(parsed.selfJustification || c.evolvingMisbelief || c.misbelief),
      likelyFlawedOrCostlyAction: String(
        parsed.likelyFlawedOrCostlyAction || "在不确定全貌的情况下做出带代价的折中或冒进选择",
      ),
      unspokenLine: String(parsed.unspokenLine || c.voiceSample),
    };
  }


  // ==========================================================================
  // 4. Director (单章导演与 ChapterBrief 编剧)
  // ==========================================================================

  async runDirector(input: {
    targetChapterNumber: number;
    invariantsSection: string;
    activeIndexSection: string;
    userPrompt: string;
    hostRepetitionGuard?: RepetitionGuardReport;
    prePlannedCard?: ChapterOutlineCard;
    rejectionFeedback?: string;
    previousBrief?: ChapterBrief;
    executionOverrides?: RoleExecutionOverrides;
    onUsage?: RoleUsageListener;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterBrief> {
    const promptWithFeedback = [
      input.userPrompt,
      input.previousBrief
        ? `【上一份待定向修复的 ChapterBrief（只能修改驳回点涉及的字段，保留其余有效场景）】\n${JSON.stringify(input.previousBrief)}`
        : "",
      input.rejectionFeedback
        ? `【上一轮结构驳回原因 (必须修正)】\n${input.rejectionFeedback}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<ChapterBrief>>({
      role: "director",
      executionOverrides: input.executionOverrides,
      onUsage: input.onUsage,
      baseSystemPrompt: [
        "你是超长篇小说单章『三轨分镜导演』（Three-Track Storyboarding Director）。必须同时统筹【世界轨（后台不得违背的事实约束）】、【人物轨（核心人物三层心理内核：底线/惯性防御/可演化误区）】与【读者体验轨（认知负荷预算、余波债务、全书防重播）】。",
        "核心创作铁律：",
        "1. **前台/后台分离**：TruthBible、技能/物品面板与伏笔台账只是【后台不得违背的事实约束】，绝不是每章必须逐项点卯的 KPI！每场戏只设 1 个唯一 `primaryExperienceGoal`（'advance_plot'|'expose_character'|'deepen_bond'|'moral_choice'|'process_aftershock'|'slice_of_life'|'duel'|'farewell'）。",
        "2. **人物驱动与预演优先，禁止工具人**：若输入中提供了 `CharacterChoiceSimulation`（角色隔离抉择预演），必须以其中角色的有代价、不完美行动作为本集分镜脊柱！同时充分利用 `evolvingMisbelief` 与 `habitualDefense`，并严格忠于 `<pinned_constitution>` 中的 `worldMediumAnchor`（如 VR 网游副本里的人必须是鲜活玩家而非纯古装死士）。",
        "3. **严禁重播已确认揭示 + 三轨覆盖权**：凡在 `confirmedReveals` 中已确认的真相，禁止退回重演公审或科普式复盘！当预排章卡（`Pre-Planned ChapterOutlineCard`）与 `confirmedReveals` 冲突，或 `mustInsertSequel=true`（存在逾期余波债务/已连打高强度章）时，你**必须主动行使三轨覆盖权**，保留时间坐标与开合模式但改写冲突戏份为新两难、代价后果或余波停留，并在 contractOverrideReason 中给出明确理由！",
        "4. **Scene-Sequel 余波与认知负荷**：若存在未消化的 `pendingAftershockDebts` 或 `mustInsertSequel=true`，本章必须优先安排 `process_aftershock / deepen_bond / slice_of_life` 戏份（通过具体动作、停顿、旧物和嘴硬停留人情，严禁再塞新大揭示）；单章最多重点投放 1 条新核心线索，每场戏最多 1 条显式推理链，严禁在分镜里要求正文写三十度倾角/小数秒前摇等装饰性工程参数。",
        "4.6 **叙事欠账必须真实兑现**：若输入含 `NarrativeObligation`，本章实际正面交代的项目必须写入 `addressedObligationIds`。必须让人物本人采取行动、付出代价或做出选择；严禁借路人之口用一句“听说已经好了”把核心情感支线核销。无法在本章兑现就继续保留，不得伪造结项。",
        "4.5 **先定详略，再拆动作（SceneDescriptionPlan 硬约束）**：每镜必须输出 `descriptionPlan`。`close_up` 只用于决定性动作/独特物件/人物不可逆转变，允许聚焦慢写；`selective` 常规戏只保留 1 个能改变画面、行动或关系的细节；`skeletal` 用于过渡、已知舞台和重复动作，只写动作骨架；`ellipsis` 用于读者可推断的过程、情绪或结果，允许整段省略。必须填写 `readerCanInfer`（读者已知/可推断，正文不得再解释）、`mustRemainUnsaid`（不得说破的情绪或关系）、`stopWhen`（达到哪个动作/信息立即收镜）与唯一的 `focalDetail`。**留白不是再补一个旧物/停顿和生理反应，而是允许不写；对白已演清的情绪严禁再配冷汗、瞳孔、指节和心理解释。**",
        "4.7 **核心动作与 Delta 必须可验收**：每个 plannedDelta 必须填写 `realizedBySceneIndexes`，指向真实执行它的场景，禁止只列在计划里。每镜仅用 1~3 个 `actions` 描述承重不可逆动作（`conceal` 藏起 / `destroy` 损毁 / `injure` 伤害 / `transfer` 移交 / `inspect` 查验 / `send` 发送 / `disclose` 披露），填写 actorId、targetId、必要的 from/toLocationId、bodyFacet 与 fulfillsDeltaIds。身体部位必须结构化（如 right_hand_back / left_hand_back），物品藏入通风管后不得在另一地点无取回动作直接使用；钥匙已交付不得重复交接。披露秘密时用同一 secretId 填写 knowledgeKey 和 recipientIds。场景另用 `fulfillsObligationIds` 登记真实兑现的到期余波，不能兑现的写入 deferredObligations（理由与 carryToChapter），严禁只改元数据。",
        "5. **实体与时空红线铁律（v6.5/v7 硬拦截）**：participantIds / focusCastIds / stageId 必须使用已存在实体 ID，临时路人放 `ambientCast`；严守 `expiredTimedRuleAlerts`（已过期保护期严禁写读秒）；**严格核对每个角色的所属阵营（belongs_to），安排独立阵营闭门密谋或分头行动分镜时，严禁把敌对阵营角色错派入本方隐秘场景（若需窃听/潜入必须在分镜明确写出潜行过程）！** **严格遵守『未来存活与未到高潮红线』（protectedSurvivalEntities 中在后章还有关键戏份的角色，本章严禁安排其死亡/血条归零/系统回收出局，也严禁提前抢演其后章标志事件！）**；**严格遵守『已死亡/已淘汰出局角色黑名单』，绝不可让已死/出局角色复活参战**；**严格遵守『当前物理阻隔分组（isolatedGroups）』，未安排明确破壁/绕行/机关重开合流分镜前，严禁将不同隔绝组的角色排入同一物理场景**；若存在 `threadPrevExitState`，回切该线时必须在首镜自然交代其挂起动作；若输入有『群像全员轮换覆盖提醒』，请自然抽调 1~2 名未登场建档角色入戏。",
        "JSON 结构模板如下：",
        JSON.stringify(
          {
            chapterTarget: {
              chapterNumber: input.targetChapterNumber,
              volumeNumber: 1,
              arcId: "arc_1_1",
              workingTitle: "本章拟定标题",
              targetWordRange: [2200, 2800],
              pacingGoal: "本章叙事节奏目标",
              pacingRole: "buildup",
              primaryExperienceGoal: "deepen_bond",
            },
            stageId: "loc_xxx",
            povConfig: {
              povEntityId: "char_lead_a",
              povMode: "main_lead",
              reason: "主视角推进",
            },
            emotionTarget: {
              chapterNumber: input.targetChapterNumber,
              primaryEmotion: "隐忍试心与江湖余温",
              intensity: 3,
              readerPayoff: "让读者在克制对话和细节里真正关心这两个人",
            },
            addressedObligationIds: [],
            deferredObligations: [],
            plannedDeltas: [
              {
                id: `delta_ch${input.targetChapterNumber}_1`,
                dimension: "relationship",
                subjectId: "char_lead_a",
                objectId: "char_lead_b",
                fromState: "wary_rivals",
                toState: "reluctant_respect",
                irreversibility: "irreversible",
                costOrTrigger: "共饮劣酒时不点破伤口却互推完好酒碗",
                realizedBySceneIndexes: [1],
              },
            ],
            signatureActions: ["ACTION_TAG"],
            continuityAnchor: {
              timeGap: "与上一章的时间跨度说明",
              timeFlowMode: "routine_skip",
              targetStoryTime: {
                day: 12,
                period: "下午",
                periodOrder: 4,
                label: "第12天·下午",
                calendarHint: "九月下旬·晴",
              },
              openingMode: "dialogue_cut_in",
              endingMode: "quiet_cut",
              targetExitHook: "章末收尾落点（非折点章请自然收束，不必强拉悬念）",
            },
            beats: {
              coreProblemToSolve: "本章人物面临的核心两难或人情推进（而非单纯线索核销）",
              scenes: [
                {
                  sceneIndex: 1,
                  actions: [
                    {
                      actionId: "action_1",
                      type: "transfer",
                      actorId: "char_lead_a",
                      targetId: "item_shared_bowl",
                      toLocationId: "char_lead_b",
                      fulfillsDeltaIds: ["delta_ch1_1"],
                    },
                  ],
                  fulfillsDeltaIds: ["delta_ch1_1"],
                  fulfillsObligationIds: [],
                  descriptionPlan: {
                    descriptionMode: "selective",
                    focalDetail: "本镜唯一有叙事功能的细节（如他把完好的碗推过去）",
                    readerCanInfer: ["读者从上章已知的信息，禁止复述"],
                    mustRemainUnsaid: ["两人都懂但不点破的情绪，不得再配心理解释"],
                    offscreenEvents: ["可省略的移动/准备/例行动作"],
                    stopWhen: "碗推过去、对方接住就收镜，不补环境与意义总结",
                    maxDetailClusters: 1,
                    maxFullDescriptionParagraphStreak: 1,
                  },
                  locationId: "loc_xxx",
                  dramaticFocusZone: "可选：主舞台子焦点区（如全息演示台/茶歇走廊/闭门密室）",
                  participantIds: ["char_xxx"],
                  focusCastIds: ["char_xxx"],
                  ambientCast: ["酒棚角落沉默添炭的老仆"],
                  primaryExperienceGoal: "deepen_bond",
                  shotEntryPoint: "直接从角色具体小动作或半句台词切入",
                  shotExitPoint: "本镜收在沉默动作或克制留白上",
                  narrativeFraming: "straight",
                  sceneGoal: "本场戏唯一前台目标",
                  conflictAndTension: "人物之间的心理角力或价值观摩擦",
                  emotionalTurn: "情绪从防备转向极轻微的松动",
                  unspokenTension: "两人都明白却谁也不点破的那层痛处",
                  backgroundConstraints: ["仅作后台不得违背的事实约束，严禁正文主动背诵"],
                  weightRatio: 1.0,
                  characterMotivations: [
                    {
                      characterName: "角色中文名",
                      immediateGoal: "表面即时目的",
                      misunderstandingOrBlindspot: "认知盲区或误区",
                      unspokenSubtext: "藏在心底绝不直说的潜台词",
                    },
                  ],
                },
              ],
            },
            foreshadowingDirectives: {
              mustPlant: [],
              mustHint: [
                {
                  foreshadowingId: "fs_xxx",
                  title: "伏笔名",
                  instruction: "本章如何暗线提示",
                },
              ],
              mustPayOff: [],
            },
            epistemicBoundaries: [
              {
                secretSummary: "某秘密内容",
                knownByEntityIds: ["char_a"],
                unknownToEntityIds: ["char_b"],
                leakForbiddenNote: "禁止剧透说明",
              },
            ],
            activeStageMap: {
              currentLocationId: "loc_xxx",
              locationName: "地点名称",
              connectedLocationIds: [],
              travelAndRuleConstraints: ["舞台约束"],
              activeLocalFactionIds: [],
            },
            repetitionGuard: {
              recentTropeTagsToAvoid: [],
              recentOpeningPatternsToAvoid: [],
              recentEndingHooksToAvoid: [],
              overusedPhrasesToBan: [],
            },
            scaleConstraintNotes: ["本章战力/尺度硬约束"],
          },
          null,
          2,
        ),
      ].join("\n"),
      systemSections: {
        invariants: input.invariantsSection,
        active_index: input.activeIndexSection,
      },
      userPrompt: promptWithFeedback,
      signal: input.signal,
      onStream: input.onStream,
    });

    const card = input.prePlannedCard;
    const hostRg = input.hostRepetitionGuard;
    const mergeArr = (a?: string[], b?: string[]): string[] =>
      Array.from(new Set([...(a ?? []), ...(b ?? [])]));

    const rawTargetTime =
      parsed.continuityAnchor?.targetStoryTime ?? card?.targetStoryTime;
    const normalizedTargetTime = rawTargetTime
      ? {
          day: Number(rawTargetTime.day) || card?.targetStoryTime?.day || 1,
          period: rawTargetTime.period ?? "下午",
          periodOrder:
            typeof rawTargetTime.periodOrder === "number"
              ? rawTargetTime.periodOrder
              : inferStoryPeriodOrder(rawTargetTime),
          label:
            rawTargetTime.label ||
            `第${Number(rawTargetTime.day) || 1}天·${rawTargetTime.period ?? "下午"}`,
          calendarHint:
            rawTargetTime.calendarHint ?? card?.targetStoryTime?.calendarHint,
        }
      : undefined;

    return {
      chapterTarget: {
        chapterNumber:
          parsed.chapterTarget?.chapterNumber ?? input.targetChapterNumber,
        volumeNumber: parsed.chapterTarget?.volumeNumber ?? 1,
        arcId: parsed.chapterTarget?.arcId ?? card?.arcId ?? "arc_1_1",
        workingTitle:
          parsed.chapterTarget?.workingTitle ?? card?.workingTitle ?? "无题",
        targetWordRange: parsed.chapterTarget?.targetWordRange ?? [2200, 2800],
        pacingGoal: parsed.chapterTarget?.pacingGoal ?? "稳步推进主线冲突",
        pacingRole: parsed.chapterTarget?.pacingRole ?? card?.pacingRole,
        primaryExperienceGoal: parsed.chapterTarget?.primaryExperienceGoal,
      },
      continuityAnchor: {
        prevExitState: parsed.continuityAnchor?.prevExitState,
        threadPrevExitState: parsed.continuityAnchor?.threadPrevExitState,
        threadPrevChapterNumber: parsed.continuityAnchor?.threadPrevChapterNumber,
        timeGap: parsed.continuityAnchor?.timeGap ?? "按大纲时间坐标推进",
        timeFlowMode:
          parsed.continuityAnchor?.timeFlowMode ?? card?.timeFlowMode,
        targetStoryTime: normalizedTargetTime,
        openingMode: parsed.continuityAnchor?.openingMode ?? card?.openingMode,
        endingMode: parsed.continuityAnchor?.endingMode ?? card?.endingMode,
        targetExitHook:
          parsed.continuityAnchor?.targetExitHook ??
          card?.hookType ??
          "自然收束",
      },
      povConfig: parsed.povConfig ?? card?.povConfig,
      beats: {
        coreProblemToSolve:
          parsed.beats?.coreProblemToSolve ?? "推进当前幕核心问题",
        scenes: Array.isArray(parsed.beats?.scenes)
          ? parsed.beats.scenes.map((s, idx) => ({
              sceneIndex: s.sceneIndex ?? idx + 1,
              actions: Array.isArray(s.actions) ? s.actions : [],
              fulfillsDeltaIds: Array.isArray(s.fulfillsDeltaIds)
                ? s.fulfillsDeltaIds.map(String)
                : [],
              fulfillsObligationIds: Array.isArray(s.fulfillsObligationIds)
                ? s.fulfillsObligationIds.map(String)
                : [],
              descriptionPlan: {
                descriptionMode: ["close_up", "selective", "skeletal", "ellipsis"].includes(
                  s.descriptionPlan?.descriptionMode ?? "",
                )
                  ? s.descriptionPlan!.descriptionMode!
                  : "selective",
                focalDetail: s.descriptionPlan?.focalDetail
                  ? String(s.descriptionPlan.focalDetail)
                  : undefined,
                readerCanInfer: Array.isArray(s.descriptionPlan?.readerCanInfer)
                  ? s.descriptionPlan.readerCanInfer.map(String)
                  : [],
                mustRemainUnsaid: Array.isArray(s.descriptionPlan?.mustRemainUnsaid)
                  ? s.descriptionPlan.mustRemainUnsaid.map(String)
                  : [],
                offscreenEvents: Array.isArray(s.descriptionPlan?.offscreenEvents)
                  ? s.descriptionPlan.offscreenEvents.map(String)
                  : [],
                stopWhen:
                  s.descriptionPlan?.stopWhen?.trim() ||
                  "完成本镜唯一前台目标与必要状态变化后立即收镜，不补意义总结",
                maxDetailClusters: Math.max(
                  1,
                  Math.min(3, Number(s.descriptionPlan?.maxDetailClusters ?? 1)),
                ),
                maxFullDescriptionParagraphStreak: Math.max(
                  1,
                  Math.min(
                    3,
                    Number(s.descriptionPlan?.maxFullDescriptionParagraphStreak ?? 2),
                  ),
                ),
              },
              locationId: s.locationId ?? "",
              participantIds: Array.isArray(s.participantIds)
                ? s.participantIds
                : [],
              focusCastIds: Array.isArray(s.focusCastIds)
                ? s.focusCastIds
                : undefined,
              ambientCast: Array.isArray(s.ambientCast)
                ? s.ambientCast.map(String)
                : idx === 0
                  ? card?.ambientCast
                  : undefined,
              primaryExperienceGoal: s.primaryExperienceGoal,
              shotEntryPoint: s.shotEntryPoint
                ? String(s.shotEntryPoint)
                : undefined,
              shotExitPoint: s.shotExitPoint
                ? String(s.shotExitPoint)
                : undefined,
              narrativeFraming:
                s.narrativeFraming ??
                (idx === 0 ? card?.narrativeFraming : undefined),
              surfacePresentation:
                s.surfacePresentation ??
                (idx === 0 ? card?.surfacePresentation : undefined),
              underlyingTruth:
                s.underlyingTruth ??
                (idx === 0 ? card?.underlyingTruth : undefined),
              sceneGoal: s.sceneGoal ?? "",
              conflictAndTension: s.conflictAndTension ?? "",
              emotionalTurn: s.emotionalTurn ? String(s.emotionalTurn) : undefined,
              unspokenTension: s.unspokenTension ? String(s.unspokenTension) : undefined,
              backgroundConstraints: Array.isArray(s.backgroundConstraints)
                ? s.backgroundConstraints.map(String)
                : undefined,
              weightRatio: s.weightRatio ?? 1,
              characterMotivations: Array.isArray(s.characterMotivations)
                ? s.characterMotivations.map((m: any) => ({
                    characterName: String(m.characterName || ""),
                    immediateGoal: String(m.immediateGoal || ""),
                    misunderstandingOrBlindspot: m.misunderstandingOrBlindspot
                      ? String(m.misunderstandingOrBlindspot)
                      : undefined,
                    unspokenSubtext: m.unspokenSubtext
                      ? String(m.unspokenSubtext)
                      : undefined,
                  }))
                : undefined,
            }))
          : [],
      },
      plannedDeltas: Array.isArray(parsed.plannedDeltas)
        ? (parsed.plannedDeltas as StateDeltaSpec[])
        : card?.plannedDeltas,
      emotionTarget:
        (parsed.emotionTarget as ChapterEmotionTarget | undefined) ??
        card?.emotionTarget,
      stageId:
        parsed.stageId ??
        parsed.activeStageMap?.currentLocationId ??
        card?.stageId,
      signatureActions: Array.isArray(parsed.signatureActions)
        ? parsed.signatureActions
        : card?.signatureActionTags,
      readerLoadBudget: parsed.readerLoadBudget,
      pendingAftershockDebts: parsed.pendingAftershockDebts,
      backgroundConstraints: Array.isArray(parsed.backgroundConstraints)
        ? parsed.backgroundConstraints.map(String)
        : undefined,
      foreshadowingDirectives: {
        mustPlant: Array.isArray(parsed.foreshadowingDirectives?.mustPlant)
          ? parsed.foreshadowingDirectives.mustPlant
          : [],
        mustHint: Array.isArray(parsed.foreshadowingDirectives?.mustHint)
          ? parsed.foreshadowingDirectives.mustHint
          : [],
        mustPayOff: Array.isArray(parsed.foreshadowingDirectives?.mustPayOff)
          ? parsed.foreshadowingDirectives.mustPayOff
          : [],
      },
      epistemicBoundaries: Array.isArray(parsed.epistemicBoundaries)
        ? parsed.epistemicBoundaries
        : [],
      activeStageMap: {
        currentLocationId:
          parsed.activeStageMap?.currentLocationId ?? card?.stageId ?? "",
        locationName: parsed.activeStageMap?.locationName ?? "",
        connectedLocationIds: Array.isArray(
          parsed.activeStageMap?.connectedLocationIds,
        )
          ? parsed.activeStageMap.connectedLocationIds
          : [],
        travelAndRuleConstraints: Array.isArray(
          parsed.activeStageMap?.travelAndRuleConstraints,
        )
          ? parsed.activeStageMap.travelAndRuleConstraints
          : [],
        activeLocalFactionIds: Array.isArray(
          parsed.activeStageMap?.activeLocalFactionIds,
        )
          ? parsed.activeStageMap.activeLocalFactionIds
          : [],
      },
      repetitionGuard: {
        recentTropeTagsToAvoid: mergeArr(
          hostRg?.recentTropeTagsToAvoid,
          parsed.repetitionGuard?.recentTropeTagsToAvoid,
        ),
        recentOpeningPatternsToAvoid: mergeArr(
          hostRg?.recentOpeningPatternsToAvoid,
          parsed.repetitionGuard?.recentOpeningPatternsToAvoid,
        ),
        recentEndingHooksToAvoid: mergeArr(
          hostRg?.recentEndingHooksToAvoid,
          parsed.repetitionGuard?.recentEndingHooksToAvoid,
        ),
        overusedPhrasesToBan: hostRg?.overusedPhrasesToBan ?? [],
        bannedActionTags: mergeArr(
          hostRg?.bannedActionTags,
          parsed.repetitionGuard?.bannedActionTags,
        ),
        forcedStageCandidates: mergeArr(
          hostRg?.forcedStageCandidates,
          parsed.repetitionGuard?.forcedStageCandidates,
        ),
        cooledMotifLabels: mergeArr(
          hostRg?.cooledMotifLabels,
          parsed.repetitionGuard?.cooledMotifLabels,
        ),
        confirmedRevealsDoNotReplay: mergeArr(
          hostRg?.confirmedRevealsDoNotReplay,
          parsed.repetitionGuard?.confirmedRevealsDoNotReplay,
        ),
      },
      mandatoryBridgeDirectives: parsed.mandatoryBridgeDirectives,
      addressedObligationIds: Array.isArray(parsed.addressedObligationIds)
        ? parsed.addressedObligationIds.map(String)
        : [],
      contractOverrideReason: parsed.contractOverrideReason
        ? String(parsed.contractOverrideReason)
        : undefined,
      deferredObligations: Array.isArray(parsed.deferredObligations)
        ? parsed.deferredObligations.map((item) => ({
            obligationId:
              typeof item.obligationId === "string"
                ? item.obligationId
                : typeof (item as { id?: unknown }).id === "string"
                  ? String((item as { id?: unknown }).id)
                  : "",
            reason: typeof item.reason === "string" ? item.reason : "",
            carryToChapter: Number(item.carryToChapter),
          }))
        : [],
      scaleConstraintNotes: Array.isArray(parsed.scaleConstraintNotes)
        ? parsed.scaleConstraintNotes
        : [],
    };
  }


  // ==========================================================================
  // 5. Writer (隔离写手 Agent：极简只读工具 + 纯净窗口)
  // ==========================================================================

  async runWriter(input: {
    compiledContext: CompiledContextBundle;
    brief: ChapterBrief;
    tools: AgentTool<any>[];
    afterToolCall?: AgentOptions["afterToolCall"];
    revisionFeedback?: AuditReport;
    previousDraft?: ChapterDraftPayload;
    getSubmittedDraft: () => ChapterDraftPayload | undefined;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterDraftPayload> {
    const userPrompt =
      input.revisionFeedback && input.previousDraft
        ? [
            input.compiledContext.userPromptPayload,
            "",
            "## 四、当前待局部精修的草稿",
            `标题：${input.previousDraft.title}`,
            input.previousDraft.content,
            "",
            "## 五、审校局部修订指令 (MINOR_REVISION —— 仅针对性修复以下违规点，保留其余优质段落，完成后调用 submit_draft 工具提交)",
            JSON.stringify(input.revisionFeedback, null, 2),
          ].join("\n")
        : input.compiledContext.userPromptPayload;

    const wordRange = input.brief.chapterTarget.targetWordRange;
    const midWords = Math.round((wordRange[0] + wordRange[1]) / 2);
    const raw = await this.invoker.runIsolatedAgent({
      role: "writer",
      baseSystemPrompt: [
        "你是顶尖长篇小说主笔作家。你处于完全隔离的纯净创作窗口中，任务是围绕本场戏唯一前台目标，把活生生的人情、停顿、两难和江湖呼吸写透。",
        "【核心准则】",
        `1. 篇幅克制：严格落在 ${wordRange[0]} ~ ${wordRange[1]} 字（中心约 ${midWords} 字，写完即收笔，切忌拖沓注水）。`,
        "2. 前台写人，后台守规：技能面板、物品清单与阴谋底牌只是**后台不得违背的事实**，绝不是让你在正文里挨个背诵或写侦探/法医/金融复盘报告！只保留真正改变人物抉择的数字（如还剩几把飞刀），把角度、小数秒前摇等机械参数转化为人的肉眼体感与呼吸顿挫。",
        "3. 人情与留白：遇到哀悼、对饮、试心或告别戏，优先执行分镜的 descriptionPlan；关键细节写准一点，其余相信读者。对白已经演清的情绪不要再补冷汗/瞳孔/指节/心理解释；达到 stopWhen 立即收镜，不补环境余韵或意义总结。",
        "4. 信息差与误导隔离：严格遵守信息差红线；遇到写一半留一半或误导镜头只按表象演出；已确立的旧真相严禁人物再次当众科普重演。",
        "5. 经典样本探索：动笔前可调用 1 次 `explore_classic_samples` 工具体会真人名作白描与呼吸节奏；完成后调用 `submit_draft` 工具提交（或直接输出含标题正文）。",
      ].join("\n"),
      systemSections: input.compiledContext.systemSections,
      userPrompt,
      tools: input.tools,
      afterToolCall: input.afterToolCall,
      signal: input.signal,
      onStream: input.onStream,
    });

    const submitted = input.getSubmittedDraft();
    const targetStoryTime = input.brief.continuityAnchor.targetStoryTime;
    if (submitted) {
      if (
        targetStoryTime &&
        submitted.exitAnchor?.storyTime &&
        input.brief.povConfig?.povMode !== "parallel_cutaway" &&
        submitted.exitAnchor.storyTime.day < targetStoryTime.day
      ) {
        submitted.exitAnchor.storyTime = { ...targetStoryTime };
      }
      return submitted;
    }

    let parsed: Partial<ChapterDraftPayload> = {};
    try {
      parsed = extractStructuredJson<Partial<ChapterDraftPayload>>(
        raw,
        "writer",
      );
    } catch {
      const trimmed = raw.trim();
      const titleMatch =
        /^(?:#+\s*|\*\*《|《)(?:第[0-9一二三四五六七八九十百千]+章\s*)?([^》*\n]+)(?:》\*\*|》|\*\*)?\s*\n+/.exec(
          trimmed,
        );
      if (titleMatch) {
        parsed = {
          title: titleMatch[1]!.trim(),
          content: trimmed.slice(titleMatch[0].length).trim(),
        };
      } else {
        parsed = {
          title: input.brief.chapterTarget.workingTitle,
          content: trimmed,
        };
      }
    }
    const content = parsed.content ?? raw;
    const prevStoryTime = input.brief.continuityAnchor.prevExitState?.storyTime;
    const fallbackStoryTime = targetStoryTime
      ? { ...targetStoryTime }
      : prevStoryTime
        ? {
            day: prevStoryTime.day,
            period: prevStoryTime.period ?? "夜晚",
            periodOrder: inferStoryPeriodOrder(prevStoryTime),
            label: prevStoryTime.label || `第${prevStoryTime.day}天·${prevStoryTime.period ?? "夜晚"}`,
            calendarHint: prevStoryTime.calendarHint,
          }
        : {
            day: 1,
            period: "夜晚",
            periodOrder: 6,
            label: "第1天·夜晚",
          };
    return {
      title: parsed.title ?? input.brief.chapterTarget.workingTitle,
      content,
      wordCount: content.length,
      exitAnchor: parsed.exitAnchor ?? {
        locationId:
          input.brief.stageId || input.brief.activeStageMap.currentLocationId,
        presentEntityIds:
          input.brief.beats.scenes[input.brief.beats.scenes.length - 1]
            ?.participantIds ?? [],
        ongoingAction: "章节收束",
        emotionalTone:
          input.brief.emotionTarget?.primaryEmotion ?? "悬念与余温未决",
        lastLineOrMoment: content.slice(-80),
        storyTime: fallbackStoryTime,
        unresolvedBeatHook: input.brief.continuityAnchor.targetExitHook,
      },
    };
  }


  // ==========================================================================
  // 5.5 StyleEditor (专职局部修文 Agent：消除 AI 味与局部手术刀替换)
  // ==========================================================================

  async runStyleEditor(input: {
    draft: ChapterDraftPayload;
    report: ProseQualityReport;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<StyleEditProposal> {
    if (input.report.offendingSpans.length === 0) {
      return { replacements: [], overallRationale: "无违规病灶，无需修改" };
    }

    const baseStyleSystemPrompt = [
      "你是专注于消除小说'AI味'与'描写用力过猛'的资深文学总监。你的任务是对纯代码风格扫描器检测出的具体病灶句子进行手术刀式的局部精修。",
      "【修文绝对铁律】",
      "1. 严禁整段大改或重写情节！你必须且只能针对下面给出的 offendingSpans 违规句子输出局部替换补丁。",
      "2. 按病灶分类精准施治：",
      "   - `meta_leak`（元话术泄露，如'本卷终/任务完成/注：'）：将 `revised` 设为 `\"\"`（空字符串）彻底切除！",
      "   - `modifier_overload`（多重定语堆砌/语义冲突）：执行**定语剥壳**！砍掉连串的“……的……的”，每个名词最多留 1 个核心特征，大胆使用干净的裸名词和短句，严禁换一批更华丽的形容词凑数！",
      "   - `intensifier_overload`（程度副词或日常戏动作过载）：直接删去多余的“极为/格外/无比/近乎”，把日常戏里过猛的“骤然/死死/猝然/重重/狠狠”降级为自然平实的动作动词。",
      "   - `low_dialogue`（大段纯心理旁白导致对白干瘪）：若旁白只是在重复读者已知情绪，优先删除；确需保留互动时，才改写为简洁对白，**不得为了所谓留白再机械补旧物、停顿和生理动作**。",
      "   - `word_count_overflow`（字数超标注水）：将该段冗长铺陈瘦身压缩 40% 以上，只留推进剧情的关键动作与信息。",
      "   - `decorative_number` / `jargon_overload`（装饰性工程数字或冰冷拆帧/面板播报腔）：保留影响生死抉择的关键计数，将冰冷的系统播报与机械参数改写为肉眼体感动作白描或自然鲜活的玩家口语！",
      "   - `medium_drift`（世界观媒介失真或全员口吻机器人化）：在不改变剧情事实的前提下，将该段人物台词与心理反应拉回本世界真实筹码与该角色独特脾气。",
      "   - `narrative_saturation`（叙事饱和/同义情绪反复兑现）：优先删除重复的材质、环境、生理反应和心理解释，只留一个改变画面/行动/关系的焦点；达到分镜 stopWhen 后直接收束，**严禁把一种生理套话换成另一种生理套话**。",
      "   - `exposition_dump`（**解说转潜台词 `exposition_to_subtext`**）：删掉角色替作者复盘原理、简历式介绍外号或大段说教的句子；若动作和对白已经足够，直接删除整句/整段，不再补小动作或心理解释。",
      "   - `cliche` / `pathological_number` / `preachy_narrator` / `structural_pacing`：切除高频套话、机械数字、说教总结与“窗外暮色+哲理感悟”收尾。",
      "3. **安全替换铁律（违反将被程序直接拦截）**：",
      "   - 保持原句的核心情节推进、出场角色真实姓名与关键剧情道具**绝对不变**——严禁删改、替换或用外号替代任何已出现的人物名字！",
      "   - 除 `meta_leak` 外，每条 `original` 必须截取**完整子句或整句（至少 10 个字以上，且包含完整上下文锚点与句末标点）**，严禁只截取 2~5 个字的短词或人名！",
      "   - `revised` 必须保留与原句相衔接的标点边界，确保替换后句子通顺完整、不缺字不粘连。",
      "4. 必须只输出合法 JSON，结构如下：",
      JSON.stringify(
        {
          replacements: [
            {
              original: "原违规句子片段（必须精确匹配草稿中存在的子串）",
              revised: "修润后的自然简洁表达（切除 meta_leak 时传空字符串 \"\"）",
              reason: "修改依据说明",
            },
          ],
          overallRationale: "局部修润说明",
        },
        null,
        2,
      ),
    ].join("\n");

    // P-3: Partition non-overlapping offendingSpans by paragraph and edit each target paragraph
    // in parallel with a tight +/-1 neighbor paragraph window (~400 chars) instead of sending the whole chapter.
    const paragraphs: Array<{ idx: number; start: number; end: number; text: string }> = [];
    let scanPos = 0;
    for (const rawLine of input.draft.content.split(/\n/)) {
      const start = scanPos;
      const end = start + rawLine.length;
      scanPos = end + 1;
      if (rawLine.trim().length > 0) {
        paragraphs.push({ idx: paragraphs.length, start, end, text: rawLine });
      }
    }

    const spansByParaIdx = new Map<number, ProseQualityReport["offendingSpans"]>();
    for (const span of input.report.offendingSpans.slice(0, 18)) {
      const matched =
        paragraphs.find((p) => span.start >= p.start && span.start <= p.end) ??
        paragraphs.find(
          (p) => span.originalText.length >= 4 && p.text.includes(span.originalText),
        );
      if (!matched) continue;
      const list = spansByParaIdx.get(matched.idx) ?? [];
      list.push(span);
      spansByParaIdx.set(matched.idx, list);
    }

    const targetParaEntries = Array.from(spansByParaIdx.entries())
      .sort((a, b) => a[0] - b[0])
      .slice(0, 6);

    if (targetParaEntries.length >= 2) {
      const parallelResults = await Promise.all(
        targetParaEntries.map(async ([pIdx, pSpans]) => {
          const prevPara = pIdx > 0 ? paragraphs[pIdx - 1]?.text : undefined;
          const curPara = paragraphs[pIdx]!.text;
          const nextPara =
            pIdx + 1 < paragraphs.length ? paragraphs[pIdx + 1]?.text : undefined;
          const spansText = pSpans
            .map(
              (s, i) =>
                `[病灶 ${i + 1}] 原文：“${s.originalText}” | 分类：${s.category} | 严重度：${s.severity} | 诊断：${s.diagnostic}`,
            )
            .join("\n");
          try {
            const subParsed = await this.invoker.runIsolatedStructuredJson<
              Partial<StyleEditProposal>
            >({
              role: "styleEditor",
              baseSystemPrompt: baseStyleSystemPrompt,
              systemSections: {
                role_duty:
                  "你只负责对当前这一个目标自然段做局部手术刀精修，绝不修改前后参照段！",
              },
              userPrompt: [
                `# 《${input.draft.title}》局部段落精修（第 ${pIdx + 1} 段）`,
                ...(prevPara ? ["【前一段（只读上下文参照，严禁修改）】", prevPara, ""] : []),
                "【目标待修段落（只针对此段输出 replacements）】",
                curPara,
                "",
                ...(nextPara ? ["【后一段（只读上下文参照，严禁修改）】", nextPara, ""] : []),
                "## 本段病灶清单",
                spansText,
                "",
                "请仅针对【目标待修段落】中的病灶输出局部替换补丁 JSON：",
              ].join("\n"),
              signal: input.signal,
              onStream: input.onStream,
            });
            return Array.isArray(subParsed.replacements)
              ? subParsed.replacements
              : [];
          } catch {
            return [];
          }
        }),
      );

      const mergedReplacements = parallelResults.flat();
      return {
        replacements: mergedReplacements,
        overallRationale: `段落级并行精修完成（并发处理 ${targetParaEntries.length} 个病灶段，产出 ${mergedReplacements.length} 条补丁）`,
      };
    }

    const spansList = input.report.offendingSpans
      .slice(0, 18)
      .map(
        (s, idx) =>
          `[病灶 ${idx + 1}] 原文：“${s.originalText}” | 问题分类：${s.category} | 严重度：${s.severity} | 诊断：${s.diagnostic}`,
      )
      .join("\n");

    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<StyleEditProposal>>({
      role: "styleEditor",
      baseSystemPrompt: baseStyleSystemPrompt,
      systemSections: {
        role_duty: "你只负责局部切除AI病灶与定语减负，绝不重写整章！",
      },
      userPrompt: [
        "# 当前待局部精修的小说草稿",
        `《${input.draft.title}》`,
        input.draft.content,
        "",
        "## 风格扫描器标出的病灶清单 (Offending Spans)",
        spansList,
        "",
        "请对上述病灶逐一给出局部替换方案，直接输出合法 JSON：",
      ].join("\n"),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      replacements: Array.isArray(parsed.replacements)
        ? parsed.replacements.map((r: any) => ({
            original: String(r.original || "").trim(),
            revised: String(r.revised || "").trim(),
            reason: String(r.reason || "局部消除AI味"),
          }))
        : [],
      overallRationale: parsed.overallRationale ?? "完成局部AI病灶切除",
    };
  }

  /**
   * Isolated surgical Class-A repair editor invoked by Arc Incremental Evaluation.
   * Fixes ONLY verified local physical/numeric/verbatim-repetition defects (e.g. left vs right arm,
   * floor number mismatch, verbatim duplicate catchphrase) without touching surrounding plot or names.
   */
  async runSurgicalDetailRepair(input: {
    chapterNumber: number;
    chapterTitle: string;
    chapterContent: string;
    candidates: Array<{
      quote: string;
      issueSummary: string;
      canonicalFactOrFix: string;
    }>;
    detailLocks: CanonicalDetailLock[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<StyleEditProposal> {
    if (input.candidates.length === 0) {
      return { replacements: [], overallRationale: "无 A 级局部外科修复项" };
    }

    // Extract only local paragraph windows around each candidate quote so token usage stays tiny and edits stay surgical
    const paragraphs = input.chapterContent
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
    const localWindows: string[] = [];
    for (let i = 0; i < input.candidates.length; i++) {
      const c = input.candidates[i]!;
      const pIdx = paragraphs.findIndex((p) => p.includes(c.quote));
      const matchedPara =
        pIdx >= 0
          ? paragraphs[pIdx]!
          : paragraphs.find((p) => {
              const compact = p.replace(/[\s“”"‘’'「」《》…—\-·,.，。！？；：]/g, "");
              const qCompact = c.quote.replace(/[\s“”"‘’'「」《》…—\-·,.，。！？；：]/g, "");
              return qCompact.length >= 5 && compact.includes(qCompact.slice(0, 6));
            });
      if (!matchedPara) continue;
      localWindows.push(
        `【修复工单 #${i + 1}】\n- 检出硬伤：${c.issueSummary}\n- 必须对齐的唯一标准事实/修正方向：${c.canonicalFactOrFix}\n- 原文引用：${c.quote}\n- 所在完整段落：\n${matchedPara}`,
      );
    }

    if (localWindows.length === 0) {
      return { replacements: [], overallRationale: "未定位到可安全局部替换的段落窗口" };
    }

    const locksSummary =
      input.detailLocks.length > 0
        ? input.detailLocks
            .slice(0, 20)
            .map((l) => `- [${l.subjectName} | ${l.category}] ${l.detailFact} (Ch.${l.sourceChapter})`)
            .join("\n")
        : "（无）";

    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<StyleEditProposal>>({
      role: "styleEditor",
      baseSystemPrompt: [
        "你是超长篇小说的【L1 客观局部校对师】。你的唯一任务是修正异构盲审团实锤的局部客观字面/物理错误（例如机械臂左右写反、伤位左右写反、楼层或小时数字写错），输出最小精确替换补丁。**你不承担文学润色，也不得处理口癖、情绪、节奏或剧情问题。**",
        "【绝对铁律（违反将被程序直接拦截）】",
        "1. **只改错误事实，绝不改剧情走向、人物姓名、叙述视角、情绪表达或其他无关句子！**",
        "2. 每条 `original` 必须逐字精确复制自下方『所在完整段落』，长度至少 **12 个汉字以上** 且保留完整子句与标点边界，确保在正文中唯一命中。",
        "3. 每条 `revised` 必须严格对齐『唯一标准事实』，保持原句语气与主语结构；**严禁为了交代事实而新增“这是另焊的/与某物不同/属于某角色现制”等解释性文字，严禁新增形容词、生理反应或心理说明。**",
        "4. 若某条工单需要改变事实归属、剧情因果、人物行为动机，或无法在不写编辑说明的情况下修正，请直接跳过并交由 L2/L3 处理。",
        "5. 只输出紧凑合法 JSON：",
        JSON.stringify(
          {
            replacements: [
              {
                original: "精确匹配原文的完整子句（>=12字）",
                revised: "修正后的精确子句（保持人名与标点完整）",
                reason: "对齐Ch.X确立的标准事实",
              },
            ],
            overallRationale: "局部外科修复说明",
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: [
        `章节：第 ${input.chapterNumber} 章《${input.chapterTitle}》`,
        "",
        "## 书级不可变物理钉子表（CanonicalDetailLocks）",
        locksSummary,
        "",
        "## 本章待执行 A 级外科修复工单（仅限以下局部窗口）",
        localWindows.join("\n\n"),
      ].join("\n"),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      replacements: Array.isArray(parsed.replacements)
        ? parsed.replacements
            .map((r: any) => ({
              original: String(r?.original ?? "").trim(),
              revised: String(r?.revised ?? "").trim(),
              reason: String(r?.reason ?? "A级局部物理/口癖外科修复").trim(),
            }))
            .filter((r) => r.original.length >= 6 && r.revised.length > 0)
        : [],
      overallRationale: parsed.overallRationale ?? "完成 A 级局部外科校对",
    };
  }


  /**
   * L2 localized scene repair for literary issues (trope replacement-skin, saturation,
   * flat emotional response, redundant explanation). Returns one exact scene-span replacement;
   * the host validates span boundaries and re-runs style/audit/extraction/verification.
   */
  async runLocalizedSceneRepair(input: {
    chapterNumber: number;
    chapterTitle: string;
    chapterContent: string;
    brief: ChapterBrief;
    audit: AuditReport;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<StyleEditProposal> {
    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<StyleEditProposal>>({
      role: "styleEditor",
      baseSystemPrompt: [
        "你是长篇小说的【L2 单场景文学修复编辑】。你只处理导演分镜能覆盖的一个局部场景，绝不重写整章。",
        "【修复边界】",
        "1. 根据审校违规与 scenes 分镜，先判断问题属于哪一个 `sceneIndex`。若无法可靠定位或涉及跨章因果/时间线，直接返回空 replacements。",
        "2. 输出且只输出一条替换：`original` 是该场景在原文中的**连续完整原文区间**（必须逐字精确复制，不能覆盖其他分镜，也不能超过全章 65%）；`revised` 是同一场景的修复版。",
        "3. 保留原场景的出场人物姓名、客观事实、计划状态变化、时间坐标与后续伏笔；不得新增人物、改变生死/道具归属或改变剧情结果。",
        "4. **文学修复不是换近义词**：重复生理反应、情绪解释、材质环境堆叠要敢于删除；对白已演清的内容不再补心理。执行该场景的 `descriptionPlan`，达到 `stopWhen` 立即收镜。",
        "5. 不得把编辑说明写进正文，不得出现“这是另焊的/与前文不同/标准事实”等解释性句子。保留人物独特反应，不替换成另一组通用 AI 生理套话。",
        "6. 只输出紧凑合法 JSON：",
        JSON.stringify({
          replacements: [{
            original: "目标场景的连续完整原文区间",
            revised: "保留事实与人物的场景修复文本",
            reason: "sceneIndex=X：具体修复说明",
          }],
          overallRationale: "单场景修复说明",
        }),
      ].join("\n"),
      userPrompt: JSON.stringify({
        chapterNumber: input.chapterNumber,
        chapterTitle: input.chapterTitle,
        scenes: input.brief.beats.scenes,
        auditViolations: input.audit.violations,
        originalChapterContent: input.chapterContent,
      }),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      replacements: Array.isArray(parsed.replacements)
        ? parsed.replacements
            .map((r: any) => ({
              original: String(r?.original ?? "").trim(),
              revised: String(r?.revised ?? "").trim(),
              reason: String(r?.reason ?? "L2 单场景文学修复").trim(),
            }))
            .filter(
              (r) =>
                r.original.length >= 40 &&
                r.revised.length >= 10 &&
                r.original.length <= Math.floor(input.chapterContent.length * 0.65),
            )
            .slice(0, 1)
        : [],
      overallRationale: parsed.overallRationale ?? "L2 单场景文学修复",
    };
  }


  // ==========================================================================
  // 6. Auditor (一致性与文风审校 Agent)
  // ==========================================================================

  async runAuditor(input: {
    invariantsSection: string;
    activeIndexSection?: string;
    prevChapterTail?: string;
    styleQualityReport?: ProseQualityReport;
    systemOneConsistencyAlerts?: string[];
    canonicalDetailLocks?: CanonicalDetailLock[];
    /** P-4 / S-3: dynamic thinking tier routed by System One fast-check ("medium" for clean chapters, "high" for flagged/climax chapters) */
    auditTier?: "medium" | "high";
    brief: ChapterBrief;
    draft: ChapterDraftPayload;
    participatingEntitiesSummary: string;
    auditSkillGuidance?: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<AuditReport> {
    let executionOverrides:
      | { thinkingLevel?: "off" | "low" | "medium" | "high"; modelIdOverride?: string }
      | undefined;
    if (input.auditTier === "medium") {
      const baseExec = this.invoker.runtime.resolveRoleExecution("auditor");
      const baseModelId = baseExec.model.id;
      const downgradedModelId = /-high$/i.test(baseModelId)
        ? baseModelId.replace(/-high$/i, "-medium")
        : undefined;
      executionOverrides = {
        thinkingLevel: "medium",
        ...(downgradedModelId ? { modelIdOverride: downgradedModelId } : {}),
      };
    }

    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<AuditReport>>({
      role: "auditor",
      executionOverrides,
      baseSystemPrompt: [
        "你是负责把关长篇小说逻辑连续性、叙事节奏与可读性的客观审校官。严禁凭主观好感放水，必须采用【基准 7.0 证据扣分制 + 木桶封顶律】逐项核查！",
        ...(input.auditSkillGuidance ? [input.auditSkillGuidance] : []),
        "【客观扣分与驳回硬准则（每条违规必须给出正文原文证据）】",
        "1. 元话术泄露（Blocker，直接封顶 <= 6.0 并判 MINOR_REVISION）：正文若出现任何‘本卷终 / 全书完 / 任务完成 / 请继续指引 / （注：正文…）’等非小说旁白，category='hard_law', severity='blocker'。",
        "2. 跨章跳步断层、提前写死/死人复活与物理阻隔穿帮（Blocker，-1.5）：逐项核查以下硬伤，凡中任意一条必须判 Blocker：",
        "   - **提前写死受保护角色或抢演后章高潮**：对照 `brief.protectedSurvivalEntities`，若正文违规把未来还有关键戏份的角色提前写死/写血条归零/系统回收出局/化光淘汰，判 category='continuity', severity='blocker'！",
        "   - **已死/已淘汰角色复活**：对照 ActiveIndex 中的『已死亡/已淘汰出局角色黑名单』，若已出局角色在正文再次开口说话或参战，判 category='continuity', severity='blocker'！",
        "   - **无视物理阻隔跨组瞬移合流**：对照 ActiveIndex / `brief.activeIsolatedGroups`，若存在未关闭的物理隔绝分组，正文未写出破壁/暗道/机关重开过程就让不同隔绝组人物直接同场，判 category='continuity', severity='blocker'！",
        "   - 核查正文时间流逝与 brief.continuityAnchor.targetStoryTime、prevChapterTail 是否自洽；小时级副本（如 12 小时）若误写成“十二个时辰（24 小时）”，判 category='continuity', severity='major'！",
        "   - 若本章跨越数周/数月却硬接上章当晚未完动作、违背铁律、信息差剧透、把 misdirection_framing 底牌当众戳破、或关键道具来历与已知设定明显冲突，判 category='continuity' 或 'epistemic_leak', severity='blocker'。",
        "3. 潜台词变辩论赛与 OOC（Major，-0.5）：若角色在吵架或拉扯中直接用排比句/分析腔把 brief 里的 unspokenSubtext 当面背出来（替作者剖析心理动机），或在人物出场旁白里简历式硬塞“他外号叫XXX”，判 MINOR_REVISION，category='ooc', severity='major'。",
        "4. 反套路、防重播与物种/阵营/道具/媒介一致性（Major/Blocker，-0.8~-1.5）：逐一对照 `participatingEntitiesSummary` 铁表与 ActiveIndex 核查：",
        "   - **物种/形态/阵营铁表与书级物理钉子表硬核对（Blocker）**：若正文把某角色的物种形态（如气态外星代表写成人类机械臂副官）、铁定所属阵营、门派职业、性别代词（`[男]/[女]`），或违反 `canonicalDetailLocks`（如机械臂/伤位左右写反、建筑楼层写串、倒计时/协议时限硬数字互斥、哑巴开口说话），或把前文已明确损毁/踩碎/烧毁的道具凭空复活，必须判 `category='continuity', severity='blocker'` 并打回修改！",
        "   - 若本章把 `confirmedReveals` 中已确认真相换批人重新公审复盘，或严重偏离 `<pinned_constitution>` 中的 `worldMediumAnchor`，判 MINOR_REVISION 并给出具体修改段落！",
        "5. 文风用力过猛与字数/对白失衡（Major，-0.3~-0.5）：对照 styleQualityReport，仅当同时存在严重多重定语堆砌/语义打架、或大段枯燥说教导致对白干瘪、或字数严重注水（超出上限 35% 以上）/严重缺字（低于下限 20% 以上）时判 Major 并指出具体需返工段落；若本章为潜行、雨夜、独处、追逃或氛围动作戏且动作白描紧凑无说教，严禁仅因 dialogueRatio 偏低（或角色“话少”人设）判 Major，至多记 minor 观察；且禁止在同一份报告中自相矛盾（例如一边要求增加某角色对白、一边要求删减该角色对白）。",
        "6. 判决门槛：从 7.0 起按证据扣分（亮点有原文证据最多 +0.2）。① 若存在任意 blocker/major 违规或 auditScore < 6.5，严禁判 PASS（必须判 MINOR_REVISION 或 REJECT_STRUCTURAL）；② 若 auditScore >= 6.5 且不存在任何 blocker/major 违规（仅有 minor 级观察/微调建议），**必须判 PASS**，严禁把纯 minor 建议误判为 MINOR_REVISION！",
        "7. 严格枚举约束：verdict 仅限 'PASS' | 'MINOR_REVISION' | 'REJECT_STRUCTURAL'；每个 violation.severity 必须严格为 'blocker' | 'major' | 'minor'（严禁写 high/medium/low！）；violation.category 仅限 'continuity' | 'ooc' | 'epistemic_leak' | 'hard_law' | 'foreshadowing' | 'pacing_or_cliche' | 'scale_inflation'。",
        "8. 修复范围必须与问题结构一致：每个 violation 额外输出 repairScope='objective_patch' | 'single_scene' | 'structural_replan'。措辞/禁词/标点用 objective_patch；单一连续场景内且不改变场景因果的修改用 single_scene；核心 plannedDelta 未实际发生、标题事件动作链缺环、跨场景空间或因果断裂、多场景协同改写、或必须新增大量内容才能补齐篇幅时用 structural_replan，并将 verdict 判为 REJECT_STRUCTURAL。严禁把核心交易未交付、核心伤害成因缺失等结构问题以‘局部可修’为由标成 MINOR_REVISION。仅有少量 minor 文风问题时不得要求整章重排。",
        "必须只输出如下结构的 AuditReport JSON：",
        JSON.stringify(
          {
            verdict: "PASS",
            auditScore: 7.2,
            ceilingCapApplied: "",
            summary: "基于基准7.0证据扣分制核查后的客观结论",
            violations: [
              {
                category: "continuity",
                severity: "major",
                locationHint: "精确引用原文片段或段落位置",
                description: "客观问题描述",
                fixInstruction: "具体可执行的局部修改指令",
                repairScope: "single_scene",
              },
            ],
          },
          null,
          2,
        ),
        "（无违规时 violations 输出空数组 []，ceilingCapApplied 留空字符串。）",
      ].join("\n"),
      systemSections: {
        invariants: input.invariantsSection,
        ...(input.activeIndexSection ? { active_index: input.activeIndexSection } : {}),
      },
      userPrompt: JSON.stringify(
        {
          brief: input.brief,
          prevChapterTail: input.prevChapterTail,
          styleQualityReport: input.styleQualityReport
            ? {
                aiToneScore: input.styleQualityReport.aiToneScore,
                dialogueRatio: input.styleQualityReport.dialogueRatio,
                singleSentenceParagraphRatio:
                  input.styleQualityReport.singleSentenceParagraphRatio,
                modifierStackPerThousandWords:
                  input.styleQualityReport.modifierStackPerThousandWords,
                intensifierPerThousandWords:
                  input.styleQualityReport.intensifierPerThousandWords,
                melodramaVerbPerThousandWords:
                  input.styleQualityReport.melodramaVerbPerThousandWords,
                metaLeakHits: input.styleQualityReport.metaLeakHits,
                wordCount: input.styleQualityReport.wordCount,
                wordCountOverflowRatio:
                  input.styleQualityReport.wordCountOverflowRatio,
                semanticNaturalnessScore:
                  input.styleQualityReport.semanticNaturalnessScore,
                semanticAuditorHints:
                  input.styleQualityReport.semanticAuditorHints,
                offendingSpansCount: input.styleQualityReport.offendingSpans.length,
              }
            : undefined,
          participatingEntitiesSummary: input.participatingEntitiesSummary,
          ...(input.canonicalDetailLocks?.length
            ? {
                canonicalDetailLocks: input.canonicalDetailLocks.map((l) => ({
                  subject: l.subjectName,
                  category: l.category,
                  fact: l.detailFact,
                  sourceChapter: l.sourceChapter,
                })),
              }
            : {}),
          ...(input.systemOneConsistencyAlerts?.length
            ? {
                systemOneConsistencyAlerts: input.systemOneConsistencyAlerts,
              }
            : {}),
          draft: input.draft,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const normalizeSeverity = (
      raw: unknown,
    ): "blocker" | "major" | "minor" => {
      const s = String(raw ?? "").trim().toLowerCase();
      if (s === "blocker" || s === "critical" || s === "high" || s === "severe" || s === "error") {
        return "blocker";
      }
      if (s === "major" || s === "medium" || s === "moderate" || s === "warn" || s === "warning") {
        return "major";
      }
      return "minor";
    };

    const allowedCategories = new Set([
      "continuity",
      "ooc",
      "epistemic_leak",
      "hard_law",
      "foreshadowing",
      "pacing_or_cliche",
      "scale_inflation",
    ]);

    const normalizedViolations = Array.isArray(parsed.violations)
      ? parsed.violations.map((v: any) => ({
          category: (allowedCategories.has(String(v?.category))
            ? String(v.category)
            : "continuity") as AuditReport["violations"][number]["category"],
          severity: normalizeSeverity(v?.severity),
          locationHint: String(v?.locationHint ?? "待核查段落"),
          description: String(v?.description ?? "审校检出问题"),
          fixInstruction: String(v?.fixInstruction ?? "按审校意见修订对应段落"),
          repairScope: (
            ["objective_patch", "single_scene", "structural_replan"].includes(
              String(v?.repairScope),
            )
              ? String(v.repairScope)
              : "single_scene"
          ) as AuditReport["violations"][number]["repairScope"],
        }))
      : [];

    const rawVerdict = String(parsed.verdict ?? "PASS").trim().toUpperCase();
    const hasBlockerOrMajor = normalizedViolations.some(
      (v) => v.severity === "blocker" || v.severity === "major",
    );
    const parsedScore =
      typeof parsed.auditScore === "number" && Number.isFinite(parsed.auditScore)
        ? parsed.auditScore
        : undefined;

    let verdict: AuditReport["verdict"] =
      rawVerdict === "REJECT_STRUCTURAL"
        ? "REJECT_STRUCTURAL"
        : rawVerdict === "MINOR_REVISION"
          ? "MINOR_REVISION"
          : "PASS";
    if (hasBlockerOrMajor || (parsedScore !== undefined && parsedScore < 6.5)) {
      if (verdict === "PASS") {
        verdict = "MINOR_REVISION";
      }
    } else if (
      verdict === "MINOR_REVISION" &&
      normalizedViolations.length > 0 &&
      parsedScore !== undefined &&
      parsedScore >= 6.5
    ) {
      // Bidirectional Rule 6 enforcement: 0 blockers + 0 majors + score >= 6.5 is PASS (minor notes only)
      verdict = "PASS";
    }

    // Defensive synthesis: if verdict is non-PASS but model omitted violations array, ensure revision has concrete feedback
    if (verdict !== "PASS" && normalizedViolations.length === 0) {
      normalizedViolations.push({
        category: "continuity",
        severity: verdict === "REJECT_STRUCTURAL" ? "blocker" : "major",
        locationHint: "全章",
        description: parsed.summary ?? "审校未通过，请按摘要修订",
        fixInstruction: parsed.summary ?? "逐项排查并修复审校摘要中指出的问题",
        repairScope:
          verdict === "REJECT_STRUCTURAL" ? "structural_replan" : "single_scene",
      });
    }

    return {
      verdict,
      summary: parsed.summary ?? (verdict === "PASS" ? "审校通过" : "审校未通过"),
      violations: normalizedViolations,
      auditScore:
        typeof parsed.auditScore === "number" && Number.isFinite(parsed.auditScore)
          ? Math.max(0, Math.min(10, Math.round(parsed.auditScore * 100) / 100))
          : undefined,
      ceilingCapApplied: parsed.ceilingCapApplied
        ? String(parsed.ceilingCapApplied)
        : undefined,
    };
  }
}
