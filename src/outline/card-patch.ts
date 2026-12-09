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
  type ValidationError,
} from "@earendil-works/pi-schema";
import type {
  ChapterOutlineCard,
  RevealProgressUpdate,
  StateDeltaSpec,
} from "../domain/index.js";

export const PATCHABLE_SCALAR_FIELDS = new Set<string>([
  "workingTitle",
  "stageId",
  "dramaticFocusZone",
  "participantIds",
  "focusCastIds",
  "ambientCast",
  "conflictType",
  "summary",
  "hookType",
  "timeFlowMode",
  "targetStoryTime",
  "pacingRole",
  "openingMode",
  "endingMode",
  "povConfig",
  "emotionTarget",
  "narrativeFraming",
  "surfacePresentation",
  "underlyingTruth",
  "setpieceKey",
  "revealTopicKey",
  "keyEventKey",
  "keyEventBeatNote",
  "shockType",
  "requiresCharacterSim",
  "signatureActionTags",
  "motifLabelsUsed",
  "obligationIds",
  "obligationResolutionNotes",
]);

export const CLEARABLE_OPTIONAL_FIELDS = new Set<string>([
  "dramaticFocusZone",
  "surfacePresentation",
  "underlyingTruth",
  "setpieceKey",
  "revealTopicKey",
  "keyEventKey",
  "keyEventBeatNote",
  "shockType",
]);

export interface ChapterCardPatchItem {
  chapterNumber: number;
  setFields?: Partial<
    Pick<
      ChapterOutlineCard,
      | "workingTitle"
      | "stageId"
      | "dramaticFocusZone"
      | "participantIds"
      | "focusCastIds"
      | "ambientCast"
      | "conflictType"
      | "summary"
      | "hookType"
      | "timeFlowMode"
      | "targetStoryTime"
      | "pacingRole"
      | "openingMode"
      | "endingMode"
      | "povConfig"
      | "emotionTarget"
      | "narrativeFraming"
      | "surfacePresentation"
      | "underlyingTruth"
      | "setpieceKey"
      | "revealTopicKey"
      | "keyEventKey"
      | "keyEventBeatNote"
      | "shockType"
      | "requiresCharacterSim"
      | "signatureActionTags"
      | "motifLabelsUsed"
      | "obligationIds"
      | "obligationResolutionNotes"
    >
  >;
  clearFields?: string[];
  upsertDeltas?: StateDeltaSpec[];
  removeDeltaIds?: string[];
  upsertRevealUpdates?: RevealProgressUpdate[];
  removeRevealTopicKeys?: string[];
}

export interface OutlineCardPatchPayload {
  patches: ChapterCardPatchItem[];
}

const patchDeltaSchema = obj(
  {
    id: str({ minLength: 1 }),
    dimension: union([
      lit("relationship"),
      lit("knowledge"),
      lit("belief"),
      lit("location"),
      lit("possession"),
      lit("standing"),
      lit("vitality"),
      lit("facet"),
    ]),
    facetKey: opt(str()),
    subjectId: str({ minLength: 1 }),
    objectId: opt(str()),
    fromState: opt(str()),
    toState: str({ minLength: 1 }),
    irreversibility: union([
      lit("irreversible"),
      lit("elastic"),
      lit("info_shift"),
    ]),
    costOrTrigger: str({ minLength: 1 }),
    trackKey: opt(str()),
    fromStateKey: opt(str()),
    toStateKey: opt(str()),
    source: opt(str()),
    fulfillsMilestoneIds: opt(arr(str({ minLength: 1 }))),
  },
  { open: true },
);

const patchRevealSchema = obj(
  {
    topicKey: str({ minLength: 1 }),
    readerStageAfter: opt(
      union([
        lit("seeded"),
        lit("noticed"),
        lit("interpreted"),
        lit("confirmed"),
        lit("acted_upon"),
        lit("metabolized"),
      ]),
    ),
  },
  { open: true },
);

