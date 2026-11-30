import type { FacetDefinition, GenreBeatTemplate } from "../../domain/index.js";

export const GENERAL_ENSEMBLE_V1_FACET_SEEDS: FacetDefinition[] = [
  {
    facetKey: "character_loadout",
    label: "角色流派/技能/物品结构化配置",
    description:
      "记录角色的所属流派/门派特性、完整技能/招式清单（含冷却/消耗/破绽）与随身物品/装备清单，供战斗与智斗严格对照",
    targetEntityTypes: ["character"],
    valueType: "json_object",
    cardinality: "single",
  },
  {
    facetKey: "faction_leverage",
    label: "势力局势筹码",
    description: "各方势力在当前博弈中的明暗筹码与主动权（0~100）",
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
      costSymmetry: "局势倾斜必须由实战胜负、情报截获、关键道具易手或盟友倒戈触发",
    },
  },
  {
    facetKey: "conspiracy_exposure",
    label: "暗线阴谋明晰度",
    description: "暗线布局从完全隐蔽到线索拼齐、真相揭晓的推进阶段",
    targetEntityTypes: ["faction", "concept", "character"],
    valueType: "ordered_enum",
    orderedValues: [
      "fully_hidden",
      "anomalous_clue",
      "misdirected_suspicion",
      "partial_crack",
      "cross_verified",
      "exposed_openly",
    ],
    cardinality: "single",
    transitionRule: {
      maxStepJump: 2,
      requireCausalEvent: true,
    },
    scaleGovernance: {
      globalCeiling: "exposed_openly",
      maxDeltaPerArc: 3,
      volumeCaps: {
        1: "exposed_openly",
      },
      costSymmetry: "每一阶线索显露都必须留下读者可独立推演的客观物证或目击破绽",
    },
  },
  {
    facetKey: "combat_readiness",
    label: "实战状态与损耗",
    description: "角色当前战力完好度、内力/资源余量或特殊保护期状态（0~100）",
    targetEntityTypes: ["character"],
    valueType: "number_range",
    numericBounds: { min: 0, max: 100 },
    cardinality: "single",
    scaleGovernance: {
      globalCeiling: 100,
      maxDeltaPerArc: 100,
    },
  },
];

