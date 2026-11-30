import type { FacetDefinition, GenreBeatTemplate } from "../../domain/index.js";

export const DIALECTIC_ARENA_V1_FACET_SEEDS: FacetDefinition[] = [
  {
    facetKey: "faction_profile",
    label: "势力层级拓扑、生态特征与内部裂痕档案",
    description:
      "记录势力的层级定位（常任主导/主势力/附庸卫星）、内部划分维度（如旋臂/方位/内外层）、种族或组织生理感官特征、历史使命与内部非铁板一块的次级派系分歧",
    targetEntityTypes: ["faction"],
    valueType: "json_object",
    cardinality: "single",
  },
  {
    facetKey: "delegate_profile",
    label: "核心代表性格、感官怪癖与谈判底牌档案",
    description:
      "记录代表人物的所属细分地区/派系、鲜明生理或职业小动作、发言风格、明面诉求与私下可交易底牌",
    targetEntityTypes: ["character"],
    valueType: "json_object",
    cardinality: "single",
  },
  {
    facetKey: "proposal_asset",
    label: "概念奇观 / 规则装置 / 核心提案演示档案",
    description:
      "记录各方端上台面的奇思妙想概念武器、物理规则装置或关键法案的直观演示画面、原理钩子与可被反制的代价漏洞",
    targetEntityTypes: ["concept", "artifact"],
    valueType: "json_object",
    cardinality: "single",
  },
  {
    facetKey: "coalition_leverage",
    label: "议会票仓权重与议程主动权",
    description: "势力或代表在多方博弈中的票仓话语权、程序杠杆与舆论势能（0~100）",
    targetEntityTypes: ["faction", "character"],
    valueType: "number_range",
    numericBounds: { min: 0, max: 100 },
    cardinality: "single",
    transitionRule: {
      requireCausalEvent: true,
    },
    scaleGovernance: {
      globalCeiling: 100,
      maxDeltaPerArc: 35,
      volumeCaps: {
        1: 100,
      },
      costSymmetry:
        "议程主动权与票仓倾斜必须通过概念奇观演示、程序规则反制、后台利益交换或当众辩倒对手赢得",
    },
  },
];

