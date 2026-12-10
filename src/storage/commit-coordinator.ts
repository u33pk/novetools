import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ArcPlan,
  AuthorProfile,
  BlueprintRunRecord,
  CanonSnapshotRecord,
  ChapterMemoryProposal,
  ChapterRecord,
  ChapterRunRecord,
  ConstitutionPatch,
  ConstitutionRecord,
  CrystallizedBlueprintDraft,
  DomainJsonValue,
  DreamingProposal,
  DreamingRunRecord,
  EntityLifecycle,
  EntityRecord,
  FacetDefinition,
  FactPredicate,
  FactTransitionProposal,
  ForeshadowingRecord,
  ForeshadowingUpdateProposal,
  OutlineRegistry,
  UniversalPredicate,
  WikiPageRecord,
} from "../domain/index.js";
import {
  inferCanonicalEntityType,
  normalizeCanonicalPredicate,
  normalizeCanonicalVitalStatus,
  SINGLE_VALUE_UNIVERSAL_PREDICATES,
} from "./entity-normalizer.js";
import { estimateTokens, sha256Hex, splitProseIntoSceneBeats } from "./hash.js";
import type { NovelSqliteStore } from "./sqlite-store.js";

export function applyConstitutionPatch(
  existing: ConstitutionRecord,
  patch: ConstitutionPatch | undefined,
  effectiveChapter: number,
): ConstitutionRecord {
  if (!patch) {
    return existing;
  }
  const mergeList = (
    base: string[],
    additions: string[] | undefined,
    field: NonNullable<ConstitutionPatch["explicitRemovals"]>[number]["field"],
  ): string[] => {
    const removalSet = new Set(
      (patch.explicitRemovals ?? [])
        .filter((r) => r.field === field)
        .map((r) => r.exactText.trim()),
    );
    const kept = base.filter((item) => !removalSet.has(item.trim()));
    const seen = new Set(kept.map((item) => item.trim()));
    for (const add of additions ?? []) {
      const clean = add.trim();
      if (clean && !seen.has(clean)) {
        kept.push(clean);
        seen.add(clean);
      }
    }
    return kept;
  };

  const existingTimed = existing.timedRules ?? [];
  const mergedTimed = [...existingTimed];
  for (const tr of patch.addTimedRules ?? []) {
    if (!mergedTimed.some((e) => e.id === tr.id)) {
      mergedTimed.push(tr);
    }
  }

  return {
    worldLaws: mergeList(existing.worldLaws, patch.addWorldLaws, "worldLaws"),
    scaleAnchors: mergeList(
      existing.scaleAnchors,
      patch.addScaleAnchors,
      "scaleAnchors",
    ),
    protagonistCore: mergeList(
      existing.protagonistCore,
      patch.addProtagonistCore,
      "protagonistCore",
    ),
    styleGuide: mergeList(existing.styleGuide, patch.addStyleGuide, "styleGuide"),
    taboos: mergeList(existing.taboos, patch.addTaboos, "taboos"),
    ...(mergedTimed.length > 0 ? { timedRules: mergedTimed } : {}),
    updatedAtChapter: effectiveChapter,
  };
}

function mergeAuthorProfileIncremental(
  existing: AuthorProfile,
  incoming: AuthorProfile,
  effectiveChapter: number,
): AuthorProfile {
  const charMap = new Map(
    (existing.characterCards ?? []).map((c) => [c.entityId, c]),
  );
  for (const c of incoming.characterCards ?? []) {
    if (c?.entityId && !charMap.has(c.entityId)) {
      charMap.set(c.entityId, c);
    }
  }
  const stageMap = new Map(
    (existing.stageCatalog ?? []).map((s) => [s.entityId, s]),
  );
  for (const s of incoming.stageCatalog ?? []) {
    if (s?.entityId && !stageMap.has(s.entityId)) {
      stageMap.set(s.entityId, s);
    }
  }
  const relMap = new Map(
    (existing.relationshipGraph ?? []).map((r) => [r.id, r]),
  );
  for (const r of incoming.relationshipGraph ?? []) {
    if (r?.id) {
      relMap.set(r.id, r);
    }
  }
  const motifMap = new Map(
    (existing.motifBudget ?? []).map((m) => [m.label, m]),
  );
  for (const m of incoming.motifBudget ?? []) {
    if (m?.label && !motifMap.has(m.label)) {
      motifMap.set(m.label, m);
    }
  }
  const detailBank = Array.from(
    new Set([...(existing.detailBank ?? []), ...(incoming.detailBank ?? [])]),
  ).slice(0, 60);

  return {
    ...existing,
    updatedAtChapter: effectiveChapter,
    characterCards: Array.from(charMap.values()),
    stageCatalog: Array.from(stageMap.values()),
    relationshipGraph: Array.from(relMap.values()),
    motifBudget: Array.from(motifMap.values()),
    detailBank,
    ...(incoming.narrativeSpine ? { narrativeSpine: incoming.narrativeSpine } : {}),
    ...(incoming.activeSkillIds?.length
      ? { activeSkillIds: incoming.activeSkillIds }
      : existing.activeSkillIds?.length
        ? { activeSkillIds: existing.activeSkillIds }
        : {}),
  };
}

/**
 * Coordinates all multi-table ACID commit & rewind transactions (Blueprint, Chapter, Dreaming)
 * along with outbox materialization enqueueing and derived FTS/Embedding indexing.
 */
export class CanonCommitCoordinator {
  constructor(
    private readonly store: NovelSqliteStore,
    private readonly db: DatabaseSync,
  ) {}

  enqueueOutboxInTx(
    targetType: "chapter" | "wiki" | "blueprint",
    targetKey: string,
    relativePath: string,
    content: string,
  ): void {
    const contentHash = sha256Hex(content);
    this.db
      .prepare(
        `INSERT INTO export_outbox
          (target_type, target_key, relative_path, content, content_hash, materialized, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(targetType, targetKey, relativePath, content, contentHash, Date.now());
  }

  indexDerivedDocumentInTx(doc: {
    docId: string;
    tier: "tier_a" | "tier_b";
    sourceType: "chapter_digest" | "timeline_event" | "foreshadowing" | "wiki" | "prose_chunk";
    sourceId: string;
    chapterNumber: number;
    title: string;
    textContent: string;
  }): void {
    const contentHash = sha256Hex(doc.textContent);
    this.db.prepare("DELETE FROM memory_fts WHERE doc_id = ?").run(doc.docId);
    this.db
      .prepare(
        `INSERT INTO memory_fts
          (doc_id, tier, source_type, source_id, chapter_number, title, body)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        doc.docId,
        doc.tier,
        doc.sourceType,
        doc.sourceId,
        doc.chapterNumber,
        doc.title,
        doc.textContent,
      );

    const existing = this.db
      .prepare("SELECT content_hash FROM embedding_vectors WHERE doc_id = ?")
      .get(doc.docId) as { content_hash: string } | undefined;

    if (existing && existing.content_hash === contentHash) {
      return;
    }

    this.db
      .prepare(
        `INSERT INTO embedding_vectors
          (doc_id, tier, source_type, source_id, chapter_number, title, text_content, content_hash, embedding_status, model_signature, dimensions, vector_blob, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', 0, NULL, ?)
         ON CONFLICT(doc_id) DO UPDATE SET
           chapter_number = excluded.chapter_number,
           title = excluded.title,
           text_content = excluded.text_content,
           content_hash = excluded.content_hash,
           embedding_status = 'pending',
           vector_blob = NULL,
           updated_at = excluded.updated_at`,
      )
      .run(
        doc.docId,
        doc.tier,
        doc.sourceType,
        doc.sourceId,
        doc.chapterNumber,
        doc.title,
        doc.textContent,
        contentHash,
        Date.now(),
      );
  }

