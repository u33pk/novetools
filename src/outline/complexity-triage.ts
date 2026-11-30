import type {
  AuthorIntentDelta,
  ComplexityTriageReport,
  GenesisPitchOption,
} from "../domain/index.js";

/**
 * Extracts minimum requested cast size from author seed text (e.g. "不低于20人" -> 20).
 */
export function extractRequestedMinCast(seedInput?: string): number {
  const text = seedInput ?? "";
  const m =
    /(?:不低于|不能低于|至少|不少于|超过)\s*(\d{1,2})\s*人|(\d{1,2})\s*人以上/.exec(
      text,
    );
  const raw = m ? Number(m[1] ?? m[2]) : NaN;
  if (Number.isFinite(raw) && raw > 6) {
    return Math.min(35, Math.max(6, Math.floor(raw)));
  }
  return 6;
}

/**
 * Extracts minimum requested faction/polity count from author seed text
 * (e.g. "28个星系" / "十二个门派" / "10家企业" -> clamped to reasonable initial registration cap).
 */
export function extractRequestedMinFactions(seedInput?: string): number {
  const text = seedInput ?? "";
  const m =
    /(\d{1,2})\s*(?:个|大|家|支)?\s*(?:星系|国家|城邦|势力|阵营|门派|组织|代表团|会员)/.exec(
      text,
    );
  const raw = m ? Number(m[1]) : NaN;
  if (Number.isFinite(raw) && raw >= 4) {
    return Math.min(32, Math.floor(raw));
  }
  return 0;
}

/**
 * Pure deterministic Layer-1 complexity triage evaluated AFTER Pitch generation.
 * Decides whether a genesis run should stay on the fast `light` path or enter the
 * multi-agent `writers_room` (TruthBible + Faction Red-Team + Blind Detective).
 * Human authors and SimulatedAuthorAgent can still explicitly override the result.
 */