const patchSetFieldsSchema = obj(
  {
    workingTitle: opt(str({ minLength: 1 })),
    stageId: opt(str({ minLength: 1 })),
    dramaticFocusZone: opt(str()),
    participantIds: opt(arr(str({ minLength: 1 }), { minItems: 1 })),
    focusCastIds: opt(arr(str({ minLength: 1 }))),
    ambientCast: opt(arr(str())),
    conflictType: opt(str({ minLength: 1 })),
    summary: opt(str({ minLength: 1 })),
    hookType: opt(str({ minLength: 1 })),
    timeFlowMode: opt(
      union([
        lit("continuous_cluster"),
        lit("routine_skip"),
        lit("time_jump_montage"),
      ]),
    ),
    targetStoryTime: opt(
      obj(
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
      ),
    ),
    pacingRole: opt(
      union([
        lit("daily_breather"),
        lit("buildup"),
        lit("climax_cluster"),
        lit("aftermath"),
      ]),
    ),
    openingMode: opt(
      union([
        lit("mid_action"),
        lit("dialogue_cut_in"),
        lit("aftermath_cut"),
        lit("slice_of_life_detail"),
      ]),
    ),
    endingMode: opt(
      union([
        lit("quiet_cut"),
        lit("dialogue_cutoff"),
        lit("unresolved_action"),
        lit("dramatic_hook"),
      ]),
    ),
    povConfig: opt(
      obj(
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
      ),
    ),
    emotionTarget: opt(
      obj(
        {
          chapterNumber: opt(int({ minimum: 1 })),
          primaryEmotion: str({ minLength: 1 }),
          intensity: int({ minimum: 1, maximum: 5 }),
          readerPayoff: str({ minLength: 1 }),
        },
        { open: true },
      ),
    ),
    narrativeFraming: opt(
      union([
        lit("straight"),
        lit("half_revealed_clue"),
        lit("misdirection_framing"),
      ]),
    ),
    surfacePresentation: opt(str()),
    underlyingTruth: opt(str()),
    setpieceKey: opt(str()),
    revealTopicKey: opt(str()),
    keyEventKey: opt(str()),
    keyEventBeatNote: opt(str()),
    shockType: opt(
      union([
        lit("none"),
        lit("loss_or_exit"),
        lit("betrayal"),
        lit("rupture"),
        lit("major_reversal"),
      ]),
    ),
    requiresCharacterSim: opt(bool()),
    signatureActionTags: opt(arr(str())),
    motifLabelsUsed: opt(arr(str())),
    obligationIds: opt(arr(str())),
    obligationResolutionNotes: opt(arr(str())),
  },
  { open: true },
);

const chapterCardPatchItemSchema = obj(
  {
    chapterNumber: int({ minimum: 1 }),
    setFields: opt(patchSetFieldsSchema),
    clearFields: opt(arr(str({ minLength: 1 }))),
    upsertDeltas: opt(arr(patchDeltaSchema)),
    removeDeltaIds: opt(arr(str({ minLength: 1 }))),
    upsertRevealUpdates: opt(arr(patchRevealSchema)),
    removeRevealTopicKeys: opt(arr(str({ minLength: 1 }))),
  },
  { open: true },
);

export const outlineCardPatchOutputSchema = obj(
  {
    patches: arr(chapterCardPatchItemSchema, { minItems: 1 }),
  },
  { open: true },
);

const patchValidator = compile(outlineCardPatchOutputSchema);

function normalizeEnumToken(value: unknown): unknown {
  return typeof value === "string"
    ? value.trim().toLowerCase().replace(/[\s-]+/g, "_")
    : value;
}

function normalizePatchPayload(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const objRaw = { ...(raw as Record<string, unknown>) };
  if (Array.isArray(objRaw.patches)) {
    objRaw.patches = objRaw.patches.map((rawPatch) => {
      if (!rawPatch || typeof rawPatch !== "object") return rawPatch;
      const patch = { ...(rawPatch as Record<string, unknown>) };
      if (typeof patch.chapterNumber === "string" && /^\d+$/.test(patch.chapterNumber.trim())) {
        patch.chapterNumber = Number(patch.chapterNumber.trim());
      }
      if (patch.setFields && typeof patch.setFields === "object") {
        const sf = { ...(patch.setFields as Record<string, unknown>) };
        if (sf.timeFlowMode !== undefined) sf.timeFlowMode = normalizeEnumToken(sf.timeFlowMode);
        if (sf.pacingRole !== undefined) sf.pacingRole = normalizeEnumToken(sf.pacingRole);
        if (sf.openingMode !== undefined) sf.openingMode = normalizeEnumToken(sf.openingMode);
        if (sf.endingMode !== undefined) sf.endingMode = normalizeEnumToken(sf.endingMode);
        if (sf.narrativeFraming !== undefined) sf.narrativeFraming = normalizeEnumToken(sf.narrativeFraming);
        if (sf.shockType !== undefined) sf.shockType = normalizeEnumToken(sf.shockType);
        if (sf.povConfig && typeof sf.povConfig === "object") {
          const pov = { ...(sf.povConfig as Record<string, unknown>) };
          if (pov.povMode !== undefined) pov.povMode = normalizeEnumToken(pov.povMode);
          sf.povConfig = pov;
        }
        patch.setFields = sf;
      }
      if (Array.isArray(patch.upsertDeltas)) {
        patch.upsertDeltas = patch.upsertDeltas.map((rawDelta) => {
          if (!rawDelta || typeof rawDelta !== "object") return rawDelta;
          const d = { ...(rawDelta as Record<string, unknown>) };
          if (d.dimension !== undefined) d.dimension = normalizeEnumToken(d.dimension);
          if (d.irreversibility !== undefined) d.irreversibility = normalizeEnumToken(d.irreversibility);
          if (d.toStateKey !== undefined) d.toStateKey = normalizeEnumToken(d.toStateKey);
          if (d.fromStateKey !== undefined) d.fromStateKey = normalizeEnumToken(d.fromStateKey);
          if (typeof d.facetKey === "string" && d.facetKey.trim().toLowerCase() === String(d.dimension)) {
            delete d.facetKey;
          }
          return d;
        });
      }
      if (Array.isArray(patch.upsertRevealUpdates)) {
        patch.upsertRevealUpdates = patch.upsertRevealUpdates.map((rawRev) => {
          if (!rawRev || typeof rawRev !== "object") return rawRev;
          const r = { ...(rawRev as Record<string, unknown>) };
          if (r.readerStageAfter !== undefined) r.readerStageAfter = normalizeEnumToken(r.readerStageAfter);
          return r;
        });
      }
      return patch;
    });
  }
  return objRaw;
}

