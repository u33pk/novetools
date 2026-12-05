import type { GenreBeatTemplate } from "../../domain/index.js";

export const SOLO_PROGRESSION_V1_TEMPLATE: GenreBeatTemplate = {
  templateId: "solo_progression_v1",
  genreLabel: "通用单主角成长与连续世界推进",
  requiredFacetSeeds: [],
  structuralRules: {
    maxChaptersWithoutPrimaryDelta: 2,
    maxConsecutiveSameConflictType: 1,
    minLeadInteractionRatio: 0.55,
    minDistinctStagesPerArc: 2,
    emotionCurveMinPeakPerArc: 1,
    maxConsecutiveFlatEmotionChapters: 2,
  },
  beats: [
    {
      beatId: "constrained_start",
      orderIndex: 1,
      name: "受限起点与首要问题",
      relativeWindow: [0, 0.1],
      narrativePurpose: "从主角当前的有限资源、能力和活动范围切入，建立一个必须亲自处理的现实问题",
      requiredDeltaPatterns: [
        { dimension: "standing", direction: "shift", irreversibility: "irreversible" },
      ],
      emotionTarget: {
        primaryEmotion: "受限中的行动力",
        intensityRange: [2, 3],
        readerPayoff: "清楚看见主角的起点、目标和第一步代价",
      },
      stageHint: "主角日常生活圈或距离最近的行动现场",
      antiPatterns: ["开篇倾倒完整世界地图和后期能力体系"],
    },
    {
      beatId: "first_commitment",
      orderIndex: 2,
      name: "首次承诺与路径确立",
      relativeWindow: [0.1, 0.24],
      narrativePurpose: "主角作出难以轻易撤回的选择，获得初始成长路径和持续对抗对象",
      requiredDeltaPatterns: [
        { dimension: "facet", direction: "shift", irreversibility: "irreversible" },
      ],
      emotionTarget: {
        primaryEmotion: "承诺与代价",
        intensityRange: [2, 4],
        readerPayoff: "主角的长期方向由行动而非宣言确立",
      },
      stageHint: "能够展示选择后果的试炼、工作、学习或冲突空间",
      antiPatterns: ["无成本获得完整能力或跳过必要前置条件"],
    },
    {
      beatId: "capability_through_use",
      orderIndex: 3,
      name: "能力检验与关系磨合",
      relativeWindow: [0.24, 0.42],
      narrativePurpose: "主角在真实问题中运用并检验能力，重要配角通过合作、摩擦或制约进入其行动圈",
      requiredDeltaPatterns: [
        { dimension: "relationship", direction: "shift", irreversibility: "elastic" },
      ],
      emotionTarget: {
        primaryEmotion: "磨合与渐强",
        intensityRange: [2, 4],
        readerPayoff: "成长和关系都通过共同经历积累，而非履历更新",
      },
      stageHint: "与当前任务紧密相关的多样行动地点",
      antiPatterns: ["配角轮流登场只为递交奖励或解释设定"],
    },
    {
      beatId: "widened_horizon",
      orderIndex: 4,
      name: "视野扩展与区域解锁",
      relativeWindow: [0.42, 0.58],
      narrativePurpose: "既有选择把主角带向更大的区域和更复杂的规则，旧问题在新环境中显现更深层次",
      requiredDeltaPatterns: [
        { dimension: "location", direction: "shift", irreversibility: "irreversible" },
      ],
      emotionTarget: {
        primaryEmotion: "开拓与不适应",
        intensityRange: [3, 4],
        readerPayoff: "世界随着主角的行动自然扩大，而非突然更换游戏地图",
      },
      stageHint: "通过既有通行关系抵达的新区域",
      antiPatterns: ["无旅程、无情报或无解锁过程的空间跳跃"],
    },
    {
      beatId: "rational_opposition",
      orderIndex: 5,
      name: "对手反制与认知更新",
      relativeWindow: [0.58, 0.72],
      narrativePurpose: "持续对手依据自身情报和资源作出有效反制，迫使主角改变方法并付出新代价",
      requiredDeltaPatterns: [
        { dimension: "knowledge", direction: "reveal", irreversibility: "info_shift" },
      ],
      emotionTarget: {
        primaryEmotion: "受压与再判断",
        intensityRange: [3, 5],
        readerPayoff: "双方都在根据已知信息行动，胜负来自选择而非降智",
      },
      stageHint: "能体现双方目标、资源和信息边界的对抗现场",
      antiPatterns: ["对手无故放弃已经成立的胜机或公开全部计划"],
    },
    {
      beatId: "milestone_realization",
      orderIndex: 6,
      name: "里程碑兑现与责任升级",
      relativeWindow: [0.72, 0.88],
      narrativePurpose: "前期积累的能力、关系和认知在关键事件中汇合，兑现已登记的阶段性里程碑",
      requiredDeltaPatterns: [
        { dimension: "facet", direction: "increase", irreversibility: "irreversible" },
      ],
      emotionTarget: {
        primaryEmotion: "兑现与新责任",
        intensityRange: [3, 5],
        readerPayoff: "成长有充分前置证据，也带来新的现实约束",
      },
      stageHint: "与里程碑前置条件一致的考核、谈判、探索或决战空间",
      antiPatterns: ["临时增加新规则或无证据完成关键突破"],
    },
    {
      beatId: "continuity_accounting",
      orderIndex: 7,
      name: "连续结算与下一阶段",
      relativeWindow: [0.88, 1],
      narrativePurpose: "结算本阶段的人物、债务、地图和承诺，让下一阶段从已经改变的世界状态自然生长",
      requiredDeltaPatterns: [
        { dimension: "standing", direction: "shift", irreversibility: "irreversible" },
      ],
      emotionTarget: {
        primaryEmotion: "收束与再出发",
        intensityRange: [2, 4],
        readerPayoff: "旧选择持续产生后果，新阶段不是清零重启",
      },
      stageHint: "具有结算意义的旧地重访、新关系空间或下一阶段入口",
      antiPatterns: ["只用奖励清单收尾或让重要人物状态突然复位"],
    },
  ],
};
