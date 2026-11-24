import type { Provider } from "@earendil-works/pi-ai";
import {
  IsolatedRoleAgentRunner,
  NovelModelRuntime,
} from "../agents/index.js";
import { ContextCompiler } from "../context/index.js";
import type {
  BlueprintControllerFacade,
  BlueprintRunRecord,
  BookGlobalStatus,
  CanonConflictReport,
  ChapterRunRecord,
  ConflictResolutionChoice,
  DreamingRunRecord,
  EngineEvent,
  MemoryQueryFacade,
  NoveConfig,
  NovelEngineHost,
  PipelineControllerFacade,
  WorkspaceSyncFacade,
  WorkspaceSyncReport,
} from "../domain/index.js";
import { DerivedEmbeddingIndexer } from "../embedding/index.js";
import { MemoryService } from "../memory/index.js";
import {
  BlueprintStateMachine,
  ChapterStateMachine,
  DreamingStateMachine,
  EngineEventBus,
} from "../pipeline/index.js";
import { NovelSqliteStore, OutboxProjector } from "../storage/index.js";
import { loadOrInitNoveConfig } from "./config-loader.js";

export class DefaultNovelEngineHost implements NovelEngineHost {
  readonly config: NoveConfig;
  readonly store: NovelSqliteStore;
  readonly outboxProjector: OutboxProjector;
  readonly embeddingIndexer: DerivedEmbeddingIndexer;
  readonly memoryService: MemoryService;
  readonly contextCompiler: ContextCompiler;
  readonly modelRuntime: NovelModelRuntime;
  readonly roleRunner: IsolatedRoleAgentRunner;
  readonly eventBus: EngineEventBus;

  private readonly blueprintMachine: BlueprintStateMachine;
  private readonly chapterMachine: ChapterStateMachine;
  private readonly dreamingMachine: DreamingStateMachine;

  private activeAbortController?: AbortController;
  private activeTaskPromise?: Promise<unknown>;
  private isShutDown = false;

  readonly blueprint: BlueprintControllerFacade;
  readonly pipeline: PipelineControllerFacade;
  readonly memory: MemoryQueryFacade;
  readonly workspace: WorkspaceSyncFacade;

  constructor(options?: {
    config?: NoveConfig;
    projectRootDir?: string;
    configPath?: string;
  }) {
    this.config =
      options?.config ??
      loadOrInitNoveConfig({
        projectRootDir: options?.projectRootDir,
        configPath: options?.configPath,
      }).config;

    this.store = new NovelSqliteStore(this.config.workspace.sqlitePath);
    this.outboxProjector = new OutboxProjector(
      this.store,
      this.config.workspace.exportDir,
    );
    this.embeddingIndexer = new DerivedEmbeddingIndexer(
      this.store,
      this.config.embedding,
    );
    this.memoryService = new MemoryService(
      this.store,
      this.embeddingIndexer,
      this.config.budgets,
    );
    this.contextCompiler = new ContextCompiler(
      this.memoryService,
      this.config.budgets,
    );
    this.modelRuntime = new NovelModelRuntime(this.config);
    this.roleRunner = new IsolatedRoleAgentRunner(this.modelRuntime);
    this.eventBus = new EngineEventBus();

    this.blueprintMachine = new BlueprintStateMachine(
      this.store,
      this.memoryService,
      this.contextCompiler,
      this.roleRunner,
      this.outboxProjector,
      this.embeddingIndexer,
      this.eventBus,
      this.config,
    );
    this.chapterMachine = new ChapterStateMachine(
      this.store,
      this.memoryService,
      this.contextCompiler,
      this.roleRunner,
      this.outboxProjector,
      this.embeddingIndexer,
      this.eventBus,
      this.config,
    );
    this.dreamingMachine = new DreamingStateMachine(
      this.store,
      this.memoryService,
      this.contextCompiler,
      this.roleRunner,
      this.outboxProjector,
      this.embeddingIndexer,
      this.eventBus,
      this.config,
    );

    // Recover any unmaterialized outbox files left from prior interrupted sessions
    if (this.config.workspace.autoMaterializeOutbox) {
      this.outboxProjector.flushOutbox();
    }

    this.memory = this.memoryService;
    this.blueprint = this.createBlueprintFacade();
    this.pipeline = this.createPipelineFacade();
    this.workspace = this.createWorkspaceFacade();
  }

