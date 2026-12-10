import type {
  ArcOutcomePolarity,
  ArcPlan,
  ConflictEngine,
  ConflictEngineFamily,
  ConflictEngineGuard,
  DiegeticGrammar,
  VolumePlan,
} from "../domain/index.js";

export interface ConflictEngineProfile {
  id: ConflictEngine;
  family: ConflictEngineFamily;
  label: string;
  coreDriver: string;
  forbiddenCrutch: string;
  expectedPayoffStyle: string;
}

export const CONFLICT_ENGINE_IDS: readonly ConflictEngine[] = [
  "investigation",
  "survival_escape",
  "trial_competition",
  "negotiation_politics",
  "infiltration_heist",
  "defense_escort",
  "expedition_discovery",
  "direct_confrontation",
  "relational_dilemma",
] as const;

export const ARC_OUTCOME_POLARITIES: readonly ArcOutcomePolarity[] = [
  "decisive_win",
  "costly_advance",
  "partial_setback",
  "strategic_retreat",
] as const;

export const CONFLICT_ENGINE_PROFILES: Record<ConflictEngine, ConflictEngineProfile> = {
  investigation: {
    id: "investigation",
    family: "cerebral",
    label: "调查取证 / 线索拼图",
    coreDriver: "围绕异常现场、物证证人、信息差与多方口供漏洞抽丝剥茧，还原隐藏真相",
    forbiddenCrutch: "禁止退化为原地开会念设定或重复前幕已确认的旧线索公审",
    expectedPayoffStyle: "拼出关键盲区时的恍然大悟与信息反杀",
  },
  negotiation_politics: {
    id: "negotiation_politics",
    family: "cerebral",
    label: "博弈谈判 / 势力合纵",
    coreDriver: "以真实实力威慑、利益交换、派系裂痕、人情债务或底牌亮剑重构各方格局",
    forbiddenCrutch: "必须使用本世界原生筹码（见 diegeticGrammar），严禁退化为现代金融合同套利或行政审批流",
    expectedPayoffStyle: "借力打力、以小博大改写势力天平的格局快感",
  },
  survival_escape: {
    id: "survival_escape",
    family: "kinetic",
    label: "绝境求生 / 追杀突围",
    coreDriver: "高压追杀、绝地封锁、恶劣环境与补给/伤势倒计时，靠临场决断与险中求活杀出生路",
    forbiddenCrutch: "严禁把求生高潮写成查旧账、核批号、对印槽或走文书程序质证",
    expectedPayoffStyle: "肾上腺素拉满的死里逃生与绝境反杀",
  },
  infiltration_heist: {
    id: "infiltration_heist",
    family: "kinetic",
    label: "潜入夺物 / 暗线奇袭",
    coreDriver: "摸清防卫弱点、乔装潜伏、声东击西、限时窃取/破坏核心目标并在惊变中脱身",
    forbiddenCrutch: "严禁把潜入高潮写成公堂对质、核验回执或文书扯皮",
    expectedPayoffStyle: "步步惊心的精准下手与虎口拔牙的爽感",
  },
  defense_escort: {
    id: "defense_escort",
    family: "kinetic",
    label: "据守护送 / 阵地抗压",
    coreDriver: "守护要地、同伴或关键目标顶住连番猛攻与内患，依托地形、布局与意志硬扛破围",
    forbiddenCrutch: "严禁把守护危机降格为商队物流合同纠纷或账目核赔",
    expectedPayoffStyle: "寸步不退的悲壮坚守与援军/反击落地的扬眉吐气",
  },
  expedition_discovery: {
    id: "expedition_discovery",
    family: "kinetic",
    label: "未知探索 / 奇观求解",
    coreDriver: "深入未知险地、秘境遗迹或异质空间，凭感官直觉、技艺试错与胆魄解开原生世界奇观与禁制",
    forbiddenCrutch: "严禁把探索奇观写成现代工程参数测绘、节点协议或账簿比对",
    expectedPayoffStyle: "世界观视野骤然打开的惊奇感、机缘收获与未知敬畏",
  },
  direct_confrontation: {
    id: "direct_confrontation",
    family: "kinetic",
    label: "正面交锋 / 强敌破局",
    coreDriver: "退无可退的正面碰撞，凭硬实力、功法/技艺克制、战局算计与孤注一掷当场击溃强敌或立威",
    forbiddenCrutch: "严禁靠程序否决、查批号或签字手续取代实打实的正面决断",
    expectedPayoffStyle: "积蓄已久后的酣畅淋漓爆发与无可辩驳的立威爽感",
  },
  trial_competition: {
    id: "trial_competition",
    family: "character_arena",
    label: "试炼大比 / 技艺竞逐",
    coreDriver: "公开规则下的同台竞技、秘境大考或技艺比拼，在众目睽睽下凭真本事与临场奇招脱颖而出",
    forbiddenCrutch: "严禁把比试高潮变成场外举报走流程或文书复核取消资格",
    expectedPayoffStyle: "厚积薄发、当众破质疑与名声鹊起的畅快回报",
  },
  relational_dilemma: {
    id: "relational_dilemma",
    family: "character_arena",
    label: "关系抉择 / 信念撕裂与升温",
    coreDriver: "围绕核心人物间的信任危机、旧约代价、情感升温、师徒/盟友分歧或不可逆承诺推进人物弧线",
    forbiddenCrutch: "严禁让核心关系原地踏步（如反复维持同一未决张力），必须产生真实情感落地或决裂",
    expectedPayoffStyle: "直击人心的情感共振、关系定型与宿命感",
  },
};

