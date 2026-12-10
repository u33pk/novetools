import { randomUUID } from "node:crypto";
import type { AgentOptions, AgentTool } from "@earendil-works/pi-agent-core";
import type {
  ArcPlan,
  AuditReport,
  AuthorIntentDelta,
  BlindDetectiveAuditReport,
  BlueprintRunMode,
  CanonConflictItem,
  CanonConflictReport,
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
  ConstitutionPatch,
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
  NextArcSteeringPatch,
  NarrativeObligation,
  GenesisSlotGateReport,
  GenreBeatTemplate,
  IdeationTurnRecord,
  NarrativeFramingMode,
  NarrativeKeyEventPolicy,
  ObservedStateDelta,
  OutlineRegistry,
  PlanningCanonSnapshot,
  ProseQualityReport,
  RepetitionGuardReport,
  SampleProseArtifact,
  StageLocationSpec,
  StateDeltaSpec,
  StoryTimeCoordinate,
  StyleEditProposal,
  TemporalFactRecord,
  TimeFlowMode,
  TimeHorizonSpec,
  TimelineEventRecord,
  TruthBibleRecord,
  VolumeBalanceSheet,
  VolumePlan,
  WikiPageRecord,
  WritersRoomCritiqueReport,
  WritersRoomSideCritique,
} from "../../domain/index.js";
import { extractStoryMinutes, inferStoryPeriodOrder } from "../../memory/index.js";
import {
  CONFLICT_ENGINE_IDS,
  formatCanonicalArcId,
  normalizeArcOutcomeToken,
  normalizeConflictEngineToken,
  normalizeKeyEventPolicies,
  renderArcTextureAndEngineContract,
  renderPlanningTrackLedger,
  validateArcPlanOutput,
  validateNextVolumeOutput,
  validateOutlineCardPatchOutput,
  validateOutlineCardsOutput,
  type OutlineCardPatchPayload,
} from "../../outline/index.js";
import {
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  normalizeCanonicalVitalStatus,
} from "../../storage/index.js";
import type {
  AgentRuntimeInvoker,
  RoleStreamObserver,
  ScopedAgentSession,
} from "../agent-invoker.js";
import { extractStructuredJson } from "../json-extract.js";

export class GenesisBlueprintRoles {
  constructor(private readonly invoker: AgentRuntimeInvoker) {}


  // ==========================================================================
  // 2.5 Proposal-First Genesis v2 Methods (Pitch / Layer Expander / Sample / Dry-Run)
  // ==========================================================================