  registerModelProvider(provider: Provider): void {
    this.modelRuntime.registerProvider(provider);
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    return this.eventBus.subscribe(listener);
  }

  private async runWithManagedAbort<T>(
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.isShutDown) {
      throw new Error("NovelEngineHost 已停机 (shut down)。");
    }
    const controller = new AbortController();
    this.activeAbortController = controller;
    const task = fn(controller.signal);
    this.activeTaskPromise = task;
    this.emitStatusChanged();

    try {
      return await task;
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = undefined;
      }
      if (this.activeTaskPromise === task) {
        this.activeTaskPromise = undefined;
      }
      this.emitStatusChanged();
    }
  }

  private computeGlobalStatus(): {
    status: BookGlobalStatus;
    latestCommittedChapter: number;
    activeBlueprintRunId?: string;
    activeChapterRunId?: string;
    activeDreamingRunId?: string;
  } {
    const latestCommittedChapter =
      this.store.getLatestCommittedChapterNumber();
    const activeBp = this.store.getActiveBlueprintRun();
    const activeCh = this.store.getActiveChapterRun();
    const activeDr = this.store.getActiveDreamingRun();

    let status: BookGlobalStatus;
    if (activeBp) {
      status =
        activeBp.stage === "PAUSED" ? "PAUSED" : "BLUEPRINT_LOCKED";
    } else if (!this.store.hasCommittedGenesis()) {
      status = "UNINITIALIZED";
    } else if (activeCh) {
      if (activeCh.stage === "NEEDS_HUMAN") {
        status = "NEEDS_HUMAN";
      } else if (activeCh.stage === "PAUSED") {
        status = "PAUSED";
      } else {
        status = "CHAPTER_RUNNING";
      }
    } else if (activeDr) {
      status = activeDr.stage === "PAUSED" ? "PAUSED" : "DREAMING_RUNNING";
    } else {
      status = "IDLE";
    }

    return {
      status,
      latestCommittedChapter,
      activeBlueprintRunId: activeBp?.runId,
      activeChapterRunId: activeCh?.runId,
      activeDreamingRunId: activeDr?.runId,
    };
  }

  private emitStatusChanged(): void {
    const snap = this.computeGlobalStatus();
    this.eventBus.emit({
      type: "engine.status_changed",
      status: snap.status,
      activeRunId:
        snap.activeBlueprintRunId ??
        snap.activeChapterRunId ??
        snap.activeDreamingRunId,
      latestCommittedChapter: snap.latestCommittedChapter,
      timestamp: Date.now(),
    });
  }

  private createBlueprintFacade(): BlueprintControllerFacade {
    return {
      startRun: async (options) => {
        // Interlock rule: starting a mid-book amendment pauses any running chapter first
        if (this.activeAbortController) {
          this.activeAbortController.abort();
          try {
            await this.activeTaskPromise;
          } catch {
            // Active task paused cleanly
          }
        }
        return await this.runWithManagedAbort((signal) =>
          this.blueprintMachine.startRun(options, signal),
        );
      },
      submitDialogueTurn: async (runId, input, role) =>
        await this.runWithManagedAbort((signal) =>
          this.blueprintMachine.submitDialogueTurn(runId, input, role, signal),
        ),
      crystallizeAndAudit: async (runId) =>
        await this.runWithManagedAbort((signal) =>
          this.blueprintMachine.crystallizeAndAudit(runId, signal),
        ),
      resolveConflict: async (runId, choice: ConflictResolutionChoice) =>
        await this.runWithManagedAbort((signal) =>
          this.blueprintMachine.resolveConflict(runId, choice, signal),
        ),
      approveAndCommit: async (runId) => {
        const res = await this.blueprintMachine.approveAndCommit(runId);
        this.emitStatusChanged();
        return res;
      },
      abortRun: async (runId) => {
        if (this.activeAbortController) {
          this.activeAbortController.abort();
        }
        const res = this.blueprintMachine.abortRun(runId);
        this.emitStatusChanged();
        return res;
      },
      getRun: (runId) => this.store.getBlueprintRun(runId),
      getActiveRun: () => this.store.getActiveBlueprintRun(),
      getLatestConflictReport: (runId): CanonConflictReport | undefined =>
        this.store.getBlueprintRun(runId)?.conflictReport,
    };
  }

  private createPipelineFacade(): PipelineControllerFacade {
    return {
      getGlobalStatus: () => this.computeGlobalStatus(),
      runNextChapter: async (options) =>
        await this.runWithManagedAbort((signal) =>
          this.chapterMachine.startNextChapter(options, signal),
        ),
      resumeChapterRun: async (runId) =>
        await this.runWithManagedAbort((signal) =>
          this.chapterMachine.resumeRun(runId, signal),
        ),
      pauseActiveRun: async () => {
        if (this.activeAbortController) {
          this.activeAbortController.abort();
          try {
            await this.activeTaskPromise;
          } catch {
            // Cleanly paused
          }
        }
        this.emitStatusChanged();
      },
      abortChapterRun: async (runId) => {
        if (this.activeAbortController) {
          this.activeAbortController.abort();
        }
        const res = this.chapterMachine.abortRun(runId);
        this.emitStatusChanged();
        return res;
      },
      resolveChapterHumanGate: async (
        runId,
        decision,
      ): Promise<ChapterRunRecord | BlueprintRunRecord> => {
        if (decision.action === "escalate_to_amendment") {
          return await this.blueprint.startRun({
            mode: "amendment",
            triggerSource: "escalated_human",
            initialInput: decision.initialInput,
          });
        }
        return await this.runWithManagedAbort((signal) =>
          this.chapterMachine.resolveHumanGate(runId, decision, signal),
        );
      },
      runDreaming: async (options) =>
        await this.runWithManagedAbort((signal) =>
          this.dreamingMachine.runDreaming(options, signal),
        ),
      getChapterRun: (runId) => this.store.getChapterRun(runId),
      getDreamingRun: (runId) => this.store.getDreamingRun(runId),
    };
  }

  private createWorkspaceFacade(): WorkspaceSyncFacade {
    return {
      flushOutbox: async () => this.outboxProjector.flushOutbox(),
      reconcileManualEdits: async (options): Promise<WorkspaceSyncReport> => {
        const outboxFlushed = this.outboxProjector.flushOutbox();
        const modifiedFilesDetected =
          this.outboxProjector.reconcileManualEdits(options);
        const embeddingStats = this.store.getEmbeddingStats(
          this.embeddingIndexer.modelSignature,
        );
        return {
          outboxFlushed,
          modifiedFilesDetected,
          embeddingStats,
        };
      },
      syncDerivedEmbeddings: async () =>
        await this.embeddingIndexer.syncPending({
          onProgress: (p) => {
            this.eventBus.emit({
              type: "embedding.progress",
              ...p,
              timestamp: Date.now(),
            });
          },
        }),
      getWorkspaceReport: async (): Promise<WorkspaceSyncReport> => {
        const modifiedFilesDetected = this.outboxProjector.reconcileManualEdits({
          importChanges: false,
        });
        const embeddingStats = this.store.getEmbeddingStats(
          this.embeddingIndexer.modelSignature,
        );
        return {
          outboxFlushed: 0,
          modifiedFilesDetected,
          embeddingStats,
        };
      },
    };
  }

  /**
   * Graceful shutdown hook for CLI / Electron `before-quit`.
   * Aborts active runs, awaits settlement, flushes outbox, and closes SQLite WAL cleanly.
   */
  async shutdown(options?: { timeoutMs?: number }): Promise<void> {
    if (this.isShutDown) return;
    this.isShutDown = true;

    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }

    if (this.activeTaskPromise) {
      const timeoutMs = options?.timeoutMs ?? 5000;
      await Promise.race([
        this.activeTaskPromise.catch(() => undefined),
        new Promise((r) => setTimeout(r, timeoutMs)),
      ]);
    }

    if (this.config.workspace.autoMaterializeOutbox) {
      try {
        this.outboxProjector.flushOutbox();
      } catch {
        // Ignore on shutdown
      }
    }

    this.store.close();
  }
}

export function createNovelEngineHost(options?: {
  config?: NoveConfig;
  projectRootDir?: string;
  configPath?: string;
}): DefaultNovelEngineHost {
  return new DefaultNovelEngineHost(options);
}
