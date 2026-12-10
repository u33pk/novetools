import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ArcPlan,
  ArcReconciliationReport,
  ArcSummaryRecord,
  AuthorProfile,
  BlueprintRunRecord,
  BookEvaluationRunRecord,
  BookRoadmap,
  CanonSnapshotRecord,
  CanonicalDetailLock,
  CanonicalVitalStatus,
  ChapterDigestRecord,
  ChapterMemoryProposal,
  ChapterOutlineCard,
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
  EntityType,
  FacetDefinition,
  FactPredicate,
  FactTransitionProposal,
  ForeshadowingRecord,
  ForeshadowingUpdateProposal,
  LlmUsageLedgerEntry,
  LlmUsageSummary,
  NextArcSteeringPatch,
  NarrativeObligation,
  OutlineLookaheadCandidateRecord,
  OutlineProjectionState,
  OutlineRegistry,
  QualityEcgPoint,
  TemporalFactRecord,
  TimelineEventRecord,
  TropeFingerprintLedger,
  UniversalPredicate,
  VolumePlan,
  VolumeReconciliationReport,
  VolumeSummaryRecord,
  WikiPageRecord,
} from "../domain/index.js";
import { estimateTokens, sha256Hex, splitProseIntoSceneBeats } from "./hash.js";
import { initializeSqliteSchema } from "./schema.js";
import { CanonCommitCoordinator } from "./commit-coordinator.js";
import {
  CANONICAL_VITAL_STATUSES,
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  normalizeCanonicalVitalStatus,
  SINGLE_VALUE_UNIVERSAL_PREDICATES,
} from "./entity-normalizer.js";

export {
  CANONICAL_VITAL_STATUSES,
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  normalizeCanonicalVitalStatus,
  SINGLE_VALUE_UNIVERSAL_PREDICATES,
};

export interface OutboxEntryRow {
  id: number;
  targetType: "chapter" | "wiki" | "blueprint";
  targetKey: string;
  relativePath: string;
  content: string;
  contentHash: string;
}

export interface EmbeddingDocumentRow {
  docId: string;
  tier: "tier_a" | "tier_b";
  sourceType: "chapter_digest" | "timeline_event" | "foreshadowing" | "wiki" | "prose_chunk";
  sourceId: string;
  chapterNumber: number;
  title: string;
  textContent: string;
  contentHash: string;
  embeddingStatus: "pending" | "ready";
  modelSignature: string;
  dimensions: number;
  vectorBlob: Uint8Array | null;
}

export interface FtsMatchRow {
  docId: string;
  tier: "tier_a" | "tier_b";
  sourceType: string;
  sourceId: string;
  chapterNumber: number;
  title: string;
  body: string;
}

export class NovelSqliteStore {
  readonly db: DatabaseSync;
  readonly commitCoordinator: CanonCommitCoordinator;
  private txDepth = 0;
  private _isOpen = true;

  get isOpen(): boolean {
    return this._isOpen;
  }

  constructor(readonly sqlitePath: string) {
    if (sqlitePath !== ":memory:") {
      mkdirSync(dirname(sqlitePath), { recursive: true });
    }
    this.db = new DatabaseSync(sqlitePath);
    initializeSqliteSchema(this.db);
    this.commitCoordinator = new CanonCommitCoordinator(this, this.db);
    this.ensureSchemaColumnMigrations();
    this.reconcileLegacyFacetPredicates();
    this.reconcileInterruptedRunsOnBoot();
  }

