import type {
  AuthorProfile,
  ChapterOutlineCard,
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
  return cards.map((card) => {
    if (
      card.povConfig?.povEntityId === protagonistEntityId &&
      card.povConfig.povMode === "main_lead"
    ) {
      return card;
    }
    return {
      ...card,
      povConfig: {
        povEntityId: protagonistEntityId,
        povMode: "main_lead",
        reason: card.povConfig?.reason,
      },
    };
  });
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
