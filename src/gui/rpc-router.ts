import { randomUUID } from "node:crypto";
import {
  type BookProjectMeta,
  BookWorkspaceManager,
} from "../app/book-manager.js";
import type {
  BlueprintRunMode,
  BlueprintTriggerSource,
  ConflictResolutionChoice,
  CreativeLibertyLevel,
  EngineEvent,
  GenesisInteractionMode,
  NoveConfig,
  ProseQualityReport,
  SystemErrorCode,
  SystemErrorRecord,
} from "../domain/index.js";
import { ProseStyleScanner } from "../quality/index.js";

export class GuiRpcRouter {
  private readonly styleScanner = new ProseStyleScanner();
  private batchRunning = false;
  private batchTargetRemaining = 0;
  private syntheticSystemError?: SystemErrorRecord;
  private readonly extraListeners = new Set<(event: EngineEvent) => void>();

  constructor(readonly workspaceManager: BookWorkspaceManager) {}

  subscribe(listener: (event: EngineEvent) => void): () => void {
    const unsubWorkspace = this.workspaceManager.subscribe(listener);
    this.extraListeners.add(listener);
    return () => {
      unsubWorkspace();
      this.extraListeners.delete(listener);
    };
  }

  private emitEvent(event: EngineEvent): void {
    for (const listener of this.extraListeners) {
      listener(event);
    }
  }

  /**
   * Checks whether a newly committed chapter reaches a Volume boundary, Arc boundary,
   * or `dreamingIntervalChapters` milestone that requires an automatic Dreaming pass
   * before advancing to the next chapter in a batch run.
   */
  private resolveAutoDreamingTrigger(committedChapterNumber: number): {
    triggerReason: "volume_end" | "arc_end" | "interval";
    chapterRange: [number, number];
  } | null {
    const host = this.workspaceManager.getHost();
    if (!host || committedChapterNumber <= 0) {
      return null;
    }

    const alreadyDreamed = host.pipeline
      .listDreamingRuns()
      .some(
        (r) =>
          r.stage === "COMMITTED" &&
          r.chapterRange[1] === committedChapterNumber,
      );
    if (alreadyDreamed) {
      return null;
    }

    const volEnd = host.memory
      .getVolumePlans()
      .find((v) => v.chapterRange[1] === committedChapterNumber);
    if (volEnd) {
      return {
        triggerReason: "volume_end",
        chapterRange: [
          Math.max(1, volEnd.chapterRange[0]),
          committedChapterNumber,
        ],
      };
    }

    const arcEnd = host.memory
      .getArcPlans()
      .find((a) => a.chapterRange[1] === committedChapterNumber);
    if (arcEnd) {
      return {
        triggerReason: "arc_end",
        chapterRange: [Math.max(1, arcEnd.chapterRange[0]), committedChapterNumber],
      };
    }

    const interval = host.config.budgets.dreamingIntervalChapters;
    if (interval > 0 && committedChapterNumber % interval === 0) {
      return {
        triggerReason: "interval",
        chapterRange: [
          Math.max(1, committedChapterNumber - interval + 1),
          committedChapterNumber,
        ],
      };
    }

    return null;
  }