  private upsertEntityInTx(entity: EntityRecord): void {
    const id = entity.id || `entity_${randomUUID().slice(0, 8)}`;
    const type = entity.type || "character";
    const canonicalName =
      entity.canonicalName ||
      ((entity as unknown as Record<string, unknown>).name as string) ||
      id;
    const aliases = Array.isArray(entity.aliases) ? entity.aliases : [];
    const gender =
      entity.gender && entity.gender !== "unspecified" ? entity.gender : null;
    const tier = entity.tier || "supporting";
    const lifecycle = entity.lifecycle || "active";
    const homeRegionId = entity.homeRegionId ?? null;
    const scopeVolume =
      typeof entity.scopeVolume === "number" && Number.isFinite(entity.scopeVolume)
        ? entity.scopeVolume
        : null;
    const firstSeen = entity.firstSeenChapter ?? 0;
    const lastSeen = entity.lastSeenChapter ?? firstSeen;
    const briefCard = entity.briefCard || canonicalName;

    this.db
      .prepare(
        `INSERT INTO entities
          (id, type, canonical_name, aliases_json, gender, tier, lifecycle, home_region_id, scope_volume, first_seen_chapter, last_seen_chapter, brief_card)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           canonical_name = excluded.canonical_name,
           aliases_json = excluded.aliases_json,
           gender = COALESCE(excluded.gender, entities.gender),
           tier = excluded.tier,
           lifecycle = excluded.lifecycle,
           home_region_id = COALESCE(excluded.home_region_id, entities.home_region_id),
           scope_volume = COALESCE(excluded.scope_volume, entities.scope_volume),
           last_seen_chapter = MAX(entities.last_seen_chapter, excluded.last_seen_chapter),
           brief_card = excluded.brief_card`,
      )
      .run(
        id,
        type,
        canonicalName,
        JSON.stringify(aliases),
        gender,
        tier,
        lifecycle,
        homeRegionId,
        scopeVolume,
        firstSeen,
        lastSeen,
        briefCard,
      );
  }

  private isSingleCardinalityPredicate(
    predicate: FactPredicate,
    facetsByKey: Map<string, FacetDefinition>,
  ): boolean {
    if (predicate.startsWith("custom_facet:")) {
      const key = predicate.slice("custom_facet:".length);
      const def = facetsByKey.get(key);
      return def ? def.cardinality === "single" : true;
    }
    return SINGLE_VALUE_UNIVERSAL_PREDICATES.has(predicate as UniversalPredicate);
  }

  private normalizeFactPredicate(
    predicate: FactPredicate,
    facetsByKey: Map<string, FacetDefinition>,
  ): FactPredicate {
    return normalizeCanonicalPredicate(predicate, facetsByKey);
  }