  private ensureSchemaColumnMigrations(): void {
    try {
      const cols = this.db
        .prepare("PRAGMA table_info(foreshadowing_ledger)")
        .all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has("is_misdirection")) {
        this.db.exec(
          "ALTER TABLE foreshadowing_ledger ADD COLUMN is_misdirection INTEGER NOT NULL DEFAULT 0",
        );
      }
      if (!colNames.has("underlying_truth")) {
        this.db.exec(
          "ALTER TABLE foreshadowing_ledger ADD COLUMN underlying_truth TEXT",
        );
      }
    } catch {
      // Safe no-op
    }
  }

  /**
   * Downgrades any orphaned in-flight chapter_runs or dreaming_runs left in intermediate
   * execution stages from a crashed or previously failed process to PAUSED while preserving
   * their exact `lastActiveStage`.
   */
  private reconcileInterruptedRunsOnBoot(): void {
    try {
      const chRows = this.db
        .prepare(
          `SELECT record_json FROM chapter_runs
           WHERE stage NOT IN ('COMMITTED', 'ABORTED', 'SUPERSEDED_BY_AMENDMENT', 'NEEDS_HUMAN', 'PAUSED')`,
        )
        .all() as Array<{ record_json: string }>;
      for (const row of chRows) {
        const rec = JSON.parse(row.record_json) as ChapterRunRecord;
        if (!rec.lastActiveStage && rec.stage !== "CREATED") {
          rec.lastActiveStage = rec.stage;
        }
        rec.stage = "PAUSED";
        this.saveChapterRun(rec);
      }

      const drRows = this.db
        .prepare(
          `SELECT record_json FROM dreaming_runs
           WHERE stage NOT IN ('COMMITTED', 'ABORTED', 'PAUSED')`,
        )
        .all() as Array<{ record_json: string }>;
      for (const row of drRows) {
        const rec = JSON.parse(row.record_json) as DreamingRunRecord;
        if (!rec.lastActiveStage && rec.stage !== "CREATED") {
          rec.lastActiveStage = rec.stage;
        }
        rec.stage = "PAUSED";
        this.saveDreamingRun(rec);
      }
    } catch {
      // Safe no-op on fresh DB
    }
  }

  /**
   * Self-heals any temporal_facts rows where an LLM omitted the `custom_facet:` prefix
   * for a registered facetKey, and closes older overlapping single-value windows.
   */
  private reconcileLegacyFacetPredicates(): void {
    try {
      const facets = this.getFacetRegistry();
      const facetsByKey = new Map(facets.map((f) => [f.facetKey, f]));

      this.withTransaction(() => {
        // 1. Heal misclassified entity types (e.g. loc_*/doc_*/item_*/org_* saved as character)
        const entRows = this.db
          .prepare("SELECT id, canonical_name, type FROM entities")
          .all() as Array<{ id: string; canonical_name: string; type: string }>;
        for (const ent of entRows) {
          const canonicalType = inferCanonicalEntityType(
            ent.id,
            ent.canonical_name,
            ent.type,
          );
          if (canonicalType !== ent.type) {
            this.db
              .prepare("UPDATE entities SET type = ? WHERE id = ?")
              .run(canonicalType, ent.id);
          }
        }

        // 2. Heal wild predicates & self-referential object_entity_id on custom_facet:*
        const predRows = this.db
          .prepare("SELECT DISTINCT predicate FROM temporal_facts")
          .all() as Array<{ predicate: string }>;
        for (const pr of predRows) {
          const norm = normalizeCanonicalPredicate(pr.predicate, facetsByKey);
          if (norm !== pr.predicate) {
            this.db
              .prepare("UPDATE temporal_facts SET predicate = ? WHERE predicate = ?")
              .run(norm, pr.predicate);
          }
        }
        this.db
          .prepare(
            "UPDATE temporal_facts SET object_entity_id = NULL WHERE predicate LIKE 'custom_facet:%' AND object_entity_id = subject_id",
          )
          .run();

        for (const [key, def] of facetsByKey.entries()) {
          const canonicalPred = `custom_facet:${key}`;
          this.db
            .prepare(
              "UPDATE temporal_facts SET predicate = ? WHERE predicate = ?",
            )
            .run(canonicalPred, key);

          if (def.cardinality === "single") {
            const openRows = this.db
              .prepare(
                `SELECT id, subject_id, valid_from_chapter
                 FROM temporal_facts
                 WHERE predicate = ? AND valid_to_chapter IS NULL
                 ORDER BY subject_id ASC, valid_from_chapter ASC`,
              )
              .all(canonicalPred) as Array<{
              id: string;
              subject_id: string;
              valid_from_chapter: number;
            }>;

            const bySubject = new Map<
              string,
              Array<{ id: string; valid_from_chapter: number }>
            >();
            for (const r of openRows) {
              const list = bySubject.get(r.subject_id) ?? [];
              list.push(r);
              bySubject.set(r.subject_id, list);
            }

            for (const list of bySubject.values()) {
              if (list.length <= 1) continue;
              for (let i = 0; i < list.length - 1; i++) {
                const curr = list[i]!;
                const next = list[i + 1]!;
                this.db
                  .prepare(
                    "UPDATE temporal_facts SET valid_to_chapter = ? WHERE id = ?",
                  )
                  .run(next.valid_from_chapter, curr.id);
              }
            }
          }
        }
      });
    } catch {
      // Safe no-op on fresh uninitialized DB
    }
  }

  close(): void {
    if (!this._isOpen) return;
    this._isOpen = false;
    this.db.close();
  }

  /**
   * Re-entrant single-writer ACID transaction wrapper.
   */
  withTransaction<T>(fn: () => T): T {
    if (!this._isOpen) {
      throw new Error("Cannot execute transaction: database is closed");
    }
    if (this.txDepth > 0) {
      this.txDepth++;
      try {
        return fn();
      } finally {
        this.txDepth--;
      }
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.txDepth = 1;
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure if already rolled back
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  // ==========================================================================
  // Singleton Metadata & Layer 1 / 1.5 Reads
  // ==========================================================================

  private getSingleton<T>(key: string): T | undefined {
    const row = this.db
      .prepare("SELECT value_json FROM singleton_meta WHERE key = ?")
      .get(key) as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as T) : undefined;
  }

  setSingleton(key: string, value: unknown, chapter: number): void {
    this.db
      .prepare(
        `INSERT INTO singleton_meta (key, value_json, updated_at_chapter, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at_chapter = excluded.updated_at_chapter,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), chapter, Date.now());
  }

  getOutlineProjectionState(): OutlineProjectionState | undefined {
    return this.getSingleton<OutlineProjectionState>("accepted_outline_projection");
  }

  saveOutlineProjectionState(state: OutlineProjectionState): void {
    this.setSingleton("accepted_outline_projection", state, state.updatedAtChapter);
  }

  getConstitution(): ConstitutionRecord | undefined {
    return this.getSingleton<ConstitutionRecord>("constitution");
  }

  getAuthorProfile(): AuthorProfile | undefined {
    return this.getSingleton<AuthorProfile>("author_profile");
  }

  getBookRoadmap(): BookRoadmap | undefined {
    return this.getSingleton<BookRoadmap>("book_roadmap");
  }

  getPendingDiegeticBridges(): string[] {
    return this.getSingleton<string[]>("pending_diegetic_bridges") ?? [];
  }

  appendPendingDiegeticBridges(
    bridges: string[],
    asOfChapter: number,
  ): string[] {
    const cleanNew = bridges
      .map((b) => b.trim())
      .filter((b) => b.length >= 6);
    if (cleanNew.length === 0) return this.getPendingDiegeticBridges();
    const merged = Array.from(
      new Set([...this.getPendingDiegeticBridges(), ...cleanNew]),
    ).slice(-12);
    this.setSingleton("pending_diegetic_bridges", merged, asOfChapter);
    return merged;
  }

  getCanonicalDetailLocks(): CanonicalDetailLock[] {
    const all =
      this.getSingleton<CanonicalDetailLock[]>("canonical_detail_locks") ?? [];
    return all.filter(
      (lock) =>
        lock.validToChapter === undefined &&
        !lock.supersededBy &&
        this.isObjectiveDetailFact(lock.detailFact),
    );
  }

  private isObjectiveDetailFact(text: string): boolean {
    const clean = text.trim();
    return clean.length >= 4 && clean.length <= 180;
  }

  private normalizeEvidenceText(text: string): string {
    return text.replace(/[\s“”"‘’'「」《》…—\-·,.，。！？；：]/g, "");
  }

  upsertCanonicalDetailLocks(
    incoming: CanonicalDetailLock[],
    asOfChapter: number,
  ): CanonicalDetailLock[] {
    const all =
      this.getSingleton<CanonicalDetailLock[]>("canonical_detail_locks") ?? [];
    const byId = new Map(all.map((lock) => [lock.lockId, { ...lock }]));
    const activeByKey = new Map<string, CanonicalDetailLock>();
    const makeKey = (l: CanonicalDetailLock): string =>
      `${(l.subjectEntityId ?? l.subjectName).trim().toLowerCase()}::${l.category}`;
    for (const lock of this.getCanonicalDetailLocks()) {
      activeByKey.set(makeKey(lock), lock);
    }

    for (const candidate of incoming) {
      const subject = candidate.subjectName.trim();
      const fact = candidate.detailFact.trim();
      const quote = candidate.evidenceQuote?.trim() ?? "";
      const sourceChapter = Math.round(
        candidate.validFromChapter ?? candidate.sourceChapter,
      );
      if (
        subject.length < 2 ||
        !this.isObjectiveDetailFact(fact) ||
        quote.length < 4 ||
        sourceChapter < 1
      ) {
        continue;
      }
      const source = this.getChapter(sourceChapter);
      if (!source) continue;
      const compactQuote = this.normalizeEvidenceText(quote);
      const compactSource = this.normalizeEvidenceText(source.content);
      if (compactQuote.length < 4 || !compactSource.includes(compactQuote)) {
        continue;
      }

      const key = makeKey(candidate);
      const previous = activeByKey.get(key);
      const next: CanonicalDetailLock = {
        ...candidate,
        subjectName: subject,
        detailFact: fact,
        evidenceQuote: quote,
        sourceChapter,
        validFromChapter: sourceChapter,
        updatedAt: Date.now(),
      };
      if (
        previous &&
        this.normalizeEvidenceText(previous.detailFact) ===
          this.normalizeEvidenceText(fact)
      ) {
        continue;
      }
      if (previous) {
        byId.set(previous.lockId, {
          ...previous,
          validToChapter: Math.max(previous.sourceChapter, sourceChapter - 1),
          supersededBy: next.lockId,
          updatedAt: Date.now(),
        });
      }
      byId.set(next.lockId, next);
      activeByKey.set(key, next);
    }

    const merged = Array.from(byId.values())
      .sort((a, b) => a.sourceChapter - b.sourceChapter)
      .slice(-80);
    this.setSingleton("canonical_detail_locks", merged, asOfChapter);
    return this.getCanonicalDetailLocks();
  }

  getNextArcSteeringPatch(): NextArcSteeringPatch | undefined {
    return this.getSingleton<NextArcSteeringPatch>("next_arc_steering_patch");
  }

  getNarrativeObligations(): NarrativeObligation[] {
    return (
      this.getSingleton<NarrativeObligation[]>("narrative_obligations") ?? []
    );
  }

  upsertNarrativeObligations(
    incoming: NarrativeObligation[],
    asOfChapter: number,
  ): NarrativeObligation[] {
    const byId = new Map(
      this.getNarrativeObligations().map((item) => [item.obligationId, item]),
    );
    for (const obligation of incoming) {
      const previous = byId.get(obligation.obligationId);
      byId.set(obligation.obligationId, {
        ...previous,
        ...obligation,
        updatedAt: Date.now(),
      });
    }
    const merged = Array.from(byId.values())
      .sort((a, b) => a.dueByChapter - b.dueByChapter)
      .slice(-40);
    this.setSingleton("narrative_obligations", merged, asOfChapter);
    return merged;
  }

  saveNextArcSteeringPatch(
    patch: NextArcSteeringPatch,
    asOfChapter: number,
  ): void {
    this.setSingleton("next_arc_steering_patch", patch, asOfChapter);
  }

  getTropeFingerprintLedger(): TropeFingerprintLedger | undefined {
    return this.getSingleton<TropeFingerprintLedger>("trope_fingerprint_ledger");
  }

  saveTropeFingerprintLedger(
    ledger: TropeFingerprintLedger,
    asOfChapter: number,
  ): void {
    this.setSingleton("trope_fingerprint_ledger", ledger, asOfChapter);
  }

  getQualityEcg(): QualityEcgPoint[] {
    return this.getSingleton<QualityEcgPoint[]>("quality_ecg") ?? [];
  }

  appendQualityEcgPoint(
    point: QualityEcgPoint,
    asOfChapter: number,
  ): QualityEcgPoint[] {
    const existing = this.getQualityEcg().filter((p) => p.runId !== point.runId);
    const updated = [...existing, point].sort(
      (a, b) => a.chapterRange[0] - b.chapterRange[0] || a.createdAt - b.createdAt,
    );
    this.setSingleton("quality_ecg", updated, asOfChapter);
    return updated;
  }

  getScaleAlerts(): string[] {
    return this.getSingleton<string[]>("scale_alerts") ?? [];
  }

  getOutlineChapterCards(): ChapterOutlineCard[] {
    return this.getSingleton<ChapterOutlineCard[]>("outline_chapter_cards") ?? [];
  }

  getOutlineChapterCard(chapterNumber: number): ChapterOutlineCard | undefined {
    return this.getOutlineChapterCards().find(
      (c) => c.chapterNumber === chapterNumber,
    );
  }

  upsertOutlineChapterCards(
    cards: ChapterOutlineCard[],
    asOfChapter: number,
  ): void {
    const map = new Map<number, ChapterOutlineCard>();
    for (const c of this.getOutlineChapterCards()) {
      map.set(c.chapterNumber, c);
    }
    for (const c of cards) {
      map.set(c.chapterNumber, c);
    }
    const merged = Array.from(map.values()).sort(
      (a, b) => a.chapterNumber - b.chapterNumber,
    );
    this.setSingleton("outline_chapter_cards", merged, asOfChapter);
  }

  deleteFutureOutlineCards(fromChapter: number, asOfChapter?: number): number {
    const existing = this.getOutlineChapterCards();
    const kept = existing.filter((c) => c.chapterNumber < fromChapter);
    const removed = existing.length - kept.length;
    if (removed > 0) {
      this.setSingleton(
        "outline_chapter_cards",
        kept,
        asOfChapter ?? Math.max(0, fromChapter - 1),
      );
    }
    return removed;
  }

  deleteFutureArcPlans(fromChapter: number): number {
    const all = this.getArcPlans();
    const toDelete = all.filter((a) => a.chapterRange[0] >= fromChapter);
    if (toDelete.length === 0) return 0;
    const stmt = this.db.prepare("DELETE FROM arc_plans WHERE arc_id = ?");
    for (const arc of toDelete) {
      stmt.run(arc.arcId);
    }
    return toDelete.length;
  }

  getOutlineLookaheadCandidates(): OutlineLookaheadCandidateRecord[] {
    return (
      this.getSingleton<OutlineLookaheadCandidateRecord[]>(
        "outline_lookahead_candidates",
      ) ?? []
    );
  }

  upsertOutlineLookaheadCandidate(
    candidate: OutlineLookaheadCandidateRecord,
    asOfChapter: number,
  ): void {
    const list = this.getOutlineLookaheadCandidates().filter(
      (item) => item.arcId !== candidate.arcId,
    );
    list.push(candidate);
    this.setSingleton("outline_lookahead_candidates", list, asOfChapter);
  }

  deleteOutlineLookaheadCandidate(arcId: string, asOfChapter: number): void {
    const list = this.getOutlineLookaheadCandidates().filter(
      (item) => item.arcId !== arcId,
    );
    this.setSingleton("outline_lookahead_candidates", list, asOfChapter);
  }

  getOutlineRegistry(): OutlineRegistry | undefined {
    return this.getSingleton<OutlineRegistry>("outline_registry");
  }

  saveOutlineRegistry(registry: OutlineRegistry, asOfChapter?: number): void {
    this.setSingleton(
      "outline_registry",
      registry,
      asOfChapter ?? registry.updatedAtChapter,
    );
  }

  getArcReconciliations(): ArcReconciliationReport[] {
    return (
      this.getSingleton<ArcReconciliationReport[]>("arc_reconciliations") ?? []
    );
  }

  upsertArcReconciliation(report: ArcReconciliationReport): void {
    const list = this.getArcReconciliations().filter(
      (r) => r.arcId !== report.arcId,
    );
    list.push(report);
    list.sort((a, b) => a.chapterRange[0] - b.chapterRange[0]);
    this.setSingleton(
      "arc_reconciliations",
      list,
      report.reconciledAtChapter,
    );
  }

  getVolumeReconciliations(): VolumeReconciliationReport[] {
    return (
      this.getSingleton<VolumeReconciliationReport[]>("volume_reconciliations") ?? []
    );
  }

  upsertVolumeReconciliation(report: VolumeReconciliationReport): void {
    const list = this.getVolumeReconciliations().filter(
      (r) => r.volumeNumber !== report.volumeNumber,
    );
    list.push(report);
    list.sort((a, b) => a.volumeNumber - b.volumeNumber);
    this.setSingleton(
      "volume_reconciliations",
      list,
      report.reconciledAtChapter,
    );
  }

  getTimeDriftTriggeredArcs(): string[] {
    return this.getSingleton<string[]>("time_drift_triggered_arcs") ?? [];
  }

  markTimeDriftTriggeredArc(arcId: string, asOfChapter: number): void {
    const existing = new Set(this.getTimeDriftTriggeredArcs());
    existing.add(arcId);
    this.setSingleton(
      "time_drift_triggered_arcs",
      Array.from(existing),
      asOfChapter,
    );
  }

  saveArcPlans(arcs: ArcPlan[]): void {
    this.withTransaction(() => {
      for (const ap of arcs) {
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
    });
  }

  getFacetRegistry(): FacetDefinition[] {
    const rows = this.db
      .prepare("SELECT definition_json FROM facet_registry ORDER BY facet_key ASC")
      .all() as Array<{ definition_json: string }>;
    return rows.map((r) => JSON.parse(r.definition_json) as FacetDefinition);
  }

  getVolumePlans(): VolumePlan[] {
    const rows = this.db
      .prepare("SELECT plan_json FROM volume_plans ORDER BY volume_number ASC")
      .all() as Array<{ plan_json: string }>;
    return rows.map((r) => JSON.parse(r.plan_json) as VolumePlan);
  }

  getArcPlans(volumeNumber?: number): ArcPlan[] {
    const rows =
      volumeNumber !== undefined
        ? (this.db
            .prepare("SELECT plan_json FROM arc_plans WHERE volume_number = ?")
            .all(volumeNumber) as Array<{ plan_json: string }>)
        : (this.db
            .prepare("SELECT plan_json FROM arc_plans")
            .all() as Array<{ plan_json: string }>);
    const parsed = rows
      .map((r) => JSON.parse(r.plan_json) as ArcPlan)
      .sort((a, b) => {
        if (a.volumeNumber !== b.volumeNumber) {
          return a.volumeNumber - b.volumeNumber;
        }
        const startDiff = (a.chapterRange?.[0] ?? 0) - (b.chapterRange?.[0] ?? 0);
        if (startDiff !== 0) return startDiff;
        if (a.arcOrder !== undefined && b.arcOrder !== undefined) {
          return a.arcOrder - b.arcOrder;
        }
        return a.arcId.localeCompare(b.arcId, undefined, { numeric: true });
      });
    // If an unexecuted pre-sketched ghost arc shares the exact chapterRange of a committed/executed arc
    // in the same volume, keep only the authoritative executed arc.
    const byRangeKey = new Map<string, ArcPlan>();
    for (const arc of parsed) {
      const key = `${arc.volumeNumber}::${arc.chapterRange?.[0] ?? 0}..${arc.chapterRange?.[1] ?? 0}`;
      const prev = byRangeKey.get(key);
      if (!prev) {
        byRangeKey.set(key, arc);
        continue;
      }
      const prevExecuted =
        Boolean(prev.reconciliationStatus) && prev.reconciliationStatus !== "pending";
      const currExecuted =
        Boolean(arc.reconciliationStatus) && arc.reconciliationStatus !== "pending";
      if (currExecuted && !prevExecuted) {
        byRangeKey.set(key, arc);
      } else if (currExecuted === prevExecuted && (arc.arcOrder ?? 0) >= (prev.arcOrder ?? 0)) {
        byRangeKey.set(key, arc);
      }
    }
    return Array.from(byRangeKey.values());
  }

  // ==========================================================================
  // Layer 0 & Layer 4 Reads
  // ==========================================================================

  getLatestCommittedChapterNumber(): number {
    const projection = this.getOutlineProjectionState();
    if (projection) {
      return projection.chapters.reduce(
        (max, record) => Math.max(max, record.chapter.chapterNumber),
        0,
      );
    }
    const row = this.db
      .prepare("SELECT MAX(chapter_number) AS max_ch FROM chapters")
      .get() as { max_ch: number | null } | undefined;
    return row?.max_ch ?? 0;
  }

  getChapter(chapterNumber: number): ChapterRecord | undefined {
    const projected = this.getOutlineProjectionState()?.chapters.find(
      (record) => record.chapter.chapterNumber === chapterNumber,
    );
    if (projected) return projected.chapter;
    if (this.getOutlineProjectionState()) return undefined;
    const row = this.db
      .prepare("SELECT * FROM chapters WHERE chapter_number = ?")
      .get(chapterNumber) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      chapterNumber: Number(row.chapter_number),
      volumeNumber: Number(row.volume_number),
      arcId: String(row.arc_id),
      title: String(row.title),
      content: String(row.content),
      wordCount: Number(row.word_count),
      storyTime: JSON.parse(String(row.story_time_json)),
      exitAnchor: JSON.parse(String(row.exit_anchor_json)),
      contentHash: String(row.content_hash),
      createdAt: Number(row.created_at),
    };
  }

  getRecentChapters(count: number, beforeOrAtChapter?: number): ChapterRecord[] {
    const maxCh = beforeOrAtChapter ?? this.getLatestCommittedChapterNumber();
    if (this.getOutlineProjectionState()) {
      return this.listChapters()
        .filter((chapter) => chapter.chapterNumber <= maxCh)
        .slice(-count);
    }
    const rows = this.db
      .prepare(
        `SELECT chapter_number FROM chapters
         WHERE chapter_number <= ?
         ORDER BY chapter_number DESC
         LIMIT ?`,
      )
      .all(maxCh, count) as Array<{ chapter_number: number }>;
    return rows
      .map((r) => this.getChapter(Number(r.chapter_number))!)
      .reverse();
  }

  listChapters(): ChapterRecord[] {
    const projection = this.getOutlineProjectionState();
    if (projection) {
      return projection.chapters
        .map((record) => record.chapter)
        .sort((left, right) => left.chapterNumber - right.chapterNumber);
    }
    const rows = this.db
      .prepare("SELECT chapter_number FROM chapters ORDER BY chapter_number ASC")
      .all() as Array<{ chapter_number: number }>;
    return rows
      .map((r) => this.getChapter(Number(r.chapter_number)))
      .filter((c): c is ChapterRecord => c !== undefined);
  }

  saveManualChapterEdit(
    chapterNumber: number,
    title: string,
    content: string,
  ): ChapterRecord | undefined {
    return this.withTransaction(() => {
      const existing = this.getChapter(chapterNumber);
      if (!existing) return undefined;
      const cleanTitle = title.trim() || existing.title;
      const cleanBody = content.trim();
      const newHash = sha256Hex(cleanBody);
      this.db
        .prepare(
          "UPDATE chapters SET title = ?, content = ?, word_count = ?, content_hash = ? WHERE chapter_number = ?",
        )
        .run(cleanTitle, cleanBody, cleanBody.length, newHash, chapterNumber);

      const padded = String(chapterNumber).padStart(4, "0");
      this.commitCoordinator.enqueueOutboxInTx(
        "chapter",
        String(chapterNumber),
        `chapters/chapter-${padded}.md`,
        `# 第${chapterNumber}章 ${cleanTitle}\n\n${cleanBody}\n`,
      );

      return this.getChapter(chapterNumber);
    });
  }

  /**
   * Single-writer ACID transaction for Class-A surgical chapter repairs.
   * Reads the authoritative chapter text inside the transaction, runs the pure patcher
   * (e.g. `applySafeStyleReplacements`), and atomically updates `chapters.content`,
   * `word_count`, `content_hash`, and `export_outbox` only when >= 1 patch succeeded.
   */
  applySurgicalChapterPatchInTx<
    T extends { content: string; applied: unknown[] },
  >(
    chapterNumber: number,
    patcher: (currentContent: string, chapter: ChapterRecord) => T,
  ): { updatedChapter?: ChapterRecord; patchResult?: T } {
    return this.withTransaction(() => {
      const existing = this.getChapter(chapterNumber);
      if (!existing) return {};
      const patchResult = patcher(existing.content, existing);
      if (
        patchResult.applied.length === 0 ||
        patchResult.content === existing.content
      ) {
        return { updatedChapter: existing, patchResult };
      }

      const cleanBody = patchResult.content.trim();
      const newHash = sha256Hex(cleanBody);
      this.db
        .prepare(
          "UPDATE chapters SET content = ?, word_count = ?, content_hash = ? WHERE chapter_number = ?",
        )
        .run(cleanBody, cleanBody.length, newHash, chapterNumber);

      const padded = String(chapterNumber).padStart(4, "0");
      this.commitCoordinator.enqueueOutboxInTx(
        "chapter",
        String(chapterNumber),
        `chapters/chapter-${padded}.md`,
        `# 第${chapterNumber}章 ${existing.title}\n\n${cleanBody}\n`,
      );

      return {
        updatedChapter: this.getChapter(chapterNumber),
        patchResult,
      };
    });
  }

  listChapterDigests(chapterRange?: [number, number]): ChapterDigestRecord[] {
    const projection = this.getOutlineProjectionState();
    if (projection) {
      return projection.chapters
        .map((record) => record.digest)
        .filter((digest) =>
          chapterRange
            ? digest.chapterNumber >= chapterRange[0] && digest.chapterNumber <= chapterRange[1]
            : true,
        );
    }
    const rows = chapterRange
      ? (this.db
          .prepare(
            `SELECT digest_json FROM chapter_digests
             WHERE chapter_number >= ? AND chapter_number <= ?
             ORDER BY chapter_number ASC`,
          )
          .all(chapterRange[0], chapterRange[1]) as Array<{ digest_json: string }>)
      : (this.db
          .prepare("SELECT digest_json FROM chapter_digests ORDER BY chapter_number ASC")
          .all() as Array<{ digest_json: string }>);
    return rows.map((r) => JSON.parse(r.digest_json) as ChapterDigestRecord);
  }

  listArcSummaries(): ArcSummaryRecord[] {
    const rows = this.db
      .prepare("SELECT summary_json FROM arc_summaries ORDER BY created_at_chapter ASC")
      .all() as Array<{ summary_json: string }>;
    return rows.map((r) => JSON.parse(r.summary_json) as ArcSummaryRecord);
  }

  listVolumeSummaries(): VolumeSummaryRecord[] {
    const rows = this.db
      .prepare("SELECT summary_json FROM volume_summaries ORDER BY volume_number ASC")
      .all() as Array<{ summary_json: string }>;
    return rows.map((r) => JSON.parse(r.summary_json) as VolumeSummaryRecord);
  }

  // ==========================================================================
  // Layer 2 & Layer 3 Reads (Temporal Canon & Wiki)
  // ==========================================================================

  private mapEntityRow(row: Record<string, unknown>): EntityRecord {
    const scopeVol =
      row.scope_volume === null || row.scope_volume === undefined
        ? undefined
        : Number(row.scope_volume);
    const gender = row.gender
      ? (String(row.gender) as EntityRecord["gender"])
      : undefined;
    return {
      id: String(row.id),
      type: row.type as EntityRecord["type"],
      canonicalName: String(row.canonical_name),
      aliases: JSON.parse(String(row.aliases_json)) as string[],
      ...(gender ? { gender } : {}),
      tier: row.tier as EntityRecord["tier"],
      lifecycle: row.lifecycle as EntityRecord["lifecycle"],
      homeRegionId: row.home_region_id ? String(row.home_region_id) : undefined,
      ...(scopeVol !== undefined && Number.isFinite(scopeVol)
        ? { scopeVolume: scopeVol }
        : {}),
      firstSeenChapter: Number(row.first_seen_chapter),
      lastSeenChapter: Number(row.last_seen_chapter),
      briefCard: String(row.brief_card),
    };
  }

  getEntityById(id: string): EntityRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM entities WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const entity = this.mapEntityRow(row);
    const projectedLifecycle = this.getOutlineProjectionState()?.entityLifecycleById[id];
    return projectedLifecycle ? { ...entity, lifecycle: projectedLifecycle } : entity;
  }

  findEntityByIdOrName(query: string): EntityRecord | undefined {
    const byId = this.getEntityById(query);
    if (byId) return byId;
    const normalized = query.trim().toLowerCase();
    const all = this.listEntities();
    return all.find(
      (e) =>
        e.canonicalName.toLowerCase() === normalized ||
        e.aliases.some((a) => a.toLowerCase() === normalized) ||
        e.canonicalName.toLowerCase().includes(normalized),
    );
  }

  listEntities(filter?: {
    type?: EntityRecord["type"];
    lifecycle?: EntityRecord["lifecycle"];
  }): EntityRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM entities ${filter?.type ? "WHERE type = ?" : ""} ORDER BY first_seen_chapter ASC, id ASC`,
      )
      .all(...(filter?.type ? [filter.type] : [])) as Array<Record<string, unknown>>;
    const lifecycleOverrides = this.getOutlineProjectionState()?.entityLifecycleById ?? {};
    return rows
      .map((row) => this.mapEntityRow(row))
      .map((entity) => ({
        ...entity,
        lifecycle: lifecycleOverrides[entity.id] ?? entity.lifecycle,
      }))
      .filter((entity) => !filter?.lifecycle || entity.lifecycle === filter.lifecycle);
  }

  listTemporalFacts(filter?: {
    subjectId?: string;
    predicate?: string;
    atChapter?: number;
    includeHistorical?: boolean;
    source?: "canon" | "projection";
  }): TemporalFactRecord[] {
    const projection = filter?.source === "canon"
      ? undefined
      : this.getOutlineProjectionState();
    if (projection) {
      return projection.facts
        .filter((fact) => !filter?.subjectId || fact.subjectId === filter.subjectId)
        .filter((fact) => !filter?.predicate || fact.predicate === filter.predicate)
        .filter((fact) =>
          filter?.atChapter !== undefined
            ? fact.validFromChapter <= filter.atChapter &&
              (fact.validToChapter === null || fact.validToChapter > filter.atChapter)
            : filter?.includeHistorical || fact.validToChapter === null,
        )
        .sort((left, right) => left.validFromChapter - right.validFromChapter || left.id.localeCompare(right.id));
    }
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter?.subjectId) {
      clauses.push("subject_id = ?");
      params.push(filter.subjectId);
    }
    if (filter?.predicate) {
      clauses.push("predicate = ?");
      params.push(filter.predicate);
    }
    if (filter?.atChapter !== undefined) {
      clauses.push(
        "valid_from_chapter <= ? AND (valid_to_chapter IS NULL OR valid_to_chapter > ?)",
      );
      params.push(filter.atChapter, filter.atChapter);
    } else if (!filter?.includeHistorical) {
      clauses.push("valid_to_chapter IS NULL");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM temporal_facts ${where} ORDER BY valid_from_chapter ASC, id ASC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      subjectId: String(row.subject_id),
      predicate: String(row.predicate) as FactPredicate,
      objectEntityId: row.object_entity_id ? String(row.object_entity_id) : undefined,
      value: JSON.parse(String(row.value_json)) as DomainJsonValue,
      validFromChapter: Number(row.valid_from_chapter),
      validToChapter:
        row.valid_to_chapter === null || row.valid_to_chapter === undefined
          ? null
          : Number(row.valid_to_chapter),
      provenance: {
        sourceChapter: Number(row.source_chapter),
        evidenceQuote: String(row.evidence_quote),
      },
    }));
  }

  listForeshadowing(filter?: {
    status?: ForeshadowingRecord["status"];
    priority?: ForeshadowingRecord["priority"];
    source?: "canon" | "projection";
  }): ForeshadowingRecord[] {
    const projection = filter?.source === "canon"
      ? undefined
      : this.getOutlineProjectionState();
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.status && !projection) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter?.priority && !projection) {
      clauses.push("priority = ?");
      params.push(filter.priority);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM foreshadowing_ledger ${where} ORDER BY planted_chapter ASC, id ASC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    const records = rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      type: row.type as ForeshadowingRecord["type"],
      plantedChapter: Number(row.planted_chapter),
      plantedSummary: String(row.planted_summary),
      involvedEntityIds: JSON.parse(String(row.involved_entity_ids_json)) as string[],
      expectedPayoffMinChapter:
        row.expected_payoff_min_chapter !== null &&
        row.expected_payoff_min_chapter !== undefined
          ? Number(row.expected_payoff_min_chapter)
          : undefined,
      expectedPayoffMaxChapter:
        row.expected_payoff_max_chapter !== null &&
        row.expected_payoff_max_chapter !== undefined
          ? Number(row.expected_payoff_max_chapter)
          : undefined,
      expectedArcHint: row.expected_arc_hint ? String(row.expected_arc_hint) : undefined,
      isMisdirection: Boolean(row.is_misdirection),
      underlyingTruth: row.underlying_truth ? String(row.underlying_truth) : undefined,
      status: row.status as ForeshadowingRecord["status"],
      priority: row.priority as ForeshadowingRecord["priority"],
      updates: JSON.parse(String(row.updates_json)),
    })) as ForeshadowingRecord[];
    if (projection) {
      const byId = new Map(records.map((record) => [record.id, record] as const));
      for (const [id, override] of Object.entries(projection.foreshadowingById)) {
        byId.set(id, override);
      }
      return Array.from(byId.values())
        .filter((record) => !filter?.status || record.status === filter.status)
        .filter((record) => !filter?.priority || record.priority === filter.priority)
        .sort((left, right) => left.plantedChapter - right.plantedChapter || left.id.localeCompare(right.id));
    }
    return records;
  }

  listTimelineEvents(chapterRange?: [number, number]): TimelineEventRecord[] {
    const projection = this.getOutlineProjectionState();
    if (projection) {
      return projection.chapters
        .flatMap((record) => record.timelineEvents)
        .filter((event) =>
          chapterRange ? event.chapter >= chapterRange[0] && event.chapter <= chapterRange[1] : true,
        )
        .sort((left, right) => left.chapter - right.chapter || left.id.localeCompare(right.id));
    }
    const rows = chapterRange
      ? (this.db
          .prepare(
            `SELECT * FROM timeline_events
             WHERE chapter >= ? AND chapter <= ?
             ORDER BY chapter ASC, id ASC`,
          )
          .all(chapterRange[0], chapterRange[1]) as Array<Record<string, unknown>>)
      : (this.db
          .prepare("SELECT * FROM timeline_events ORDER BY chapter ASC, id ASC")
          .all() as Array<Record<string, unknown>>);
    return rows.map((row) => ({
      id: String(row.id),
      chapter: Number(row.chapter),
      storyTime: JSON.parse(String(row.story_time_json)),
      summary: String(row.summary),
      participantIds: JSON.parse(String(row.participant_ids_json)) as string[],
      locationId: row.location_id ? String(row.location_id) : undefined,
      causalParentIds: JSON.parse(String(row.causal_parent_ids_json)) as string[],
      weight: Number(row.weight) as TimelineEventRecord["weight"],
      facetTargetKeys: JSON.parse(String(row.facet_target_keys_json ?? "[]")) as string[],
    }));
  }

  getWikiPage(entityId: string): WikiPageRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM wiki_pages WHERE entity_id = ?")
      .get(entityId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      entityId: String(row.entity_id),
      pageType: row.page_type as WikiPageRecord["pageType"],
      contentMarkdown: String(row.content_markdown),
      personalityPhases: JSON.parse(String(row.personality_phases_json)),
      tokenEstimate: Number(row.token_estimate),
      updatedAtChapter: Number(row.updated_at_chapter),
      contentHash: String(row.content_hash),
    };
  }

  listWikiPages(): WikiPageRecord[] {
    const rows = this.db
      .prepare("SELECT entity_id FROM wiki_pages ORDER BY entity_id ASC")
      .all() as Array<{ entity_id: string }>;
    return rows.map((r) => this.getWikiPage(r.entity_id)!);
  }

  // ==========================================================================
  // Staging & Finite State Machine Persistence
  // ==========================================================================

  saveBlueprintRun(record: BlueprintRunRecord): void {
    record.updatedAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO blueprint_runs
          (run_id, mode, base_chapter, trigger_source, stage, record_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           stage = excluded.stage,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.runId,
        record.mode,
        record.baseChapter ?? 0,
        record.triggerSource ?? "author",
        record.stage,
        JSON.stringify(record),
        record.createdAt,
        record.updatedAt,
      );
  }

  getBlueprintRun(runId: string): BlueprintRunRecord | undefined {
    const row = this.db
      .prepare("SELECT record_json FROM blueprint_runs WHERE run_id = ?")
      .get(runId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as BlueprintRunRecord) : undefined;
  }

  getActiveBlueprintRun(): BlueprintRunRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT record_json FROM blueprint_runs
         WHERE stage NOT IN ('COMMITTED', 'ABORTED')
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get() as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as BlueprintRunRecord) : undefined;
  }

  listBlueprintRuns(): BlueprintRunRecord[] {
    const rows = this.db
      .prepare("SELECT record_json FROM blueprint_runs ORDER BY updated_at DESC")
      .all() as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as BlueprintRunRecord);
  }

  hasCommittedGenesis(): boolean {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM blueprint_runs
         WHERE mode = 'genesis' AND stage = 'COMMITTED'`,
      )
      .get() as { cnt: number };
    return (row?.cnt ?? 0) > 0 || this.getConstitution() !== undefined;
  }

  saveChapterRun(record: ChapterRunRecord): void {
    record.updatedAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO chapter_runs
          (run_id, chapter_number, volume_number, arc_id, stage, record_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           stage = excluded.stage,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.runId,
        record.chapterNumber,
        record.volumeNumber,
        record.arcId,
        record.stage,
        JSON.stringify(record),
        record.createdAt,
        record.updatedAt,
      );
  }

  getChapterRun(runId: string): ChapterRunRecord | undefined {
    const row = this.db
      .prepare("SELECT record_json FROM chapter_runs WHERE run_id = ?")
      .get(runId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as ChapterRunRecord) : undefined;
  }

  getActiveChapterRun(): ChapterRunRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT record_json FROM chapter_runs
         WHERE stage NOT IN ('COMMITTED', 'ABORTED', 'SUPERSEDED_BY_AMENDMENT')
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get() as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as ChapterRunRecord) : undefined;
  }

  listChapterRuns(chapterNumber?: number): ChapterRunRecord[] {
    const rows =
      chapterNumber !== undefined
        ? (this.db
            .prepare(
              "SELECT record_json FROM chapter_runs WHERE chapter_number = ? ORDER BY updated_at DESC",
            )
            .all(chapterNumber) as Array<{ record_json: string }>)
        : (this.db
            .prepare("SELECT record_json FROM chapter_runs ORDER BY updated_at DESC")
            .all() as Array<{ record_json: string }>);
    return rows.map((r) => JSON.parse(r.record_json) as ChapterRunRecord);
  }

  saveDreamingRun(record: DreamingRunRecord): void {
    record.updatedAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO dreaming_runs
          (run_id, chapter_start, chapter_end, stage, record_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           stage = excluded.stage,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.runId,
        record.chapterRange[0],
        record.chapterRange[1],
        record.stage,
        JSON.stringify(record),
        record.createdAt,
        record.updatedAt,
      );
  }

  getDreamingRun(runId: string): DreamingRunRecord | undefined {
    const row = this.db
      .prepare("SELECT record_json FROM dreaming_runs WHERE run_id = ?")
      .get(runId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as DreamingRunRecord) : undefined;
  }

  getActiveDreamingRun(): DreamingRunRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT record_json FROM dreaming_runs
         WHERE stage NOT IN ('COMMITTED', 'ABORTED')
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get() as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as DreamingRunRecord) : undefined;
  }

  listDreamingRuns(): DreamingRunRecord[] {
    const rows = this.db
      .prepare("SELECT record_json FROM dreaming_runs ORDER BY updated_at DESC")
      .all() as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as DreamingRunRecord);
  }

  saveEvaluationRun(record: BookEvaluationRunRecord): void {
    record.updatedAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO evaluation_runs
          (run_id, stage, chapter_start, chapter_end, final_score, record_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           stage = excluded.stage,
           chapter_start = excluded.chapter_start,
           chapter_end = excluded.chapter_end,
           final_score = excluded.final_score,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.runId,
        record.stage,
        record.chapterRange[0],
        record.chapterRange[1],
        record.finalScore,
        JSON.stringify(record),
        record.createdAt,
        record.updatedAt,
      );
  }

  getEvaluationRun(runId: string): BookEvaluationRunRecord | undefined {
    const row = this.db
      .prepare("SELECT record_json FROM evaluation_runs WHERE run_id = ?")
      .get(runId) as { record_json: string } | undefined;
    return row
      ? (JSON.parse(row.record_json) as BookEvaluationRunRecord)
      : undefined;
  }

  listEvaluationRuns(): BookEvaluationRunRecord[] {
    const rows = this.db
      .prepare("SELECT record_json FROM evaluation_runs ORDER BY updated_at DESC")
      .all() as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as BookEvaluationRunRecord);
  }

  getLatestEvaluationRun(): BookEvaluationRunRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT record_json FROM evaluation_runs ORDER BY updated_at DESC LIMIT 1",
      )
      .get() as { record_json: string } | undefined;
    return row
      ? (JSON.parse(row.record_json) as BookEvaluationRunRecord)
      : undefined;
  }

  listCanonSnapshots(): CanonSnapshotRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM canon_snapshots ORDER BY created_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      snapshotId: String(r.snapshot_id),
      rewindToChapter: Number(r.rewind_to_chapter),
      fromChapter: Number(r.from_chapter),
      reason: String(r.reason),
      archivedPayloadJson: String(r.archived_payload_json),
      createdAt: Number(r.created_at),
    }));
  }


  // ==========================================================================
  // Multi-Table ACID Commit & Rewind Delegation (CanonCommitCoordinator)
  // ==========================================================================

  rewindCanonToChapter(rewindToChapter: number, reason: string): CanonSnapshotRecord {
    return this.commitCoordinator.rewindCanonToChapter(rewindToChapter, reason);
  }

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
    return this.commitCoordinator.commitBlueprintRun(runId, draft, options);
  }

  commitChapterRun(
    runId: string,
    chapter: ChapterRecord,
    proposal: ChapterMemoryProposal,
    options?: { enableTierBProseChunks?: boolean },
  ): ChapterRunRecord {
    return this.commitCoordinator.commitChapterRun(runId, chapter, proposal, options);
  }

  commitDreamingRun(runId: string, proposal: DreamingProposal): DreamingRunRecord {
    return this.commitCoordinator.commitDreamingRun(runId, proposal);
  }

  // ==========================================================================
  // Derived Search (FTS5 + Embedding Vector Storage)
  // ==========================================================================

  searchFts(
    query: string,
    options?: {
      tier?: "tier_a" | "tier_b";
      chapterRange?: [number, number];
      limit?: number;
    },
  ): FtsMatchRow[] {
    const tokens = query
      .trim()
      .split(/[\s,，。！？；：、/\\|]+/)
      .map((t) => t.replace(/["'*^()-]/g, "").trim())
      .filter((t) => t.length > 0);
    if (tokens.length === 0) return [];

    const ftsQuery = tokens.map((t) => `"${t}"`).join(" OR ");
    const limit = options?.limit ?? 10;

    try {
      const rows = this.db
        .prepare(
          `SELECT doc_id, tier, source_type, source_id, chapter_number, title, body
           FROM memory_fts
           WHERE memory_fts MATCH ?
           ORDER BY rank
           LIMIT ?`,
        )
        .all(ftsQuery, limit * 3) as Array<Record<string, unknown>>;

      return rows
        .map((r) => ({
          docId: String(r.doc_id),
          tier: r.tier as "tier_a" | "tier_b",
          sourceType: String(r.source_type),
          sourceId: String(r.source_id),
          chapterNumber: Number(r.chapter_number),
          title: String(r.title),
          body: String(r.body),
        }))
        .filter((row) => {
          if (options?.tier && row.tier !== options.tier) return false;
          if (
            options?.chapterRange &&
            (row.chapterNumber < options.chapterRange[0] ||
              row.chapterNumber > options.chapterRange[1])
          ) {
            return false;
          }
          return true;
        })
        .slice(0, limit);
    } catch {
      return [];
    }
  }

  listPendingEmbeddingDocs(
    modelSignature: string,
    limit: number,
  ): EmbeddingDocumentRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM embedding_vectors
         WHERE embedding_status = 'pending' OR model_signature != ?
         ORDER BY chapter_number ASC, doc_id ASC
         LIMIT ?`,
      )
      .all(modelSignature, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEmbeddingRow(r));
  }

  saveEmbeddingVector(
    docId: string,
    contentHash: string,
    modelSignature: string,
    vector: Float32Array,
  ): void {
    const bytes = new Uint8Array(
      vector.buffer,
      vector.byteOffset,
      vector.byteLength,
    );
    this.db
      .prepare(
        `UPDATE embedding_vectors
         SET embedding_status = 'ready',
             model_signature = ?,
             dimensions = ?,
             vector_blob = ?,
             updated_at = ?
         WHERE doc_id = ? AND content_hash = ?`,
      )
      .run(
        modelSignature,
        vector.length,
        bytes,
        Date.now(),
        docId,
        contentHash,
      );
  }

  listReadyEmbeddingDocs(options?: {
    tier?: "tier_a" | "tier_b";
    modelSignature?: string;
    chapterRange?: [number, number];
  }): EmbeddingDocumentRow[] {
    const clauses = ["embedding_status = 'ready'", "vector_blob IS NOT NULL"];
    const params: Array<string | number> = [];
    if (options?.tier) {
      clauses.push("tier = ?");
      params.push(options.tier);
    }
    if (options?.modelSignature) {
      clauses.push("model_signature = ?");
      params.push(options.modelSignature);
    }
    if (options?.chapterRange) {
      clauses.push("chapter_number >= ? AND chapter_number <= ?");
      params.push(options.chapterRange[0], options.chapterRange[1]);
    }
    const rows = this.db
      .prepare(`SELECT * FROM embedding_vectors WHERE ${clauses.join(" AND ")}`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEmbeddingRow(r));
  }

  getEmbeddingStats(modelSignature: string): {
    tierAReady: number;
    tierAPending: number;
    tierBReady: number;
    tierBPending: number;
    modelSignature: string;
  } {
    const count = (tier: "tier_a" | "tier_b", ready: boolean): number => {
      const sql = ready
        ? `SELECT COUNT(*) AS cnt FROM embedding_vectors WHERE tier = ? AND embedding_status = 'ready' AND model_signature = ?`
        : `SELECT COUNT(*) AS cnt FROM embedding_vectors WHERE tier = ? AND (embedding_status != 'ready' OR model_signature != ?)`;
      const row = this.db.prepare(sql).get(tier, modelSignature) as {
        cnt: number;
      };
      return row?.cnt ?? 0;
    };
    return {
      tierAReady: count("tier_a", true),
      tierAPending: count("tier_a", false),
      tierBReady: count("tier_b", true),
      tierBPending: count("tier_b", false),
      modelSignature,
    };
  }

  private mapEmbeddingRow(r: Record<string, unknown>): EmbeddingDocumentRow {
    return {
      docId: String(r.doc_id),
      tier: r.tier as "tier_a" | "tier_b",
      sourceType: r.source_type as EmbeddingDocumentRow["sourceType"],
      sourceId: String(r.source_id),
      chapterNumber: Number(r.chapter_number),
      title: String(r.title),
      textContent: String(r.text_content),
      contentHash: String(r.content_hash),
      embeddingStatus: r.embedding_status as "pending" | "ready",
      modelSignature: String(r.model_signature),
      dimensions: Number(r.dimensions),
      vectorBlob:
        r.vector_blob instanceof Uint8Array ? r.vector_blob : null,
    };
  }

  // ==========================================================================
  // Outbox Queue Management
  // ==========================================================================

  listPendingOutboxEntries(): OutboxEntryRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, target_type, target_key, relative_path, content, content_hash
         FROM export_outbox
         WHERE materialized = 0
         ORDER BY id ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      targetType: r.target_type as OutboxEntryRow["targetType"],
      targetKey: String(r.target_key),
      relativePath: String(r.relative_path),
      content: String(r.content),
      contentHash: String(r.content_hash),
    }));
  }

  markOutboxEntryMaterialized(entry: OutboxEntryRow): void {
    const now = Date.now();
    this.withTransaction(() => {
      this.db
        .prepare(
          "UPDATE export_outbox SET materialized = 1, materialized_at = ? WHERE id = ?",
        )
        .run(now, entry.id);
      this.db
        .prepare(
          `INSERT INTO exported_file_hashes
            (target_type, target_key, relative_path, content_hash, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(target_type, target_key) DO UPDATE SET
             relative_path = excluded.relative_path,
             content_hash = excluded.content_hash,
             updated_at = excluded.updated_at`,
        )
        .run(
          entry.targetType,
          entry.targetKey,
          entry.relativePath,
          entry.contentHash,
          now,
        );
    });
  }

  listExportedFileHashes(): Array<{
    targetType: "chapter" | "wiki" | "blueprint";
    targetKey: string;
    relativePath: string;
    contentHash: string;
  }> {
    const rows = this.db
      .prepare("SELECT * FROM exported_file_hashes ORDER BY relative_path ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      targetType: r.target_type as "chapter" | "wiki" | "blueprint",
      targetKey: String(r.target_key),
      relativePath: String(r.relative_path),
      contentHash: String(r.content_hash),
    }));
  }

  importManualFileEdit(
    targetType: "chapter" | "wiki",
    targetKey: string,
    newContent: string,
    newHash: string,
  ): void {
    this.withTransaction(() => {
      const now = Date.now();
      if (targetType === "chapter") {
        const chNum = Number(targetKey);
        const existing = this.getChapter(chNum);
        if (!existing) return;
        const body = newContent.replace(/^#\s+第\d+章[^\n]*\n+/, "").trim();
        this.db
          .prepare(
            "UPDATE chapters SET content = ?, word_count = ?, content_hash = ? WHERE chapter_number = ?",
          )
          .run(body, body.length, sha256Hex(body), chNum);
      } else if (targetType === "wiki") {
        const existing = this.getWikiPage(targetKey);
        if (!existing) return;
        this.db
          .prepare(
            "UPDATE wiki_pages SET content_markdown = ?, token_estimate = ?, content_hash = ? WHERE entity_id = ?",
          )
          .run(
            newContent,
            estimateTokens(newContent),
            newHash,
            targetKey,
          );
        this.commitCoordinator.indexDerivedDocumentInTx({
          docId: `wiki:${targetKey}`,
          tier: "tier_a",
          sourceType: "wiki",
          sourceId: targetKey,
          chapterNumber: existing.updatedAtChapter,
          title: `百科：${targetKey}`,
          textContent: newContent,
        });
      }

      this.db
        .prepare(
          "UPDATE exported_file_hashes SET content_hash = ?, updated_at = ? WHERE target_type = ? AND target_key = ?",
        )
        .run(newHash, now, targetType, targetKey);
    });
  }

  recordLlmUsage(entry: LlmUsageLedgerEntry): void {
    this.db
      .prepare(
        `INSERT INTO llm_usage_ledger
          (run_id, role, provider, model_id, input_tokens, output_tokens, total_tokens, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.runId ?? null,
        entry.role,
        entry.provider,
        entry.modelId,
        Math.max(0, Math.round(entry.inputTokens || 0)),
        Math.max(0, Math.round(entry.outputTokens || 0)),
        Math.max(0, Math.round(entry.totalTokens || 0)),
        Math.max(0, Math.round(entry.durationMs || 0)),
        entry.createdAt || Date.now(),
      );
  }

  getLlmUsageSummary(options?: { sinceTimestamp?: number }): LlmUsageSummary {
    const rows = (
      options?.sinceTimestamp !== undefined
        ? this.db
            .prepare(
              `SELECT role, COUNT(*) AS calls, SUM(input_tokens) AS inp, SUM(output_tokens) AS outp, SUM(total_tokens) AS tot, SUM(duration_ms) AS dur
               FROM llm_usage_ledger WHERE created_at >= ? GROUP BY role`,
            )
            .all(options.sinceTimestamp)
        : this.db
            .prepare(
              `SELECT role, COUNT(*) AS calls, SUM(input_tokens) AS inp, SUM(output_tokens) AS outp, SUM(total_tokens) AS tot, SUM(duration_ms) AS dur
               FROM llm_usage_ledger GROUP BY role`,
            )
            .all()
    ) as Array<{
      role: string;
      calls: number;
      inp: number;
      outp: number;
      tot: number;
      dur: number;
    }>;

    const summary: LlmUsageSummary = {
      totalCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      totalDurationMs: 0,
      byRole: {},
    };
    for (const r of rows) {
      const calls = Number(r.calls) || 0;
      const inp = Number(r.inp) || 0;
      const outp = Number(r.outp) || 0;
      const tot = Number(r.tot) || 0;
      const dur = Number(r.dur) || 0;
      summary.totalCalls += calls;
      summary.inputTokens += inp;
      summary.outputTokens += outp;
      summary.totalTokens += tot;
      summary.totalDurationMs += dur;
      summary.byRole[r.role] = {
        calls,
        inputTokens: inp,
        outputTokens: outp,
        totalTokens: tot,
        durationMs: dur,
      };
    }
    return summary;
  }

  /**
   * Syncs a completed volume's `timeSpanBudget.expectedEndDay` to its actual committed end day
   * (preserving original planned end day in `plannedExpectedEndDay`) so cross-volume budgets never overlap.
   */
  syncVolumeActualEndDay(volumeNumber: number, actualEndDay: number): VolumePlan | undefined {
    const row = this.db
      .prepare("SELECT plan_json FROM volume_plans WHERE volume_number = ?")
      .get(volumeNumber) as { plan_json: string } | undefined;
    if (!row) return undefined;
    const plan = JSON.parse(row.plan_json) as VolumePlan;
    const updated: VolumePlan = {
      ...plan,
      actualEndDay,
      status: "completed",
      ...(plan.timeSpanBudget
        ? {
            plannedExpectedEndDay:
              plan.plannedExpectedEndDay ?? plan.timeSpanBudget.expectedEndDay,
            timeSpanBudget: {
              ...plan.timeSpanBudget,
              expectedEndDay: Math.max(
                plan.timeSpanBudget.expectedStartDay,
                actualEndDay,
              ),
            },
          }
        : {}),
    };
    this.db
      .prepare("UPDATE volume_plans SET plan_json = ? WHERE volume_number = ?")
      .run(JSON.stringify(updated), volumeNumber);
    return updated;
  }

  renderConstitutionMarkdown(
    c: ConstitutionRecord,
    p: AuthorProfile,
  ): string {
    return [
      "# 开书圣经与硬设定铁律 (Constitution)",
      "",
      "## 核心醋点 (Core Hooks)",
      ...p.coreHooks.map((x) => `- ${x}`),
      "",
      "## 世界底层法则 (World Laws)",
      ...c.worldLaws.map((x) => `- ${x}`),
      "",
      "## 尺度与战力天花板标尺 (Scale Anchors)",
      ...c.scaleAnchors.map((x) => `- ${x}`),
      "",
      "## 主角不可逆内核 (Protagonist Core)",
      ...c.protagonistCore.map((x) => `- ${x}`),
      "",
      "## 文风规范与绝对禁区 (Style & Taboos)",
      ...c.styleGuide.map((x) => `- ${x}`),
      ...c.taboos.map((x) => `- [禁止] ${x}`),
      "",
    ].join("\n");
  }
}

