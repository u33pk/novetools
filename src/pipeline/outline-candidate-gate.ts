import { DISMISSIBLE_OUTLINE_WARNING_RULES } from "../domain/index.js";
import type { IsolatedRoleAgentRunner } from "../agents/index.js";
import type { TypedDecisionProvider } from "../decision/index.js";
import type {
  ChapterOutlineCard,
  DryRunViolation,
  NarrativeFocus,
  NarrativeKeyEventPolicy,
  OutlineRegistry,
  OutlineSemanticGateReport,
  PlanningSemanticIssue,
  PlanningSemanticOverride,
  TemporalFactRecord,
} from "../domain/index.js";
import { sha256Hex } from "../storage/index.js";

const NORMALIZATION_CONFIDENCE = 0.75;

interface NormalizationTarget {
  questionKey: string;
  kind: "knowledge" | "reveal";
  chapterNumber: number;
  arcId: string;
  currentKey: string;
  candidates: Record<string, string>;
  apply: (canonicalKey: string) => void;
}

export async function normalizeCandidateSemantics(input: {
  cards: ChapterOutlineCard[];
  registry?: OutlineRegistry;
  historicalCards?: ChapterOutlineCard[];
  decisionProvider?: TypedDecisionProvider;
  signal?: AbortSignal;
}): Promise<{ cards: ChapterOutlineCard[]; violations: DryRunViolation[] }> {
  const cards = structuredClone(input.cards);
  if (!input.decisionProvider?.isEnabled()) return { cards, violations: [] };
  const targets: NormalizationTarget[] = [];
  const revealCandidates = Object.fromEntries(
    (input.registry?.revealTopics ?? [])
      .slice(0, 32)
      .map((topic) => [topic.topicKey, topic.canonicalLabel]),
  );
  const knownTrackKeys = new Set(
    (input.historicalCards ?? [])
      .flatMap((card) => card.plannedDeltas ?? [])
      .map((delta) => delta.trackKey)
      .filter((key): key is string => Boolean(key)),
  );
  const trackCandidates = Object.fromEntries(
    Array.from(knownTrackKeys).slice(0, 32).map((key) => [key, key]),
  );

  for (const card of cards) {
    for (const update of card.revealUpdates ?? []) {
      if (revealCandidates[update.topicKey]) continue;
      const questionKey = `reveal_${targets.length}`;
      targets.push({
        questionKey,
        kind: "reveal",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        currentKey: update.topicKey,
        candidates: revealCandidates,
        apply: (canonicalKey) => {
          update.topicKey = canonicalKey;
          if (card.revealTopicKey) card.revealTopicKey = canonicalKey;
        },
      });
    }
    for (const delta of card.plannedDeltas ?? []) {
      if (
        delta.dimension !== "knowledge" &&
        delta.dimension !== "relationship" &&
        delta.dimension !== "belief"
      ) continue;
      if (!delta.trackKey || knownTrackKeys.has(delta.trackKey)) continue;
      const questionKey = `knowledge_${targets.length}`;
      targets.push({
        questionKey,
        kind: "knowledge",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        currentKey: delta.trackKey,
        candidates: trackCandidates,
        apply: (canonicalKey) => {
          delta.trackKey = canonicalKey;
        },
      });
    }
  }

  const violations: DryRunViolation[] = [];
  if (targets.length === 0) return { cards, violations };

  for (let offset = 0; offset < targets.length; offset += 16) {
    const batch = targets.slice(offset, offset + 16);
    const response = await input.decisionProvider.decide(
    JSON.stringify(
      batch.map((target) => ({
        questionKey: target.questionKey,
        kind: target.kind,
        currentKey: target.currentKey,
        chapterNumber: target.chapterNumber,
      })),
    ),
    Object.fromEntries(
      batch.map((target) => [
        target.questionKey,
        {
          type: "choice" as const,
          instructions:
            target.kind === "reveal"
              ? `Does the candidate reveal topic "${target.currentKey}" refer to the same underlying truth as one existing topic, or is it genuinely new? Synonyms and a hypothesis becoming confirmed are the same topic; a distinct fact is new.`
              : `Does the candidate knowledge/relationship track "${target.currentKey}" refer to the same semantic state topic as one existing track, or is it genuinely new? Choose an existing ID only when the subject, object and meaning all match.`,
          criteria: {
            ...target.candidates,
            new_topic: "No existing candidate has the same semantic identity; a new topic is justified",
          },
        },
      ]),
    ),
    input.signal,
  );

  for (const target of batch) {
    const answer = response?.answers[target.questionKey];
    if (!answer || answer.type !== "choice") {
      violations.push({
        ruleId: "SEMANTIC_NORMALIZATION_UNRESOLVED",
        chapterNumber: target.chapterNumber,
        arcId: target.arcId,
        severity: "warning",
        message: `第 ${target.chapterNumber} 章主题 "${target.currentKey}" 未完成语义归一，不能直接创建可能重复的新 ID`,
      });
      continue;
    }
    if (answer.choice !== "new_topic" && target.candidates[answer.choice]) {
      if (answer.confidence >= NORMALIZATION_CONFIDENCE) {
        target.apply(answer.choice);
      } else {
        violations.push({
          ruleId: "SEMANTIC_NORMALIZATION_LOW_CONFIDENCE",
          chapterNumber: target.chapterNumber,
          arcId: target.arcId,
          severity: "warning",
          message: `第 ${target.chapterNumber} 章主题 "${target.currentKey}" 映射到 "${answer.choice}" 的置信度不足 (${answer.confidence})`,
        });
      }
    } else if (answer.choice === "new_topic" && answer.confidence < NORMALIZATION_CONFIDENCE) {
      violations.push({
        ruleId: "SEMANTIC_NORMALIZATION_LOW_CONFIDENCE",
        chapterNumber: target.chapterNumber,
        arcId: target.arcId,
        severity: "warning",
        message: `第 ${target.chapterNumber} 章将 "${target.currentKey}" 判为新主题的置信度不足 (${answer.confidence})`,
      });
    } else if (answer.choice !== "new_topic") {
      violations.push({
        ruleId: "SEMANTIC_NORMALIZATION_INVALID_ID",
        chapterNumber: target.chapterNumber,
        arcId: target.arcId,
        severity: "blocker",
        message: `第 ${target.chapterNumber} 章语义归一返回了候选外 ID "${answer.choice}"`,
      });
    }
  }
  }
  return { cards, violations };
}

