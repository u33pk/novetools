import type { ChapterOutlineCard } from "../domain/index.js";
import {
  normalizeArcOutcomeToken,
  normalizeConflictEngineToken,
} from "./conflict-engine.js";
import {
  arr,
  bool,
  compile,
  int,
  lit,
  num,
  obj,
  opt,
  str,
  union,
  unknown,
  type ValidationError,
} from "@earendil-works/pi-schema";

export type SchemaValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

const ENUM_HINTS: Record<string, string> = {
  dimension: "relationship | knowledge | belief | location | possession | standing | vitality | facet",
  irreversibility: "irreversible | elastic | info_shift",
  op: "eq | neq | gte | lte | in | exists",
  timeFlowMode: "continuous_cluster | routine_skip | time_jump_montage",
  pacingRole: "daily_breather | buildup | climax_cluster | aftermath",
  openingMode: "mid_action | dialogue_cut_in | aftermath_cut | slice_of_life_detail",
  endingMode: "quiet_cut | dialogue_cutoff | unresolved_action | dramatic_hook",
  povMode: "main_lead | co_lead | parallel_cutaway",
  narrativeFraming: "straight | half_revealed_clue | misdirection_framing",
  tier: "protagonist | major | supporting | minor",
  type: "character | faction | location | artifact | concept",
  foreshadowingType: "mystery | prophecy | chekhov_gun | character_arc | world_secret",
  priority: "main_plot | arc | flavor",
};

function valueAtJsonPointer(root: unknown, path: string): unknown {
  if (!path) return root;
  return path.split("/").slice(1).reduce<unknown>((current, token) => {
    const key = token.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current)) return current[Number(key)];
    if (current !== null && typeof current === "object") {
      return (current as Record<string, unknown>)[key];
    }
    return undefined;
  }, root);
}

