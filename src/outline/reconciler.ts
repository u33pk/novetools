import type {
  ArcPlan,
  ArcReconciliationReport,
  EntityRecord,
  FacetDefinition,
  ObservedStateDelta,
  ProjectedStateDelta,
  StateDeltaSpec,
  StatePredicateAssertion,
  StoryTimeCoordinate,
  TemporalFactRecord,
  VolumePlan,
  VolumeReconciliationReport,
} from "../domain/index.js";

function normalizePredicateOp(op: string | undefined): StatePredicateAssertion["op"] {
  const raw = (op ?? "eq").trim().toLowerCase();
  if (raw === "equals" || raw === "=" || raw === "==") return "eq";
  if (raw === "not_equals" || raw === "!=" || raw === "<>") return "neq";
  if (raw === "gte" || raw === ">=") return "gte";
  if (raw === "lte" || raw === "<=") return "lte";
  if (raw === "in") return "in";
  if (raw === "exists") return "exists";
  return "eq";
}

function resolveExpectedPredicateValue(assertion: StatePredicateAssertion): unknown {
  if (assertion.expectedValue !== undefined) return assertion.expectedValue;
  const legacy = assertion as unknown as { value?: unknown; objectValue?: unknown };
  if (legacy.value !== undefined) return legacy.value;
  if (legacy.objectValue !== undefined) return legacy.objectValue;
  return undefined;
}

export function evaluateSinglePredicate(
  assertion: StatePredicateAssertion,
  entitiesById: Map<string, EntityRecord>,
  activeFacts: TemporalFactRecord[],
): { passed: boolean; actualSummary: string } {
  const op = normalizePredicateOp(assertion.op);
  const expected = resolveExpectedPredicateValue(assertion);
  const entity = entitiesById.get(assertion.subjectId);
  if (assertion.predicate === "lifecycle") {
    const actual = entity?.lifecycle ?? "missing";
    const passed =
      op === "eq"
        ? actual === expected
        : op === "neq"
          ? actual !== expected
          : op === "in" && Array.isArray(expected)
            ? expected.includes(actual)
            : op === "exists"
              ? Boolean(entity)
              : false;
    return {
      passed,
      actualSummary: `lifecycle=${actual}`,
    };
  }

  const legacyFacetKey = (assertion as unknown as { facetKey?: string }).facetKey?.trim();
  const effectivePredicate =
    String(assertion.predicate) === "facet" && legacyFacetKey
      ? `custom_facet:${legacyFacetKey}`
      : assertion.predicate;
  const matchingFacts = activeFacts.filter(
    (f) =>
      f.subjectId === assertion.subjectId &&
      f.predicate === effectivePredicate &&
      (!assertion.objectEntityId || f.objectEntityId === assertion.objectEntityId),
  );
  if (op === "exists") {
    return {
      passed: matchingFacts.length > 0,
      actualSummary:
        matchingFacts.length > 0
          ? `${matchingFacts.length} active fact(s)`
          : "none",
    };
  }
  if (matchingFacts.length === 0) {
    return {
      passed: op === "neq",
      actualSummary: "missing",
    };
  }
  // When objectEntityId is omitted on a multi-target predicate (e.g., custom_facet:trust across
  // multiple characters), evaluate the latest active fact per distinct objectEntityId.
  const latestByObject = new Map<string, TemporalFactRecord>();
  for (const fact of matchingFacts) {
    latestByObject.set(fact.objectEntityId ?? "__none__", fact);
  }
  const candidates = assertion.objectEntityId
    ? [matchingFacts[matchingFacts.length - 1]!]
    : Array.from(latestByObject.values());

  const matchesValue = (actual: unknown): boolean => {
    const unwrapStageOrLabel = (v: unknown): string[] => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const obj = v as Record<string, unknown>;
        return [obj.stage, obj.label].filter((x): x is string => typeof x === "string");
      }
      return [];
    };
    switch (op) {
      case "eq":
        if (JSON.stringify(actual) === JSON.stringify(expected)) return true;
        if (typeof expected === "string") {
          return unwrapStageOrLabel(actual).includes(expected);
        }
        return false;
      case "neq":
        if (JSON.stringify(actual) === JSON.stringify(expected)) return false;
        if (typeof expected === "string" && unwrapStageOrLabel(actual).includes(expected)) {
          return false;
        }
        return true;
      case "gte":
        return (
          typeof actual === "number" &&
          typeof expected === "number" &&
          actual >= expected
        );
      case "lte":
        return (
          typeof actual === "number" &&
          typeof expected === "number" &&
          actual <= expected
        );
      case "in":
        return (
          Array.isArray(expected) &&
          expected.some((v) => JSON.stringify(v) === JSON.stringify(actual))
        );
      default:
        return false;
    }
  };
  const matchedCandidate = candidates.find((c) => matchesValue(c.value));
  const passed =
    op === "neq"
      ? candidates.every((c) => matchesValue(c.value))
      : Boolean(matchedCandidate);
  const displayFact = matchedCandidate ?? candidates[candidates.length - 1]!;
  return {
    passed,
    actualSummary: `${assertion.predicate}=${JSON.stringify(displayFact.value)}`,
  };
}