  /**
   * Builds a comprehensive UI state snapshot for the currently active book (or null if no book).
   */
  buildActiveBookSnapshot(atChapter?: number) {
    const activeBook = this.workspaceManager.getActiveBook();
    const host = this.workspaceManager.getHost();
    if (!activeBook || !host) {
      return null;
    }

    const globalStatus = host.pipeline.getGlobalStatus();
    const latestCh = globalStatus.latestCommittedChapter;
    const effectiveAtChapter =
      atChapter !== undefined
        ? Math.min(Math.max(0, atChapter), Math.max(0, latestCh))
        : latestCh;

    const chapters = host.memory.listChapters();
    const chapterDigests = host.memory.listChapterDigests();
    const digestMap = new Map(
      chapterDigests.map((d) => [d.chapterNumber, d]),
    );
    const allChapterRuns = host.pipeline.listChapterRuns();

    // Summarize chapter list items for L2-Left 1000-chapter tree
    const chapterItems = chapters.map((ch) => {
      const chRun = allChapterRuns.find(
        (r) => r.chapterNumber === ch.chapterNumber && r.styleQualityReport,
      );
      const report =
        chRun?.styleQualityReport ??
        this.styleScanner.scan(ch.content);
      return {
        chapterNumber: ch.chapterNumber,
        volumeNumber: ch.volumeNumber,
        arcId: ch.arcId,
        title: ch.title,
        wordCount: ch.wordCount,
        createdAt: ch.createdAt,
        aiToneScore: report.aiToneScore,
        initialAiToneScore: chRun?.initialAiToneScore ?? report.aiToneScore,
        hookSummary: digestMap.get(ch.chapterNumber)?.oneLineHook ?? "",
      };
    });

    // Compute average AI Tone Score across recent up to 5 chapters
    const recentItems = chapterItems.slice(-5);
    const avgAiToneScore =
      recentItems.length > 0
        ? Number(
            (
              recentItems.reduce((acc, item) => acc + item.aiToneScore, 0) /
              recentItems.length
            ).toFixed(1),
          )
        : 0;

    const totalWords = chapterItems.reduce((sum, c) => sum + c.wordCount, 0);

    const activeBlueprintRun = host.blueprint.getActiveRun();
    const blueprintRuns = host.blueprint.listRuns();
    const activeChapterRun = globalStatus.activeChapterRunId
      ? host.pipeline.getChapterRun(globalStatus.activeChapterRunId)
      : allChapterRuns[0];
    const dreamingRuns = host.pipeline.listDreamingRuns();

    const constitution = host.memory.getConstitution();
    const authorProfile = host.memory.getAuthorProfile();
    const bookRoadmap = host.memory.getBookRoadmap();
    const volumePlans = host.memory.getVolumePlans();
    const arcPlans = host.memory.getArcPlans();
    const facetRegistry = host.memory.getFacetRegistry();
    const scaleAlerts = host.memory.getScaleAlerts();
    const pendingBridges = host.memory.getPendingDiegeticBridges();

    const entities = host.memory.listEntities();
    const temporalFacts = host.memory.listTemporalFacts({
      atChapter: effectiveAtChapter,
    });
    const allTemporalFacts = host.memory.listTemporalFacts({
      includeHistorical: true,
    });
    const foreshadowing = host.memory.listForeshadowing();
    const dormantAlerts = host.memory.detectDormantForeshadowing(
      effectiveAtChapter,
    );
    const timelineEvents = host.memory.listTimelineEvents(
      [0, effectiveAtChapter],
    );
    const wikiPages = host.memory.listWikiPages();
    const activeIndex = host.memory.getActiveIndex(
      effectiveAtChapter,
    );
    const canonSnapshots = host.store.listCanonSnapshots();

    const embeddingStats = host.store.getEmbeddingStats(
      host.embeddingIndexer.modelSignature,
    );

    return {
      book: activeBook,
      globalStatus: {
        ...globalStatus,
        latestSystemError:
          this.syntheticSystemError ?? globalStatus.latestSystemError,
        batchRunning: this.batchRunning,
        batchTargetRemaining: this.batchTargetRemaining,
      },
      metrics: {
        totalChapters: chapters.length,
        totalWords,
        avgAiToneScore,
        currentVolume: activeIndex.currentVolume,
        currentArcId: activeIndex.currentArcId,
        embeddingStats,
      },
      chapters: chapterItems,
      runs: {
        activeBlueprintRun,
        blueprintRuns,
        activeChapterRun,
        recentChapterRuns: allChapterRuns.slice(0, 30),
        dreamingRuns,
      },
      codex: {
        asOfChapter: effectiveAtChapter,
        latestCommittedChapter: latestCh,
        constitution,
        authorProfile,
        bookRoadmap,
        volumePlans,
        arcPlans,
        facetRegistry,
        scaleAlerts,
        pendingBridges,
        activeIndex,
        entities,
        temporalFacts,
        allTemporalFacts,
        foreshadowing,
        dormantAlerts,
        timelineEvents,
        wikiPages,
        canonSnapshots,
      },
    };
  }