  private applyFactTransitionInTx(
    transition: FactTransitionProposal,
    chapterNumber: number,
    facetsByKey: Map<string, FacetDefinition>,
  ): void {
    const subjectId = String(
      transition.subjectId ?? (transition as { entityId?: string }).entityId ?? "",
    ).trim();
    if (!subjectId || !transition.predicate) {
      return;
    }
    const safeChapter = Number.isFinite(chapterNumber) ? chapterNumber : 0;
    const objectEntityId = transition.objectEntityId
      ? String(transition.objectEntityId).trim() || undefined
      : undefined;

    const canonicalPredicate = this.normalizeFactPredicate(
      transition.predicate,
      facetsByKey,
    );
    const effectiveObjId =
      canonicalPredicate.startsWith("custom_facet:") &&
      objectEntityId === subjectId
        ? undefined
        : objectEntityId;

    const rawKey = canonicalPredicate.startsWith("custom_facet:")
      ? canonicalPredicate.slice("custom_facet:".length)
      : canonicalPredicate;
    const isSingle = this.isSingleCardinalityPredicate(
      canonicalPredicate,
      facetsByKey,
    );
    if (isSingle || !effectiveObjId) {
      this.db
        .prepare(
          `UPDATE temporal_facts
           SET valid_to_chapter = ?
           WHERE subject_id = ? AND predicate IN (?, ?) AND valid_to_chapter IS NULL`,
        )
        .run(
          safeChapter,
          subjectId,
          canonicalPredicate,
          rawKey,
        );
    } else {
      this.db
        .prepare(
          `UPDATE temporal_facts
           SET valid_to_chapter = ?
           WHERE subject_id = ? AND predicate IN (?, ?) AND object_entity_id = ? AND valid_to_chapter IS NULL`,
        )
        .run(
          safeChapter,
          subjectId,
          canonicalPredicate,
          rawKey,
          effectiveObjId,
        );
    }

    if (transition.action === "upsert_and_close_previous") {
      this.db
        .prepare(
          `INSERT INTO temporal_facts
            (id, subject_id, predicate, object_entity_id, value_json, valid_from_chapter, valid_to_chapter, source_chapter, evidence_quote)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          randomUUID(),
          subjectId,
          canonicalPredicate,
          effectiveObjId ?? null,
          JSON.stringify(transition.value ?? ""),
          safeChapter,
          safeChapter,
          transition.evidenceQuote ?? "状态更新",
        );
    }
  }

  private applyForeshadowingUpdateInTx(
    upd: ForeshadowingUpdateProposal,
    chapterNumber: number,
  ): void {
    if (upd.action === "plant") {
      const id = upd.foreshadowingId ?? `fs_${chapterNumber}_${randomUUID().slice(0, 8)}`;
      const record: ForeshadowingRecord = {
        id,
        title: upd.title,
        type: upd.type ?? "mystery",
        plantedChapter: chapterNumber,
        plantedSummary: upd.note,
        involvedEntityIds: upd.involvedEntityIds ?? [],
        expectedPayoffMinChapter: upd.expectedPayoffMinChapter,
        expectedPayoffMaxChapter: upd.expectedPayoffMaxChapter,
        expectedArcHint: upd.expectedArcHint,
        isMisdirection: upd.isMisdirection,
        underlyingTruth: upd.underlyingTruth,
        status: "open",
        priority: upd.priority ?? "arc",
        updates: [
          {
            chapter: chapterNumber,
            note: upd.note,
            evidenceQuote: upd.evidenceQuote,
            statusAfter: "open",
            revealStageAfter: upd.revealStageAfter ?? "seeded",
          },
        ],
      };
      this.upsertForeshadowingInTx(record);
      return;
    }

    const existingList = this.store.listForeshadowing();
    const target = existingList.find(
      (f) => f.id === upd.foreshadowingId || f.title === upd.title,
    );
    if (!target) return;

    const rawAction = String(upd.action ?? "").trim().toLowerCase();
    let nextStatus: ForeshadowingRecord["status"] =
      rawAction === "pay_off" || rawAction === "paid_off" || rawAction === "resolve"
        ? "paid_off"
        : rawAction === "abandon" || rawAction === "abandoned" || rawAction === "drop"
          ? "abandoned"
          : "hinted";

    // Protect main_plot foreshadowing from accidental abandonment
    if (target.priority === "main_plot" && nextStatus === "abandoned") {
      nextStatus = target.status === "paid_off" ? "paid_off" : "hinted";
    }

    target.status = nextStatus;
    const inferredStage =
      upd.revealStageAfter ??
      (nextStatus === "paid_off" ? "confirmed" : "noticed");
    target.revealStage = inferredStage;
    target.updates.push({
      chapter: chapterNumber,
      note: upd.note,
      evidenceQuote: upd.evidenceQuote,
      statusAfter: nextStatus,
      revealStageAfter: inferredStage,
    });
    this.upsertForeshadowingInTx(target);
  }

  private upsertForeshadowingInTx(record: ForeshadowingRecord): void {
    const id = String(
      record.id ?? (record as { foreshadowingId?: string }).foreshadowingId ?? "",
    ).trim();
    const title = String(record.title ?? id).trim();
    if (!id || !title) return;
    const type = record.type || "mystery";
    const plantedChapter =
      typeof record.plantedChapter === "number" && !Number.isNaN(record.plantedChapter)
        ? record.plantedChapter
        : 0;
    const plantedSummary = String(record.plantedSummary ?? title).trim();
    const involvedIds = Array.isArray(record.involvedEntityIds)
      ? record.involvedEntityIds
      : [];
    const rawStatus = String(record.status ?? "open").trim().toLowerCase();
    const status: ForeshadowingRecord["status"] =
      rawStatus === "hinted" || rawStatus === "paid_off" || rawStatus === "abandoned"
        ? (rawStatus as ForeshadowingRecord["status"])
        : "open";
    const priority = record.priority || "arc";
    const updates = Array.isArray(record.updates) ? record.updates : [];

    this.db
      .prepare(
        `INSERT INTO foreshadowing_ledger
          (id, title, type, planted_chapter, planted_summary, involved_entity_ids_json,
           expected_payoff_min_chapter, expected_payoff_max_chapter, expected_arc_hint,
           is_misdirection, underlying_truth, status, priority, updates_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           is_misdirection = excluded.is_misdirection,
           underlying_truth = COALESCE(excluded.underlying_truth, foreshadowing_ledger.underlying_truth),
           status = excluded.status,
           priority = excluded.priority,
           updates_json = excluded.updates_json`,
      )
      .run(
        id,
        title,
        type,
        plantedChapter,
        plantedSummary,
        JSON.stringify(involvedIds),
        record.expectedPayoffMinChapter ?? null,
        record.expectedPayoffMaxChapter ?? null,
        record.expectedArcHint ?? null,
        record.isMisdirection ? 1 : 0,
        record.underlyingTruth ?? null,
        status,
        priority,
        JSON.stringify(updates),
      );

    this.indexDerivedDocumentInTx({
      docId: `foreshadowing:${id}`,
      tier: "tier_a",
      sourceType: "foreshadowing",
      sourceId: id,
      chapterNumber: plantedChapter,
      title: `伏笔：${title} (${status})`,
      textContent: `${title}\n${plantedSummary}\n${updates
        .map((u) => `[Ch.${u.chapter}] ${u.note}`)
        .join("\n")}`,
    });
  }

  upsertWikiPageInTx(page: WikiPageRecord): void {
    const md = (page.contentMarkdown ?? "").trim();
    if (!page.entityId || !md) return;
    const contentHash = sha256Hex(md);
    const tokenEst = page.tokenEstimate || estimateTokens(md);
    const pageType =
      page.pageType || inferCanonicalEntityType(page.entityId, page.entityId);
    const phases = Array.isArray(page.personalityPhases)
      ? page.personalityPhases
      : [];
    const updatedAtChapter =
      typeof page.updatedAtChapter === "number" &&
      !Number.isNaN(page.updatedAtChapter)
        ? page.updatedAtChapter
        : 0;
    this.db
      .prepare(
        `INSERT INTO wiki_pages
          (entity_id, page_type, content_markdown, personality_phases_json, token_estimate, updated_at_chapter, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(entity_id) DO UPDATE SET
           content_markdown = excluded.content_markdown,
           personality_phases_json = excluded.personality_phases_json,
           token_estimate = excluded.token_estimate,
           updated_at_chapter = excluded.updated_at_chapter,
           content_hash = excluded.content_hash`,
      )
      .run(
        page.entityId,
        pageType,
        md,
        JSON.stringify(phases),
        tokenEst,
        updatedAtChapter,
        contentHash,
      );

    this.enqueueOutboxInTx(
      "wiki",
      page.entityId,
      `wiki/${page.pageType}/${page.entityId}.md`,
      page.contentMarkdown,
    );

    this.indexDerivedDocumentInTx({
      docId: `wiki:${page.entityId}`,
      tier: "tier_a",
      sourceType: "wiki",
      sourceId: page.entityId,
      chapterNumber: page.updatedAtChapter,
      title: `百科：${page.entityId}`,
      textContent: page.contentMarkdown,
    });
  }

  // ==========================================================================
  // Four Atomic ACID Commit Operations
  // ==========================================================================

  /**
   * Deterministic temporal rollback to `rewindToChapter` (all facts/events/chapters > rewindToChapter
   * are archived into `canon_snapshots` and cleanly undone).
   */
  rewindCanonToChapter(rewindToChapter: number, reason: string): CanonSnapshotRecord {
    return this.store.withTransaction(() => {
      const fromChapter = this.store.getLatestCommittedChapterNumber();
      const archivedChapters = this.db
        .prepare("SELECT * FROM chapters WHERE chapter_number > ?")
        .all(rewindToChapter);
      const archivedFacts = this.db
        .prepare(
          "SELECT * FROM temporal_facts WHERE valid_from_chapter > ? OR valid_to_chapter > ?",
        )
        .all(rewindToChapter, rewindToChapter);
      const archivedEvents = this.db
        .prepare("SELECT * FROM timeline_events WHERE chapter > ?")
        .all(rewindToChapter);
      const archivedDigests = this.db
        .prepare("SELECT * FROM chapter_digests WHERE chapter_number > ?")
        .all(rewindToChapter);

      const snapshot: CanonSnapshotRecord = {
        snapshotId: `snap_${Date.now()}_${randomUUID().slice(0, 8)}`,
        rewindToChapter,
        fromChapter,
        reason,
        archivedPayloadJson: JSON.stringify({
          chapters: archivedChapters,
          facts: archivedFacts,
          events: archivedEvents,
          digests: archivedDigests,
        }),
        createdAt: Date.now(),
      };

      this.db
        .prepare(
          `INSERT INTO canon_snapshots
            (snapshot_id, rewind_to_chapter, from_chapter, reason, archived_payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          snapshot.snapshotId,
          snapshot.rewindToChapter,
          snapshot.fromChapter,
          snapshot.reason,
          snapshot.archivedPayloadJson,
          snapshot.createdAt,
        );

      // Reopen temporal facts closed after rewindToChapter and delete facts born after rewindToChapter
      this.db
        .prepare("DELETE FROM temporal_facts WHERE valid_from_chapter > ?")
        .run(rewindToChapter);
      this.db
        .prepare(
          "UPDATE temporal_facts SET valid_to_chapter = NULL WHERE valid_to_chapter > ?",
        )
        .run(rewindToChapter);

      // Clean chapters, events, digests, and derived indexes > rewindToChapter
      this.db
        .prepare("DELETE FROM chapters WHERE chapter_number > ?")
        .run(rewindToChapter);
      this.db
        .prepare("DELETE FROM timeline_events WHERE chapter > ?")
        .run(rewindToChapter);
      this.db
        .prepare("DELETE FROM chapter_digests WHERE chapter_number > ?")
        .run(rewindToChapter);
      this.db
        .prepare("DELETE FROM embedding_vectors WHERE chapter_number > ?")
        .run(rewindToChapter);
      this.db
        .prepare("DELETE FROM memory_fts WHERE CAST(chapter_number AS INTEGER) > ?")
        .run(rewindToChapter);

      return snapshot;
    });
  }

  /**
   * Atomic commit for Genesis, Arc Planning, Inter-Volume Genesis, or Mid-Book Amendment (`blueprint_runs`).
   * Invalidates uncommitted stale `chapter_runs` as `SUPERSEDED_BY_AMENDMENT`.
   */
  commitBlueprintRun(
    runId: string,
    draft: CrystallizedBlueprintDraft,
    options?: {
      rewindToChapter?: number;
      rewindReason?: string;
      pendingDiegeticBridge?: string;
      constitutionPatch?: ConstitutionPatch;
      outlineRegistry?: OutlineRegistry;
    },
  ): BlueprintRunRecord {
    return this.store.withTransaction(() => {
      const run = this.store.getBlueprintRun(runId);
      if (!run) {
        throw new Error(`Blueprint run not found: ${runId}`);
      }
      if ((run.dryRunCards?.length ?? 0) > 0) {
        const cardsHash = sha256Hex(JSON.stringify(run.dryRunCards));
        if (!run.semanticAudit?.passed || run.semanticAudit.cardsHash !== cardsHash) {
          throw new Error("规划语义审计缺失、未通过或候选已变化，禁止提交蓝图。");
        }
      }

      if (options?.rewindToChapter !== undefined) {
        this.rewindCanonToChapter(
          options.rewindToChapter,
          options.rewindReason ?? "Controlled rewind during blueprint amendment",
        );
      }

      const effCh = draft.effectiveFromChapter;
      const mode = run.mode;
      const existingConstitution = this.store.getConstitution();
      const existingProfile = this.store.getAuthorProfile();
      const existingRoadmap = this.store.getBookRoadmap();

      // 1. Mode-aware singleton persistence (protects constitution & historical metadata)
      let effectiveConstitution: ConstitutionRecord;
      let effectiveProfile: AuthorProfile;

      if (mode === "genesis") {
        effectiveConstitution = draft.constitution;
        effectiveProfile = draft.authorProfile;
        this.store.setSingleton("author_profile", effectiveProfile, effCh);
        this.store.setSingleton("constitution", effectiveConstitution, effCh);
        this.store.setSingleton("book_roadmap", draft.bookRoadmap, effCh);
        if (run.dryRunCards && run.dryRunCards.length > 0) {
          this.store.setSingleton("outline_chapter_cards", run.dryRunCards, effCh);
        }
      } else if (mode === "arc_planning") {
        effectiveConstitution = existingConstitution ?? draft.constitution;
        effectiveProfile = existingProfile ?? draft.authorProfile;
        if (run.dryRunCards && run.dryRunCards.length > 0) {
          this.store.upsertOutlineChapterCards(run.dryRunCards, effCh);
        }
      } else if (mode === "inter_volume_genesis") {
        // Inter-volume fractal genesis NEVER overwrites constitution or prior volumes
        effectiveConstitution = existingConstitution
          ? applyConstitutionPatch(
              existingConstitution,
              options?.constitutionPatch ?? run.constitutionPatch,
              effCh,
            )
          : draft.constitution;
        effectiveProfile = existingProfile
          ? mergeAuthorProfileIncremental(existingProfile, draft.authorProfile, effCh)
          : draft.authorProfile;
        this.store.setSingleton("author_profile", effectiveProfile, effCh);
        this.store.setSingleton("constitution", effectiveConstitution, effCh);
        if (existingRoadmap) {
          const mergedRoadmap = {
            ...existingRoadmap,
            updatedAtChapter: effCh,
            ...(draft.bookRoadmap.truthBible
              ? { truthBible: draft.bookRoadmap.truthBible }
              : {}),
            ...(draft.bookRoadmap.majorMysteries?.length
              ? {
                  majorMysteries: Array.from(
                    new Set([
                      ...existingRoadmap.majorMysteries,
                      ...draft.bookRoadmap.majorMysteries,
                    ]),
                  ),
                }
              : {}),
          };
          this.store.setSingleton("book_roadmap", mergedRoadmap, effCh);
        } else {
          this.store.setSingleton("book_roadmap", draft.bookRoadmap, effCh);
        }
        // Clean stale future cards >= effCh before inserting new volume's cards
        this.store.deleteFutureOutlineCards(effCh, effCh);
        if (run.dryRunCards && run.dryRunCards.length > 0) {
          this.store.upsertOutlineChapterCards(run.dryRunCards, effCh);
        }
      } else {
        // mode === "amendment"
        effectiveConstitution = existingConstitution
          ? applyConstitutionPatch(
              existingConstitution,
              options?.constitutionPatch ?? run.constitutionPatch,
              effCh,
            )
          : draft.constitution;
        effectiveProfile = draft.authorProfile;
        this.store.setSingleton("author_profile", effectiveProfile, effCh);
        this.store.setSingleton("constitution", effectiveConstitution, effCh);
        this.store.setSingleton("book_roadmap", draft.bookRoadmap, effCh);
        // CRITICAL v8 fix: always purge stale future cards & future arcs >= effCh on amendment
        this.store.deleteFutureOutlineCards(effCh, effCh);
        this.store.deleteFutureArcPlans(effCh);
        if (run.dryRunCards && run.dryRunCards.length > 0) {
          this.store.upsertOutlineChapterCards(run.dryRunCards, effCh);
        }
      }

      if (options?.outlineRegistry) {
        this.store.saveOutlineRegistry(options.outlineRegistry, effCh);
      }

      if (options?.pendingDiegeticBridge) {
        const bridges = this.store.getPendingDiegeticBridges();
        bridges.push(options.pendingDiegeticBridge);
        this.store.setSingleton("pending_diegetic_bridges", bridges, effCh);
      }

      if (mode !== "arc_planning") {
        for (const facet of draft.facetRegistry) {
          this.db
            .prepare(
              `INSERT INTO facet_registry (facet_key, definition_json, updated_at_chapter)
               VALUES (?, ?, ?)
               ON CONFLICT(facet_key) DO UPDATE SET
                 definition_json = excluded.definition_json,
                 updated_at_chapter = excluded.updated_at_chapter`,
            )
            .run(facet.facetKey, JSON.stringify(facet), effCh);
        }

        for (const vp of draft.volumePlans) {
          if (
            mode === "inter_volume_genesis" &&
            run.targetVolumeNumber !== undefined &&
            vp.volumeNumber < run.targetVolumeNumber
          ) {
            // Never overwrite completed historical volume plans
            continue;
          }
          this.db
            .prepare(
              `INSERT INTO volume_plans (volume_number, plan_json, effective_from_chapter, revision_version)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(volume_number) DO UPDATE SET
                 plan_json = excluded.plan_json,
                 effective_from_chapter = excluded.effective_from_chapter,
                 revision_version = excluded.revision_version`,
            )
            .run(vp.volumeNumber, JSON.stringify(vp), vp.effectiveFromChapter, vp.revisionVersion);
        }
      }

      for (const ap of draft.arcPlans) {
        if (mode !== "genesis" && ap.chapterRange[1] < effCh) {
          // Never mutate already-committed historical arcs
          continue;
        }
        if (mode === "arc_planning") {
          // Prune any superseded unexecuted pre-sketched shadow arc in the same volume overlapping this arc's range
          const sameVolRows = this.db
            .prepare("SELECT arc_id, plan_json FROM arc_plans WHERE volume_number = ?")
            .all(ap.volumeNumber) as Array<{ arc_id: string; plan_json: string }>;
          for (const row of sameVolRows) {
            if (row.arc_id === ap.arcId) continue;
            const existing = JSON.parse(row.plan_json) as ArcPlan;
            const isUnexecuted =
              !existing.reconciliationStatus ||
              existing.reconciliationStatus === "pending";
            const overlaps =
              existing.chapterRange &&
              existing.chapterRange[0] <= ap.chapterRange[1] &&
              existing.chapterRange[1] >= ap.chapterRange[0];
            if (isUnexecuted && overlaps) {
              this.db.prepare("DELETE FROM arc_plans WHERE arc_id = ?").run(row.arc_id);
            }
          }
        }
        this.db
          .prepare(
            `INSERT INTO arc_plans (arc_id, volume_number, plan_json, effective_from_chapter, revision_version)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(arc_id) DO UPDATE SET
               volume_number = excluded.volume_number,
               plan_json = excluded.plan_json,
               effective_from_chapter = excluded.effective_from_chapter,
               revision_version = excluded.revision_version`,
          )
          .run(
            ap.arcId,
            ap.volumeNumber,
            JSON.stringify(ap),
            ap.effectiveFromChapter,
            ap.revisionVersion,
          );
      }

      const scheduledFutureEntityIds = new Set<string>([
        ...(effectiveProfile.characterCards ?? []).map((c) => c.entityId),
        ...(run.dryRunCards ?? []).flatMap((c) => [
          ...(c.participantIds ?? []),
          ...(c.focusCastIds ?? []),
          ...(c.povConfig?.povEntityId ? [c.povConfig.povEntityId] : []),
        ]),
      ]);

      const cardGenderById = new Map(
        (effectiveProfile.characterCards ?? [])
          .filter((c) => c.gender && c.gender !== "unspecified")
          .map((c) => [c.entityId, c.gender!]),
      );
      const stageZoneById = new Map(
        (effectiveProfile.stageCatalog ?? [])
          .filter((s) => Boolean(s.zoneGroup))
          .map((s) => [s.entityId, s.zoneGroup!.trim().toLowerCase()]),
      );
      const hubStageIds = new Set<string>();
      const hubStageNames: string[] = [];
      for (const s of effectiveProfile.stageCatalog ?? []) {
        const z = s.zoneGroup?.trim().toLowerCase();
        if (z === "hub" || z === "outer_hub") {
          hubStageIds.add(s.entityId);
          if (s.name?.trim()) {
            hubStageNames.push(s.name.trim());
          }
        }
      }
      // Full-lifecycle name index (active + dormant + deceased) prevents cross-volume ghost clones
      const existingAnyByName = new Map<string, EntityRecord>();
      for (const ex of this.store.listEntities()) {
        if (ex.canonicalName.trim()) {
          existingAnyByName.set(`${ex.type}::${ex.canonicalName.trim()}`, ex);
        }
      }
      const effectiveVolNum =
        run.targetVolumeNumber ?? draft.volumePlans[0]?.volumeNumber ?? 1;

      const seededIds = new Set<string>();
      for (const entity of draft.seedEntities) {
        entity.type = inferCanonicalEntityType(
          entity.id,
          entity.canonicalName,
          entity.type,
        );
        // Protect already-deceased entities from resurrection on inter_volume_genesis / amendment
        if (mode !== "genesis") {
          const existingEnt = this.store.getEntityById(entity.id);
          if (existingEnt?.lifecycle === "deceased") {
            continue;
          }
          // Full-lifecycle canonicalName deduplication (covers active, dormant, and deceased)
          const dupKey = `${entity.type}::${entity.canonicalName.trim()}`;
          const existingByName = existingAnyByName.get(dupKey);
          if (existingByName && existingByName.id !== entity.id) {
            if (existingByName.lifecycle === "deceased") {
              // Never resurrect a dead character under a new ID
              continue;
            }
            if (existingByName.lifecycle === "dormant") {
              // Reactivate existing dormant entity under its canonical ID instead of spawning a split clone
              this.db
                .prepare(
                  "UPDATE entities SET lifecycle = 'active', last_seen_chapter = MAX(last_seen_chapter, ?) WHERE id = ?",
                )
                .run(effCh, existingByName.id);
            }
            continue;
          }
        }
        // Populate canonical gender from characterCards or `[男]`/`[女]` briefCard marker to prevent pronoun/name drift
        if (
          entity.type === "character" &&
          (!entity.gender || entity.gender === "unspecified")
        ) {
          const fromCard = cardGenderById.get(entity.id);
          if (fromCard) {
            entity.gender = fromCard;
          }
        }
        // Hub-safe volume scoping:
        // - Hub stages & entities explicitly anchored to hub stages stay global (`scopeVolume = undefined`)
        // - Non-hub local locations, factions, artifacts, and supporting/minor characters get `scopeVolume = effectiveVolNum`
        if (entity.scopeVolume === undefined) {
          const zone = stageZoneById.get(entity.id);
          const isExplicitHubStage = zone === "hub" || zone === "outer_hub";
          const isHubAnchored =
            isExplicitHubStage ||
            (entity.homeRegionId !== undefined &&
              hubStageIds.has(entity.homeRegionId)) ||
            (hubStageNames.length > 0 &&
              entity.type !== "location" &&
              hubStageNames.some((hName) => {
                const shortName = hName.split(/[·・\-—]/)[0]?.trim();
                return Boolean(
                  shortName &&
                    shortName.length >= 2 &&
                    entity.briefCard.includes(shortName),
                );
              }));
          if (
            !isHubAnchored &&
            (entity.type === "location" ||
              entity.type === "faction" ||
              entity.type === "artifact" ||
              entity.tier === "supporting" ||
              entity.tier === "minor")
          ) {
            entity.scopeVolume = effectiveVolNum;
          }
        }
        // Guard against genesis LLM leaking future death/chapter outcomes into Ch.0 initial state
        if (effCh === 0) {
          const hasFutureChapterHint =
            (entity.lastSeenChapter ?? 0) > 0 || (entity.firstSeenChapter ?? 0) > 0;
          if (
            entity.type === "character" &&
            entity.lifecycle === "deceased" &&
            (hasFutureChapterHint || scheduledFutureEntityIds.has(entity.id))
          ) {
            entity.lifecycle = "active";
          }
          entity.firstSeenChapter = 0;
          entity.lastSeenChapter = 0;
        }
        this.upsertEntityInTx(entity);
        seededIds.add(entity.id);
        if (entity.canonicalName.trim()) {
          existingAnyByName.set(
            `${entity.type}::${entity.canonicalName.trim()}`,
            entity,
          );
        }
      }

      // Ensure all stageCatalog locations are registered as active location entities
      for (const stage of draft.authorProfile.stageCatalog ?? []) {
        if (!stage?.entityId || seededIds.has(stage.entityId)) continue;
        if (this.store.getEntityById(stage.entityId)) {
          seededIds.add(stage.entityId);
          continue;
        }
        this.upsertEntityInTx({
          id: stage.entityId,
          type: "location",
          canonicalName: stage.name || stage.entityId,
          aliases: [],
          tier: "supporting",
          lifecycle: "active",
          ...(run.targetVolumeNumber ? { scopeVolume: run.targetVolumeNumber } : {}),
          firstSeenChapter: effCh,
          lastSeenChapter: effCh,
          briefCard: `${stage.name}（${stage.category}）：${(stage.sensoryDetails ?? []).join("、")}`,
        });
        seededIds.add(stage.entityId);
      }

      const facetsByKey = new Map(
        this.store.getFacetRegistry().map((f) => [f.facetKey, f]),
      );
      for (const fact of draft.seedFacts) {
        this.applyFactTransitionInTx(
          {
            action: "upsert_and_close_previous",
            subjectId: fact.subjectId,
            predicate: fact.predicate,
            objectEntityId: fact.objectEntityId,
            value: fact.value,
            evidenceQuote: fact.provenance.evidenceQuote,
          },
          fact.validFromChapter,
          facetsByKey,
        );
      }

      for (const fs of draft.seedForeshadowing) {
        this.upsertForeshadowingInTx(fs);
      }

      for (const wiki of draft.seedWikiPages) {
        this.upsertWikiPageInTx(wiki);
      }

      if (mode !== "arc_planning") {
        this.enqueueOutboxInTx(
          "blueprint",
          "constitution",
          "blueprint/constitution.md",
          this.store.renderConstitutionMarkdown(
            effectiveConstitution,
            effectiveProfile,
          ),
        );
      }

      // Invalidate any uncommitted stale chapter runs (for arc_planning only invalidate >= effCh)
      const staleRuns = this.db
        .prepare(
          `SELECT run_id, record_json FROM chapter_runs
           WHERE stage NOT IN ('COMMITTED', 'ABORTED', 'SUPERSEDED_BY_AMENDMENT')`,
        )
        .all() as Array<{ run_id: string; record_json: string }>;

      for (const row of staleRuns) {
        const parsed = JSON.parse(row.record_json) as ChapterRunRecord;
        if (mode === "arc_planning" && parsed.chapterNumber < effCh) {
          continue;
        }
        parsed.stage = "SUPERSEDED_BY_AMENDMENT";
        this.store.saveChapterRun(parsed);
      }

      run.crystallizedDraft = {
        ...draft,
        authorProfile: effectiveProfile,
        constitution: effectiveConstitution,
      };
      run.stage = "COMMITTED";
      this.store.saveBlueprintRun(run);
      return run;
    });
  }

  /**
   * Single ACID transaction commit for a verified chapter run.
   */
  commitChapterRun(
    runId: string,
    chapter: ChapterRecord,
    proposal: ChapterMemoryProposal,
    options?: { enableTierBProseChunks?: boolean },
  ): ChapterRunRecord {
    return this.store.withTransaction(() => {
      const run = this.store.getChapterRun(runId);
      if (!run) {
        throw new Error(`Chapter run not found: ${runId}`);
      }

      const chNum = chapter.chapterNumber;
      const contentHash = sha256Hex(chapter.content);

      this.db
        .prepare(
          `INSERT INTO chapters
            (chapter_number, volume_number, arc_id, title, content, word_count, story_time_json, exit_anchor_json, content_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(chapter_number) DO UPDATE SET
             title = excluded.title,
             content = excluded.content,
             word_count = excluded.word_count,
             story_time_json = excluded.story_time_json,
             exit_anchor_json = excluded.exit_anchor_json,
             content_hash = excluded.content_hash`,
        )
        .run(
          chNum,
          chapter.volumeNumber,
          chapter.arcId,
          chapter.title,
          chapter.content,
          chapter.wordCount,
          JSON.stringify(chapter.storyTime),
          JSON.stringify(chapter.exitAnchor),
          contentHash,
          chapter.createdAt,
        );

      for (const entity of proposal.newEntities) {
        this.upsertEntityInTx(entity);
      }

      // Mark all characters/entities appearing in this chapter's exitAnchor or timelineEvents as seen
      const seenInChapterIds = new Set<string>([
        ...(chapter.exitAnchor?.presentEntityIds ?? []),
        ...(proposal.timelineEvents ?? []).flatMap((ev) => ev.participantIds ?? []),
      ]);
      for (const seenId of seenInChapterIds) {
        if (!seenId) continue;
        this.db
          .prepare(
            "UPDATE entities SET first_seen_chapter = CASE WHEN first_seen_chapter <= 0 THEN ? ELSE first_seen_chapter END, last_seen_chapter = MAX(last_seen_chapter, ?) WHERE id = ?",
          )
          .run(chNum, chNum, seenId);
      }

      for (const lc of proposal.lifecycleUpdates ?? []) {
        const rawLc = lc as unknown as Record<string, unknown>;
        const entityId = String(rawLc.entityId ?? "").trim();
        const rawVal = String(
          rawLc.lifecycle ?? rawLc.toLifecycle ?? rawLc.newLifecycle ?? rawLc.status ?? "",
        )
          .trim()
          .toLowerCase();
        const action = String(rawLc.action ?? "").trim().toLowerCase();
        const lifecycle =
          rawVal === "active" ||
          rawVal === "dormant" ||
          rawVal === "deceased" ||
          rawVal === "resolved"
            ? rawVal
            : action === "activate" || action === "reactivate" || action === "active"
              ? "active"
              : action === "dormant" || action === "deactivate"
                ? "dormant"
                : action === "resolve" || action === "resolved"
                  ? "resolved"
                  : action === "deceased" || action === "die"
                    ? "deceased"
                    : undefined;
        if (!entityId || !lifecycle) continue;
        this.db
          .prepare(
            "UPDATE entities SET lifecycle = ?, last_seen_chapter = MAX(last_seen_chapter, ?) WHERE id = ?",
          )
          .run(lifecycle, chNum, entityId);
      }

      for (const aliasAdd of proposal.aliasAdditions ?? []) {
        const entityId = String(aliasAdd.entityId ?? "").trim();
        const alias = String(aliasAdd.alias ?? "").trim();
        if (!entityId || !alias || alias.length > 24) continue;
        const row = this.db
          .prepare("SELECT canonical_name, aliases_json FROM entities WHERE id = ?")
          .get(entityId) as { canonical_name: string; aliases_json: string } | undefined;
        if (!row) continue;
        let existingAliases: string[] = [];
        try {
          existingAliases = JSON.parse(String(row.aliases_json)) as string[];
          if (!Array.isArray(existingAliases)) existingAliases = [];
        } catch {
          existingAliases = [];
        }
        if (
          row.canonical_name !== alias &&
          !existingAliases.includes(alias)
        ) {
          existingAliases.push(alias);
          this.db
            .prepare("UPDATE entities SET aliases_json = ? WHERE id = ?")
            .run(JSON.stringify(existingAliases), entityId);
        }
      }

      const facetsByKey = new Map(
        this.store.getFacetRegistry().map((f) => [f.facetKey, f]),
      );
      for (const ft of proposal.factTransitions ?? []) {
        const effectiveFt = { ...ft };
        if (
          effectiveFt.predicate === "exists_status" &&
          effectiveFt.action === "upsert_and_close_previous"
        ) {
          const normStatus = normalizeCanonicalVitalStatus(effectiveFt.value);
          if (normStatus) {
            effectiveFt.value = normStatus;
          }
        }
        this.applyFactTransitionInTx(effectiveFt, chNum, facetsByKey);
        const subj = String(
          effectiveFt.subjectId ?? (effectiveFt as { entityId?: string }).entityId ?? "",
        ).trim();
        if (subj) {
          const normStatus =
            effectiveFt.predicate === "exists_status" &&
            effectiveFt.action === "upsert_and_close_previous"
              ? normalizeCanonicalVitalStatus(effectiveFt.value)
              : undefined;
          if (normStatus === "dead" || normStatus === "eliminated") {
            this.db
              .prepare(
                "UPDATE entities SET lifecycle = 'deceased', last_seen_chapter = MAX(last_seen_chapter, ?) WHERE id = ?",
              )
              .run(chNum, subj);
          } else {
            this.db
              .prepare(
                "UPDATE entities SET last_seen_chapter = MAX(last_seen_chapter, ?) WHERE id = ?",
              )
              .run(chNum, subj);
          }
        }
      }

      for (const fsUpd of proposal.foreshadowingUpdates) {
        this.applyForeshadowingUpdateInTx(fsUpd, chNum);
      }

      for (const ev of proposal.timelineEvents) {
        this.db
          .prepare(
            `INSERT INTO timeline_events
              (id, chapter, story_time_json, summary, participant_ids_json, location_id, causal_parent_ids_json, weight, facet_target_keys_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               summary = excluded.summary,
               weight = excluded.weight`,
          )
          .run(
            ev.id,
            chNum,
            JSON.stringify(ev.storyTime),
            ev.summary,
            JSON.stringify(ev.participantIds),
            ev.locationId ?? null,
            JSON.stringify(ev.causalParentIds),
            ev.weight,
            JSON.stringify(ev.facetTargetKeys ?? []),
          );

        this.indexDerivedDocumentInTx({
          docId: `event:${ev.id}`,
          tier: "tier_a",
          sourceType: "timeline_event",
          sourceId: ev.id,
          chapterNumber: chNum,
          title: `事件 [Ch.${chNum}]`,
          textContent: ev.summary,
        });
      }

      // Chapter Digest (Layer 4)
      const digest = proposal.chapterDigest;
      const digestTokens =
        digest.tokenEstimate ||
        estimateTokens(`${digest.title}\n${digest.oneLineHook}\n${digest.sceneBreakdown.join("\n")}`);
      digest.tokenEstimate = digestTokens;
      this.db
        .prepare(
          `INSERT INTO chapter_digests
            (chapter_number, volume_number, arc_id, digest_json, token_estimate)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(chapter_number) DO UPDATE SET
             digest_json = excluded.digest_json,
             token_estimate = excluded.token_estimate`,
        )
        .run(
          chNum,
          digest.volumeNumber,
          digest.arcId,
          JSON.stringify(digest),
          digestTokens,
        );

      this.indexDerivedDocumentInTx({
        docId: `digest:${chNum}`,
        tier: "tier_a",
        sourceType: "chapter_digest",
        sourceId: String(chNum),
        chapterNumber: chNum,
        title: `第${chNum}章 ${digest.title}`,
        textContent: `${digest.oneLineHook}\n${digest.sceneBreakdown.join("\n")}\n解决：${digest.resolvedProblems.join("；")}`,
      });

      // Apply incremental Wiki notes
      for (const note of proposal.wikiNotes) {
        const existingWiki = this.store.getWikiPage(note.entityId);
        const entity = this.store.getEntityById(note.entityId);
        const pageType = existingWiki?.pageType ?? entity?.type ?? "character";
        const baseMd =
          existingWiki?.contentMarkdown ?? `# ${entity?.canonicalName ?? note.entityId}\n`;
        const updatedMd = `${baseMd.trim()}\n\n- [第${chNum}章] ${note.appendObservation}\n`;
        const phases = existingWiki?.personalityPhases ?? [];
        if (note.personalityPhaseChange) {
          phases.push(note.personalityPhaseChange);
        }
        this.upsertWikiPageInTx({
          entityId: note.entityId,
          pageType,
          contentMarkdown: updatedMd,
          personalityPhases: phases,
          tokenEstimate: estimateTokens(updatedMd),
          updatedAtChapter: chNum,
          contentHash: sha256Hex(updatedMd),
        });
      }

      // Enqueue chapter Markdown projection
      const padded = String(chNum).padStart(4, "0");
      this.enqueueOutboxInTx(
        "chapter",
        String(chNum),
        `chapters/chapter-${padded}.md`,
        `# 第${chNum}章 ${chapter.title}\n\n${chapter.content}\n`,
      );

      // Optional Tier B scene-beat prose chunks
      if (options?.enableTierBProseChunks) {
        const chunks = splitProseIntoSceneBeats(chapter.content);
        chunks.forEach((chunk, idx) => {
          this.indexDerivedDocumentInTx({
            docId: `prose:${chNum}:${idx}`,
            tier: "tier_b",
            sourceType: "prose_chunk",
            sourceId: `${chNum}:${idx}`,
            chapterNumber: chNum,
            title: `第${chNum}章 片段#${idx + 1}`,
            textContent: chunk,
          });
        });
      }

      // Clear consumed diegetic bridges
      if (this.store.getPendingDiegeticBridges().length > 0) {
        this.store.setSingleton("pending_diegetic_bridges", [], chNum);
      }

      // Persist the committed memoryProposal (including verified observedDeltas) on the run record
      // so arc-end reconciliation & ActiveIndex read real completed deltas instead of empty arrays.
      run.memoryProposal = proposal;
      run.stage = "COMMITTED";
      this.store.saveChapterRun(run);

      // Abort any older stale uncommitted runs for the same or earlier chapter numbers
      const staleChRows = this.db
        .prepare(
          `SELECT record_json FROM chapter_runs
           WHERE run_id != ? AND chapter_number <= ?
             AND stage NOT IN ('COMMITTED', 'ABORTED', 'SUPERSEDED_BY_AMENDMENT')`,
        )
        .all(run.runId, chNum) as Array<{ record_json: string }>;
      for (const sRow of staleChRows) {
        const staleRec = JSON.parse(sRow.record_json) as ChapterRunRecord;
        staleRec.stage = "ABORTED";
        this.store.saveChapterRun(staleRec);
      }

      return run;
    });
  }

  /**
   * Single ACID transaction commit for a cross-volume Dreaming consolidation run.
   */
  commitDreamingRun(runId: string, proposal: DreamingProposal): DreamingRunRecord {
    return this.store.withTransaction(() => {
      const run = this.store.getDreamingRun(runId);
      if (!run) {
        throw new Error(`Dreaming run not found: ${runId}`);
      }

      const endCh = proposal.chapterRange[1];

      for (const abandonedId of proposal.abandonedForeshadowingIds) {
        this.applyForeshadowingUpdateInTx(
          {
            action: "abandon",
            foreshadowingId: abandonedId,
            title: abandonedId,
            note: "Dreaming 跨卷巡检判定已失去回收条件，归档移出活跃索引",
            evidenceQuote: `Dreaming range ${proposal.chapterRange[0]}-${endCh}`,
          },
          endCh,
        );
      }

      for (const hintUpd of proposal.hintUpgrades) {
        this.applyForeshadowingUpdateInTx(hintUpd, endCh);
      }

      for (const rawLc of proposal.lifecycleChanges ?? []) {
        const lcAny = rawLc as unknown as Record<string, unknown>;
        const entityId = String(lcAny.entityId ?? "").trim();
        const toLifecycle = String(
          lcAny.toLifecycle ?? lcAny.newStatus ?? lcAny.lifecycle ?? "",
        ).trim() as EntityLifecycle;
        if (
          !entityId ||
          !["active", "dormant", "resolved", "deceased"].includes(toLifecycle)
        ) {
          continue;
        }
        // Monotonic irreversibility lock: once deceased, Dreamer MUST NEVER downgrade to dormant/active/resolved
        const curRow = this.db
          .prepare("SELECT lifecycle FROM entities WHERE id = ?")
          .get(entityId) as { lifecycle?: string } | undefined;
        if (curRow?.lifecycle === "deceased" && toLifecycle !== "deceased") {
          continue;
        }
        this.db
          .prepare("UPDATE entities SET lifecycle = ? WHERE id = ?")
          .run(toLifecycle, entityId);
      }

      const facetsByKey = new Map(
        this.store.getFacetRegistry().map((f) => [f.facetKey, f]),
      );
      for (const rawFt of proposal.reconciledFactTransitions ?? []) {
        const ftAny = rawFt as unknown as Record<string, unknown>;
        const subjectId = String(ftAny.subjectId ?? "").trim();
        const rawPredicate = String(
          ftAny.predicate ?? ftAny.factKey ?? "",
        ).trim();
        if (!subjectId || !rawPredicate) continue;
        const canonPred = normalizeCanonicalPredicate(rawPredicate, facetsByKey);
        let value = (ftAny.value ?? ftAny.toValue ?? "") as DomainJsonValue;
        const action: FactTransitionProposal["action"] =
          ftAny.action === "close_only"
            ? "close_only"
            : "upsert_and_close_previous";

        // Enforce 5-value canonical exists_status hygiene & never resurrect deceased entities in Dreaming
        if (canonPred === "exists_status" && action === "upsert_and_close_previous") {
          const normVital = normalizeCanonicalVitalStatus(value);
          if (!normVital) {
            // Skip freeform prose summaries masquerading as exists_status so canonical enum is preserved
            continue;
          }
          const entRow = this.db
            .prepare("SELECT lifecycle FROM entities WHERE id = ?")
            .get(subjectId) as { lifecycle?: string } | undefined;
          if (
            entRow?.lifecycle === "deceased" &&
            normVital !== "dead" &&
            normVital !== "eliminated"
          ) {
            continue;
          }
          value = normVital;
          if (normVital === "dead" || normVital === "eliminated") {
            this.db
              .prepare("UPDATE entities SET lifecycle = 'deceased' WHERE id = ?")
              .run(subjectId);
          }
        }

        const normalizedFt: FactTransitionProposal = {
          action,
          subjectId,
          predicate: canonPred,
          objectEntityId:
            typeof ftAny.objectEntityId === "string"
              ? ftAny.objectEntityId
              : undefined,
          value,
          evidenceQuote: String(
            ftAny.evidenceQuote ?? ftAny.evidence ?? `Dreaming Ch.${endCh}`,
          ),
        };
        this.applyFactTransitionInTx(normalizedFt, endCh, facetsByKey);
      }

      for (const page of proposal.compactedWikiPages ?? []) {
        if (!page?.entityId || !page?.contentMarkdown) continue;
        this.upsertWikiPageInTx({
          ...page,
          pageType:
            page.pageType ||
            inferCanonicalEntityType(page.entityId, page.entityId),
          personalityPhases: Array.isArray(page.personalityPhases)
            ? page.personalityPhases
            : [],
          updatedAtChapter:
            typeof page.updatedAtChapter === "number"
              ? page.updatedAtChapter
              : endCh,
        });
      }

      if (proposal.arcSummary) {
        this.db
          .prepare(
            `INSERT INTO arc_summaries (arc_id, volume_number, summary_json, created_at_chapter)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(arc_id) DO UPDATE SET
               summary_json = excluded.summary_json,
               created_at_chapter = excluded.created_at_chapter`,
          )
          .run(
            proposal.arcSummary.arcId,
            proposal.arcSummary.volumeNumber,
            JSON.stringify(proposal.arcSummary),
            endCh,
          );
      }

      if (proposal.volumeSummary) {
        this.db
          .prepare(
            `INSERT INTO volume_summaries (volume_number, summary_json, created_at_chapter)
             VALUES (?, ?, ?)
             ON CONFLICT(volume_number) DO UPDATE SET
               summary_json = excluded.summary_json,
               created_at_chapter = excluded.created_at_chapter`,
          )
          .run(
            proposal.volumeSummary.volumeNumber,
            JSON.stringify(proposal.volumeSummary),
            endCh,
          );
      }

      const alerts = proposal.scaleInflationAlerts.map(
        (a) => `[${a.facetOrDimension}] ${a.observedTrend} -> ${a.lateralTensionDirective}`,
      );
      this.store.setSingleton("scale_alerts", alerts, endCh);

      run.proposal = proposal;
      run.stage = "COMMITTED";
      this.store.saveDreamingRun(run);

      // Abort any older stale uncommitted dreaming runs covering the same or earlier end chapter
      const staleDrRows = this.db
        .prepare(
          `SELECT record_json FROM dreaming_runs
           WHERE run_id != ? AND chapter_end <= ?
             AND stage NOT IN ('COMMITTED', 'ABORTED')`,
        )
        .all(run.runId, endCh) as Array<{ record_json: string }>;
      for (const sRow of staleDrRows) {
        const staleRec = JSON.parse(sRow.record_json) as DreamingRunRecord;
        staleRec.stage = "ABORTED";
        this.store.saveDreamingRun(staleRec);
      }

      return run;
    });
  }
}