const ACQUAINTANCE_RANK: Record<string, number> = {
  unmet: 0,
  acquainted: 1,
  identified: 2,
};

const KNOWLEDGE_RANK: Record<string, number> = {
  unknown: 0,
  aware: 1,
  suspected: 2,
  believed: 3,
  confirmed: 4,
};

function unwrapColonStateToken(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed.includes(":")) {
    const tail = trimmed.split(":").pop()?.trim();
    if (tail) return tail;
  }
  return trimmed;
}

function pickCanonicalStage(
  candidates: Array<string | undefined>,
  validSet: ReadonlySet<string>,
): string | undefined {
  for (const raw of candidates) {
    const trimmed = raw?.trim().toLowerCase();
    if (!trimmed) continue;
    if (validSet.has(trimmed)) return trimmed;
    const colonTail = trimmed.includes(":") ? trimmed.split(":").pop()?.trim() : undefined;
    if (colonTail && validSet.has(colonTail)) return colonTail;
    const underTail = trimmed.includes("_") ? trimmed.split("_").pop()?.trim() : undefined;
    if (underTail && validSet.has(underTail)) return underTail;
  }
  return undefined;
}

const ACQUAINTANCE_SET = new Set(Object.keys(ACQUAINTANCE_RANK));
const KNOWLEDGE_SET = new Set([...Object.keys(KNOWLEDGE_RANK), "refuted"]);

function isDeltaTargetStateFulfilled(
  spec: StateDeltaSpec,
  obs: ObservedStateDelta,
  facetsByKey?: Map<string, FacetDefinition>,
): boolean {
  if (obs.toState === spec.toState) return true;
  if (spec.dimension === "relationship" && spec.facetKey === "acquaintance") {
    const specStage = pickCanonicalStage([spec.toStateKey, spec.toState], ACQUAINTANCE_SET);
    const obsStage = pickCanonicalStage([obs.toStateKey, obs.toState], ACQUAINTANCE_SET);
    if (specStage && obsStage) {
      return ACQUAINTANCE_RANK[obsStage]! >= ACQUAINTANCE_RANK[specStage]!;
    }
  }
  if (spec.dimension === "knowledge") {
    const specStage = pickCanonicalStage([spec.toStateKey, spec.toState], KNOWLEDGE_SET);
    const obsStage = pickCanonicalStage([obs.toStateKey, obs.toState], KNOWLEDGE_SET);
    if (specStage && obsStage) {
      if (specStage === obsStage) return true;
      if (specStage !== "refuted" && obsStage !== "refuted") {
        return KNOWLEDGE_RANK[obsStage]! >= KNOWLEDGE_RANK[specStage]!;
      }
    }
  }
  const specRawKey = (spec.toStateKey ?? spec.toState)?.trim();
  const obsRawKey = (obs.toStateKey ?? obs.toState)?.trim();
  const specKey = unwrapColonStateToken(specRawKey);
  const obsKey = unwrapColonStateToken(obsRawKey);
  if (!specKey || !obsKey) return false;
  if (
    (spec.toStateKey !== undefined || obs.toStateKey !== undefined) &&
    (obsKey === specKey || obsKey.toLowerCase() === specKey.toLowerCase())
  ) {
    return true;
  }
  if (spec.facetKey && facetsByKey) {
    const facet = facetsByKey.get(spec.facetKey);
    if (facet?.valueType === "ordered_enum" && facet.orderedValues?.length) {
      const findOrderedIdx = (cands: Array<string | undefined>): number => {
        for (const raw of cands) {
          const t = unwrapColonStateToken(raw);
          const idx = facet.orderedValues!.indexOf(t);
          if (idx >= 0) return idx;
        }
        return -1;
      };
      const specIdx = findOrderedIdx([spec.toStateKey, spec.toState]);
      const obsIdx = findOrderedIdx([obs.toStateKey, obs.toState]);
      if (specIdx >= 0 && obsIdx >= 0 && obsIdx >= specIdx) {
        return true;
      }
    }
  }
  return false;
}