export const CONFLICT_ENGINE_FAMILY_LABELS: Record<ConflictEngineFamily, string> = {
  cerebral: "智谋文斗族（investigation / negotiation_politics）",
  kinetic: "行动奇观族（survival_escape / infiltration_heist / defense_escort / expedition_discovery / direct_confrontation）",
  character_arena: "竞逐情感族（trial_competition / relational_dilemma）",
};

const VALID_ENGINE_SET = new Set<string>(CONFLICT_ENGINE_IDS);
const VALID_OUTCOME_SET = new Set<string>(ARC_OUTCOME_POLARITIES);

/**
 * Pure morphological enum normalization (trim/lowercase/hyphen-to-underscore only).
 * Never guesses conflict engine semantics from free prose via regex.
 */
export function normalizeConflictEngineToken(raw: unknown): ConflictEngine | undefined {
  if (typeof raw !== "string") return undefined;
  const norm = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return VALID_ENGINE_SET.has(norm) ? (norm as ConflictEngine) : undefined;
}

export function normalizeArcOutcomeToken(raw: unknown): ArcOutcomePolarity | undefined {
  if (typeof raw !== "string") return undefined;
  const norm = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return VALID_OUTCOME_SET.has(norm) ? (norm as ArcOutcomePolarity) : undefined;
}

export function getConflictEngineFamily(engine: ConflictEngine): ConflictEngineFamily {
  return CONFLICT_ENGINE_PROFILES[engine].family;
}

export interface ConflictEnginePolicy {
  maxConsecutiveSameEngine: number;
  maxConsecutiveSameFamily: number;
  minDistinctEnginesPerVolume: number;
  minDistinctFamiliesPerVolume: number;
  relaxedEngines?: ReadonlySet<ConflictEngine>;
}

export function getConflictEnginePolicyForTemplate(
  templateId?: string,
): ConflictEnginePolicy {
  if (templateId === "romance_v1") {
    return {
      maxConsecutiveSameEngine: 1,
      maxConsecutiveSameFamily: 2,
      minDistinctEnginesPerVolume: 3,
      minDistinctFamiliesPerVolume: 2,
      relaxedEngines: new Set<ConflictEngine>(["relational_dilemma"]),
    };
  }
  if (templateId === "dialectic_arena_v1") {
    return {
      maxConsecutiveSameEngine: 1,
      maxConsecutiveSameFamily: 3,
      minDistinctEnginesPerVolume: 3,
      minDistinctFamiliesPerVolume: 2,
    };
  }
  return {
    maxConsecutiveSameEngine: 1,
    maxConsecutiveSameFamily: 2,
    minDistinctEnginesPerVolume: 3,
    minDistinctFamiliesPerVolume: 2,
  };
}