  async runGenesisPitchGenerator(input: {
    seedInput: string;
    template: GenreBeatTemplate;
    creativeLiberty: CreativeLibertyLevel;
    skillCatalog?: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    pitches: GenesisPitchOption[];
    intentDelta: AuthorIntentDelta;
  }> {
    const parsed = await this.invoker.runIsolatedStructuredJson<{
      pitches?: GenesisPitchOption[];
      intentDelta?: Partial<AuthorIntentDelta>;
    }>({
      role: "ideation",
      baseSystemPrompt: [
        "你是超长篇网文/小说立项主编。作者只提供了一段灵感种子（甚至只有一句话），你需要用『全提案制』一次性产出 3 组差异化的立项提案（pitch_a / pitch_b / pitch_c），并标出 1 组最推荐（recommended: true）。",
        "【铁律】",
        "1. 作者明确给出的核心前提、人物关系、硬性禁区属于 author_given 不可侵犯约束，3 组提案都必须尊重，不得擅自抹掉。",
        "2. **必须为每组提案确立符合题材常理的全书时间总盘子 `timeHorizon`**：若作者原文指定了时间跨度（包括**小时级封闭限时副本**如 12 小时，此时 `unit: \"hours\"`, `totalValue: 12`, `estimatedTotalDays: 1`, `startCalendarLabel: \"副本开启·00:00（12小时限时）\"`）则严格采用并标 `author_given`；若未指定，必须按题材常理给出合理跨度（例如校园/现代言情通常跨越 10~18 个月或 1~3 年；传统修真跨越数百年）并附 `rationale` 供作者确认。同时，若种子包含混合媒介设定（如 VR 网游武侠、副本规则、玩家身份），必须明确把玩家生态、真实得失筹码与核心情绪回报写进提案与 `loadBearingRules`，严禁滑向纯传统古风模板。",
        `3. 在自由发挥尺度 creativeLiberty = "${input.creativeLiberty}" 下，鼓励你主动构思有反差张力的关系切入点、丰富生活圈配角牵绊、多舞台切换与情绪名场面（embellishmentHighlights）。`,
        `4. 必须紧密围绕题材节拍包「${input.template.genreLabel} (${input.template.templateId})」，确保具备鲜明情绪推进与读者追更期待。`,
        ...(input.skillCatalog
          ? [
              `5. 按需从下列题材工艺 Skill 目录中，为每组提案挑选最贴合的 0~2 个 Skill ID 填入 \`recommendedSkillIds\`（最多 1 个 structure 主结构 + 1~2 个 flavor 风味；若都不适用则填 \`[]\`，严禁臆造目录外的 ID）：`,
              input.skillCatalog,
            ]
          : []),
        "6. 只输出合法 JSON：",
        JSON.stringify(
          {
            pitches: [
              {
                pitchId: "pitch_a",
                title: "提案标题（有辨识度）",
                logline: "一句话高概念卖点",
                coreEmotionalPayoff: "读者追更的核心情绪回报（如：嘴硬克制下的破防偏爱与心跳拉扯）",
                leadDynamic: "双主角性格反差与互动化学反应",
                keyTwistOrContrast: "前30章核心反转/拉扯看点",
                timeHorizon: {
                  totalValue: 12,
                  unit: "months",
                  estimatedTotalDays: 365,
                  startCalendarLabel: "九月初·大三秋学期开学",
                  rationale: "符合校园恋爱的自然发展周期，留足相识、磨合、误会、别扭与毕业求婚的真实时间发酵空间",
                  source: "agent_proposed",
                },
                recommended: true,
                embellishmentHighlights: ["AI自由发挥亮点1（如：隐藏旧渊源）", "亮点2"],
                recommendedSkillIds: [],
                source: "agent_proposed",
              },
            ],
            intentDelta: {
              coreHooks: ["核心卖点"],
              taboos: ["反套路雷区"],
              loadBearingRules: ["支撑核心体验的规则"],
              preferenceNotes: {
                narrativePerspective: "第三人称限制视角",
                pacingPreference: "强情感拉扯与双线推进",
                romancePolicy: "双强拉扯/渐进心动",
                toneBenchmarks: ["克制细腻但不冷血"],
              },
              worldAndPlotIntents: ["故事主线方向"],
              openQuestionsForAuthor: [],
              readyToCrystallize: true,
            },
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          seedInput: input.seedInput,
          templateId: input.template.templateId,
          genreLabel: input.template.genreLabel,
          creativeLiberty: input.creativeLiberty,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const pitches = (Array.isArray(parsed.pitches) ? parsed.pitches : []).map(
      (p, idx) => ({
        pitchId: p.pitchId || `pitch_${idx + 1}`,
        title: p.title || `立项提案 ${idx + 1}`,
        logline: p.logline || input.seedInput.slice(0, 100),
        coreEmotionalPayoff: p.coreEmotionalPayoff || "强烈的情感拉扯与命运反转",
        leadDynamic: p.leadDynamic || "势均力敌、暗潮涌动",
        keyTwistOrContrast: p.keyTwistOrContrast || "立场对立下的意外护短",
        timeHorizon: p.timeHorizon
          ? {
              totalValue: Number(p.timeHorizon.totalValue) || 12,
              unit: p.timeHorizon.unit || "months",
              estimatedTotalDays:
                Number(p.timeHorizon.estimatedTotalDays) || 365,
              startCalendarLabel:
                p.timeHorizon.startCalendarLabel || "第一年·初秋",
              rationale:
                p.timeHorizon.rationale || "按题材常理规划合理时间跨度",
              source: p.timeHorizon.source ?? "agent_proposed",
            }
          : {
              totalValue: 12,
              unit: "months" as const,
              estimatedTotalDays: 365,
              startCalendarLabel: "第一年·初秋",
              rationale: "默认按跨学年/约一年情感周期规划",
              source: "template_default" as const,
            },
        recommended: idx === 0 ? p.recommended !== false : Boolean(p.recommended),
        embellishmentHighlights: Array.isArray(p.embellishmentHighlights)
          ? p.embellishmentHighlights
          : [],
        ...(Array.isArray(p.recommendedSkillIds)
          ? {
              recommendedSkillIds: p.recommendedSkillIds
                .map((s) => String(s ?? "").trim())
                .filter(Boolean),
            }
          : {}),
        source: p.source ?? "agent_proposed",
      }),
    );

    if (pitches.length > 0 && !pitches.some((p) => p.recommended)) {
      pitches[0]!.recommended = true;
    }

    const delta = parsed.intentDelta ?? {};
    return {
      pitches,
      intentDelta: {
        coreHooks: Array.isArray(delta.coreHooks) ? delta.coreHooks : [input.seedInput],
        taboos: Array.isArray(delta.taboos) ? delta.taboos : [],
        loadBearingRules: Array.isArray(delta.loadBearingRules)
          ? delta.loadBearingRules
          : [],
        preferenceNotes: delta.preferenceNotes ?? {},
        worldAndPlotIntents: Array.isArray(delta.worldAndPlotIntents)
          ? delta.worldAndPlotIntents
          : [input.seedInput],
        openQuestionsForAuthor: [],
        readyToCrystallize: true,
      },
    };
  }


  async runBlueprintLayerExpander(input: {
    mode: BlueprintRunMode;
    baseChapter: number;
    seedInput: string;
    selectedPitch: GenesisPitchOption;
    template: GenreBeatTemplate;
    creativeLiberty: CreativeLibertyLevel;
    intentDelta: AuthorIntentDelta;
    dialogueHistory: IdeationTurnRecord[];
    existingConstitution?: ConstitutionRecord;
    existingFacets: FacetDefinition[];
    truthBible?: TruthBibleRecord;
    skillGuidance?: string;
    slotRepairFeedback?: string[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<CrystallizedBlueprintDraft> {
    const effectiveFromChapter =
      input.mode === "genesis" ? 0 : input.baseChapter + 1;

    // Two-turn bounded multi-turn session (prefix append-only for full Prompt Cache hits):
    // Turn 1: L0/L1/L2 (authorProfile, constitution, facetRegistry, seedEntities, seedFacts)
    // Turn 2: L3/L4 macro & near-term arcs (bookRoadmap, volumePlans, arcPlans, seedForeshadowing) grounded on Turn 1 real IDs
    const session = this.invoker.createScopedSession({
      role: "crystallizer",
      baseSystemPrompt: [
        "你是超长篇小说六层蓝图建筑师（Blueprint Layer Expander）。本次立项拆分为【两轮协作】：",
        "- 第 1 轮只输出世界底座、铁律、角色生态、舞台目录、FacetRegistry、keyEventPolicies 与种子实体/事实（不输出 Roadmap/Volume/Arc）；",
        "- 第 2 轮基于第 1 轮已确定的真实实体 ID、舞台 ID 与 Facet 枚举，输出全书 bookRoadmap、第 1 卷 volumePlans、前两幕 arcPlans 与 seedForeshadowing。",
        "【硬性门禁要求 —— 缺少任何一项都会被打回重填！】",
        "1. L0 ReaderContract：必须有 logline、coreEmotionalPayoff、highlightScenes、worldMediumAnchor（用 1~2 句话钉死世界客观媒介、失败/死亡真实后果与群像生态分化原则，严禁把特定性格/报秒算CD写成全员模板）、namingCulture（贴合世界媒介的命名文化）、**diegeticGrammar（世界内生语法：`nativeConflictVehicles` 列出 3~6 类属于本世界的正统冲突/博弈/奇观载体，`anachronismBlacklist` 列出 2~4 类严禁乱入本世界的跨界/现代串味语域如现代金融信贷联保套利、工商批号留样、赛博工程节点接口等，`nativeBreakthroughPath` 写明本世界正统突破/破局路径）**、tabooDirectivePairs（每条 taboo 配正面替代写法）。",
        "2. L1 三层立体角色生态（>= 6 名具名角色，拒绝冷面圣人主角）：authorProfile.characterCards 至少包含 4~6 名核心/高光角色并提供完整 gender ('male'|'female')、isSpotlight、可选 diegeticNicknamePlan、want / fear / misbelief、hardBoundary / habitualDefense / evolvingMisbelief / stakes / voiceSample！同时在 seedEntities 中注册至少 3 名常驻配角（均须注明 gender，lifecycle='active', firstSeenChapter=0, lastSeenChapter=0）与主要势力实体（type='faction'）。若作者要求大群像（如 20 人以上），本步先建核心 6~8 名人物 + 势力实体，其余角色由后续批量扩员器自动补齐。",
        "3. L2 多维物理舞台（>= 6 个不同场景）：seedEntities 中 type='location' 至少 6 个空间显著不同的地点，且 authorProfile.stageCatalog 至少 6 个，每项有 >=2 个非重复 sensoryDetails 与 dramaticAffordance。若作者要求发现锁，discoveryPredicates 必须是结构化 StatePredicateAssertion 数组（subjectId/predicate='knows'/objectEntityId/op='exists'/label），开局已知普通舞台留空；connections 必须使用 {toStageId,minTravelMinutes} 双向可达边。若作者显式要求关键事件，authorProfile.keyEventPolicies 必须逐项保留 eventKey、allowedChapterRanges、maxOccurrences、requiredConflictTypes、requiredSceneFunctions 与 requiredDeltaTarget。",
        "4. 文风与意象严格隔离：authorProfile.styleDna（以及 constitution.styleGuide）中绝不允许出现任何具体道具或环境意象词，只能写句法、叙述距离、对白比例与潜台词法则；具体意象登记到 authorProfile.motifBudget（至少 3 项）。",
        `5. L3/L4 节拍包、时间总盘子与 StateDelta 预算：绑定模板 "${input.template.templateId}"，确立 authorProfile.timeHorizon（含 totalValue/unit/estimatedTotalDays/startCalendarLabel/rationale），并在 volumePlans 与每个 arcPlan 中分配连续的 timeSpanBudget（跨幕日历必须与天数严格连续）。在 seedFacts 中钉死主角与核心配角的初始阶位/位置锚点（如 custom_facet:<facetKey>）。`,
        "6. 全书宏观灯塔 + 第 1 卷前两幕（远粗近细 + 玩法轮换）：authorProfile.targetTotalChapters 精确填写目标总章数；bookRoadmap.phases 覆盖 1..targetTotalChapters 的 4~8 个阶段（每阶段带 estimatedChapterSpan/thematicGoal/scaleLimitNote/milestoneDeltas）；volumePlans 规划第 1 卷（总章数>=120时首卷 45~80 章）并填写 `primaryConflictEngine`；arcPlans 规划第 1 卷前两幕（每幕 6~10 章，绝不超过 12 章），**每幕必填 `conflictEngine`（取自 `[investigation | survival_escape | trial_competition | negotiation_politics | infiltration_heist | defense_escort | expedition_discovery | direct_confrontation | relational_dilemma]`，且前两幕严禁使用相同 `conflictEngine`！）与 `protagonistOutcome`（`decisive_win | costly_advance | partial_setback | strategic_retreat`）**，配备 timeSpanBudget、requiredDeltas（条数>=本幕章数，>=60% 为 irreversible 或 info_shift）、entryPredicates/exitPredicates、逐章 emotionCurve（intensity 1..5 波浪起伏，每幕至少 1 个峰值>=4）、stageRotation（allowedStageIds 覆盖多个已解锁舞台）。所有冲突载体必须严格服从第 1 轮确立的 `diegeticGrammar`。",
        "6.1 承重语义结构：knowledge/relationship/belief 的 milestoneDeltas 与 requiredDeltas 带稳定 trackKey/toStateKey；知识阶段用 unknown/aware/suspected/believed/confirmed/refuted，相遇历史用 facetKey=acquaintance（unmet/acquainted/identified），动态信任用 facetKey=trust 且 objectId=关系另一方。",
        `7. 自由发挥与溯源标记：creativeLiberty = "${input.creativeLiberty}"。JSON 字符串内引用请用中文弯引号“”，严禁未转义英文双引号；必须输出单行紧凑无缩进 JSON，每条描述保持凝练（12~35字）。`,
        input.skillGuidance ? `\n${input.skillGuidance}` : "",
        input.slotRepairFeedback?.length
          ? `\n【上一轮槽位门禁未通过项（本轮必须全部修复！）】\n${input.slotRepairFeedback.map((s) => `- ${s}`).join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
      onStream: input.onStream,
    });

    const turn1 = await session.turnStructuredJson<
      Pick<
        Partial<CrystallizedBlueprintDraft>,
        "authorProfile" | "constitution" | "facetRegistry" | "seedEntities" | "seedFacts"
      >
    >({
      userPrompt: [
        "【第 1 轮：生成 L0/L1/L2 世界观、铁律、角色、舞台、FacetRegistry、keyEventPolicies 与种子实体/事实】",
        "只输出包含 { effectiveFromChapter, authorProfile, constitution, facetRegistry, seedEntities, seedFacts } 的单行紧凑合法 JSON（不要输出 bookRoadmap/volumePlans/arcPlans/seedForeshadowing/seedWikiPages）。",
        "字段参考结构：",
        JSON.stringify({
          effectiveFromChapter,
          authorProfile: {
            coreHooks: ["卖点1"],
            taboos: ["雷区1"],
            narrativePerspective: "第三人称限制视角",
            pacingPreference: "强节拍推进",
            romancePolicy: "双线独立成长",
            toneBenchmarks: ["克制沉稳"],
            targetTotalChapters: 300,
            targetChapterWords: { min: 2500, max: 3500 },
            updatedAtChapter: effectiveFromChapter,
            templateId: input.template.templateId,
            narrativeFocus:
              input.template.templateId === "solo_progression_v1"
                ? "single_protagonist"
                : input.template.templateId === "romance_v1"
                  ? "dual_lead"
                  : "ensemble",
            timeHorizon: input.selectedPitch.timeHorizon ?? {
              totalValue: 12,
              unit: "months",
              estimatedTotalDays: 365,
              startCalendarLabel: "第一年·初秋",
              rationale: "按题材常理规划合理时间跨度",
              source: "agent_proposed",
            },
            readerContract: {
              logline: "一句话卖点",
              coreEmotionalPayoff: "读者核心情绪兑现",
              worldMediumAnchor: "客观媒介与真实得失筹码",
              namingCulture: "贴合世界观媒介的命名文化",
              diegeticGrammar: {
                nativeConflictVehicles: [
                  "本世界正统冲突与博弈载体1（紧扣世界观本身，拒绝现代金融/审计/赛博跨界套壳）",
                  "本世界正统冲突与博弈载体2",
                  "本世界正统冲突与博弈载体3",
                ],
                anachronismBlacklist: [
                  "严禁乱入本世界的跨界/现代化串味语域1（如古风修真禁现代金融联保赔付/配额合同套利）",
                  "严禁乱入本世界的跨界/现代化串味语域2（如古风修真禁现代工商质检批号留样/赛博节点接口协议）",
                ],
                nativeBreakthroughPath: "本世界正统成长突破与高潮破局路径",
                source: "agent_proposed",
              },
              highlightScenes: ["名场面1", "名场面2"],
              toneBenchmarks: ["参考质感"],
              tabooDirectivePairs: [
                {
                  taboo: "禁止降智误会",
                  positiveDirective: "用真实立场冲突与信息差制造两难",
                  source: "agent_proposed",
                },
              ],
              source: "agent_proposed",
            },
            styleDna: {
              narrativeDistance: "紧贴主角主观体感",
              dialogueRatioRange: [0.35, 0.5],
              sentenceRhythm: "动作短句与克制留白交替",
              sensoryPriority: ["声音温度", "距离与呼吸"],
              subtextRule: "用行动与停顿暴露真实立场",
              source: "agent_proposed",
            },
            characterCards: [
              {
                entityId: "char_lead_a",
                name: "角色A",
                gender: "male",
                isSpotlight: true,
                roleType: "protagonist",
                want: "表面欲望",
                fear: "深层恐惧",
                misbelief: "开篇误区",
                hardBoundary: "底线",
                habitualDefense: "高压惯性防御",
                evolvingMisbelief: "可演化误区",
                stakes: "真实代价",
                voiceSample: "一句有辨识度的台词样本",
                source: "author_given",
              },
            ],
            relationshipGraph: [
              {
                id: "rel_1",
                fromEntityId: "char_lead_a",
                toEntityId: "char_lead_b",
                relationLabel: "初识试探",
                entryState: "unmet",
                volumeExitTarget: "trusted_ally",
                coreTension: "核心纠葛",
                source: "agent_proposed",
              },
            ],
            stageCatalog: [
              {
                entityId: "loc_1",
                name: "起始舞台",
                category: "public",
                sensoryDetails: ["细节1", "细节2"],
                dramaticAffordance: "可承载日常交集与试探",
                connections: [{ toStageId: "loc_2", minTravelMinutes: 30 }],
              },
            ],
            motifBudget: [
              {
                label: "具体意象1",
                maxAppearancesPer30Chapters: 3,
                cooldownChapters: 6,
                alternativePool: ["替代1", "替代2"],
              },
            ],
            detailBank: ["生活细节1", "行业细节2"],
            narrativeSpine: {
              templateId: input.template.templateId,
              mainThreadSummary: "主线概览",
              relationshipThreadSummary: "情感线推进路径",
              mysteryThreadSummary: "悬念暗线",
              spineBeats: input.template.beats.slice(0, 6).map((b) => ({
                beatId: b.beatId,
                name: b.name,
                relativeWindow: b.relativeWindow,
                targetSummary: b.narrativePurpose,
              })),
            },
            keyEventPolicies: [],
          },
          constitution: {
            worldLaws: ["底层法则"],
            scaleAnchors: ["尺度天花板"],
            protagonistCore: ["主角底线"],
            styleGuide: ["文风原则（不含具体意象名词）"],
            taboos: ["雷区"],
            updatedAtChapter: effectiveFromChapter,
          },
          facetRegistry: [],
          seedEntities: [
            {
              id: "char_lead_a",
              type: "character",
              canonicalName: "主角名",
              aliases: [],
              gender: "male",
              tier: "protagonist",
              lifecycle: "active",
              firstSeenChapter: effectiveFromChapter,
              lastSeenChapter: effectiveFromChapter,
              briefCard: "核心主角定位",
            },
          ],
          seedFacts: [],
        }),
        "",
        "输入上下文：",
        JSON.stringify({
          mode: input.mode,
          effectiveFromChapter,
          seedInput: input.seedInput,
          selectedPitch: input.selectedPitch,
          template: {
            templateId: input.template.templateId,
            genreLabel: input.template.genreLabel,
            beats: input.template.beats,
            requiredFacetSeeds: input.template.requiredFacetSeeds,
          },
          intentDelta: input.intentDelta,
          dialogueHistory: input.dialogueHistory,
          existingConstitution: input.existingConstitution,
          existingFacets: input.existingFacets,
          ...(input.truthBible
            ? {
                truthBible: input.truthBible,
                instructionForTruthBible:
                  "严格落实 truthBible 的 coreRuleExploits 与 sides，核心人物优先取自 castRoleSlots 前 6~8 个主槽位。",
              }
            : {}),
        }),
      ].join("\n"),
      validate: (raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          return { ok: false, errors: ["顶层必须是 JSON 对象"] };
        }
        const obj = raw as Record<string, unknown>;
        const errs: string[] = [];
        if (!obj.authorProfile || typeof obj.authorProfile !== "object") {
          errs.push("缺少 authorProfile 对象");
        }
        if (!obj.constitution || typeof obj.constitution !== "object") {
          errs.push("缺少 constitution 对象");
        }
        if (!Array.isArray(obj.seedEntities) || obj.seedEntities.length === 0) {
          errs.push("seedEntities 必须为非空数组");
        }
        return errs.length > 0
          ? { ok: false, errors: errs }
          : {
              ok: true,
              value: obj as Pick<
                Partial<CrystallizedBlueprintDraft>,
                "authorProfile" | "constitution" | "facetRegistry" | "seedEntities" | "seedFacts"
              >,
            };
      },
      signal: input.signal,
    });

    const turn1CharIds = Array.from(
      new Set([
        ...(turn1.authorProfile?.characterCards ?? []).map((c) => c.entityId),
        ...(turn1.seedEntities ?? [])
          .filter((e) => e.type === "character")
          .map((e) => e.id),
      ]),
    );
    const turn1OpenStageIds = (turn1.authorProfile?.stageCatalog ?? [])
      .filter((s) => !(s.discoveryPredicates?.length))
      .map((s) => s.entityId);
    const turn1RestrictedStageIds = (turn1.authorProfile?.stageCatalog ?? [])
      .filter((s) => (s.discoveryPredicates?.length ?? 0) > 0)
      .map((s) => s.entityId);
    const normalizeRawFacet = (raw: unknown): FacetDefinition | null => {
      if (!raw || typeof raw !== "object") return null;
      const f = raw as Record<string, unknown>;
      const facetKey = String(f.facetKey ?? f.key ?? "").trim();
      if (!facetKey) return null;
      const rawOrdered =
        (Array.isArray(f.orderedValues) ? f.orderedValues : undefined) ??
        (Array.isArray(f.values) ? f.values : undefined) ??
        (Array.isArray(f.enumValues) ? f.enumValues : undefined) ??
        (Array.isArray(f.levels) ? f.levels : undefined);
      const orderedValues = rawOrdered
        ?.map((v) => String(v ?? "").trim())
        .filter(Boolean);
      const rawType = String(f.valueType ?? "").trim().toLowerCase();
      const valueType: FacetDefinition["valueType"] =
        rawType === "ordered_enum" ||
        (rawType === "enum" && (f.ordered === true || (orderedValues?.length ?? 0) > 0))
          ? "ordered_enum"
          : rawType === "number_range" || rawType === "string" || rawType === "json_object"
            ? (rawType as FacetDefinition["valueType"])
            : (orderedValues?.length ?? 0) > 0
              ? "ordered_enum"
              : "string";
      const stepRules = (f.stepRules && typeof f.stepRules === "object"
        ? (f.stepRules as Record<string, unknown>)
        : undefined);
      const existingTransition = (f.transitionRule && typeof f.transitionRule === "object"
        ? (f.transitionRule as Record<string, unknown>)
        : undefined);
      const existingGov = (f.scaleGovernance && typeof f.scaleGovernance === "object"
        ? (f.scaleGovernance as Record<string, unknown>)
        : undefined);
      const pickNum = (...vals: unknown[]): number | undefined => {
        for (const v of vals) {
          if (typeof v === "number" && Number.isFinite(v)) return v;
        }
        return undefined;
      };
      const resolvedMaxStepJump = pickNum(
        existingTransition?.maxStepJump,
        existingGov?.maxDeltaPerArc,
        stepRules?.maxStepJump,
        f.maxStepJump,
        f.maxDeltaPerArc,
      );
      const resolvedMinChapters = pickNum(
        existingGov?.minChaptersPerStep,
        stepRules?.minChaptersPerStep,
        f.minChaptersPerStep,
      );
      const resolvedRequireCausal =
        typeof existingTransition?.requireCausalEvent === "boolean"
          ? existingTransition.requireCausalEvent
          : typeof stepRules?.requireCausalEvent === "boolean"
            ? stepRules.requireCausalEvent
            : typeof f.requireCausalEvent === "boolean"
              ? f.requireCausalEvent
              : undefined;
      const transitionRule =
        existingTransition ||
        resolvedMaxStepJump !== undefined ||
        resolvedRequireCausal !== undefined
          ? {
              ...(existingTransition ?? {}),
              ...(resolvedMaxStepJump !== undefined
                ? { maxStepJump: resolvedMaxStepJump }
                : {}),
              ...(resolvedRequireCausal !== undefined
                ? { requireCausalEvent: resolvedRequireCausal }
                : {}),
            }
          : undefined;
      const scaleGovernance =
        existingGov ||
        stepRules ||
        resolvedMaxStepJump !== undefined ||
        resolvedMinChapters !== undefined ||
        f.volumeCaps !== undefined ||
        f.globalCeiling !== undefined
          ? {
              ...(existingGov ?? {}),
              ...(existingGov?.maxDeltaPerArc === undefined &&
              resolvedMaxStepJump !== undefined
                ? { maxDeltaPerArc: resolvedMaxStepJump }
                : {}),
              ...(existingGov?.minChaptersPerStep === undefined &&
              resolvedMinChapters !== undefined
                ? { minChaptersPerStep: resolvedMinChapters }
                : {}),
              ...(existingGov?.volumeCaps === undefined &&
              f.volumeCaps &&
              typeof f.volumeCaps === "object" &&
              !Array.isArray(f.volumeCaps)
                ? { volumeCaps: f.volumeCaps as Record<number, string | number> }
                : {}),
              ...(existingGov?.globalCeiling === undefined &&
              (typeof f.globalCeiling === "string" || typeof f.globalCeiling === "number")
                ? { globalCeiling: f.globalCeiling }
                : existingGov?.globalCeiling === undefined && orderedValues?.length
                  ? { globalCeiling: orderedValues[orderedValues.length - 1] }
                  : {}),
            }
          : undefined;
      return {
        ...(f as unknown as FacetDefinition),
        facetKey,
        label: String(f.label ?? f.description ?? facetKey).trim(),
        targetEntityTypes: Array.isArray(f.targetEntityTypes)
          ? (f.targetEntityTypes as FacetDefinition["targetEntityTypes"])
          : f.entityType
            ? [String(f.entityType) as FacetDefinition["targetEntityTypes"][number]]
            : ["character"],
        valueType,
        ...(orderedValues?.length ? { orderedValues } : {}),
        cardinality: f.cardinality === "multi" ? "multi" : "single",
        ...(transitionRule ? { transitionRule } : {}),
        ...(scaleGovernance ? { scaleGovernance } : {}),
      };
    };

    const normalizedTurn1Facets = (Array.isArray(turn1.facetRegistry) ? turn1.facetRegistry : [])
      .map(normalizeRawFacet)
      .filter((f): f is FacetDefinition => Boolean(f));
    const turn1Facets = [
      ...input.template.requiredFacetSeeds,
      ...normalizedTurn1Facets,
    ].map((f) => ({
      facetKey: f.facetKey,
      valueType: f.valueType,
      ...(f.orderedValues?.length ? { orderedValues: f.orderedValues } : {}),
    }));

    const turn2 = await session.turnStructuredJson<
      Pick<
        Partial<CrystallizedBlueprintDraft>,
        "bookRoadmap" | "volumePlans" | "arcPlans" | "seedForeshadowing"
      >
    >({
      userPrompt: [
        "【第 2 轮：基于第 1 轮已确立的真实实体/舞台/Facet，生成全书宏观路线图、第 1 卷、前两幕与初始伏笔】",
        "所有 subjectId/objectId 必须严格使用第 1 轮的真实 entityId；arcPlans[].stageRotation.allowedStageIds 必须使用第 1 轮的 stageId（首幕优先包含已解锁普通舞台）；facet 类型 Delta 的 toState/fromState 必须严格取自 orderedValues 枚举。",
        "只输出包含 { bookRoadmap, volumePlans, arcPlans, seedForeshadowing } 的单行紧凑合法 JSON（不要重复输出第 1 轮的 authorProfile/constitution/seedEntities）。",
        "第 1 轮已确认的权威 ID 汇总：",
        JSON.stringify({
          targetTotalChapters: turn1.authorProfile?.targetTotalChapters ?? 300,
          timeHorizon: turn1.authorProfile?.timeHorizon,
          characterIds: turn1CharIds,
          openStageIds: turn1OpenStageIds,
          restrictedStageIds: turn1RestrictedStageIds,
          facets: turn1Facets,
          keyEventPolicies: normalizeKeyEventPolicies(
            turn1.authorProfile?.keyEventPolicies,
          ),
        }),
        "字段参考结构：",
        JSON.stringify({
          bookRoadmap: {
            coreTheme: "全书核心母题",
            endgameVision: "终局愿景",
            majorMysteries: ["终极悬念1"],
            phases: [
              {
                phaseIndex: 1,
                title: "第一阶段",
                estimatedChapterSpan: [1, 50],
                estimatedTimeSpanDays: 365,
                thematicGoal: "阶段目标",
                scaleLimitNote: "本阶段尺度上限",
                milestoneDeltas: [
                  {
                    id: "m_p1_1",
                    dimension: "facet",
                    facetKey: turn1Facets[0]?.facetKey ?? "power_tier",
                    subjectId: turn1CharIds[0] ?? "char_lead_a",
                    fromState: turn1Facets[0]?.orderedValues?.[0] ?? "初始",
                    toState: turn1Facets[0]?.orderedValues?.[1] ?? "进阶",
                    irreversibility: "irreversible",
                    costOrTrigger: "触发突破的核心事件与代价",
                    trackKey: turn1Facets[0]?.facetKey ?? "power_tier",
                    source: "agent_proposed",
                  },
                ],
              },
            ],
            templateId: input.template.templateId,
          },
          volumePlans: [
            {
              volumeNumber: 1,
              title: "第一卷 卷名",
              chapterRange: [1, 48],
              coreConflict: "第一卷核心矛盾",
              climaxTarget: "第一卷高潮",
              primaryConflictEngine: "expedition_discovery",
              facetCaps: {},
              effectiveFromChapter,
              revisionVersion: 1,
              timeSpanBudget: {
                expectedStartDay: 1,
                expectedEndDay: 365,
                startCalendarLabel: "第一年·春",
                endCalendarLabel: "第二年·春",
                startCalendarMonth: 3,
                endCalendarMonth: 3,
                rationale: "第1卷时间跨度预算",
              },
              milestoneDeltas: [],
            },
          ],
          arcPlans: [
            {
              arcId: "arc_v1_01",
              volumeNumber: 1,
              title: "第一幕 幕名",
              chapterRange: [1, 8],
              coreProblem: "本幕核心变化问题",
              conflictEngine: "survival_escape",
              protagonistOutcome: "costly_advance",
              expectedPayoffForeshadowingIds: [],
              expectedPlantForeshadowingTitles: ["开篇伏笔"],
              exitGoal: "出幕目标",
              effectiveFromChapter,
              revisionVersion: 1,
              timeSpanBudget: {
                expectedStartDay: 1,
                expectedEndDay: 45,
                startCalendarLabel: "第一年·三月",
                endCalendarLabel: "第一年·四月",
                startCalendarMonth: 3,
                endCalendarMonth: 4,
                rationale: "首幕时间预算",
              },
              requiredDeltas: [],
              emotionCurve: [
                { chapterNumber: 1, primaryEmotion: "试探入局", intensity: 2, readerPayoff: "确立开篇冲突" },
              ],
              stageRotation: {
                allowedStageIds: turn1OpenStageIds.slice(0, 4),
                maxConsecutiveSameStage: 2,
              },
              maxChaptersLimit: 12,
            },
          ],
          seedForeshadowing: [],
        }),
      ].join("\n"),
      validate: (raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          return { ok: false, errors: ["顶层必须是 JSON 对象"] };
        }
        const obj = raw as Record<string, unknown>;
        const errs: string[] = [];
        if (!obj.bookRoadmap || typeof obj.bookRoadmap !== "object") {
          errs.push("缺少 bookRoadmap 对象");
        }
        if (!Array.isArray(obj.volumePlans) || obj.volumePlans.length === 0) {
          errs.push("volumePlans 必须为非空数组");
        } else {
          for (let i = 0; i < obj.volumePlans.length; i++) {
            const v = obj.volumePlans[i] as Record<string, unknown> | null;
            const cr = v?.chapterRange;
            if (
              !Array.isArray(cr) ||
              cr.length !== 2 ||
              !Number.isInteger(cr[0]) ||
              !Number.isInteger(cr[1]) ||
              cr[0] < 1 ||
              cr[1] < cr[0]
            ) {
              errs.push(`volumePlans[${i}].chapterRange 必须为合法 [start, end] 正整数数组（如 [1, 48]）`);
            }
          }
        }
        if (!Array.isArray(obj.arcPlans) || obj.arcPlans.length === 0) {
          errs.push("arcPlans 必须为非空数组");
        } else {
          for (let i = 0; i < obj.arcPlans.length; i++) {
            const a = obj.arcPlans[i] as Record<string, unknown> | null;
            const cr = a?.chapterRange;
            if (
              !Array.isArray(cr) ||
              cr.length !== 2 ||
              !Number.isInteger(cr[0]) ||
              !Number.isInteger(cr[1]) ||
              cr[0] < 1 ||
              cr[1] < cr[0]
            ) {
              errs.push(`arcPlans[${i}].chapterRange 必须为合法 [start, end] 正整数数组（如 [1, 8]）`);
            }
          }
        }
        return errs.length > 0
          ? { ok: false, errors: errs }
          : {
              ok: true,
              value: obj as Pick<
                Partial<CrystallizedBlueprintDraft>,
                "bookRoadmap" | "volumePlans" | "arcPlans" | "seedForeshadowing"
              >,
            };
      },
      signal: input.signal,
    });

    const draft: Partial<CrystallizedBlueprintDraft> = {
      effectiveFromChapter,
      ...turn1,
      ...turn2,
    };

    // Ensure template required facets are always merged into facetRegistry (with alias normalization)
    const rawFacets = Array.isArray(draft.facetRegistry) ? draft.facetRegistry : [];
    const facetMap = new Map<string, FacetDefinition>();
    for (const f of input.template.requiredFacetSeeds) {
      facetMap.set(f.facetKey, f);
    }
    for (const rawF of rawFacets) {
      const f = normalizeRawFacet(rawF);
      if (f?.facetKey) {
        facetMap.set(f.facetKey, f);
      }
    }

    return {
      effectiveFromChapter,
      authorProfile: {
        coreHooks: draft.authorProfile?.coreHooks ?? input.intentDelta.coreHooks,
        taboos: draft.authorProfile?.taboos ?? input.intentDelta.taboos,
        narrativePerspective:
          draft.authorProfile?.narrativePerspective ?? "第三人称限制视角",
        pacingPreference:
          draft.authorProfile?.pacingPreference ?? "高情感张力与强节拍推进",
        romancePolicy:
          draft.authorProfile?.romancePolicy ?? input.selectedPitch.leadDynamic,
        toneBenchmarks:
          draft.authorProfile?.toneBenchmarks ?? [input.selectedPitch.coreEmotionalPayoff],
        targetTotalChapters: draft.authorProfile?.targetTotalChapters ?? 1000,
        targetChapterWords: draft.authorProfile?.targetChapterWords ?? {
          min: 2500,
          max: 3500,
        },
        updatedAtChapter: effectiveFromChapter,
        templateId: draft.authorProfile?.templateId ?? input.template.templateId,
        narrativeFocus:
          draft.authorProfile?.narrativeFocus ??
          (input.template.templateId === "solo_progression_v1"
            ? "single_protagonist"
            : input.template.templateId === "romance_v1"
              ? "dual_lead"
              : "ensemble"),
        stagePolicy:
          draft.authorProfile?.stagePolicy ??
          input.template.structuralRules.stagePolicy,
        timeHorizon:
          draft.authorProfile?.timeHorizon ??
          input.selectedPitch.timeHorizon ?? {
            totalValue: 12,
            unit: "months",
            estimatedTotalDays: 365,
            startCalendarLabel: "第一年·初秋",
            rationale: "默认全书时间跨度",
            source: "template_default",
          },
        readerContract: draft.authorProfile?.readerContract,
        styleDna: draft.authorProfile?.styleDna,
        characterCards: draft.authorProfile?.characterCards,
        relationshipGraph: draft.authorProfile?.relationshipGraph,
        stageCatalog: draft.authorProfile?.stageCatalog,
        keyEventPolicies: normalizeKeyEventPolicies(
          draft.authorProfile?.keyEventPolicies,
        ),
        motifBudget: draft.authorProfile?.motifBudget,
        detailBank: draft.authorProfile?.detailBank,
        narrativeSpine: draft.authorProfile?.narrativeSpine,
      },
      constitution: {
        worldLaws: draft.constitution?.worldLaws ?? input.intentDelta.loadBearingRules,
        scaleAnchors: draft.constitution?.scaleAnchors ?? ["严禁数值与设定无序膨胀"],
        protagonistCore: draft.constitution?.protagonistCore ?? [],
        styleGuide: draft.constitution?.styleGuide ?? [],
        taboos: draft.constitution?.taboos ?? input.intentDelta.taboos,
        ...(draft.constitution?.timedRules?.length || input.truthBible?.timedRules?.length
          ? {
              timedRules: [
                ...(draft.constitution?.timedRules ?? []),
                ...(input.truthBible?.timedRules ?? []).filter(
                  (tr) =>
                    !(draft.constitution?.timedRules ?? []).some(
                      (existing) => existing.id === tr.id,
                    ),
                ),
              ],
            }
          : {}),
        updatedAtChapter: effectiveFromChapter,
      },
      facetRegistry: Array.from(facetMap.values()),
      bookRoadmap: {
        coreTheme: draft.bookRoadmap?.coreTheme ?? input.selectedPitch.title,
        endgameVision: draft.bookRoadmap?.endgameVision ?? input.selectedPitch.coreEmotionalPayoff,
        majorMysteries: draft.bookRoadmap?.majorMysteries ?? [],
        phases: draft.bookRoadmap?.phases ?? [],
        updatedAtChapter: effectiveFromChapter,
        templateId: input.template.templateId,
        timeHorizon:
          draft.bookRoadmap?.timeHorizon ??
          draft.authorProfile?.timeHorizon ??
          input.selectedPitch.timeHorizon,
        narrativeSpine:
          draft.bookRoadmap?.narrativeSpine ?? draft.authorProfile?.narrativeSpine,
        ...(input.truthBible ? { truthBible: input.truthBible } : {}),
      },
      volumePlans: Array.isArray(draft.volumePlans)
        ? draft.volumePlans.map((v) => {
            const normPrimary = normalizeConflictEngineToken(v.primaryConflictEngine);
            return {
              ...v,
              ...(normPrimary ? { primaryConflictEngine: normPrimary } : {}),
            };
          })
        : [],
      arcPlans: Array.isArray(draft.arcPlans)
        ? draft.arcPlans.map((a, idx) => {
            const normEng = normalizeConflictEngineToken(a.conflictEngine);
            const normOut = normalizeArcOutcomeToken(a.protagonistOutcome);
            return {
              ...a,
              ...(normEng ? { conflictEngine: normEng } : {}),
              ...(normOut ? { protagonistOutcome: normOut } : {}),
              timeSpanBudget: a.timeSpanBudget ?? {
                expectedStartDay: idx * 30 + 1,
                expectedEndDay: (idx + 1) * 30,
                startCalendarLabel: `第${idx + 1}阶段初`,
                endCalendarLabel: `第${idx + 1}阶段末`,
              },
            };
          })
        : [],
      seedEntities: (() => {
        const stampGenderPrefix = (
          briefCard: string,
          gender?: EntityRecord["gender"],
        ): string => {
          const stripped = (briefCard ?? "")
            .trim()
            .replace(/^(?:\[(?:男|女)\]\s*)+/, "");
          if (gender === "male") return `[男] ${stripped}`;
          if (gender === "female") return `[女] ${stripped}`;
          return (briefCard ?? "").trim();
        };
        const map = new Map<string, EntityRecord>();
        for (const e of Array.isArray(draft.seedEntities) ? draft.seedEntities : []) {
          if (!e?.id) continue;
          const cardBrief = e.briefCard ?? e.canonicalName;
          map.set(e.id, {
            ...e,
            aliases: Array.isArray(e.aliases) ? e.aliases : [],
            firstSeenChapter: e.firstSeenChapter ?? effectiveFromChapter,
            lastSeenChapter: e.lastSeenChapter ?? effectiveFromChapter,
            briefCard:
              e.type === "character"
                ? stampGenderPrefix(cardBrief, e.gender)
                : cardBrief,
          });
        }
        for (const c of draft.authorProfile?.characterCards ?? []) {
          if (!c?.entityId) continue;
          const tier =
            c.roleType === "protagonist"
              ? "protagonist"
              : c.roleType === "love_interest" || c.roleType === "antagonist"
                ? "major"
                : "supporting";
          const existing = map.get(c.entityId);
          if (existing) {
            if (tier === "protagonist" && existing.tier !== "protagonist") {
              existing.tier = "protagonist";
            }
            if (c.gender && !existing.gender) {
              existing.gender = c.gender;
              existing.briefCard = stampGenderPrefix(existing.briefCard, c.gender);
            }
            continue;
          }
          map.set(c.entityId, {
            id: c.entityId,
            canonicalName: c.name,
            aliases: [],
            gender: c.gender,
            type: "character",
            tier,
            lifecycle: "active",
            firstSeenChapter: effectiveFromChapter,
            lastSeenChapter: effectiveFromChapter,
            briefCard: stampGenderPrefix(
              `${c.name}（${c.roleType}）：渴望${c.want}`,
              c.gender,
            ),
          });
        }
        // Guarantee at least one character entity carries tier="protagonist" if any character exists
        const allItems = Array.from(map.values());
        const firstChar = allItems.find((e) => e.type === "character");
        if (firstChar && !allItems.some((e) => e.type === "character" && e.tier === "protagonist")) {
          firstChar.tier = "protagonist";
        }
        for (const st of draft.authorProfile?.stageCatalog ?? []) {
          if (!st?.entityId || map.has(st.entityId)) continue;
          map.set(st.entityId, {
            id: st.entityId,
            canonicalName: st.name,
            aliases: [],
            type: "location",
            tier: "supporting",
            lifecycle: "active",
            firstSeenChapter: effectiveFromChapter,
            lastSeenChapter: effectiveFromChapter,
            briefCard: `${st.name}（${st.category}）`,
          });
        }
        // Register high-concept showcase assets from TruthBible (e.g. conceptual weapons / proposals / mechanisms)
        for (const cs of input.truthBible?.conceptShowcaseLedger ?? []) {
          const cid = `concept_${String(cs.id || "asset").replace(/[^a-zA-Z0-9_]/g, "_")}`;
          if (!cs.name || map.has(cid)) continue;
          map.set(cid, {
            id: cid,
            canonicalName: cs.name,
            aliases: [],
            type: "concept",
            tier: "major",
            lifecycle: "active",
            firstSeenChapter: effectiveFromChapter,
            lastSeenChapter: effectiveFromChapter,
            briefCard: `${cs.name}：${cs.hookPrinciple}（演示：${cs.dramaticDemoHint.slice(0, 48)}；代价/弱点：${cs.counterOrCost.slice(0, 36)}）`,
          });
        }
        return Array.from(map.values());
      })(),
      seedFacts: (Array.isArray(draft.seedFacts) ? draft.seedFacts : [])
        .map((f: any, idx) => ({
          ...f,
          id: f?.id ?? `fact_seed_${idx}`,
          subjectId: String(f?.subjectId ?? f?.entityId ?? "").trim(),
          predicate: String(f?.predicate ?? "").trim() as any,
          value: f?.value ?? f?.objectValue ?? f?.stateValue ?? f?.state ?? "",
          validFromChapter: f?.validFromChapter ?? effectiveFromChapter,
          validToChapter: null,
          provenance: {
            sourceChapter:
              f?.provenance?.sourceChapter ?? effectiveFromChapter,
            evidenceQuote: f?.provenance?.evidenceQuote ?? "立项初始基线设定",
          },
        }))
        .filter((f) => Boolean(f.subjectId && f.predicate && String(f.value ?? "").trim())),
      seedForeshadowing: ((): ForeshadowingRecord[] => {
        const list: ForeshadowingRecord[] = (Array.isArray(draft.seedForeshadowing)
          ? draft.seedForeshadowing
          : []
        ).map((fs: any, idx) => ({
          ...fs,
          id: fs?.id ?? fs?.foreshadowingId ?? `fs_seed_${idx}`,
          title: String(fs?.title ?? `伏笔 ${idx + 1}`),
          type: fs?.type ?? "mystery",
          plantedChapter: fs?.plantedChapter ?? effectiveFromChapter,
          plantedSummary: String(fs?.plantedSummary ?? fs?.note ?? fs?.title ?? "初始伏笔"),
          involvedEntityIds: Array.isArray(fs?.involvedEntityIds)
            ? fs.involvedEntityIds
            : [],
          expectedPayoffMaxChapter:
            fs?.expectedPayoffMaxChapter ?? fs?.targetResolveChapter,
          isMisdirection: Boolean(fs?.isMisdirection),
          underlyingTruth: fs?.underlyingTruth ? String(fs.underlyingTruth) : undefined,
          status:
            fs?.status === "hinted" ||
            fs?.status === "paid_off" ||
            fs?.status === "abandoned"
              ? fs.status
              : "open",
          priority: fs?.priority ?? "main_plot",
          updates: Array.isArray(fs?.updates) ? fs.updates : [],
        }));
        if (input.truthBible) {
          const existingIds = new Set(list.map((f) => f.id));
          for (const m of input.truthBible.misdirectionPlan) {
            const mid = `fs_${m.id}`;
            if (existingIds.has(mid) || existingIds.has(m.id)) continue;
            existingIds.add(mid);
            list.push({
              id: mid,
              title: `误导局：${m.intendedReaderMisbelief.slice(0, 26)}`,
              type: "mystery",
              plantedChapter: effectiveFromChapter,
              plantedSummary: `${m.surfacePresentation}（反证：${m.objectiveCounterClues.join("；")}）`,
              involvedEntityIds: [],
              expectedArcHint: m.revealWindowHint,
              isMisdirection: true,
              underlyingTruth: m.underlyingTruth,
              status: "open",
              priority: "main_plot",
              updates: [],
            });
          }
          for (const c of input.truthBible.fairClueLedger.slice(0, 6)) {
            const cid = `fs_${c.clueId}`;
            if (existingIds.has(cid) || existingIds.has(c.clueId)) continue;
            existingIds.add(cid);
            list.push({
              id: cid,
              title: c.title,
              type: "mystery",
              plantedChapter: effectiveFromChapter,
              plantedSummary: c.visibleDetailInProse,
              involvedEntityIds: [],
              expectedArcHint: c.chapterWindowHint,
              isMisdirection: Boolean(c.isMisdirection),
              underlyingTruth: c.pointsToTruth,
              status: "open",
              priority: "arc",
              updates: [],
            });
          }
        }
        return list;
      })(),
      ...(input.truthBible ? { truthBible: input.truthBible } : {}),
      seedWikiPages: ((): WikiPageRecord[] => {
        const rawPages = Array.isArray(draft.seedWikiPages)
          ? draft.seedWikiPages
          : [];
        if (rawPages.length > 0) {
          return rawPages.map((w) => ({
            ...w,
            personalityPhases: Array.isArray(w.personalityPhases)
              ? w.personalityPhases
              : [],
            tokenEstimate: w.tokenEstimate ?? 50,
            updatedAtChapter: w.updatedAtChapter ?? effectiveFromChapter,
            contentHash: w.contentHash ?? "init",
          }));
        }
        return (draft.authorProfile?.characterCards ?? []).map((c) => {
          const md = `# ${c.name}\n- 定位：${c.roleType}\n- 渴望：${c.want}\n- 恐惧：${c.fear}\n- 误区：${c.misbelief}\n- 声线样本：${c.voiceSample}`;
          return {
            entityId: c.entityId,
            pageType: "character",
            contentMarkdown: md,
            personalityPhases: [
              {
                phaseIndex: 1,
                fromChapter: effectiveFromChapter,
                traitSummary: `${c.want}；${c.quirkOrSubtext ?? ""}`.trim(),
                speechAndBehaviorNote: c.voiceSample,
              },
            ],
            tokenEstimate: Math.ceil(md.length * 0.65),
            updatedAtChapter: effectiveFromChapter,
            contentHash: `init_${c.entityId}`,
          };
        });
      })(),
    };
  }


  async runSampleProseWriter(input: {
    draft: CrystallizedBlueprintDraft;
    wordRange: [number, number];
    authorFeedback?: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    sceneTitle: string;
    content: string;
  }> {
    const raw = await this.invoker.runIsolatedAgent({
      role: "writer",
      baseSystemPrompt: [
        "你是顶尖小说主笔作家。现在处于立项『样章试笔』环节，请只写一个最具代表性的核心互动高光片段（" +
          `${input.wordRange[0]}~${input.wordRange[1]} 字），让作者立刻确认文风手感、人物呼吸感与化学反应。`,
        "【写样章铁律】",
        "1. 严格遵循 StyleDNA 的叙述距离、对白比例与潜台词准则；不要写成设定说明书。",
        "2. 必须有真实的感官细节、肢体距离变化与情绪试探（如果是言情，必须让人感受到心动或张力），严禁使用『仿佛/一丝/深吸一口气/微不可察地/下颌线紧绷/指节泛白』等 AI 套话。",
        "3. 只输出合法 JSON：{ \"sceneTitle\": \"试写片段标题\", \"content\": \"试写正文\" }。",
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          readerContract: input.draft.authorProfile.readerContract,
          styleDna: input.draft.authorProfile.styleDna,
          characterCards: input.draft.authorProfile.characterCards,
          stageCatalog: input.draft.authorProfile.stageCatalog?.slice(0, 3),
          firstArc: input.draft.arcPlans[0],
          authorFeedback: input.authorFeedback,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    try {
      const parsed = extractStructuredJson<{
        sceneTitle?: string;
        content?: string;
      }>(raw, "writer");
      return {
        sceneTitle: parsed.sceneTitle || "试笔高光样章",
        content: (parsed.content || raw).trim(),
      };
    } catch {
      return {
        sceneTitle: "试笔高光样章",
        content: raw.trim(),
      };
    }
  }


  /**
   * Isolated batch cast-roster & structured loadout expander.
   * Used when the author specifies a large ensemble cast (e.g. >= 20 named characters)
   * or requires complete structured skill/item/sect loadouts stored in genre-agnostic
   * `custom_facet:character_loadout` temporal facts without bloating single-shot blueprint JSON.
   */
  async runCastRosterExpander(input: {
    seedInput: string;
    draft: CrystallizedBlueprintDraft;
    neededNewCount: number;
    existingCharactersMissingLoadout: EntityRecord[];
    truthBible?: TruthBibleRecord;
    batchIndex: number;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    newEntities: EntityRecord[];
    newFacts: TemporalFactRecord[];
  }> {
    const existingChars = input.draft.seedEntities.filter(
      (e) => e.type === "character",
    );
    const factions = input.draft.seedEntities.filter((e) => e.type === "faction");
    const existingIds = new Set(input.draft.seedEntities.map((e) => e.id));
    const existingNames = new Set(
      existingChars.map((e) => e.canonicalName),
    );

    const parsed = await this.invoker.runIsolatedStructuredJson<{
      loadoutBackfills?: Array<{
        entityId: string;
        factionId?: string;
        loadout: Record<string, unknown>;
      }>;
      newCharacters?: Array<{
        id: string;
        canonicalName: string;
        aliases?: string[];
        gender?: "male" | "female" | "other" | "unspecified";
        tier?: "major" | "supporting" | "minor";
        briefCard: string;
        factionId?: string;
        loadout: Record<string, unknown>;
      }>;
    }>({
      role: "crystallizer",
      baseSystemPrompt: [
        "你是超长篇群像角色阵容与配置档案扩展器（Cast Roster Expander）。你的任务是在不重复已有姓名/ID的前提下，补齐既有角色的完整配置（流派/门派特性、完整技能列表、完整随身物品列表）并批量扩充性格各异的新角色，全部以严格 JSON 输出。",
        "【硬性设计准则】",
        "1. **拒绝工具人，严格遵守命名文化（namingCulture）与世界媒介底色**：每个新角色必须明确标注 `gender`（'male'|'female'），并在 briefCard 中注明性格反差、团队职责与阵营立场。**【极其重要】必须严格执行输入中的 `namingCulture`**：若本作品是 VR 网游/游戏副本，**75% 以上的新玩家 ID 必须五花八门、接地气、带现代梗/直白功能/恶趣味或反差感**（例如“不烧不专业”“池袋第一深情”“别碰我披风”“今晚打老虎”“只奶不救傻子”“铁锅炖大鹅”“轻狂书生”“三块五一斤”这类真实玩家网名），同时在 `aliases` 中只放队友常叫的自然简称（如“不烧”“深情”），**绝对禁止 20 个人全起成整齐划一的三字古风假名（如青霜/怜雪/行舟/无痕）！** 严禁在 `briefCard` 里写“外号叫XXX”的简历式套话！",
        "2. **完整结构化配置（loadout）**：每个角色的 loadout 必须包含：",
        "   - `sect`: 门派/流派名",
        "   - `sectTraits`: 1~2条独特门派被动特性或机制优势/短板",
        "   - `skills`: 3~4个具名技能/招式数组，每项含 `{ name, cooldownOrCost, effect, counterOrFlaw }`",
        "   - `items`: 3~4件随身装备/暗器/丹药/关键道具数组，每项含 `{ name, kind, effect, qty }`",
        "3. **严禁撞名、高同构名字与撞 ID**：所有新角色 ID 必须以 `char_` 开头且使用全英文下划线，绝不与已有列表冲突；**更严禁给两个不同角色起句式/前缀高度雷同的名字（例如绝不同时出现“别碰我披风”与“别摸我裤衩”，也不同时出现“青霜/青衣”），确保任意两名角色的首字、句式与听感高度区隔，从源头杜绝跨章串名笔误！**",
        "4. 为防止超长截断，**必须输出单行紧凑无缩进 JSON（不要换行缩进空格）**，单条描述凝练有力。",
        "严格按以下 JSON 结构输出：",
        JSON.stringify(
          {
            loadoutBackfills: [
              {
                entityId: "char_existing_id",
                factionId: "fac_xxx",
                loadout: {
                  sect: "门派名",
                  sectTraits: ["门派核心特性"],
                  skills: [
                    {
                      name: "招式名",
                      cooldownOrCost: "冷却12秒/耗内力30",
                      effect: "效果简述",
                      counterOrFlaw: "破绽或克制条件",
                    },
                  ],
                  items: [
                    {
                      name: "随身物品名",
                      kind: "武器/丹药/暗器/杂物",
                      effect: "功用",
                      qty: 1,
                    },
                  ],
                },
              },
            ],
            newCharacters: [
              {
                id: "char_new_1",
                canonicalName: "角色名",
                aliases: ["江湖外号/玩家ID"],
                gender: "male",
                tier: "supporting",
                briefCard: "[男] 门派/外号 + 鲜明性格反差 + 阵营或团队定位",
                factionId: "fac_xxx",
                loadout: {
                  sect: "门派名",
                  sectTraits: ["特性"],
                  skills: [
                    {
                      name: "招式名",
                      cooldownOrCost: "冷却/消耗",
                      effect: "效果",
                      counterOrFlaw: "破绽",
                    },
                  ],
                  items: [
                    {
                      name: "物品名",
                      kind: "类别",
                      effect: "效果",
                      qty: 1,
                    },
                  ],
                },
              },
            ],
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          seedInput: input.seedInput,
          worldMediumAnchor: input.draft.authorProfile.readerContract?.worldMediumAnchor,
          namingCulture: input.draft.authorProfile.readerContract?.namingCulture,
          worldLaws: input.draft.constitution.worldLaws,
          factions: factions.map((f) => ({
            id: f.id,
            name: f.canonicalName,
            brief: f.briefCard,
          })),
          existingCharacters: existingChars.map((c) => ({
            id: c.id,
            name: c.canonicalName,
            tier: c.tier,
            brief: c.briefCard,
          })),
          charactersNeedingLoadoutBackfill:
            input.existingCharactersMissingLoadout.map((c) => ({
              id: c.id,
              name: c.canonicalName,
              brief: c.briefCard,
            })),
          requiredNewCharactersInThisBatch: input.neededNewCount,
          batchIndex: input.batchIndex,
          ...(input.truthBible?.castRoleSlots?.length
            ? {
                assignedCastRoleSlotsFromTruthBible:
                  input.truthBible.castRoleSlots
                    .filter(
                      (slot) =>
                        !slot.suggestedName ||
                        !existingNames.has(slot.suggestedName),
                    )
                    .slice(0, Math.max(input.neededNewCount + 2, 6)),
                truthBibleCoreRules: input.truthBible.coreRuleExploits.map(
                  (r) => `${r.ruleName}: ${r.tacticalUse}`,
                ),
              }
            : {}),
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const newEntities: EntityRecord[] = [];
    const newFacts: TemporalFactRecord[] = [];
    const effCh = input.draft.effectiveFromChapter ?? 0;

    // 1. Backfill loadouts for existing core characters
    for (const bf of Array.isArray(parsed.loadoutBackfills)
      ? parsed.loadoutBackfills
      : []) {
      const eid = String(bf?.entityId ?? "").trim();
      if (!eid || !existingIds.has(eid) || !bf.loadout) continue;
      newFacts.push({
        id: `fact_loadout_${eid}`,
        subjectId: eid,
        predicate: "custom_facet:character_loadout",
        value: bf.loadout as any,
        validFromChapter: effCh,
        validToChapter: null,
        provenance: {
          sourceChapter: effCh,
          evidenceQuote: "立项初始门派特性、技能列表与随身物品配置",
        },
      });
      if (bf.factionId && existingIds.has(bf.factionId)) {
        newFacts.push({
          id: `fact_belong_${eid}`,
          subjectId: eid,
          predicate: "belongs_to",
          objectEntityId: bf.factionId,
          value: bf.factionId,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: "立项阵营归属",
          },
        });
      }
    }

    // 2. Register new ensemble characters + their loadout/vital/faction facts
    let seq = existingChars.length + 1;
    for (const nc of Array.isArray(parsed.newCharacters)
      ? parsed.newCharacters
      : []) {
      const name = String(nc?.canonicalName ?? "").trim();
      if (!name || existingNames.has(name)) continue;
      let id = String(nc?.id ?? `char_roster_${seq}`)
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, "_");
      if (!id.startsWith("char_")) id = `char_${id}`;
      while (existingIds.has(id)) {
        id = `${id}_${seq++}`;
      }
      existingIds.add(id);
      existingNames.add(name);
      seq++;

      const tier: EntityRecord["tier"] =
        nc.tier === "major" || nc.tier === "supporting" || nc.tier === "minor"
          ? nc.tier
          : "supporting";
      const gender: EntityRecord["gender"] =
        nc.gender === "male" || nc.gender === "female" ? nc.gender : undefined;
      const rawBrief = String(nc.briefCard ?? `${name}（江湖玩家）`)
        .slice(0, 140)
        .trim()
        .replace(/^(?:\[(?:男|女)\]\s*)+/, "");
      const briefCard =
        gender === "male"
          ? `[男] ${rawBrief}`
          : gender === "female"
            ? `[女] ${rawBrief}`
            : rawBrief;

      newEntities.push({
        id,
        type: "character",
        canonicalName: name,
        aliases: Array.isArray(nc.aliases) ? nc.aliases.map(String) : [],
        gender,
        tier,
        lifecycle: "active",
        briefCard,
        firstSeenChapter: effCh,
        lastSeenChapter: effCh,
      });

      newFacts.push({
        id: `fact_alive_${id}`,
        subjectId: id,
        predicate: "exists_status",
        value: "alive",
        validFromChapter: effCh,
        validToChapter: null,
        provenance: {
          sourceChapter: effCh,
          evidenceQuote: "开局活跃玩家初始状态",
        },
      });

      if (nc.loadout) {
        newFacts.push({
          id: `fact_loadout_${id}`,
          subjectId: id,
          predicate: "custom_facet:character_loadout",
          value: nc.loadout as any,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: `${name} 初始门派特性、完整技能表与随身物品配置`,
          },
        });
      }

      if (nc.factionId && existingIds.has(nc.factionId)) {
        newFacts.push({
          id: `fact_belong_${id}`,
          subjectId: id,
          predicate: "belongs_to",
          objectEntityId: nc.factionId,
          value: nc.factionId,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: `${name} 所属势力`,
          },
        });
      }
    }

    return { newEntities, newFacts };
  }

  /**
   * Schema-Driven genre-agnostic Entity & Structured Dossier Expander.
   * Dynamically expands characters, factions (e.g. 28 star systems / nested polities with `part_of`),
   * or concepts/artifacts, and populates whichever structured `json_object` FacetDefinition the
   * current blueprint registers — ZERO hardcoded genre fields (no fixed `sect`/`skills`/`items`).
   */
  async runEntityDossierExpander(input: {
    seedInput: string;
    draft: CrystallizedBlueprintDraft;
    targetEntityType: "character" | "faction" | "concept";
    targetFacetDef: FacetDefinition;
    neededNewCount: number;
    existingEntitiesMissingDossier: EntityRecord[];
    supportsHierarchyPartOf?: boolean;
    truthBible?: TruthBibleRecord;
    batchIndex: number;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    newEntities: EntityRecord[];
    newFacts: TemporalFactRecord[];
  }> {
    const existingOfType = input.draft.seedEntities.filter(
      (e) => e.type === input.targetEntityType,
    );
    const factions = input.draft.seedEntities.filter((e) => e.type === "faction");
    const existingIds = new Set(input.draft.seedEntities.map((e) => e.id));
    const existingNames = new Set(existingOfType.map((e) => e.canonicalName));
    const idPrefix =
      input.targetEntityType === "character"
        ? "char_"
        : input.targetEntityType === "faction"
          ? "fac_"
          : "concept_";
    const predicate = `custom_facet:${input.targetFacetDef.facetKey}` as const;

    const parsed = await this.invoker.runIsolatedStructuredJson<{
      dossierBackfills?: Array<{
        entityId: string;
        parentEntityId?: string;
        belongsToFactionId?: string;
        dossier: Record<string, unknown>;
      }>;
      newEntities?: Array<{
        id: string;
        canonicalName: string;
        aliases?: string[];
        gender?: "male" | "female" | "other" | "unspecified";
        tier?: "major" | "supporting" | "minor";
        briefCard: string;
        parentEntityId?: string;
        belongsToFactionId?: string;
        dossier: Record<string, unknown>;
      }>;
    }>({
      role: "crystallizer",
      baseSystemPrompt: [
        `你是题材无关的结构化实体与档案扩展器（Schema-Driven EntityDossierExpander）。当前目标实体类型 = "${input.targetEntityType}"，目标结构化属性 = "${predicate}"（${input.targetFacetDef.label}：${input.targetFacetDef.description}）。`,
        "【硬性设计准则】",
        `1. **严格按目标 Facet 语义构建 dossier JSON 对象**：不要套用与本题材无关的字段，根据「${input.targetFacetDef.label}」及世界观种子灵活组织紧凑、具体、可在正文直接落地的键值（例如：势力档案可含层级类型/划分方式[旋臂·方位·内外层]/种族感官与生理特征/历史使命/内部次级派系裂痕/核心诉求；代表档案可含所属地区与派系/感官怪癖/谈判风格/私心底牌；概念武器或提案档案可含直观演示画面/原理钩子/代价与反制弱点；战斗角色档案可含流派特性/技能/随身物品）。`,
        input.supportsHierarchyPartOf
          ? "2. **层级拓扑关系（part_of）**：若新扩或回填的实体在政治/组织/地理上依附、隶属于某个已有主实体（如卫星星系依附主星系、旋臂/内外层代表团隶属某星系、子机构隶属总联盟），务必在 `parentEntityId` 填入对应已有或同批生成的父实体 ID，系统将自动写入 `part_of` 边！"
          : "2. 若为角色实体，在 `belongsToFactionId` 填入其所属势力 ID（系统自动写入 `belongs_to` 边）并标注 `gender`。",
        `3. **严禁撞名、高同构名字与撞 ID**：所有新实体 ID 必须以 \`${idPrefix}\` 开头且仅含英文数字下划线；严禁生成首字/句式高度雷同的流水线名字，确保每个实体具备高辨识度与独立立场/感官特征；严格遵守命名文化（namingCulture）与世界媒介底色（worldMediumAnchor）。`,
        "4. 为防止超长截断，**必须输出单行紧凑无缩进 JSON**，单条描述凝练有力。",
        "严格按以下 JSON 结构输出：",
        JSON.stringify({
          dossierBackfills: [
            {
              entityId: `${idPrefix}existing`,
              parentEntityId: "",
              belongsToFactionId: "",
              dossier: { summary: "紧贴目标 Facet 描述的结构化档案对象" },
            },
          ],
          newEntities: [
            {
              id: `${idPrefix}new_1`,
              canonicalName: "实体名",
              aliases: ["简称或外号"],
              tier: "supporting",
              briefCard: "一句话高辨识度定位与特征/裂痕",
              parentEntityId: "",
              belongsToFactionId: "",
              dossier: { summary: "紧贴目标 Facet 描述的结构化档案对象" },
            },
          ],
        }),
      ].join("\n"),
      userPrompt: JSON.stringify({
        seedInput: input.seedInput,
        worldMediumAnchor: input.draft.authorProfile.readerContract?.worldMediumAnchor,
        namingCulture: input.draft.authorProfile.readerContract?.namingCulture,
        targetEntityType: input.targetEntityType,
        targetFacetDef: input.targetFacetDef,
        existingFactions: factions.map((f) => ({
          id: f.id,
          name: f.canonicalName,
          tier: f.tier,
          brief: f.briefCard,
        })),
        existingOfTargetType: existingOfType.map((e) => ({
          id: e.id,
          name: e.canonicalName,
          tier: e.tier,
          brief: e.briefCard,
        })),
        entitiesNeedingDossierBackfill:
          input.existingEntitiesMissingDossier.map((e) => ({
            id: e.id,
            name: e.canonicalName,
            brief: e.briefCard,
          })),
        requiredNewEntitiesInThisBatch: input.neededNewCount,
        batchIndex: input.batchIndex,
        ...(input.truthBible
          ? {
              truthBibleSides: input.truthBible.sides.map((s) => ({
                sideId: s.sideId,
                name: s.name,
                parentSideId: s.parentSideId,
                coalitionWeight: s.coalitionWeight,
                internalFactions: s.internalFactions,
              })),
              truthBibleCastSlots:
                input.targetEntityType === "character"
                  ? input.truthBible.castRoleSlots
                      .filter(
                        (slot) =>
                          !slot.suggestedName ||
                          !existingNames.has(slot.suggestedName),
                      )
                      .slice(0, Math.max(input.neededNewCount + 2, 6))
                  : undefined,
            }
          : {}),
      }),
      signal: input.signal,
      onStream: input.onStream,
    });

    const newEntities: EntityRecord[] = [];
    const newFacts: TemporalFactRecord[] = [];
    const effCh = input.draft.effectiveFromChapter ?? 0;

    // 1. Register new entities first so same-batch parentEntityId links resolve cleanly
    let seq = existingOfType.length + 1;
    const pendingRelations: Array<{
      id: string;
      name: string;
      parentEntityId?: string;
      belongsToFactionId?: string;
      dossier?: Record<string, unknown>;
    }> = [];

    for (const ne of Array.isArray(parsed.newEntities) ? parsed.newEntities : []) {
      const name = String(ne?.canonicalName ?? "").trim();
      if (!name || existingNames.has(name)) continue;
      let id = String(ne?.id ?? `${idPrefix}batch${input.batchIndex}_${seq}`)
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, "_");
      if (!id.startsWith(idPrefix)) id = `${idPrefix}${id}`;
      while (existingIds.has(id)) {
        id = `${id}_${seq++}`;
      }
      existingIds.add(id);
      existingNames.add(name);
      seq++;

      const tier: EntityRecord["tier"] =
        ne.tier === "major" || ne.tier === "supporting" || ne.tier === "minor"
          ? ne.tier
          : "supporting";
      const gender: EntityRecord["gender"] =
        input.targetEntityType === "character" &&
        (ne.gender === "male" || ne.gender === "female" || ne.gender === "other")
          ? ne.gender
          : undefined;
      const rawBrief = String(ne.briefCard ?? name)
        .slice(0, 140)
        .trim()
        .replace(/^(?:\[(?:男|女)\]\s*)+/, "");
      const briefCard =
        gender === "male"
          ? `[男] ${rawBrief}`
          : gender === "female"
            ? `[女] ${rawBrief}`
            : rawBrief;

      newEntities.push({
        id,
        type: input.targetEntityType,
        canonicalName: name,
        aliases: Array.isArray(ne.aliases) ? ne.aliases.map(String) : [],
        ...(gender ? { gender } : {}),
        tier,
        lifecycle: "active",
        briefCard,
        firstSeenChapter: effCh,
        lastSeenChapter: effCh,
      });

      if (input.targetEntityType === "character") {
        newFacts.push({
          id: `fact_alive_${id}`,
          subjectId: id,
          predicate: "exists_status",
          value: "alive",
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: "立项初始活跃状态",
          },
        });
      }

      pendingRelations.push({
        id,
        name,
        parentEntityId: ne.parentEntityId ? String(ne.parentEntityId).trim() : undefined,
        belongsToFactionId: ne.belongsToFactionId
          ? String(ne.belongsToFactionId).trim()
          : undefined,
        dossier: ne.dossier,
      });
    }

    for (const rel of pendingRelations) {
      if (rel.dossier && typeof rel.dossier === "object") {
        newFacts.push({
          id: `fact_${input.targetFacetDef.facetKey}_${rel.id}`,
          subjectId: rel.id,
          predicate,
          value: rel.dossier as any,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: `${rel.name} 初始结构化档案 (${input.targetFacetDef.label})`,
          },
        });
      }
      if (rel.parentEntityId && existingIds.has(rel.parentEntityId) && rel.parentEntityId !== rel.id) {
        newFacts.push({
          id: `fact_partof_${rel.id}_${rel.parentEntityId}`,
          subjectId: rel.id,
          predicate: "part_of",
          objectEntityId: rel.parentEntityId,
          value: rel.parentEntityId,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: `${rel.name} 层级隶属/依附关系`,
          },
        });
      }
      if (rel.belongsToFactionId && existingIds.has(rel.belongsToFactionId)) {
        newFacts.push({
          id: `fact_belong_${rel.id}`,
          subjectId: rel.id,
          predicate: "belongs_to",
          objectEntityId: rel.belongsToFactionId,
          value: rel.belongsToFactionId,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: `${rel.name} 所属阵营/代表团`,
          },
        });
      }
    }

    // 2. Backfill dossiers & topology links for existing entities
    for (const bf of Array.isArray(parsed.dossierBackfills)
      ? parsed.dossierBackfills
      : []) {
      const eid = String(bf?.entityId ?? "").trim();
      if (!eid || !existingIds.has(eid)) continue;
      if (bf.dossier && typeof bf.dossier === "object") {
        newFacts.push({
          id: `fact_${input.targetFacetDef.facetKey}_${eid}`,
          subjectId: eid,
          predicate,
          value: bf.dossier as any,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: `立项初始结构化档案 (${input.targetFacetDef.label})`,
          },
        });
      }
      const parentId = bf.parentEntityId ? String(bf.parentEntityId).trim() : "";
      if (parentId && existingIds.has(parentId) && parentId !== eid) {
        newFacts.push({
          id: `fact_partof_${eid}_${parentId}`,
          subjectId: eid,
          predicate: "part_of",
          objectEntityId: parentId,
          value: parentId,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: "立项层级隶属/依附关系",
          },
        });
      }
      const facId = bf.belongsToFactionId ? String(bf.belongsToFactionId).trim() : "";
      if (facId && existingIds.has(facId)) {
        newFacts.push({
          id: `fact_belong_${eid}`,
          subjectId: eid,
          predicate: "belongs_to",
          objectEntityId: facId,
          value: facId,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: "立项阵营归属",
          },
        });
      }
    }

    return { newEntities, newFacts };
  }


  async runOutlineDryRunner(input: {
    draft: CrystallizedBlueprintDraft;
    template: GenreBeatTemplate;
    targetArcs?: CrystallizedBlueprintDraft["arcPlans"];
    startStoryTime?: StoryTimeCoordinate;
    repairViolations?: DryRunViolation[];
    previousCardsSummary?: string;
    planningTrackLedger?: string;
    unintroducedCharacterIds?: string[];
    steeringPatch?: NextArcSteeringPatch;
    narrativeObligations?: NarrativeObligation[];
    planningSnapshot?: PlanningCanonSnapshot;
    outlineRegistry?: OutlineRegistry;
    retiredStageIds?: Set<string>;
    skillGuidance?: string;
    singleBatch?: boolean;
    batchMode?: boolean;
    batchTimingNote?: string;
    previousCandidateCards?: ChapterOutlineCard[];
    skipDeltaIds?: Set<string>;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterOutlineCard[]> {
    const { cards } = await this.runOutlineDryRunnerWithSession(input);
    return cards;
  }

  /**
   * Lean single-arc bounded multi-turn outline generator.
   * Reuses one ScopedAgentSession across 4-chapter batches inside the same arc
   * (maximizing Prompt Cache hits and narrative continuity) and returns the
   * session so Stage-1 deterministic structural patching can run cheaply in-place.
   */
  async runOutlineDryRunnerWithSession(input: {
    draft: CrystallizedBlueprintDraft;
    template: GenreBeatTemplate;
    targetArcs?: CrystallizedBlueprintDraft["arcPlans"];
    startStoryTime?: StoryTimeCoordinate;
    repairViolations?: DryRunViolation[];
    previousCardsSummary?: string;
    planningTrackLedger?: string;
    unintroducedCharacterIds?: string[];
    steeringPatch?: NextArcSteeringPatch;
    narrativeObligations?: NarrativeObligation[];
    planningSnapshot?: PlanningCanonSnapshot;
    outlineRegistry?: OutlineRegistry;
    retiredStageIds?: Set<string>;
    skillGuidance?: string;
    singleBatch?: boolean;
    batchMode?: boolean;
    batchTimingNote?: string;
    previousCandidateCards?: ChapterOutlineCard[];
    skipDeltaIds?: Set<string>;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{ cards: ChapterOutlineCard[]; session: ScopedAgentSession }> {
    const targetArcs =
      input.targetArcs && input.targetArcs.length > 0
        ? input.targetArcs
        : input.draft.arcPlans.slice(0, 1);

    const charById = new Map<
      string,
      {
        id: string;
        canonicalName: string;
        tier: EntityRecord["tier"];
        lifecycle: EntityRecord["lifecycle"];
        briefCard: string;
      }
    >();
    for (const e of input.planningSnapshot?.activeEntities ?? []) {
      if (e.type === "character" && e.lifecycle === "active") {
        charById.set(e.id, {
          id: e.id,
          canonicalName: e.canonicalName,
          tier: e.tier,
          lifecycle: e.lifecycle,
          briefCard: e.briefCard,
        });
      }
    }
    for (const e of input.draft.seedEntities) {
      if (
        e.type === "character" &&
        e.lifecycle !== "deceased" &&
        e.lifecycle !== "dormant" &&
        !charById.has(e.id)
      ) {
        charById.set(e.id, {
          id: e.id,
          canonicalName: e.canonicalName,
          tier: e.tier,
          lifecycle: e.lifecycle,
          briefCard: e.briefCard,
        });
      }
    }
    const activeChars = Array.from(charById.values());

    const retiredStages = input.retiredStageIds ?? new Set<string>();
    const stageById = new Map<string, StageLocationSpec>();
    for (const s of input.planningSnapshot?.activeStages ?? []) {
      if (s?.entityId && !retiredStages.has(s.entityId)) {
        stageById.set(s.entityId, s);
      }
    }
    for (const s of input.draft.authorProfile.stageCatalog ?? []) {
      if (s?.entityId && !retiredStages.has(s.entityId) && !stageById.has(s.entityId)) {
        stageById.set(s.entityId, s);
      }
    }
    const activeStages = Array.from(stageById.values());
    const sampleLeadId = activeChars[0]?.id ?? "char_lead_a";
    const sampleSecondId = activeChars[1]?.id ?? sampleLeadId;
    const sampleStageId = activeStages[0]?.entityId ?? "loc_1";

    const facetEnumSummary = input.draft.facetRegistry
      .filter((f) => f.valueType === "ordered_enum" && f.orderedValues?.length)
      .map((f) => `- facetKey="${f.facetKey}": 仅允许 [${f.orderedValues!.join(" -> ")}]`)
      .join("\n");

    const protagonistEntityId = (input.draft.authorProfile.characterCards ?? [])
      .find((card) => card.roleType === "protagonist")?.entityId;
    const textureAndEngineContract = renderArcTextureAndEngineContract({
      arc: targetArcs[0],
      worldMediumAnchor:
        input.planningSnapshot?.worldMediumAnchor ??
        input.draft.authorProfile.readerContract?.worldMediumAnchor,
      diegeticGrammar:
        input.planningSnapshot?.diegeticGrammar ??
        input.draft.authorProfile.readerContract?.diegeticGrammar,
    });

    const baseSystemPrompt = [
      "你是超长篇小说大纲俯瞰排片师（Outline Dry-Runner / outlinePlanner）。在不写正文的前提下，将本幕按小批（每批最多 4 章）展开为轻量、干净、剧情扎实的 ChapterOutlineCard[]。",
      ...(textureAndEngineContract
        ? ["", "【世界内生质感与本幕冲突引擎硬契约（必须落实到具体事件，严禁串味或挂羊头卖狗肉！）】", textureAndEngineContract]
        : []),
      "【核心分工：宿主当状态机，你当编剧】",
      "- 不需要输出 planningEvents、actorDecisions 或 keyEventRealization（微观拆镜与角色预演留给单章 Director 与幕末复核）。",
      "- 前态 fromState / fromStateKey 由宿主状态机自动从历史与前章回填！你只需清晰填写目标变化 toState（及 knowledge/relationship/belief 的 toStateKey）与具体现场起因/代价 costOrTrigger。",
      "- 人物认知单源化：人物知道了什么、怀疑什么、证实什么，只写 plannedDeltas(dimension=\"knowledge\")；revealUpdates 只管理【读者轨】（{ topicKey, readerStageAfter }），不要手写 characterProgress，宿主会自动由 knowledge Delta 派生人物揭示阶段！",
      "",
      "【七大硬不变量（代码机检零容忍）】",
      "1. 章节覆盖与 Delta 分配：精确覆盖本批每一个章号，arcId 原样沿用。每章至少 1 条 irreversibility 为 'irreversible' 或 'info_shift' 的 plannedDelta。本幕 availableArcDeltaIds 与 carryoverDeltas 中的硬变化须尽量分配到位且原样复用其 id（每条 arc required Delta ID 全幕只能用一次；额外本地变化用 id=\"NEW_LOCAL\"）。",
      facetEnumSummary
        ? `2. Facet 成长枚举红线：dimension=\"facet\" 时 toState 必须严格取自注册表有序枚举，严禁跳级、超卷上限或违背最小章间隔：\n${facetEnumSummary}`
        : "2. Facet 枚举：凡 dimension=\"facet\" 必须使用已注册 facetKey 与合法枚举值。",
      "3. 实体/亡者/主视角：stageId 必须取自 activeStages；participantIds / focusCastIds / povConfig.povEntityId / plannedDeltas[].subjectId 必须取自 characterEntities 且严禁出现 deceasedEntityIds；Delta 主体必须在 participantIds 内。single_protagonist 模式下每章 povConfig 固定为主角 main_lead，且高潮与关键破局必须由主角本人主导行动。",
      "4. 地图发现与行程：带 discoveryPredicates 的隐秘/受限舞台，必须先在前章安排匹配的 knowledge Delta（subjectId + objectId=地点ID + toStateKey）并写出合理解锁线索，才允许进入；换场必须满足 minTravelMinutes；同舞台连续不超过 2 章（anchored_arena 除外）。",
      "5. 状态轨道与防重播：",
      "   - knowledge：必须有稳定 trackKey 与规范 toStateKey（unknown / aware / suspected / believed / confirmed / refuted），严格单调推进，禁止原地重复或从 confirmed 退回。",
      "   - relationship：必须同时填写 objectId（关系另一方）与 facetKey！相遇历史固定用 facetKey=\"acquaintance\"（toStateKey 仅限 unmet / acquainted / identified 且严格递增）；动态信任等变化用独立 facetKey=\"trust\"（与相遇分轨）。",
      "   - belief：必须填写稳定 trackKey 与演进后的 toStateKey。",
      "   - revealUpdates（仅读者轨）：仅在揭示核心真相/秘密时填写 { topicKey, readerStageAfter }（六阶 seeded/noticed/interpreted/confirmed/acted_upon/metabolized），已 confirmed 的主题严禁退回重播。",
      "6. 关键事件与冲击标记：若 authorProfile.keyEventPolicies 存在，在允许章窗内用 keyEventKey 精确引用，同章必须满足 requiredConflictTypes、兑现 requiredDeltaTarget（并绑定 requiredMilestoneId），且必须填写 1~2 句 keyEventBeatNote 说明本章如何完成认知冲突→证据驱动转向→触发突破的戏核（严禁额外加场）。重大死亡/背叛/破裂必须填 shockType，并在后续 1~2 章安排 aftermath / daily_breather 余波窗。",
      "7. 时间、节奏波浪与开收尾：严守本幕 timeSpanBudget 与时间连续性（day/periodOrder 不倒退，continuous_cluster 跨度 <= 2 天，跳步前章必须 quiet_cut 或 dialogue_cutoff 收口，calendarMonth 与 dayGap 一致）。枚举必须严格取自：timeFlowMode=[continuous_cluster|routine_skip|time_jump_montage]、pacingRole=[daily_breather|buildup|climax_cluster|aftermath]、openingMode=[mid_action|dialogue_cut_in|aftermath_cut|slice_of_life_detail]、endingMode=[quiet_cut|dialogue_cutoff|unresolved_action|dramatic_hook]。严禁连续 3 章 intensity>=4/climax_cluster、严禁连续 3 章同 intensity、严禁连续 3 章同 openingMode 或连续 3 章 dramatic_hook；每幕至少 1 个峰值 intensity>=4；每章 workingTitle 独一无二。遇到高风险抉择或关键转折章标 requiresCharacterSim: true。每条 Delta 的 costOrTrigger 必须与本章 stageId、participantIds 及 summary 文本完全一致！",
      input.skillGuidance || input.planningSnapshot?.planningSkillGuidance
        ? `\n${input.skillGuidance || input.planningSnapshot?.planningSkillGuidance}`
        : "",
      "只输出单行紧凑合法 JSON：{ \"cards\": ChapterOutlineCard[] }（所有枚举与必填字段严格合法，禁止省略 costOrTrigger/irreversibility/timeFlowMode/pacingRole/openingMode/endingMode）：",
      JSON.stringify({
        cards: [
          {
            chapterNumber: targetArcs[0]?.chapterRange[0] ?? 1,
            arcId: targetArcs[0]?.arcId ?? "arc_v1_01",
            workingTitle: "独一无二的暂定章名",
            stageId: sampleStageId,
            participantIds: Array.from(new Set([sampleLeadId, sampleSecondId])),
            focusCastIds: Array.from(new Set([sampleLeadId, sampleSecondId])),
            ambientCast: ["场景氛围群演描述"],
            conflictType: "本幕对应冲突类型",
            timeFlowMode: "routine_skip",
            targetStoryTime: {
              day:
                input.startStoryTime?.day ??
                targetArcs[0]?.timeSpanBudget?.expectedStartDay ??
                1,
              period: "下午",
              periodOrder: 3,
              calendarMonth: targetArcs[0]?.timeSpanBudget?.startCalendarMonth ?? 3,
              label: "第1天·下午",
              calendarHint: targetArcs[0]?.timeSpanBudget?.startCalendarLabel ?? "初春",
            },
            pacingRole: "buildup",
            openingMode: "dialogue_cut_in",
            endingMode: "quiet_cut",
            povConfig: {
              povEntityId: protagonistEntityId ?? sampleLeadId,
              povMode: "main_lead",
              reason: "主视角推进",
            },
            shockType: "none",
            requiresCharacterSim: false,
            summary: "60~110字本章核心事件、人物交互、发现依据与因果后果",
            plannedDeltas: [
              {
                id: "NEW_LOCAL",
                dimension: "knowledge",
                subjectId: sampleLeadId,
                trackKey: "sample_mystery_topic",
                toStateKey: "aware",
                toState: "察觉到异常线索的具体内容",
                irreversibility: "info_shift",
                costOrTrigger: "在本章舞台通过具体行动/对话发现异常并付出代价",
              },
              {
                id: "NEW_LOCAL",
                dimension: "relationship",
                facetKey: "trust",
                subjectId: sampleLeadId,
                objectId: sampleSecondId,
                toStateKey: "cautious_trust",
                toState: "因联手脱险建立初步信任",
                irreversibility: "elastic",
                costOrTrigger: "共同应对危机后交换底线承诺",
              },
            ],
            revealUpdates: [
              {
                topicKey: "sample_mystery_topic",
                readerStageAfter: "noticed",
              },
            ],
            emotionTarget: {
              chapterNumber: targetArcs[0]?.chapterRange[0] ?? 1,
              primaryEmotion: "紧张试探",
              intensity: 3,
              readerPayoff: "建立核心悬念与行动钩子",
            },
            signatureActionTags: [],
            motifLabelsUsed: [],
            hookType: "信息差悬念",
          },
        ],
      }),
    ]
      .filter(Boolean)
      .join("\n");

    const session = this.invoker.createScopedSession({
      role: "outlinePlanner",
      baseSystemPrompt,
      onStream: input.onStream,
    });

    const batches = targetArcs.flatMap((arc) => {
      const groups: Array<{ arc: typeof arc; range: [number, number] }> = [];
      for (let start = arc.chapterRange[0]; start <= arc.chapterRange[1]; start += 4) {
        groups.push({
          arc,
          range: [start, Math.min(arc.chapterRange[1], start + 3)],
        });
      }
      return groups;
    });

    const allocated = new Set<string>(input.skipDeltaIds);
    const cards: ChapterOutlineCard[] = [];

    for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
      const batch = batches[batchIdx]!;
      const [start, end] = batch.range;
      const remainingDeltas = (batch.arc.requiredDeltas ?? []).filter(
        (delta) => !allocated.has(delta.id),
      );
      const batchArc = {
        ...batch.arc,
        chapterRange: [start, end] as [number, number],
        requiredDeltas: remainingDeltas,
        emotionCurve: (batch.arc.emotionCurve ?? []).filter(
          (emotion) =>
            emotion.chapterNumber === undefined ||
            (emotion.chapterNumber >= start && emotion.chapterNumber <= end),
        ),
      };
      const fullArcChapters = Math.max(
        1,
        batch.arc.chapterRange[1] - batch.arc.chapterRange[0] + 1,
      );
      const budgetDays = batch.arc.timeSpanBudget
        ? batch.arc.timeSpanBudget.expectedEndDay -
          batch.arc.timeSpanBudget.expectedStartDay
        : undefined;
      const contextCards = [...(input.previousCandidateCards ?? []), ...cards];
      const repeatedStage =
        contextCards.length >= 2 &&
        contextCards.at(-1)?.stageId === contextCards.at(-2)?.stageId
          ? contextCards.at(-1)?.stageId
          : undefined;
      const stageOptions = (batch.arc.stageRotation?.allowedStageIds ?? []).filter(
        (stageId) =>
          stageId !== repeatedStage &&
          !(input.draft.authorProfile.stageCatalog ?? []).find(
            (stage) => stage.entityId === stageId,
          )?.discoveryPredicates?.length,
      );
      const stageNote = repeatedStage
        ? `上两章均在 "${repeatedStage}"，第 ${start} 章严禁继续使用；请换用已解锁舞台 [${stageOptions.join("、")}]。`
        : `舞台从本幕 allowedStageIds 中选择，同舞台连续不超过 2 章。`;
      const timingNote = `${stageNote}${
        batch.arc.timeSpanBudget
          ? `本幕总章窗 Ch.${batch.arc.chapterRange.join("..")}，时间预算 Day ${batch.arc.timeSpanBudget.expectedStartDay}..${batch.arc.timeSpanBudget.expectedEndDay}（均速约 ${Math.max(1, Math.round((budgetDays ?? 0) / fullArcChapters))} 天/章）；本批 Ch.${start}..${end} 从 Day ${cards.at(-1)?.targetStoryTime?.day ?? input.startStoryTime?.day ?? batch.arc.timeSpanBudget.expectedStartDay} 接续，请合理铺开时间跨度。`
          : "按前章时间连续推进，不得倒退。"
      }`;

      const availableArcDeltaIds = remainingDeltas.map((d) => ({
        arcId: batch.arc.arcId,
        id: d.id,
        dimension: d.dimension,
        ...(d.facetKey ? { facetKey: d.facetKey } : {}),
        subjectId: d.subjectId,
        ...(d.objectId ? { objectId: d.objectId } : {}),
        toState: d.toState,
        irreversibility: d.irreversibility,
        costOrTrigger: d.costOrTrigger,
        ...(d.trackKey ? { trackKey: d.trackKey } : {}),
        ...(d.toStateKey ? { toStateKey: d.toStateKey } : {}),
      }));

      // First turn sends the full shared arc context (cached in session prefix).
      // Subsequent turns in the same arc only append the delta handoff & next chapter range!
      const turnPrompt =
        batchIdx === 0
          ? [
              `【生成第 ${batchIdx + 1}/${batches.length} 批：Ch.${start}..${end}】`,
              timingNote,
              input.repairViolations?.length
                ? `【本次重排必须消除的问题】\n${input.repairViolations.map((v) => `- [${v.ruleId}] Ch.${v.chapterNumber ?? "?"} ${v.message}`).join("\n")}`
                : "",
              input.planningTrackLedger
                ? `【已建立状态轨道全史（从最新终点继续推进，严禁回退或原地重复）】\n${input.planningTrackLedger}`
                : "",
              "本幕规划上下文：",
              JSON.stringify({
                timeHorizon: input.draft.authorProfile.timeHorizon,
                startStoryTime:
                  input.startStoryTime ?? input.planningSnapshot?.currentStoryTime,
                targetArc: batchArc,
                availableArcDeltaIds,
                ...(input.planningSnapshot?.carryoverDeltas?.length
                  ? {
                      carryoverDeltasMustAllocate: input.planningSnapshot.carryoverDeltas.filter(
                        (delta) => !allocated.has(delta.id),
                      ),
                    }
                  : {}),
                ...(input.planningSnapshot
                  ? {
                      liveCanonContext: {
                        asOfChapter: input.planningSnapshot.asOfChapter,
                        activePhase: input.planningSnapshot.activePhase,
                        currentVolumePlan: input.planningSnapshot.currentVolumePlan,
                        remainingVolumeMilestones:
                          input.planningSnapshot.remainingVolumeMilestones,
                        recentArcSummaries: input.planningSnapshot.recentArcSummaries,
                        currentFactSnapshots: input.planningSnapshot.currentFactSnapshots,
                        pendingAftershockDebts:
                          input.planningSnapshot.pendingAftershockDebts,
                        deceasedEntityIds: input.planningSnapshot.deceasedEntityIds,
                        confirmedRevealKeys: input.planningSnapshot.confirmedRevealKeys,
                      },
                    }
                  : {}),
                characterEntities: activeChars,
                characterCards:
                  input.planningSnapshot?.activeCharacterCards ??
                  input.draft.authorProfile.characterCards,
                ...(input.unintroducedCharacterIds?.length
                  ? { unintroducedCharacterIdsMustRotateIn: input.unintroducedCharacterIds }
                  : {}),
                ...(input.steeringPatch &&
                (input.steeringPatch.bannedFormulaLoops.length > 0 ||
                  input.steeringPatch.staleThreadReminders.length > 0 ||
                  input.steeringPatch.extraCooledPhrases.length > 0)
                  ? { nextArcSteeringPatchFromBlindAudit: input.steeringPatch }
                  : {}),
                activeStages,
                motifBudget: input.draft.authorProfile.motifBudget,
                narrativeFocus: input.draft.authorProfile.narrativeFocus,
                keyEventPolicies:
                  input.draft.authorProfile.keyEventPolicies ??
                  input.planningSnapshot?.keyEventPolicies,
                outlineRegistry:
                  input.outlineRegistry ?? input.planningSnapshot?.outlineRegistry,
                activeForeshadowing:
                  input.planningSnapshot?.activeForeshadowing ??
                  input.draft.seedForeshadowing,
                ...(input.planningSnapshot?.awakenedVaultHooks?.length
                  ? { awakenedVaultHooks: input.planningSnapshot.awakenedVaultHooks }
                  : {}),
                ...(input.narrativeObligations?.length
                  ? {
                      narrativeObligationsMustScheduleOrResolve:
                        input.narrativeObligations.map((o) => ({
                          obligationId: o.obligationId,
                          summary: o.summary,
                          dueByChapter: o.dueByChapter,
                          status: o.status,
                        })),
                    }
                  : {}),
                templateStructuralRules: input.template.structuralRules,
                ...(input.draft.truthBible ?? input.draft.bookRoadmap.truthBible
                  ? {
                      truthBible:
                        input.draft.truthBible ?? input.draft.bookRoadmap.truthBible,
                    }
                  : {}),
              }),
            ]
              .filter(Boolean)
              .join("\n")
          : [
              `【接续生成第 ${batchIdx + 1}/${batches.length} 批：Ch.${start}..${end}】`,
              timingNote,
              `本批只需输出 Ch.${start}..${end} 共 ${end - start + 1} 张章卡，严禁重复已分配 Delta ID [${Array.from(allocated).join(", ")}]。`,
              `剩余待分配幕级 Delta：\n${JSON.stringify(availableArcDeltaIds)}`,
              `当前已建立轨道终点：\n${renderPlanningTrackLedger(contextCards) || "（沿用上一批状态）"}`,
              "请紧接上一批末章的时间、舞台与剧情因果，输出 { \"cards\": [...] } 单行紧凑合法 JSON。",
            ].join("\n");

      const parsed = await session.turnStructuredJson<{
        cards: ChapterOutlineCard[];
      }>({
        userPrompt: turnPrompt,
        validate: (raw) =>
          validateOutlineCardsOutput<{ cards: ChapterOutlineCard[] }>(
            raw,
            [],
            { protagonistEntityId },
          ),
        signal: input.signal,
      });

      const batchCards = parsed.cards.map((c) => {
        const st = c.targetStoryTime!;
        return {
          ...c,
          targetStoryTime: {
            ...st,
            periodOrder:
              typeof st.periodOrder === "number"
                ? st.periodOrder
                : inferStoryPeriodOrder(st),
          },
          emotionTarget: {
            ...c.emotionTarget,
            chapterNumber: c.emotionTarget.chapterNumber ?? c.chapterNumber,
            intensity: c.emotionTarget.intensity as 1 | 2 | 3 | 4 | 5,
          },
        };
      });
      cards.push(...batchCards);
      for (const deltaId of batchCards.flatMap((card) =>
        (card.plannedDeltas ?? []).map((delta) => delta.id),
      )) {
        if (deltaId && deltaId !== "NEW_LOCAL") allocated.add(deltaId);
      }
    }

    return {
      cards: cards.sort((left, right) => left.chapterNumber - right.chapterNumber),
      session,
    };
  }

  /**
   * Visible-context whitelisted field-level card patcher.
   * - When `session` is provided (Stage 1 deterministic repair): runs a cheap in-session turn
   *   with Prompt Cache hit to patch specific fields/deltas cleanly.
   * - When `session` is omitted (Stage 2 post-semantic-audit repair): launches a clean isolated
   *   patcher session to avoid self-anchoring on earlier draft history.
   * Always supplies the FULL current JSON of affected chapters and their immediate neighbors.
   */
  async runOutlineCardPatcher(input: {
    cards: ChapterOutlineCard[];
    violations: Array<{
      ruleId: string;
      chapterNumber?: number;
      severity: "blocker" | "warning";
      path?: string;
      message: string;
      evidence?: string;
    }>;
    worldSnapshot: string;
    arcTextureAndEngineContract?: string;
    allowedStageIds: string[];
    activeStages: StageLocationSpec[];
    availableArcDeltaIds?: Array<Record<string, unknown>>;
    characterIds: string[];
    facetRegistry: FacetDefinition[];
    keyEventPolicies?: NarrativeKeyEventPolicy[];
    session?: ScopedAgentSession;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<OutlineCardPatchPayload> {
    const flaggedChapters = new Set<number>(
      input.violations
        .map((v) => v.chapterNumber)
        .filter((ch): ch is number => typeof ch === "number"),
    );
    // Also include any chapter numbers referenced inside violation messages/evidence (e.g. "已在第 38 章达到 confirmed")
    // so cross-chapter conflicts inside the same arc give the Patcher full JSON visibility of BOTH chapters.
    const arcChapterSet = new Set(input.cards.map((c) => c.chapterNumber));
    for (const v of input.violations) {
      const text = `${v.message ?? ""} ${v.evidence ?? ""}`;
      for (const m of text.matchAll(/(?:第\s*(\d+)\s*章|Ch\.?\s*(\d+))/gi)) {
        const refCh = Number(m[1] ?? m[2]);
        if (arcChapterSet.has(refCh)) {
          flaggedChapters.add(refCh);
        }
      }
    }
    // Include flagged chapters + immediate neighbors (ch-1, ch+1); if arc-level issue has no chapterNumber, include all arc cards.
    const visibleChapters = new Set<number>();
    if (flaggedChapters.size === 0) {
      for (const c of input.cards) visibleChapters.add(c.chapterNumber);
    } else {
      for (const ch of flaggedChapters) {
        visibleChapters.add(ch - 1);
        visibleChapters.add(ch);
        visibleChapters.add(ch + 1);
      }
    }
    const visibleCards = input.cards.filter((c) =>
      visibleChapters.has(c.chapterNumber),
    );
    const facetEnumSummary = input.facetRegistry
      .filter((f) => f.valueType === "ordered_enum" && f.orderedValues?.length)
      .map((f) => `- ${f.facetKey}: [${f.orderedValues!.join(" -> ")}]`)
      .join("\n");

    const patchInstructions = [
      "【白名单字段级 Patch 修复任务】",
      "你必须基于下方给出的【当前完整章卡 JSON】与【宿主确定性状态快照】，只输出需要修改的字段级 Patch，绝不重写无关章节，绝不编造不存在的实体或舞台 ID。",
      "输出严格合法的单行紧凑 JSON：{ \"patches\": [ { \"chapterNumber\": 4, \"setFields\": {...}, \"clearFields\": [...], \"upsertDeltas\": [...], \"removeDeltaIds\": [...], \"upsertRevealUpdates\": [...], \"removeRevealTopicKeys\": [...] } ] }",
      "- 只放真正要改的章节与字段：改摘要/舞台/时间/节奏/情绪/关键事件戏核放 setFields；删除多余可选键放 clearFields；新增或按 id 覆盖某条 Delta 放 upsertDeltas（fromState 由宿主自动回填，只需给 id/dimension/subjectId/toState/toStateKey/irreversibility/costOrTrigger/trackKey/objectId/facetKey）；删除错误 Delta 放 removeDeltaIds；改读者轨揭示放 upsertRevealUpdates / removeRevealTopicKeys。",
      "- 修改 summary、stageId 或 costOrTrigger 中的任何事实口径时，**必须同轮检查并同步更新该章所有 plannedDeltas[].toState 与 costOrTrigger**，确保 summary、toState、costOrTrigger、stageId 四者措辞与事实口径完全一致，严禁只改 summary 留下旧 toState 导致残余自相矛盾！",
      "- relationship Delta 必须带 objectId 与 facetKey（acquaintance 或 trust）；knowledge Delta 必须带 trackKey 与合法 toStateKey（aware/suspected/believed/confirmed/refuted）且严格递增；**dimension=\"facet\"（如 cultivation_rank 或注册为 ordered_enum 的 trust）时，toState 与 toStateKey 必须精确填写合法枚举值本身（如 \"练气后期\" 或 \"tested\"），把具体事件经过写进 costOrTrigger，绝不可把中文长句塞进 toState！**",
      facetEnumSummary ? `合法 Facet 枚举：\n${facetEnumSummary}` : "",
      input.availableArcDeltaIds?.length
        ? "- 【硬性 Delta 守恒】availableArcDeltaIds 中非 elastic 的本幕 requiredDeltas / 结转 Delta 必须始终至少被一张章卡以同 id 承载：若为消除问题需要从某章 removeDeltaIds 或改写其主体/对象/目标态，必须在同一轮 Patch 中把该 id 以原规格 upsert 到本幕另一合适章节（并同步该章 summary/costOrTrigger 的因果依据），严禁让硬性 Delta 凭空消失。"
        : "",
      "",
      "【待逐条清零的问题清单】",
      ...input.violations.map(
        (v, idx) =>
          `${idx + 1}. [${v.severity.toUpperCase()}][${v.ruleId}] Ch.${v.chapterNumber ?? "全幕"}${v.path ? ` (${v.path})` : ""}：${v.message}${v.evidence ? `｜证据：${v.evidence}` : ""}`,
      ),
      "",
      "【宿主确定性状态快照】",
      input.worldSnapshot || "（暂无历史轨道）",
      ...(input.arcTextureAndEngineContract
        ? ["", "【世界内生质感与本幕冲突引擎硬契约（修补时严禁串味或退回查账套路）】", input.arcTextureAndEngineContract]
        : []),
      "",
      "【相关章卡完整当前 JSON（修改依据）】",
      JSON.stringify(visibleCards),
      "",
      "【合法外键约束】",
      JSON.stringify({
        allowedStageIds: input.allowedStageIds,
        stages: input.activeStages.map((s) => ({
          id: s.entityId,
          name: s.name,
          restricted: Boolean(s.discoveryPredicates?.length),
          connections: s.connections,
        })),
        characterIds: input.characterIds,
        ...(input.availableArcDeltaIds?.length
          ? { availableArcDeltaIds: input.availableArcDeltaIds }
          : {}),
        ...(input.keyEventPolicies?.length
          ? { keyEventPolicies: input.keyEventPolicies }
          : {}),
      }),
    ]
      .filter(Boolean)
      .join("\n");

    if (input.session) {
      return await input.session.turnStructuredJson<OutlineCardPatchPayload>({
        userPrompt: patchInstructions,
        validate: validateOutlineCardPatchOutput,
        signal: input.signal,
      });
    }

    return await this.invoker.runIsolatedStructuredJson<OutlineCardPatchPayload>({
      role: "outlinePlanner",
      baseSystemPrompt: [
        "你是超长篇小说大纲精确外科修复师（Outline Card Patcher）。",
        "你不重新发明整幕剧情，只根据独立复核证据与完整当前章卡 JSON，输出最小、最精准的白名单字段级 Patch JSON。",
        "严禁只改标题敷衍，必须从因果、地点、在场依据、状态轨道或反派/主角动机层面彻底消除每一条问题，并保证不破坏相邻章节的衔接。",
      ].join("\n"),
      userPrompt: patchInstructions,
      validate: validateOutlineCardPatchOutput,
      signal: input.signal,
      onStream: input.onStream,
    });
  }

  // ==========================================================================
  // 1.8 ArcPlanner (v8 Plan A: Intra-Volume Rolling Arc Generator)
  // ==========================================================================

  async runArcPlanner(input: {
    planningSnapshot: PlanningCanonSnapshot;
    template: GenreBeatTemplate;
    facetRegistry: FacetDefinition[];
    targetVolume: VolumePlan;
    targetChapterRange: [number, number];
    nextArcOrderInVolume: number;
    existingArcsInVolume: ArcPlan[];
    authorHint?: string;
    repairFeedback?: string[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    arcPlan: ArcPlan;
    newEntities: EntityRecord[];
    newStages: StageLocationSpec[];
    newForeshadowing: ForeshadowingRecord[];
  }> {
    const [startCh, endCh] = input.targetChapterRange;
    const span = endCh - startCh + 1;
    const canonicalArcId = formatCanonicalArcId(
      input.targetVolume.volumeNumber,
      input.nextArcOrderInVolume,
    );
    const prevArc =
      input.existingArcsInVolume[input.existingArcsInVolume.length - 1];
    const startDay = Math.max(
      input.planningSnapshot.currentStoryTime?.day ?? 1,
      prevArc?.timeSpanBudget
        ? prevArc.timeSpanBudget.expectedEndDay
        : input.targetVolume.timeSpanBudget?.expectedStartDay ?? 1,
    );
    const volTargetEndDay =
      input.targetVolume.plannedExpectedEndDay ??
      input.targetVolume.timeSpanBudget?.expectedEndDay ??
      startDay + 60;
    const remainingChInVol = Math.max(
      span,
      input.targetVolume.chapterRange[1] - startCh + 1,
    );
    const remainingVolDays = Math.max(15, volTargetEndDay - startDay);
    const exampleArcSpan = Math.max(
      5,
      Math.round((remainingVolDays * span) / remainingChInVol),
    );
    const exampleArcEndDay = Math.min(volTargetEndDay, startDay + exampleArcSpan);

    const facetEnumSummary = input.facetRegistry
      .filter((f) => f.valueType === "ordered_enum" && f.orderedValues?.length)
      .map((f) => `- facetKey="${f.facetKey}": [${f.orderedValues!.join(" -> ")}]`)
      .join("\n");

    const parsed = await this.invoker.runIsolatedStructuredJson<{
      arcPlan: Omit<ArcPlan, "effectiveFromChapter" | "revisionVersion"> & {
        arcId?: string;
      };
      newEntities?: Array<{
        id: string;
        type: EntityRecord["type"];
        canonicalName: string;
        aliases?: string[];
        gender?: EntityRecord["gender"];
        tier: EntityRecord["tier"];
        briefCard: string;
      }>;
      newStages?: Array<{
        entityId: string;
        name: string;
        category: string;
        sensoryDetails: string[];
        dramaticAffordance: string;
      }>;
      newForeshadowing?: Array<{
        id?: string;
        title: string;
        type?: ForeshadowingRecord["type"];
        plantedSummary: string;
        involvedEntityIds?: string[];
        expectedPayoffMinChapter?: number;
        expectedPayoffMaxChapter?: number;
        priority?: ForeshadowingRecord["priority"];
      }>;
    }>({
      role: "outlinePlanner",
      validate: (raw) => validateArcPlanOutput(raw),
      baseSystemPrompt: [
        "你是超长篇小说卷内滚动幕规划师（ArcPlanner）。基于当前真实 Canon 快照（PlanningCanonSnapshot）与本卷剩余里程碑，为当前卷规划下一幕完整、可执行、可对账的 `ArcPlan`（只输出单行紧凑合法 JSON）。",
        "【硬性契约（严格机检）】",
        `1. 幕坐标与冲突引擎轮换锁定：volumeNumber=${input.targetVolume.volumeNumber}，chapterRange 必须严格为 [${startCh}, ${endCh}]（共 ${span} 章），arcId 填 "${canonicalArcId}"。**必须填写 \`conflictEngine\`（仅限 [${CONFLICT_ENGINE_IDS.join(" | ")}] 之一）与 \`protagonistOutcome\`（[decisive_win | costly_advance | partial_setback | strategic_retreat] 之一）**，严格服从 \`planningSnapshot.conflictEngineGuard\`：${input.planningSnapshot.conflictEngineGuard?.guidanceNote ?? "严禁与上幕重复引擎，并打破单一惨胜节奏"}。`,
        input.planningSnapshot.worldMediumAnchor || input.planningSnapshot.diegeticGrammar
          ? `1.5 世界内生质感红线（严禁金融/赛博/工商审计串味！）：${renderArcTextureAndEngineContract({
              worldMediumAnchor: input.planningSnapshot.worldMediumAnchor,
              diegeticGrammar: input.planningSnapshot.diegeticGrammar,
            })}`
          : "",
        `2. 变化量与结转承接：requiredDeltas 条数精确控制在 ${span} ~ ${span + 1} 条（不要堆过多冗余条目导致结构遗漏），至少 60% 为 irreversible 或 info_shift；每条 dimension 仅限 [relationship | knowledge | belief | location | possession | standing | vitality | facet] 之一；若输入中存在 \`carryoverDeltas\`，须承接并保留原 id，同时填入 \`carryoverDeltaIds\`；${
          input.planningSnapshot.remainingVolumeMilestones.length > 0
            ? "并至少推进 1 条本卷 `remainingVolumeMilestones`；承接里程碑的 Delta 必须在该 Delta 的 `fulfillsMilestoneIds` 中显式填写对应里程碑 ID，禁止只复制里程碑文本而丢失血缘。"
            : "本卷 `remainingVolumeMilestones` 已全部提前达成，**严禁重复安排已达成的境界突破或旧里程碑**，改聚焦收束本卷残余伏笔、反派反制后果、人物关系定型与下一卷过渡引子。"
        }注意：exitGoal / emotionCurve / stageRotation / timeSpanBudget 必须全部写在 arcPlan 对象内部！`,
        "2.1 承重状态轨道：knowledge / relationship / belief Delta 必须带稳定 trackKey/fromStateKey/toStateKey；知识用 unknown/aware/suspected/believed/confirmed/refuted，相遇历史用 facetKey=acquaintance 与 unmet/acquainted/identified，动态信任统一 facetKey=trust 且 objectId=关系另一方。facet 里程碑也必须带 trackKey（通常等于 facetKey）及与 fromState/toState 对应的 fromStateKey/toStateKey。章卡阶段会另补 causedByEventKeys，本幕不要虚构事件 ID。",
        "3. 确定性起止谓词：必须提供 1~3 条 `entryPredicates` 与 `exitPredicates`（使用真实 entityId 与通用谓词/已注册 custom_facet），供幕末确定性对账。",
        "4. 逐章情绪波形与舞台轮换：`emotionCurve` 长度必须等于本幕章数（每章含 chapterNumber、primaryEmotion、intensity 1..5、readerPayoff），至少 1 个峰值 >= 4 且不能连平 3 章；`stageRotation.allowedStageIds` 必须来自现有 `activeStages` 或本次 `newStages`（至少 2~4 个不同舞台）。",
        "5. 时间预算连续：`timeSpanBudget.expectedStartDay` 必须从当前故事时间 / 上幕终点（Day >= " +
          startDay +
          `）自然衔接，本卷规划终点为 Day ${volTargetEndDay}（尚余约 ${remainingVolDays} 天，按本幕篇幅建议推进约 ${exampleArcSpan} 天至 Day ${exampleArcEndDay} 左右；若处于大跨度修仙/长周期阶段，请在幕内合理安排 time_jump_montage / routine_skip，严禁把数年跨度压缩成十几天），严禁倒退或超出本卷终点预算；使用月度日历时必须同时填 startCalendarMonth/endCalendarMonth，标签只作展示。`,
        "6. 严禁复活亡者：禁止在任何字段中引用 `deceasedEntityIds` 内的实体。若本幕切入全新小世界/新地图（如快穿新副本、跨洲新舞台），可在 `newStages`、`newEntities`（仅建本幕关键配角/目标物/势力）与 `newForeshadowing` 中增量注册，新实体 ID 必须带清晰前缀且不与已有冲突。新增舞台必须用 connections 声明与既有舞台的双向连接（toStageId + minTravelMinutes），受限地点用结构化 discoveryPredicates（含 objectEntityId=受限舞台ID），且首次使用前必须安排满足谓词的 knowledge Delta；开局已知普通舞台不加发现锁。",
        facetEnumSummary
          ? `7. Facet 合法枚举红线：\n${facetEnumSummary}`
          : "",
        input.planningSnapshot.planningSkillGuidance
          ? `\n${input.planningSnapshot.planningSkillGuidance}`
          : "",
        input.repairFeedback?.length
          ? `\n【上一轮幕规划门禁未通过项（必须全部修复！）】\n${input.repairFeedback.map((s) => `- ${s}`).join("\n")}`
          : "",
        "输出紧凑单行合法 JSON，**必须严格按以下精确字段名输出**（尤其是 entryPredicates/exitPredicates 的 subjectId/predicate/op/expectedValue/label 与 requiredDeltas 的 fromState/toState/costOrTrigger）：",
        JSON.stringify({
          arcPlan: {
            arcId: canonicalArcId,
            volumeNumber: input.targetVolume.volumeNumber,
            title: "本幕标题",
            chapterRange: [startCh, endCh],
            coreProblem: "本幕核心冲突与任务目标",
            conflictEngine:
              input.planningSnapshot.conflictEngineGuard?.recommendedEnginesForNextArc[0] ??
              "expedition_discovery",
            protagonistOutcome:
              input.planningSnapshot.conflictEngineGuard?.usedOutcomesInCurrentVolume.length === 1 &&
              input.planningSnapshot.conflictEngineGuard.usedOutcomesInCurrentVolume[0] ===
                "costly_advance"
                ? "decisive_win"
                : "costly_advance",
            expectedPayoffForeshadowingIds: [],
            expectedPlantForeshadowingTitles: ["新埋伏笔标题"],
            exitGoal: "出幕时必须达成的不可逆局面",
            carryoverDeltaIds: input.planningSnapshot.carryoverDeltas.map((d) => d.id),
            requiredDeltas: [
              {
                id: "NEW_ARC_DELTA_1",
                fulfillsMilestoneIds:
                  input.planningSnapshot.remainingVolumeMilestones[0]
                    ? [input.planningSnapshot.remainingVolumeMilestones[0].id]
                    : [],
                dimension: "knowledge",
                subjectId:
                  input.planningSnapshot.activeEntities.find((e) => e.type === "character")?.id ??
                  "char_lead_a",
                fromState: "入幕前状态",
                toState: "本幕完成后状态",
                irreversibility: "irreversible",
                costOrTrigger: "推动该变化的事件与代价",
                trackKey: "sample_knowledge_topic",
                fromStateKey: "unknown",
                toStateKey: "confirmed",
                source: "agent_proposed",
              },
            ],
            entryPredicates: [
              {
                id: "pred_in_1",
                subjectId:
                  input.planningSnapshot.activeEntities.find((e) => e.type === "character")?.id ??
                  "char_lead_a",
                predicate: "lifecycle",
                op: "eq",
                expectedValue: "active",
                label: "核心角色存活入场",
              },
            ],
            exitPredicates: [
              {
                id: "pred_out_1",
                subjectId:
                  input.planningSnapshot.activeEntities.find((e) => e.type === "character")?.id ??
                  "char_lead_a",
                predicate: "lifecycle",
                op: "eq",
                expectedValue: "active",
                label: "完成撤离/目标并存活出幕",
              },
            ],
            emotionCurve: [
              {
                chapterNumber: startCh,
                primaryEmotion: "开局试探",
                intensity: 3,
                readerPayoff: "建立本幕压迫感",
              },
            ],
            stageRotation: {
              allowedStageIds: input.planningSnapshot.activeStages
                .slice(0, 3)
                .map((s) => s.entityId),
              maxConsecutiveSameStage: 2,
            },
            timeSpanBudget: {
              expectedStartDay: startDay,
              expectedEndDay: exampleArcEndDay,
              startCalendarLabel: `第${startDay}天`,
              endCalendarLabel: `第${exampleArcEndDay}天`,
              rationale: "衔接上幕时间并按本卷总跨度比例推进本幕周期",
            },
          },
          newEntities: [
            {
              id: `char_v${input.targetVolume.volumeNumber}_a${input.nextArcOrderInVolume}_1`,
              type: "character",
              canonicalName: "本幕新登场配角名（若无新增可留空数组[]；type仅限 character|faction|location|artifact|concept；严禁复用已有实体或已死亡角色重名）",
              gender: "female",
              tier: "supporting",
              briefCard: "一句话定位与筹码（character 必须明确 gender: male|female|other）",
            },
          ],
          newStages: [
            {
              entityId: `loc_v${input.targetVolume.volumeNumber}_a${input.nextArcOrderInVolume}_1`,
              name: "本幕新舞台名（若复用现有舞台可留空数组[]；有新增时必填 entityId 且 sensoryDetails 至少2条）",
              category: "任务现场",
              zoneGroup: `world_v${input.targetVolume.volumeNumber}`,
              connections: [
                {
                  toStageId:
                    input.planningSnapshot.activeStages[0]?.entityId ??
                    "loc_existing_stage",
                  minTravelMinutes: 60,
                },
              ],
              discoveryPredicates: [
                {
                  id: "disc_example_optional_remove_if_public",
                  subjectId:
                    input.planningSnapshot.activeEntities.find(
                      (entity) => entity.tier === "protagonist",
                    )?.id ?? "char_protagonist",
                  predicate: "knows",
                  objectEntityId: `loc_v${input.targetVolume.volumeNumber}_a${input.nextArcOrderInVolume}_1`,
                  op: "exists",
                  label: "仅限受限地点：首次使用前必须已有对应 knowledge Delta；普通公开舞台请删除 discoveryPredicates 或留空数组",
                },
              ],
              sensoryDetails: ["具象感官细节1", "具象感官细节2"],
              dramaticAffordance: "适合潜入/交锋/撤离的戏剧功能（多区/多世界题材必填 zoneGroup 区分主空间与位面）",
            },
          ],
          newForeshadowing: [
            {
              title: "本幕新埋伏笔标题（若无新增可留空数组[]）",
              type: "mystery",
              plantedSummary: "埋设内容简述",
              involvedEntityIds: [
                input.planningSnapshot.activeEntities.find((e) => e.type === "character")?.id ??
                  "char_lead_a",
              ],
              priority: "arc",
            },
          ],
        }),
      ]
        .filter(Boolean)
        .join("\n"),
      userPrompt: JSON.stringify({
        targetVolume: input.targetVolume,
        targetChapterRange: input.targetChapterRange,
        canonicalArcId,
        expectedMinStartDay: startDay,
        existingArcsSummary: input.existingArcsInVolume.map((a) => ({
          arcId: a.arcId,
          title: a.title,
          chapterRange: a.chapterRange,
          conflictEngine: a.conflictEngine,
          protagonistOutcome: a.protagonistOutcome,
          coreProblem: a.coreProblem,
          exitGoal: a.exitGoal,
          timeSpanBudget: a.timeSpanBudget,
        })),
        planningSnapshot: input.planningSnapshot,
        template: {
          templateId: input.template.templateId,
          genreLabel: input.template.genreLabel,
          structuralRules: input.template.structuralRules,
        },
        ...(input.authorHint ? { authorHint: input.authorHint } : {}),
      }),
      signal: input.signal,
      onStream: input.onStream,
    });

    const arcPlan: ArcPlan = {
      ...parsed.arcPlan,
      arcId: canonicalArcId,
      volumeNumber: input.targetVolume.volumeNumber,
      chapterRange: [startCh, endCh],
      expectedPayoffForeshadowingIds:
        parsed.arcPlan.expectedPayoffForeshadowingIds ?? [],
      expectedPlantForeshadowingTitles:
        parsed.arcPlan.expectedPlantForeshadowingTitles ?? [],
      effectiveFromChapter: startCh,
      revisionVersion: 1,
      reconciliationStatus: "pending",
      emotionCurve: (parsed.arcPlan.emotionCurve ?? []).map((e, idx) => ({
        ...e,
        chapterNumber: e.chapterNumber ?? startCh + idx,
        intensity: e.intensity as 1 | 2 | 3 | 4 | 5,
      })),
    };

    const newEntities: EntityRecord[] = (parsed.newEntities ?? []).map((e) => ({
      id: e.id,
      type: e.type,
      canonicalName: e.canonicalName,
      aliases: e.aliases ?? [],
      ...(e.gender ? { gender: e.gender } : {}),
      tier: e.tier,
      lifecycle: "active",
      scopeVolume: input.targetVolume.volumeNumber,
      firstSeenChapter: startCh,
      lastSeenChapter: startCh,
      briefCard: e.briefCard,
    }));

    const newStages: StageLocationSpec[] = (parsed.newStages ?? []).map((s) => ({
      ...s,
      source: "agent_proposed",
    }));

    const newForeshadowing: ForeshadowingRecord[] = (
      parsed.newForeshadowing ?? []
    ).map((f) => ({
      id: f.id || `fs_v${input.targetVolume.volumeNumber}_${randomUUID().slice(0, 6)}`,
      title: f.title,
      type: f.type ?? "mystery",
      plantedChapter: startCh,
      plantedSummary: f.plantedSummary,
      involvedEntityIds: f.involvedEntityIds ?? [],
      ...(f.expectedPayoffMinChapter !== undefined
        ? { expectedPayoffMinChapter: f.expectedPayoffMinChapter }
        : {}),
      ...(f.expectedPayoffMaxChapter !== undefined
        ? { expectedPayoffMaxChapter: f.expectedPayoffMaxChapter }
        : {}),
      status: "open",
      priority: f.priority ?? "arc",
      revealStage: "seeded",
      updates: [],
    }));

    return { arcPlan, newEntities, newStages, newForeshadowing };
  }

  // ==========================================================================
  // 1.9 NextVolumeLayerExpander (v8 Plan A: Dedicated Inter-Volume Fractal Expander)
  // ==========================================================================

  async runNextVolumeLayerExpander(input: {
    balanceSheet: VolumeBalanceSheet;
    planningSnapshot: PlanningCanonSnapshot;
    selectedPitch: GenesisPitchOption;
    template: GenreBeatTemplate;
    facetRegistry: FacetDefinition[];
    targetVolumeNumber: number;
    targetChapterRange: [number, number];
    authorDirection?: string;
    truthBible?: TruthBibleRecord;
    skillGuidance?: string;
    repairFeedback?: string[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    volumePlan: VolumePlan;
    arcPlans: ArcPlan[];
    newStageCatalog: StageLocationSpec[];
    newCharacterCards: CharacterDeepCard[];
    newEntities: EntityRecord[];
    newForeshadowing: ForeshadowingRecord[];
    awakenedVaultIds: string[];
    constitutionPatch?: ConstitutionPatch;
  }> {
    const [volStart, volEnd] = input.targetChapterRange;
    const prevEndDay =
      input.planningSnapshot.currentStoryTime?.day ??
      input.planningSnapshot.currentVolumePlan?.timeSpanBudget?.expectedEndDay ??
      1;
    const phaseTargetDays = input.planningSnapshot.activePhase?.estimatedTimeSpanDays;
    const smoothTargetDays = input.balanceSheet.recommendedTimeSpanDays;
    const dynamicVolSpan = Math.max(
      30,
      Math.round(
        phaseTargetDays && smoothTargetDays
          ? Math.min(phaseTargetDays, smoothTargetDays)
          : (phaseTargetDays ?? smoothTargetDays ?? 120),
      ),
    );
    const dynamicArc1Span = Math.max(5, Math.round(dynamicVolSpan * 0.2));

    const facetEnumSummary = input.facetRegistry
      .filter((f) => f.valueType === "ordered_enum" && f.orderedValues?.length)
      .map((f) => `- facetKey="${f.facetKey}": [${f.orderedValues!.join(" -> ")}]`)
      .join("\n");

    const parsed = await this.invoker.runIsolatedStructuredJson<{
      volumePlan: {
        volumeNumber: number;
        title: string;
        chapterRange: [number, number];
        coreConflict: string;
        climaxTarget: string;
        facetCaps?: Record<string, string | number>;
        relationshipExitGoal?: string;
        phaseIndex?: number;
        milestoneDeltas: StateDeltaSpec[];
        entryPredicates?: VolumePlan["entryPredicates"];
        exitPredicates?: VolumePlan["exitPredicates"];
        timeSpanBudget: NonNullable<VolumePlan["timeSpanBudget"]>;
        primaryConflictEngine?: VolumePlan["primaryConflictEngine"];
        archetypePlan?: VolumePlan["archetypePlan"];
      };
      arcPlans: Array<Omit<ArcPlan, "effectiveFromChapter" | "revisionVersion">>;
      newStageCatalog: Array<{
        entityId: string;
        name: string;
        category: string;
        sensoryDetails: string[];
        dramaticAffordance: string;
      }>;
      newCharacterCards?: CharacterDeepCard[];
      newEntities: Array<Partial<EntityRecord>>;
      newForeshadowing?: Array<Partial<ForeshadowingRecord>>;
      awakenedVaultIds?: string[];
      constitutionPatch?: ConstitutionPatch;
    }>({
      role: "crystallizer",
      validate: (raw) => validateNextVolumeOutput(raw),
      baseSystemPrompt: [
        `你是超长篇小说分形跨卷架构师（Inter-Volume Layer Expander）。现在正在承接第 ${input.balanceSheet.completedVolumeNumber} 卷的《前卷因果与状态交接单》，专门规划**第 ${input.targetVolumeNumber} 卷**（严格覆盖第 ${volStart}..${volEnd} 章），只输出单行紧凑合法 JSON。`,
        "【跨卷铁律（绝不可违反！）】",
        `1. 严禁修改历史卷与宪法：仅规划 volumeNumber=${input.targetVolumeNumber}、chapterRange=[${volStart}, ${volEnd}] 的新卷与新卷**前 2 幕**（**arcPlans 严格只输出 2 幕**，不要一次性输出 3~5 幕，后续幕由卷内 ArcPlanner 滚动生成！每幕 7~10 章，从第 ${volStart} 章连续起排，arcId 用 arc_v${input.targetVolumeNumber}_01 / arc_v${input.targetVolumeNumber}_02；**每幕 \`requiredDeltas\` 条数必须 >= 该幕章数**，例如 8 章的幕至少给 8 条 \`requiredDeltas\`！）。**volumePlan 必填 \`primaryConflictEngine\`（取自 [${CONFLICT_ENGINE_IDS.join(" | ")}] 且严禁复用 \`planningSnapshot.conflictEngineGuard.bannedPrimaryEnginesForNextVolume\`），前两幕各自必填互不相同的 \`conflictEngine\` 与 \`protagonistOutcome\`（且首幕不得复用上卷尾幕引擎）！** 每条 \`requiredDeltas[].dimension\` 与 \`milestoneDeltas[].dimension\` **仅限 [relationship | knowledge | belief | location | possession | standing | vitality | facet] 之一**（严禁自造 debt / cost / status / power 等非标准枚举，题材专属维度一律填 \`"facet"\` 并配 \`facetKey\`！）。严禁覆写全书铁律；若新卷引入新的局部机制，仅可放进可选 \`constitutionPatch\`。`,
        input.planningSnapshot.worldMediumAnchor || input.planningSnapshot.diegeticGrammar
          ? `1.2 世界内生质感红线（绝不可串味为现代金融/工商审计/赛博系统！）：${renderArcTextureAndEngineContract({
              worldMediumAnchor: input.planningSnapshot.worldMediumAnchor,
              diegeticGrammar: input.planningSnapshot.diegeticGrammar,
            })}`
          : "",
        `1.1 承重状态轨道：knowledge / relationship / belief Delta 必须带稳定 trackKey/fromStateKey/toStateKey，知识阶段仅用 unknown/aware/suspected/believed/confirmed/refuted；相遇历史用 facetKey=acquaintance 与 unmet/acquainted/identified，动态信任统一 facetKey=trust 且 objectId=关系另一方；facet 里程碑也带 trackKey 和对应状态键。关键事件策略必须保留并细化 requiredSceneFunctions。`,
        `2. 严禁复活亡者：\`deceasedEntityIds\` 中的角色绝不得出现在新卷阵容、Delta 或伏笔中。`,
        "3. 强制承接跨卷资产：必须延续存活核心角色（`survivingCoreEntities`），并从 `longArcVaultToAwaken` 中至少挑选 1 条主线长伏笔放入 `awakenedVaultIds` 与新卷前 2 幕的回收/推进计划中。",
        "4. 跨卷开放式反同构（绝不换皮复读！）：仔细对照 `recentVolumeArchetypeBlacklist` 中前卷已写过的 `coreResolutionPattern`（破局方式）与 `highFreqMechanicTerms`（高频手段词），**本卷必须彻底避开上一卷的高频手段词并换用全新博弈/破局维度**，并在 `volumePlan.archetypePlan` 中写清 `coreResolutionPattern`、`climaxMechanism` 与 `differentiationNote`（明确对比前卷弃用了什么、本卷新开了什么）。",
        `5. 时间预算连续衔接：\`volumePlan.timeSpanBudget.expectedStartDay\` 必须 >= ${prevEndDay}，本卷建议跨度约 ${dynamicVolSpan} 天（expectedEndDay 约 ${prevEndDay + dynamicVolSpan}，切忌套用 120 天小跨度压缩多年/数十年长周期！），且前两幕的 \`timeSpanBudget\` 连续递进（首幕建议推进约 ${dynamicArc1Span} 天，大跨度周期内自然穿插闭关/行旅/时序跳过，严禁末章突跳凑数）。`,
        "6. 新地图与本卷限定配角：在 `newStageCatalog` 中提供至少 3~6 个本卷新舞台（带 >=2 个感官细节；**若本书已有隔离域划分，每个新舞台必须填写 `zoneGroup: \"world_v" +
          input.targetVolumeNumber +
          "\"` 或 `\"hub\"`**），在 `newEntities` 中提供至少 3~5 名本卷新配角/新势力（**每个 `type=\"character\"` 角色必须填写明确 `gender: \"male\" | \"female\" | \"other\"`**，严禁与历史实体重名，统一由系统打标 `scopeVolume = " +
          input.targetVolumeNumber +
          "` 防串味）。",
        facetEnumSummary
          ? `7. Facet 合法枚举红线：\n${facetEnumSummary}`
          : "",
        input.skillGuidance || input.planningSnapshot.planningSkillGuidance
          ? `\n${input.skillGuidance || input.planningSnapshot.planningSkillGuidance}`
          : "",
        input.repairFeedback?.length
          ? `\n【上一轮跨卷门禁未通过项（必须全部修复！）】\n${input.repairFeedback.map((s) => `- ${s}`).join("\n")}`
          : "",
        "输出紧凑单行合法 JSON，**必须严格按以下精确字段名输出**（volumePlan + 至少 2 幕 arcPlans + 至少 2 个 newStageCatalog + 至少 2 个 newEntities）：",
        JSON.stringify({
          volumePlan: {
            volumeNumber: input.targetVolumeNumber,
            title: `第${input.targetVolumeNumber}卷 新卷标题`,
            chapterRange: [volStart, volEnd],
            coreConflict: "本卷核心主矛盾",
            climaxTarget: "本卷终局高潮目标",
            facetCaps: {},
            relationshipExitGoal: "本卷末核心关系目标",
            phaseIndex: input.planningSnapshot.activePhase?.phaseIndex ?? input.targetVolumeNumber,
            milestoneDeltas: [
              {
                id: "NEW_VOL_M1",
                dimension: "knowledge",
                subjectId:
                  input.balanceSheet.survivingCoreEntities[0]?.id ?? "char_lead_a",
                fromState: "入卷前状态",
                toState: "本卷里程碑状态",
                irreversibility: "irreversible",
                costOrTrigger: "核心转折代价",
              },
              {
                id: "NEW_VOL_M2",
                dimension: "standing",
                subjectId:
                  input.balanceSheet.survivingCoreEntities[0]?.id ?? "char_lead_a",
                fromState: "旧格局",
                toState: "新格局",
                irreversibility: "irreversible",
                costOrTrigger: "卷末高潮代价",
              },
            ],
            entryPredicates: [
              {
                id: "vpred_in_1",
                subjectId:
                  input.balanceSheet.survivingCoreEntities[0]?.id ?? "char_lead_a",
                predicate: "lifecycle",
                op: "eq",
                expectedValue: "active",
                label: "主角存活进入新卷",
              },
            ],
            exitPredicates: [
              {
                id: "vpred_out_1",
                subjectId:
                  input.balanceSheet.survivingCoreEntities[0]?.id ?? "char_lead_a",
                predicate: "lifecycle",
                op: "eq",
                expectedValue: "active",
                label: "主角完成本卷清算存活",
              },
            ],
            timeSpanBudget: {
              expectedStartDay: prevEndDay,
              expectedEndDay: prevEndDay + dynamicVolSpan,
              startCalendarLabel: `第${prevEndDay}天`,
              endCalendarLabel: `第${prevEndDay + dynamicVolSpan}天`,
              rationale: "无缝衔接上卷终点并按全书时间总盘子覆盖本卷跨度",
            },
            primaryConflictEngine:
              input.planningSnapshot.conflictEngineGuard?.recommendedEnginesForNextArc.find(
                (eng) =>
                  !(
                    input.planningSnapshot.conflictEngineGuard
                      ?.bannedPrimaryEnginesForNextVolume ?? []
                  ).includes(eng),
              ) ?? "expedition_discovery",
            archetypePlan: {
              structureArchetype: "与近3卷不同的新结构原型",
              conflictEngine: "新冲突引擎",
              antagonistTactic: "新反派博弈手法",
              payoffStyle: "新爽点兑现方式",
              coreResolutionPattern: "一句话概括本卷主角如何破局（绝不复用上卷套路）",
              climaxMechanism: "本卷高潮反转机制",
              differentiationNote: "明确说明本卷彻底弃用了前卷哪些高频手段，改用什么全新维度破局",
            },
          },
          arcPlans: [
            {
              arcId: formatCanonicalArcId(input.targetVolumeNumber, 1),
              volumeNumber: input.targetVolumeNumber,
              title: "新卷第1幕",
              chapterRange: [volStart, volStart + 8],
              coreProblem: "本幕核心任务",
              conflictEngine:
                input.planningSnapshot.conflictEngineGuard?.recommendedEnginesForNextArc[0] ??
                "expedition_discovery",
              protagonistOutcome: "costly_advance",
              expectedPayoffForeshadowingIds: input.balanceSheet.longArcVaultToAwaken
                .slice(0, 1)
                .map((f) => f.id),
              expectedPlantForeshadowingTitles: ["本卷新伏笔"],
              exitGoal: "出幕局面",
              requiredDeltas: [
                {
                  id: "NEW_A1_D1",
                  dimension: "location",
                  subjectId:
                    input.balanceSheet.survivingCoreEntities[0]?.id ?? "char_lead_a",
                  fromState: "旧舞台",
                  toState: "新卷首舞台",
                  irreversibility: "irreversible",
                  costOrTrigger: "开卷进入新局",
                },
              ],
              emotionCurve: [
                {
                  chapterNumber: volStart,
                  primaryEmotion: "新局压迫",
                  intensity: 3,
                  readerPayoff: "新世界规则展开",
                },
              ],
              stageRotation: {
                allowedStageIds: [`loc_v${input.targetVolumeNumber}_1`, `loc_v${input.targetVolumeNumber}_2`],
                maxConsecutiveSameStage: 2,
              },
              timeSpanBudget: {
                expectedStartDay: prevEndDay,
                expectedEndDay: prevEndDay + dynamicArc1Span,
                startCalendarLabel: `第${prevEndDay}天`,
                endCalendarLabel: `第${prevEndDay + dynamicArc1Span}天`,
              },
            },
          ],
          newStageCatalog: [
            {
              entityId: `loc_v${input.targetVolumeNumber}_1`,
              name: "新舞台1",
              category: "核心区域",
              zoneGroup: `world_v${input.targetVolumeNumber}`,
              sensoryDetails: ["感官细节1", "感官细节2"],
              dramaticAffordance: "适合冲突与潜入",
            },
            {
              entityId: `loc_v${input.targetVolumeNumber}_2`,
              name: "新舞台2",
              category: "外围区域",
              zoneGroup: `world_v${input.targetVolumeNumber}`,
              sensoryDetails: ["感官细节1", "感官细节2"],
              dramaticAffordance: "适合博弈与撤离",
            },
          ],
          newEntities: [
            {
              id: `char_v${input.targetVolumeNumber}_1`,
              type: "character",
              canonicalName: "新卷关键配角1",
              gender: "female",
              tier: "supporting",
              briefCard: "新卷阵营定位与核心筹码",
            },
            {
              id: `char_v${input.targetVolumeNumber}_2`,
              type: "character",
              canonicalName: "新卷关键对手1",
              gender: "male",
              tier: "supporting",
              briefCard: "新卷反派定位与反制手段",
            },
          ],
          newForeshadowing: [],
          awakenedVaultIds: input.balanceSheet.longArcVaultToAwaken
            .slice(0, 1)
            .map((f) => f.id),
        }),
      ]
        .filter(Boolean)
        .join("\n"),
      userPrompt: JSON.stringify({
        targetVolumeNumber: input.targetVolumeNumber,
        targetChapterRange: input.targetChapterRange,
        selectedPitch: input.selectedPitch,
        balanceSheet: input.balanceSheet,
        planningSnapshot: input.planningSnapshot,
        template: {
          templateId: input.template.templateId,
          genreLabel: input.template.genreLabel,
          structuralRules: input.template.structuralRules,
        },
        ...(input.authorDirection ? { authorDirection: input.authorDirection } : {}),
        ...(input.truthBible ? { truthBible: input.truthBible } : {}),
      }),
      signal: input.signal,
      onStream: input.onStream,
    });

    const volumePlan: VolumePlan = {
      volumeNumber: input.targetVolumeNumber,
      title: parsed.volumePlan.title,
      chapterRange: [volStart, volEnd],
      coreConflict: parsed.volumePlan.coreConflict,
      climaxTarget: parsed.volumePlan.climaxTarget,
      facetCaps: parsed.volumePlan.facetCaps ?? {},
      effectiveFromChapter: volStart,
      revisionVersion: 1,
      relationshipExitGoal: parsed.volumePlan.relationshipExitGoal,
      phaseIndex:
        parsed.volumePlan.phaseIndex ??
        input.planningSnapshot.activePhase?.phaseIndex,
      milestoneDeltas: parsed.volumePlan.milestoneDeltas,
      entryPredicates: parsed.volumePlan.entryPredicates,
      exitPredicates: parsed.volumePlan.exitPredicates,
      timeSpanBudget: parsed.volumePlan.timeSpanBudget,
      ...(parsed.volumePlan.primaryConflictEngine
        ? { primaryConflictEngine: parsed.volumePlan.primaryConflictEngine }
        : {}),
      ...(parsed.volumePlan.archetypePlan
        ? { archetypePlan: parsed.volumePlan.archetypePlan }
        : {}),
      status: "active",
    };

    const arcPlans: ArcPlan[] = parsed.arcPlans.map((a, idx) => ({
      ...a,
      arcId: formatCanonicalArcId(input.targetVolumeNumber, idx + 1),
      volumeNumber: input.targetVolumeNumber,
      expectedPayoffForeshadowingIds: a.expectedPayoffForeshadowingIds ?? [],
      expectedPlantForeshadowingTitles: a.expectedPlantForeshadowingTitles ?? [],
      effectiveFromChapter: volStart,
      revisionVersion: 1,
      reconciliationStatus: "pending",
      emotionCurve: (a.emotionCurve ?? []).map((e, eIdx) => ({
        ...e,
        chapterNumber: e.chapterNumber ?? a.chapterRange[0] + eIdx,
        intensity: e.intensity as 1 | 2 | 3 | 4 | 5,
      })),
    }));

    const newStageCatalog: StageLocationSpec[] = parsed.newStageCatalog.map(
      (s) => ({
        ...s,
        source: "agent_proposed",
      }),
    );

    const newEntities: EntityRecord[] = (parsed.newEntities ?? [])
      .filter((e): e is Partial<EntityRecord> & { id: string } => Boolean(e?.id))
      .map((e) => ({
        id: e.id,
        type: inferCanonicalEntityType(
          e.id,
          e.canonicalName ?? e.id,
          e.type ?? "character",
        ),
        canonicalName: e.canonicalName ?? e.id,
        aliases: Array.isArray(e.aliases) ? e.aliases : [],
        ...(e.gender ? { gender: e.gender } : {}),
        tier: e.tier ?? "supporting",
        lifecycle: "active",
        scopeVolume: input.targetVolumeNumber,
        firstSeenChapter: volStart,
        lastSeenChapter: volStart,
        briefCard: e.briefCard ?? e.canonicalName ?? e.id,
      }));

    const newForeshadowing: ForeshadowingRecord[] = (
      parsed.newForeshadowing ?? []
    )
      .filter((f) => Boolean(f?.title))
      .map((f) => ({
        id:
          f.id ||
          `fs_v${input.targetVolumeNumber}_${randomUUID().slice(0, 6)}`,
        title: String(f.title),
        type: f.type ?? "mystery",
        plantedChapter: volStart,
        plantedSummary: f.plantedSummary ?? String(f.title),
        involvedEntityIds: Array.isArray(f.involvedEntityIds)
          ? f.involvedEntityIds
          : [],
        ...(f.expectedPayoffMinChapter !== undefined
          ? { expectedPayoffMinChapter: f.expectedPayoffMinChapter }
          : {}),
        ...(f.expectedPayoffMaxChapter !== undefined
          ? { expectedPayoffMaxChapter: f.expectedPayoffMaxChapter }
          : {}),
        status: "open",
        priority: f.priority ?? "arc",
        revealStage: "seeded",
        updates: [],
      }));

    return {
      volumePlan,
      arcPlans,
      newStageCatalog,
      newCharacterCards: parsed.newCharacterCards ?? [],
      newEntities,
      newForeshadowing,
      awakenedVaultIds: parsed.awakenedVaultIds ?? [],
      constitutionPatch: parsed.constitutionPatch,
    };
  }


  // ==========================================================================
  // 2. CrystallizerAgent (模糊概念 -> 确定性 Schema 结晶器)
  // ==========================================================================

  async runCrystallizer(input: {
    mode: BlueprintRunMode;
    baseChapter: number;
    dialogueHistory: IdeationTurnRecord[];
    intentDelta: AuthorIntentDelta;
    existingConstitution?: ConstitutionRecord;
    existingFacets: FacetDefinition[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<CrystallizedBlueprintDraft> {
    const effectiveFromChapter =
      input.mode === "genesis" ? 0 : input.baseChapter + 1;
    const draft = await this.invoker.runIsolatedStructuredJson<Partial<CrystallizedBlueprintDraft>>({
      role: "crystallizer",
      baseSystemPrompt: [
        "你是超长篇小说设定结晶编译器。将作者模糊意图编译为严格遵循以下字段结构的 CrystallizedBlueprintDraft JSON（只输出合法 JSON）：",
        "- constitution 总字数必须精简（< 1000 tokens），包含 worldLaws, scaleAnchors, protagonistCore, styleGuide, taboos。",
        "- facetRegistry 注册本书特有的动态属性（valueType 仅限 'ordered_enum' | 'number_range' | 'string' | 'json_object'，cardinality 仅限 'single' | 'multi'），如果是 ordered_enum 必须提供 orderedValues 字符串数组，并配置 scaleGovernance（globalCeiling, maxDeltaPerArc, volumeCaps）。",
        "- seedEntities 中必须包含主角（tier: 'protagonist', type: 'character', lifecycle: 'active'）、至少 1 个起始地点（type: 'location'）和初始配角，ID 采用英文下划线如 char_xxx, loc_xxx。",
        "- seedFacts 中 predicate 仅使用 'exists_status' | 'located_at' | 'belongs_to' | 'controls_or_holds' | 'relation' | 'knows' | 'personality_phase' 或 'custom_facet:<facetKey>'，且必须包含 provenance: { sourceChapter: 0, evidenceQuote: '...' }。",
        "JSON 结构模板如下：",
        JSON.stringify(
          {
            effectiveFromChapter,
            authorProfile: {
              coreHooks: ["..."],
              taboos: ["..."],
              narrativePerspective: "第三人称限制视角",
              pacingPreference: "高密度悬念",
              romancePolicy: "无女主",
              toneBenchmarks: ["冷峻"],
              targetTotalChapters: 1000,
              targetChapterWords: { min: 2500, max: 3500 },
              updatedAtChapter: effectiveFromChapter,
            },
            constitution: {
              worldLaws: ["..."],
              scaleAnchors: ["..."],
              protagonistCore: ["..."],
              styleGuide: ["..."],
              taboos: ["..."],
              updatedAtChapter: effectiveFromChapter,
            },
            facetRegistry: [
              {
                facetKey: "power_or_custom_tier",
                label: "题材核心阶位",
                description: "说明",
                targetEntityTypes: ["character"],
                valueType: "ordered_enum",
                orderedValues: ["一阶", "二阶", "三阶", "四阶"],
                cardinality: "single",
                transitionRule: { maxStepJump: 1, requireCausalEvent: true },
                scaleGovernance: {
                  globalCeiling: "四阶",
                  maxDeltaPerArc: 1,
                  volumeCaps: { "1": "二阶" },
                  costSymmetry: "代价说明",
                },
              },
            ],
            bookRoadmap: {
              coreTheme: "核心母题",
              endgameVision: "终局意向",
              majorMysteries: ["终极悬念1"],
              phases: [
                {
                  phaseIndex: 1,
                  title: "第一阶段",
                  estimatedChapterSpan: [1, 100],
                  thematicGoal: "阶段目标",
                  scaleLimitNote: "上限说明",
                },
              ],
              updatedAtChapter: effectiveFromChapter,
            },
            volumePlans: [
              {
                volumeNumber: 1,
                title: "第一卷 卷名",
                chapterRange: [1, 100],
                coreConflict: "本卷核心冲突",
                climaxTarget: "卷末高潮",
                facetCaps: { power_or_custom_tier: "二阶" },
                effectiveFromChapter,
                revisionVersion: 1,
              },
            ],
            arcPlans: [
              {
                arcId: "arc_1_1",
                volumeNumber: 1,
                title: "第一幕 幕名",
                chapterRange: [1, 20],
                coreProblem: "本幕要解决的具体问题",
                expectedPayoffForeshadowingIds: [],
                expectedPlantForeshadowingTitles: ["开篇伏笔"],
                exitGoal: "出幕目标",
                effectiveFromChapter,
                revisionVersion: 1,
              },
            ],
            seedEntities: [
              {
                id: "char_protagonist",
                type: "character",
                canonicalName: "主角名",
                aliases: [],
                tier: "protagonist",
                lifecycle: "active",
                homeRegionId: "loc_start",
                firstSeenChapter: effectiveFromChapter,
                lastSeenChapter: effectiveFromChapter,
                briefCard: "一句话定位",
              },
              {
                id: "loc_start",
                type: "location",
                canonicalName: "起始地点名",
                aliases: [],
                tier: "major",
                lifecycle: "active",
                firstSeenChapter: effectiveFromChapter,
                lastSeenChapter: effectiveFromChapter,
                briefCard: "起始舞台描述",
              },
            ],
            seedFacts: [
              {
                id: "fact_1",
                subjectId: "char_protagonist",
                predicate: "located_at",
                objectEntityId: "loc_start",
                value: "起始地点",
                validFromChapter: effectiveFromChapter,
                validToChapter: null,
                provenance: {
                  sourceChapter: effectiveFromChapter,
                  evidenceQuote: "立项初始设定",
                },
              },
            ],
            seedForeshadowing: [
              {
                id: "fs_init_1",
                title: "伏笔标题",
                type: "mystery",
                plantedChapter: effectiveFromChapter,
                plantedSummary: "伏笔摘要",
                involvedEntityIds: ["char_protagonist"],
                expectedPayoffMinChapter: 10,
                expectedPayoffMaxChapter: 30,
                status: "open",
                priority: "main_plot",
                updates: [],
              },
            ],
            seedWikiPages: [
              {
                entityId: "char_protagonist",
                pageType: "character",
                contentMarkdown: "# 主角名\n\n人物底色与习惯描写",
                personalityPhases: [
                  {
                    phaseIndex: 1,
                    fromChapter: effectiveFromChapter,
                    traitSummary: "初始性格",
                    speechAndBehaviorNote: "言行特征",
                  },
                ],
                tokenEstimate: 50,
                updatedAtChapter: effectiveFromChapter,
                contentHash: "init",
              },
            ],
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          mode: input.mode,
          effectiveFromChapter,
          intentDelta: input.intentDelta,
          dialogueHistory: input.dialogueHistory,
          existingConstitution: input.existingConstitution,
          existingFacets: input.existingFacets,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      effectiveFromChapter,
      authorProfile: {
        coreHooks: draft.authorProfile?.coreHooks ?? input.intentDelta.coreHooks,
        taboos: draft.authorProfile?.taboos ?? input.intentDelta.taboos,
        narrativePerspective:
          draft.authorProfile?.narrativePerspective ?? "第三人称限制视角",
        pacingPreference:
          draft.authorProfile?.pacingPreference ?? "强悬念快节奏",
        romancePolicy: draft.authorProfile?.romancePolicy ?? "无特定限制",
        toneBenchmarks: draft.authorProfile?.toneBenchmarks ?? [],
        targetTotalChapters: draft.authorProfile?.targetTotalChapters ?? 1000,
        targetChapterWords: draft.authorProfile?.targetChapterWords ?? {
          min: 2500,
          max: 3500,
        },
        updatedAtChapter: effectiveFromChapter,
      },
      constitution: {
        worldLaws: draft.constitution?.worldLaws ?? input.intentDelta.loadBearingRules,
        scaleAnchors: draft.constitution?.scaleAnchors ?? ["严禁战力或数值无序膨胀"],
        protagonistCore: draft.constitution?.protagonistCore ?? [],
        styleGuide: draft.constitution?.styleGuide ?? [],
        taboos: draft.constitution?.taboos ?? input.intentDelta.taboos,
        updatedAtChapter: effectiveFromChapter,
      },
      facetRegistry: Array.isArray(draft.facetRegistry) ? draft.facetRegistry : [],
      bookRoadmap: {
        coreTheme: draft.bookRoadmap?.coreTheme ?? "",
        endgameVision: draft.bookRoadmap?.endgameVision ?? "",
        majorMysteries: draft.bookRoadmap?.majorMysteries ?? [],
        phases: draft.bookRoadmap?.phases ?? [],
        updatedAtChapter: effectiveFromChapter,
      },
      volumePlans: Array.isArray(draft.volumePlans) ? draft.volumePlans : [],
      arcPlans: Array.isArray(draft.arcPlans) ? draft.arcPlans : [],
      seedEntities: (Array.isArray(draft.seedEntities) ? draft.seedEntities : []).map(
        (e) => ({
          ...e,
          aliases: Array.isArray(e.aliases) ? e.aliases : [],
          firstSeenChapter: e.firstSeenChapter ?? effectiveFromChapter,
          lastSeenChapter: e.lastSeenChapter ?? effectiveFromChapter,
          briefCard: e.briefCard ?? e.canonicalName,
        }),
      ),
      seedFacts: (Array.isArray(draft.seedFacts) ? draft.seedFacts : [])
        .map((f: any, idx) => ({
          ...f,
          id: f?.id ?? `fact_seed_${idx}`,
          subjectId: String(f?.subjectId ?? f?.entityId ?? "").trim(),
          predicate: String(f?.predicate ?? "").trim() as any,
          value: f?.value ?? f?.objectValue ?? f?.stateValue ?? f?.state ?? "",
          validFromChapter: f?.validFromChapter ?? effectiveFromChapter,
          validToChapter: null,
          provenance: {
            sourceChapter:
              f?.provenance?.sourceChapter ?? effectiveFromChapter,
            evidenceQuote: f?.provenance?.evidenceQuote ?? "立项初始基线设定",
          },
        }))
        .filter((f) => Boolean(f.subjectId && f.predicate && String(f.value ?? "").trim())),
      seedForeshadowing: (Array.isArray(draft.seedForeshadowing)
        ? draft.seedForeshadowing
        : []
      ).map((fs: any, idx) => ({
        ...fs,
        id: fs?.id ?? fs?.foreshadowingId ?? `fs_seed_${idx}`,
        title: String(fs?.title ?? `伏笔 ${idx + 1}`),
        type: fs?.type ?? "mystery",
        plantedChapter: fs?.plantedChapter ?? effectiveFromChapter,
        plantedSummary: String(fs?.plantedSummary ?? fs?.note ?? fs?.title ?? "初始伏笔"),
        involvedEntityIds: Array.isArray(fs?.involvedEntityIds)
          ? fs.involvedEntityIds
          : [],
        expectedPayoffMaxChapter:
          fs?.expectedPayoffMaxChapter ?? fs?.targetResolveChapter,
        status:
          fs?.status === "hinted" ||
          fs?.status === "paid_off" ||
          fs?.status === "abandoned"
            ? fs.status
            : "open",
        priority: fs?.priority ?? "main_plot",
        updates: Array.isArray(fs?.updates) ? fs.updates : [],
      })),
      seedWikiPages: (Array.isArray(draft.seedWikiPages)
        ? draft.seedWikiPages
        : []
      ).map((w) => ({
        ...w,
        personalityPhases: Array.isArray(w.personalityPhases)
          ? w.personalityPhases
          : [],
        tokenEstimate: w.tokenEstimate ?? 50,
        updatedAtChapter: w.updatedAtChapter ?? effectiveFromChapter,
        contentHash: w.contentHash ?? "init",
      })),
    };
  }


  // ==========================================================================
  // 3. CanonReAuditor (前文冲突重审器)
  // ==========================================================================

  async runCanonReAuditor(input: {
    baseChapter: number;
    draft: CrystallizedBlueprintDraft;
    deterministicConflicts: CanonConflictItem[];
    activeIndexText: string;
    relatedExcerpts: string[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<CanonConflictReport> {
    const report = await this.invoker.runIsolatedStructuredJson<Partial<CanonConflictReport>>({
      role: "canonReAuditor",
      baseSystemPrompt: [
        "你是超长篇小说前文一致性重审官。核对拟变更的 CrystallizedBlueprintDraft 是否与第 1..N 章已定稿事实、铁律、伏笔、生死及尺度天花板发生冲突。",
        "只输出合法的 CanonConflictReport JSON，格式如下：",
        JSON.stringify(
          {
            compatible: true,
            items: [
              {
                id: "conflict_1",
                severity: "hard_conflict",
                category: "entity_vital_or_state",
                conflictingChapter: 1,
                evidenceQuote: "原文证据",
                description: "冲突描述",
                blastRadiusEntityIds: ["char_xxx"],
                blastRadiusForeshadowingIds: [],
                suggestedBridge: "建议圆谎方案",
              },
            ],
            recommendedResolution: "diegetic_bridge",
          },
          null,
          2,
        ),
      ].join("\n"),
      systemSections: {
        active_index: input.activeIndexText,
      },
      userPrompt: JSON.stringify(
        {
          baseChapter: input.baseChapter,
          deterministicConflicts: input.deterministicConflicts,
          crystallizedDraft: input.draft,
          relatedExcerpts: input.relatedExcerpts,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const mergedMap = new Map<string, CanonConflictItem>();
    for (const dc of input.deterministicConflicts) {
      mergedMap.set(dc.id, dc);
    }
    for (const item of report.items ?? []) {
      if (item?.id && !mergedMap.has(item.id)) {
        mergedMap.set(item.id, item);
      }
    }
    const allItems = Array.from(mergedMap.values());
    const hasHardConflict = allItems.some(
      (i) => i.severity === "hard_conflict",
    );
    return {
      compatible: !hasHardConflict && report.compatible !== false,
      items: allItems,
      recommendedResolution: report.recommendedResolution,
    };
  }
}