function normalizeReconcileFacetKey(
  dimension: StateDeltaSpec["dimension"],
  facetKey: string | undefined,
): string | undefined {
  // Only `facet` and `relationship` use facetKey as a semantic track discriminator;
  // other core dimensions (knowledge, belief, location, possession, standing, vitality)
  // are already uniquely keyed by subjectId + dimension + objectId/trackKey.
  if (dimension !== "facet" && dimension !== "relationship") return undefined;
  const trimmed = facetKey?.trim();
  if (!trimmed || trimmed === dimension) return undefined;
  return trimmed;
}

export function isObservedDeltaFulfilled(
  spec: StateDeltaSpec,
  observedDeltas: ObservedStateDelta[],
  facetRegistry?: FacetDefinition[],
  options?: {
    ignorePlannedDeltaId?: boolean;
    allowClosedEnumByState?: boolean;
    allowBoundDimensionRefinement?: boolean;
  },
): boolean {
  const facetsByKey = facetRegistry?.length
    ? new Map(facetRegistry.map((f) => [f.facetKey, f] as const))
    : undefined;
  const specFacet = normalizeReconcileFacetKey(spec.dimension, spec.facetKey);
  const isClosedEnumSpec =
    (spec.dimension === "relationship" && spec.facetKey === "acquaintance") ||
    spec.dimension === "knowledge" ||
    Boolean(
      specFacet &&
        facetsByKey?.get(specFacet)?.valueType === "ordered_enum" &&
        facetsByKey.get(specFacet)?.orderedValues?.length,
    );
  return observedDeltas.some((obs) => {
    if (obs.subjectId !== spec.subjectId) {
      return false;
    }
    if (obs.dimension !== spec.dimension) {
      // Non-milestone arc deltas whose dimension was refined during audited card patching
      // (e.g., an already-saturated relationship/trust track converted into a concrete
      // possession/knowledge consequence on the same subject/object with the same plannedDeltaId).
      if (
        options?.allowBoundDimensionRefinement &&
        !(spec.fulfillsMilestoneIds?.length) &&
        obs.plannedDeltaId === spec.id &&
        (spec.objectId === undefined || obs.objectId === spec.objectId) &&
        obs.toState.trim().length > 0
      ) {
        return true;
      }
      return false;
    }
    if (
      specFacet !== undefined &&
      normalizeReconcileFacetKey(obs.dimension, obs.facetKey) !== specFacet
    ) {
      return false;
    }
    if (spec.objectId !== undefined && obs.objectId !== spec.objectId) {
      return false;
    }
    const closedEnumTrackMatches =
      isClosedEnumSpec &&
      (spec.dimension === "facet" ||
        (spec.dimension === "relationship" &&
          spec.facetKey === "acquaintance" &&
          Boolean(spec.objectId) &&
          obs.objectId === spec.objectId) ||
        (spec.dimension === "knowledge" &&
          Boolean(spec.trackKey) &&
          obs.trackKey === spec.trackKey));
    const canIgnoreId =
      Boolean(options?.ignorePlannedDeltaId) ||
      (Boolean(options?.allowClosedEnumByState) && closedEnumTrackMatches);
    if (!canIgnoreId && obs.plannedDeltaId && obs.plannedDeltaId !== spec.id) {
      return false;
    }
    if (isDeltaTargetStateFulfilled(spec, obs, facetsByKey)) {
      return true;
    }
    // For open free-text dimensions (possession/standing/vitality/location/belief without a
    // closed enum), an explicit plannedDeltaId binding on a validated chapter card counts as
    // fulfilled even if the Patcher refined the Chinese prose wording of `toState`.
    if (
      !isClosedEnumSpec &&
      obs.plannedDeltaId === spec.id &&
      obs.toState.trim().length > 0
    ) {
      return true;
    }
    return false;
  });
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
  facetRegistry?: FacetDefinition[];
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
      input.facetRegistry,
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
  facetRegistry?: FacetDefinition[];
  latestStoryTime?: StoryTimeCoordinate;
  timeBudgetHardDrift?: boolean;
  reconciledAtChapter: number;
}): VolumeReconciliationReport {
  const deltas = input.observedDeltasInVolume ?? input.projectedDeltasInVolume ?? [];
  // Deduplicate overlapping same-range arcs (prefer executed arc over unexecuted pending shadow sketch)
  const effectiveArcsByRange = new Map<string, ArcPlan>();
  for (const arc of input.arcs) {
    const key = `${arc.chapterRange[0]}..${arc.chapterRange[1]}`;
    const prev = effectiveArcsByRange.get(key);
    if (!prev) {
      effectiveArcsByRange.set(key, arc);
      continue;
    }
    const prevExecuted =
      Boolean(prev.reconciliationStatus) && prev.reconciliationStatus !== "pending";
    const currExecuted =
      Boolean(arc.reconciliationStatus) && arc.reconciliationStatus !== "pending";
    if (currExecuted && !prevExecuted) {
      effectiveArcsByRange.set(key, arc);
    } else if (currExecuted === prevExecuted && (arc.arcOrder ?? 0) >= (prev.arcOrder ?? 0)) {
      effectiveArcsByRange.set(key, arc);
    }
  }
  const dedupedRequiredById = new Map<string, StateDeltaSpec>();
  for (const arc of effectiveArcsByRange.values()) {
    for (const spec of arc.requiredDeltas ?? []) {
      dedupedRequiredById.set(spec.id, spec);
    }
  }
  const requiredDeltas = Array.from(dedupedRequiredById.values());
  const completedDeltaIds: string[] = [];
  const missedDeltaIds: string[] = [];
  const missedHardDeltaIds: string[] = [];
  const carryoverDeltas: StateDeltaSpec[] = [];
  for (const spec of requiredDeltas) {
    if (
      isObservedDeltaFulfilled(spec, deltas, input.facetRegistry, {
        allowClosedEnumByState: true,
        allowBoundDimensionRefinement: true,
      })
    ) {
      completedDeltaIds.push(spec.id);
    } else {
      missedDeltaIds.push(spec.id);
      if (spec.irreversibility !== "elastic") {
        missedHardDeltaIds.push(spec.id);
      }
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
        isObservedDeltaFulfilled(delta, deltas, input.facetRegistry),
      ) ||
      isObservedDeltaFulfilled(milestone, deltas, input.facetRegistry, {
        ignorePlannedDeltaId: true,
      }) ||
      deltas.some(
        (obs) =>
          obs.fulfillsMilestoneIds?.includes(milestone.id) &&
          isObservedDeltaFulfilled(milestone, [obs], input.facetRegistry, {
            ignorePlannedDeltaId: true,
          }),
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
  const hardRequiredCount = requiredDeltas.filter(
    (d) => d.irreversibility !== "elastic",
  ).length;
  const missRatio =
    hardRequiredCount > 0 ? missedHardDeltaIds.length / hardRequiredCount : 0;
  const failedPredicates = predicateResults.filter((result) => !result.passed).length;
  let status: VolumeReconciliationReport["status"] = "reconciled";
  if (
    input.timeBudgetHardDrift === true ||
    missRatio > 0.4 ||
    failedPredicates >= 2
  ) {
    status = "drift_escalated";
  } else if (
    missedHardDeltaIds.length > 0 ||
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
