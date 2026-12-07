import type { ChapterOutlineCard } from "../domain/index.js";

export function normalizeCharacterSimRequirements(
  cards: ChapterOutlineCard[],
): ChapterOutlineCard[] {
  return cards.map((card) => {
    if (card.requiresCharacterSim) return card;
    const hasIrreversibleCommitment = (card.plannedDeltas ?? []).some(
      (delta) => delta.irreversibility === "irreversible",
    );
    const highIntensityTurn =
      (card.emotionTarget?.intensity ?? 0) >= 4 && hasIrreversibleCommitment;
    const majorShock = card.shockType !== undefined && card.shockType !== "none";
    const keyEvent = Boolean(card.keyEventKey);
    if (!highIntensityTurn && !majorShock && !keyEvent) {
      return card;
    }
    return { ...card, requiresCharacterSim: true };
  });
}