export function computeConflictEngineGuards(input: {
  allPreviousArcs: ArcPlan[];
  currentVolumeArcs: ArcPlan[];
  previousVolumes?: VolumePlan[];
  templateId?: string;
}): ConflictEngineGuard {
  const policy = getConflictEnginePolicyForTemplate(input.templateId);
  const sortedPrev = [...input.allPreviousArcs]
    .filter((a) => Boolean(normalizeConflictEngineToken(a.conflictEngine)))
    .sort((a, b) => a.chapterRange[0] - b.chapterRange[0]);

  const recentArcEngines = sortedPrev.slice(-4).map((a) => {
    const engine = normalizeConflictEngineToken(a.conflictEngine)!;
    const outcome = normalizeArcOutcomeToken(a.protagonistOutcome);
    return {
      arcId: a.arcId,
      volumeNumber: a.volumeNumber,
      conflictEngine: engine,
      family: getConflictEngineFamily(engine),
      ...(outcome ? { protagonistOutcome: outcome } : {}),
    };
  });

  const bannedEngines = new Set<ConflictEngine>();
  const bannedFamilies = new Set<ConflictEngineFamily>();

  // 1. Consecutive same-engine ban
  if (sortedPrev.length > 0) {
    const lastEngine = normalizeConflictEngineToken(
      sortedPrev[sortedPrev.length - 1]!.conflictEngine,
    )!;
    let streak = 1;
    for (let i = sortedPrev.length - 2; i >= 0; i--) {
      if (normalizeConflictEngineToken(sortedPrev[i]!.conflictEngine) === lastEngine) {
        streak += 1;
      } else {
        break;
      }
    }
    const maxForThisEngine = policy.relaxedEngines?.has(lastEngine)
      ? policy.maxConsecutiveSameEngine + 1
      : policy.maxConsecutiveSameEngine;
    if (streak >= maxForThisEngine) {
      bannedEngines.add(lastEngine);
    }

    // 2. Consecutive same-family ban (prevents cerebral ping-pong: investigation <-> negotiation_politics)
    const lastFamily = getConflictEngineFamily(lastEngine);
    let famStreak = 1;
    for (let i = sortedPrev.length - 2; i >= 0; i--) {
      const eng = normalizeConflictEngineToken(sortedPrev[i]!.conflictEngine)!;
      if (getConflictEngineFamily(eng) === lastFamily) {
        famStreak += 1;
      } else {
        break;
      }
    }
    if (famStreak >= policy.maxConsecutiveSameFamily) {
      bannedFamilies.add(lastFamily);
      for (const eng of CONFLICT_ENGINE_IDS) {
        if (getConflictEngineFamily(eng) === lastFamily) {
          bannedEngines.add(eng);
        }
      }
    }
  }

  // 3. Current volume coverage tracking
  const usedEnginesInCurrentVolume = Array.from(
    new Set(
      input.currentVolumeArcs
        .map((a) => normalizeConflictEngineToken(a.conflictEngine))
        .filter((e): e is ConflictEngine => Boolean(e)),
    ),
  );
  const usedFamiliesInCurrentVolume = Array.from(
    new Set(usedEnginesInCurrentVolume.map(getConflictEngineFamily)),
  );
  const usedOutcomesInCurrentVolume = Array.from(
    new Set(
      input.currentVolumeArcs
        .map((a) => normalizeArcOutcomeToken(a.protagonistOutcome))
        .filter((o): o is ArcOutcomePolarity => Boolean(o)),
    ),
  );

  const usedEngineSet = new Set(usedEnginesInCurrentVolume);
  const usedFamilySet = new Set(usedFamiliesInCurrentVolume);
  const recommendedEnginesForNextArc = CONFLICT_ENGINE_IDS.filter(
    (eng) => !bannedEngines.has(eng),
  ).sort((a, b) => {
    const famUnseenA = usedFamilySet.has(getConflictEngineFamily(a)) ? 1 : 0;
    const famUnseenB = usedFamilySet.has(getConflictEngineFamily(b)) ? 1 : 0;
    if (famUnseenA !== famUnseenB) return famUnseenA - famUnseenB;
    const engUnseenA = usedEngineSet.has(a) ? 1 : 0;
    const engUnseenB = usedEngineSet.has(b) ? 1 : 0;
    return engUnseenA - engUnseenB;
  });

  // 4. Cross-volume primary conflict engine cooldown
  const prevVolEngines = [...(input.previousVolumes ?? [])]
    .sort((a, b) => a.volumeNumber - b.volumeNumber)
    .map((v) => normalizeConflictEngineToken(v.primaryConflictEngine))
    .filter((e): e is ConflictEngine => Boolean(e));
  const bannedPrimaryEnginesForNextVolume = new Set<ConflictEngine>();
  const bannedPrimaryFamiliesForNextVolume = new Set<ConflictEngineFamily>();
  if (prevVolEngines.length > 0) {
    const lastVolEng = prevVolEngines[prevVolEngines.length - 1]!;
    bannedPrimaryEnginesForNextVolume.add(lastVolEng);
    if (prevVolEngines.length >= 2) {
      const prev2Fam = getConflictEngineFamily(prevVolEngines[prevVolEngines.length - 2]!);
      const lastFam = getConflictEngineFamily(lastVolEng);
      if (prev2Fam === lastFam) {
        bannedPrimaryFamiliesForNextVolume.add(lastFam);
        for (const eng of CONFLICT_ENGINE_IDS) {
          if (getConflictEngineFamily(eng) === lastFam) {
            bannedPrimaryEnginesForNextVolume.add(eng);
          }
        }
      }
    }
  }

  const parts: string[] = [];
  if (bannedEngines.size > 0) {
    parts.push(`本幕禁用冲突引擎：[${Array.from(bannedEngines).join(", ")}]`);
  }
  if (bannedFamilies.size > 0) {
    parts.push(
      `已达同宏观族连发上限，本幕必须跳出：[${Array.from(bannedFamilies).map((f) => CONFLICT_ENGINE_FAMILY_LABELS[f]).join("；")}]`,
    );
  }
  if (recommendedEnginesForNextArc.length > 0) {
    parts.push(
      `优先选用本卷尚未展开的新玩法：[${recommendedEnginesForNextArc.slice(0, 4).join(", ")}]`,
    );
  }
  if (
    usedOutcomesInCurrentVolume.length === 1 &&
    usedOutcomesInCurrentVolume[0] === "costly_advance" &&
    input.currentVolumeArcs.length >= 2
  ) {
    parts.push(
      "本卷前几幕均为 costly_advance（惨胜推进），本幕建议切换为 decisive_win（痛快破局爽点）或 partial_setback / strategic_retreat（真实受挫转进）打破憋屈单调",
    );
  }

  return {
    recentArcEngines,
    bannedEnginesForNextArc: Array.from(bannedEngines),
    bannedFamiliesForNextArc: Array.from(bannedFamilies),
    recommendedEnginesForNextArc,
    usedEnginesInCurrentVolume,
    usedFamiliesInCurrentVolume,
    usedOutcomesInCurrentVolume,
    bannedPrimaryEnginesForNextVolume: Array.from(bannedPrimaryEnginesForNextVolume),
    bannedPrimaryFamiliesForNextVolume: Array.from(bannedPrimaryFamiliesForNextVolume),
    guidanceNote: parts.join("；") || "请在 9 类通用冲突引擎中选择最贴合本幕核心冲突且与上幕不同的玩法。",
  };
}

