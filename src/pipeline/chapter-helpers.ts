import type {
  ChapterBrief,
  ChapterOutlineCard,
  ChapterRunRecord,
} from "../domain/index.js";
import type { MemoryService } from "../memory/index.js";
import {
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  type NovelSqliteStore,
} from "../storage/index.js";

/**
 * Stateless/store-backed helper utilities for ChapterStateMachine:
 * entity reference normalization, deceased hard-guards, future outline pruning,
 * and O(1) volume-scoped Extractor entity roster assembly.
 */
export class ChapterPipelineHelpers {
  constructor(
    private readonly store: NovelSqliteStore,
    private readonly memory: MemoryService,
  ) {}

  /**
   * Vitality & type hard-guard on Director-produced ChapterBrief:
   * strips non-character entities and any deceased characters from active scene participants/POV.
   */
  sanitizeBriefParticipants(brief: ChapterBrief): void {
    for (const scene of brief.beats.scenes) {
      scene.participantIds = scene.participantIds.filter((pid) => {
        const existing = this.store.getEntityById(pid);
        const inferredType = inferCanonicalEntityType(
          pid,
          existing?.canonicalName ?? pid,
          existing?.type,
        );
        return inferredType === "character" && existing?.lifecycle !== "deceased";
      });
      if (scene.focusCastIds) {
        scene.focusCastIds = scene.focusCastIds.filter((pid) => {
          const existing = this.store.getEntityById(pid);
          const inferredType = inferCanonicalEntityType(
            pid,
            existing?.canonicalName ?? pid,
            existing?.type,
          );
          return inferredType === "character" && existing?.lifecycle !== "deceased";
        });
      }
    }
    if (brief.povConfig?.povEntityId) {
      const povEnt = this.store.getEntityById(brief.povConfig.povEntityId);
      if (povEnt?.lifecycle === "deceased") {
        const fallbackPov =
          brief.beats.scenes[0]?.focusCastIds?.[0] ??
          brief.beats.scenes[0]?.participantIds?.[0];
        if (fallbackPov) {
          brief.povConfig.povEntityId = fallbackPov;
        }
      }
    }
  }

  /**
   * Post-commit hook: prunes newly deceased/eliminated characters from future pre-planned outline cards
   * so later chapters never schedule already-eliminated characters as living actors.
   */
  pruneDeceasedFromFutureOutlineCards(
    chapterNumber: number,
    proposal: NonNullable<ChapterRunRecord["memoryProposal"]>,
  ): void {
    const newlyDeadIds = new Set<string>();
    for (const lc of proposal.lifecycleUpdates ?? []) {
      if (lc.lifecycle === "deceased") newlyDeadIds.add(lc.entityId);
    }
    for (const ft of proposal.factTransitions ?? []) {
      if (
        ft.predicate === "exists_status" &&
        ft.action === "upsert_and_close_previous" &&
        (ft.value === "dead" || ft.value === "eliminated")
      ) {
        newlyDeadIds.add(ft.subjectId);
      }
    }
    if (newlyDeadIds.size === 0) return;

    const futureCards = this.store
      .getOutlineChapterCards()
      .filter((c) => c.chapterNumber > chapterNumber);
    const mutatedCards: ChapterOutlineCard[] = [];
    for (const card of futureCards) {
      const hits = Array.from(newlyDeadIds).filter(
        (id) =>
          card.participantIds.includes(id) ||
          (card.focusCastIds ?? []).includes(id) ||
          card.povConfig?.povEntityId === id,
      );
      if (hits.length === 0) continue;
      const hitNames = hits
        .map((id) => this.store.getEntityById(id)?.canonicalName ?? id)
        .join("、");
      mutatedCards.push({
        ...card,
        participantIds: card.participantIds.filter((id) => !newlyDeadIds.has(id)),
        ...(card.focusCastIds
          ? {
              focusCastIds: card.focusCastIds.filter((id) => !newlyDeadIds.has(id)),
            }
          : {}),
        ...(card.povConfig && newlyDeadIds.has(card.povConfig.povEntityId)
          ? {
              povConfig: {
                ...card.povConfig,
                povEntityId:
                  card.participantIds.find((id) => !newlyDeadIds.has(id)) ??
                  card.povConfig.povEntityId,
              },
            }
          : {}),
        summary: `${card.summary} [注意：${hitNames}已于Ch.${chapterNumber}退场，严禁复活参战]`,
      });
    }
    if (mutatedCards.length > 0) {
      this.store.upsertOutlineChapterCards(mutatedCards, chapterNumber);
    }
  }