function issueFingerprint(issue: PlanningSemanticIssue): string {
  return sha256Hex(
    [
      issue.chapterNumber,
      issue.category,
      issue.path ?? "",
      issue.message,
      issue.evidence,
    ].join("\n"),
  );
}

export function semanticIssuesToDryRunViolations(
  issues: PlanningSemanticIssue[],
): DryRunViolation[] {
  return issues.map((issue) => ({
    ruleId: `SEMANTIC_${issue.category.toUpperCase()}`,
    chapterNumber: issue.chapterNumber,
    severity: issue.severity,
    message: `${issue.path ? `[${issue.path}] ` : ""}${issue.message}｜证据：${issue.evidence}`,
  }));
}

export function selectRelevantHistoricalCards(
  historicalCards: ChapterOutlineCard[],
  candidates: ChapterOutlineCard[],
  limit = 16,
): ChapterOutlineCard[] {
  const tracks = new Set(
    candidates.flatMap((card) => [
      ...(card.plannedDeltas ?? []).map((delta) => delta.trackKey),
      ...(card.revealUpdates ?? []).map((update) => update.topicKey),
      card.revealTopicKey,
    ].filter((key): key is string => Boolean(key))),
  );
  const related = historicalCards.filter((card) =>
    [
      ...(card.plannedDeltas ?? []).map((delta) => delta.trackKey),
      ...(card.revealUpdates ?? []).map((update) => update.topicKey),
      card.revealTopicKey,
    ].some((key) => key && tracks.has(key)),
  );
  return Array.from(new Map(
    [...related.slice(-limit), ...historicalCards.slice(-limit)]
      .map((card) => [card.chapterNumber, card] as const),
  ).values()).sort((left, right) => left.chapterNumber - right.chapterNumber).slice(-limit);
}