export interface ConflictEngineComplianceResult {
  passed: boolean;
  violations: string[];
  detail: string;
}

export function evaluateArcConflictEngineCompliance(input: {
  arc: ArcPlan;
  guard: ConflictEngineGuard;
  currentVolumeArcs: ArcPlan[];
  isClosingArcInVolume?: boolean;
  templateId?: string;
}): ConflictEngineComplianceResult {
  const policy = getConflictEnginePolicyForTemplate(input.templateId);
  const violations: string[] = [];
  const engine = normalizeConflictEngineToken(input.arc.conflictEngine);
  if (!engine) {
    violations.push(
      `幕 ${input.arc.arcId} 缺少合法 conflictEngine（必须为 [${CONFLICT_ENGINE_IDS.join(" | ")}] 之一）`,
    );
    return { passed: false, violations, detail: violations.join("；") };
  }

  const family = getConflictEngineFamily(engine);
  if (input.guard.bannedFamiliesForNextArc.includes(family)) {
    violations.push(
      `幕 ${input.arc.arcId} 的 conflictEngine="${engine}" 仍属已连续触发上限的宏观族 "${family}"（${CONFLICT_ENGINE_FAMILY_LABELS[family]}），本幕必须切换至其他宏观族（推荐：[${input.guard.recommendedEnginesForNextArc.slice(0, 4).join(", ")}]）`,
    );
  } else if (input.guard.bannedEnginesForNextArc.includes(engine)) {
    violations.push(
      `幕 ${input.arc.arcId} 复用了处于冷却期的 conflictEngine="${engine}"，必须改换不同引擎（推荐：[${input.guard.recommendedEnginesForNextArc.slice(0, 4).join(", ")}]）`,
    );
  }

  // Volume-level diversity check once the volume reaches >= 4 arcs (including this arc)
  const volEnginesAfter = new Set<ConflictEngine>([
    ...input.guard.usedEnginesInCurrentVolume,
    engine,
  ]);
  const volFamiliesAfter = new Set<ConflictEngineFamily>([
    ...input.guard.usedFamiliesInCurrentVolume,
    family,
  ]);
  const totalTaggedArcsInVol =
    input.currentVolumeArcs.filter((a) => Boolean(normalizeConflictEngineToken(a.conflictEngine)))
      .length + 1;
  if (totalTaggedArcsInVol >= 4 || (input.isClosingArcInVolume && totalTaggedArcsInVol >= 3)) {
    const minEngines = Math.min(policy.minDistinctEnginesPerVolume, totalTaggedArcsInVol);
    if (volEnginesAfter.size < minEngines) {
      violations.push(
        `本卷已规划 ${totalTaggedArcsInVol} 幕，仅覆盖 ${volEnginesAfter.size} 种 conflictEngine（[${Array.from(volEnginesAfter).join(", ")}]），至少需覆盖 ${minEngines} 种不同冲突引擎`,
      );
    }
    if (volFamiliesAfter.size < policy.minDistinctFamiliesPerVolume) {
      violations.push(
        `本卷已规划 ${totalTaggedArcsInVol} 幕，全部局限在单一宏观族 [${Array.from(volFamiliesAfter).join(", ")}]，至少须覆盖 ${policy.minDistinctFamiliesPerVolume} 个不同宏观族（例如切入行动奇观族或竞逐情感族）`,
      );
    }
  }

  // Outcome variety check on closing arc of a >=4-arc volume (breaks monotone "every arc is costly_advance")
  const outcome = normalizeArcOutcomeToken(input.arc.protagonistOutcome);
  if (input.isClosingArcInVolume && outcome) {
    const taggedOutcomes = [
      ...input.currentVolumeArcs
        .map((a) => normalizeArcOutcomeToken(a.protagonistOutcome))
        .filter((o): o is ArcOutcomePolarity => Boolean(o)),
      outcome,
    ];
    const distinctOutcomes = new Set(taggedOutcomes);
    if (taggedOutcomes.length >= 4 && distinctOutcomes.size < 2) {
      violations.push(
        `本卷 ${taggedOutcomes.length} 幕的 protagonistOutcome 全部清一色为 "${outcome}"，卷末幕请给出明确的节奏反差（如 decisive_win 痛快收网或 partial_setback / strategic_retreat 真实代价转折）`,
      );
    }
  }

  return {
    passed: violations.length === 0,
    violations,
    detail:
      violations.length === 0
        ? `冲突引擎校验通过：${engine}（${CONFLICT_ENGINE_PROFILES[engine].label} / 族=${family}${outcome ? ` / 极性=${outcome}` : ""}）`
        : violations.join("；"),
  };
}

