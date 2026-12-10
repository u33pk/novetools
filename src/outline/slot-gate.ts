import type {
  CrystallizedBlueprintDraft,
  GenesisSlotCheckItem,
  GenesisSlotGateReport,
  StageRotationPolicy,
} from "../domain/index.js";
import { evaluateVolumeConflictEngineCompliance } from "./conflict-engine.js";
import { getGenreBeatTemplate } from "./templates/index.js";

const CONCRETE_PROP_PATTERNS = [
  "冰咖啡",
  "美式咖啡",
  "万宝龙",
  "钢笔",
  "风衣",
  "纽扣",
  "玻璃幕墙",
  "落地窗",
  "暴雨",
  "雨幕",
  "冷白光",
  "消毒水",
];

/**
 * Pure deterministic gate that replaces LLM self-evaluated `readyToCrystallize`.
 * Guarantees every crystallized blueprint has reader contract, positive taboo pairs,
 * >=4 deep characters, relationship trajectory, >=6 multi-sensory stages,
 * genre beat mapping, Delta-budgeted Arc 1..2 (<=12 ch/arc), and StyleDNA/Motif separation.
 */
export function evaluateGenesisSlotGate(
  draft: CrystallizedBlueprintDraft,
  options?: {
    templateId?: string;
    maxChaptersPerArc?: number;
    minCastCount?: number;
    stagePolicy?: StageRotationPolicy;
  },
): GenesisSlotGateReport {
  const checks: GenesisSlotCheckItem[] = [];
  const profile = draft.authorProfile;
  const maxChaptersPerArc = options?.maxChaptersPerArc ?? 12;
  const minCastCount = Math.max(6, options?.minCastCount ?? 6);
  const tplIdEarly =
    options?.templateId ?? profile.templateId ?? draft.bookRoadmap.templateId;
  const templateEarly = getGenreBeatTemplate(tplIdEarly);
  const stagePolicy: StageRotationPolicy =
    options?.stagePolicy ??
    profile.stagePolicy ??
    templateEarly.structuralRules.stagePolicy ??
    "rotating_locations";

  // 1. Reader contract (L0)
  const contract = profile.readerContract;
  const hasLogline = Boolean(contract?.logline?.trim());
  const hasPayoff = Boolean(contract?.coreEmotionalPayoff?.trim());
  const hasPositiveHooks = (profile.coreHooks?.length ?? 0) >= 1;
  checks.push({
    slotId: "reader_contract",
    label: "读者契约与核心卖点 (L0)",
    passed: hasLogline && hasPayoff && hasPositiveHooks,
    detail:
      hasLogline && hasPayoff && hasPositiveHooks
        ? `已确立卖点与情绪承诺：${contract!.coreEmotionalPayoff}`
        : "缺少完整 ReaderContract（需包含 logline、coreEmotionalPayoff 与至少 1 条核心卖点）",
  });

  // 1.5 World medium anchor & diegetic grammar (anti-anachronism anchor for planning & writing)
  const hasMediumAnchor = Boolean(contract?.worldMediumAnchor?.trim());
  const nativeVehicles = (contract?.diegeticGrammar?.nativeConflictVehicles ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
  const anachronismList = (contract?.diegeticGrammar?.anachronismBlacklist ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
  const diegeticGrammarPassed =
    hasMediumAnchor && nativeVehicles.length >= 2 && anachronismList.length >= 1;
  checks.push({
    slotId: "diegetic_grammar",
    label: "世界内生语法与反串味黑名单",
    passed: diegeticGrammarPassed,
    detail: diegeticGrammarPassed
      ? `已锚定世界媒介、${nativeVehicles.length} 类原生冲突载体与 ${anachronismList.length} 项反串味黑名单`
      : "ReaderContract 必须填写 worldMediumAnchor 与 diegeticGrammar（nativeConflictVehicles >= 2 项本世界正统冲突载体、anachronismBlacklist >= 1 项严禁串味的现代/异质语域）",
  });

  // 2. Positive taboo pairing
  const tabooCount = Math.max(
    draft.constitution.taboos?.length ?? 0,
    profile.taboos?.length ?? 0,
  );
  const pairCount = contract?.tabooDirectivePairs?.length ?? 0;
  const tabooPaired =
    tabooCount === 0 ||
    (pairCount > 0 &&
      contract!.tabooDirectivePairs.every(
        (p) => Boolean(p.taboo.trim()) && Boolean(p.positiveDirective.trim()),
      ));
  checks.push({
    slotId: "positive_taboo_pairs",
    label: "禁区正向替代配对",
    passed: tabooPaired,
    detail: tabooPaired
      ? `已配置 ${pairCount} 条禁区正向替代指令，避免写法僵死`
      : `存在 ${tabooCount} 条禁区但缺少正向替代指令 (tabooDirectivePairs)`,
  });

  // 3. Cast depth & social-circle ecology (L1: >=3 core deep cards + >=6 named characters total including supporting/minor social circle)
  const charEntities = draft.seedEntities.filter((e) => e.type === "character");
  const deepCards = profile.characterCards ?? [];
  const validDeepCards = deepCards.filter(
    (c) =>
      Boolean(c.name.trim()) &&
      Boolean(c.want.trim()) &&
      Boolean(c.fear.trim()) &&
      Boolean(c.misbelief.trim()) &&
      Boolean(c.voiceSample.trim()),
  );
  const hasProtagonist =
    charEntities.some((e) => e.tier === "protagonist") ||
    validDeepCards.some((c) => c.roleType === "protagonist");
  const castPassed =
    hasProtagonist && charEntities.length >= minCastCount && validDeepCards.length >= 3;
  checks.push({
    slotId: "cast_depth",
    label: `三层角色生态与阵容规模 (L1 >=${minCastCount}人)`,
    passed: castPassed,
    detail: castPassed
      ? `共 ${charEntities.length} 名具名角色（含 ${validDeepCards.length} 张核心深度卡及常驻配角/势力成员）`
      : `当前角色实体 ${charEntities.length} 名、完整深度卡 ${validDeepCards.length} 张、含主角=${hasProtagonist}（要求 >=${minCastCount} 名角色且 >=3 张核心深度卡）`,
  });

  // 4. Relationship graph
  const relEdges = profile.relationshipGraph ?? [];
  const hasValidRel =
    relEdges.length >= 1 &&
    relEdges.some(
      (r) =>
        Boolean(r.entryState.trim()) &&
        Boolean(r.volumeExitTarget.trim()) &&
        Boolean(r.coreTension.trim()),
    );
  checks.push({
    slotId: "relationship_graph",
    label: "核心关系起止弧线",
    passed: hasValidRel,
    detail: hasValidRel
      ? `已定义 ${relEdges.length} 条关系梯度轨迹`
      : "缺少明确的核心关系起点 (entryState)、卷末目标 (volumeExitTarget) 与核心张力",
  });

  // 5. Stage catalog (L2: >=6 distinct physical stages for rotating_locations, or >=4 for anchored_arena)
  const locEntities = draft.seedEntities.filter((e) => e.type === "location");
  const stages = profile.stageCatalog ?? [];
  const validStages = stages.filter(
    (s) => Boolean(s.name.trim()) && (s.sensoryDetails?.length ?? 0) >= 2,
  );
  const minRequiredStages = stagePolicy === "anchored_arena" ? 4 : 6;
  const stagesPassed =
    locEntities.length >= minRequiredStages &&
    validStages.length >= minRequiredStages;
  checks.push({
    slotId: "stage_catalog",
    label: `多维物理舞台目录 (L2 >=${minRequiredStages}场景${stagePolicy === "anchored_arena" ? "·固定主舞台模式" : ""})`,
    passed: stagesPassed,
    detail: stagesPassed
      ? `已配置 ${validStages.length} 个带感官细节的独立舞台`
      : `当前地点实体 ${locEntities.length} 个、达标感官舞台 ${validStages.length} 个（要求 >=${minRequiredStages}）`,
  });

  const knownEntityIds = new Set(draft.seedEntities.map((entity) => entity.id));
  const invalidDiscoveryPredicates = stages.flatMap((stage) =>
    (stage.discoveryPredicates ?? [])
      .filter(
        (assertion) =>
          !assertion ||
          typeof assertion !== "object" ||
          typeof assertion.subjectId !== "string" ||
          !knownEntityIds.has(assertion.subjectId) ||
          typeof assertion.predicate !== "string" ||
          typeof assertion.op !== "string" ||
          typeof assertion.label !== "string" ||
          (assertion.objectEntityId !== undefined &&
            !knownEntityIds.has(assertion.objectEntityId)),
      )
      .map(() => stage.entityId),
  );
  const invalidConnections = stages.flatMap((stage) =>
    (stage.connections ?? [])
      .filter(
        (connection) =>
          !connection ||
          typeof connection !== "object" ||
          typeof connection.toStageId !== "string" ||
          (connection.minTravelMinutes !== undefined &&
            (!Number.isFinite(connection.minTravelMinutes) ||
              connection.minTravelMinutes < 0)),
      )
      .map(() => stage.entityId),
  );
  const accessContractPassed =
    invalidDiscoveryPredicates.length === 0 && invalidConnections.length === 0;
  checks.push({
    slotId: "stage_access_contract",
    label: "舞台发现谓词与可达连接结构",
    passed: accessContractPassed,
    detail: accessContractPassed
      ? "发现谓词均为结构化 StatePredicateAssertion，可达连接均含目标舞台与合法旅程时间"
      : `发现谓词或连接结构非法（发现谓词舞台=${Array.from(new Set(invalidDiscoveryPredicates)).join(",") || "无"}；连接舞台=${Array.from(new Set(invalidConnections)).join(",") || "无"}）。必须使用 {subjectId,predicate,op,objectEntityId,expectedValue,label} 与 {toStageId,minTravelMinutes}，禁止自然语言字符串；开局已知普通舞台不要设置 discoveryPredicates`,
  });

  const keyEventPolicies = profile.keyEventPolicies ?? [];
  const keyEventContractPassed = keyEventPolicies.every(
    (policy) =>
      typeof policy.eventKey === "string" &&
      policy.eventKey.trim().length > 0 &&
      Number.isInteger(policy.maxOccurrences) &&
      policy.maxOccurrences > 0 &&
      Array.isArray(policy.allowedChapterRanges) &&
      policy.allowedChapterRanges.every(
        (range) =>
          Array.isArray(range) &&
          range.length === 2 &&
          range.every((chapter) => Number.isInteger(chapter) && chapter > 0),
      ) &&
      (!policy.requiredDeltaTarget ||
        (typeof policy.requiredDeltaTarget.subjectId === "string" &&
          knownEntityIds.has(policy.requiredDeltaTarget.subjectId) &&
          typeof policy.requiredDeltaTarget.dimension === "string" &&
          typeof policy.requiredDeltaTarget.toState === "string")),
  );
  checks.push({
    slotId: "key_event_contract",
    label: "关键事件章窗与目标变化结构",
    passed: keyEventContractPassed,
    detail: keyEventContractPassed
      ? `已登记 ${keyEventPolicies.length} 项关键事件策略`
      : "keyEventPolicies 必须包含 eventKey、正整数 maxOccurrences、[start,end] 章窗；requiredDeltaTarget 必须包含 subjectId、dimension、toState，禁止自然语言替代结构",
  });

  // 6. Genre beat template binding & Volume 1 spine
  const tplId =
    options?.templateId ?? profile.templateId ?? draft.bookRoadmap.templateId;
  const template = getGenreBeatTemplate(tplId);
  const facetKeys = new Set(draft.facetRegistry.map((f) => f.facetKey));
  const missingTemplateFacets = template.requiredFacetSeeds
    .filter((f) => !facetKeys.has(f.facetKey))
    .map((f) => f.facetKey);
  const vol1 = draft.volumePlans.find((v) => v.volumeNumber === 1) ?? draft.volumePlans[0];
  const validVolRange =
    Array.isArray(vol1?.chapterRange) &&
    vol1.chapterRange.length === 2 &&
    Number.isInteger(vol1.chapterRange[0]) &&
    Number.isInteger(vol1.chapterRange[1]) &&
    vol1.chapterRange[0] >= 1 &&
    vol1.chapterRange[1] >= vol1.chapterRange[0];
  const spine = profile.narrativeSpine ?? draft.bookRoadmap.narrativeSpine;
  const templateBound =
    missingTemplateFacets.length === 0 &&
    Boolean(vol1) &&
    validVolRange &&
    Boolean(spine && spine.spineBeats.length >= 4);
  checks.push({
    slotId: "genre_beat_binding",
    label: `题材节拍包绑定 (${template.templateId})`,
    passed: templateBound,
    detail: templateBound
      ? `已注入全部必需 Facet 与第 1 卷脊柱节拍 (${spine!.spineBeats.length} 节点)`
      : `缺失模板 Facet [${missingTemplateFacets.join(", ")}]、第 1 卷合法 chapterRange 或脊柱节拍`,
  });

  // 7. Arc 1..2 StateDelta budgets, timeSpanBudget & span <= maxChaptersPerArc
  const firstTwoArcs = draft.arcPlans.slice(0, 2);
  const timeHorizon = profile.timeHorizon ?? draft.bookRoadmap.timeHorizon;
  const hasTimeHorizon = Boolean(
    timeHorizon &&
      timeHorizon.totalValue > 0 &&
      (timeHorizon.unit === "hours"
        ? timeHorizon.estimatedTotalDays > 0
        : timeHorizon.estimatedTotalDays >= 1) &&
      timeHorizon.startCalendarLabel?.trim(),
  );
  const arcsHaveTimeBudget = firstTwoArcs.every(
    (arc) =>
      Boolean(arc.timeSpanBudget) &&
      arc.timeSpanBudget!.expectedEndDay >= arc.timeSpanBudget!.expectedStartDay &&
      Boolean(arc.timeSpanBudget!.startCalendarLabel?.trim()),
  );
  let calendarDiscontinuityError = "";
  for (let i = 1; i < draft.arcPlans.length; i++) {
    const prevArc = draft.arcPlans[i - 1]!;
    const currArc = draft.arcPlans[i]!;
    if (!prevArc.timeSpanBudget || !currArc.timeSpanBudget) continue;
    const dayGap =
      currArc.timeSpanBudget.expectedStartDay -
      prevArc.timeSpanBudget.expectedEndDay;
    const pm = prevArc.timeSpanBudget.endCalendarMonth;
    const cm = currArc.timeSpanBudget.startCalendarMonth;
    if (pm !== undefined && cm !== undefined) {
      const mGap = cm >= pm ? cm - pm : cm - pm + 12;
      if (dayGap <= 5 && mGap >= 2 && mGap <= 10) {
        calendarDiscontinuityError = `${prevArc.arcId}(Day ${prevArc.timeSpanBudget.expectedEndDay}/${prevArc.timeSpanBudget.endCalendarLabel}) -> ${currArc.arcId}(Day ${currArc.timeSpanBudget.expectedStartDay}/${currArc.timeSpanBudget.startCalendarLabel}) 仅隔 ${dayGap} 天却跳了 ${mGap} 个月`;
        break;
      }
    }
  }
  checks.push({
    slotId: "time_horizon_budget",
    label: "全书时间总盘子与幕级时间预算",
    passed: hasTimeHorizon && arcsHaveTimeBudget && !calendarDiscontinuityError,
    detail:
      calendarDiscontinuityError
        ? `跨幕日历断层：${calendarDiscontinuityError}`
        : hasTimeHorizon && arcsHaveTimeBudget
          ? `全书跨度=${timeHorizon!.totalValue}${timeHorizon!.unit}（约 ${timeHorizon!.estimatedTotalDays} 天，起点 ${timeHorizon!.startCalendarLabel}），前两幕均已定时间预算且日历连续`
          : `缺少全书 TimeHorizonSpec（estimatedTotalDays/startCalendarLabel）或前两幕缺少 timeSpanBudget`,
  });

  const arcsValid =
    firstTwoArcs.length >= 2 &&
    firstTwoArcs.every((arc) => {
      const span = arc.chapterRange[1] - arc.chapterRange[0] + 1;
      const deltas = arc.requiredDeltas ?? [];
      const nonElastic = deltas.filter((d) => d.irreversibility !== "elastic");
      return (
        span >= 3 &&
        span <= maxChaptersPerArc &&
        deltas.length >= span &&
        nonElastic.length >= Math.ceil(span * 0.6) &&
        (arc.emotionCurve?.length ?? 0) >= span
      );
    });
  checks.push({
    slotId: "arc_delta_budgets",
    label: `前两幕变化量与幕长门禁 (<=${maxChaptersPerArc}章/幕)`,
    passed: arcsValid,
    detail: arcsValid
      ? `前 ${firstTwoArcs.length} 幕均具备足额 requiredDeltas 与情绪波浪曲线`
      : `前两幕至少需 2 幕、每幕 3..${maxChaptersPerArc} 章，且每幕 requiredDeltas >= 章数、含逐章 emotionCurve`,
  });

  // 7.5 First volume & initial arcs conflict-engine rotation check
  const conflictEngineRes = vol1
    ? evaluateVolumeConflictEngineCompliance({
        volume: vol1,
        initialArcs: firstTwoArcs,
        templateId: tplId,
      })
    : {
        passed: false,
        violations: ["缺少第 1 卷 VolumePlan"],
        detail: "缺少第 1 卷 VolumePlan，无法校验冲突引擎",
      };
  checks.push({
    slotId: "conflict_engine_rotation",
    label: "首卷主冲突引擎与前两幕玩法轮换",
    passed: conflictEngineRes.passed,
    detail: conflictEngineRes.detail,
  });

  // 8. StyleDNA & MotifBudget separation
  const styleGuideText = [
    ...(draft.constitution.styleGuide ?? []),
    profile.styleDna?.narrativeDistance ?? "",
    profile.styleDna?.sentenceRhythm ?? "",
    profile.styleDna?.subtextRule ?? "",
  ].join(" ");
  const leakedPropsInStyle = CONCRETE_PROP_PATTERNS.filter((p) =>
    styleGuideText.includes(p),
  );
  const hasStyleDna = Boolean(
    profile.styleDna &&
      profile.styleDna.narrativeDistance.trim() &&
      profile.styleDna.subtextRule.trim(),
  );
  const motifBudgetCount = profile.motifBudget?.length ?? 0;
  const styleSeparated =
    hasStyleDna && leakedPropsInStyle.length === 0 && motifBudgetCount >= 2;
  checks.push({
    slotId: "style_motif_separation",
    label: "StyleDNA 与 MotifBudget 隔离",
    passed: styleSeparated,
    detail: styleSeparated
      ? `文风仅含语法节奏规则，已登记 ${motifBudgetCount} 项意象配额预算`
      : leakedPropsInStyle.length > 0
        ? `StyleDNA/styleGuide 中混入了具体意象词 [${leakedPropsInStyle.join(", ")}]，必须移入 MotifBudget`
        : "缺少完整 StyleDNA 或 MotifBudget（至少登记 2 项高辨识度意象预算）",
  });

  const missingSlotIds = checks.filter((c) => !c.passed).map((c) => c.slotId);
  return {
    passed: missingSlotIds.length === 0,
    checks,
    missingSlotIds,
  };
}