  normalizeProposalEntityReferences(
    proposal: NonNullable<ChapterRunRecord["memoryProposal"]>,
    brief?: ChapterRunRecord["brief"],
    chapterNumber = 1,
  ): void {
    // 1. Normalize entity types and drop disposable paper receipts
    proposal.newEntities = proposal.newEntities
      .map((e) => ({
        ...e,
        type: inferCanonicalEntityType(e.id, e.canonicalName, e.type),
      }))
      .filter((e) => !isDisposablePaperArtifactName(e.id, e.canonicalName));

    const newIds = new Set(proposal.newEntities.map((e) => e.id));

    // 2. Ensure any stage location used in brief or exitAnchor is registered as a location entity
    const stageCatalog = this.memory.getAuthorProfile()?.stageCatalog ?? [];
    const candidateLocIds = new Set<string>(
      [
        brief?.stageId,
        brief?.activeStageMap?.currentLocationId,
        proposal.exitAnchor.locationId,
        ...(brief?.beats.scenes.map((s) => s.locationId) ?? []),
      ].filter((id): id is string => Boolean(id && id.trim())),
    );
    for (const locId of candidateLocIds) {
      if (newIds.has(locId) || this.store.getEntityById(locId)) continue;
      const catalogStage = stageCatalog.find((s) => s.entityId === locId);
      const locName =
        catalogStage?.name ??
        (locId === brief?.activeStageMap?.currentLocationId
          ? brief.activeStageMap.locationName || locId
          : locId);
      proposal.newEntities.push({
        id: locId,
        type: "location",
        canonicalName: locName,
        aliases: [],
        tier: "supporting",
        lifecycle: "active",
        firstSeenChapter: chapterNumber,
        lastSeenChapter: chapterNumber,
        briefCard: catalogStage
          ? `${catalogStage.name}（${catalogStage.category}）：${catalogStage.sensoryDetails.join("、")}`
          : `故事舞台场景：${locName}`,
      });
      newIds.add(locId);
    }

    const resolveId = (rawIdOrName: string | undefined): string | undefined => {
      if (!rawIdOrName) return undefined;
      if (newIds.has(rawIdOrName)) return rawIdOrName;
      const found = this.store.findEntityByIdOrName(rawIdOrName);
      return found ? found.id : rawIdOrName;
    };

    const facetsByKey = new Map(
      this.store.getFacetRegistry().map((f) => [f.facetKey, f]),
    );

    proposal.factTransitions = proposal.factTransitions
      .map((ft) => {
        const subjectId = resolveId(ft.subjectId) ?? ft.subjectId;
        const predicate = normalizeCanonicalPredicate(
          ft.predicate,
          facetsByKey,
        );
        let objectEntityId = resolveId(ft.objectEntityId);
        if (
          predicate.startsWith("custom_facet:") &&
          objectEntityId === subjectId
        ) {
          objectEntityId = undefined;
        }
        if (
          predicate === "located_at" &&
          !objectEntityId &&
          proposal.exitAnchor.locationId
        ) {
          objectEntityId = resolveId(proposal.exitAnchor.locationId);
        }
        let value = ft.value;
        if (predicate.startsWith("custom_facet:")) {
          const fk = predicate.slice("custom_facet:".length);
          const def = facetsByKey.get(fk);
          if (
            def?.valueType === "number_range" &&
            typeof value === "string" &&
            value.trim() !== "" &&
            !Number.isNaN(Number(value))
          ) {
            value = Number(value);
          }
        }
        return {
          ...ft,
          subjectId,
          predicate,
          objectEntityId,
          value,
        };
      })
      .filter((ft) => {
        // Filter out references to unregistered ad-hoc background props that aren't in entities or newEntities
        const subjExists =
          newIds.has(ft.subjectId) ||
          this.store.getEntityById(ft.subjectId) !== undefined;
        if (!subjExists) return false;
        if (ft.objectEntityId) {
          const objExists =
            newIds.has(ft.objectEntityId) ||
            this.store.getEntityById(ft.objectEntityId) !== undefined;
          if (!objExists) {
            ft.objectEntityId = undefined;
          }
        }
        return true;
      });

    for (const note of proposal.wikiNotes) {
      note.entityId = resolveId(note.entityId) ?? note.entityId;
    }
  }


  summarizeParticipatingEntities(
    ids: string[],
    asOfChapter: number,
  ): string {
    const unique = Array.from(new Set(ids));
    const lines: string[] = [];
    const resolveName = (eid: string): string =>
      this.store.getEntityById(eid)?.canonicalName ?? eid;

    for (const id of unique) {
      const view = this.memory.getEntityView(id, asOfChapter);
      if (!view) continue;
      const affiliationParts: string[] = [];
      const speciesOrRoleParts: string[] = [];
      for (const f of view.activeFacts) {
        if (f.predicate === "belongs_to" || f.predicate === "part_of") {
          const targetLabel = f.objectEntityId
            ? resolveName(f.objectEntityId)
            : typeof f.value === "string"
              ? f.value
              : JSON.stringify(f.value);
          if (targetLabel) affiliationParts.push(`${f.predicate}->${targetLabel}`);
        }
        if (
          f.predicate.startsWith("custom_facet:") &&
          f.value &&
          typeof f.value === "object" &&
          !Array.isArray(f.value)
        ) {
          const obj = f.value as Record<string, unknown>;
          for (const key of ["species", "speciesTraits", "sect", "factionRole", "seatTier"]) {
            const val = obj[key];
            if (typeof val === "string" && val.trim()) {
              speciesOrRoleParts.push(`${key}=${val.trim().slice(0, 40)}`);
            }
          }
        }
      }
      const genderTag =
        view.entity.gender === "male"
          ? "[男]"
          : view.entity.gender === "female"
            ? "[女]"
            : "";
      const facts = view.activeFacts
        .map((f) =>
          f.objectEntityId && f.objectEntityId !== view.entity.id
            ? `${f.predicate}->${resolveName(f.objectEntityId)}(${JSON.stringify(f.value)})`
            : `${f.predicate}=${JSON.stringify(f.value)}`,
        )
        .join("；");
      lines.push(
        `[${view.entity.id}] ${view.entity.canonicalName}${genderTag} (${view.entity.type}/${view.entity.lifecycle}) | 铁定档案/物种形态：${view.entity.briefCard}${speciesOrRoleParts.length > 0 ? ` | 关键特征：[${speciesOrRoleParts.join(" / ")}]` : ""}${affiliationParts.length > 0 ? ` | 铁定所属阵营：[${affiliationParts.join(", ")}]` : ""} | 当前生效状态：${facts}`,
      );
    }
    return lines.join("\n");
  }