export function evaluateVolumeConflictEngineCompliance(input: {
  volume: VolumePlan;
  initialArcs: ArcPlan[];
  previousVolumes?: VolumePlan[];
  previousClosingArc?: ArcPlan;
  templateId?: string;
}): ConflictEngineComplianceResult {
  const violations: string[] = [];
  const primary = normalizeConflictEngineToken(input.volume.primaryConflictEngine);
  if (!primary) {
    violations.push(
      `第 ${input.volume.volumeNumber} 卷缺少合法 primaryConflictEngine（必须为 [${CONFLICT_ENGINE_IDS.join(" | ")}] 之一）`,
    );
  }

  const prevArcs = input.previousClosingArc ? [input.previousClosingArc] : [];
  const guard = computeConflictEngineGuards({
    allPreviousArcs: prevArcs,
    currentVolumeArcs: [],
    previousVolumes: input.previousVolumes,
    templateId: input.templateId,
  });

  if (primary) {
    const primaryFamily = getConflictEngineFamily(primary);
    if (guard.bannedPrimaryFamiliesForNextVolume.includes(primaryFamily)) {
      violations.push(
        `第 ${input.volume.volumeNumber} 卷主冲突引擎 "${primary}" 仍落在连续两卷已用的宏观族 "${primaryFamily}" 内，跨卷必须更换宏观族`,
      );
    } else if (guard.bannedPrimaryEnginesForNextVolume.includes(primary)) {
      violations.push(
        `第 ${input.volume.volumeNumber} 卷主冲突引擎 "${primary}" 与上一卷主引擎重复，跨卷必须换用全新主冲突引擎`,
      );
    }
  }

  const firstTwo = input.initialArcs.slice(0, 2);
  const firstTwoEngines: ConflictEngine[] = [];
  for (let i = 0; i < firstTwo.length; i++) {
    const arc = firstTwo[i]!;
    const eng = normalizeConflictEngineToken(arc.conflictEngine);
    if (!eng) {
      violations.push(
        `${arc.arcId} 缺少合法 conflictEngine（必须为 [${CONFLICT_ENGINE_IDS.join(" | ")}] 之一）`,
      );
      continue;
    }
    firstTwoEngines.push(eng);
    if (i === 0 && input.previousClosingArc) {
      const prevCloseEng = normalizeConflictEngineToken(
        input.previousClosingArc.conflictEngine,
      );
      if (prevCloseEng && eng === prevCloseEng) {
        violations.push(
          `新卷首幕 ${arc.arcId} 的 conflictEngine="${eng}" 与上卷收尾幕 ${input.previousClosingArc.arcId} 完全重复，跨卷开篇必须换用新冲突引擎`,
        );
      }
    }
  }
  if (firstTwoEngines.length >= 2 && firstTwoEngines[0] === firstTwoEngines[1]) {
    violations.push(
      `第 ${input.volume.volumeNumber} 卷前两幕均使用了相同的 conflictEngine="${firstTwoEngines[0]}"，前两幕必须采用不同冲突引擎`,
    );
  }

  return {
    passed: violations.length === 0,
    violations,
    detail:
      violations.length === 0
        ? `卷级冲突引擎校验通过：主引擎=${primary}，前两幕=[${firstTwoEngines.join(" -> ")}]`
        : violations.join("；"),
  };
}

