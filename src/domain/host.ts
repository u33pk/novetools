import type {
  BookEvaluationRunRecord,
  CanonicalDetailLock,
  EvaluationRunStage,
  NextArcSteeringPatch,
  NarrativeObligation,
  QualityEcgPoint,
  RunBookEvaluationOptions,
  TropeFingerprintLedger,
} from "./evaluation.js";
import type {
  ActiveIndexSnapshot,
  ArcPlan,
  ArcReconciliationReport,
  ArcSummaryRecord,
  AuthorProfile,
  BookRoadmap,
  ChapterDigestRecord,
  ChapterRecord,
  ConstitutionRecord,
  EntityRecord,
  FacetDefinition,
  ForeshadowingRecord,
  OutlineRegistry,
  TemporalFactRecord,
  TimelineEventRecord,
  VolumePlan,
  VolumeSummaryRecord,
  WikiPageRecord,
} from "./memory.js";
import type {
  BlueprintDepthMode,
  BlueprintRunMode,
  BlueprintRunRecord,
  BlueprintRunStage,
  BlueprintTriggerSource,
  BookGlobalStatus,
  CanonConflictReport,
  ChapterRunRecord,
  ChapterRunStage,
  ConflictResolutionChoice,
  CreativeLibertyLevel,
  DormantForeshadowingAlert,
  DreamingRunRecord,
  DreamingRunStage,
  GenesisInteractionMode,
  PlanningSemanticOverride,
  VolumeBalanceSheet,
} from "./pipeline.js";

// ============================================================================
// Electron-IPC-Ready Host Events (100% Pure JSON Serializable)
// ============================================================================

export type SystemErrorCode =
  | "API_AUTH_FAILED"
  | "QUOTA_EXCEEDED"
  | "NETWORK_ERROR"
  | "MODEL_ERROR"
  | "STORAGE_ERROR"
  | "UNKNOWN_ERROR";

export interface SystemErrorRecord {
  errorId: string;
  errorCode: SystemErrorCode;
  message: string;
  detail?: string;
  role?: string;
  runId?: string;
  timestamp: number;
}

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
      runKind: "blueprint" | "chapter" | "dreaming" | "evaluation";
      runId: string;
      stage:
        | BlueprintRunStage
        | ChapterRunStage
        | DreamingRunStage
        | EvaluationRunStage;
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
      reason: "NEEDS_HUMAN" | "RESOLVING_CONFLICT" | "PREFLIGHT_REVIEW" | "OUTLINE_SEMANTIC_REVIEW";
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
    }
  | {
      type: "engine.error";
      error: SystemErrorRecord;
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
    interactionMode?: GenesisInteractionMode;
    blueprintDepth?: BlueprintDepthMode;
    creativeLiberty?: CreativeLibertyLevel;
    templateId?: string;
    /** Optional explicit book-level Genre Craft Skill IDs (overrides/pins LLM catalog selection) */
    skillIds?: string[];
  }): Promise<BlueprintRunRecord>;
  selectPitch(
    runId: string,
    pitchId: string,
    feedback?: string,
    depthOverride?: "light" | "writers_room",
  ): Promise<BlueprintRunRecord>;
  reviseSampleProse(
    runId: string,
    feedback: string,
  ): Promise<BlueprintRunRecord>;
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
  resumeFromDryRun(runId: string): Promise<BlueprintRunRecord>;
  revalidateCurrentCandidate(runId: string): Promise<BlueprintRunRecord>;
  resolveOutlineSemanticReview(
    runId: string,
    overrides: Array<Omit<PlanningSemanticOverride, "createdAt">>,
  ): Promise<BlueprintRunRecord>;
  abortRun(runId: string): Promise<BlueprintRunRecord>;
  planNextArcInVolume(options?: {
    volumeNumber?: number;
    authorHint?: string;
    triggerSource?: BlueprintTriggerSource;
  }): Promise<BlueprintRunRecord>;
  startNextVolumeGenesis(options: {
    completedVolumeNumber: number;
    authorNextVolumeDirection?: string;
    interactionMode?: GenesisInteractionMode;
    blueprintDepth?: BlueprintDepthMode;
    creativeLiberty?: CreativeLibertyLevel;
    /** Optional volume-scoped Genre Craft Skill IDs for the newly opened volume */
    volumeSkillIds?: string[];
  }): Promise<{
    balanceSheet: VolumeBalanceSheet;
    run: BlueprintRunRecord;
  }>;
  getRun(runId: string): BlueprintRunRecord | undefined;
  getActiveRun(): BlueprintRunRecord | undefined;
  listRuns(): BlueprintRunRecord[];
  getLatestConflictReport(runId: string): CanonConflictReport | undefined;
}

