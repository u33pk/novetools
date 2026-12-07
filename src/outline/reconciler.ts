import type {
  ArcPlan,
  ArcReconciliationReport,
  EntityRecord,
  ObservedStateDelta,
  ProjectedStateDelta,
  StateDeltaSpec,
  StatePredicateAssertion,
  StoryTimeCoordinate,
  TemporalFactRecord,
  VolumePlan,
  VolumeReconciliationReport,
} from "../domain/index.js";

export function evaluateSinglePredicate(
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

export function isObservedDeltaFulfilled(
  spec: StateDeltaSpec,
  observedDeltas: ObservedStateDelta[],
): boolean {
  return observedDeltas.some(
    (obs) =>
      obs.subjectId === spec.subjectId &&
      obs.dimension === spec.dimension &&
      (spec.facetKey === undefined || obs.facetKey === spec.facetKey) &&
      (spec.objectId === undefined || obs.objectId === spec.objectId) &&
      obs.toState === spec.toState &&
      (obs.plannedDeltaId === spec.id || !obs.plannedDeltaId),
  );
}

/**
 * Pure deterministic arc-end reconciliation:
 * Compares an arc's planned `requiredDeltas` + `exitPredicates` + `timeSpanBudget`
 * against verified observed deltas or explicitly labelled outline projections and active facts.
 */
export function reconcileArcOutcome(input: {
  arc: ArcPlan;
  observedDeltasInArc?: ObservedStateDelta[];
  projectedDeltasInArc?: ProjectedStateDelta[];
  activeEntities: EntityRecord[];
  activeFacts: TemporalFactRecord[];
  latestStoryTime?: StoryTimeCoordinate;
  timeBudgetHardDrift?: boolean;
  reconciledAtChapter: number;
}): ArcReconciliationReport {
  const deltas = input.observedDeltasInArc ?? input.projectedDeltasInArc ?? [];
  const requiredDeltas = input.arc.requiredDeltas ?? [];
  const completedDeltaIds: string[] = [];
  const missedDeltaIds: string[] = [];
  const rawCarryoverDeltas: StateDeltaSpec[] = [];

  for (const spec of requiredDeltas) {
    const completed = isObservedDeltaFulfilled(
      spec,
      deltas,
    );
    if (completed) {
      completedDeltaIds.push(spec.id);
    } else {
      missedDeltaIds.push(spec.id);
      rawCarryoverDeltas.push(spec);
    }
  }

  const carryoverDeltas = rawCarryoverDeltas.sort((a, b) => {
    const rank = (d: StateDeltaSpec) =>
      d.irreversibility === "irreversible" ? 0 : 1;
    return rank(a) - rank(b);
  });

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
  if (
    input.timeBudgetHardDrift === true ||
    missRatio > 0.4 ||
    (predicateResults.length > 0 && failedPredicates >= 2)
  ) {
    status = "drift_escalated";
  } else if (missedDeltaIds.length > 0 || failedPredicates > 0) {
    status = "carryover_required";
  }

  return {
    evidenceBasis: input.projectedDeltasInArc ? "projected" : "observed",
    arcId: input.arc.arcId,
    volumeNumber: input.arc.volumeNumber,
    chapterRange: input.arc.chapterRange,
    plannedDeltaCount: requiredDeltas.length,
    completedDeltaIds,
    missedDeltaIds,
    carryoverDeltas,
    predicateResults,
    timeBudgetDeltaDays,
    ...(input.timeBudgetHardDrift !== undefined
      ? { timeBudgetHardDrift: input.timeBudgetHardDrift }
      : {}),
    status,
    reconciledAtChapter: input.reconciledAtChapter,
    createdAt: Date.now(),
  };
}

export function reconcileVolumeOutcome(input: {
  volume: VolumePlan;
  arcs: ArcPlan[];
  observedDeltasInVolume?: ObservedStateDelta[];
  projectedDeltasInVolume?: ProjectedStateDelta[];
  activeEntities: EntityRecord[];
  activeFacts: TemporalFactRecord[];
  latestStoryTime?: StoryTimeCoordinate;
  timeBudgetHardDrift?: boolean;
  reconciledAtChapter: number;
}): VolumeReconciliationReport {
  const deltas = input.observedDeltasInVolume ?? input.projectedDeltasInVolume ?? [];
  const requiredDeltas = input.arcs.flatMap((arc) => arc.requiredDeltas ?? []);
  const completedDeltaIds: string[] = [];
  const missedDeltaIds: string[] = [];
  const carryoverDeltas: StateDeltaSpec[] = [];
  for (const spec of requiredDeltas) {
    if (isObservedDeltaFulfilled(spec, deltas)) {
      completedDeltaIds.push(spec.id);
    } else {
      missedDeltaIds.push(spec.id);
      carryoverDeltas.push(spec);
    }
  }

  const fulfilledMilestoneIds: string[] = [];
  const missedMilestoneIds: string[] = [];
  for (const milestone of input.volume.milestoneDeltas ?? []) {
    const linkedDeltas = requiredDeltas.filter((delta) =>
      delta.fulfillsMilestoneIds?.includes(milestone.id),
    );
    const fulfilled =
      linkedDeltas.some((delta) =>
        isObservedDeltaFulfilled(delta, deltas),
      ) ||
      deltas.some(
        (obs) =>
          obs.fulfillsMilestoneIds?.includes(milestone.id) &&
          isObservedDeltaFulfilled(milestone, [obs]),
      );
    if (fulfilled) {
      fulfilledMilestoneIds.push(milestone.id);
    } else {
      missedMilestoneIds.push(milestone.id);
      if (!carryoverDeltas.some((delta) => delta.id === milestone.id)) {
        carryoverDeltas.push(milestone);
      }
    }
  }

  const entitiesById = new Map(input.activeEntities.map((entity) => [entity.id, entity]));
  const predicateResults = (input.volume.exitPredicates ?? []).map((assertion) => {
    const result = evaluateSinglePredicate(
      assertion,
      entitiesById,
      input.activeFacts,
    );
    return {
      assertionId: assertion.id,
      label: assertion.label,
      passed: result.passed,
      actualSummary: result.actualSummary,
    };
  });

  const expectedEndDay = input.volume.timeSpanBudget?.expectedEndDay;
  const actualDay = input.latestStoryTime?.day;
  const timeBudgetDeltaDays =
    expectedEndDay !== undefined && actualDay !== undefined
      ? actualDay - expectedEndDay
      : 0;
  const missRatio =
    requiredDeltas.length > 0 ? missedDeltaIds.length / requiredDeltas.length : 0;
  const failedPredicates = predicateResults.filter((result) => !result.passed).length;
  let status: VolumeReconciliationReport["status"] = "reconciled";
  if (
    input.timeBudgetHardDrift === true ||
    missRatio > 0.4 ||
    failedPredicates >= 2
  ) {
    status = "drift_escalated";
  } else if (
    missedDeltaIds.length > 0 ||
    missedMilestoneIds.length > 0 ||
    failedPredicates > 0
  ) {
    status = "carryover_required";
  }

  return {
    evidenceBasis: input.projectedDeltasInVolume ? "projected" : "observed",
    volumeNumber: input.volume.volumeNumber,
    chapterRange: input.volume.chapterRange,
    plannedDeltaCount: requiredDeltas.length,
    completedDeltaIds,
    missedDeltaIds,
    fulfilledMilestoneIds,
    missedMilestoneIds,
    carryoverDeltas,
    predicateResults,
    timeBudgetDeltaDays,
    ...(input.timeBudgetHardDrift !== undefined
      ? { timeBudgetHardDrift: input.timeBudgetHardDrift }
      : {}),
    status,
    reconciledAtChapter: input.reconciledAtChapter,
    createdAt: Date.now(),
  };
}