export const DIALECTIC_ARENA_V1_TEMPLATE: GenreBeatTemplate = {
  templateId: "dialectic_arena_v1",
  genreLabel: "通用议会博弈 / 外交峰会 / 多方辩论 / 概念奇观与合纵连横节拍包",
  requiredFacetSeeds: DIALECTIC_ARENA_V1_FACET_SEEDS,
  structuralRules: {
    maxChaptersWithoutPrimaryDelta: 2,
    maxConsecutiveSameConflictType: 1,
    minLeadInteractionRatio: 0.35,
    emotionCurveMinPeakPerArc: 1,
    maxConsecutiveFlatEmotionChapters: 2,
    stagePolicy: "anchored_arena",
  },
  beats: [
    {
      beatId: "opening_gavel_and_asymmetry",
      orderIndex: 1,
      name: "开场落槌、群像生态亮相与强弱不对等定调",
      relativeWindow: [0.0, 0.1],
      narrativePurpose:
        "直接切入已进入议程的多方大会现场，通过异质代表鲜明的生理/感官礼仪反差、同传或礼节上的轻巧笑料与主导强权的强势议程压迫，立住主从层级格局与核心核心争议议题，绝不写冗长世界观说明文",
      requiredDeltaPatterns: [
        {
          dimension: "standing",
          facetKey: "coalition_leverage",
          direction: "shift",
          irreversibility: "info_shift",
        },
      ],
      emotionTarget: {
        primaryEmotion: "新奇热闹与暗流压迫",
        intensityRange: [2, 3],
        readerPayoff: "开篇即见鲜活群像与荒诞又真实的议会生态，零枯燥官腔感",
      },
      stageHint: "主会场议席区与入场同传廊道",
      antiPatterns: ["大段旁白背诵28方名单", "开场就连续几页严肃念发言稿"],
    },
    {
      beatId: "first_spectacle_and_procedural_trap",
      orderIndex: 2,
      name: "首个概念奇观演示与强权程序陷阱",
      relativeWindow: [0.1, 0.22],
      narrativePurpose:
        "强权主导方或技术派率先在演示台抛出令人拍案的奇思妙想概念武器/规则构想（用具体视觉与感官震撼演出而非公式科普），借奇观威慑抛出暗藏垄断条款的程序动议，将弱势方逼入看似无解的死角",
      requiredDeltaPatterns: [
        {
          dimension: "knowledge",
          direction: "reveal",
          irreversibility: "info_shift",
        },
      ],
      emotionTarget: {
        primaryEmotion: "奇观震撼与憋屈焦灼",
        intensityRange: [3, 4],
        readerPayoff: "概念奇观画面感拉满，同时让读者替弱势方捏一把汗",
      },
      stageHint: "主会场全息/实景演示台",
      antiPatterns: ["把武器构想写成物理教科书推导", "强权反派脸谱化降智"],
    },
    {
      beatId: "corridor_whispers_and_internal_cracks",
      orderIndex: 3,
      name: "休会密谈与阵营内部裂痕显影",
      relativeWindow: [0.22, 0.36],
      narrativePurpose:
        "镜头切出主会场进入茶歇走廊、驻地密室或后排席位，用轻松烟火与私下试探揭示同一势力/星系内部按地区、层级或路线分裂的真实利益冲突（铁板一块的神话破灭），为弱势方提供可撬动的缝隙",
      requiredDeltaPatterns: [
        {
          dimension: "relationship",
          direction: "shift",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "松弛幽默与暗度陈仓",
        intensityRange: [2, 3],
        readerPayoff: "从高压会场换气到台下真实人情与鸡贼算计，节奏张弛有度",
      },
      stageHint: "茶歇走廊、代表团驻地或闭门偏厅",
      antiPatterns: ["所有下属代表无条件服从主势力", "没有停顿与生活细节"],
    },
    {
      beatId: "underdog_gambit_and_bait_shift",
      orderIndex: 4,
      name: "弱势方委曲求全、“骗保”卡漏洞与借力破局",
      relativeWindow: [0.36, 0.52],
      narrativePurpose:
        "弱势或边缘代表先示弱哭穷、摆出委曲求全的荒诞姿态麻痹强权，随后精准卡住大会既有章程、安全兜底条款或赔偿机制上演高明“骗保”与议题绑架，把强权自己的规则变成反噬强权的套索",
      requiredDeltaPatterns: [
        {
          dimension: "standing",
          facetKey: "coalition_leverage",
          direction: "increase",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "憋笑反转与拍案叫绝",
        intensityRange: [4, 5],
        readerPayoff: "以小博大的机智与规则反杀带来极强爽感与喜剧张力",
      },
      stageHint: "主会场边缘发言席与议长高台",
      antiPatterns: ["靠武力硬打掀桌", "说教式道德绑架说服强权"],
    },
    {
      beatId: "floor_brawl_and_verbal_duel",
      orderIndex: 5,
      name: "唇枪舌剑、舌战群儒与当众怼强权",
      relativeWindow: [0.52, 0.68],
      narrativePurpose:
        "围绕研发归属权与次级派系利益爆发全场白热化交锋，主角/破局者以精准短句、类比刺刀与公开铁证连环拆招，当众把主导常任代表的虚伪底裤掀开，引爆全场笑声、倒戈与众人喝彩",
      requiredDeltaPatterns: [
        {
          dimension: "belief",
          direction: "shift",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "酣畅淋漓与全场喝彩",
        intensityRange: [4, 5],
        readerPayoff: "高密度机锋对白、精准停顿与全场情绪宣泄的纯文戏高潮",
      },
      stageHint: "主会场中央辩论区与全场议席",
      antiPatterns: ["连续几段干吵念官腔稿子", "对手集体失智原地认输"],
    },
    {
      beatId: "shadow_crisis_or_terror_escalation",
      orderIndex: 6,
      name: "反恐暗线引爆、紧急封锁与信任危机",
      relativeWindow: [0.68, 0.8],
      narrativePurpose:
        "此前埋下的反恐威胁或场外破坏骤然落地（或真假难辨的恐袭警报切入会场），强硬派趁势要求紧急接管武器权与无限授权，原本松动的联盟瞬间焦灼分裂，迫使关键人物在安全与主权间做出带代价抉择",
      requiredDeltaPatterns: [
        {
          dimension: "knowledge",
          direction: "reveal",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "骤然冷场与高压焦灼",
        intensityRange: [4, 5],
        readerPayoff: "文戏节奏由喜转急，把外部安全威胁与内部政治算计拧成死结",
      },
      stageHint: "主会场应急封锁态 / 安保指挥室 / 后台密室",
      antiPatterns: ["恐袭与主议题毫无关联", "瞬间抓出内鬼草草化解"],
    },
    {
      beatId: "grand_coalition_reversal",
      orderIndex: 7,
      name: "压箱底奇观对撞、跨阵营合纵连横与终极表决翻转",
      relativeWindow: [0.8, 0.93],
      narrativePurpose:
        "弱势阵营亮出真正颠覆性的物理规则/概念武器替代方案（直击强权软肋与反恐痛点），同时引爆主导方内部早先埋下的派系裂痕，在倒计时表决的最后停顿与寂静里完成票仓大翻转",
      requiredDeltaPatterns: [
        {
          dimension: "standing",
          facetKey: "coalition_leverage",
          direction: "shift",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "屏息悬停与惊天翻盘",
        intensityRange: [5, 5],
        readerPayoff: "概念奇观 + 内部裂痕 + 规则漏洞三线合一的总爆发",
      },
      stageHint: "主会场终极表决台与全息演示穹顶",
      antiPatterns: ["靠机械降神宣布胜利", "重复前文已经演过的同一场公审"],
    },
    {
      beatId: "post_gavel_fallout_and_new_order",
      orderIndex: 8,
      name: "闭幕散场、真实代价与新秩序余韵",
      relativeWindow: [0.93, 1.0],
      narrativePurpose:
        "严禁在终章借配角之口重新复盘全场阴谋与条款；聚焦落槌后各方为妥协付出的真实代价、落败常任代表体面又危险的退场、弱势代表之间短暂而珍贵的碰杯，以及新武器落地后的下一轮星海暗涌",
      requiredDeltaPatterns: [
        {
          dimension: "relationship",
          direction: "shift",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "尘埃落定与回味悠长",
        intensityRange: [2, 3],
        readerPayoff: "在笑叹与冷意交织的余波中留住群像人物的温度与重量",
      },
      stageHint: "散场空旷议会厅、港湾送行廊或深夜茶座",
      antiPatterns: ["结尾念公报总结主题", "强行全员大团圆零代价"],
    },
  ],
};