  finalizeExtractedProposal(
    proposal: NonNullable<ChapterRunRecord["memoryProposal"]>,
    brief: NonNullable<ChapterRunRecord["brief"]>,
    chapterNumber: number,
    exploredSamplesInRun: Set<string>,
  ): void {
    this.normalizeProposalEntityReferences(proposal, brief, chapterNumber);
    const mergedTropeTags = Array.from(
      new Set([
        ...(proposal.chapterDigest.tropeTags ?? []),
        ...(brief.signatureActions ?? []),
        ...(proposal.detectedActionTags ?? []),
      ]),
    );
    proposal.chapterDigest.tropeTags = mergedTropeTags;
    if (exploredSamplesInRun.size > 0) {
      proposal.chapterDigest.exploredSampleRefs = Array.from(
        new Set([
          ...(proposal.chapterDigest.exploredSampleRefs ?? []),
          ...exploredSamplesInRun,
        ]),
      );
    }
  }

  /**
   * v7.5 (3.2): Bounded, volume-scoped entity summary for Extractor so token cost stays O(1) at 1000+ chapters.
   * Priority: (1) All entities referenced in brief, (2) Active entities in current volume (cap 28),
   * (3) Historical/dormant entities whose canonicalName or alias appears in the draft prose (cap 15).
   */
  buildScopedExtractorEntitiesSummary(
    brief: NonNullable<ChapterRunRecord["brief"]>,
    draftContent: string,
    currentVolume: number,
  ): string {
    const allEntities = this.store.listEntities();
    const byId = new Map(allEntities.map((e) => [e.id, e]));
    const selected = new Map<string, (typeof allEntities)[number]>();

    const briefIds = new Set<string>([
      ...(brief.stageId ? [brief.stageId] : []),
      ...(brief.povConfig?.povEntityId ? [brief.povConfig.povEntityId] : []),
      ...(brief.activeStageMap.currentLocationId
        ? [brief.activeStageMap.currentLocationId]
        : []),
      ...brief.activeStageMap.activeLocalFactionIds,
      ...brief.beats.scenes.flatMap((s) => [
        s.locationId,
        ...s.participantIds,
        ...(s.focusCastIds ?? []),
      ]),
    ]);
    for (const id of briefIds) {
      const ent = byId.get(id);
      if (ent) selected.set(ent.id, ent);
    }

    const tierRank: Record<string, number> = {
      protagonist: 0,
      major: 1,
      supporting: 2,
      minor: 3,
    };
    const activeInVolume = allEntities
      .filter(
        (e) =>
          !selected.has(e.id) &&
          e.lifecycle === "active" &&
          (e.scopeVolume === undefined || e.scopeVolume === currentVolume),
      )
      .sort(
        (a, b) =>
          (tierRank[a.tier] ?? 3) - (tierRank[b.tier] ?? 3) ||
          b.lastSeenChapter - a.lastSeenChapter,
      )
      .slice(0, 28);
    for (const ent of activeInVolume) {
      selected.set(ent.id, ent);
    }

    // Recall any historical/dormant/deceased entities explicitly mentioned in prose (cap 15)
    let recalledCount = 0;
    for (const ent of allEntities) {
      if (selected.has(ent.id) || recalledCount >= 15) continue;
      const names = [ent.canonicalName, ...(ent.aliases ?? [])].filter(
        (n) => n && n.trim().length >= 2,
      );
      if (names.some((n) => draftContent.includes(n))) {
        selected.set(ent.id, ent);
        recalledCount += 1;
      }
    }

    return Array.from(selected.values())
      .map(
        (e) =>
          `[${e.id}] ${e.canonicalName} (${e.type}/${e.tier}/${e.lifecycle}): ${e.briefCard}`,
      )
      .join("\n");
  }

  /**
   * P-2: When committing the penultimate chapter of an arc, asynchronously pre-plan
   * the next arc's outline cards in the background so arc transitions incur zero blocking latency.
   */
}