export function validateOutlineCardPatchOutput(
  raw: unknown,
): { ok: true; value: OutlineCardPatchPayload } | { ok: false; errors: string[] } {
  const normalized = normalizePatchPayload(raw);
  const res = patchValidator.validate(normalized);
  if (res.ok) {
    return { ok: true, value: res.value as OutlineCardPatchPayload };
  }
  return {
    ok: false,
    errors: res.errors
      .slice(0, 12)
      .map((e: ValidationError) => `${e.path || "/"}: ${e.message} (${e.keyword})`),
  };
}

/**
 * Pure field-level patch applier. Leaves untouched chapters byte-for-byte intact
 * and guarantees explicit deletions (clearFields / removeDeltaIds / removeRevealTopicKeys)
 * are never resurrected by shallow merges.
 */
export function applyChapterCardPatches(
  cards: ChapterOutlineCard[],
  patches: ChapterCardPatchItem[],
): {
  cards: ChapterOutlineCard[];
  appliedChapters: number[];
  ignoredChapters: number[];
} {
  const nextCards = structuredClone(cards);
  const byChapter = new Map(
    nextCards.map((card) => [card.chapterNumber, card] as const),
  );
  const appliedChapters: number[] = [];
  const ignoredChapters: number[] = [];

  for (const patch of patches) {
    const target = byChapter.get(patch.chapterNumber);
    if (!target) {
      ignoredChapters.push(patch.chapterNumber);
      continue;
    }

    if (patch.setFields) {
      const targetRec = target as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(patch.setFields)) {
        if (!PATCHABLE_SCALAR_FIELDS.has(key) || value === undefined) continue;
        targetRec[key] = structuredClone(value);
      }
    }

    if (patch.clearFields?.length) {
      const targetRec = target as unknown as Record<string, unknown>;
      for (const field of patch.clearFields) {
        if (!CLEARABLE_OPTIONAL_FIELDS.has(field)) continue;
        delete targetRec[field];
      }
    }

    if (patch.removeDeltaIds?.length) {
      const removeSet = new Set(patch.removeDeltaIds);
      target.plannedDeltas = (target.plannedDeltas ?? []).filter(
        (delta) => !removeSet.has(delta.id),
      );
    }

    if (patch.upsertDeltas?.length) {
      const existing = [...(target.plannedDeltas ?? [])];
      for (const rawIncoming of patch.upsertDeltas) {
        const incoming: StateDeltaSpec = {
          ...rawIncoming,
          fromState: rawIncoming.fromState ?? "",
        };
        const idx = existing.findIndex((d) => d.id === incoming.id);
        if (idx >= 0 && incoming.id !== "NEW_LOCAL") {
          existing[idx] = {
            ...existing[idx]!,
            ...incoming,
          };
        } else {
          existing.push(incoming);
        }
      }
      target.plannedDeltas = existing;
    }

    if (patch.removeRevealTopicKeys?.length) {
      const removeSet = new Set(patch.removeRevealTopicKeys);
      target.revealUpdates = (target.revealUpdates ?? []).filter(
        (update) => !removeSet.has(update.topicKey),
      );
      if (target.revealUpdates.length === 0) {
        delete target.revealUpdates;
      }
      if (target.revealTopicKey && removeSet.has(target.revealTopicKey)) {
        delete target.revealTopicKey;
      }
    }

    if (patch.upsertRevealUpdates?.length) {
      const existing = [...(target.revealUpdates ?? [])];
      for (const incoming of patch.upsertRevealUpdates) {
        const idx = existing.findIndex((u) => u.topicKey === incoming.topicKey);
        if (idx >= 0) {
          existing[idx] = {
            ...existing[idx]!,
            ...incoming,
          };
        } else {
          existing.push(structuredClone(incoming));
        }
      }
      target.revealUpdates = existing;
      if (!target.revealTopicKey && existing[0]?.topicKey) {
        target.revealTopicKey = existing[0].topicKey;
      }
    }

    appliedChapters.push(patch.chapterNumber);
  }

  return {
    cards: nextCards.sort((a, b) => a.chapterNumber - b.chapterNumber),
    appliedChapters: Array.from(new Set(appliedChapters)),
    ignoredChapters: Array.from(new Set(ignoredChapters)),
  };
}
