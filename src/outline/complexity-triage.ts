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

  const requestedMinCast = extractRequestedMinCast(blob);
  const hardTriggers: string[] = [];
  const softSignals: string[] = [];

  // Hard trigger 1: Large ensemble cast (>= 12 named characters)
  if (requestedMinCast >= 12) {
    hardTriggers.push(`大规模群像阵容需求（>=${requestedMinCast}人）`);
  }

  // Hard trigger 2: Conspiracy + misdirection / fair-play mystery / murder puzzle
  const hasConspiracy = /(?:阴谋|暗算|布局|做局|幕后黑手|各自.{0,4}阴谋|双.{0,2}阴谋)/.test(
    blob,
  );
  const hasMisdirectionOrClues =
    /(?:误导|烟雾弹|公平线索|根据线索|推测出|凶杀|密室|诡计|反转推理|悬疑推演)/.test(
      blob,
    );
  if (hasConspiracy && hasMisdirectionOrClues) {
    hardTriggers.push("多方阴谋叠加公平误导/推理线索验证需求");
  }

  // Hard trigger 3: Hard tactical world rule or structured full-roster loadout mechanics
  const hasHardRuleGame =
    /(?:保护期|尸体保护|死亡.{0,8}无法复活|不可触摸|不可被破坏|规则博弈|硬核机制)/.test(
      blob,
    );
  const hasFullLoadout =
    /(?:完整技能列表|技能列表|物品列表|门派特性|完整配置)/.test(blob);
  if (hasHardRuleGame || hasFullLoadout) {
    hardTriggers.push(
      hasHardRuleGame && hasFullLoadout
        ? "硬核世界规则博弈 + 全员完整技能/物品/门派配置需求"
        : hasHardRuleGame
          ? "强约束世界规则博弈机制需求"
          : "全员完整技能/物品/流派面板追踪需求",
    );
  }

  // Soft signal 1: Multi-faction opposition
  if (/(?:两家势力|双方势力|多方势力|阵营对抗|门派混战|势力博弈)/.test(blob)) {
    softSignals.push("多方势力对抗架构");
  }

  // Soft signal 2: Ultra-long chapter target (>= 100 chapters)
  const chMatch = /(\d{3,4})\s*章/.exec(blob);
  if (chMatch && Number(chMatch[1]) >= 100) {
    softSignals.push(`超长篇体量（${chMatch[1]}章）`);
  }

  // Soft signal 3: Multi-POV / ensemble template / solo conspiracy without explicit misdirection
  if (
    input.templateId === "general_ensemble_v1" ||
    /(?:多视角|群像|平行暗线|插叙)/.test(blob)
  ) {
    softSignals.push("多视角/群像叙事结构");
  }
  if (hasConspiracy && !hasMisdirectionOrClues) {
    softSignals.push("存在显式势力阴谋线");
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
    rationale,
  };
}
