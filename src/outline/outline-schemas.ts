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

function formatErrors(errors: ValidationError[], maxItems = 12): string[] {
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
    if (hint && (e.keyword === "const" || e.keyword === "anyOf" || e.keyword === "enum")) {
      out.push(`${loc}: 非法枚举值，必须是 [${hint}] 之一`);
    } else if (leaf === "intensity") {
      out.push(`${loc}: 情绪强度 intensity 必须是 1..5 之间的整数（禁止填 0 或 >=6）`);
    } else {
      out.push(`${loc}: ${e.message} (${e.keyword})`);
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
    fromState: str({ minLength: 1 }),
    toState: str({ minLength: 1 }),
    irreversibility: deltaIrreversibilitySchema,
    costOrTrigger: str({ minLength: 1 }),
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

export const arcPlanOutputSchema = obj(
  {
    arcPlan: obj(
      {
        arcId: opt(str()),
        volumeNumber: int({ minimum: 1 }),
        title: str({ minLength: 1 }),
        chapterRange: arr(int({ minimum: 1 }), { minItems: 2, maxItems: 2 }),
        coreProblem: str({ minLength: 1 }),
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
          expectedPayoffForeshadowingIds: arr(str()),
          expectedPlantForeshadowingTitles: arr(str()),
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

const outlineCardsValidator = compile(outlineChapterCardsOutputSchema);
const arcPlanValidator = compile(arcPlanOutputSchema);
const nextVolumeValidator = compile(nextVolumeBlueprintOutputSchema);

export function validateOutlineCardsOutput<T>(
  raw: unknown,
): SchemaValidationResult<T> {
  const res = outlineCardsValidator.validate(raw);
  if (res.ok) {
    return { ok: true, value: res.value as T };
  }
  return { ok: false, errors: formatErrors(res.errors) };
}

export function validateArcPlanOutput<T>(
  raw: unknown,
): SchemaValidationResult<T> {
  const res = arcPlanValidator.validate(raw);
  if (res.ok) {
    return { ok: true, value: res.value as T };
  }
  return { ok: false, errors: formatErrors(res.errors) };
}

export function validateNextVolumeOutput<T>(
  raw: unknown,
): SchemaValidationResult<T> {
  const res = nextVolumeValidator.validate(raw);
  if (res.ok) {
    return { ok: true, value: res.value as T };
  }
  return { ok: false, errors: formatErrors(res.errors) };
}
