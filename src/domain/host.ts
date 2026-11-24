import type {
  ActiveIndexSnapshot,
  ArcPlan,
  ArcSummaryRecord,
  AuthorProfile,
  BookRoadmap,
  ChapterDigestRecord,
  ChapterRecord,
  ConstitutionRecord,
  EntityRecord,
  FacetDefinition,
  ForeshadowingRecord,
  TemporalFactRecord,
  TimelineEventRecord,
  VolumePlan,
  VolumeSummaryRecord,
  WikiPageRecord,
} from "./memory.js";
import type {
  BlueprintRunMode,
  BlueprintRunRecord,
  BlueprintRunStage,
  BlueprintTriggerSource,
  BookGlobalStatus,
  CanonConflictReport,
  ChapterRunRecord,
  ChapterRunStage,
  ConflictResolutionChoice,
  DreamingRunRecord,
  DreamingRunStage,
} from "./pipeline.js";

// ============================================================================
// Electron-IPC-Ready Host Events (100% Pure JSON Serializable)
// ============================================================================

export type EngineEvent =
  | {
      type: "engine.status_changed";
      status: BookGlobalStatus;
      activeRunId?: string;
      latestCommittedChapter: number;
      timestamp: number;
    }
  | {
      type: "run.stage_changed";
      runKind: "blueprint" | "chapter" | "dreaming";
      runId: string;
      stage: BlueprintRunStage | ChapterRunStage | DreamingRunStage;
      chapterNumber?: number;
      timestamp: number;
    }
  | {
      type: "agent.stream_delta";
      runId: string;
      role: string;
      deltaType: "text" | "thinking" | "tool_start" | "tool_end";
      textDelta?: string;
      toolName?: string;
      timestamp: number;
    }
  | {
      type: "gate.human_required";
      runKind: "blueprint" | "chapter";
      runId: string;
      reason: "NEEDS_HUMAN" | "RESOLVING_CONFLICT" | "PREFLIGHT_REVIEW";
      summary: string;
      timestamp: number;
    }
  | {
      type: "canon.committed";
      commitKind: "blueprint" | "chapter" | "dreaming" | "rewind";
      runId: string;
      asOfChapter: number;
      outboxSyncedCount: number;
      timestamp: number;
    }
  | {
      type: "embedding.progress";
      pendingCount: number;
      processedCount: number;
      modelSignature: string;
      timestamp: number;
    };

// ============================================================================
// Electron-IPC-Ready Command & Query Facades
// ============================================================================

export interface EntityTemporalView {
  entity: EntityRecord;
  activeFacts: TemporalFactRecord[];
  wikiPage?: WikiPageRecord;
}

export interface WorkspaceSyncReport {
  outboxFlushed: number;
  modifiedFilesDetected: Array<{
    targetType: "chapter" | "wiki";
    targetKey: string;
    filePath: string;
    expectedHash: string;
    actualHash: string;
    imported: boolean;
  }>;
  embeddingStats: {
    tierAReady: number;
    tierAPending: number;
    tierBReady: number;
    tierBPending: number;
    modelSignature: string;
  };
}

export interface BlueprintControllerFacade {
  startRun(options: {
    mode: BlueprintRunMode;
    triggerSource: BlueprintTriggerSource;
    initialInput?: string;
  }): Promise<BlueprintRunRecord>;
  submitDialogueTurn(
    runId: string,
    input: string,
    role?: "author" | "editor",
  ): Promise<BlueprintRunRecord>;
  crystallizeAndAudit(runId: string): Promise<BlueprintRunRecord>;
  resolveConflict(
    runId: string,
    choice: ConflictResolutionChoice,
  ): Promise<BlueprintRunRecord>;
  approveAndCommit(runId: string): Promise<BlueprintRunRecord>;
  abortRun(runId: string): Promise<BlueprintRunRecord>;
  getRun(runId: string): BlueprintRunRecord | undefined;
  getActiveRun(): BlueprintRunRecord | undefined;
  getLatestConflictReport(runId: string): CanonConflictReport | undefined;
}

export interface PipelineControllerFacade {
  getGlobalStatus(): {
    status: BookGlobalStatus;
    latestCommittedChapter: number;
    activeBlueprintRunId?: string;
    activeChapterRunId?: string;
    activeDreamingRunId?: string;
  };
  runNextChapter(options?: {
    volumeNumber?: number;
    arcId?: string;
  }): Promise<ChapterRunRecord>;
  resumeChapterRun(runId: string): Promise<ChapterRunRecord>;
  pauseActiveRun(): Promise<void>;
  abortChapterRun(runId: string): Promise<ChapterRunRecord>;
  resolveChapterHumanGate(
    runId: string,
    decision:
      | { action: "retry_replan"; note?: string }
      | { action: "apply_manual_draft"; content: string; title?: string }
      | { action: "escalate_to_amendment"; initialInput: string },
  ): Promise<ChapterRunRecord | BlueprintRunRecord>;
  runDreaming(options?: {
    triggerReason?: DreamingRunRecord["triggerReason"];
    chapterRange?: [number, number];
  }): Promise<DreamingRunRecord>;
  getChapterRun(runId: string): ChapterRunRecord | undefined;
  getDreamingRun(runId: string): DreamingRunRecord | undefined;
}

export interface MemoryQueryFacade {
  getConstitution(): ConstitutionRecord | undefined;
  getFacetRegistry(): FacetDefinition[];
  getAuthorProfile(): AuthorProfile | undefined;
  getBookRoadmap(): BookRoadmap | undefined;
  getVolumePlans(): VolumePlan[];
  getArcPlans(volumeNumber?: number): ArcPlan[];
  getActiveIndex(atChapter?: number): ActiveIndexSnapshot;
  getEntityView(entityIdOrName: string, atChapter?: number): EntityTemporalView | undefined;
  listEntities(filter?: {
    type?: EntityRecord["type"];
    lifecycle?: EntityRecord["lifecycle"];
  }): EntityRecord[];
  listTemporalFacts(filter?: {
    subjectId?: string;
    predicate?: string;
    atChapter?: number;
  }): TemporalFactRecord[];
  listForeshadowing(filter?: {
    status?: ForeshadowingRecord["status"];
    priority?: ForeshadowingRecord["priority"];
  }): ForeshadowingRecord[];
  listTimelineEvents(chapterRange?: [number, number]): TimelineEventRecord[];
  getChapter(chapterNumber: number): ChapterRecord | undefined;
  listChapterDigests(chapterRange?: [number, number]): ChapterDigestRecord[];
  listArcSummaries(): ArcSummaryRecord[];
  listVolumeSummaries(): VolumeSummaryRecord[];
}

export interface WorkspaceSyncFacade {
  flushOutbox(): Promise<number>;
  reconcileManualEdits(options?: { importChanges?: boolean }): Promise<WorkspaceSyncReport>;
  syncDerivedEmbeddings(): Promise<WorkspaceSyncReport["embeddingStats"]>;
  getWorkspaceReport(): Promise<WorkspaceSyncReport>;
}

export interface NovelEngineHost {
  readonly blueprint: BlueprintControllerFacade;
  readonly pipeline: PipelineControllerFacade;
  readonly memory: MemoryQueryFacade;
  readonly workspace: WorkspaceSyncFacade;
  subscribe(listener: (event: EngineEvent) => void): () => void;
  shutdown(options?: { timeoutMs?: number }): Promise<void>;
}