function formatErrors(errors: ValidationError[], maxItems = 12, root?: unknown): string[] {
  const seenPaths = new Set<string>();
  const out: string[] = [];
  for (const e of errors) {
    const loc = e.path || "/";
    if (seenPaths.has(loc)) continue;
    seenPaths.add(loc);
    const leaf = loc.split("/").pop() ?? "";
    const hintKey =
      leaf === "type" && /foreshadowing/i.test(loc) ? "foreshadowingType" : leaf;
    const hint = ENUM_HINTS[hintKey];
    const actual = valueAtJsonPointer(root, loc);
    const actualSuffix = actual === undefined
      ? ""
      : `（实际值=${JSON.stringify(actual)?.slice(0, 100)}）`;
    if (hint && (e.keyword === "const" || e.keyword === "anyOf" || e.keyword === "enum")) {
      out.push(`${loc}: 非法枚举值，必须是 [${hint}] 之一${actualSuffix}`);
    } else if (leaf === "intensity") {
      out.push(`${loc}: 情绪强度 intensity 必须是 1..5 之间的整数（禁止填 0 或 >=6）${actualSuffix}`);
    } else {
      out.push(`${loc}: ${e.message} (${e.keyword})${actualSuffix}`);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

const storyTimeCoordinateSchema = obj(
  {
    day: int({ minimum: 1 }),
    period: opt(str()),
    periodOrder: opt(int({ minimum: 0 })),
    elapsedMinutes: opt(num({ minimum: 0 })),
    calendarMonth: opt(int({ minimum: 1, maximum: 12 })),
    label: str({ minLength: 1 }),
    calendarHint: opt(str()),
  },
  { open: true },
);

const timeSpanBudgetSchema = obj(
  {
    expectedStartDay: int({ minimum: 1 }),
    expectedEndDay: int({ minimum: 1 }),
    startCalendarLabel: str({ minLength: 1 }),
    endCalendarLabel: str({ minLength: 1 }),
    startCalendarMonth: opt(int({ minimum: 1, maximum: 12 })),
    endCalendarMonth: opt(int({ minimum: 1, maximum: 12 })),
    rationale: opt(str()),
  },
  { open: true },
);

const deltaDimensionSchema = union([
  lit("relationship"),
  lit("knowledge"),
  lit("belief"),
  lit("location"),
  lit("possession"),
  lit("standing"),
  lit("vitality"),
  lit("facet"),
]);

const deltaIrreversibilitySchema = union([
  lit("irreversible"),
  lit("elastic"),
  lit("info_shift"),
]);

const stateDeltaSchema = obj(
  {
    id: str({ minLength: 1 }),
    dimension: deltaDimensionSchema,
    facetKey: opt(str()),
    subjectId: str({ minLength: 1 }),
    objectId: opt(str()),
    fromState: opt(str()),
    toState: str({ minLength: 1 }),
    irreversibility: deltaIrreversibilitySchema,
    costOrTrigger: str({ minLength: 1 }),
    trackKey: opt(str()),
    fromStateKey: opt(str()),
    toStateKey: opt(str()),
    causedByEventKeys: opt(arr(str({ minLength: 1 }), { minItems: 1 })),
    source: opt(str()),
    fulfillsMilestoneIds: opt(arr(str({ minLength: 1 }))),
    realizedBySceneIndexes: opt(arr(int({ minimum: 0 }))),
  },
  { open: true },
);

const statePredicateAssertionSchema = obj(
  {
    id: opt(str()),
    subjectId: str({ minLength: 1 }),
    predicate: str({ minLength: 1 }),
    objectEntityId: opt(str()),
    op: union([
      lit("eq"),
      lit("neq"),
      lit("gte"),
      lit("lte"),
      lit("in"),
      lit("exists"),
    ]),
    expectedValue: unknown(),
    label: str({ minLength: 1 }),
  },
  { open: true },
);

const emotionTargetSchema = obj(
  {
    chapterNumber: opt(int({ minimum: 1 })),
    primaryEmotion: str({ minLength: 1 }),
    intensity: int({ minimum: 1, maximum: 5 }),
    readerPayoff: str({ minLength: 1 }),
  },
  { open: true },
);

const timeFlowModeSchema = union([
  lit("continuous_cluster"),
  lit("routine_skip"),
  lit("time_jump_montage"),
]);

const pacingRoleSchema = union([
  lit("daily_breather"),
  lit("buildup"),
  lit("climax_cluster"),
  lit("aftermath"),
]);

const openingModeSchema = union([
  lit("mid_action"),
  lit("dialogue_cut_in"),
  lit("aftermath_cut"),
  lit("slice_of_life_detail"),
]);

const endingModeSchema = union([
  lit("quiet_cut"),
  lit("dialogue_cutoff"),
  lit("unresolved_action"),
  lit("dramatic_hook"),
]);

const povConfigSchema = obj(
  {
    povEntityId: str({ minLength: 1 }),
    povMode: union([
      lit("main_lead"),
      lit("co_lead"),
      lit("parallel_cutaway"),
    ]),
    reason: opt(str()),
  },
  { open: true },
);

const narrativeFramingSchema = union([
  lit("straight"),
  lit("half_revealed_clue"),
  lit("misdirection_framing"),
]);

const revealStageSchema = union([
  lit("seeded"),
  lit("noticed"),
  lit("interpreted"),
  lit("confirmed"),
  lit("acted_upon"),
  lit("metabolized"),
]);

const planningEventSchema = obj(
  {
    eventKey: str({ minLength: 1 }),
    actorIds: arr(str({ minLength: 1 }), { minItems: 1 }),
    summary: str({ minLength: 1 }),
    stageId: opt(str({ minLength: 1 })),
    presentation: union([lit("onscreen"), lit("reported_offscreen")]),
    witnessOrReporterIds: opt(arr(str({ minLength: 1 }), { minItems: 1 })),
    sourceEventKeys: opt(arr(str({ minLength: 1 }), { minItems: 1 })),
    shockType: opt(union([
      lit("none"),
      lit("loss_or_exit"),
      lit("betrayal"),
      lit("rupture"),
      lit("major_reversal"),
    ])),
  },
  { open: true },
);

const revealProgressUpdateSchema = obj(
  {
    topicKey: str({ minLength: 1 }),
    readerStageAfter: opt(revealStageSchema),
    characterProgress: opt(arr(obj(
      {
        entityId: str({ minLength: 1 }),
        stageAfter: revealStageSchema,
        sourceEventKey: opt(str({ minLength: 1 })),
      },
      { open: true },
    ), { minItems: 1 })),
    sourceEventKeys: opt(arr(str({ minLength: 1 }), { minItems: 1 })),
  },
  { open: true },
);

const actorDecisionSchema = obj(
  {
    actorId: str({ minLength: 1 }),
    goal: str({ minLength: 1 }),
    knownTrackKeys: arr(str({ minLength: 1 })),
    options: arr(obj(
      {
        optionKey: str({ minLength: 1 }),
        summary: str({ minLength: 1 }),
        expectedCost: opt(str()),
        expectedPayoff: opt(str()),
      },
      { open: true },
    ), { minItems: 2, maxItems: 4 }),
    selectedOptionKey: str({ minLength: 1 }),
    constraints: arr(str()),
    rationale: str({ minLength: 1 }),
    resultEventKey: str({ minLength: 1 }),
  },
  { open: true },
);

const keyEventRealizationSchema = obj(
  {
    functionKeys: arr(str({ minLength: 1 }), { minItems: 1 }),
    participantIds: arr(str({ minLength: 1 }), { minItems: 1 }),
    inputTrackKeys: arr(str({ minLength: 1 })),
    outputTrackKeys: arr(str({ minLength: 1 }), { minItems: 1 }),
    causalEventKeys: arr(str({ minLength: 1 }), { minItems: 2 }),
    targetDeltaIds: arr(str({ minLength: 1 }), { minItems: 1 }),
  },
  { open: true },
);

const chapterOutlineCardSchema = obj(
  {
    chapterNumber: int({ minimum: 1 }),
    arcId: str({ minLength: 1 }),
    workingTitle: str({ minLength: 1 }),
    stageId: str({ minLength: 1 }),
    dramaticFocusZone: opt(str()),
    participantIds: arr(str({ minLength: 1 }), { minItems: 1 }),
    focusCastIds: opt(arr(str({ minLength: 1 }))),
    ambientCast: opt(arr(str())),
    conflictType: str({ minLength: 1 }),
    plannedDeltas: arr(stateDeltaSchema, { minItems: 1 }),
    emotionTarget: emotionTargetSchema,
    signatureActionTags: arr(str()),
    motifLabelsUsed: arr(str()),
    hookType: str({ minLength: 1 }),
    summary: str({ minLength: 1 }),
    timeFlowMode: timeFlowModeSchema,
    targetStoryTime: storyTimeCoordinateSchema,
    pacingRole: pacingRoleSchema,
    openingMode: openingModeSchema,
    endingMode: endingModeSchema,
    povConfig: povConfigSchema,
    narrativeFraming: opt(narrativeFramingSchema),
    surfacePresentation: opt(str()),
    underlyingTruth: opt(str()),
    setpieceKey: opt(str()),
    revealTopicKey: opt(str()),
    keyEventKey: opt(str()),
    keyEventBeatNote: opt(str()),
    planningEvents: opt(arr(planningEventSchema)),
    revealUpdates: opt(arr(revealProgressUpdateSchema)),
    actorDecisions: opt(arr(actorDecisionSchema)),
    keyEventRealization: opt(keyEventRealizationSchema),
    shockType: opt(union([
      lit("none"),
      lit("loss_or_exit"),
      lit("betrayal"),
      lit("rupture"),
      lit("major_reversal"),
    ])),
    requiresCharacterSim: opt(bool()),
    obligationIds: opt(arr(str())),
    obligationResolutionNotes: opt(arr(str())),
  },
  { open: true },
);

export const outlineChapterCardsOutputSchema = obj(
  {
    cards: arr(chapterOutlineCardSchema, { minItems: 1 }),
  },
  { open: true },
);

const conflictEngineSchema = union([
  lit("investigation"),
  lit("survival_escape"),
  lit("trial_competition"),
  lit("negotiation_politics"),
  lit("infiltration_heist"),
  lit("defense_escort"),
  lit("expedition_discovery"),
  lit("direct_confrontation"),
  lit("relational_dilemma"),
]);

const arcOutcomePolaritySchema = union([
  lit("decisive_win"),
  lit("costly_advance"),
  lit("partial_setback"),
  lit("strategic_retreat"),
]);

export const arcPlanOutputSchema = obj(
  {
    arcPlan: obj(
      {
        arcId: opt(str()),
        volumeNumber: int({ minimum: 1 }),
        title: str({ minLength: 1 }),
        chapterRange: arr(int({ minimum: 1 }), { minItems: 2, maxItems: 2 }),
        coreProblem: str({ minLength: 1 }),
        conflictEngine: opt(conflictEngineSchema),
        protagonistOutcome: opt(arcOutcomePolaritySchema),
        expectedPayoffForeshadowingIds: opt(arr(str())),
        expectedPlantForeshadowingTitles: opt(arr(str())),
        exitGoal: str({ minLength: 1 }),
        requiredDeltas: arr(stateDeltaSchema, { minItems: 3 }),
        carryoverDeltaIds: opt(arr(str())),
        entryPredicates: opt(arr(statePredicateAssertionSchema)),
        exitPredicates: opt(arr(statePredicateAssertionSchema)),
        targetBeatIds: opt(arr(str())),
        emotionCurve: arr(emotionTargetSchema, { minItems: 3 }),
        stageRotation: obj(
          {
            allowedStageIds: arr(str({ minLength: 1 }), { minItems: 1 }),
            maxConsecutiveSameStage: int({ minimum: 1, maximum: 6 }),
          },
          { open: true },
        ),
        timeSpanBudget: timeSpanBudgetSchema,
      },
      { open: true },
    ),
    newEntities: opt(
      arr(
        obj(
          {
            id: str({ minLength: 1 }),
            type: union([
              lit("character"),
              lit("faction"),
              lit("location"),
              lit("artifact"),
              lit("concept"),
            ]),
            canonicalName: str({ minLength: 1 }),
            aliases: opt(arr(str())),
            gender: opt(
              union([lit("male"), lit("female"), lit("other"), lit("unspecified")]),
            ),
            tier: union([
              lit("protagonist"),
              lit("major"),
              lit("supporting"),
              lit("minor"),
            ]),
            briefCard: str({ minLength: 1 }),
          },
          { open: true },
        ),
      ),
    ),
    newStages: opt(
      arr(
        obj(
          {
            entityId: str({ minLength: 1 }),
            name: str({ minLength: 1 }),
            category: str({ minLength: 1 }),
            zoneGroup: opt(str()),
            sensoryDetails: arr(str({ minLength: 1 }), { minItems: 2 }),
            dramaticAffordance: str({ minLength: 1 }),
          },
          { open: true },
        ),
      ),
    ),
    newForeshadowing: opt(
      arr(
        obj(
          {
            id: opt(str()),
            title: str({ minLength: 1 }),
            type: opt(
              union([
                lit("mystery"),
                lit("promise"),
                lit("chekhov_gun"),
                lit("character_arc"),
                lit("world_secret"),
              ]),
            ),
            plantedSummary: str({ minLength: 1 }),
            involvedEntityIds: opt(arr(str())),
            expectedPayoffMinChapter: opt(int({ minimum: 1 })),
            expectedPayoffMaxChapter: opt(int({ minimum: 1 })),
            priority: opt(union([lit("main_plot"), lit("arc"), lit("flavor")])),
          },
          { open: true },
        ),
      ),
    ),
  },
  { open: true },
);

export const nextVolumeBlueprintOutputSchema = obj(
  {
    volumePlan: obj(
      {
        volumeNumber: int({ minimum: 1 }),
        title: str({ minLength: 1 }),
        chapterRange: arr(int({ minimum: 1 }), { minItems: 2, maxItems: 2 }),
        coreConflict: str({ minLength: 1 }),
        climaxTarget: str({ minLength: 1 }),
        facetCaps: opt(unknown()),
        relationshipExitGoal: opt(str()),
        phaseIndex: opt(int({ minimum: 1 })),
        milestoneDeltas: arr(stateDeltaSchema, { minItems: 2 }),
        entryPredicates: opt(arr(statePredicateAssertionSchema)),
        exitPredicates: opt(arr(statePredicateAssertionSchema)),
        timeSpanBudget: timeSpanBudgetSchema,
        primaryConflictEngine: opt(conflictEngineSchema),
        archetypePlan: opt(
          obj(
            {
              structureArchetype: str({ minLength: 1 }),
              conflictEngine: str({ minLength: 1 }),
              antagonistTactic: str({ minLength: 1 }),
              payoffStyle: str({ minLength: 1 }),
              coreResolutionPattern: opt(str()),
              climaxMechanism: opt(str()),
              differentiationNote: opt(str()),
            },
            { open: true },
          ),
        ),
      },
      { open: true },
    ),
    arcPlans: arr(
      obj(
        {
          arcId: opt(str()),
          volumeNumber: int({ minimum: 1 }),
          title: str({ minLength: 1 }),
          chapterRange: arr(int({ minimum: 1 }), { minItems: 2, maxItems: 2 }),
          coreProblem: str({ minLength: 1 }),
          conflictEngine: opt(conflictEngineSchema),
          protagonistOutcome: opt(arcOutcomePolaritySchema),
          expectedPayoffForeshadowingIds: opt(arr(str())),
          expectedPlantForeshadowingTitles: opt(arr(str())),
          exitGoal: str({ minLength: 1 }),
          requiredDeltas: arr(stateDeltaSchema, { minItems: 3 }),
          entryPredicates: opt(arr(statePredicateAssertionSchema)),
          exitPredicates: opt(arr(statePredicateAssertionSchema)),
          emotionCurve: arr(emotionTargetSchema, { minItems: 3 }),
          stageRotation: obj(
            {
              allowedStageIds: arr(str({ minLength: 1 }), { minItems: 1 }),
              maxConsecutiveSameStage: int({ minimum: 1, maximum: 6 }),
            },
            { open: true },
          ),
          timeSpanBudget: timeSpanBudgetSchema,
        },
        { open: true },
      ),
      { minItems: 2 },
    ),
    newStageCatalog: arr(
      obj(
        {
          entityId: str({ minLength: 1 }),
          name: str({ minLength: 1 }),
          category: str({ minLength: 1 }),
          zoneGroup: opt(str()),
          sensoryDetails: arr(str({ minLength: 1 }), { minItems: 2 }),
          dramaticAffordance: str({ minLength: 1 }),
        },
        { open: true },
      ),
      { minItems: 2 },
    ),
    newCharacterCards: opt(arr(unknown())),
    newEntities: arr(
      obj(
        {
          id: str({ minLength: 1 }),
          type: union([
            lit("character"),
            lit("faction"),
            lit("location"),
            lit("artifact"),
            lit("concept"),
          ]),
          canonicalName: str({ minLength: 1 }),
          aliases: opt(arr(str())),
          gender: opt(
            union([lit("male"), lit("female"), lit("other"), lit("unspecified")]),
          ),
          tier: union([
            lit("protagonist"),
            lit("major"),
            lit("supporting"),
            lit("minor"),
          ]),
          briefCard: str({ minLength: 1 }),
        },
        { open: true },
      ),
      { minItems: 2 },
    ),
    newForeshadowing: opt(arr(unknown())),
    awakenedVaultIds: opt(arr(str())),
    constitutionPatch: opt(unknown()),
  },
  { open: true },
);

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function alias(value: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (value[key] !== undefined) return value[key];
  }
  return undefined;
}

function stringArray(value: unknown): unknown {
  return typeof value === "string" ? [value] : value;
}

function enumValue(value: unknown): unknown {
  return typeof value === "string"
    ? value.trim().toLowerCase().replace(/[\s-]+/g, "_")
    : value;
}

function revealStageValue(value: unknown): unknown {
  const normalized = enumValue(value);
  const aliases: Record<string, string> = {
    aware: "noticed",
    suspected: "interpreted",
    believed: "interpreted",
  };
  return typeof normalized === "string"
    ? (aliases[normalized] ?? normalized)
    : normalized;
}

function normalizeDeltaAliases(raw: unknown): unknown {
  const delta = { ...record(raw) };
  const mappings: Array<[string, string[]]> = [
    ["trackKey", ["trackKey", "topicKey", "semanticTrackKey"]],
    ["fromStateKey", ["fromStateKey", "fromStateId", "fromStateEnum"]],
    ["toStateKey", ["toStateKey", "toStateId", "toStateEnum"]],
    ["causedByEventKeys", ["causedByEventKeys", "causeEventKeys", "eventKeys"]],
    ["costOrTrigger", ["costOrTrigger", "trigger", "cause", "reason", "triggerOrCost"]],
  ];
  for (const [canonical, keys] of mappings) {
    const value = alias(delta, keys);
    if (value !== undefined) delta[canonical] = value;
  }
  if (delta.causedByEventKeys !== undefined) {
    delta.causedByEventKeys = stringArray(delta.causedByEventKeys);
  }
  delta.dimension = enumValue(delta.dimension);
  delta.irreversibility = enumValue(delta.irreversibility);
  if (
    typeof delta.facetKey === "string" &&
    delta.facetKey.trim().toLowerCase() === String(delta.dimension)
  ) {
    delete delta.facetKey;
  }
  if (delta.fromStateKey !== undefined) {
    delta.fromStateKey = enumValue(delta.fromStateKey);
  }
  if (delta.toStateKey !== undefined) {
    delta.toStateKey = enumValue(delta.toStateKey);
  }
  if (delta.toState === undefined && typeof delta.toStateKey === "string" && delta.toStateKey.trim()) {
    delta.toState = delta.toStateKey;
  }
  return delta;
}

export function normalizeOutlineCardsPayload(
  raw: unknown,
  previousCards: ChapterOutlineCard[] = [],
  options: { protagonistEntityId?: string } = {},
): unknown {
  const payload = { ...record(raw) };
  payload.cards = Array.isArray(payload.cards)
    ? payload.cards.map((rawCard) => {
        const card = { ...record(rawCard) };
        card.plannedDeltas = Array.isArray(card.plannedDeltas)
          ? card.plannedDeltas.map(normalizeDeltaAliases)
          : card.plannedDeltas;
        card.planningEvents = Array.isArray(card.planningEvents)
          ? card.planningEvents.map((rawEvent) => {
              const event = { ...record(rawEvent) };
              event.eventKey = alias(event, ["eventKey", "eventId", "id"]);
              event.actorIds = stringArray(
                alias(event, ["actorIds", "participantIds", "actors", "characterIds", "entityIds", "actorId"]),
              );
              event.witnessOrReporterIds = stringArray(
                alias(event, ["witnessOrReporterIds", "reporterIds", "witnessIds"]),
              );
              event.sourceEventKeys = stringArray(
                alias(event, ["sourceEventKeys", "causedByEventKeys", "parentEventKeys"]),
              );
              if (
                event.presentation === "reported_offscreen" &&
                (!Array.isArray(event.witnessOrReporterIds) || event.witnessOrReporterIds.length === 0) &&
                (!Array.isArray(event.sourceEventKeys) || event.sourceEventKeys.length === 0) &&
                Array.isArray(event.actorIds) &&
                event.actorIds.length > 0 &&
                event.actorIds.every((id) =>
                  Array.isArray(card.participantIds) && card.participantIds.includes(id),
                )
              ) {
                event.presentation = "onscreen";
              }
              event.presentation = enumValue(event.presentation);
              const presentationAliases: Record<string, string> = {
                on_screen: "onscreen",
                in_scene: "onscreen",
                scene: "onscreen",
                offscreen: "reported_offscreen",
                off_screen: "reported_offscreen",
                reported: "reported_offscreen",
                reported_off_screen: "reported_offscreen",
              };
              event.presentation = typeof event.presentation === "string"
                ? (presentationAliases[event.presentation] ?? event.presentation)
                : event.presentation;
              if (event.presentation === undefined || event.presentation === "") {
                const actors = Array.isArray(event.actorIds) ? event.actorIds : [];
                const participants = Array.isArray(card.participantIds)
                  ? card.participantIds
                  : [];
                const actorsPresent =
                  actors.length > 0 &&
                  actors.every((id) => participants.includes(id as string));
                const hasSource =
                  (Array.isArray(event.witnessOrReporterIds) &&
                    event.witnessOrReporterIds.length > 0) ||
                  (Array.isArray(event.sourceEventKeys) &&
                    event.sourceEventKeys.length > 0);
                if (actorsPresent) {
                  event.presentation = "onscreen";
                } else if (hasSource) {
                  event.presentation = "reported_offscreen";
                } else {
                  event.presentation = "onscreen";
                }
              }
              event.shockType = enumValue(event.shockType);
              return event;
            })
          : card.planningEvents;
        const rawReveals = alias(card, ["revealUpdates", "readerRevealUpdates"]);
        card.revealUpdates = Array.isArray(rawReveals)
          ? rawReveals.map((rawUpdate) => {
              const update = { ...record(rawUpdate) };
              update.topicKey = alias(update, ["topicKey", "revealTopicKey", "revealTopic", "topic"]);
              update.readerStageAfter = revealStageValue(alias(update, ["readerStageAfter", "readerStage", "revealStageAfter"]));
              update.sourceEventKeys = stringArray(
                alias(update, ["sourceEventKeys", "causedByEventKeys", "eventKeys"]),
              );
              if (Array.isArray(update.characterProgress)) {
                update.characterProgress = update.characterProgress.map((rawProgress) => {
                  const progress = { ...record(rawProgress) };
                  progress.entityId = alias(progress, ["entityId", "characterId", "subjectId", "entity"]);
                  progress.stageAfter = revealStageValue(alias(progress, ["stageAfter", "revealStageAfter", "stage"]));
                  progress.sourceEventKey = alias(progress, ["sourceEventKey", "eventKey", "causeEventKey"]);
                  return progress;
                });
              }
              return update;
            })
          : card.revealUpdates;
        if (
          card.actorDecisions !== null &&
          typeof card.actorDecisions === "object" &&
          !Array.isArray(card.actorDecisions) &&
          Array.isArray(record(card.actorDecisions).actorDecisions)
        ) {
          card.actorDecisions = record(card.actorDecisions).actorDecisions;
        }
        card.actorDecisions = Array.isArray(card.actorDecisions)
          ? card.actorDecisions.map((rawDecision) => {
              const decision = { ...record(rawDecision) };
              decision.actorId = alias(decision, ["actorId", "entityId", "characterId"]);
              decision.goal = alias(decision, ["goal", "objective", "aim"]);
              decision.rationale = alias(decision, ["rationale", "reason", "justification"]);
              decision.knownTrackKeys = stringArray(
                alias(decision, ["knownTrackKeys", "knowledgeTrackKeys", "knownTopics"]),
              );
              const selectedOption = alias(decision, ["selectedOptionKey", "selectedOption", "selectedOptionId", "selected", "choice"]);
              decision.selectedOptionKey = selectedOption !== null && typeof selectedOption === "object" && !Array.isArray(selectedOption)
                ? alias(record(selectedOption), ["optionKey", "optionId", "id", "key"])
                : selectedOption;
              decision.constraints = stringArray(decision.constraints);
              decision.resultEventKey = alias(decision, ["resultEventKey", "resultEvent", "eventKey"]);
              if (Array.isArray(decision.options)) {
                decision.options = decision.options.map((rawOption) => {
                  const option = { ...record(rawOption) };
                  option.optionKey = alias(option, ["optionKey", "optionId", "id", "key"]);
                  option.summary = alias(option, ["summary", "description", "label", "text"]);
                  option.expectedCost = alias(option, ["expectedCost", "cost", "risk"]);
                  option.expectedPayoff = alias(option, ["expectedPayoff", "payoff", "benefit"]);
                  return option;
                });
              }
              return decision;
            })
          : card.actorDecisions;
        if (card.keyEventRealization) {
          const realization = { ...record(card.keyEventRealization) };
          realization.functionKeys = stringArray(alias(realization, ["functionKeys", "sceneFunctions", "functions"]));
          realization.participantIds = stringArray(alias(realization, ["participantIds", "actorIds"]));
          realization.inputTrackKeys = stringArray(alias(realization, ["inputTrackKeys", "inputTracks"]));
          realization.outputTrackKeys = stringArray(alias(realization, ["outputTrackKeys", "outputTracks"]));
          realization.causalEventKeys = stringArray(alias(realization, ["causalEventKeys", "causalEvents", "eventKeys"]));
          realization.targetDeltaIds = stringArray(alias(realization, ["targetDeltaIds", "targetDeltas", "deltaIds"]));
          card.keyEventRealization = realization;
        }
        card.timeFlowMode = enumValue(card.timeFlowMode);
        const timeFlowAliases: Record<string, string> = {
          linear: "continuous_cluster",
          continuous: "continuous_cluster",
          continuous_flow: "continuous_cluster",
          cluster: "continuous_cluster",
          routine: "routine_skip",
          skip: "routine_skip",
          montage: "time_jump_montage",
          time_jump: "time_jump_montage",
          jump: "time_jump_montage",
        };
        card.timeFlowMode = typeof card.timeFlowMode === "string"
          ? (timeFlowAliases[card.timeFlowMode] ?? card.timeFlowMode)
          : card.timeFlowMode;
        const pacingRoleAliases: Record<string, string> = {
          escalating: "buildup",
          climax_buildup: "buildup",
          build_up: "buildup",
          rising: "buildup",
          turn: "buildup",
          turning_point: "buildup",
          twist: "buildup",
          revelation: "buildup",
          reveal: "buildup",
          discovery: "buildup",
          setup: "buildup",
          development: "buildup",
          climax: "climax_cluster",
          peak: "climax_cluster",
          finale: "climax_cluster",
          breather: "daily_breather",
          interlude: "daily_breather",
          cooldown: "daily_breather",
          resolution: "aftermath",
          denouement: "aftermath",
        };
        const rawPacingRole = enumValue(card.pacingRole);
        card.pacingRole = typeof rawPacingRole === "string"
          ? (pacingRoleAliases[rawPacingRole] ?? rawPacingRole)
          : rawPacingRole;
        const openingAliases: Record<string, string> = {
          action: "mid_action",
          dialogue: "dialogue_cut_in",
          aftermath: "aftermath_cut",
          slice_of_life: "slice_of_life_detail",
          daily: "slice_of_life_detail",
        };
        const endingAliases: Record<string, string> = {
          cliffhanger: "dramatic_hook",
          quiet: "quiet_cut",
          cutoff: "dialogue_cutoff",
          dialogue_cut: "dialogue_cutoff",
          unresolved: "unresolved_action",
        };
        const framingAliases: Record<string, string> = {
          straightforward: "straight",
          direct: "straight",
          clue: "half_revealed_clue",
          half_reveal: "half_revealed_clue",
          misdirection: "misdirection_framing",
        };
        const shockAliases: Record<string, string> = {
          loss: "loss_or_exit",
          death: "loss_or_exit",
          exit: "loss_or_exit",
          betray: "betrayal",
          break: "rupture",
          reversal: "major_reversal",
        };
        const aliasEnum = (value: unknown, aliases: Record<string, string>): unknown =>
          typeof value === "string" ? (aliases[value] ?? value) : value;
        card.openingMode = aliasEnum(enumValue(card.openingMode), openingAliases);
        card.endingMode = aliasEnum(enumValue(card.endingMode), endingAliases);
        card.narrativeFraming = aliasEnum(enumValue(card.narrativeFraming), framingAliases);
        card.shockType = aliasEnum(enumValue(card.shockType), shockAliases);
        if (card.povConfig) {
          const pov = { ...record(card.povConfig) };
          const rawPovMode = enumValue(pov.povMode);
          const povModeAliases: Record<string, string> = {
            single: "main_lead",
            solo: "main_lead",
            single_protagonist: "main_lead",
            protagonist: "main_lead",
            dual: "co_lead",
            ensemble: "co_lead",
            multiple: "co_lead",
            third_person: "co_lead",
            parallel: "parallel_cutaway",
            cutaway: "parallel_cutaway",
          };
          let povMode = typeof rawPovMode === "string"
            ? (povModeAliases[rawPovMode] ?? rawPovMode)
            : rawPovMode;
          if (
            povMode === "main_lead" &&
            rawPovMode === "single" &&
            options.protagonistEntityId &&
            typeof pov.povEntityId === "string" &&
            pov.povEntityId !== options.protagonistEntityId
          ) {
            povMode = "co_lead";
          }
          card.povConfig = { ...pov, povMode };
        }
        return card;
      })
    : payload.cards;
  const trackIdentity = new Map<string, { objectIds: Set<string>; facetKeys: Set<string> }>();
  const collectTrackIdentity = (delta: Record<string, unknown>): void => {
    const trackKey = typeof delta.trackKey === "string" ? delta.trackKey : "";
    const subjectId = typeof delta.subjectId === "string" ? delta.subjectId : "";
    const dimension = typeof delta.dimension === "string" ? delta.dimension : "";
    if (!trackKey || !subjectId || !dimension) return;
    const key = `${dimension}::${subjectId}::${trackKey}`;
    const group = trackIdentity.get(key) ?? {
      objectIds: new Set<string>(),
      facetKeys: new Set<string>(),
    };
    if (typeof delta.objectId === "string" && delta.objectId.trim()) {
      group.objectIds.add(delta.objectId.trim());
    }
    if (typeof delta.facetKey === "string" && delta.facetKey.trim()) {
      group.facetKeys.add(delta.facetKey.trim());
    }
    trackIdentity.set(key, group);
  };
  for (const card of previousCards) {
    for (const delta of card.plannedDeltas ?? []) {
      collectTrackIdentity(record(delta));
    }
  }
  if (Array.isArray(payload.cards)) {
    for (const card of payload.cards) {
      const deltas = record(card).plannedDeltas;
      if (!Array.isArray(deltas)) continue;
      for (const delta of deltas) {
        collectTrackIdentity(record(delta));
      }
    }
    for (const card of payload.cards) {
      const deltas = record(card).plannedDeltas;
      if (!Array.isArray(deltas)) continue;
      for (const rawDelta of deltas) {
        const delta = record(rawDelta);
        const trackKey = typeof delta.trackKey === "string" ? delta.trackKey : "";
        const subjectId = typeof delta.subjectId === "string" ? delta.subjectId : "";
        const dimension = typeof delta.dimension === "string" ? delta.dimension : "";
        if (!trackKey || !subjectId || !dimension) continue;
        const group = trackIdentity.get(`${dimension}::${subjectId}::${trackKey}`);
        if (!group) continue;
        if (
          (delta.objectId === undefined || delta.objectId === "") &&
          group.objectIds.size === 1
        ) {
          delta.objectId = Array.from(group.objectIds)[0];
        }
        if (
          (delta.facetKey === undefined || delta.facetKey === "") &&
          group.facetKeys.size === 1
        ) {
          delta.facetKey = Array.from(group.facetKeys)[0];
        }
      }
    }
  }
  return payload;
}

const outlineCardsValidator = compile(outlineChapterCardsOutputSchema);
const arcPlanValidator = compile(arcPlanOutputSchema);
const nextVolumeValidator = compile(nextVolumeBlueprintOutputSchema);

export function validateOutlineCardsOutput<T>(
  raw: unknown,
  previousCards: ChapterOutlineCard[] = [],
  options: { protagonistEntityId?: string } = {},
): SchemaValidationResult<T> {
  const normalized = normalizeOutlineCardsPayload(raw, previousCards, options);
  const res = outlineCardsValidator.validate(normalized);
  if (res.ok) {
    return { ok: true, value: res.value as T };
  }
  return { ok: false, errors: formatErrors(res.errors, 12, normalized) };
}

function normalizeArcDeltaEnums(rawDeltas: unknown): unknown {
  if (!Array.isArray(rawDeltas)) return rawDeltas;
  return rawDeltas.map((rawDelta) => {
    if (!rawDelta || typeof rawDelta !== "object" || Array.isArray(rawDelta)) {
      return rawDelta;
    }
    const delta = { ...(rawDelta as Record<string, unknown>) };
    const irr = enumValue(delta.irreversibility);
    if (irr === "reversible") {
      delta.irreversibility = "elastic";
    } else if (typeof irr === "string") {
      delta.irreversibility = irr;
    }
    if (
      (delta.toState === undefined || delta.toState === "") &&
      typeof delta.toStateKey === "string" &&
      delta.toStateKey.trim().length > 0
    ) {
      delta.toState = delta.toStateKey.trim();
    }
    return delta;
  });
}

function normalizeEntityTiers(rawEntities: unknown): unknown {
  if (!Array.isArray(rawEntities)) return rawEntities;
  const tierAliases: Record<string, string> = {
    antagonist: "major",
    lead: "protagonist",
    main: "major",
    secondary: "supporting",
  };
  return rawEntities.map((rawEnt) => {
    if (!rawEnt || typeof rawEnt !== "object" || Array.isArray(rawEnt)) {
      return rawEnt;
    }
    const ent = { ...(rawEnt as Record<string, unknown>) };
    const t = enumValue(ent.tier);
    if (typeof t === "string") {
      ent.tier = tierAliases[t] ?? t;
    }
    return ent;
  });
}

export function validateArcPlanOutput<T>(
  raw: unknown,
): SchemaValidationResult<T> {
  let normalized: unknown = raw;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const top = { ...(raw as Record<string, unknown>) };
    if (top.arcPlan && typeof top.arcPlan === "object" && !Array.isArray(top.arcPlan)) {
      const arc = { ...(top.arcPlan as Record<string, unknown>) };
      if (Array.isArray(arc.requiredDeltas)) {
        arc.requiredDeltas = normalizeArcDeltaEnums(arc.requiredDeltas);
      }
      const normEngine = normalizeConflictEngineToken(arc.conflictEngine);
      if (normEngine) arc.conflictEngine = normEngine;
      const normOutcome = normalizeArcOutcomeToken(arc.protagonistOutcome);
      if (normOutcome) arc.protagonistOutcome = normOutcome;
      top.arcPlan = arc;
    }
    if (Array.isArray(top.newEntities)) {
      top.newEntities = normalizeEntityTiers(top.newEntities);
    }
    normalized = top;
  }
  const res = arcPlanValidator.validate(normalized);
  if (res.ok) {
    return { ok: true, value: res.value as T };
  }
  return { ok: false, errors: formatErrors(res.errors, 12, normalized) };
}

export function validateNextVolumeOutput<T>(
  raw: unknown,
): SchemaValidationResult<T> {
  // Pure morphological container unwrap: if the model placed top-level-only sibling keys
  // (arcPlans / newStageCatalog / newEntities / newForeshadowing / awakenedVaultIds / volumeSkillIds)
  // inside `volumePlan`, hoist them back to the top-level object without fabricating any content.
  let normalized: unknown = raw;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const top = { ...(raw as Record<string, unknown>) };
    if (
      top.volumePlan &&
      typeof top.volumePlan === "object" &&
      !Array.isArray(top.volumePlan)
    ) {
      const vp = { ...(top.volumePlan as Record<string, unknown>) };
      const siblingKeys = [
        "arcPlans",
        "newStageCatalog",
        "newEntities",
        "newForeshadowing",
        "awakenedVaultIds",
        "volumeSkillIds",
      ];
      for (const k of siblingKeys) {
        if (top[k] === undefined && vp[k] !== undefined) {
          top[k] = vp[k];
          delete vp[k];
        }
      }
      if (Array.isArray(vp.milestoneDeltas)) {
        vp.milestoneDeltas = normalizeArcDeltaEnums(vp.milestoneDeltas);
      }
      const normPrimary = normalizeConflictEngineToken(vp.primaryConflictEngine);
      if (normPrimary) vp.primaryConflictEngine = normPrimary;
      top.volumePlan = vp;
    }
    if (Array.isArray(top.arcPlans)) {
      top.arcPlans = top.arcPlans.map((rawArc) => {
        if (!rawArc || typeof rawArc !== "object" || Array.isArray(rawArc)) {
          return rawArc;
        }
        const arc = { ...(rawArc as Record<string, unknown>) };
        if (Array.isArray(arc.requiredDeltas)) {
          arc.requiredDeltas = normalizeArcDeltaEnums(arc.requiredDeltas);
        }
        const normEngine = normalizeConflictEngineToken(arc.conflictEngine);
        if (normEngine) arc.conflictEngine = normEngine;
        const normOutcome = normalizeArcOutcomeToken(arc.protagonistOutcome);
        if (normOutcome) arc.protagonistOutcome = normOutcome;
        return arc;
      });
    }
    if (Array.isArray(top.newEntities)) {
      top.newEntities = normalizeEntityTiers(top.newEntities);
    }
    normalized = top;
  }
  const res = nextVolumeValidator.validate(normalized);
  if (res.ok) {
    return { ok: true, value: res.value as T };
  }
  return { ok: false, errors: formatErrors(res.errors, 12, normalized) };
}