export const GENERAL_ENSEMBLE_V1_TEMPLATE: GenreBeatTemplate = {
  templateId: "general_ensemble_v1",
  genreLabel: "通用群像 / 武侠 / 智斗 / 悬疑 / 多势力对抗节拍包",
  requiredFacetSeeds: GENERAL_ENSEMBLE_V1_FACET_SEEDS,
  structuralRules: {
    maxChaptersWithoutPrimaryDelta: 2,
    maxConsecutiveSameConflictType: 1,
    minLeadInteractionRatio: 0.25,
    emotionCurveMinPeakPerArc: 1,
    maxConsecutiveFlatEmotionChapters: 2,
  },
  beats: [
    {
      beatId: "mature_world_and_duel_banner",
      orderIndex: 1,
      name: "成熟江湖开局与巅峰约战旗帜",
      relativeWindow: [0.0, 0.08],
      narrativePurpose:
        "直接切入已成型的高阶世界与顶级高手对峙局面，立住各方代表人物的鲜明脾气、门派特色与核心世界规则（如特殊保护期/禁制机制），同时在看似正常的细节里埋下第一枚不协调线索",
      requiredDeltaPatterns: [
        {
          dimension: "knowledge",
          direction: "reveal",
          irreversibility: "info_shift",
        },
      ],
      emotionTarget: {
        primaryEmotion: "老辣江湖气与山雨欲来",
        intensityRange: [2, 3],
        readerPayoff: "立刻沉浸在已经运转成熟的武侠世界里，零新手教程感",
      },
      stageHint: "闹市茶楼、渡口驿站或约战高台等烟火江湖场景",
      antiPatterns: ["从新手村练级讲起", "大段系统说明书式世界观科普"],
    },
    {
      beatId: "outer_skirmish_and_loadout_showcase",
      orderIndex: 2,
      name: "外围小冲突与门派技能实战亮相",
      relativeWindow: [0.08, 0.2],
      narrativePurpose:
        "双方外围好手与中立江湖客因抢点、截信或口角爆发小规模快节奏交锋，精准展示各玩家技能冷却、门派特性与随身道具克制，顺手丢出一枚指向甲方阴谋的误导表象",
      requiredDeltaPatterns: [
        {
          dimension: "possession",
          direction: "shift",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "快意交锋与暗藏疑云",
        intensityRange: [3, 4],
        readerPayoff: "招式拆解干脆利落，物品和门派机制真正影响胜负",
      },
      stageHint: "客栈二楼、荒野古道或帮派外围哨点",
      antiPatterns: ["只报技能名字不写招式空间博弈", "所有配角性格雷同"],
    },
    {
      beatId: "misdirection_seam_and_hidden_pact",
      orderIndex: 3,
      name: "缝隙插叙与表面误导烟雾弹",
      relativeWindow: [0.2, 0.35],
      narrativePurpose:
        "借平行视角或偷听半段对话，呈现极具说服力的表面误导（引导角色与读者先误判某一方的图谋），同时把真正的客观物理破绽藏在时间差、招式余痕或物品细节里",
      requiredDeltaPatterns: [
        {
          dimension: "belief",
          direction: "shift",
          irreversibility: "info_shift",
        },
      ],
      emotionTarget: {
        primaryEmotion: "细思极恐与步步紧逼",
        intensityRange: [3, 4],
        readerPayoff: "给读者提供可公平推理的线索，而非作者事后硬拗反转",
      },
      stageHint: "密室后院、暗巷酒肆或他视角平行现场",
      antiPatterns: ["反派自己把阴谋全盘说出", "把误导写进客观事实"],
    },
    {
      beatId: "corpse_protection_or_rules_exploit",
      orderIndex: 4,
      name: "规则铁律下的高危变局（中点折点）",
      relativeWindow: [0.35, 0.52],
      narrativePurpose:
        "关键人物折损、阵营失利或伏击爆发，触发核心世界硬规则或限时机制（由本书世界观定义，例如保护期/封锁窗/不可逆契约/表决死线），众人在硬约束下围绕客观破绽制造信息差、引发冲突并推进核心局势，第一重误导出现裂缝",
      requiredDeltaPatterns: [
        {
          dimension: "vitality",
          direction: "decrease",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "高压倒计时与反转震颤",
        intensityRange: [4, 5],
        readerPayoff: "世界硬规则成为核心谜题与战术支点，而非摆设",
      },
      stageHint: "冲突现场、封锁庭院或必经关隘",
      antiPatterns: ["无视世界硬规则直接绕开约束", "光靠嘴炮破案无实战/利益摩擦"],
    },
    {
      beatId: "counter_conspiracy_and_faction_clash",
      orderIndex: 5,
      name: "乙家反手布局与多方混战升级",
      relativeWindow: [0.52, 0.68],
      narrativePurpose:
        "原以为处于被动的另一方露出獠牙，利用对手制造的混乱推进自己的暗线阴谋；中立门派与底层好手卷入多点小规模厮杀，不同性格角色在生死利益前做出截然不同的江湖抉择",
      requiredDeltaPatterns: [
        {
          dimension: "standing",
          facetKey: "faction_leverage",
          direction: "shift",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "黄雀在后与群像高光",
        intensityRange: [4, 5],
        readerPayoff: "两家阴谋都立得住、互为因果，配角各有算盘与侠气",
      },
      stageHint: "多处外围据点、秘境入口或城防要道",
      antiPatterns: ["另一方势力沦为纯背景板", "群战写成无差别混战糊涂账"],
    },
    {
      beatId: "clue_convergence_before_duel",
      orderIndex: 6,
      name: "决战前夜价值观对撞与带代价抉择",
      relativeWindow: [0.68, 0.82],
      narrativePurpose:
        "前期线索汇流后严禁再次公审复述，而是把真相转化为刺向两位顶级高手的价值观与现实筹码两难；严格贴合作者给定的世界媒介与时间跨度，在高压间歇留出对峙试心与情绪余波，让人物做出不够完美却有血有肉的抉择",
      requiredDeltaPatterns: [
        {
          dimension: "knowledge",
          facetKey: "conspiracy_exposure",
          direction: "reveal",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "宿命对撞与人心试探",
        intensityRange: [3, 4],
        readerPayoff: "真相关闭旧退路、迫使人物直面自己的内在误区与代价",
      },
      stageHint: "渡口破酒棚、雪夜驿站或山道营地",
      antiPatterns: ["把已确认的旧证据重新科普公审一遍", "主角全程正确零挣扎"],
    },
    {
      beatId: "grand_duel_climax",
      orderIndex: 7,
      name: "双绝巅峰决战与内外双线总爆发",
      relativeWindow: [0.82, 0.94],
      narrativePurpose:
        "明面上的两大绝顶高手展开酣畅淋漓的生死对决（招式拆解、门派特性互克、地形借力、随身底牌与心理博弈层层递进），与此同时场外两家势力的最终阴谋同步收网并互相反噬",
      requiredDeltaPatterns: [
        {
          dimension: "vitality",
          direction: "shift",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "酣畅绝战与惊天反噬",
        intensityRange: [5, 5],
        readerPayoff: "招式、地形、物品、门派特性与人心算计全部拉满",
      },
      stageHint: "巅峰约战主舞台 + 场外阴谋收网关键阵眼",
      antiPatterns: ["一招秒杀草草收尾", "决战脱离角色既定技能与物品清单"],
    },
    {
      beatId: "jianghu_aftermath_and_echo",
      orderIndex: 8,
      name: "尘埃落定、现实代价与江湖余响",
      relativeWindow: [0.94, 1.0],
      narrativePurpose:
        "严禁在收官章重新复述已破译的阴谋细节与机关参数；聚焦战后损耗、余波承责、阵营/公会洗牌、弃置旧立场付出的真实代价与后续去向，以克制有后劲的白描收束全卷",
      requiredDeltaPatterns: [
        {
          dimension: "standing",
          direction: "shift",
          irreversibility: "irreversible",
        },
      ],
      emotionTarget: {
        primaryEmotion: "江湖苍凉、承责与余韵悠长",
        intensityRange: [2, 3],
        readerPayoff: "刀剑之后仍要活下去的人情重量与留白余韵",
      },
      stageHint: "战后残台、清晨酒肆或登出前的江湖一角",
      antiPatterns: ["找配角在结尾重新科普全书谜底", "强行拔高说教式总结", "零代价潇洒离场"],
    },
  ],
};
