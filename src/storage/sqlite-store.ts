import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ArcPlan,
  ArcSummaryRecord,
  AuthorProfile,
  BlueprintRunRecord,
  BookRoadmap,
  CanonSnapshotRecord,
  CanonicalVitalStatus,
  ChapterDigestRecord,
  ChapterMemoryProposal,
  ChapterOutlineCard,
  ChapterRecord,
  ChapterRunRecord,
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
  TemporalFactRecord,
  TimelineEventRecord,
  UniversalPredicate,
  VolumePlan,
  VolumeSummaryRecord,
  WikiPageRecord,
} from "../domain/index.js";
import { estimateTokens, sha256Hex, splitProseIntoSceneBeats } from "./hash.js";
import { initializeSqliteSchema } from "./schema.js";

const SINGLE_VALUE_UNIVERSAL_PREDICATES = new Set<UniversalPredicate>([
  "exists_status",
  "located_at",
  "isolated_group",
  "personality_phase",
]);

export const CANONICAL_VITAL_STATUSES = new Set<CanonicalVitalStatus>([
  "alive",
  "injured",
  "incapacitated",
  "dead",
  "eliminated",
]);

/**
 * Strictly maps exists_status values into the 5 canonical enum values.
 * Rejects freeform prose sentences (returns undefined) so Verifier can enforce enum hygiene.
 */
export function normalizeCanonicalVitalStatus(
  raw: unknown,
): CanonicalVitalStatus | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().toLowerCase();
  if (!s || s.length > 24) return undefined;
  if (CANONICAL_VITAL_STATUSES.has(s as CanonicalVitalStatus)) {
    return s as CanonicalVitalStatus;
  }
  if (s === "deceased" || s === "killed" || s === "死亡" || s === "阵亡" || s === "已死") {
    return "dead";
  }
  if (s === "out" || s === "ejected" || s === "淘汰" || s === "出局" || s === "已出局" || s === "已淘汰") {
    return "eliminated";
  }
  if (s === "healthy" || s === "active" || s === "存活" || s === "正常") {
    return "alive";
  }
  if (s === "wounded" || s === "hurt" || s === "受伤" || s === "重伤" || s === "轻伤") {
    return "injured";
  }
  if (s === "unconscious" || s === "captured" || s === "sealed" || s === "昏迷" || s === "失能" || s === "被困") {
    return "incapacitated";
  }
  return undefined;
}

const VALID_ENTITY_TYPES = new Set<EntityType>([
  "character",
  "faction",
  "location",
  "artifact",
  "concept",
]);

export function inferCanonicalEntityType(
  id: string,
  canonicalName: string,
  rawType?: string,
): EntityType {
  const lowerId = (id ?? "").trim().toLowerCase();
  const name = (canonicalName ?? "").trim();
  const rt = (rawType ?? "").trim().toLowerCase();

  if (lowerId.startsWith("loc_") || lowerId.startsWith("stage_")) {
    return "location";
  }
  if (lowerId.startsWith("org_") || lowerId.startsWith("fac_")) {
    return "faction";
  }
  if (
    lowerId.startsWith("doc_") ||
    lowerId.startsWith("item_") ||
    lowerId.startsWith("art_")
  ) {
    return "artifact";
  }
  if (lowerId.startsWith("char_")) {
    return "character";
  }

  // Strictly genre-agnostic type normalization (no hardcoded genre keyword regexes)
  if (rt === "organization" || rt === "faction" || rt === "group" || rt === "guild") {
    return "faction";
  }
  if (
    rt === "document" ||
    rt === "item" ||
    rt === "artifact" ||
    rt === "prop" ||
    rt === "weapon"
  ) {
    return "artifact";
  }
  if (rt === "location" || rt === "place" || rt === "stage" || rt === "region") {
    return "location";
  }
  if (rt === "concept" || rt === "rule" || rt === "system") {
    return "concept";
  }
  if (VALID_ENTITY_TYPES.has(rt as EntityType)) {
    return rt as EntityType;
  }
  return "character";
}

