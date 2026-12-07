import type {
  ArcPlan,
  AuthorProfile,
  ChapterOutlineCard,
  DryRunViolation,
  EntityRecord,
  NarrativeFocus,
  StageLocationSpec,
} from "../domain/index.js";

export function normalizeNarrativeFocus(
  cards: ChapterOutlineCard[],
  focus: NarrativeFocus | undefined,
  protagonistEntityId: string | undefined,
): ChapterOutlineCard[] {
  if (focus !== "single_protagonist" || !protagonistEntityId) return cards;
  return cards.map((card) => ({
    ...card,
    povConfig: {
      povEntityId: protagonistEntityId,
      povMode: "main_lead",
      reason: "单主角主视角（由叙事焦点门禁统一）",
    },
  }));
}

export function buildSpatialGateOptions(input: {
  characterCards?: AuthorProfile["characterCards"];
  existingEntities: EntityRecord[];
  seedEntities?: EntityRecord[];
  stageCatalog?: StageLocationSpec[];
  activeStages?: StageLocationSpec[];
  previousCard?: ChapterOutlineCard;
}): {
  stageZoneMap?: Map<string, string>;
  protagonistEntityId?: string;
  initialProtagonistZone?: string;
} {
  const stageZoneMap = new Map<string, string>();
  for (const stage of [
    ...(input.stageCatalog ?? []),
    ...(input.activeStages ?? []),
  ]) {
    if (stage.entityId && stage.zoneGroup?.trim()) {
      stageZoneMap.set(stage.entityId, stage.zoneGroup.trim().toLowerCase());
    }
  }

  const protagonistEntityId =
    (input.characterCards ?? []).find((card) => card.roleType === "protagonist")
      ?.entityId ??
    input.existingEntities.find((entity) => entity.tier === "protagonist")?.id ??
    input.seedEntities?.find((entity) => entity.tier === "protagonist")?.id;
  const initialProtagonistZone = input.previousCard?.stageId
    ? stageZoneMap.get(input.previousCard.stageId)
    : undefined;

  return {
    ...(stageZoneMap.size > 0 ? { stageZoneMap } : {}),
    ...(protagonistEntityId ? { protagonistEntityId } : {}),
    ...(initialProtagonistZone ? { initialProtagonistZone } : {}),
  };
}


export function selectTargetedRepairArcs(input: {
  targetArcs: ArcPlan[];
  previousCards: ChapterOutlineCard[];
  repairViolations?: DryRunViolation[];
}): { arcs: ArcPlan[]; skipDeltaIds: Set<string> } {
  if (input.previousCards.length === 0 || !input.repairViolations?.length) {
    return { arcs: input.targetArcs, skipDeltaIds: new Set() };
  }
  const repairChapters = new Set(
    input.repairViolations
      .map((violation) => violation.chapterNumber)
      .filter((chapter): chapter is number => typeof chapter === "number"),
  );
  const arcIds = new Set(
    input.repairViolations
      .filter((violation) => violation.chapterNumber === undefined)
      .map((violation) => violation.arcId)
      .filter(Boolean),
  );
  if (repairChapters.size === 0 && arcIds.size === 0) {
    return { arcs: input.targetArcs, skipDeltaIds: new Set() };
  }
  const skipDeltaIds = new Set(
    input.previousCards
      .filter((card) => !repairChapters.has(card.chapterNumber) && !arcIds.has(card.arcId))
      .flatMap((card) => (card.plannedDeltas ?? []).map((delta) => delta.id)),
  );
  const arcs: ArcPlan[] = [];
  for (const arc of input.targetArcs) {
    const chapters = new Set(
      arcIds.has(arc.arcId)
        ? Array.from(
            { length: arc.chapterRange[1] - arc.chapterRange[0] + 1 },
            (_, index) => arc.chapterRange[0] + index,
          )
        : input.previousCards
            .filter((card) => repairChapters.has(card.chapterNumber))
            .map((card) => card.chapterNumber)
            .filter((chapter) => chapter >= arc.chapterRange[0] && chapter <= arc.chapterRange[1]),
    );
    const ordered = Array.from(chapters).sort((left, right) => left - right);
    for (let index = 0; index < ordered.length; index++) {
      const start = ordered[index]!;
      let end = start;
      while (ordered[index + 1] === end + 1) {
        end += 1;
        index += 1;
      }
      arcs.push({
        ...arc,
        chapterRange: [start, end],
        emotionCurve: (arc.emotionCurve ?? []).filter(
          (emotion) =>
            emotion.chapterNumber === undefined ||
            (emotion.chapterNumber >= start && emotion.chapterNumber <= end),
        ),
      });
    }
  }
  return { arcs, skipDeltaIds };
}

export function mergeRepairedChapterCards(
  previousCards: ChapterOutlineCard[],
  generatedCards: ChapterOutlineCard[],
): ChapterOutlineCard[] {
  if (previousCards.length === 0) return generatedCards;
  const byChapter = new Map(previousCards.map((card) => [card.chapterNumber, card] as const));
  for (const card of generatedCards) {
    const previous = byChapter.get(card.chapterNumber);
    byChapter.set(
      card.chapterNumber,
      previous ? { ...previous, ...card } : card,
    );
  }
  return Array.from(byChapter.values()).sort((left, right) => left.chapterNumber - right.chapterNumber);
}