export function evaluateBlueprintComplexity(input: {
  seedInput: string;
  selectedPitch?: GenesisPitchOption;
  intentDelta?: AuthorIntentDelta;
  templateId?: string;
}): ComplexityTriageReport {
  const blob = [
    input.seedInput,
    input.selectedPitch?.title ?? "",
    input.selectedPitch?.logline ?? "",
    input.selectedPitch?.leadDynamic ?? "",
    input.selectedPitch?.keyTwistOrContrast ?? "",
    ...(input.selectedPitch?.embellishmentHighlights ?? []),
    ...(input.intentDelta?.worldAndPlotIntents ?? []),
    ...(input.intentDelta?.loadBearingRules ?? []),
  ].join("\n");

  const explicitMinCast = extractRequestedMinCast(blob);
  const requestedMinFactions = extractRequestedMinFactions(blob);
  // Multi-faction stories (e.g. 28 star systems / 12 sects) need enough named representatives
  // even when the author did not explicitly state a character headcount.
  const requestedMinCast =
    explicitMinCast > 6
      ? explicitMinCast
      : requestedMinFactions >= 8
        ? Math.min(18, Math.max(14, Math.ceil(requestedMinFactions * 0.55)))
        : explicitMinCast;
  const requiresHierarchyTopology =
    /(?:卫星星系|主星系|旋臂|内外层|常任理事|附庸|下辖|不是铁板一块|内部派系|层级划分|联邦|联盟)/.test(
      blob,
    );
  const hardTriggers: string[] = [];
  const softSignals: string[] = [];

  // Hard trigger 1: Large ensemble cast (>= 12 named characters) or large multi-polity topology (>= 8 factions)
  if (requestedMinCast >= 12) {
    hardTriggers.push(`大规模群像阵容需求（>=${requestedMinCast}人）`);
  }
  if (requestedMinFactions >= 8 || (requestedMinFactions >= 4 && requiresHierarchyTopology)) {
    hardTriggers.push(
      `多层级政权/势力拓扑博弈需求（${requestedMinFactions}方${requiresHierarchyTopology ? "+嵌套层级与内部裂痕" : ""}）`,
    );
  }

  // Hard trigger 2: Conspiracy + misdirection / fair-play mystery / political arena intrigue
  const hasConspiracy = /(?:阴谋|暗算|布局|做局|幕后黑手|各自.{0,4}阴谋|双.{0,2}阴谋|骗保|合纵连横|拆台|暗线)/.test(
    blob,
  );
  const hasMisdirectionOrClues =
    /(?:误导|烟雾弹|公平线索|根据线索|推测出|凶杀|密室|诡计|反转推理|悬疑推演|反恐|规则武器|星际武器|怼.{0,3}常)/.test(
      blob,
    );
  if (hasConspiracy && hasMisdirectionOrClues) {
    hardTriggers.push("多方博弈/阴谋叠加公平误导、奇观提案或推理验证需求");
  }

  // Hard trigger 3: Hard tactical world rule or structured full-roster dossier mechanics
  const hasHardRuleGame =
    /(?:保护期|尸体保护|死亡.{0,8}无法复活|不可触摸|不可被破坏|规则博弈|硬核机制|一票否决|规则武器|物理规则)/.test(
      blob,
    );
  const hasFullLoadout =
    /(?:完整技能列表|技能列表|物品列表|门派特性|完整配置|种族特征|各自.{0,3}使命)/.test(
      blob,
    );
  if (hasHardRuleGame || hasFullLoadout) {
    hardTriggers.push(
      hasHardRuleGame && hasFullLoadout
        ? "硬核世界规则博弈 + 全员/多势力结构化档案追踪需求"
        : hasHardRuleGame
          ? "强约束世界规则博弈机制需求"
          : "结构化能力/种族/势力档案追踪需求",
    );
  }

  // Soft signal 1: Multi-faction opposition or summit arena
  if (
    /(?:两家势力|双方势力|多方势力|阵营对抗|门派混战|势力博弈|常任理事|星际联盟|联合国|峰会|议会)/.test(
      blob,
    )
  ) {
    softSignals.push("多方势力对抗/议会博弈架构");
  }

  // Soft signal 2: Ultra-long chapter target (>= 100 chapters)
  const chMatch = /(\d{3,4})\s*章/.exec(blob);
  if (chMatch && Number(chMatch[1]) >= 100) {
    softSignals.push(`超长篇体量（${chMatch[1]}章）`);
  }

  // Soft signal 3: Multi-POV / ensemble / dialectic arena template
  if (
    input.templateId === "general_ensemble_v1" ||
    input.templateId === "dialectic_arena_v1" ||
    /(?:多视角|群像|平行暗线|插叙)/.test(blob)
  ) {
    softSignals.push("多视角/群像/博弈议会叙事结构");
  }
  if (hasConspiracy && !hasMisdirectionOrClues) {
    softSignals.push("存在显式势力暗线");
  }

  const score = hardTriggers.length * 3 + softSignals.length;
  const recommendedDepth: "light" | "writers_room" =
    hardTriggers.length >= 1 || softSignals.length >= 2
      ? "writers_room"
      : "light";

  const rationale =
    recommendedDepth === "writers_room"
      ? `自动判定为【重立项 · 对抗编剧室模式】（分值=${score}）：硬触发[${hardTriggers.join("；") || "无"}]，软信号[${softSignals.join("；") || "无"}]`
      : `自动判定为【轻立项 · 快速展开模式】（分值=${score}）：未触发多方阴谋/硬规则推演/大群像复杂度阈值`;

  return {
    recommendedDepth,
    score,
    hardTriggers,
    softSignals,
    requestedMinCast,
    ...(requestedMinFactions > 0 ? { requestedMinFactions } : {}),
    ...(requiresHierarchyTopology ? { requiresHierarchyTopology } : {}),
    rationale,
  };
}
