import type {
  AuthorIntentDelta,
  ComplexityTriageReport,
  GenesisPitchOption,
  GenesisWorkstreamAssessment,
  NarrativeFocus,
} from "../domain/index.js";

const ROUTE_PROBABILITY = 0.75;

export function evaluateBlueprintComplexity(input: {
  seedInput: string;
  selectedPitch?: GenesisPitchOption;
  intentDelta?: AuthorIntentDelta;
  templateId?: string;
  semanticAssessment?: GenesisWorkstreamAssessment;
  explicitNarrativeFocus?: NarrativeFocus;
  requestedMinCast?: number;
  requestedMinFactions?: number;
}): ComplexityTriageReport {
  const semantic = input.semanticAssessment;
  const requestedMinCast = Math.max(
    6,
    Math.min(200, Math.floor(input.requestedMinCast ?? semantic?.requestedMinCast ?? 6)),
  );
  const requestedMinFactions = Math.max(
    0,
    Math.min(100, Math.floor(input.requestedMinFactions ?? semantic?.requestedMinFactions ?? 0)),
  );
  const hardTriggers: string[] = [];
  const softSignals: string[] = [];

  if (input.explicitNarrativeFocus) {
    softSignals.push(`作者显式叙事焦点=${input.explicitNarrativeFocus}`);
  } else if (semantic) {
    softSignals.push(`System One 叙事焦点=${semantic.narrativeFocus}`);
  }

  if (semantic) {
    if (semantic.needsFairPlayAuditProb >= ROUTE_PROBABILITY) {
      hardTriggers.push("需要公平线索/盲测推理审计");
    }
    if (semantic.needsMultiFactionRedTeamProb >= ROUTE_PROBABILITY) {
      hardTriggers.push("需要独立多方势力红队审查");
    }
    if (semantic.needsRuleBibleProb >= ROUTE_PROBABILITY) {
      softSignals.push("需要结构化规则圣经");
    }
    if (semantic.requiresPerCharLoadoutProb >= ROUTE_PROBABILITY) {
      softSignals.push("需要逐角色配置追踪与扩员");
    }
    if (semantic.needsLongRangeProgressionAuditProb >= ROUTE_PROBABILITY) {
      softSignals.push("需要长程成长/地图/里程碑审计");
    }
  }

  const recommendedDepth = hardTriggers.length > 0 ? "writers_room" : "light";
  const semanticReviewStatus = !semantic
    ? "unavailable"
    : semantic.archetypeConfidence < 0.7 || semantic.narrativeFocusConfidence < 0.7
      ? "needs_author_review"
      : "passed";
  const rationale = semantic
    ? `按 System One 工作流分诊：${recommendedDepth === "writers_room" ? hardTriggers.join("；") : "无需完整对抗编剧室"}${softSignals.length > 0 ? `；辅助工作流[${softSignals.join("；")}]` : ""}`
    : "System One 不可用：不依赖关键词推断复杂立项，默认 light 并交由作者或模拟作者确认工作流";

  return {
    recommendedDepth,
    score: hardTriggers.length + softSignals.length,
    hardTriggers,
    softSignals,
    requestedMinCast,
    ...(requestedMinFactions > 0 ? { requestedMinFactions } : {}),
    ...(requestedMinFactions >= 4 &&
    (semantic?.needsMultiFactionRedTeamProb ?? 0) >= ROUTE_PROBABILITY
      ? { requiresHierarchyTopology: true }
      : {}),
    ...(semantic ? { workstreams: semantic } : {}),
    semanticReviewStatus,
    rationale,
  };
}
