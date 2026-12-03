import type { DatabaseSync } from "node:sqlite";

export function initializeSqliteSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    -- Layer 0: Immutable Raw Transcripts
    CREATE TABLE IF NOT EXISTS chapters (
      chapter_number INTEGER PRIMARY KEY,
      volume_number INTEGER NOT NULL,
      arc_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      word_count INTEGER NOT NULL,
      story_time_json TEXT NOT NULL,
      exit_anchor_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    -- Layer 1 & 1.5: Singleton Metadata (constitution, author_profile, book_roadmap, bridges, alerts)
    CREATE TABLE IF NOT EXISTS singleton_meta (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at_chapter INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS facet_registry (
      facet_key TEXT PRIMARY KEY,
      definition_json TEXT NOT NULL,
      updated_at_chapter INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS volume_plans (
      volume_number INTEGER PRIMARY KEY,
      plan_json TEXT NOT NULL,
      effective_from_chapter INTEGER NOT NULL DEFAULT 0,
      revision_version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS arc_plans (
      arc_id TEXT PRIMARY KEY,
      volume_number INTEGER NOT NULL,
      plan_json TEXT NOT NULL,
      effective_from_chapter INTEGER NOT NULL DEFAULT 0,
      revision_version INTEGER NOT NULL DEFAULT 1
    );

    -- Layer 2: Temporal Canon State
    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      canonical_name TEXT NOT NULL,
      aliases_json TEXT NOT NULL,
      gender TEXT,
      tier TEXT NOT NULL,
      lifecycle TEXT NOT NULL,
      home_region_id TEXT,
      scope_volume INTEGER,
      first_seen_chapter INTEGER NOT NULL,
      last_seen_chapter INTEGER NOT NULL,
      brief_card TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_entities_lifecycle ON entities(lifecycle, tier);

    CREATE TABLE IF NOT EXISTS temporal_facts (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      predicate TEXT NOT NULL,
      object_entity_id TEXT,
      value_json TEXT NOT NULL,
      valid_from_chapter INTEGER NOT NULL,
      valid_to_chapter INTEGER,
      source_chapter INTEGER NOT NULL,
      evidence_quote TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_temporal_facts_active
      ON temporal_facts(subject_id, predicate, valid_to_chapter);
    CREATE INDEX IF NOT EXISTS idx_temporal_facts_window
      ON temporal_facts(valid_from_chapter, valid_to_chapter);

    CREATE TABLE IF NOT EXISTS foreshadowing_ledger (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      type TEXT NOT NULL,
      planted_chapter INTEGER NOT NULL,
      planted_summary TEXT NOT NULL,
      involved_entity_ids_json TEXT NOT NULL,
      expected_payoff_min_chapter INTEGER,
      expected_payoff_max_chapter INTEGER,
      expected_arc_hint TEXT,
      is_misdirection INTEGER NOT NULL DEFAULT 0,
      underlying_truth TEXT,
      status TEXT NOT NULL,
      priority TEXT NOT NULL,
      updates_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_foreshadowing_status
      ON foreshadowing_ledger(status, priority);

    CREATE TABLE IF NOT EXISTS timeline_events (
      id TEXT PRIMARY KEY,
      chapter INTEGER NOT NULL,
      story_time_json TEXT NOT NULL,
      summary TEXT NOT NULL,
      participant_ids_json TEXT NOT NULL,
      location_id TEXT,
      causal_parent_ids_json TEXT NOT NULL,
      weight INTEGER NOT NULL,
      facet_target_keys_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS idx_timeline_events_chapter
      ON timeline_events(chapter, weight);

    -- Layer 3: Story Wiki
    CREATE TABLE IF NOT EXISTS wiki_pages (
      entity_id TEXT PRIMARY KEY,
      page_type TEXT NOT NULL,
      content_markdown TEXT NOT NULL,
      personality_phases_json TEXT NOT NULL,
      token_estimate INTEGER NOT NULL,
      updated_at_chapter INTEGER NOT NULL,
      content_hash TEXT NOT NULL
    );

    -- Layer 4: Multi-Resolution Summaries
    CREATE TABLE IF NOT EXISTS chapter_digests (
      chapter_number INTEGER PRIMARY KEY,
      volume_number INTEGER NOT NULL,
      arc_id TEXT NOT NULL,
      digest_json TEXT NOT NULL,
      token_estimate INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS arc_summaries (
      arc_id TEXT PRIMARY KEY,
      volume_number INTEGER NOT NULL,
      summary_json TEXT NOT NULL,
      created_at_chapter INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS volume_summaries (
      volume_number INTEGER PRIMARY KEY,
      summary_json TEXT NOT NULL,
      created_at_chapter INTEGER NOT NULL
    );

    -- Staging & Finite State Machine Runs
    CREATE TABLE IF NOT EXISTS blueprint_runs (
      run_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      base_chapter INTEGER NOT NULL,
      trigger_source TEXT NOT NULL,
      stage TEXT NOT NULL,
      record_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chapter_runs (
      run_id TEXT PRIMARY KEY,
      chapter_number INTEGER NOT NULL,
      volume_number INTEGER NOT NULL,
      arc_id TEXT NOT NULL,
      stage TEXT NOT NULL,
      record_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chapter_runs_chapter
      ON chapter_runs(chapter_number, stage);

    CREATE TABLE IF NOT EXISTS dreaming_runs (
      run_id TEXT PRIMARY KEY,
      chapter_start INTEGER NOT NULL,
      chapter_end INTEGER NOT NULL,
      stage TEXT NOT NULL,
      record_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS evaluation_runs (
      run_id TEXT PRIMARY KEY,
      stage TEXT NOT NULL,
      chapter_start INTEGER NOT NULL,
      chapter_end INTEGER NOT NULL,
      final_score REAL NOT NULL DEFAULT 0,
      record_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_evaluation_runs_updated
      ON evaluation_runs(updated_at DESC);

    CREATE TABLE IF NOT EXISTS canon_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      rewind_to_chapter INTEGER NOT NULL,
      from_chapter INTEGER NOT NULL,
      reason TEXT NOT NULL,
      archived_payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    -- Outbox & File Projection Tracking
    CREATE TABLE IF NOT EXISTS export_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_type TEXT NOT NULL,
      target_key TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      materialized INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      materialized_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_export_outbox_pending
      ON export_outbox(materialized, id);

    CREATE TABLE IF NOT EXISTS exported_file_hashes (
      target_type TEXT NOT NULL,
      target_key TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (target_type, target_key)
    );

    -- Derived Search & Tiered Embeddings (Never blocks ACID commits)
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
      doc_id UNINDEXED,
      tier UNINDEXED,
      source_type UNINDEXED,
      source_id UNINDEXED,
      chapter_number UNINDEXED,
      title,
      body
    );

    CREATE TABLE IF NOT EXISTS embedding_vectors (
      doc_id TEXT PRIMARY KEY,
      tier TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      chapter_number INTEGER NOT NULL,
      title TEXT NOT NULL,
      text_content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      embedding_status TEXT NOT NULL DEFAULT 'pending',
      model_signature TEXT NOT NULL DEFAULT '',
      dimensions INTEGER NOT NULL DEFAULT 0,
      vector_blob BLOB,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_embedding_vectors_status
      ON embedding_vectors(tier, embedding_status, model_signature);

    CREATE TABLE IF NOT EXISTS llm_usage_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT,
      role TEXT NOT NULL,
      provider TEXT NOT NULL,
      model_id TEXT NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      total_tokens INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage_ledger(created_at);
  `);

  // Backward-compatible column migrations for existing databases
  const entityCols = new Set(
    (
      db.prepare("PRAGMA table_info(entities)").all() as Array<{ name: string }>
    ).map((c) => c.name),
  );
  if (!entityCols.has("gender")) {
    db.exec("ALTER TABLE entities ADD COLUMN gender TEXT;");
  }
  if (!entityCols.has("scope_volume")) {
    db.exec("ALTER TABLE entities ADD COLUMN scope_volume INTEGER;");
  }
}
