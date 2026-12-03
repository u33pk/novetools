import type {
  ArcPlan,
  ArcReconciliationReport,
  EntityRecord,
  ObservedStateDelta,
  StateDeltaSpec,
  StatePredicateAssertion,
  StoryTimeCoordinate,
  TemporalFactRecord,
} from "../domain/index.js";

function evaluateSinglePredicate(
  assertion: StatePredicateAssertion,
  entitiesById: Map<string, EntityRecord>,
  activeFacts: TemporalFactRecord[],
): { passed: boolean; actualSummary: string } {
  const entity = entitiesById.get(assertion.subjectId);
  if (assertion.predicate === "lifecycle") {
    const actual = entity?.lifecycle ?? "missing";
    const expected = assertion.expectedValue;
    const passed =
      assertion.op === "eq"
        ? actual === expected
        : assertion.op === "neq"
          ? actual !== expected
          : assertion.op === "in" && Array.isArray(expected)
            ? expected.includes(actual)
            : assertion.op === "exists"
              ? Boolean(entity)
              : false;
    return {
      passed,
      actualSummary: `lifecycle=${actual}`,
    };
  }

  const matchingFacts = activeFacts.filter(
    (f) =>
      f.subjectId === assertion.subjectId &&
      f.predicate === assertion.predicate &&
      (!assertion.objectEntityId || f.objectEntityId === assertion.objectEntityId),
  );
  if (assertion.op === "exists") {
    return {
      passed: matchingFacts.length > 0,
      actualSummary:
        matchingFacts.length > 0
          ? `${matchingFacts.length} active fact(s)`
          : "none",
    };
  }
  const latest = matchingFacts[matchingFacts.length - 1];
  if (!latest) {
    return {
      passed: assertion.op === "neq",
      actualSummary: "missing",
    };
  }
  const actual = latest.value;
  const expected = assertion.expectedValue;
  let passed = false;
  switch (assertion.op) {
    case "eq":
      passed = JSON.stringify(actual) === JSON.stringify(expected);
      break;
    case "neq":
      passed = JSON.stringify(actual) !== JSON.stringify(expected);
      break;
    case "gte":
      passed =
        typeof actual === "number" &&
        typeof expected === "number" &&
        actual >= expected;
      break;
    case "lte":
      passed =
        typeof actual === "number" &&
        typeof expected === "number" &&
        actual <= expected;
      break;
    case "in":
      passed =
        Array.isArray(expected) &&
        expected.some((v) => JSON.stringify(v) === JSON.stringify(actual));
      break;
  }
  return {
    passed,
    actualSummary: `${assertion.predicate}=${JSON.stringify(actual)}`,
  };
}

/**
 * Pure deterministic arc-end reconciliation:
 * Compares an arc's planned `requiredDeltas` + `exitPredicates` + `timeSpanBudget`
 * against ONLY verified `observedDeltas` and live Canon `TemporalFactRecord`s.
 */
export function reconcileArcOutcome(input: {
  arc: ArcPlan;
  observedDeltasInArc: ObservedStateDelta[];
  activeEntities: EntityRecord[];
  activeFacts: TemporalFactRecord[];
  latestStoryTime?: StoryTimeCoordinate;
  reconciledAtChapter: number;
}): ArcReconciliationReport {
  const observedByPlannedId = new Set<string>(
    input.observedDeltasInArc
      .map((d) => d.plannedDeltaId)
      .filter((id): id is string => Boolean(id && id.trim().length > 0)),
  );

  // Also allow structural subject+dimension(+facetKey) match when plannedDeltaId wasn't echoed verbatim
  // (do not fail matching solely because an optional objectId was omitted in card/extractor output)
  const matchesStructurally = (spec: StateDeltaSpec): boolean =>
    input.observedDeltasInArc.some(
      (obs) =>
        obs.subjectId === spec.subjectId &&
        obs.dimension === spec.dimension &&
        (!spec.facetKey || !obs.facetKey || obs.facetKey === spec.facetKey),
    );

  const requiredDeltas = input.arc.requiredDeltas ?? [];
  const alreadyCarriedIds = new Set(input.arc.carryoverDeltaIds ?? []);
  const completedDeltaIds: string[] = [];
  const missedDeltaIds: string[] = [];
  const rawCarryoverDeltas: StateDeltaSpec[] = [];

  for (const spec of requiredDeltas) {
    if (observedByPlannedId.has(spec.id) || matchesStructurally(spec)) {
      completedDeltaIds.push(spec.id);
    } else {
      missedDeltaIds.push(spec.id);
      // Carryover TTL = 1 arc boundary: never zombie-replay a delta that was already carried over
      // into this arc and still bypassed by the evolving plot/timeline.
      if (spec.irreversibility !== "elastic" && !alreadyCarriedIds.has(spec.id)) {
        rawCarryoverDeltas.push(spec);
      }
    }
  }

  // Anti-snowball hard cap: carry forward at most 3 highest-priority irreversible deltas per arc boundary
  const carryoverDeltas = rawCarryoverDeltas
    .sort((a, b) => {
      const rank = (d: StateDeltaSpec) =>
        d.irreversibility === "irreversible" ? 0 : 1;
      return rank(a) - rank(b);
    })
    .slice(0, 3);

  const entitiesById = new Map(input.activeEntities.map((e) => [e.id, e]));
  const predicateResults = (input.arc.exitPredicates ?? []).map((assertion) => {
    const res = evaluateSinglePredicate(
      assertion,
      entitiesById,
      input.activeFacts,
    );
    return {
      assertionId: assertion.id,
      label: assertion.label,
      passed: res.passed,
      actualSummary: res.actualSummary,
    };
  });

  const expectedEndDay = input.arc.timeSpanBudget?.expectedEndDay;
  const actualDay = input.latestStoryTime?.day;
  const timeBudgetDeltaDays =
    expectedEndDay !== undefined && actualDay !== undefined
      ? actualDay - expectedEndDay
      : 0;

  const missRatio =
    requiredDeltas.length > 0 ? missedDeltaIds.length / requiredDeltas.length : 0;
  const failedPredicates = predicateResults.filter((r) => !r.passed).length;

  let status: ArcReconciliationReport["status"] = "reconciled";
  if (missRatio > 0.4 || (predicateResults.length > 0 && failedPredicates >= 2)) {
    status = "drift_escalated";
  } else if (carryoverDeltas.length > 0 || failedPredicates > 0) {
    status = "carryover_required";
  }

  return {
    arcId: input.arc.arcId,
    volumeNumber: input.arc.volumeNumber,
    chapterRange: input.arc.chapterRange,
    plannedDeltaCount: requiredDeltas.length,
    completedDeltaIds,
    missedDeltaIds,
    carryoverDeltas,
    predicateResults,
    timeBudgetDeltaDays,
    status,
    reconciledAtChapter: input.reconciledAtChapter,
    createdAt: Date.now(),
  };
}