export async function evaluateOutlineCandidateSemantics(input: {
  cards: ChapterOutlineCard[];
  historicalCards?: ChapterOutlineCard[];
  narrativeFocus?: NarrativeFocus;
  keyEventPolicies?: NarrativeKeyEventPolicy[];
  candidateViolations?: DryRunViolation[];
  canonFacts?: TemporalFactRecord[];
  overrides?: PlanningSemanticOverride[];
  allowHumanOverride?: boolean;
  roleRunner: IsolatedRoleAgentRunner;
  decisionProvider?: TypedDecisionProvider;
  signal?: AbortSignal;
}): Promise<OutlineSemanticGateReport> {
  const history = selectRelevantHistoricalCards(input.historicalCards ?? [], input.cards);
  const inputHash = sha256Hex(JSON.stringify({
    cards: input.cards,
    historicalCards: history,
    narrativeFocus: input.narrativeFocus,
    keyEventPolicies: input.keyEventPolicies,
    candidateViolations: input.candidateViolations,
    canonFacts: input.canonFacts,
  }));
  try {
    const signals = input.decisionProvider?.isEnabled()
      ? await input.decisionProvider.scanPlanningSemantics(
          JSON.stringify({
            narrativeFocus: input.narrativeFocus,
            keyEventPolicies: input.keyEventPolicies,
            historicalCards: history,
            cards: input.cards,
          }),
          input.signal,
        )
      : null;
    const audit = await input.roleRunner.runPlanningSemanticAudit({
      cards: input.cards,
      candidateViolations: input.candidateViolations,
      historicalCards: history,
      narrativeFocus: input.narrativeFocus,
      keyEventPolicies: input.keyEventPolicies,
      canonFacts: input.canonFacts,
      ...(signals ? { systemOneSignals: { ...signals } } : {}),
      signal: input.signal,
    });
    const dismissedRuleIds = (audit.dismissedRuleIds ?? []).filter((ruleId) =>
      DISMISSIBLE_OUTLINE_WARNING_RULES.has(ruleId),
    );
    const dismissed = new Set(dismissedRuleIds);
    const candidateIssues: PlanningSemanticIssue[] = (input.candidateViolations ?? [])
      .filter((violation) => violation.severity === "warning" && !dismissed.has(violation.ruleId))
      .map((violation) => {
        const category = violation.ruleId === "REVEAL_CHARACTER_REPLAY"
          ? "reveal_replay" as const
          : violation.ruleId === "DELTA_RELATIONAL_STATE_CHAIN_BREAK"
            ? "state_continuity" as const
            : "actor_decision" as const;
        return {
          chapterNumber: violation.chapterNumber ?? input.cards[0]?.chapterNumber ?? 1,
          category,
          severity: "warning" as const,
          message: violation.message,
          evidence: `确定性候选规则 ${violation.ruleId}`,
          path: `candidateViolations.${violation.ruleId}`,
          repairScope: "single_scene" as const,
        };
      });
    const issues = [...candidateIssues, ...audit.issues.map((issue) => {
      const cardIndex = input.cards.findIndex((card) => card.chapterNumber === issue.chapterNumber);
      const normalized: PlanningSemanticIssue = {
        ...issue,
        path: issue.path?.trim() || `cards[${Math.max(0, cardIndex)}]`,
        repairScope:
          issue.repairScope ??
          (issue.category === "state_continuity" || issue.category === "key_event"
            ? "structural_replan"
            : "single_scene"),
      };
      const cardPath = normalized.path?.match(/^cards\[(\d+)]/);
      const invalidCardPath =
        (cardPath && Number(cardPath[1]) >= input.cards.length) ||
        (!cardPath && !normalized.path?.startsWith("audit."));
      const verified = invalidCardPath
        ? {
            ...normalized,
            severity: "blocker" as const,
            message: `审计证据路径无效：${normalized.path}；${normalized.message}`,
            repairScope: "structural_replan" as const,
          }
        : normalized;
      return { ...verified, fingerprint: issueFingerprint(verified) };
    })];
    const overrides = new Map(
      (input.overrides ?? [])
        .filter((override) => override.reason.trim().length >= 6)
        .map((override) => [override.fingerprint, override] as const),
    );
    const appliedOverrideFingerprints: string[] = [];
    const remainingIssues = input.allowHumanOverride
      ? issues.filter((issue) => {
          if (issue.severity === "blocker" || !issue.fingerprint) return true;
          const override = overrides.get(issue.fingerprint);
          if (!override) return true;
          appliedOverrideFingerprints.push(override.fingerprint);
          return false;
        })
      : issues;
    return {
      inputHash,
      cardsHash: sha256Hex(JSON.stringify(input.cards)),
      status: remainingIssues.length > 0 ? "needs_human" : "completed",
      passed: remainingIssues.length === 0,
      reviewedChapterCount: audit.reviewedChapterCount,
      issues: remainingIssues,
      summary: audit.summary,
      ...(signals ? { systemOneSignals: { ...signals } } : {}),
      ...(appliedOverrideFingerprints.length > 0 ? { appliedOverrideFingerprints } : {}),
      ...(dismissedRuleIds.length > 0 ? { dismissedRuleIds } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const issue: PlanningSemanticIssue = {
      chapterNumber: input.cards[0]?.chapterNumber ?? 1,
      category: "state_continuity",
      severity: "blocker",
      message: "独立规划语义审计不可用，候选不得提交",
      evidence: message,
      path: "semanticAudit",
      repairScope: "structural_replan",
    };
    return {
      inputHash,
      cardsHash: sha256Hex(JSON.stringify(input.cards)),
      status: "unavailable",
      passed: false,
      reviewedChapterCount: 0,
      issues: [{ ...issue, fingerprint: issueFingerprint(issue) }],
      summary: message,
    };
  }
}
