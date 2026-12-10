import type {
  ArcPlan,
  ChapterOutlineCard,
  CrystallizedBlueprintDraft,
  FacetDefinition,
  GenreBeatTemplate,
  OutlineRegistry,
  RevealLifecycleStage,
  RevealProgressUpdate,
  StateDeltaSpec,
} from "../domain/index.js";

const DEFAULT_CONTROLLED_ACTION_TAGS = [
  "PUBLIC_CONFRONTATION",
  "SECRET_NEGOTIATION",
  "INFILTRATION_OR_SCOUT",
  "TRAP_OR_AMBUSH",
  "BETRAYAL_OR_DEFECTION",
  "RESCUE_OR_EXTRACTION",
  "TRIAL_OR_EXPOSURE",
  "ARTIFACT_SEIZURE",
  "ALLIANCE_PACT",
  "ESCAPE_UNDER_PURSUIT",
  "QUIET_CONFESSION",
  "AFTERSHOCK_CONFRONTATION",
];

function normalizeKeyToken(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[\s\-—·/\\:：，。、“”"''()（）【】[\]]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

export function formatCanonicalArcId(
  volumeNumber: number,
  arcOrderInVolume: number,
): string {
  return `arc_v${volumeNumber}_${String(arcOrderInVolume).padStart(2, "0")}`;
}

export function createInitialOutlineRegistry(
  _template?: GenreBeatTemplate,
  asOfChapter = 0,
): OutlineRegistry {
  // Strictly genre-agnostic controlled conflict vocabulary (never leaks genre-specific template beat names like wuxia)
  const conflictTypes = [
    "潜入侦查",
    "规则博弈",
    "正面突围",
    "多方谈判",
    "信息差反转",
    "资源争夺与截胡",
    "土著反围剿破局",
    "追兵围剿与撤离",
    "内部猜忌与站队",
    "情感试探与拉扯",
    "休整与余波消化",
  ];
  return {
    version: 1,
    counters: {
      deltaSeq: 0,
      arcOrderSeq: 0,
      predicateSeq: 0,
      revealSeq: 0,
      setpieceSeq: 0,
    },
    revealTopics: [],
    setpieces: [],
    keyEvents: [],
    allowedActionTags: [...DEFAULT_CONTROLLED_ACTION_TAGS],
    allowedConflictTypes: conflictTypes,
    updatedAtChapter: asOfChapter,
  };
}

export function allocateDeltaId(
  registry: OutlineRegistry,
  prefix: string,
): string {
  registry.counters.deltaSeq += 1;
  return `${prefix}_${String(registry.counters.deltaSeq).padStart(3, "0")}`;
}

export function allocateArcOrder(registry: OutlineRegistry): number {
  registry.counters.arcOrderSeq += 1;
  return registry.counters.arcOrderSeq;
}

export function registerRevealTopic(
  registry: OutlineRegistry,
  rawKeyOrLabel: string,
  options?: {
    relatedForeshadowingIds?: string[];
    status?: "planned" | "confirmed" | "metabolized";
    confirmedChapter?: number;
  },
): string {
  const clean = rawKeyOrLabel.trim();
  const stripped = clean
    .replace(/^(?:rev_\d+_)+/i, "")
    .replace(/^(?:reveal_|topic_)+/i, "");
  const norm = normalizeKeyToken(stripped || clean);
  const existing = registry.revealTopics.find(
    (t) =>
      t.topicKey === clean ||
      normalizeKeyToken(t.topicKey.replace(/^(?:rev_\d+_)+/i, "")) === norm ||
      normalizeKeyToken(t.canonicalLabel.replace(/^(?:rev_\d+_)+/i, "")) === norm,
  );
  if (existing) {
    if (options?.status === "confirmed" || options?.status === "metabolized") {
      existing.status = options.status;
      if (options.confirmedChapter !== undefined) {
        existing.confirmedChapter = options.confirmedChapter;
      }
    }
    return existing.topicKey;
  }
  registry.counters.revealSeq += 1;
  const topicKey = `rev_${String(registry.counters.revealSeq).padStart(3, "0")}_${norm.slice(0, 28) || "topic"}`;
  registry.revealTopics.push({
    topicKey,
    canonicalLabel: stripped || clean,
    relatedForeshadowingIds: options?.relatedForeshadowingIds ?? [],
    status: options?.status ?? "planned",
    ...(options?.confirmedChapter !== undefined
      ? { confirmedChapter: options.confirmedChapter }
      : {}),
  });
  return topicKey;
}

export function registerSetpiece(
  registry: OutlineRegistry,
  rawKeyOrLabel: string,
  volumeNumber: number,
  chapterNumber?: number,
): string {
  const clean = rawKeyOrLabel.trim();
  const stripped = clean
    .replace(/^(?:sp_\d+_)+/i, "")
    .replace(/^(?:setpiece_|scene_)+/i, "");
  const norm = normalizeKeyToken(stripped || clean);
  const existing = registry.setpieces.find(
    (s) =>
      s.setpieceKey === clean ||
      normalizeKeyToken(s.setpieceKey.replace(/^(?:sp_\d+_)+/i, "")) === norm ||
      normalizeKeyToken(s.canonicalLabel.replace(/^(?:sp_\d+_)+/i, "")) === norm,
  );
  if (existing) {
    return existing.setpieceKey;
  }
  registry.counters.setpieceSeq += 1;
  const setpieceKey = `sp_${String(registry.counters.setpieceSeq).padStart(3, "0")}_${norm.slice(0, 28) || "scene"}`;
  registry.setpieces.push({
    setpieceKey,
    canonicalLabel: stripped || clean,
    volumeNumber,
    ...(chapterNumber !== undefined ? { chapterNumber } : {}),
  });
  return setpieceKey;
}

/**
 * Host-authoritatively stamps canonical `arcId`, `arcOrder`, and `delta.id`
 * across all newly planned arcs so cross-model LLM naming variance never breaks tracking.
 */
export interface ResolvedFacetGovernance {
  maxStepJump?: number;
  minChaptersPerStep?: number;
  globalCeiling?: string | number;
  volumeCaps?: Record<number, string | number>;
  requireCausalEvent?: boolean;
}

/**
 * Resolves ordered-facet step/cap governance uniformly across canonical
 * (`transitionRule` / `scaleGovernance`) and legacy/LLM top-level aliases
 * (`maxStepJump`, `minChaptersPerStep`, `stepRules`, `maxDeltaPerArc`, `volumeCaps`, `globalCeiling`).
 */
export function resolveFacetGovernance(
  facet: FacetDefinition,
): ResolvedFacetGovernance {
  const raw = facet as FacetDefinition & {
    maxStepJump?: unknown;
    minChaptersPerStep?: unknown;
    maxDeltaPerArc?: unknown;
    globalCeiling?: unknown;
    volumeCaps?: unknown;
    requireCausalEvent?: unknown;
    stepRules?: Record<string, unknown>;
  };
  const stepRules =
    raw.stepRules && typeof raw.stepRules === "object" ? raw.stepRules : undefined;
  const pickNum = (...vals: unknown[]): number | undefined => {
    for (const v of vals) {
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
    return undefined;
  };
  const maxStepJump = pickNum(
    facet.transitionRule?.maxStepJump,
    facet.scaleGovernance?.maxDeltaPerArc,
    raw.maxStepJump,
    stepRules?.maxStepJump,
    raw.maxDeltaPerArc,
  );
  const minChaptersPerStep = pickNum(
    facet.scaleGovernance?.minChaptersPerStep,
    raw.minChaptersPerStep,
    stepRules?.minChaptersPerStep,
  );
  const globalCeiling =
    facet.scaleGovernance?.globalCeiling ??
    (typeof raw.globalCeiling === "string" || typeof raw.globalCeiling === "number"
      ? raw.globalCeiling
      : undefined);
  const volumeCaps =
    facet.scaleGovernance?.volumeCaps ??
    (raw.volumeCaps && typeof raw.volumeCaps === "object" && !Array.isArray(raw.volumeCaps)
      ? (raw.volumeCaps as Record<number, string | number>)
      : undefined);
  const requireCausalEvent =
    facet.transitionRule?.requireCausalEvent ??
    (typeof raw.requireCausalEvent === "boolean"
      ? raw.requireCausalEvent
      : typeof stepRules?.requireCausalEvent === "boolean"
        ? stepRules.requireCausalEvent
        : undefined);
  return {
    ...(maxStepJump !== undefined ? { maxStepJump } : {}),
    ...(minChaptersPerStep !== undefined ? { minChaptersPerStep } : {}),
    ...(globalCeiling !== undefined ? { globalCeiling } : {}),
    ...(volumeCaps !== undefined ? { volumeCaps } : {}),
    ...(requireCausalEvent !== undefined ? { requireCausalEvent } : {}),
  };
}

export function sanitizeDeltaAgainstFacets(
  rawDelta: StateDeltaSpec,
  registeredFacetKeys?: Set<string>,
): StateDeltaSpec {
  const { direction: _droppedDirection, ...rest } = rawDelta as StateDeltaSpec & {
    direction?: string;
  };
  const cleanFrom =
    typeof rest.fromState === "string" ? rest.fromState.trim() : "";
  const cleanTo =
    typeof rest.toState === "string" && rest.toState.trim().length > 0
      ? rest.toState.trim()
      : `${(rest.costOrTrigger ?? "触发变化后状态").slice(0, 28)}`;

  if (rest.facetKey === "acquaintance" && rest.dimension === "facet") {
    return {
      ...rest,
      dimension: "relationship",
      fromState: cleanFrom,
      toState: cleanTo,
    };
  }

  if (
    rest.dimension === "facet" &&
    registeredFacetKeys &&
    registeredFacetKeys.size > 0 &&
    (!rest.facetKey || !registeredFacetKeys.has(rest.facetKey))
  ) {
    const { facetKey: _badFacetKey, ...withoutFacet } = rest;
    return {
      ...withoutFacet,
      dimension: rest.objectId ? "relationship" : "standing",
      fromState: cleanFrom,
      toState: cleanTo,
    };
  }

  return {
    ...rest,
    fromState: cleanFrom,
    toState: cleanTo,
  };
}

export function stampArcWithRegistry(
  registry: OutlineRegistry,
  arc: ArcPlan,
  arcIndexInVolume: number,
  options?: {
    preserveDeltaIds?: Set<string>;
    registeredFacetKeys?: Set<string>;
    milestoneIds?: Set<string>;
  },
): { arc: ArcPlan; deltaIdMap: Map<string, string> } {
  const arcOrder = arc.arcOrder ?? allocateArcOrder(registry);
  if (arcOrder > registry.counters.arcOrderSeq) {
    registry.counters.arcOrderSeq = arcOrder;
  }
  const canonicalArcId = formatCanonicalArcId(arc.volumeNumber, arcIndexInVolume);
  const deltaIdMap = new Map<string, string>();
  const preserve = options?.preserveDeltaIds ?? new Set<string>();

  const normalizedDeltas: StateDeltaSpec[] = (arc.requiredDeltas ?? []).map(
    (rawDelta) => {
      const d = sanitizeDeltaAgainstFacets(rawDelta, options?.registeredFacetKeys);
      const oldId = (d.id ?? "").trim();
      const milestoneIds = new Set(d.fulfillsMilestoneIds ?? []);
      if (oldId && options?.milestoneIds?.has(oldId)) {
        milestoneIds.add(oldId);
      }
      const withMilestones = milestoneIds.size > 0
        ? { ...d, fulfillsMilestoneIds: Array.from(milestoneIds) }
        : d;
      if (oldId && preserve.has(oldId)) {
        deltaIdMap.set(oldId, oldId);
        return withMilestones;
      }
      const canonicalId = allocateDeltaId(
        registry,
        `d_v${arc.volumeNumber}_a${String(arcIndexInVolume).padStart(2, "0")}`,
      );
      if (oldId) {
        deltaIdMap.set(oldId, canonicalId);
      }
      return {
        ...withMilestones,
        id: canonicalId,
      };
    },
  );

  const normalizedPredicates = (
    preds: ArcPlan["entryPredicates"],
    prefix: string,
  ) =>
    preds?.map((p) => {
      if (p.id && p.id.trim().length > 0) return p;
      registry.counters.predicateSeq += 1;
      return {
        ...p,
        id: `${prefix}_${String(registry.counters.predicateSeq).padStart(3, "0")}`,
      };
    });

  return {
    arc: {
      ...arc,
      arcId: canonicalArcId,
      arcOrder,
      requiredDeltas: normalizedDeltas,
      ...(arc.entryPredicates
        ? {
            entryPredicates: normalizedPredicates(
              arc.entryPredicates,
              `pred_in_v${arc.volumeNumber}`,
            ),
          }
        : {}),
      ...(arc.exitPredicates
        ? {
            exitPredicates: normalizedPredicates(
              arc.exitPredicates,
              `pred_out_v${arc.volumeNumber}`,
            ),
          }
        : {}),
    },
    deltaIdMap,
  };
}

/**
 * Normalizes a full blueprint draft (phases, volumes, arcs) against the host-owned OutlineRegistry.
 */
export function normalizeDraftWithOutlineRegistry(
  draft: CrystallizedBlueprintDraft,
  existingRegistry: OutlineRegistry | undefined,
  template: GenreBeatTemplate,
  existingArcs: ArcPlan[] = [],
): {
  registry: OutlineRegistry;
  arcIdMap: Map<string, string>;
  deltaIdMap: Map<string, string>;
} {
  const registry: OutlineRegistry = existingRegistry
    ? structuredClone(existingRegistry)
    : createInitialOutlineRegistry(template, draft.effectiveFromChapter);

  const arcIdMap = new Map<string, string>();
  const deltaIdMap = new Map<string, string>();

  // Stamp phase milestones
  for (const phase of draft.bookRoadmap.phases ?? []) {
    if (phase.milestoneDeltas?.length) {
      phase.milestoneDeltas = phase.milestoneDeltas.map((d) => {
        if (/^m_p\d+_\d+$/.test(d.id)) return d;
        const nextId = allocateDeltaId(registry, `m_p${phase.phaseIndex}`);
        if (d.id) deltaIdMap.set(d.id, nextId);
        return { ...d, id: nextId };
      });
    }
  }

  // Stamp volume milestones
  for (const vol of draft.volumePlans ?? []) {
    if (vol.milestoneDeltas?.length) {
      vol.milestoneDeltas = vol.milestoneDeltas.map((d) => {
        if (/^(?:m_p\d+|m_v\d+)_\d+$/.test(d.id)) return d;
        const nextId = allocateDeltaId(registry, `m_v${vol.volumeNumber}`);
        if (d.id) deltaIdMap.set(d.id, nextId);
        return { ...d, id: nextId };
      });
    }
  }

  // Count existing arcs per volume before effectiveFromChapter to assign collision-free sequential indices
  const perVolumeCount = new Map<number, number>();
  for (const oldArc of existingArcs) {
    if (oldArc.chapterRange[1] < draft.effectiveFromChapter) {
      perVolumeCount.set(
        oldArc.volumeNumber,
        (perVolumeCount.get(oldArc.volumeNumber) ?? 0) + 1,
      );
    }
  }

  const preserveDeltaIds = new Set<string>(
    existingArcs.flatMap((a) => (a.requiredDeltas ?? []).map((d) => d.id)),
  );
  const registeredFacetKeys = new Set<string>(
    (draft.facetRegistry ?? []).map((f) => f.facetKey),
  );
  const milestoneIds = new Set<string>([
    ...draft.bookRoadmap.phases.flatMap((p) =>
      (p.milestoneDeltas ?? []).map((d) => d.id),
    ),
    ...draft.volumePlans.flatMap((v) =>
      (v.milestoneDeltas ?? []).map((d) => d.id),
    ),
  ]);

  draft.arcPlans = draft.arcPlans.map((arc) => {
    if (draft.effectiveFromChapter > 0 && arc.chapterRange[1] < draft.effectiveFromChapter) {
      return arc;
    }
    const nextIdx = (perVolumeCount.get(arc.volumeNumber) ?? 0) + 1;
    perVolumeCount.set(arc.volumeNumber, nextIdx);
    const oldArcId = arc.arcId;
    const { arc: stamped, deltaIdMap: localDeltaMap } = stampArcWithRegistry(
      registry,
      arc,
      nextIdx,
      { preserveDeltaIds, registeredFacetKeys, milestoneIds },
    );
    arcIdMap.set(oldArcId, stamped.arcId);
    for (const [k, v] of localDeltaMap.entries()) {
      deltaIdMap.set(k, v);
    }
    return stamped;
  });

  registry.updatedAtChapter = Math.max(
    registry.updatedAtChapter,
    draft.effectiveFromChapter,
  );
  return { registry, arcIdMap, deltaIdMap };
}

function deriveLegacyRevealUpdates(
  card: ChapterOutlineCard,
): RevealProgressUpdate[] | undefined {
  if (!card.revealTopicKey || card.revealUpdates?.length) {
    return card.revealUpdates;
  }
  const knowledgeDeltas = (card.plannedDeltas ?? []).filter(
    (delta) => delta.dimension === "knowledge" && delta.toStateKey,
  );
  if (knowledgeDeltas.length === 0) return undefined;
  const rank: Record<string, number> = {
    seeded: 0,
    noticed: 1,
    interpreted: 2,
    confirmed: 3,
  };
  const stageFor = (stateKey: string): RevealLifecycleStage => {
    if (stateKey === "confirmed") return "confirmed";
    if (stateKey === "aware") return "noticed";
    if (stateKey === "suspected" || stateKey === "believed") return "interpreted";
    return "seeded";
  };
  let readerStageAfter: RevealLifecycleStage = "seeded";
  const sourceEventKeys = new Set<string>();
  const characterProgress = knowledgeDeltas.map((delta) => {
    const stageAfter = stageFor(delta.toStateKey!);
    if ((rank[stageAfter] ?? 0) > (rank[readerStageAfter] ?? 0)) {
      readerStageAfter = stageAfter;
    }
    const sourceEventKey = delta.causedByEventKeys?.[0];
    if (sourceEventKey) sourceEventKeys.add(sourceEventKey);
    return {
      entityId: delta.subjectId,
      stageAfter,
      ...(sourceEventKey ? { sourceEventKey } : {}),
    };
  });
  return [{
    topicKey: card.revealTopicKey,
    readerStageAfter,
    characterProgress,
    ...(sourceEventKeys.size > 0 ? { sourceEventKeys: Array.from(sourceEventKeys) } : {}),
  }];
}

/**
 * Binds model-generated chapter cards onto host-owned arcIds, deltaIds,
 * and controlled revealTopicKey / setpieceKey entries in OutlineRegistry.
 */
export function bindCardsToOutlineRegistry(
  cards: ChapterOutlineCard[],
  targetArcs: ArcPlan[],
  registry: OutlineRegistry,
  options?: { registeredFacetKeys?: Set<string> },
): ChapterOutlineCard[] {
  const arcDeltaById = new Map<string, StateDeltaSpec>(
    targetArcs.flatMap((a) =>
      (a.requiredDeltas ?? []).map((d) => [d.id, d] as const),
    ),
  );
  const knownArcDeltaIds = new Set<string>(arcDeltaById.keys());
  const arcByChapter = (ch: number): ArcPlan | undefined =>
    targetArcs.find(
      (a) => ch >= a.chapterRange[0] && ch <= a.chapterRange[1],
    );

  const boundCards = cards.map((card) => {
    const matchedArc = arcByChapter(card.chapterNumber);
    const canonicalArcId = matchedArc?.arcId ?? card.arcId;
    const volNum = matchedArc?.volumeNumber ?? 1;

    const boundDeltas = (card.plannedDeltas ?? []).map((rawDelta) => {
      const d = sanitizeDeltaAgainstFacets(rawDelta, options?.registeredFacetKeys);
      const trimmedId = (d.id ?? "").trim();
      if (knownArcDeltaIds.has(trimmedId)) {
        const arcDelta = arcDeltaById.get(trimmedId);
        return {
          ...d,
          ...(arcDelta?.trackKey && !d.trackKey
            ? { trackKey: arcDelta.trackKey }
            : {}),
          ...(arcDelta?.fromStateKey && !d.fromStateKey
            ? { fromStateKey: arcDelta.fromStateKey }
            : {}),
          ...(arcDelta?.toStateKey && !d.toStateKey
            ? { toStateKey: arcDelta.toStateKey }
            : {}),
          ...(arcDelta?.fulfillsMilestoneIds?.length
            ? { fulfillsMilestoneIds: arcDelta.fulfillsMilestoneIds }
            : {}),
        };
      }
      // Preserve existing host-allocated IDs (`d_v1_a01_001` or `d_ch4_001`) so patch rounds stay stable
      const canonicalId =
        trimmedId && /^(?:d_v\d+_a\d+_\d+|d_ch\d+_\d+)$/.test(trimmedId)
          ? trimmedId
          : allocateDeltaId(registry, `d_ch${card.chapterNumber}`);
      return {
        ...d,
        id: canonicalId,
      };
    });

    const revealUpdates = deriveLegacyRevealUpdates(card)?.map((update) => ({
      ...update,
      topicKey: registerRevealTopic(registry, update.topicKey, { status: "planned" }),
    }));
    const revealTopicKey = card.revealTopicKey?.trim()
      ? registerRevealTopic(registry, card.revealTopicKey.trim(), {
          status: "planned",
        })
      : revealUpdates?.[0]?.topicKey;

    const setpieceKey = card.setpieceKey?.trim()
      ? registerSetpiece(
          registry,
          card.setpieceKey.trim(),
          volNum,
          card.chapterNumber,
        )
      : undefined;

    if (card.keyEventKey?.trim()) {
      registry.keyEvents ??= [];
      if (
        !registry.keyEvents.some(
          (event) =>
            event.eventKey === card.keyEventKey &&
            event.chapterNumber === card.chapterNumber,
        )
      ) {
        registry.keyEvents.push({
          eventKey: card.keyEventKey.trim(),
          chapterNumber: card.chapterNumber,
        });
      }
    }

    return {
      ...card,
      arcId: canonicalArcId,
      plannedDeltas: boundDeltas,
      ...(revealTopicKey ? { revealTopicKey } : {}),
      ...(revealUpdates ? { revealUpdates } : {}),
      ...(setpieceKey ? { setpieceKey } : {}),
    };
  });
  return boundCards;
}
