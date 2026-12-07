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
  formatCanonicalArcId,
  normalizeKeyEventPolicies,
  renderPlanningTrackLedger,
  validateArcPlanOutput,
  validateNextVolumeOutput,
  validateOutlineCardsOutput,
} from "../../outline/index.js";
import {
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  normalizeCanonicalVitalStatus,
} from "../../storage/index.js";
import type { AgentRuntimeInvoker, RoleStreamObserver } from "../agent-invoker.js";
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
    const draft = await this.invoker.runIsolatedStructuredJson<Partial<CrystallizedBlueprintDraft>>({
      role: "crystallizer",
      baseSystemPrompt: [
        "你是超长篇小说六层蓝图建筑师（Blueprint Layer Expander）。请将选定提案与作者种子展开为完整、可直接过确定性槽位门禁 (GenesisSlotGate) 的 CrystallizedBlueprintDraft JSON（只输出合法 JSON）。",
        "【硬性门禁要求 —— 缺少任何一项都会被打回重填！】",
        "1. L0 ReaderContract：必须有 logline、coreEmotionalPayoff、highlightScenes、**worldMediumAnchor（世界观媒介与规则后果锚定：只用 1~2 句话钉死本世界的客观媒介、失败/死亡的真实后果以及生态分化原则！重要防同质化铁律：严禁把任何说话风格、战斗习惯或性格写成“全员统一模板”——例如 VR 网游武侠绝不能写“全员皆为职业高玩、全员报秒算CD/卡判定帧/死战不退”；必须明确写清“全团中真正算冷却盯数据的战术脑最多 1~2 人，其余玩家各有各的玩游戏方式与私心：有人凭手感莽、有人爱惜外观保装备、有人奉命送死当烟雾弹、有人借混乱公报私仇或摸鱼看乐子；战斗写武侠体感与自然玩家口语，严禁把判定帧/耐久百分比/负重98%/金融做空写进铁律！”）**、**namingCulture（贴合世界观媒介的命名文化：若是 VR 网游/游戏题材，必须明文规定“绝大多数玩家起名五花八门、充满现代梗/直白功能/恶趣味或反差感，例如‘不烧不专业’‘轻狂书生’‘池袋第一深情’‘别碰我披风’‘今晚打老虎’等，日常互相叫简称，仅允许极少数老派顶级高手起文雅古风 ID，严禁全员起清一色三字古言假名！”；若是其他题材，则按真实社会阶层与时代习惯分化命名，拒绝流水线撞字假名）**、tabooDirectivePairs（每条 taboo 配对正面替代写法，且禁止在 positiveDirective 中要求高频播报 GCD/判定帧/DKP）。",
        "2. L1 三层立体角色生态（>= 6 名具名角色，坚决防止 3 人孤岛，并拒绝冷面圣人主角）：authorProfile.characterCards 至少包含 4~6 名核心/高光角色并提供完整 **`gender` ('male'|'female')**、**`isSpotlight` (true 标记 4~6 名全书高光角色，强制其名字/ID 读音字形高度区隔、过目不忘)**、**`diegeticNicknamePlan`（可选，为高光角色规划戏内自然生长的外号：`{ nickname, origin: 'called_by_peers' | 'earned_in_scene', triggerOrCallerHint }`——外号只能由他人吐槽叫阵喊出或由现场高光/社死事件催生，严禁写进首次出场旁白！）**、want / fear / misbelief 以及三层心理内核（**`hardBoundary` 极少数底线、`habitualDefense` 高压下容易犯错/嘴硬/护短/冒进的惯性防御、`evolvingMisbelief` 可被现实拷打的可演化误区**）/ stakes / voiceSample——**主角与核心高手严禁写成“语气毫无波澜、从不违约的高冷圣人”，必须有活人脾气、私心、算计或可犯错空间**！同时在 seedEntities 中注册至少 3 名常驻配角（均须注明 `gender`，且严格遵守 `namingCulture`——VR 网游里请大量使用鲜活五花八门的玩家 ID！**所有开篇存活的 seedEntities 必须填 `lifecycle: 'active', firstSeenChapter: 0, lastSeenChapter: 0`，严禁把未来章的死亡/退场结局提前写进初始 `lifecycle: 'deceased'` 或把 `lastSeenChapter` 填成未来章号！**）与主要势力实体（type='faction'）。**【重要防截断分工】若作者要求大群像（如 20 人以上）及完整技能/物品清单，本步只需先建核心 6~8 名人物（含双绝高手与核心推手）+ 势力实体，其余扩员角色及全员详细技能/物品表将由下一阶段的专用批量扩员器自动补齐，严禁在本步塞入 20 人或长篇技能清单导致 JSON 截断！**",
        "3. L2 多维物理舞台（>= 6 个不同场景）：seedEntities 中 type='location' 至少 6 个空间显著不同的地点，且 authorProfile.stageCatalog 至少 6 个，每项必须有 >=2 个非重复 sensoryDetails 与 dramaticAffordance。若作者要求发现锁，discoveryPredicates 必须是结构化 StatePredicateAssertion 数组，开局已知普通舞台留空；connections 必须使用 {toStageId,minTravelMinutes} 双向可达边，禁止自然语言字符串。若作者显式要求关键事件，authorProfile.keyEventPolicies 必须逐项保留 eventKey、章窗、maxOccurrences 与 requiredDeltaTarget，禁止漏成空数组。",
        "4. 文风与意象严格隔离：authorProfile.styleDna（以及 constitution.styleGuide）中**绝不允许出现**任何具体道具或环境意象词（禁止出现：冰咖啡、万宝龙、钢笔、风衣、纽扣、玻璃幕墙、落地窗、暴雨、冷白光等具体名词），只能写句法、叙述距离、对白比例（如 [0.4, 0.55]）与潜台词法则！具体意象必须登记到 authorProfile.motifBudget（至少 3 项，含 maxAppearancesPer30Chapters、cooldownChapters、alternativePool）。",
        `5. L3/L4 节拍包、时间总盘子与 StateDelta 预算：必须绑定模板 "${input.template.templateId}"，确立 authorProfile.timeHorizon（沿用并细化 selectedPitch.timeHorizon，含 totalValue/unit/estimatedTotalDays/startCalendarLabel/rationale），并在 volumePlans 与每个 arcPlan 中分配明确的 timeSpanBudget（expectedStartDay/expectedEndDay/startCalendarLabel/endCalendarLabel）！**跨幕日历必须与天数严格连续**（例如第3幕结束于 Day 450 十一月，第4幕若从 Day 451 开始必须仍是十一月，严禁 1 天跳到次年三月）；同时在主角与核心配角的 seedEntities.briefCard 或 seedFacts 中钉死初始周期锚点（如初始年级/年龄、核心信物唯一来历），防止跨年跳步时身份错乱或信物出现多个互斥出处。facetRegistry 可留空数组 []（系统自动合入模板 Required Facets）。`,
        "6. 全书宏观灯塔 + 第 1 卷前两幕（远粗近细）：若作者指定总章数（如 300 章或 1000 章），`authorProfile.targetTotalChapters` 必须精确填写该章数，`bookRoadmap.phases` 必须覆盖 `1..targetTotalChapters` 的 4~6 个宏大阶段（每阶段带 `estimatedChapterSpan`、`thematicGoal`、`scaleLimitNote` 及 `milestoneDeltas`），`volumePlans` 至少规划第 1 卷（若总章数 >= 120 章，第 1 卷合理定为 50~80 章，后续卷由卷末分形立项动态展开；若总章数 <= 50 章，第 1 卷覆盖全书）。`arcPlans` 至少规划第 1 卷前两幕（如 `arc_v1_01 [1..8]` 与 `arc_v1_02 [9..16]`），每幕章数必须在 6~10 章之间（绝不超过 12 章），配备：`timeSpanBudget`、`requiredDeltas`（条数 >= 本幕章数，至少 60% 为 irreversible 或 info_shift）、`entryPredicates`/`exitPredicates`、逐章 `emotionCurve`（intensity 1..5 波浪起伏，至少 1 个峰值 >=4）、`stageRotation`（allowedStageIds 覆盖多个舞台）。",
        `6.1 承重语义结构：所有 knowledge / relationship / belief 的 milestoneDeltas 与 requiredDeltas 必须带稳定 trackKey/fromStateKey/toStateKey；知识使用 unknown/aware/suspected/believed/confirmed/refuted，相遇历史用 facetKey=acquaintance 与 unmet/acquainted/identified，动态信任统一 facetKey=trust 且 objectId=关系另一方；facet 里程碑也带 trackKey（通常等于 facetKey）和同值状态键。作者显式关键事件必须配置 requiredSceneFunctions，后续章卡将据此提供因果功能链。`,
        `7. 自由发挥与溯源标记：creativeLiberty = "${input.creativeLiberty}"。作者原文给出的约束标 source="author_given"，你补全的主干标 "agent_proposed"，你额外构思的反转/怪癖/渊源/暗线亮点标 "agent_embellished"。JSON 字符串内若需引用请用中文弯引号“”，严禁未转义英文双引号；**必须输出紧凑无缩进 JSON（不要做 2 空格多行美化排版！）**，seedWikiPages 留空 []，每条描述保持凝练（12~35字）。`,
        input.skillGuidance ? `\n${input.skillGuidance}` : "",
        input.slotRepairFeedback?.length
          ? `\n【上一轮槽位门禁未通过项（本轮必须全部修复！）】\n${input.slotRepairFeedback.map((s) => `- ${s}`).join("\n")}`
          : "",
        "JSON 字段骨架示例（保持字段名精确一致）：",
        JSON.stringify(
          {
            effectiveFromChapter,
            authorProfile: {
              coreHooks: ["卖点1"],
              taboos: ["雷区1"],
              narrativePerspective: "第三人称限制视角",
              pacingPreference: "情感拉扯与现实交锋双线并进",
              romancePolicy: "双强拉扯渐进心动",
              toneBenchmarks: ["灵动有呼吸感"],
              targetTotalChapters: 1000,
              targetChapterWords: { min: 2500, max: 3500 },
              updatedAtChapter: effectiveFromChapter,
              templateId: input.template.templateId,
              timeHorizon: input.selectedPitch.timeHorizon ?? {
                totalValue: 12,
                unit: "months",
                estimatedTotalDays: 365,
                startCalendarLabel: "第一年·初秋",
                rationale: "按题材常理规划合理时间跨度",
                source: "agent_proposed",
              },
              readerContract: {
                logline: "一句话高概念卖点",
                coreEmotionalPayoff: "读者核心情绪兑现",
                worldMediumAnchor: "钉死世界媒介底色、角色真实得失筹码与日常行为说话常态（防止题材漂移）",
                namingCulture: "贴合世界观媒介的命名文化（如VR网游绝大多数玩家用五花八门带梗/直白功能ID+日常简称，仅极少数老派高手用文雅字号）",
                highlightScenes: ["名场面1", "名场面2"],
                toneBenchmarks: ["参考质感"],
                tabooDirectivePairs: [
                  {
                    taboo: "禁止廉价降智误会",
                    positiveDirective: "用真实立场冲突与不得不隐瞒的信息差制造两难",
                    source: "agent_proposed",
                  },
                ],
                source: "agent_proposed",
              },
              styleDna: {
                narrativeDistance: "贴近主角主观体感与呼吸节奏的第三人称限制视角",
                dialogueRatioRange: [0.4, 0.55],
                sentenceRhythm: "动作短句推进交锋，情绪转折前保留生活感官停顿",
                sensoryPriority: ["声音温度", "体温与距离", "食物或天气带来的体感"],
                subtextRule: "人物嘴上说正事或斗嘴时，用小动作和停顿暴露真实在乎",
                source: "agent_proposed",
              },
              characterCards: [
                {
                  entityId: "char_lead_a",
                  name: "角色A",
                  gender: "male",
                  isSpotlight: true,
                  diegeticNicknamePlan: {
                    nickname: "戏内自然外号",
                    origin: "called_by_peers",
                    triggerOrCallerHint: "由对手在叫阵或队友在吐槽时自然喊出（绝不写进首次出场旁白）",
                  },
                  roleType: "protagonist",
                  want: "表面欲望",
                  fear: "深层恐惧",
                  misbelief: "开篇认知误区",
                  hardBoundary: "极少数绝不可逾越的底线",
                  habitualDefense: "受挫或高压时最容易触发的防御反应与犯错倾向",
                  evolvingMisbelief: "全书将被现实反复拷打修正的信念",
                  stakes: "输掉的真实代价（紧贴世界媒介）",
                  voiceSample: "一句有辨识度的台词样本",
                  quirkOrSubtext: "自由发挥的鲜活怪癖",
                  source: "author_given",
                },
              ],
              relationshipGraph: [
                {
                  id: "rel_leads",
                  fromEntityId: "char_lead_a",
                  toEntityId: "char_lead_b",
                  relationLabel: "对手兼合作方",
                  entryState: "hostile_strangers",
                  volumeExitTarget: "committed_bond",
                  coreTension: "核心纠葛",
                  source: "agent_proposed",
                },
              ],
              stageCatalog: [
                {
                  entityId: "loc_1",
                  name: "地点1",
                  category: "办公/室内",
                  sensoryDetails: ["细节1", "细节2"],
                  dramaticAffordance: "适合制造何种互动",
                  source: "agent_proposed",
                },
              ],
              motifBudget: [
                {
                  label: "某开篇道具或天气意象",
                  maxAppearancesPer30Chapters: 3,
                  cooldownChapters: 6,
                  alternativePool: ["热茶", "路边糖炒栗子", "走廊声控灯"],
                  source: "agent_proposed",
                },
              ],
              detailBank: ["行业细节1", "生活烟火细节2"],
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
            },
            constitution: {
              worldLaws: ["现实因果"],
              scaleAnchors: ["资金与职位变更严格受现实规则约束"],
              protagonistCore: ["主角底线"],
              styleGuide: ["多用对话交锋与生活感官展现人物心动，避免公文式排比句"],
              taboos: ["禁止工业糖精降智误会"],
              updatedAtChapter: effectiveFromChapter,
            },
            facetRegistry: [],
            bookRoadmap: {
              coreTheme: "核心母题",
              endgameVision: "终局愿景",
              majorMysteries: ["核心谜题1"],
              phases: [
                {
                  phaseIndex: 1,
                  title: "第一卷 破冰与绑定",
                  estimatedChapterSpan: [1, 80],
                  thematicGoal: "从对抗试探到互相托底",
                  scaleLimitNote: "信任度与关系稳步跃迁",
                },
              ],
              updatedAtChapter: effectiveFromChapter,
              templateId: input.template.templateId,
            },
            volumePlans: [
              {
                volumeNumber: 1,
                title: "第一卷 卷名",
                chapterRange: [1, 80],
                coreConflict: "第一卷核心矛盾",
                climaxTarget: "第一卷高潮",
                facetCaps: { intimacy: "committed_bond", trust: 90 },
                effectiveFromChapter,
                revisionVersion: 1,
                relationshipExitGoal: "双方打破误区并公开站队确认关系",
                timeSpanBudget: {
                  expectedStartDay: 1,
                  expectedEndDay: 300,
                  startCalendarLabel: "初秋开学",
                  endCalendarLabel: "次年盛夏",
                  rationale: "横跨十个月以上，避免事件与感情推进压缩进几天",
                },
              },
            ],
            arcPlans: [
              {
                arcId: "arc_1_1",
                volumeNumber: 1,
                title: "第一幕 幕名",
                chapterRange: [1, 8],
                coreProblem: "本幕核心变化问题",
                expectedPayoffForeshadowingIds: [],
                expectedPlantForeshadowingTitles: ["开篇伏笔"],
                exitGoal: "出幕时关系与局势到达何处",
                effectiveFromChapter,
                revisionVersion: 1,
                timeSpanBudget: {
                  expectedStartDay: 1,
                  expectedEndDay: 30,
                  startCalendarLabel: "九月上旬",
                  endCalendarLabel: "十月上旬",
                  rationale: "用一个月建立日常交集与初次心动",
                },
                entryStateSnapshot: { intimacy: "hostile_strangers" },
                exitStateSnapshot: { intimacy: "unspoken_awareness" },
                targetBeatIds: ["status_quo_imbalance", "inciting_collision", "forced_proximity", "first_spark"],
                requiredDeltas: [
                  {
                    id: "delta_1",
                    dimension: "facet",
                    facetKey: "intimacy",
                    subjectId: "char_lead_a",
                    objectId: "char_lead_b",
                    fromState: "hostile_strangers",
                    toState: "wary_allies",
                    irreversibility: "irreversible",
                    costOrTrigger: "共同应对第一次突发危机",
                    source: "agent_proposed",
                  },
                ],
                emotionCurve: [
                  { chapterNumber: 1, primaryEmotion: "锋芒碰撞", intensity: 3, readerPayoff: "初见惊艳" },
                ],
                stageRotation: {
                  allowedStageIds: ["loc_1", "loc_2", "loc_3"],
                  maxConsecutiveSameStage: 2,
                },
                maxChaptersLimit: 12,
              },
            ],
            seedEntities: [
              {
                id: "char_lead_a",
                type: "character",
                canonicalName: "主角A",
                aliases: [],
                tier: "protagonist",
                lifecycle: "active",
                firstSeenChapter: effectiveFromChapter,
                lastSeenChapter: effectiveFromChapter,
                briefCard: "核心主角定位",
              },
              {
                id: "char_support_1",
                type: "character",
                canonicalName: "室友或同门配角1",
                aliases: [],
                tier: "supporting",
                lifecycle: "active",
                firstSeenChapter: effectiveFromChapter,
                lastSeenChapter: effectiveFromChapter,
                briefCard: "常驻生活圈配角（务必注册 >=3 名此类配角进 seedEntities）",
              },
            ],
            seedFacts: [],
            seedForeshadowing: [],
            seedWikiPages: [],
          },
          null,
          2,
        ),
      ]
        .filter(Boolean)
        .join("\n"),
      userPrompt: JSON.stringify(
        {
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
                  "你必须严格落实这份已通过红蓝对抗与盲测验证的 truthBible：1) 把 coreRuleExploits 与 sides 双阴谋写进 constitution/volumePlans/arcPlans；2) seedForeshadowing 必须显式包含 misdirectionPlan 中的误导伏笔并标明 isMisdirection: true 及 underlyingTruth；3) 核心人物优先取自 castRoleSlots 前 6~8 个主槽位，其余槽位留给批量扩员器。",
              }
            : {}),
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    // Ensure template required facets are always merged into facetRegistry
    const rawFacets = Array.isArray(draft.facetRegistry) ? draft.facetRegistry : [];
    const facetMap = new Map<string, FacetDefinition>();
    for (const f of input.template.requiredFacetSeeds) {
      facetMap.set(f.facetKey, f);
    }
    for (const f of rawFacets) {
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
      volumePlans: Array.isArray(draft.volumePlans) ? draft.volumePlans : [],
      arcPlans: Array.isArray(draft.arcPlans)
        ? draft.arcPlans.map((a, idx) => ({
            ...a,
            timeSpanBudget: a.timeSpanBudget ?? {
              expectedStartDay: idx * 30 + 1,
              expectedEndDay: (idx + 1) * 30,
              startCalendarLabel: `第${idx + 1}阶段初`,
              endCalendarLabel: `第${idx + 1}阶段末`,
            },
          }))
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
          validFromChapter: f?.validFromChapter ?? effectiveFromChapter,
          validToChapter: null,
          provenance: {
            sourceChapter:
              f?.provenance?.sourceChapter ?? effectiveFromChapter,
            evidenceQuote: f?.provenance?.evidenceQuote ?? "立项初始基线设定",
          },
        }))
        .filter((f) => Boolean(f.subjectId && f.predicate)),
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
    const targetArcs =
      input.targetArcs && input.targetArcs.length > 0
        ? input.targetArcs
        : input.draft.arcPlans.slice(0, 2);

    if (!input.singleBatch) {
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
      if (batches.length > 1) {
        const allocated = new Set<string>(input.skipDeltaIds);
        const cards: ChapterOutlineCard[] = [];
        let previousCardsSummary = input.previousCardsSummary;
        for (const batch of batches) {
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
          const repeatedStage = contextCards.length >= 2 &&
            contextCards.at(-1)?.stageId === contextCards.at(-2)?.stageId
            ? contextCards.at(-1)?.stageId
            : undefined;
          const stageOptions = (batch.arc.stageRotation?.allowedStageIds ?? []).filter(
            (stageId) =>
              stageId !== repeatedStage &&
              !(input.draft.authorProfile.stageCatalog ?? [])
                .find((stage) => stage.entityId === stageId)?.discoveryPredicates?.length,
          );
          const stageNote = repeatedStage
            ? `上两章均在 "${repeatedStage}"，本批首章严禁继续使用；可换用已解锁普通舞台 [${stageOptions.join("、")}]，并核对与上一舞台的 connections。`
            : `舞台必须从本幕 allowedStageIds 中选择，并遵守同舞台连续不超过 2 章及发现锁。`;
          const batchTimingNote = `${stageNote}${batch.arc.timeSpanBudget
            ? `本幕完整章窗 Ch.${batch.arc.chapterRange.join("..")}，时间预算 Day ${batch.arc.timeSpanBudget.expectedStartDay}..${batch.arc.timeSpanBudget.expectedEndDay}，平均每章约 ${Math.max(1, Math.round((budgetDays ?? 0) / fullArcChapters))} 天；本批 Ch.${start}..${end} 从 Day ${cards.at(-1)?.targetStoryTime?.day ?? batch.arc.timeSpanBudget.expectedStartDay} 接续，必须合理分配时间，不能全幕只过几日。`
            : "按本幕既有时间坐标连续推进，不得倒退。"}`;
          const generated = await this.runOutlineDryRunner({
            ...input,
            targetArcs: [batchArc],
            startStoryTime: cards.at(-1)?.targetStoryTime ?? input.startStoryTime,
            previousCardsSummary,
            planningTrackLedger: renderPlanningTrackLedger([
              ...(input.previousCandidateCards ?? []),
              ...cards,
            ]),
            singleBatch: true,
            batchMode: true,
            batchTimingNote,
            skipDeltaIds: allocated,
          });
          cards.push(...generated);
          for (const deltaId of generated.flatMap((card) =>
            (card.plannedDeltas ?? []).map((delta) => delta.id),
          )) {
            allocated.add(deltaId);
          }
          previousCardsSummary = [
            previousCardsSummary,
            generated
              .map(
                (card) =>
                  `Ch.${card.chapterNumber}《${card.workingTitle}》: ${card.summary}｜Day=${card.targetStoryTime?.day ?? "?"}｜Delta=[${(card.plannedDeltas ?? []).map((delta) => `${delta.id}:${delta.trackKey ?? delta.dimension} ${delta.fromStateKey ?? delta.fromState} -> ${delta.toStateKey ?? delta.toState}`).join("；")}]`,
              )
              .join("\n"),
          ]
            .filter(Boolean)
            .join("\n");
        }
        return cards.sort((left, right) => left.chapterNumber - right.chapterNumber);
      }
    }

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
    const rawSampleDelta = targetArcs[0]?.requiredDeltas?.find(
      (d) => Boolean(d?.fromState?.trim()) && Boolean(d?.toState?.trim()),
    );
    const sampleDelta = rawSampleDelta
      ? {
          id: rawSampleDelta.id,
          dimension: rawSampleDelta.dimension,
          ...(rawSampleDelta.facetKey ? { facetKey: rawSampleDelta.facetKey } : {}),
          subjectId: rawSampleDelta.subjectId,
          ...(rawSampleDelta.objectId ? { objectId: rawSampleDelta.objectId } : {}),
          fromState: rawSampleDelta.fromState,
          toState: rawSampleDelta.toState,
          irreversibility: rawSampleDelta.irreversibility,
          costOrTrigger: rawSampleDelta.costOrTrigger,
          ...(rawSampleDelta.trackKey ? { trackKey: rawSampleDelta.trackKey } : {}),
          ...(rawSampleDelta.fromStateKey ? { fromStateKey: rawSampleDelta.fromStateKey } : {}),
          ...(rawSampleDelta.toStateKey ? { toStateKey: rawSampleDelta.toStateKey } : {}),
          causedByEventKeys: ["event_main"],
          source: "agent_proposed" as const,
        }
      : undefined;

    const facetEnumSummary = input.draft.facetRegistry
      .filter((f) => f.valueType === "ordered_enum" && f.orderedValues?.length)
      .map((f) => `- facetKey="${f.facetKey}": 仅允许 [${f.orderedValues!.join(" -> ")}]`)
      .join("\n");

    const availableArcDeltaIds = targetArcs.flatMap((a) =>
      (a.requiredDeltas ?? []).map((d) => ({
        arcId: a.arcId,
        id: d.id,
        dimension: d.dimension,
        ...(d.facetKey ? { facetKey: d.facetKey } : {}),
        subjectId: d.subjectId,
        fromState:
          d.fromState?.trim() || `变化前状态(${d.dimension})`,
        toState:
          d.toState?.trim() || `${(d.costOrTrigger ?? "变化后状态").slice(0, 28)}`,
        irreversibility: d.irreversibility,
        costOrTrigger: d.costOrTrigger,
        ...(d.trackKey ? { trackKey: d.trackKey } : {}),
        ...(d.fromStateKey ? { fromStateKey: d.fromStateKey } : {}),
        ...(d.toStateKey ? { toStateKey: d.toStateKey } : {}),
      })),
    ).filter((delta) => !input.skipDeltaIds?.has(delta.id));

    const protagonistEntityId = (input.draft.authorProfile.characterCards ?? [])
      .find((card) => card.roleType === "protagonist")?.entityId;

    const parsed = await this.invoker.runIsolatedStructuredJson<{
      cards: ChapterOutlineCard[];
    }>({
      role: "outlinePlanner",
      validate: (raw) =>
        validateOutlineCardsOutput<{ cards: ChapterOutlineCard[] }>(
          raw,
          input.previousCandidateCards,
          { protagonistEntityId },
        ),
      baseSystemPrompt: (input.batchMode && input.repairViolations?.length ? [
        "你是长程规划局部修复器，只修 targetArcs 指定的违规章卡，不重写整幕，也不追求重新发明剧情。目标是逐条消除给定证据问题，同时保留其他章卡的因果与状态。",
        `【必须逐条修复的具体问题】\n${input.repairViolations.map((v) => `- [${v.ruleId}] Ch.${v.chapterNumber ?? "?"} ${v.message}`).join("\n")}`,
        input.previousCardsSummary
          ? `【前因后果与状态交接】\n${input.previousCardsSummary}`
          : "",
        input.planningTrackLedger
          ? `【已建立状态轨道全史（同一 trackKey 必须从最近终点续写；fromState 不得比既往更早或更含糊，toState 不得重播既有揭示）】\n${input.planningTrackLedger}`
          : "",
        input.batchTimingNote ?? "",
        "输出 { cards: [...] } 单行合法 JSON。每卡必须保留 workingTitle、participantIds、plannedDeltas、signatureActionTags、motifLabelsUsed、hookType、summary、pacingRole、povConfig、timeFlowMode、openingMode、endingMode、targetStoryTime 等全部原字段，未修改字段原样保留；presentation 只能填 onscreen 或 reported_offscreen，绝不能写场景描述。章号、arcId、时间、舞台、POV、事件和 Delta 必须与 targetArcs 及前章状态一致；每章至少一条非 elastic Delta。",
        "knowledge/relationship/belief 的 Delta 必须有 trackKey、fromStateKey、toStateKey、causedByEventKeys，关系 Delta 必须填 objectId=关系另一方；事件在 planningEvents 定义。知识只能来自当前结果事件之前；关系相遇与信任分轨；standing 不得重复获得已有身份。",
        "revealUpdates 必须有 topicKey、readerStageAfter、characterProgress.entityId/stageAfter/sourceEventKey；aware→noticed、suspected/believed→interpreted、confirmed→confirmed。读者与人物分别推进，禁止重复确认或重复取得既有身份。",
        "actorDecisions 只在关键抉择使用：actorId、goal、knownTrackKeys、2~4 个 options、selectedOptionKey、constraints、rationale、resultEventKey。option 必须有 optionKey 与 summary；selectedOptionKey 必须是指向真实 optionKey 的字符串，不是对象或下标；constraints 是数组且不能与 participantIds、planningEvents 或结果事件矛盾；已知轨道必须是 actorId 本人在结果事件前已建立的知识。",
        "凡 requiresCharacterSim=true 的章卡，actorDecisions 不得为空；至少 1 条决策必须给出目标、已知轨道、2~4 个选项、所选选项、约束、理由和 resultEventKey，且选项必须包含已建立知识支持的最低代价路径。",
        `仅关键章的决策示例（普通章必须为 []）：{"requiresCharacterSim":true,"actorDecisions":[{"actorId":"${sampleLeadId}","goal":"在不暴露证据的前提下保住病人和药铺","knownTrackKeys":["sample_knowledge_topic"],"options":[{"optionKey":"safe","summary":"先私下验方再救急","expectedCost":"耽误半日","expectedPayoff":"降低误判"},{"optionKey":"risk","summary":"当场与债主对质并公开验方","expectedCost":"暴露证据来源","expectedPayoff":"立即换取救治机会"}],"selectedOptionKey":"risk","constraints":["病人当夜等不到半日后"],"rationale":"延误风险高于暴露来源，结果事件公开验方的依据","resultEventKey":"event_main"}]}`,
        "舞台连续不超过 2 章，换场必须有非零耗时、连接或显式行程；受限地点每位在场者分别满足准入。情绪强度不能连续 3 章相同或连续高压，动作/揭示不得机械重播。",
        "selectedOption 的结果事件必须兑现选项的行动、代价和结果，不能只写相近效果。不得编造前情、知情人、证据、报名、路线或护住后果。",
        "只输出 cards，不输出解释。不要删除合法旧事件来逃避检查，也不要只改标题/字段外观而不修实际因果。",
      ] : [
        "你是超长篇小说大纲俯瞰排片师（Outline Dry-Runner / outlinePlanner）。在不生成任何正文的前提下，将 targetArcs 展开为逐章 ChapterOutlineCard[]，统筹时间跨度、连续事件簇 vs 跳时间节点、平缓/高潮波形、开篇切入/收尾模式与剧情驱动的视角切换。",
        input.repairViolations?.length
          ? `【本轮优先修复项（只改 targetArcs 指定的违规章段，禁止改崩其他章！）】\n${input.repairViolations.map((v) => `- [${v.ruleId}] ${v.chapterNumber ? `Ch.${v.chapterNumber} ` : ""}${v.message}`).join("\n")}\n必须逐条清零，不得只改标题或元数据。`
          : "",
        input.previousCardsSummary
          ? `【上一版/前批交接（保留合规章，续接状态终点）】\n${input.previousCardsSummary}`
          : "",
        input.planningTrackLedger
          ? `【已建立状态轨道全史（同一 trackKey 必须从最近终点续写；fromState 不得比既往更早或更含糊，toState 不得重播既有揭示；发现/推断新信息前必须有本章亲历事件、在场报告者或既有知识轨道依据）】\n${input.planningTrackLedger}`
          : "",
        "【硬性排片契约（由 pi-schema 与 DryRunChecker v2 严格机检，违反任意条都会被打回重排！）】",
        "1. 章节全覆盖：必须精确覆盖全部 targetArcs 的每一个章号（零缺章、零重章、零越界），`arcId` 必须原样使用 `targetArcs` 中的 `arcId`。",
        "2. 状态变化与幕级 Delta 绑定：每一章的 `plannedDeltas` 必须包含至少 1 条 `irreversibility` 为 `'irreversible'` 或 `'info_shift'` 的 `StateDeltaSpec`！本幕 `availableArcDeltaIds` 与 `carryoverDeltas` 中的硬变化必须尽量全部落位并**原样引用其 `id`**（每章额外新增的本地变化可标 `id: \"NEW_LOCAL\"` 由宿主分配）。**每个 arc required Delta ID 只允许出现在一张章卡中，跨章推进同一主题也必须新建本地 Delta，复用 ID 即结构失败。**",
        input.batchMode
          ? "2.1 【小批生成】本次只展开 targetArcs 当前 1~4 章，不得生成后续章，也不得重复 previousCardsSummary 已分配 Delta。每批最多 4 章是为了避免长 JSON 截断；保持剧情连续即可，不要把整幕剩余 Delta 全塞进本批。"
          : "",
        input.batchTimingNote
          ? `2.2 【本批时间预算】${input.batchTimingNote} 前批交接已附每条 Delta 的 trackKey/fromStateKey/toStateKey，必须从其终点续写，禁止重置知识、关系或成长状态。`
          : "",
        facetEnumSummary
          ? `3. 【Facet 合法枚举红线】凡 dimension="facet" 时，\`fromState / toState\` 必须严格取自以下注册表枚举，严禁自造档位：\n${facetEnumSummary}`
          : "3. 若使用 dimension=\"facet\"，必须严格使用 FacetRegistry 中注册的 facetKey 与合法值类型。",
        "4. 【外键与亡者禁入】`stageId` 必须取自 `activeStages`；`participantIds / focusCastIds / povConfig.povEntityId / plannedDeltas[].subjectId` 必须全部取自 `characterEntities`，**严禁出现 `deceasedEntityIds` 中的已死亡/已退场角色**！",
        "4.5 【发现锁与关键事件】若 stageCatalog 的舞台带 discoveryPredicates，首次使用该舞台前的章卡必须已用 knowledge Delta 满足对应主体、objectEntityId 与目标状态，且 knowledge Delta 的 objectId 必须直接填写地点实体ID（不允许只写地点简称）。受限地点的 causedByEventKeys 与事件 summary 必须写明亲历证据或可靠来源、路线/入口如何获知，participantIds 中每位在场角色都必须分别满足地点准入与同行依据，不得只给主角补通行资格，禁止由一般药渣、传闻或无关线索直接锁定精确地点，禁止先进入后补发现；所有实际使用舞台必须进入可达路径，新舞台须与当前相关舞台双向登记 connections.toStageId/minTravelMinutes，禁止只建孤立节点；旅程不得短于 minTravelMinutes。若 authorProfile.keyEventPolicies 存在，必须在允许章窗用 keyEventKey 精确引用事件，并在同章 plannedDeltas 兑现 requiredDeltaTarget/requiredMilestoneId，禁止额外加场或只改标题不兑现状态变化。",
        "4.6 【承重语义结构】所有 knowledge / relationship / belief Delta 必须填写稳定 trackKey、fromStateKey、toStateKey 和 causedByEventKeys，并在 planningEvents 中定义对应事件。所有 relationship Delta 必须填写 objectId=关系另一方，相遇历史用 facetKey=acquaintance 与 unmet/acquainted/identified，信任等动态变化使用独立 facetKey，严禁把相识与信任混成一条长句。知识阶段仅用 unknown/aware/suspected/believed/confirmed/refuted；幕内事件 presentation=onscreen 的行动者必须在 participantIds；幕外事件只能用 reported_offscreen 且必须有在场报告者或 sourceEventKeys。重大死亡、背叛、破裂等必须填 shockType，禁止靠标题/摘要暗示。",
        `4.7 【揭示、抉择与关键事件兑现】核心揭示必须填写 revealUpdates：readerStageAfter 管理读者六阶段 seeded/noticed/interpreted/confirmed/acted_upon/metabolized，characterProgress 管理各人物阶段；新人物知道旧真相时不得让读者轨重复 confirmed。仅在 requiresCharacterSim=true 的关键两难、高潮/退场或不可逆多步对抗章填写 actorDecisions（目标、当时已知 trackKeys、2~4 个现实选项、所选选项、约束、理由和 resultEventKey；selectedOptionKey 必须是 options[].optionKey 之一的字符串，不得返回选项对象或下标；constraints 必须与 participantIds、planningEvents 和结果事件一致，不得把在场者写成不在场、把已有资源写成不可用或写出与结果相反的条件），每幕最多 1~2 名核心角色各一次，普通章默认 []，禁止每章每人例行填写，必须纳入明显更安全/低代价选项并解释不选的原因；knownTrackKeys 只能引用 actorId 本人当时已经建立且实际用于该决策的全部轨道，不得引用他人知识，也不得漏掉行动实际依赖的账册、资格、线索或规则，更不得引用 resultEventKey 或其后续事件才获得的知识；若决策依赖新信息，必须先安排对应知识 Delta，禁止只在决策包里写一个未注册主题名。带 keyEventKey 的章卡必须填写 keyEventRealization，覆盖策略 requiredSceneFunctions，causalEventKeys 串联至少两个真实 planningEvents（后事件用 sourceEventKeys 连接前事件），outputTrackKeys 落在本章 Delta，targetDeltaIds 兑现突破；禁止只在 costOrTrigger 里写两个字宣称事件功能已完成。关键章的 actorDecisions 结构示例：{"requiresCharacterSim":true,"actorDecisions":[{"actorId":"char_lu_zhao","goal":"在不暴露证据的前提下救人","knownTrackKeys":["sample_knowledge_topic"],"options":[{"optionKey":"safe","summary":"先私下验方","expectedCost":"耽误半日","expectedPayoff":"降低误判"},{"optionKey":"risk","summary":"当场公开验方","expectedCost":"暴露来源","expectedPayoff":"立即换取救治机会"}],"selectedOptionKey":"risk","constraints":["病人当夜等不到半日后"],"rationale":"公开验方是当前唯一来得及的证明","resultEventKey":"event_main"}]}；普通章 actorDecisions 必须为 []。`,
        "5. 【时间流与结构化时钟】严格对齐每幕 `timeSpanBudget` 与 `timeHorizon`。小时级副本（`unit === 'hours'`）在 `targetStoryTime` 填严格递增 `elapsedMinutes`；跨天/跨月长周期题材填 `calendarMonth`（1..12）并显式交替安排 `continuous_cluster` / `routine_skip` / `time_jump_montage`，跳步前章必须 `quiet_cut` 或 `dialogue_cutoff` 收口。",
        "6. 【三轨节奏波浪与去重键】严禁连续 3 章 `intensity >= 4` 或 `climax_cluster`，每 2 章高压后插 1 章 `aftermath` 或 `daily_breather`；重大折损后 1~2 章留余波窗；**凡首次揭穿核心阴谋、关键机制或不可逆代价的 `info_shift` / `knowledge` 章节，必须按 4.7 填写稳定主题的 `revealUpdates`（`revealTopicKey` 仅用于真实信息揭示，存在时必须同章提供 `revealUpdates`，不得给非揭示的 facet/relationship 事件分配该字段），禁止留空且禁止复用 `confirmedRevealKeys` 重播读者轨**；涉及大型公开场面填 `setpieceKey`（禁止复用本卷已用场面）；关键两难章设 `requiresCharacterSim: true`；**每章 `workingTitle` 必须独一无二，严禁与前文或同批次其他章重名**。",
        "7. 【开篇与收尾形态】每章必填合法 `openingMode`（`mid_action` | `dialogue_cut_in` | `aftermath_cut` | `slice_of_life_detail`）与 `endingMode`（`quiet_cut` | `dialogue_cutoff` | `unresolved_action` | `dramatic_hook`），禁止连续 3 章同开篇或连续 3 章 `dramatic_hook`。",
        "8. 【视角调度与三层配角】每章必填 `povConfig`（`povEntityId` + `povMode: main_lead | co_lead | parallel_cutaway`；注意：主角在场仅借他人视角观察请用 `co_lead`，`parallel_cutaway` 仅用于主角不在场的异地/异域切镜），标明 `focusCastIds` 与非持久 `ambientCast`。single_protagonist 每章至少一项由主角本人作出并执行的承重选择或行动，高潮章不得只让盟友读规则/破局而主角被动认知；两位女主可有独立目标与高光，但不得替代主角持续行动主线。standing 不得把已获得的报名、身份或资格当成新结果重复获得，应推进其使用、代价或后果。",
        (input.draft.authorProfile.stagePolicy ??
          input.template.structuralRules.stagePolicy) === "anchored_arena"
          ? "9. 【固定主舞台策略 anchored_arena】允许核心主舞台连续驻留，但每章必填 `dramaticFocusZone`，严禁连续 3 章停留在同一焦点区且冲突形态雷同；`emotionTarget.intensity` 呈波浪起伏（不能连平 3 章，每幕至少 1 个峰值 >=4）。"
          : "9. 【舞台轮换与题材规则】同一 `stageId` 禁止连续超过 2 章；`signatureActionTags` 优先取自 `outlineRegistry.allowedActionTags` 且同一标签 4~6 章内严禁复用（普通推进章请留空 `[]`，仅在真正的核心标志动作章填写 1 个标签！）；`emotionTarget.intensity` 呈波浪起伏（不能连平 3 章，每幕至少 1 个峰值 >=4）；" +
            (input.template.templateId === "romance_v1"
              ? `双主角互动占比 >= ${Math.round(input.template.structuralRules.minLeadInteractionRatio * 100)}% 且绝不允许连续 > ${input.template.structuralRules.maxChaptersWithoutPrimaryDelta} 章无主轴情感推进。`
              : `群像多方对手戏占比 >= ${Math.round(input.template.structuralRules.minLeadInteractionRatio * 100)}%，轮换调度活跃阵容（严禁全程只写两三个人）；穿插公平误导或半揭示线索章（标注 surfacePresentation 与 underlyingTruth）。`),
        input.narrativeObligations?.length
          ? "10. 【叙事欠账排片】输入中的 `NarrativeObligation` 须在合适章卡的 `obligationIds` 中登记并交代结果或代价。"
          : "",
        input.skillGuidance || input.planningSnapshot?.planningSkillGuidance
          ? `\n${input.skillGuidance || input.planningSnapshot?.planningSkillGuidance}`
          : "",
        "只输出单行紧凑合法 JSON：{ \"cards\": ChapterOutlineCard[] }（所有字段必须严格符合骨架，禁止省略必填字段）：",
        JSON.stringify({
          cards: [
            {
              chapterNumber: targetArcs[0]?.chapterRange[0] ?? 1,
              arcId: targetArcs[0]?.arcId ?? "arc_v1_01",
              obligationIds: [],
              obligationResolutionNotes: [],
              workingTitle: "暂定章名",
              stageId: sampleStageId,
              participantIds: Array.from(new Set([sampleLeadId, sampleSecondId])),
              focusCastIds: Array.from(new Set([sampleLeadId, sampleSecondId])),
              ambientCast: ["场景氛围路人描述"],
              conflictType: "规则博弈",
              timeFlowMode: "routine_skip",
              targetStoryTime: {
                day:
                  input.startStoryTime?.day ??
                  targetArcs[0]?.timeSpanBudget?.expectedStartDay ??
                  1,
                period: "下午",
                periodOrder: 3,
                label: "第1天·下午",
                calendarHint:
                  targetArcs[0]?.timeSpanBudget?.startCalendarLabel ?? "开篇时段",
              },
              pacingRole: "buildup",
              openingMode: "dialogue_cut_in",
              endingMode: "quiet_cut",
              povConfig: {
                povEntityId: sampleLeadId,
                povMode: "main_lead",
                reason: "紧贴主视角推进核心矛盾",
              },
              narrativeFraming: "straight",
              revealTopicKey: "sample_truth",
              revealUpdates: [
                {
                  topicKey: "sample_truth",
                  readerStageAfter: "interpreted",
                  characterProgress: [
                    {
                      entityId: sampleLeadId,
                      stageAfter: "confirmed",
                      sourceEventKey: "event_main",
                    },
                  ],
                  sourceEventKeys: ["event_main"],
                },
              ],
              actorDecisions: [],
              planningEvents: [
                {
                  eventKey: "event_main",
                  actorIds: Array.from(new Set([sampleLeadId, sampleSecondId])),
                  summary: "推动本章承重状态变化的具体事件",
                  stageId: sampleStageId,
                  presentation: "onscreen",
                },
              ],
              plannedDeltas: [
                sampleDelta ?? {
                  id: "NEW_LOCAL",
                  dimension: "knowledge",
                  subjectId: sampleLeadId,
                  fromState: "变化前具体状态",
                  toState: "变化后具体状态",
                  irreversibility: "irreversible",
                  costOrTrigger: "触发该变化的客观事件与代价",
                  trackKey: "sample_knowledge_topic",
                  fromStateKey: "unknown",
                  toStateKey: "confirmed",
                  causedByEventKeys: ["event_main"],
                  source: "agent_proposed",
                },
                {
                  id: "NEW_RELATION",
                  dimension: "relationship",
                  facetKey: "trust",
                  subjectId: sampleLeadId,
                  objectId: sampleSecondId,
                  fromState: "关系另一方的当前信任状态",
                  toState: "本章推进后的信任状态",
                  irreversibility: "elastic",
                  costOrTrigger: "推动信任变化的具体事件与代价",
                  trackKey: "trust",
                  fromStateKey: "cautious_trust",
                  toStateKey: "trusted_ally",
                  causedByEventKeys: ["event_main"],
                  source: "agent_proposed",
                },
              ],
              emotionTarget: {
                chapterNumber: targetArcs[0]?.chapterRange[0] ?? 1,
                primaryEmotion: "紧张试探",
                intensity: 3,
                readerPayoff: "读者核心期待兑现",
              },
              signatureActionTags: [],
              motifLabelsUsed: [],
              hookType: "信息差悬念",
              summary: "20~40字本章核心推进",
            },
          ],
        }),
      ])
        .filter(Boolean)
        .join("\n"),
      userPrompt: JSON.stringify({
        timeHorizon: input.draft.authorProfile.timeHorizon,
        startStoryTime:
          input.startStoryTime ?? input.planningSnapshot?.currentStoryTime,
        targetArcs,
        availableArcDeltaIds,
        ...(input.planningSnapshot?.carryoverDeltas?.length
          ? {
              carryoverDeltasMustAllocate: input.planningSnapshot.carryoverDeltas.filter(
                (delta) => !input.skipDeltaIds?.has(delta.id),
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
                recentDigests: input.planningSnapshot.recentDigests,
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
          ? {
              unintroducedCharacterIdsMustRotateIn:
                input.unintroducedCharacterIds,
            }
          : {}),
        ...(input.steeringPatch &&
        (input.steeringPatch.bannedFormulaLoops.length > 0 ||
          input.steeringPatch.staleThreadReminders.length > 0 ||
          input.steeringPatch.extraCooledPhrases.length > 0)
          ? {
              nextArcSteeringPatchFromBlindAudit: {
                bannedFormulaLoops: input.steeringPatch.bannedFormulaLoops,
                staleThreadReminders: input.steeringPatch.staleThreadReminders,
                extraCooledPhrases: input.steeringPatch.extraCooledPhrases,
              },
            }
          : {}),
        activeStages,
        motifBudget: input.draft.authorProfile.motifBudget,
        narrativeFocus: input.draft.authorProfile.narrativeFocus,
        keyEventPolicies:
          input.draft.authorProfile.keyEventPolicies ?? input.planningSnapshot?.keyEventPolicies,
        outlineRegistry: input.outlineRegistry ?? input.planningSnapshot?.outlineRegistry,
        // All-path foreshadowing (ALWAYS passed, never gated behind truthBible!)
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
      signal: input.signal,
      onStream: input.onStream,
    });

    // Hard-contract output: do NOT fabricate fake days/openingModes/endingModes!
    // Only enrich deterministic derived periodOrder when omitted.
    return parsed.cards.map((c) => {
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
        `1. 幕坐标锁定：volumeNumber=${input.targetVolume.volumeNumber}，chapterRange 必须严格为 [${startCh}, ${endCh}]（共 ${span} 章），arcId 填 "${canonicalArcId}"。`,
        `2. 变化量与结转承接：requiredDeltas 条数精确控制在 ${span} ~ ${span + 1} 条（不要堆过多冗余条目导致结构遗漏），至少 60% 为 irreversible 或 info_shift；每条 dimension 仅限 [relationship | knowledge | belief | location | possession | standing | vitality | facet] 之一；若输入中存在 \`carryoverDeltas\`，须承接并保留原 id，同时填入 \`carryoverDeltaIds\`；并至少推进 1 条本卷 \`remainingVolumeMilestones\`；承接里程碑的 Delta 必须在该 Delta 的 \`fulfillsMilestoneIds\` 中显式填写对应里程碑 ID，禁止只复制里程碑文本而丢失血缘。注意：exitGoal / emotionCurve / stageRotation / timeSpanBudget 必须全部写在 arcPlan 对象内部！`,
        "2.1 承重状态轨道：knowledge / relationship / belief Delta 必须带稳定 trackKey/fromStateKey/toStateKey；知识用 unknown/aware/suspected/believed/confirmed/refuted，相遇历史用 facetKey=acquaintance 与 unmet/acquainted/identified，动态信任统一 facetKey=trust 且 objectId=关系另一方。facet 里程碑也必须带 trackKey（通常等于 facetKey）及与 fromState/toState 对应的 fromStateKey/toStateKey。章卡阶段会另补 causedByEventKeys，本幕不要虚构事件 ID。",
        "3. 确定性起止谓词：必须提供 1~3 条 `entryPredicates` 与 `exitPredicates`（使用真实 entityId 与通用谓词/已注册 custom_facet），供幕末确定性对账。",
        "4. 逐章情绪波形与舞台轮换：`emotionCurve` 长度必须等于本幕章数（每章含 chapterNumber、primaryEmotion、intensity 1..5、readerPayoff），至少 1 个峰值 >= 4 且不能连平 3 章；`stageRotation.allowedStageIds` 必须来自现有 `activeStages` 或本次 `newStages`（至少 2~4 个不同舞台）。",
        "5. 时间预算连续：`timeSpanBudget.expectedStartDay` 必须从当前故事时间 / 上幕终点（Day >= " +
          startDay +
          "）自然衔接，严禁倒退或超出本卷终点预算；使用月度日历时必须同时填 startCalendarMonth/endCalendarMonth，标签只作展示。",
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
              expectedEndDay: startDay + 15,
              startCalendarLabel: `第${startDay}天`,
              endCalendarLabel: `第${startDay + 15}天`,
              rationale: "衔接上幕时间并推进本幕周期",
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
        `你是超长篇小说分形跨卷架构师（Inter-Volume Layer Expander）。现在正在承接第 ${input.balanceSheet.completedVolumeNumber} 卷的《资产负债表》，专门规划**第 ${input.targetVolumeNumber} 卷**（严格覆盖第 ${volStart}..${volEnd} 章），只输出单行紧凑合法 JSON。`,
        "【跨卷铁律（绝不可违反！）】",
        `1. 严禁修改历史卷与宪法：仅规划 volumeNumber=${input.targetVolumeNumber}、chapterRange=[${volStart}, ${volEnd}] 的新卷与新卷**前 2 幕**（**arcPlans 严格只输出 2 幕**，不要一次性输出 3~5 幕，后续幕由卷内 ArcPlanner 滚动生成！每幕 7~10 章，从第 ${volStart} 章连续起排，arcId 用 arc_v${input.targetVolumeNumber}_01 / arc_v${input.targetVolumeNumber}_02；**每幕 \`requiredDeltas\` 条数必须 >= 该幕章数**，例如 8 章的幕至少给 8 条 \`requiredDeltas\`！）。每条 \`requiredDeltas[].dimension\` 与 \`milestoneDeltas[].dimension\` **仅限 [relationship | knowledge | belief | location | possession | standing | vitality | facet] 之一**（严禁自造 debt / cost / status / power 等非标准枚举，题材专属维度一律填 \`"facet"\` 并配 \`facetKey\`！）。严禁覆写全书铁律；若新卷引入新的局部机制，仅可放进可选 \`constitutionPatch\`。`,
        `1.1 承重状态轨道：knowledge / relationship / belief Delta 必须带稳定 trackKey/fromStateKey/toStateKey，知识阶段仅用 unknown/aware/suspected/believed/confirmed/refuted；相遇历史用 facetKey=acquaintance 与 unmet/acquainted/identified，动态信任统一 facetKey=trust 且 objectId=关系另一方；facet 里程碑也带 trackKey 和对应状态键。关键事件策略必须保留并细化 requiredSceneFunctions。`,
        `2. 严禁复活亡者：\`deceasedEntityIds\` 中的角色绝不得出现在新卷阵容、Delta 或伏笔中。`,
        "3. 强制承接跨卷资产：必须延续存活核心角色（`survivingCoreEntities`），并从 `longArcVaultToAwaken` 中至少挑选 1 条主线长伏笔放入 `awakenedVaultIds` 与新卷前 2 幕的回收/推进计划中。",
        "4. 跨卷开放式反同构（绝不换皮复读！）：仔细对照 `recentVolumeArchetypeBlacklist` 中前卷已写过的 `coreResolutionPattern`（破局方式）与 `highFreqMechanicTerms`（高频手段词），**本卷必须彻底避开上一卷的高频手段词并换用全新博弈/破局维度**，并在 `volumePlan.archetypePlan` 中写清 `coreResolutionPattern`、`climaxMechanism` 与 `differentiationNote`（明确对比前卷弃用了什么、本卷新开了什么）。",
        `5. 时间预算连续衔接：\`volumePlan.timeSpanBudget.expectedStartDay\` 必须 >= ${prevEndDay}，且前两幕的 \`timeSpanBudget\` 连续递进（若存在 \`recommendedTimeSpanDays\` 建议跨度则自然靠拢，允许弹性浮动，严禁末章突跳凑数）。`,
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
              expectedEndDay: prevEndDay + 120,
              startCalendarLabel: `第${prevEndDay}天`,
              endCalendarLabel: `第${prevEndDay + 120}天`,
              rationale: "无缝衔接上卷终点并覆盖本卷跨度",
            },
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
                expectedEndDay: prevEndDay + 15,
                startCalendarLabel: `第${prevEndDay}天`,
                endCalendarLabel: `第${prevEndDay + 15}天`,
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
          validFromChapter: f?.validFromChapter ?? effectiveFromChapter,
          validToChapter: null,
          provenance: {
            sourceChapter:
              f?.provenance?.sourceChapter ?? effectiveFromChapter,
            evidenceQuote: f?.provenance?.evidenceQuote ?? "立项初始基线设定",
          },
        }))
        .filter((f) => Boolean(f.subjectId && f.predicate)),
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