  getChapterDetail(chapterNumber: number) {
    const host = this.workspaceManager.getHost();
    if (!host) {
      throw new Error("当前没有打开的书籍项目。");
    }

    const chapter = host.memory.getChapter(chapterNumber);
    const digests = host.memory.listChapterDigests([
      chapterNumber,
      chapterNumber,
    ]);
    const runs = host.pipeline.listChapterRuns(chapterNumber);
    const latestRun = runs[0];

    const effectiveContent =
      chapter?.content ?? latestRun?.draft?.content ?? "";

    let styleQualityReport: ProseQualityReport | undefined =
      latestRun?.styleQualityReport;
    if (!styleQualityReport && effectiveContent) {
      const protectedEntityNames = host.memory
        .listEntities()
        .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])])
        .filter(Boolean);
      styleQualityReport = this.styleScanner.scan(effectiveContent, {
        customCliches: host.memory.getConstitution()?.taboos ?? [],
        protectedEntityNames,
      });
    }

    const writerMemo = host.workspace.compileWriterMemoPreview(
      chapterNumber,
      latestRun?.runId,
    );

    const factsInChapter = host.memory
      .listTemporalFacts({ includeHistorical: true })
      .filter((f) => f.validFromChapter === chapterNumber);
    const eventsInChapter = host.memory.listTimelineEvents([
      chapterNumber,
      chapterNumber,
    ]);

    return {
      chapterNumber,
      chapter,
      digest: digests[0],
      latestRun,
      runs,
      styleQualityReport,
      initialAiToneScore:
        latestRun?.initialAiToneScore ?? styleQualityReport?.aiToneScore ?? 0,
      styleReplacements: latestRun?.styleReplacements ?? [],
      writerMemo,
      factsInChapter,
      eventsInChapter,
    };
  }

  async dispatch(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    switch (method) {
      // ======================================================================
      // Books & Workspace State (L0 Switcher & Empty State)
      // ======================================================================
      case "books.getState": {
        const atChapter =
          typeof params.atChapter === "number" ? params.atChapter : undefined;
        return {
          activeBook: this.workspaceManager.getActiveBook(),
          books: this.workspaceManager.listBooks(),
          snapshot: this.buildActiveBookSnapshot(atChapter),
          configState: this.workspaceManager.getConfig(),
        };
      }

      case "books.create": {
        const title = String(params.title ?? "未命名长篇小说");
        const genre = String(params.genre ?? "综合长篇");
        const initialInput =
          typeof params.initialInput === "string"
            ? params.initialInput.trim()
            : "";
        const created: BookProjectMeta = await this.workspaceManager.createBook({
          title,
          genre,
        });

        const host = this.workspaceManager.getHost();
        if (host && initialInput.length > 0) {
          await host.blueprint.startRun({
            mode: "genesis",
            triggerSource: "author",
            initialInput,
          });
        }

        return {
          activeBook: created,
          books: this.workspaceManager.listBooks(),
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "books.switch": {
        const bookId = String(params.bookId ?? "");
        const switched = await this.workspaceManager.switchBook(bookId);
        return {
          activeBook: switched,
          books: this.workspaceManager.listBooks(),
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "books.closeActive": {
        await this.workspaceManager.closeActiveBook();
        return {
          activeBook: null,
          books: this.workspaceManager.listBooks(),
          snapshot: null,
        };
      }

      case "books.delete": {
        const bookId = String(params.bookId ?? "");
        await this.workspaceManager.deleteBook(bookId);
        return {
          activeBook: this.workspaceManager.getActiveBook(),
          books: this.workspaceManager.listBooks(),
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      // ======================================================================
      // Studio (Chapter Detail, Manuscript Editing, Prose X-Ray)
      // ======================================================================
      case "studio.getChapterDetail": {
        const chapterNumber = Number(params.chapterNumber ?? 1);
        return this.getChapterDetail(chapterNumber);
      }

      case "studio.saveManualChapter": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const chapterNumber = Number(params.chapterNumber);
        const title = String(params.title ?? "");
        const content = String(params.content ?? "");
        await host.workspace.saveManualChapterEdit(
          chapterNumber,
          title,
          content,
        );
        return {
          detail: this.getChapterDetail(chapterNumber),
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "studio.reconcileWorkspace": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const importChanges = Boolean(params.importChanges ?? true);
        const report = await host.workspace.reconcileManualEdits({
          importChanges,
        });
        return {
          report,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "studio.rescanChapterStyle": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const chapterNumber = Number(params.chapterNumber ?? 1);
        const ch = host.memory.getChapter(chapterNumber);
        const runs = host.pipeline.listChapterRuns(chapterNumber);
        const latestRun = runs[0];
        const text = ch?.content ?? latestRun?.draft?.content ?? "";
        const protectedEntityNames = host.memory
          .listEntities()
          .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])])
          .filter(Boolean);
        const report = this.styleScanner.scan(text, {
          customCliches: host.memory.getConstitution()?.taboos ?? [],
          protectedEntityNames,
          targetGenre:
            host.memory.getConstitution()?.styleGuide.join(" ") ?? "",
        });
        if (latestRun) {
          latestRun.styleQualityReport = report;
          host.store.saveChapterRun(latestRun);
        }
        return {
          report,
          detail: this.getChapterDetail(chapterNumber),
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      // ======================================================================
      // Pipeline (Single/Batch Chapter Run, Pause, Human Gate, System Error)
      // ======================================================================
      case "pipeline.runNextChapter": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const run = await host.pipeline.runNextChapter();
        return {
          run,
          detail: this.getChapterDetail(run.chapterNumber),
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "pipeline.runBatchChapters": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        if (this.batchRunning) {
          return {
            started: false,
            snapshot: this.buildActiveBookSnapshot(),
          };
        }
        const count = Math.min(100, Math.max(1, Number(params.count ?? 3)));
        this.batchRunning = true;
        this.batchTargetRemaining = count;

        void (async () => {
          try {
            // If the current latestCommittedChapter already sits at an un-dreamed boundary
            // (e.g. batch was paused or interrupted right at Ch.20 before Dreaming finished),
            // complete Dreaming first before starting Ch.21.
            const initialCommitted =
              host.store.getLatestCommittedChapterNumber();
            const pendingInitialDream =
              this.resolveAutoDreamingTrigger(initialCommitted);
            if (pendingInitialDream && this.batchRunning) {
              this.emitEvent({
                type: "engine.status_changed",
                status: "DREAMING_RUNNING",
                latestCommittedChapter: initialCommitted,
                timestamp: Date.now(),
              });
              const dreamRun =
                await host.pipeline.runDreaming(pendingInitialDream);
              if (dreamRun.stage !== "COMMITTED") {
                return;
              }
            }

            for (let i = 0; i < count; i++) {
              if (!this.batchRunning) break;
              this.batchTargetRemaining = count - i;
              this.emitEvent({
                type: "engine.status_changed",
                status: "CHAPTER_RUNNING",
                latestCommittedChapter:
                  host.store.getLatestCommittedChapterNumber(),
                timestamp: Date.now(),
              });
              const run = await host.pipeline.runNextChapter();
              if (run.stage !== "COMMITTED") {
                // Stopped at PAUSED, NEEDS_HUMAN, or ABORTED
                break;
              }

              // Check if the just-committed chapter hit an Arc/Volume/Interval boundary for Dreaming
              const autoDream = this.resolveAutoDreamingTrigger(
                run.chapterNumber,
              );
              if (autoDream && this.batchRunning) {
                this.emitEvent({
                  type: "engine.status_changed",
                  status: "DREAMING_RUNNING",
                  latestCommittedChapter: run.chapterNumber,
                  timestamp: Date.now(),
                });
                const dreamRun = await host.pipeline.runDreaming(autoDream);
                if (dreamRun.stage !== "COMMITTED") {
                  break;
                }
                if (
                  this.batchRunning &&
                  host.config.evaluation?.enabled &&
                  host.config.evaluation?.autoRunAfterArc !== false
                ) {
                  try {
                    await host.evaluation.runArcEvaluation({
                      chapterRange: dreamRun.chapterRange,
                      triggerReason: "arc_end",
                    });
                  } catch {
                    // Arc evaluation failure must not block continuing the batch pipeline
                  }
                }
              }
            }

            if (
              this.batchRunning &&
              host.config.evaluation?.enabled &&
              host.config.evaluation?.autoRunAfterBatch
            ) {
              await host.evaluation.runBookEvaluation({
                triggerReason: "batch_complete",
              });
            }
          } catch {
            // System error already classified and emitted by engine-host
          } finally {
            this.batchRunning = false;
            this.batchTargetRemaining = 0;
            this.emitEvent({
              type: "engine.status_changed",
              status: host.pipeline.getGlobalStatus().status,
              latestCommittedChapter:
                host.store.getLatestCommittedChapterNumber(),
              timestamp: Date.now(),
            });
          }
        })();

        return {
          started: true,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "pipeline.resumeChapterRun": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const run = await host.pipeline.resumeChapterRun(runId);
        return {
          run,
          detail: this.getChapterDetail(run.chapterNumber),
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "pipeline.abortChapterRun": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const run = await host.pipeline.abortChapterRun(runId);
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "pipeline.pause": {
        this.batchRunning = false;
        this.batchTargetRemaining = 0;
        const host = this.workspaceManager.getHost();
        if (host) {
          await host.pipeline.pauseActiveRun();
        }
        return {
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "pipeline.resolveHumanGate": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const decision = params.decision as Parameters<
          typeof host.pipeline.resolveChapterHumanGate
        >[1];
        const result = await host.pipeline.resolveChapterHumanGate(
          runId,
          decision,
        );
        return {
          result,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "pipeline.clearSystemError": {
        this.syntheticSystemError = undefined;
        const host = this.workspaceManager.getHost();
        if (host) {
          host.pipeline.clearSystemError();
        }
        return {
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "pipeline.triggerSystemError": {
        const errorCode =
          (params.errorCode as SystemErrorCode) ?? "API_AUTH_FAILED";
        const message = String(
          params.message ??
            "HTTP 401 Unauthorized: API Key 认证失效或账户余额不足，请检查引擎设置。",
        );
        const errRecord: SystemErrorRecord = {
          errorId: randomUUID(),
          errorCode,
          message,
          role: typeof params.role === "string" ? params.role : "writer",
          timestamp: Date.now(),
        };
        this.syntheticSystemError = errRecord;
        this.emitEvent({
          type: "engine.error",
          error: errRecord,
          timestamp: errRecord.timestamp,
        });
        return {
          error: errRecord,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      // ======================================================================
      // Blueprint (Genesis & Mid-Book Amendment)
      // ======================================================================
      case "blueprint.startRun": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const mode = (params.mode as BlueprintRunMode) ?? "amendment";
        const triggerSource =
          (params.triggerSource as BlueprintTriggerSource) ?? "author";
        const initialInput =
          typeof params.initialInput === "string"
            ? params.initialInput
            : undefined;
        const interactionMode =
          typeof params.interactionMode === "string"
            ? (params.interactionMode as GenesisInteractionMode)
            : undefined;
        const creativeLiberty =
          typeof params.creativeLiberty === "string"
            ? (params.creativeLiberty as CreativeLibertyLevel)
            : undefined;
        const templateId =
          typeof params.templateId === "string" ? params.templateId : undefined;
        const run = await host.blueprint.startRun({
          mode,
          triggerSource,
          initialInput,
          interactionMode,
          creativeLiberty,
          templateId,
        });
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.selectPitch": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const pitchId = String(params.pitchId ?? "");
        const feedback =
          typeof params.feedback === "string" ? params.feedback : undefined;
        const run = await host.blueprint.selectPitch(runId, pitchId, feedback);
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.reviseSampleProse": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const feedback = String(params.feedback ?? "");
        const run = await host.blueprint.reviseSampleProse(runId, feedback);
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.submitDialogueTurn": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const input = String(params.input ?? "");
        const role =
          params.role === "editor" ? ("editor" as const) : ("author" as const);
        const run = await host.blueprint.submitDialogueTurn(runId, input, role);
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.crystallizeAndAudit": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const run = await host.blueprint.crystallizeAndAudit(runId);
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.resolveConflict": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const choice = params.choice as ConflictResolutionChoice;
        const run = await host.blueprint.resolveConflict(runId, choice);
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.approveAndCommit": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const run = await host.blueprint.approveAndCommit(runId);
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.abortRun": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        const run = await host.blueprint.abortRun(runId);
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.planNextArcInVolume": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const run = await host.blueprint.planNextArcInVolume({
          volumeNumber:
            typeof params.volumeNumber === "number"
              ? params.volumeNumber
              : undefined,
          authorHint:
            typeof params.authorHint === "string" ? params.authorHint : undefined,
        });
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "blueprint.startNextVolumeGenesis": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const completedVolumeNumber = Number(params.completedVolumeNumber ?? 1);
        const res = await host.blueprint.startNextVolumeGenesis({
          completedVolumeNumber,
          authorNextVolumeDirection:
            typeof params.authorNextVolumeDirection === "string"
              ? params.authorNextVolumeDirection
              : undefined,
        });
        return {
          ...res,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      // ======================================================================
      // Codex & Time-Machine (Temporal Snapshot at Chapter K)
      // ======================================================================
      case "codex.getSnapshotAtChapter": {
        const atChapter =
          typeof params.atChapter === "number" ? params.atChapter : undefined;
        return {
          snapshot: this.buildActiveBookSnapshot(atChapter),
        };
      }

      case "codex.getEntityDetail": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const entityId = String(params.entityId ?? "");
        const atChapter =
          typeof params.atChapter === "number" ? params.atChapter : undefined;
        const view = host.memory.getEntityView(entityId, atChapter);
        const fullHistoryFacts = host.memory.listTemporalFacts({
          subjectId: entityId,
          includeHistorical: true,
        });
        return {
          view,
          fullHistoryFacts,
        };
      }

      case "workspace.flushOutbox": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const flushed = await host.workspace.flushOutbox();
        return {
          flushed,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      // ======================================================================
      // Dreaming (Cross-Volume Offline Consolidation)
      // ======================================================================
      case "dreaming.run": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const run = await host.pipeline.runDreaming({
          triggerReason: "manual",
        });
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "dreaming.syncEmbeddings": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const stats = await host.workspace.syncDerivedEmbeddings();
        return {
          stats,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      // ======================================================================
      // Evaluation (Built-in Heterogeneous Multi-Judge Blind Evaluation)
      // ======================================================================
      case "evaluation.run": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const run = await host.evaluation.runBookEvaluation({
          triggerReason: "manual",
          ...(Array.isArray(params.chapterRange) && params.chapterRange.length === 2
            ? {
                chapterRange: [
                  Number(params.chapterRange[0]),
                  Number(params.chapterRange[1]),
                ] as [number, number],
              }
            : {}),
          ...(Array.isArray(params.judgeIds)
            ? { judgeIds: params.judgeIds.map((x) => String(x)) }
            : {}),
          ...(typeof params.chunkSizeChapters === "number"
            ? { chunkSizeChapters: params.chunkSizeChapters }
            : {}),
          ...(typeof params.skipLayer2 === "boolean"
            ? { skipLayer2: params.skipLayer2 }
            : {}),
        });
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "evaluation.getLatest": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        return {
          run: host.evaluation.getLatestEvaluationRun() ?? null,
        };
      }

      case "evaluation.listRuns": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        return {
          runs: host.evaluation.listEvaluationRuns(),
        };
      }

      case "evaluation.getRun": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const runId = String(params.runId ?? "");
        return {
          run: host.evaluation.getEvaluationRun(runId) ?? null,
        };
      }

      case "evaluation.runArc": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        const run = await host.evaluation.runArcEvaluation({
          triggerReason: "manual",
          ...(Array.isArray(params.chapterRange) && params.chapterRange.length === 2
            ? {
                chapterRange: [
                  Number(params.chapterRange[0]),
                  Number(params.chapterRange[1]),
                ] as [number, number],
              }
            : {}),
          ...(typeof params.arcId === "string" && params.arcId.trim()
            ? { arcId: params.arcId.trim() }
            : {}),
          ...(typeof params.enableSurgicalRepair === "boolean"
            ? { enableSurgicalRepair: params.enableSurgicalRepair }
            : {}),
          ...(typeof params.skipLayer2 === "boolean"
            ? { skipLayer2: params.skipLayer2 }
            : {}),
        });
        return {
          run,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      case "evaluation.getFeedbackState": {
        const host = this.workspaceManager.getHost();
        if (!host) throw new Error("当前没有打开的书籍项目。");
        return {
          canonicalDetailLocks: host.evaluation.getCanonicalDetailLocks(),
          nextArcSteeringPatch: host.evaluation.getNextArcSteeringPatch() ?? null,
          narrativeObligations: host.evaluation.getNarrativeObligations(),
          qualityEcg: host.evaluation.getQualityEcg(),
          tropeFingerprintLedger:
            host.evaluation.getTropeFingerprintLedger() ?? null,
        };
      }

      // ======================================================================
      // Engine & Model Settings (.nove/config.json)
      // ======================================================================
      case "settings.getConfig": {
        return this.workspaceManager.getConfig();
      }

      case "settings.saveConfig": {
        const nextConfig = params.config as NoveConfig;
        const saved = await this.workspaceManager.saveConfig(nextConfig);
        return {
          configState: saved,
          snapshot: this.buildActiveBookSnapshot(),
        };
      }

      default:
        throw new Error(`未知的 GUI RPC 方法: ${method}`);
    }
  }
}