export function isDisposablePaperArtifactName(
  id: string,
  _name: string,
): boolean {
  const lowerId = (id ?? "").toLowerCase();
  return lowerId.startsWith("tmp_") || lowerId.startsWith("disposable_");
}

export function normalizeCanonicalPredicate(
  rawPredicate: string,
  facetsByKey: Map<string, FacetDefinition>,
): FactPredicate {
  const trimmed = (rawPredicate ?? "").trim();
  if (!trimmed) return "exists_status";

  if (trimmed.startsWith("custom_facet:")) {
    return trimmed as FactPredicate;
  }
  if (facetsByKey.has(trimmed)) {
    return `custom_facet:${trimmed}`;
  }

  const lower = trimmed.toLowerCase();
  if (facetsByKey.has(lower)) {
    return `custom_facet:${lower}`;
  }

  if (
    lower === "holds_item" ||
    lower === "possesses" ||
    lower === "held_by" ||
    lower === "possessed_by" ||
    lower === "custody_status" ||
    lower === "transferred_to" ||
    lower === "signed_by" ||
    lower === "controls_or_holds"
  ) {
    return "controls_or_holds";
  }
  if (
    lower === "status" ||
    lower === "status_is" ||
    lower === "execution_status" ||
    lower === "exists_status"
  ) {
    return "exists_status";
  }
  if (lower === "located_at" || lower === "location") {
    return "located_at";
  }
  if (
    lower === "isolated_group" ||
    lower === "physical_isolation" ||
    lower === "sealed_group" ||
    lower === "separated_group"
  ) {
    return "isolated_group";
  }
  if (
    lower === "belongs_to" ||
    lower === "member_of" ||
    lower === "assigned_task"
  ) {
    return "belongs_to";
  }
  if (lower === "relation" || lower === "relationship") {
    return "relation";
  }
  if (lower === "knows" || lower === "secret_known") {
    return "knows";
  }
  if (lower === "belief" || lower === "believes" || lower === "misconception" || lower === "suspected") {
    return "belief";
  }
  if (lower === "personality_phase" || lower === "personality") {
    return "personality_phase";
  }

  return "exists_status";
}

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

  private setSingleton(key: string, value: unknown, chapter: number): void {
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
            .prepare(
              "SELECT plan_json FROM arc_plans WHERE volume_number = ? ORDER BY arc_id ASC",
            )
            .all(volumeNumber) as Array<{ plan_json: string }>)
        : (this.db
            .prepare("SELECT plan_json FROM arc_plans ORDER BY volume_number ASC, arc_id ASC")
            .all() as Array<{ plan_json: string }>);
    return rows.map((r) => JSON.parse(r.plan_json) as ArcPlan);
  }

  // ==========================================================================
  // Layer 0 & Layer 4 Reads
  // ==========================================================================

  getLatestCommittedChapterNumber(): number {
    const row = this.db
      .prepare("SELECT MAX(chapter_number) AS max_ch FROM chapters")
      .get() as { max_ch: number | null } | undefined;
    return row?.max_ch ?? 0;
  }

  getChapter(chapterNumber: number): ChapterRecord | undefined {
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
      this.enqueueOutboxInTx(
        "chapter",
        String(chapterNumber),
        `chapters/chapter-${padded}.md`,
        `# 第${chapterNumber}章 ${cleanTitle}\n\n${cleanBody}\n`,
      );

      return this.getChapter(chapterNumber);
    });
  }

  listChapterDigests(chapterRange?: [number, number]): ChapterDigestRecord[] {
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
    return {
      id: String(row.id),
      type: row.type as EntityRecord["type"],
      canonicalName: String(row.canonical_name),
      aliases: JSON.parse(String(row.aliases_json)) as string[],
      tier: row.tier as EntityRecord["tier"],
      lifecycle: row.lifecycle as EntityRecord["lifecycle"],
      homeRegionId: row.home_region_id ? String(row.home_region_id) : undefined,
      firstSeenChapter: Number(row.first_seen_chapter),
      lastSeenChapter: Number(row.last_seen_chapter),
      briefCard: String(row.brief_card),
    };
  }

  getEntityById(id: string): EntityRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM entities WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapEntityRow(row) : undefined;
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
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter?.type) {
      clauses.push("type = ?");
      params.push(filter.type);
    }
    if (filter?.lifecycle) {
      clauses.push("lifecycle = ?");
      params.push(filter.lifecycle);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM entities ${where} ORDER BY first_seen_chapter ASC, id ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEntityRow(r));
  }

  listTemporalFacts(filter?: {
    subjectId?: string;
    predicate?: string;
    atChapter?: number;
    includeHistorical?: boolean;
  }): TemporalFactRecord[] {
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
  }): ForeshadowingRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter?.priority) {
      clauses.push("priority = ?");
      params.push(filter.priority);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM foreshadowing_ledger ${where} ORDER BY planted_chapter ASC, id ASC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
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
    }));
  }

  listTimelineEvents(chapterRange?: [number, number]): TimelineEventRecord[] {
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
  // Internal Upsert & Indexing Helpers (Used Inside ACID Commits)
  // ==========================================================================

  private enqueueOutboxInTx(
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

  private indexDerivedDocumentInTx(doc: {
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
    const tier = entity.tier || "supporting";
    const lifecycle = entity.lifecycle || "active";
    const homeRegionId = entity.homeRegionId ?? null;
    const firstSeen = entity.firstSeenChapter ?? 0;
    const lastSeen = entity.lastSeenChapter ?? firstSeen;
    const briefCard = entity.briefCard || canonicalName;

    this.db
      .prepare(
        `INSERT INTO entities
          (id, type, canonical_name, aliases_json, tier, lifecycle, home_region_id, first_seen_chapter, last_seen_chapter, brief_card)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           canonical_name = excluded.canonical_name,
           aliases_json = excluded.aliases_json,
           tier = excluded.tier,
           lifecycle = excluded.lifecycle,
           home_region_id = COALESCE(excluded.home_region_id, entities.home_region_id),
           last_seen_chapter = MAX(entities.last_seen_chapter, excluded.last_seen_chapter),
           brief_card = excluded.brief_card`,
      )
      .run(
        id,
        type,
        canonicalName,
        JSON.stringify(aliases),
        tier,
        lifecycle,
        homeRegionId,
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

    const existingList = this.listForeshadowing();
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

  private upsertWikiPageInTx(page: WikiPageRecord): void {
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
    return this.withTransaction(() => {
      const fromChapter = this.getLatestCommittedChapterNumber();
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
   * Atomic commit for Genesis or Mid-Book Amendment (`blueprint_runs`).
   * Invalidates all uncommitted stale `chapter_runs` as `SUPERSEDED_BY_AMENDMENT`.
   */
  commitBlueprintRun(
    runId: string,
    draft: CrystallizedBlueprintDraft,
    options?: {
      rewindToChapter?: number;
      rewindReason?: string;
      pendingDiegeticBridge?: string;
    },
  ): BlueprintRunRecord {
    return this.withTransaction(() => {
      const run = this.getBlueprintRun(runId);
      if (!run) {
        throw new Error(`Blueprint run not found: ${runId}`);
      }

      if (options?.rewindToChapter !== undefined) {
        this.rewindCanonToChapter(
          options.rewindToChapter,
          options.rewindReason ?? "Controlled rewind during blueprint amendment",
        );
      }

      const effCh = draft.effectiveFromChapter;
      this.setSingleton("author_profile", draft.authorProfile, effCh);
      this.setSingleton("constitution", draft.constitution, effCh);
      this.setSingleton("book_roadmap", draft.bookRoadmap, effCh);
      if (run.dryRunCards && run.dryRunCards.length > 0) {
        this.setSingleton("outline_chapter_cards", run.dryRunCards, effCh);
      }

      if (options?.pendingDiegeticBridge) {
        const bridges = this.getPendingDiegeticBridges();
        bridges.push(options.pendingDiegeticBridge);
        this.setSingleton("pending_diegetic_bridges", bridges, effCh);
      }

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

      for (const ap of draft.arcPlans) {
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
        ...(draft.authorProfile.characterCards ?? []).map((c) => c.entityId),
        ...(run.dryRunCards ?? []).flatMap((c) => [
          ...(c.participantIds ?? []),
          ...(c.focusCastIds ?? []),
          ...(c.povConfig?.povEntityId ? [c.povConfig.povEntityId] : []),
        ]),
      ]);

      const seededIds = new Set<string>();
      for (const entity of draft.seedEntities) {
        entity.type = inferCanonicalEntityType(
          entity.id,
          entity.canonicalName,
          entity.type,
        );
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
      }

      // Ensure all stageCatalog locations are registered as active location entities
      for (const stage of draft.authorProfile.stageCatalog ?? []) {
        if (!stage?.entityId || seededIds.has(stage.entityId)) continue;
        this.upsertEntityInTx({
          id: stage.entityId,
          type: "location",
          canonicalName: stage.name || stage.entityId,
          aliases: [],
          tier: "supporting",
          lifecycle: "active",
          firstSeenChapter: effCh,
          lastSeenChapter: effCh,
          briefCard: `${stage.name}（${stage.category}）：${(stage.sensoryDetails ?? []).join("、")}`,
        });
        seededIds.add(stage.entityId);
      }

      const facetsByKey = new Map(
        this.getFacetRegistry().map((f) => [f.facetKey, f]),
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

      this.enqueueOutboxInTx(
        "blueprint",
        "constitution",
        "blueprint/constitution.md",
        this.renderConstitutionMarkdown(draft.constitution, draft.authorProfile),
      );

      // Invalidate any uncommitted stale chapter runs
      const staleRuns = this.db
        .prepare(
          `SELECT run_id, record_json FROM chapter_runs
           WHERE stage NOT IN ('COMMITTED', 'ABORTED', 'SUPERSEDED_BY_AMENDMENT')`,
        )
        .all() as Array<{ run_id: string; record_json: string }>;

      for (const row of staleRuns) {
        const parsed = JSON.parse(row.record_json) as ChapterRunRecord;
        parsed.stage = "SUPERSEDED_BY_AMENDMENT";
        this.saveChapterRun(parsed);
      }

      run.crystallizedDraft = draft;
      run.stage = "COMMITTED";
      this.saveBlueprintRun(run);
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
    return this.withTransaction(() => {
      const run = this.getChapterRun(runId);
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
        this.getFacetRegistry().map((f) => [f.facetKey, f]),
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
        const existingWiki = this.getWikiPage(note.entityId);
        const entity = this.getEntityById(note.entityId);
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
      if (this.getPendingDiegeticBridges().length > 0) {
        this.setSingleton("pending_diegetic_bridges", [], chNum);
      }

      run.stage = "COMMITTED";
      this.saveChapterRun(run);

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
        this.saveChapterRun(staleRec);
      }

      return run;
    });
  }

  /**
   * Single ACID transaction commit for a cross-volume Dreaming consolidation run.
   */
  commitDreamingRun(runId: string, proposal: DreamingProposal): DreamingRunRecord {
    return this.withTransaction(() => {
      const run = this.getDreamingRun(runId);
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
        this.getFacetRegistry().map((f) => [f.facetKey, f]),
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
      this.setSingleton("scale_alerts", alerts, endCh);

      run.proposal = proposal;
      run.stage = "COMMITTED";
      this.saveDreamingRun(run);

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
        this.saveDreamingRun(staleRec);
      }

      return run;
    });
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
        this.indexDerivedDocumentInTx({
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

  private renderConstitutionMarkdown(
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
