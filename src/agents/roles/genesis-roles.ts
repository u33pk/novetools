import { randomUUID } from "node:crypto";
import type { AgentOptions, AgentTool } from "@earendil-works/pi-agent-core";
import type {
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
        "5. 只输出合法 JSON：",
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
        "3. L2 多维物理舞台（>= 6 个不同场景）：seedEntities 中 type='location' 至少 6 个空间显著不同的地点，且 authorProfile.stageCatalog 至少 6 个，每项必须有 >=2 个非重复 sensoryDetails 与 dramaticAffordance。",
        "4. 文风与意象严格隔离：authorProfile.styleDna（以及 constitution.styleGuide）中**绝不允许出现**任何具体道具或环境意象词（禁止出现：冰咖啡、万宝龙、钢笔、风衣、纽扣、玻璃幕墙、落地窗、暴雨、冷白光等具体名词），只能写句法、叙述距离、对白比例（如 [0.4, 0.55]）与潜台词法则！具体意象必须登记到 authorProfile.motifBudget（至少 3 项，含 maxAppearancesPer30Chapters、cooldownChapters、alternativePool）。",
        `5. L3/L4 节拍包、时间总盘子与 StateDelta 预算：必须绑定模板 "${input.template.templateId}"，确立 authorProfile.timeHorizon（沿用并细化 selectedPitch.timeHorizon，含 totalValue/unit/estimatedTotalDays/startCalendarLabel/rationale），并在 volumePlans 与每个 arcPlan 中分配明确的 timeSpanBudget（expectedStartDay/expectedEndDay/startCalendarLabel/endCalendarLabel）！**跨幕日历必须与天数严格连续**（例如第3幕结束于 Day 450 十一月，第4幕若从 Day 451 开始必须仍是十一月，严禁 1 天跳到次年三月）；同时在主角与核心配角的 seedEntities.briefCard 或 seedFacts 中钉死初始周期锚点（如初始年级/年龄、核心信物唯一来历），防止跨年跳步时身份错乱或信物出现多个互斥出处。facetRegistry 可留空数组 []（系统自动合入模板 Required Facets）。`,
        "6. 前两幕（arcPlans 至少 2 幕，例如 arc_1_1 [1..8] 与 arc_1_2 [9..16]）：每幕章数必须在 6~10 章之间（绝不超过 12 章），若用户明确指定了全书总章数（如 30 章），请规划 3~4 幕完整覆盖 1..30 章且 volumePlans[0].chapterRange 设为 [1, 30]。每幕必须配备：timeSpanBudget、requiredDeltas（条数 = 本幕章数，且至少 60% 为 irreversible 或 info_shift）、逐章 emotionCurve（intensity 1..5 必须呈波浪起伏，至少 1 个峰值 >=4）、stageRotation（allowedStageIds 覆盖多个舞台）。",
        `7. 自由发挥与溯源标记：creativeLiberty = "${input.creativeLiberty}"。作者原文给出的约束标 source="author_given"，你补全的主干标 "agent_proposed"，你额外构思的反转/怪癖/渊源/暗线亮点标 "agent_embellished"。JSON 字符串内若需引用请用中文弯引号“”，严禁未转义英文双引号；**必须输出紧凑无缩进 JSON（不要做 2 空格多行美化排版！）**，seedWikiPages 留空 []，每条描述保持凝练（12~35字）。`,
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
    unintroducedCharacterIds?: string[];
    steeringPatch?: NextArcSteeringPatch;
    narrativeObligations?: NarrativeObligation[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterOutlineCard[]> {
    const targetArcs =
      input.targetArcs && input.targetArcs.length > 0
        ? input.targetArcs
        : input.draft.arcPlans.slice(0, 2);
    const parsed = await this.invoker.runIsolatedStructuredJson<{ cards?: ChapterOutlineCard[] }>({
      role: "director",
      baseSystemPrompt: [
        "你是超长篇小说大纲俯瞰排片师（Outline Dry-Runner）。在不生成任何正文的前提下，将 targetArcs 展开为逐章 ChapterOutlineCard[]，统筹时间跨度、连续事件簇 vs 跳时间节点、平缓/高潮波形、开篇切入/收尾模式与剧情驱动的视角切换。",
        "【硬性排片指标（逐条对照，违反任意条都会被打回重排！）】",
        "1. 覆盖全部 targetArcs 的每一章，连续无遗漏。",
        "2. 每一章的 plannedDeltas 必须包含至少 1 条 irreversibility 为 'irreversible' 或 'info_shift' 的具体 StateDeltaSpec！禁止原地空转。",
        "3. **时间流与结构化时钟（严禁跳步撞钩或两章原地冻结！）**：必须严格对齐每幕 `timeSpanBudget` 与 `timeHorizon`。**若全书为小时级封闭限时事件（`timeHorizon.unit === 'hours'`，如 12 小时限时副本）**：所有章均落在 `day: 1`，必须在 `targetStoryTime` 中填写严格递增的数值字段 **`elapsedMinutes`（0..720）**（非平行视角章严禁连续两章停在同一分钟！）并同步标明 `period` 与 `label`，同时将 `constitution.timedRules` 中规定的定时窗口算清！若为跨天/跨月长周期题材，则填写 `calendarMonth`（1..12）并显式交替安排 `continuous_cluster` / `routine_skip` / `time_jump_montage`，严守跳步前章必须 `quiet_cut` 或 `dialogue_cutoff` 收口。",
        "4. **三轨节奏波浪、结构化去重键与角色抉择标记（硬门禁）**：**绝不允许连续 3 章维持高强度张力（`intensity >= 4` 或 `climax_cluster`）**，每 2 章高压推进后必须插入 1 章 `aftermath` 或 `daily_breather`；重大折损/出局后的 1~2 章内必须留有余波消化窗；**严禁在不同章节重复安排同一真相的公审或大型场面**——涉及重大揭示的章请填 `revealTopicKey`（如 `fake_weapon_clue`），涉及大型公共场面的章请填 `setpieceKey`，涉及核心人物两难/背叛/重大抉择的章请设 `requiresCharacterSim: true`。",
        "5. **打破八股：开篇与收尾形态必须多样化**：显式安排 `openingMode`（`mid_action` / `dialogue_cut_in` / `aftermath_cut` / `slice_of_life_detail`）与 `endingMode`（`quiet_cut` / `dialogue_cutoff` / `unresolved_action` / `dramatic_hook`）。**禁止连续 3 章用同一种开篇模式，也禁止连续 3 章都挂 dramatic_hook**（连续叙事的日常/过渡/余波章应以 `quiet_cut` 或 `dialogue_cutoff` 自然收束）。",
        "6. **剧情驱动的视角调度（`povConfig`）**：以主角视角为主（`main_lead`），在需要打破单一视角疲劳、交代对手阴谋或制造信息差缝隙时安排 `co_lead` 或 `parallel_cutaway`（如反派/配角的半段暗线，可搭配 `narrativeFraming`: `'half_revealed_clue'` 或 `'misdirection_framing'`，并标明 `surfacePresentation` 与真实底牌 `underlyingTruth`）。",
        "7. **三层配角与群演站位**：标明推进本集变化的 `focusCastIds`（核心角色/配角 ID）和营造氛围的非持久 `ambientCast`（如 `[\"外围放风的公会小队\", \"蹲在石阶上啃回血馒头的散人\"]`）。",
        (input.draft.authorProfile.stagePolicy ??
          input.template.structuralRules.stagePolicy) === "anchored_arena"
          ? "8. **固定主舞台策略（anchored_arena）**：允许核心主会场/议会厅连续多章驻留，但每章必须填写具体的 `dramaticFocusZone`（如“主会场·规则武器全息演示台”、“茶歇走廊密谈区”、“四常闭门理事厅”、“边缘席同传译员舱”），严禁连续 3 章停留在同一焦点区且冲突形态雷同；同时在主会场与后台密室/代表团驻地之间交替呼吸；emotionTarget.intensity 呈波浪起伏（不能连平 3 章，每幕至少 1 个峰值 >=4）；注重停顿、欢乐吐槽、焦灼博弈、唇枪舌剑与众人喝彩的节奏变奏！"
          : "8. stageId 必须来自 stageCatalog，同一 stageId 禁止连续出现超过 2 章；signatureActionTags 遵守 4~6 章冷却期；emotionTarget.intensity 呈波浪起伏（不能连平 3 章，每幕至少 1 个峰值 >=4）；" +
            (input.template.templateId === "romance_v1"
              ? `双主角互动占比 >= ${Math.round(input.template.structuralRules.minLeadInteractionRatio * 100)}% 且绝不允许连续 > ${input.template.structuralRules.maxChaptersWithoutPrimaryDelta} 章无主轴情感推进。`
              : `群像多方对手戏占比 >= ${Math.round(input.template.structuralRules.minLeadInteractionRatio * 100)}%，轮换调度建档的不同性格角色出场（严禁全程只写两三个人）；每隔 2~3 章安排具体冲突或交锋；全书穿插 >= 2 处 misdirection_framing 或 half_revealed_clue 公平误导/线索章（明确给出读者可见的 surfacePresentation 与后台真实的 underlyingTruth），并在核心规则与巅峰对决节点推向高潮！`),
        input.narrativeObligations?.length
          ? "9. **叙事欠账必须排片或明确放弃**：输入中的每个 `NarrativeObligation` 都是盲审实锤的未兑现期待。若属于本幕，必须在最合适章卡的 `obligationIds` 中登记，并让该章场景正面交代结果或真实代价；确需放弃时必须给出剧情内理由并写 `obligationResolutionNotes`，严禁继续滚动成一句提醒。"
          : "",
        input.repairViolations?.length
          ? `\n【上一轮大纲预演违规清单（必须精准修正以下具体章节！）】\n${input.repairViolations.map((v) => `- [${v.ruleId}] ${v.chapterNumber ? `Ch.${v.chapterNumber} ` : ""}${v.message}`).join("\n")}${
              input.previousCardsSummary
                ? `\n【上一轮各章强度/开合快照（对照精准微调违规章，切勿改崩其他合规章！）】\n${input.previousCardsSummary}`
                : ""
            }`
          : "",
        "只输出合法 JSON：{ \"cards\": ChapterOutlineCard[] }，每张卡片严格包含以下字段：",
        JSON.stringify(
          {
            cards: [
              {
                chapterNumber: targetArcs[0]?.chapterRange[0] ?? 1,
                arcId: targetArcs[0]?.arcId ?? "arc_1_1",
                obligationIds: [],
                obligationResolutionNotes: [],
                workingTitle: "暂定章名",
                stageId: "loc_xxx",
                participantIds: ["char_lead_a", "char_lead_b"],
                focusCastIds: ["char_lead_a", "char_lead_b"],
                ambientCast: ["起哄的两名队友"],
                conflictType: "日常斗嘴试探",
                timeFlowMode: "routine_skip",
                targetStoryTime: {
                  day: input.startStoryTime?.day ?? targetArcs[0]?.timeSpanBudget?.expectedStartDay ?? 1,
                  period: "下午",
                  periodOrder: 4,
                  label: "第1天·下午",
                  calendarHint: "九月上旬·午后",
                },
                pacingRole: "buildup",
                openingMode: "dialogue_cut_in",
                endingMode: "quiet_cut",
                povConfig: {
                  povEntityId: "char_lead_a",
                  povMode: "main_lead",
                  reason: "紧贴主视角推进互动",
                },
                narrativeFraming: "straight",
                plannedDeltas: [
                  {
                    id: "delta_ch1_1",
                    dimension: "facet",
                    facetKey: "intimacy",
                    subjectId: "char_lead_a",
                    objectId: "char_lead_b",
                    fromState: "strangers",
                    toState: "curious_spark",
                    irreversibility: "irreversible",
                    costOrTrigger: "触发变化的具体事件",
                    source: "agent_proposed",
                  },
                ],
                emotionTarget: {
                  chapterNumber: targetArcs[0]?.chapterRange[0] ?? 1,
                  primaryEmotion: "一见钟情的心动雀跃",
                  intensity: 3,
                  readerPayoff: "读者情绪回报",
                },
                signatureActionTags: [],
                motifLabelsUsed: [],
                hookType: "生活余韵",
                summary: "20~40字本章核心推进",
              },
            ],
          },
          null,
          2,
        ),
      ]
        .filter(Boolean)
        .join("\n"),
      userPrompt: JSON.stringify(
        {
          timeHorizon: input.draft.authorProfile.timeHorizon,
          startStoryTime: input.startStoryTime,
          targetArcs,
          characterEntities: input.draft.seedEntities
            .filter((e) => e.type === "character")
            .map((e) => ({
              id: e.id,
              name: e.canonicalName,
              tier: e.tier,
              briefCard: e.briefCard,
            })),
          characterCards: input.draft.authorProfile.characterCards,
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
                  instruction:
                    "以下为上一幕三家异构盲审团实锤提炼的跨幕纠偏令：新幕排片必须彻底避开 bannedFormulaLoops 中的同构套路（换招或升级反派策略），并择机唤醒 staleThreadReminders 中的沉睡支线！",
                  bannedFormulaLoops: input.steeringPatch.bannedFormulaLoops,
                  staleThreadReminders: input.steeringPatch.staleThreadReminders,
                  extraCooledPhrases: input.steeringPatch.extraCooledPhrases,
                },
              }
            : {}),
          stageCatalog: input.draft.authorProfile.stageCatalog,
          motifBudget: input.draft.authorProfile.motifBudget,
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
                seedForeshadowing: input.draft.seedForeshadowing,
              }
            : {}),
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const rawCards = Array.isArray(parsed.cards) ? parsed.cards : [];
    const fallbackStage = input.draft.authorProfile.stageCatalog?.[0]?.entityId ?? "loc_1";
    const defaultStartDay =
      input.startStoryTime?.day ??
      targetArcs[0]?.timeSpanBudget?.expectedStartDay ??
      1;
    const defaultLead =
      input.draft.authorProfile.characterCards?.[0]?.entityId ??
      input.draft.seedEntities.find((e) => e.type === "character")?.id ??
      "char_lead_a";

    return rawCards.map((c: any, idx: number) => {
      const chNum = Number(c?.chapterNumber ?? (targetArcs[0]?.chapterRange[0] ?? 1) + idx);
      const rawDay = Number(c?.targetStoryTime?.day);
      const day = Number.isFinite(rawDay) && rawDay >= 1 ? rawDay : defaultStartDay + idx * 3;
      const period = String(c?.targetStoryTime?.period ?? "下午");
      return {
        chapterNumber: chNum,
        arcId: String(c?.arcId ?? targetArcs[0]?.arcId ?? "arc_1_1"),
        workingTitle: String(c?.workingTitle ?? `第${chNum}章`),
        stageId: String(c?.stageId ?? c?.locationId ?? fallbackStage),
        ...(c?.dramaticFocusZone
          ? { dramaticFocusZone: String(c.dramaticFocusZone) }
          : {}),
        ...(c?.setpieceKey ? { setpieceKey: String(c.setpieceKey) } : {}),
        ...(c?.revealTopicKey ? { revealTopicKey: String(c.revealTopicKey) } : {}),
        ...(c?.requiresCharacterSim === true ? { requiresCharacterSim: true } : {}),
        participantIds: Array.isArray(c?.participantIds)
          ? c.participantIds.map(String)
          : Array.isArray(c?.participants)
            ? c.participants.map(String)
            : [],
        focusCastIds: Array.isArray(c?.focusCastIds)
          ? c.focusCastIds.map(String)
          : undefined,
        ambientCast: Array.isArray(c?.ambientCast)
          ? c.ambientCast.map(String)
          : undefined,
        conflictType: String(c?.conflictType ?? "日常情感互动"),
        timeFlowMode: (c?.timeFlowMode as TimeFlowMode | undefined) ?? "routine_skip",
        targetStoryTime: {
          day,
          period,
          periodOrder:
            typeof c?.targetStoryTime?.periodOrder === "number"
              ? c.targetStoryTime.periodOrder
              : inferStoryPeriodOrder({ day, period, label: period }),
          label: String(c?.targetStoryTime?.label ?? `第${day}天·${period}`),
          calendarHint: c?.targetStoryTime?.calendarHint
            ? String(c.targetStoryTime.calendarHint)
            : undefined,
        },
        pacingRole: (c?.pacingRole as ChapterPacingRole | undefined) ?? "buildup",
        openingMode:
          (c?.openingMode as ChapterOpeningMode | undefined) ??
          (["dialogue_cut_in", "mid_action", "aftermath_cut", "slice_of_life_detail"][idx % 4] as ChapterOpeningMode),
        endingMode:
          (c?.endingMode as ChapterEndingMode | undefined) ??
          (["quiet_cut", "dialogue_cutoff", "unresolved_action", "dramatic_hook"][idx % 4] as ChapterEndingMode),
        povConfig: c?.povConfig?.povEntityId
          ? {
              povEntityId: String(c.povConfig.povEntityId),
              povMode: (c.povConfig.povMode as ChapterPovConfig["povMode"]) ?? "main_lead",
              reason: c.povConfig.reason ? String(c.povConfig.reason) : undefined,
            }
          : {
              povEntityId: defaultLead,
              povMode: "main_lead",
            },
        narrativeFraming:
          (c?.narrativeFraming as NarrativeFramingMode | undefined) ?? "straight",
        surfacePresentation: c?.surfacePresentation
          ? String(c.surfacePresentation)
          : undefined,
        underlyingTruth: c?.underlyingTruth
          ? String(c.underlyingTruth)
          : undefined,
        plannedDeltas: Array.isArray(c?.plannedDeltas) ? c.plannedDeltas : [],
        emotionTarget: {
          chapterNumber: Number(c?.emotionTarget?.chapterNumber ?? chNum),
          primaryEmotion: String(c?.emotionTarget?.primaryEmotion ?? "情感递进"),
          intensity: (Number(c?.emotionTarget?.intensity ?? 3) as 1 | 2 | 3 | 4 | 5),
          readerPayoff: String(c?.emotionTarget?.readerPayoff ?? "心动拉扯"),
        },
        signatureActionTags: Array.isArray(c?.signatureActionTags)
          ? c.signatureActionTags.map(String)
          : [],
        motifLabelsUsed: Array.isArray(c?.motifLabelsUsed)
          ? c.motifLabelsUsed.map(String)
          : [],
        hookType: String(c?.hookType ?? "生活余韵"),
        summary: String(c?.summary ?? c?.workingTitle ?? "推进主线情感"),
        obligationIds: Array.isArray(c?.obligationIds)
          ? c.obligationIds.map(String)
          : [],
        obligationResolutionNotes: Array.isArray(c?.obligationResolutionNotes)
          ? c.obligationResolutionNotes.map(String)
          : [],
      };
    });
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