export interface PipelineControllerFacade {
  getGlobalStatus(): {
    status: BookGlobalStatus;
    latestCommittedChapter: number;
    activeBlueprintRunId?: string;
    activeChapterRunId?: string;
    activeDreamingRunId?: string;
    latestSystemError?: SystemErrorRecord;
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
  listChapterRuns(chapterNumber?: number): ChapterRunRecord[];
  getDreamingRun(runId: string): DreamingRunRecord | undefined;
  listDreamingRuns(): DreamingRunRecord[];
  getLatestSystemError(): SystemErrorRecord | undefined;
  clearSystemError(): void;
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
    includeHistorical?: boolean;
  }): TemporalFactRecord[];
  listForeshadowing(filter?: {
    status?: ForeshadowingRecord["status"];
    priority?: ForeshadowingRecord["priority"];
  }): ForeshadowingRecord[];
  detectDormantForeshadowing(
    asOfChapter?: number,
    gapThreshold?: number,
  ): DormantForeshadowingAlert[];
  listTimelineEvents(chapterRange?: [number, number]): TimelineEventRecord[];
  getChapter(chapterNumber: number): ChapterRecord | undefined;
  listChapters(): ChapterRecord[];
  listChapterDigests(chapterRange?: [number, number]): ChapterDigestRecord[];
  listArcSummaries(): ArcSummaryRecord[];
  listVolumeSummaries(): VolumeSummaryRecord[];
  listWikiPages(): WikiPageRecord[];
  getScaleAlerts(): string[];
  getPendingDiegeticBridges(): string[];
  getOutlineRegistry(): OutlineRegistry | undefined;
  getArcReconciliations(): ArcReconciliationReport[];
}

export interface WorkspaceSyncFacade {
  flushOutbox(): Promise<number>;
  reconcileManualEdits(options?: { importChanges?: boolean }): Promise<WorkspaceSyncReport>;
  syncDerivedEmbeddings(): Promise<WorkspaceSyncReport["embeddingStats"]>;
  getWorkspaceReport(): Promise<WorkspaceSyncReport>;
  saveManualChapterEdit(
    chapterNumber: number,
    title: string,
    content: string,
  ): Promise<ChapterRecord | undefined>;
  compileWriterMemoPreview(chapterNumber: number, runId?: string): string;
}

export interface EvaluationControllerFacade {
  runBookEvaluation(
    options?: RunBookEvaluationOptions,
  ): Promise<BookEvaluationRunRecord>;
  runArcEvaluation(options?: {
    chapterRange?: [number, number];
    arcId?: string;
    triggerReason?: "manual" | "arc_end" | "batch_complete" | "cli";
    enableSurgicalRepair?: boolean;
    skipLayer2?: boolean;
  }): Promise<BookEvaluationRunRecord>;
  getEvaluationRun(runId: string): BookEvaluationRunRecord | undefined;
  listEvaluationRuns(): BookEvaluationRunRecord[];
  getLatestEvaluationRun(): BookEvaluationRunRecord | undefined;
  getCanonicalDetailLocks(): CanonicalDetailLock[];
  getNextArcSteeringPatch(): NextArcSteeringPatch | undefined;
  getNarrativeObligations(): NarrativeObligation[];
  getQualityEcg(): QualityEcgPoint[];
  getTropeFingerprintLedger(): TropeFingerprintLedger | undefined;
}

export interface NovelEngineHost {
  readonly blueprint: BlueprintControllerFacade;
  readonly pipeline: PipelineControllerFacade;
  readonly memory: MemoryQueryFacade;
  readonly workspace: WorkspaceSyncFacade;
  readonly evaluation: EvaluationControllerFacade;
  subscribe(listener: (event: EngineEvent) => void): () => void;
  shutdown(options?: { timeoutMs?: number }): Promise<void>;
}