/**
 * Renders a concise, genre-agnostic behavioral contract for a chosen arc's
 * conflictEngine + book's diegeticGrammar, injected into OutlineDryRunner & Stage 2 Auditor.
 */
export function renderArcTextureAndEngineContract(input: {
  arc?: ArcPlan;
  worldMediumAnchor?: string;
  diegeticGrammar?: DiegeticGrammar;
}): string {
  const lines: string[] = [];
  const engine = normalizeConflictEngineToken(input.arc?.conflictEngine);
  if (engine) {
    const profile = CONFLICT_ENGINE_PROFILES[engine];
    const outcome = normalizeArcOutcomeToken(input.arc?.protagonistOutcome);
    lines.push(
      `- 【本幕冲突引擎硬契约】engine="${profile.id}"（${profile.label}｜宏观族=${profile.family}${outcome ? `｜结局极性=${outcome}` : ""}）`,
    );
    lines.push(`  · 核心推进力：${profile.coreDriver}`);
    lines.push(`  · 严禁退化拐杖：${profile.forbiddenCrutch}`);
    lines.push(`  · 预期读者回报：${profile.expectedPayoffStyle}`);
  }
  if (input.worldMediumAnchor?.trim()) {
    lines.push(`- 【世界观媒介与质感红线】：${input.worldMediumAnchor.trim()}`);
  }
  if (input.diegeticGrammar) {
    if (input.diegeticGrammar.nativeConflictVehicles?.length) {
      lines.push(
        `- 【本世界正统博弈与奇观载体（优先使用）】：${input.diegeticGrammar.nativeConflictVehicles.join(" / ")}`,
      );
    }
    if (input.diegeticGrammar.anachronismBlacklist?.length) {
      lines.push(
        `- 【本世界严禁串味黑名单（出现即判违规）】：${input.diegeticGrammar.anachronismBlacklist.join(" / ")}`,
      );
    }
    if (input.diegeticGrammar.nativeBreakthroughPath?.trim()) {
      lines.push(
        `- 【本世界正统突破/破局路径】：${input.diegeticGrammar.nativeBreakthroughPath.trim()}`,
      );
    }
  }
  return lines.join("\n");
}
