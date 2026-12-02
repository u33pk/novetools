import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BlindEvaluationChapterPayload,
  buildJudgeExecutionOverrides,
  computeSingleJudgeRubricScore,
  type IsolatedRoleAgentRunner,
} from "../agents/index.js";
import type {
  ArcRepairEntry,
  BookEvaluationRunRecord,
  CanonicalDetailLock,
  EvaluationJudgeConfig,
  EvaluationRunStage,
  EvaluationScope,
  JudgeAuditReport,
  JudgeChunkAuditResult,
  NextArcSteeringPatch,
  NarrativeObligation,
  NoveConfig,
  QualityEcgPoint,
  RepairCandidateItem,
  RunBookEvaluationOptions,
  StructuralRepairTicket,
  TropeFingerprint,
  TropeFingerprintLedger,
} from "../domain/index.js";
import {
  applySafeStyleReplacements,
  buildCalibratedAuditRubricPrompt,
  evaluateBookDeterministicMetrics,
  ProseStyleScanner,
} from "../quality/index.js";
import type { NovelSqliteStore, OutboxProjector } from "../storage/index.js";
import type { TypedDecisionProvider } from "../decision/index.js";
import type { MemoryService } from "../memory/index.js";
import { ChapterPipelineHelpers } from "./chapter-helpers.js";
import type { EngineEventBus } from "./event-bus.js";

function atomicWriteText(filePath: string, content: string): void {
  const tmpPath = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, content, "utf8");
  renameSync(tmpPath, filePath);
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const safeSize = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const safeLimit = Math.max(1, Math.min(limit, items.length || 1));
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]!, idx);
    }
  }

  await Promise.all(Array.from({ length: safeLimit }, () => next()));
  return results;
}

export class EvaluationStateMachine {
  constructor(
    private readonly store: NovelSqliteStore,
    private readonly roleRunner: IsolatedRoleAgentRunner,
    private readonly eventBus: EngineEventBus,
    private readonly config: NoveConfig,
    private readonly outboxProjector?: OutboxProjector,
    private readonly decisionProvider?: TypedDecisionProvider,
    private readonly memoryService?: MemoryService,
  ) {}

  private collectProtectedEntityNames(): string[] {
    const profile = this.store.getAuthorProfile();
    return Array.from(
      new Set([
        ...this.store
          .listEntities()
          .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])]),
        ...(profile?.stageCatalog ?? []).map((s) => s.name),
      ]),
    )
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
  }

  private collectCharacterNames(): string[] {
    return Array.from(
      new Set(
        this.store
          .listEntities()
          .filter((e) => e.type === "character")
          .flatMap((e) => [e.canonicalName, ...(e.aliases ?? [])]),
      ),
    )
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
  }

  private buildCoolingPatterns(): RegExp[] {
    const patterns: RegExp[] = [];
    const phrases = new Set(
      this.store.getNextArcSteeringPatch()?.extraCooledPhrases ?? [],
    );
    for (const phrase of phrases) {
      if (phrase.length < 2 || phrase.length > 12) continue;
      const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      patterns.push(new RegExp(escaped, "g"));
    }
    const fingerprints =
      this.store.getNextArcSteeringPatch()?.tropeFingerprints ?? [];
    const families = new Set(
      fingerprints.filter((f) => f.kind === "morphological_family").map((f) => f.pattern),
    );
    if (families.has("死死+动词") || phrases.has("死死盯着")) {
      patterns.push(/死死[\u4e00-\u9fa5]{1,5}/g);
    }
    if (families.has("指节/骨节+发白") || phrases.has("指节泛白")) {
      patterns.push(/(?:指节|骨节|手指)[^，。！？\n]{0,6}(?:发白|泛白|惨白)/g);
    }
    return patterns;
  }

  private async validateSurgicalCandidate(
    before: string,
    after: string,
    protectedEntityNames: string[],
    signal?: AbortSignal,
  ): Promise<string[]> {
    const issues: string[] = [];
    const scanner = new ProseStyleScanner();
    const beforeReport = scanner.scan(before, { protectedEntityNames });
    const afterReport = scanner.scan(after, { protectedEntityNames });
    if (afterReport.clicheCount > beforeReport.clicheCount) {
      issues.push("补丁后套话/冷却词数量上升");
    }
    if (
      (afterReport.expositionDumpCount ?? 0) >
      (beforeReport.expositionDumpCount ?? 0)
    ) {
      issues.push("补丁后解说腔段落增加");
    }
    if (this.decisionProvider?.isEnabled()) {
      const [beforeSem, afterSem] = await Promise.all([
        this.decisionProvider.scanProseParagraphsSemantically(
          before,
          { maxChunks: 6 },
          signal,
        ),
        this.decisionProvider.scanProseParagraphsSemantically(
          after,
          { maxChunks: 6 },
          signal,
        ),
      ]);
      if (
        beforeSem &&
        afterSem &&
        afterSem.spans.filter((s) => s.severity === "major").length >
          beforeSem.spans.filter((s) => s.severity === "major").length
      ) {
        issues.push("语义复查发现补丁引入新的表达病灶");
      }
    }
    return issues;
  }

  private formatDetailLocksSummary(locks: CanonicalDetailLock[]): string {
    if (locks.length === 0) return "";
    return locks
      .slice(0, 30)
      .map(
        (l) =>
          `- [${l.subjectName} | ${l.category} | Ch.${l.sourceChapter}] ${l.detailFact}`,
      )
      .join("\n");
  }

  private formatObligationsSummary(): string {
    return this.store
      .getNarrativeObligations()
      .filter(
        (o) =>
          o.status === "open" ||
          o.status === "scheduled" ||
          o.status === "addressed",
      )
      .slice(0, 16)
      .map(
        (o) =>
          `- [${o.obligationId} | ${o.status} | due Ch.${o.dueByChapter}] ${o.summary}${o.scheduledChapter ? ` (scheduled Ch.${o.scheduledChapter})` : ""}`,
      )
      .join("\n");
  }

  private updateTropeFingerprintLedger(
    incomingPatterns: Array<string | TropeFingerprint>,
    asOfChapter: number,
  ): TropeFingerprintLedger {
    const prev = this.store.getTropeFingerprintLedger();
    const map = new Map<
      string,
      TropeFingerprintLedger["entries"][number]
    >();
    for (const e of prev?.entries ?? []) {
      map.set(e.pattern, { ...e });
    }
    for (const item of incomingPatterns) {
      const structured: TropeFingerprint | undefined =
        typeof item === "string" ? undefined : item;
      const raw = typeof item === "string" ? item : item.pattern;
      const clean = raw.replace(/[：:]\s*\+?\d+.*$/, "").trim();
      if (clean.length < 2 || clean.length > 80) continue;
      const key = structured
        ? `${structured.kind}::${structured.narrativeFunction}::${clean}`
        : clean;
      const cur = map.get(key);
      if (cur) {
        cur.count += 1;
        cur.lastSeenChapter = asOfChapter;
      } else {
        map.set(key, {
          ...(structured?.kind ? { kind: structured.kind } : {}),
          pattern: clean,
          narrativeFunction: structured?.narrativeFunction,
          requiredNewEffect: structured?.requiredNewEffect,
          cooldownUntilChapter:
            structured?.cooldownUntilChapter ?? asOfChapter + 8,
          count: 1,
          lastSeenChapter: asOfChapter,
        });
      }
    }
    const entries = Array.from(map.values())
      .sort((a, b) => b.count - a.count || b.lastSeenChapter - a.lastSeenChapter)
      .slice(0, 24);
    const compactSummary = entries
      .slice(0, 14)
      .map((e) => `${e.pattern}(×${e.count},末见Ch.${e.lastSeenChapter})`)
      .join("；")
      .slice(0, 480);

    const ledger: TropeFingerprintLedger = {
      entries,
      compactSummary,
      updatedAtChapter: asOfChapter,
      updatedAt: Date.now(),
    };
    this.store.saveTropeFingerprintLedger(ledger, asOfChapter);
    return ledger;
  }

  private distillAndPersistFeedbackPatch(
    run: BookEvaluationRunRecord,
    protectedEntityNames: string[],
  ): {
    steeringPatch: NextArcSteeringPatch;
    allLocks: CanonicalDetailLock[];
    classACandidates: RepairCandidateItem[];
    sceneRewriteCandidates: RepairCandidateItem[];
    classBCandidates: RepairCandidateItem[];
  } {
    const completedJudges = run.judgeReports.filter((j) => j.status === "completed");
    const now = Date.now();
    const endCh = run.chapterRange[1];

    const rawCooled: string[] = [];
    const rawBannedLoops: string[] = [];
    const rawStaleThreads: string[] = [];
    const rawFingerprints: string[] = [];
    const structuredFingerprints: TropeFingerprint[] = [];
    const incomingLocks: CanonicalDetailLock[] = [];
    const classACandidates: RepairCandidateItem[] = [];
    const sceneRewriteCandidates: RepairCandidateItem[] = [];
    const classBCandidates: RepairCandidateItem[] = [];

    for (const jr of completedJudges) {
      if (jr.steeringRecommendations) {
        rawCooled.push(...jr.steeringRecommendations.extraCooledPhrases);
        rawBannedLoops.push(...jr.steeringRecommendations.bannedFormulaLoops);
        rawStaleThreads.push(...jr.steeringRecommendations.staleThreadReminders);
        rawFingerprints.push(...jr.steeringRecommendations.tropeFingerprints);
        structuredFingerprints.push(
          ...(jr.steeringRecommendations.structuredFingerprints ?? []),
        );
      }
      for (const l of jr.extractedDetailLocks ?? []) {
        incomingLocks.push({
          lockId: `lock_${now}_${randomUUID().slice(0, 6)}`,
          ...(l.subjectEntityId ? { subjectEntityId: l.subjectEntityId } : {}),
          subjectName: l.subjectName,
          category: l.category,
          detailFact: l.detailFact,
          evidenceQuote: l.evidenceQuote,
          sourceChapter: l.sourceChapter,
          validFromChapter: l.validFromChapter ?? l.sourceChapter,
          updatedAt: now,
        });
      }
      for (const rc of jr.repairCandidates ?? []) {
        const repairLevel =
          rc.repairLevel ??
          (rc.repairClass === "class_b_structural"
            ? "L3_STRUCTURAL_REPLAN"
            : jr.focus === "logic_continuity"
              ? "L1_OBJECTIVE_SPAN"
              : "L2_SCENE_REWRITE");
        const normalized = { ...rc, repairLevel };
        if (repairLevel === "L1_OBJECTIVE_SPAN") {
          classACandidates.push(normalized);
        } else if (repairLevel === "L2_SCENE_REWRITE") {
          sceneRewriteCandidates.push(normalized);
        } else if (repairLevel === "L3_STRUCTURAL_REPLAN") {
          classBCandidates.push(normalized);
        }
      }
    }

    // Filter extraCooledPhrases against entity/faction/stage names and enforce short root length
    const safeCooled = Array.from(
      new Set(
        rawCooled
          .map((p) => p.trim())
          .filter((p) => {
            if (p.length < 2 || p.length > 10) return false;
            if (/[。！？\n]/.test(p)) return false;
            return !protectedEntityNames.some(
              (pn) => p === pn || p.includes(pn) || pn.includes(p),
            );
          }),
      ),
    );

    // Carry forward a bounded tail of prior cooled phrases so cured catchphrases don't rebound 1 arc later
    const prevPatch = this.store.getNextArcSteeringPatch();
    const mergedCooled = Array.from(
      new Set([...safeCooled, ...(prevPatch?.extraCooledPhrases ?? []).slice(0, 6)]),
    ).slice(0, 14);

    const allLocks = this.store.upsertCanonicalDetailLocks(incomingLocks, endCh);
    this.updateTropeFingerprintLedger(
      [...rawFingerprints, ...structuredFingerprints],
      endCh,
    );

    const existingObligations = this.store.getNarrativeObligations();
    const entities = this.store.listEntities();
    const foreshadowing = this.store.listForeshadowing();
    const obligationInputs: NarrativeObligation[] = [];
    for (const reminder of Array.from(new Set(rawStaleThreads))) {
      const summary = reminder.trim();
      if (summary.length < 6) continue;
      const sourceChapter =
        Number(/Ch\.?\s*(\d+)/i.exec(summary)?.[1]) || endCh;
      const digest = createHash("sha256")
        .update(summary)
        .digest("hex")
        .slice(0, 12);
      const previous = existingObligations.find(
        (o) => o.obligationId === `obl_${digest}`,
      );
      obligationInputs.push({
        obligationId: `obl_${digest}`,
        summary,
        relatedEntityIds: entities
          .filter(
            (e) =>
              summary.includes(e.canonicalName) ||
              (e.aliases ?? []).some((a) => a && summary.includes(a)),
          )
          .map((e) => e.id)
          .slice(0, 6),
        relatedForeshadowingIds: foreshadowing
          .filter((f) => summary.includes(f.title))
          .map((f) => f.id)
          .slice(0, 4),
        sourceEvaluationRunId: run.runId,
        sourceChapter,
        dueByChapter: previous?.dueByChapter ?? endCh + 10,
        status: previous?.status ?? "open",
        scheduledChapter: previous?.scheduledChapter,
        addressedChapter: previous?.addressedChapter,
        updatedAt: now,
      });
    }
    for (const jr of completedJudges) {
      for (const update of jr.steeringRecommendations?.obligationUpdates ?? []) {
        const existing = existingObligations.find(
          (o) => o.obligationId === update.obligationId,
        );
        const source = this.store.getChapter(update.chapterNumber);
        if (!existing || !source || !update.evidenceQuote.trim()) continue;
        const compact = (s: string) =>
          s.replace(/[\s“”"‘’'「」《》…—\-·,.，。！？；：]/g, "");
        if (!compact(source.content).includes(compact(update.evidenceQuote))) {
          continue;
        }
        if (
          update.status !== "resolved" &&
          update.status !== "intentionally_abandoned" &&
          update.status !== "still_open"
        ) {
          continue;
        }
        obligationInputs.push({
          ...existing,
          status:
            update.status === "still_open" ? "open" : update.status,
          addressedChapter: update.chapterNumber,
          resolutionEvidenceQuote: update.evidenceQuote,
          resolutionNote: update.note,
          updatedAt: now,
        });
      }
    }
    if (obligationInputs.length > 0) {
      this.store.upsertNarrativeObligations(obligationInputs, endCh);
    }

    // Infer next arc range if available
    const nextArc = this.store
      .getArcPlans()
      .find((a) => a.chapterRange[0] > endCh);

    const steeringPatch: NextArcSteeringPatch = {
      patchId: `steer_${now}_${randomUUID().slice(0, 6)}`,
      sourceEvaluationRunId: run.runId,
      generatedAfterChapter: endCh,
      ...(nextArc ? { targetArcRange: nextArc.chapterRange } : {}),
      extraCooledPhrases: mergedCooled,
      bannedFormulaLoops: Array.from(new Set(rawBannedLoops)).slice(0, 6),
      staleThreadReminders: Array.from(new Set(rawStaleThreads)).slice(0, 5),
      tropeFingerprints: structuredFingerprints.slice(0, 12),
      newDetailLocks: incomingLocks
        .filter((candidate) =>
          allLocks.some((accepted) => accepted.lockId === candidate.lockId),
        )
        .slice(0, 12),
      updatedAt: now,
    };
    this.store.saveNextArcSteeringPatch(steeringPatch, endCh);

    return {
      steeringPatch,
      allLocks,
      classACandidates,
      sceneRewriteCandidates,
      classBCandidates,
    };
  }

  private async revalidateAndCommitSurgicalChapter(
    chapterNumber: number,
    patchedContent: string,
    signal?: AbortSignal,
  ): Promise<{ committed: boolean; issues: string[] }> {
    if (!this.memoryService) {
      return { committed: false, issues: ["未挂载 MemoryService，拒绝仅改正文而不校验 Canon"] };
    }
    const originalRun = this.store
      .listChapterRuns(chapterNumber)
      .find(
        (r) =>
          r.stage === "COMMITTED" &&
          r.brief &&
          r.draft &&
          r.memoryProposal,
      );
    if (!originalRun?.brief || !originalRun.draft) {
      return { committed: false, issues: ["找不到原章已提交上下文，拒绝外科修复"] };
    }

    const helpers = new ChapterPipelineHelpers(this.store, this.memoryService);
    const brief = originalRun.brief;
    const draft = {
      ...originalRun.draft,
      content: patchedContent,
      wordCount: patchedContent.length,
    };
    const participantIds = Array.from(
      new Set([
        ...brief.beats.scenes.flatMap((s) => [
          ...s.participantIds,
          ...(s.focusCastIds ?? []),
        ]),
        ...(brief.povConfig?.povEntityId ? [brief.povConfig.povEntityId] : []),
      ]),
    );
    const existingEntitiesSummary = helpers.summarizeParticipatingEntities(
      participantIds,
      chapterNumber - 1,
    );
    const activeForeshadowingSummary = this.store
      .listForeshadowing()
      .filter((f) => f.status === "open" || f.status === "hinted")
      .slice(0, 16)
      .map((f) => `[${f.id}] ${f.title} (${f.status}): ${f.plantedSummary}`)
      .join("\n");

    const proposal = await this.roleRunner.runExtractor({
      brief,
      draft,
      existingEntitiesSummary,
      facetRegistry: this.store.getFacetRegistry(),
      activeForeshadowingSummary,
      signal,
    });
    helpers.finalizeExtractedProposal(
      proposal,
      brief,
      chapterNumber,
      new Set<string>(),
    );
    const verification = this.memoryService.verifier.verifyChapterProposal(
      chapterNumber,
      originalRun.volumeNumber,
      proposal,
      brief,
    );
    if (!verification.passed) {
      return {
        committed: false,
        issues: verification.issues.map((issue) => `${issue.code}: ${issue.message}`),
      };
    }

    const now = Date.now();
    const repairRunId = `repair_${chapterNumber}_${now}_${randomUUID().slice(0, 5)}`;
    this.store.saveChapterRun({
      ...originalRun,
      runId: repairRunId,
      stage: "COMMITTING",
      lastActiveStage: "COMMITTING",
      draft,
      memoryProposal: proposal,
      verificationResult: verification,
      createdAt: now,
      updatedAt: now,
      lastError: undefined,
    });
    const chapter = this.store.getChapter(chapterNumber);
    if (!chapter) {
      return { committed: false, issues: ["原章正文不存在"] };
    }
    this.store.commitChapterRun(
      repairRunId,
      {
        ...chapter,
        content: patchedContent.trim(),
        wordCount: patchedContent.trim().length,
        contentHash: "",
        createdAt: chapter.createdAt,
      },
      proposal,
      {
        enableTierBProseChunks: this.config.embedding.enableTierBProseChunks,
      },
    );
    return { committed: true, issues: [] };
  }

  private async executeBackwardSurgicalAndBridgeRepairs(
    run: BookEvaluationRunRecord,
    classACandidates: RepairCandidateItem[],
    sceneRewriteCandidates: RepairCandidateItem[],
    classBCandidates: RepairCandidateItem[],
    allLocks: CanonicalDetailLock[],
    protectedEntityNames: string[],
    signal?: AbortSignal,
  ): Promise<{
    repairLog: ArcRepairEntry[];
    structuralTickets: StructuralRepairTicket[];
  }> {
    const repairLog: ArcRepairEntry[] = [];
    const structuralTickets: StructuralRepairTicket[] = [];
    const maxSites = Math.max(
      1,
      this.config.evaluation?.maxSurgicalRepairsPerArc ?? 8,
    );

    // 1. Class-A local surgical repairs grouped by chapter (strictly within evaluated chapterRange)
    const byChapter = new Map<number, RepairCandidateItem[]>();
    const seenQuoteKey = new Set<string>();
    for (const rc of classACandidates) {
      if (
        rc.chapterNumber < run.chapterRange[0] ||
        rc.chapterNumber > run.chapterRange[1]
      ) {
        continue;
      }
      const key = `${rc.chapterNumber}::${rc.quote.slice(0, 20)}`;
      if (seenQuoteKey.has(key)) continue;
      seenQuoteKey.add(key);
      const list = byChapter.get(rc.chapterNumber) ?? [];
      list.push(rc);
      byChapter.set(rc.chapterNumber, list);
    }

    let remainingBudget = maxSites;
    let totalApplied = 0;

    for (const [chapterNumber, candidates] of Array.from(byChapter.entries()).sort(
      (a, b) => a[0] - b[0],
    )) {
      if (remainingBudget <= 0) break;
      signal?.throwIfAborted();
      const ch = this.store.getChapter(chapterNumber);
      if (!ch) continue;

      const batchCandidates = candidates.slice(0, Math.min(3, remainingBudget));
      try {
        const proposal = await this.roleRunner.runSurgicalDetailRepair({
          chapterNumber,
          chapterTitle: ch.title,
          chapterContent: ch.content,
          candidates: batchCandidates.map((c) => ({
            quote: c.quote,
            issueSummary: c.issueSummary,
            canonicalFactOrFix: c.canonicalFactOrFix,
          })),
          detailLocks: allLocks,
          signal,
        });
        if (proposal.replacements.length === 0) continue;

        const cappedReplacements = proposal.replacements.slice(0, remainingBudget);
        const preliminary = applySafeStyleReplacements(
          ch.content,
          cappedReplacements,
          protectedEntityNames,
          {
            characterNames: this.collectCharacterNames(),
            cooledPhrasePatterns: this.buildCoolingPatterns(),
            maxExpansionRatio: 1.6,
          },
        );
        if (preliminary.applied.length === 0) {
          for (const rej of preliminary.rejected) {
            repairLog.push({
              chapterNumber,
              original: rej.replacement.original,
              revised: rej.replacement.revised,
              reason: rej.replacement.reason,
              applied: false,
              rejectReason: rej.reason,
              repairedAt: Date.now(),
            });
          }
          continue;
        }
        const semanticIssues = await this.validateSurgicalCandidate(
          ch.content,
          preliminary.content,
          protectedEntityNames,
          signal,
        );
        if (semanticIssues.length > 0) {
          for (const rep of preliminary.applied) {
            repairLog.push({
              chapterNumber,
              original: rep.original,
              revised: rep.revised,
              reason: rep.reason,
              applied: false,
              rejectReason: semanticIssues.join("；"),
              repairedAt: Date.now(),
            });
          }
          continue;
        }

        const revalidation = await this.revalidateAndCommitSurgicalChapter(
          chapterNumber,
          preliminary.content,
          signal,
        );
        if (!revalidation.committed) {
          for (const rep of preliminary.applied) {
            repairLog.push({
              chapterNumber,
              original: rep.original,
              revised: rep.revised,
              reason: rep.reason,
              applied: false,
              rejectReason: `Canon 重抽取/校验失败：${revalidation.issues.join("；")}`,
              repairedAt: Date.now(),
            });
          }
          continue;
        }
        const patchResult = preliminary;

        const now = Date.now();
        for (const rep of patchResult.applied) {
          repairLog.push({
            chapterNumber,
            original: rep.original,
            revised: rep.revised,
            reason: rep.reason,
            applied: true,
            repairedAt: now,
          });
          totalApplied += 1;
          remainingBudget -= 1;
        }
        for (const rej of patchResult.rejected) {
          repairLog.push({
            chapterNumber,
            original: rej.replacement.original,
            revised: rej.replacement.revised,
            reason: rej.replacement.reason,
            applied: false,
            rejectReason: rej.reason,
            repairedAt: now,
          });
        }
      } catch (err) {
        repairLog.push({
          chapterNumber,
          original: batchCandidates[0]?.quote ?? "",
          revised: "",
          reason: batchCandidates[0]?.issueSummary ?? "外科修复异常",
          applied: false,
          rejectReason: err instanceof Error ? err.message : String(err),
          repairedAt: Date.now(),
        });
      }
    }

    // 1.5 Class-L2 literary scene repairs: replace only one director-scene span,
    // then repeat semantic review + full memory extraction/verification before commit.
    const l2ByChapter = new Map<number, RepairCandidateItem[]>();
    for (const candidate of sceneRewriteCandidates) {
      if (
        candidate.chapterNumber < run.chapterRange[0] ||
        candidate.chapterNumber > run.chapterRange[1]
      ) continue;
      const list = l2ByChapter.get(candidate.chapterNumber) ?? [];
      list.push(candidate);
      l2ByChapter.set(candidate.chapterNumber, list);
    }
    let l2Remaining = 2;
    for (const [chapterNumber, candidates] of l2ByChapter) {
      if (l2Remaining <= 0) break;
      const chapter = this.store.getChapter(chapterNumber);
      const originalRun = this.store
        .listChapterRuns(chapterNumber)
        .find((r) => r.stage === "COMMITTED" && r.brief && r.draft);
      if (!chapter || !originalRun?.brief) continue;
      try {
        const proposal = await this.roleRunner.runLocalizedSceneRepair({
          chapterNumber,
          chapterTitle: chapter.title,
          chapterContent: chapter.content,
          brief: originalRun.brief,
          audit: {
            verdict: "MINOR_REVISION",
            summary: candidates.map((c) => c.issueSummary).join("；"),
            violations: candidates.map((c) => ({
              category: "pacing_or_cliche",
              severity: "major",
              locationHint: c.quote,
              description: c.issueSummary,
              fixInstruction: c.canonicalFactOrFix,
            })),
          },
          signal,
        });
        if (proposal.replacements.length === 0) continue;
        const safe = applySafeStyleReplacements(
          chapter.content,
          proposal.replacements,
          protectedEntityNames,
          {
            characterNames: this.collectCharacterNames(),
            cooledPhrasePatterns: this.buildCoolingPatterns(),
            maxExpansionRatio: 1.8,
          },
        );
        if (safe.applied.length === 0) {
          for (const rejected of safe.rejected) {
            repairLog.push({
              chapterNumber,
              original: rejected.replacement.original,
              revised: rejected.replacement.revised,
              reason: rejected.replacement.reason,
              applied: false,
              rejectReason: rejected.reason,
              repairedAt: Date.now(),
            });
          }
          continue;
        }
        const semanticIssues = await this.validateSurgicalCandidate(
          chapter.content,
          safe.content,
          protectedEntityNames,
          signal,
        );
        if (semanticIssues.length > 0) {
          repairLog.push({
            chapterNumber,
            original: safe.applied[0]!.original,
            revised: safe.applied[0]!.revised,
            reason: safe.applied[0]!.reason,
            applied: false,
            rejectReason: semanticIssues.join("；"),
            repairedAt: Date.now(),
          });
          continue;
        }
        const committed = await this.revalidateAndCommitSurgicalChapter(
          chapterNumber,
          safe.content,
          signal,
        );
        repairLog.push({
          chapterNumber,
          original: safe.applied[0]!.original,
          revised: safe.applied[0]!.revised,
          reason: safe.applied[0]!.reason,
          applied: committed.committed,
          ...(committed.committed
            ? {}
            : { rejectReason: committed.issues.join("；") }),
          repairedAt: Date.now(),
        });
        if (committed.committed) {
          totalApplied += 1;
          l2Remaining -= 1;
        }
      } catch (err) {
        repairLog.push({
          chapterNumber,
          original: candidates[0]?.quote ?? "",
          revised: "",
          reason: candidates[0]?.issueSummary ?? "L2 场景修复异常",
          applied: false,
          rejectReason: err instanceof Error ? err.message : String(err),
          repairedAt: Date.now(),
        });
      }
    }

    if (
      totalApplied > 0 &&
      this.outboxProjector &&
      this.config.workspace.autoMaterializeOutbox
    ) {
      try {
        this.outboxProjector.flushOutbox();
      } catch {
        // Keep DB committed state intact if disk projection fails
      }
    }

    // 2. Class-B structural defects: NEVER force-rewrite text; route boundary cliffhangers to pendingDiegeticBridges
    const bridgesToAppend: string[] = [];
    const seenB = new Set<string>();
    for (const rc of classBCandidates.slice(0, 6)) {
      const key = `${rc.chapterNumber}::${rc.issueSummary.slice(0, 24)}`;
      if (seenB.has(key)) continue;
      seenB.add(key);

      const isArcBoundary = rc.chapterNumber >= run.chapterRange[1] - 1;
      const bridgeText = isArcBoundary
        ? `[Ch.${rc.chapterNumber}遗留结构硬伤强制过渡] ${rc.issueSummary} -> 下一幕开篇必须正面交代：${rc.canonicalFactOrFix}`
        : undefined;
      if (bridgeText) {
        bridgesToAppend.push(bridgeText);
      }

      structuralTickets.push({
        ticketId: `ticket_${Date.now()}_${randomUUID().slice(0, 6)}`,
        chapterNumber: rc.chapterNumber,
        issueSummary: rc.issueSummary,
        recommendedAction: isArcBoundary ? "diegetic_bridge" : "amendment_review",
        ...(bridgeText ? { appliedBridgeText: bridgeText } : {}),
        createdAt: Date.now(),
      });
    }

    if (bridgesToAppend.length > 0) {
      this.store.appendPendingDiegeticBridges(bridgesToAppend, run.chapterRange[1]);
    }

    return { repairLog, structuralTickets };
  }

  async runArcEvaluation(
    options: {
      chapterRange?: [number, number];
      arcId?: string;
      triggerReason?: "manual" | "arc_end" | "batch_complete" | "cli";
      enableSurgicalRepair?: boolean;
      skipLayer2?: boolean;
    } = {},
    signal?: AbortSignal,
  ): Promise<BookEvaluationRunRecord> {
    const latestCh = this.store.getLatestCommittedChapterNumber();
    if (latestCh <= 0) {
      throw new Error("当前书籍尚无已提交章节，无法执行增量幕评。");
    }

    // Arc evaluation consumes only NEW chapters since the last completed incremental run.
    // Never reuse Dreaming's lookback window as the evaluation range.
    const previousCompleted = options.chapterRange &&
      options.triggerReason === "manual"
      ? undefined
      : this.store
          .listEvaluationRuns()
          .filter(
            (r) => r.scope === "arc_incremental" && r.stage === "COMPLETED",
          )
          .sort((a, b) => b.chapterRange[1] - a.chapterRange[1])[0];
    const firstUnevaluated = previousCompleted
      ? previousCompleted.chapterRange[1] + 1
      : (options.chapterRange?.[0] ?? 1);
    if (firstUnevaluated > latestCh) {
      const now = Date.now();
      const runId = `arceval_${now}_${randomUUID().slice(0, 6)}`;
      const noop: BookEvaluationRunRecord = {
        runId,
        scope: "arc_incremental",
        ...(options.arcId ? { arcId: options.arcId } : {}),
        stage: "COMPLETED",
        chapterRange: [latestCh, latestCh],
        totalChaptersEvaluated: 0,
        triggerReason: options.triggerReason ?? "arc_end",
        deterministicMetrics: {},
        judgeReports: [],
        layer1Score: 10,
        layer2WeightedScore: 10,
        blendedUncappedScore: 10,
        appliedCeilingCap: 10,
        ceilingReasons: ["无新增未评章节，已跳过重复幕评"],
        finalScore: 10,
        createdAt: now,
        updatedAt: now,
      };
      this.store.saveEvaluationRun(noop);
      return noop;
    }

    const requestedEnd = options.chapterRange?.[1] ?? latestCh;
    const effectiveEnd =
      options.triggerReason !== "manual" && requestedEnd < firstUnevaluated
        ? latestCh
        : Math.min(requestedEnd, latestCh);
    const chapterRange: [number, number] = [
      options.triggerReason === "manual"
        ? (options.chapterRange?.[0] ?? firstUnevaluated)
        : firstUnevaluated,
      effectiveEnd,
    ];
    if (chapterRange[0] > chapterRange[1]) {
      throw new Error(
        `增量幕评区间无效：[${chapterRange[0]}, ${chapterRange[1]}]，可能存在重复触发。`,
      );
    }
    const resolvedArcId =
      options.arcId ??
      this.store
        .getArcPlans()
        .find(
          (a) =>
            a.chapterRange[0] <= chapterRange[1] &&
            a.chapterRange[1] >= chapterRange[0],
        )?.arcId;

    return await this.runBookEvaluation(
      {
        scope: "arc_incremental",
        arcId: resolvedArcId,
        chapterRange,
        triggerReason: options.triggerReason ?? "arc_end",
        applyFeedbackLoop: true,
        enableSurgicalRepair:
          options.enableSurgicalRepair ??
          this.config.evaluation?.enableSurgicalRepair ??
          true,
        skipLayer2: options.skipLayer2,
      },
      signal,
    );
  }

  private transitionStage(
    run: BookEvaluationRunRecord,
    stage: EvaluationRunStage,
  ): void {
    run.stage = stage;
    this.store.saveEvaluationRun(run);
    this.eventBus.emit({
      type: "run.stage_changed",
      runKind: "evaluation",
      runId: run.runId,
      stage,
      timestamp: Date.now(),
    });
  }

  private renderMarkdownReport(
    bookTitle: string,
    run: BookEvaluationRunRecord,
  ): string {
    const det = run.deterministicMetrics as Record<string, unknown>;
    const deductions = Array.isArray(det.deductionBreakdown)
      ? (det.deductionBreakdown as Array<{
          item: string;
          delta: number;
          detail: string;
        }>)
      : [];

    const isArcScope = run.scope === "arc_incremental";
    const lines: string[] = [
      isArcScope
        ? `# 增量幕评与反哺修复报告：《${bookTitle}》（第 ${run.chapterRange[0]} ~ ${run.chapterRange[1]} 章）`
        : `# 全书三层客观盲审测评报告：《${bookTitle}》`,
      "",
      `- **测评 Run ID**: \`${run.runId}\` | **范围模式**: \`${run.scope ?? "full_book"}\`${run.arcId ? ` | **幕 ID**: \`${run.arcId}\`` : ""}`,
      `- **评估章节区间**: 第 ${run.chapterRange[0]} ~ ${run.chapterRange[1]} 章（共 ${run.totalChaptersEvaluated} 章）`,
      `- **触发方式**: \`${run.triggerReason}\``,
      `- **最终校准总分**: **${run.finalScore.toFixed(2)} / 10**`,
      `  - Layer 1 纯代码确定性底座（40%）: **${run.layer1Score.toFixed(2)} / 10**`,
      `  - Layer 2 异构盲审团加权分（60%）: **${run.layer2WeightedScore.toFixed(2)} / 10**`,
      `  - 未封顶加权分: ${run.blendedUncappedScore.toFixed(2)} / 10 | 生效木桶封顶: **${run.appliedCeilingCap.toFixed(2)} / 10**`,
      ...(run.ceilingReasons.length > 0
        ? [
            "",
            "### 木桶封顶触发原因",
            ...run.ceilingReasons.map((r) => `- ${r}`),
          ]
        : []),
      "",
      "---",
      "",
      "## 一、Layer 1 纯代码确定性硬指标",
      `- 均字数: ${det.avgWordCount ?? "?"} | 对白占比均值: ${typeof det.avgDialogueRatio === "number" ? `${Math.round(det.avgDialogueRatio * 100)}%` : "?"} | 平均 AI 味指数: ${det.avgAiToneScore ?? "?"}/100`,
      `- 多重定语: ${det.avgModifierStackPer1k ?? 0}/千字 | 程度副词: ${det.avgIntensifierPer1k ?? 0}/千字 | 高烈度动词: ${det.avgMelodramaVerbPer1k ?? 0}/千字 | 装饰数字: ${det.avgDecorativeNumberPer1k ?? 0}/千字 | AI 舒适区四件套: ${det.avgComfortZoneHitsPer1k ?? 0}/千字`,
      `- 显式解说腔: ${det.totalExpositionDumps ?? 0} 段 | 最长连续高强度: ${det.maxConsecutiveHighIntensity ?? 0} 章 | 已确认揭示重播: ${det.confirmedRevealReplayHits ?? 0} 次`,
      `- 详略候选（不直接扣分）: 重复情绪线索 ${det.redundantEmotionCueClusters ?? 0} 处 | 高密度描述段 ${det.denseDescriptionParagraphCount ?? 0} 段（最长连续 ${det.maxDenseDescriptionParagraphStreak ?? 0} 段）`,
      `- 叙事欠账: ${JSON.stringify(det.narrativeObligationStats ?? {})}`,
      `- 元话术泄露: ${Array.isArray(det.metaLeakChapters) ? det.metaLeakChapters.length : 0} 章 | 跳步吞悬念: ${Array.isArray(det.timeJumpHookCollisions) ? det.timeJumpHookCollisions.length : 0} 处 | 日历断层: ${Array.isArray(det.calendarDiscontinuities) ? det.calendarDiscontinuities.length : 0} 处`,
      ...(deductions.length > 0
        ? [
            "",
            "### Layer 1 扣分明细",
            ...deductions.map(
              (d) => `- **${d.item}** (${d.delta}): ${d.detail}`,
            ),
          ]
        : ["- Layer 1 无扣分项。"]),
      "",
      "---",
      "",
      "## 二、Layer 2 内置异构盲审团分席位报告",
    ];

    if (run.judgeReports.length === 0) {
      lines.push("- 未启用 Layer 2 盲审席位（仅执行了 Layer 1 确定性评测）。");
    }

    for (const jr of run.judgeReports) {
      lines.push(
        "",
        `### 席位：${jr.judgeName}（\`${jr.judgeId}\` / \`${jr.focus}\`）`,
        `- **状态**: \`${jr.status}\` | **模型**: \`${jr.provider}/${jr.modelId}\` (thinking=\`${jr.thinkingLevel}\`${jr.temperature !== undefined ? `, temp=${jr.temperature}` : ""}) | 权重: ${jr.weight} | 耗时: ${(jr.durationMs / 1000).toFixed(1)}s`,
        ...(jr.status === "failed"
          ? [`- **错误信息**: ${jr.error ?? "未知错误"}`]
          : [
              `- **客观 Rubric 分**: **${jr.rubricScore.toFixed(2)} / 10**（通读 ${jr.chunksAudited} 批；Blocker ${jr.blockerCount} 处 / Major ${jr.majorCount} 处 / Merit ${jr.meritCount} 处）`,
              `- **总评**: ${jr.verdictSummary}`,
              ...(jr.topDefects.length > 0
                ? [
                    "- **核心硬伤**:",
                    ...jr.topDefects.map((d) => `  - ${d}`),
                  ]
                : []),
              ...(jr.topMerits.length > 0
                ? [
                    "- **确认亮点**:",
                    ...jr.topMerits.map((m) => `  - ${m}`),
                  ]
                : []),
              ...(jr.evidenceItems.length > 0
                ? [
                    "- **验真原文取证清单**:",
                    ...jr.evidenceItems.map(
                      (ev) =>
                        `  - [Ch.${ev.chapterNumber} | ${ev.severity} | ${ev.dimension} | ${ev.delta > 0 ? `+${ev.delta}` : ev.delta}] “${ev.quote}” —— ${ev.reason}`,
                    ),
                  ]
                : []),
            ]),
      );
    }

    if (run.steeringPatch) {
      lines.push(
        "",
        "---",
        "",
        "## 三、盲审反哺写作闭环（NextArcSteeringPatch & CanonicalDetailLocks）",
        `- **下一幕强制冷却原创口癖**: ${run.steeringPatch.extraCooledPhrases.length > 0 ? run.steeringPatch.extraCooledPhrases.join("、") : "（无）"}`,
        `- **下一幕禁用同构套路**: ${run.steeringPatch.bannedFormulaLoops.length > 0 ? run.steeringPatch.bannedFormulaLoops.join("；") : "（无）"}`,
        `- **沉睡支线唤醒提醒**: ${run.steeringPatch.staleThreadReminders.length > 0 ? run.steeringPatch.staleThreadReminders.join("；") : "（无）"}`,
        `- **本幕新钉死物理细节锁 (${run.steeringPatch.newDetailLocks.length} 条)**:`,
        ...(run.steeringPatch.newDetailLocks.length > 0
          ? run.steeringPatch.newDetailLocks.map(
              (l) => `  - [Ch.${l.sourceChapter} | ${l.subjectName} | ${l.category}] ${l.detailFact}`,
            )
          : ["  - （无新增物理细节锁）"]),
      );
    }

    if ((run.repairLog?.length ?? 0) > 0 || (run.structuralTickets?.length ?? 0) > 0) {
      const appliedCnt = (run.repairLog ?? []).filter((r) => r.applied).length;
      lines.push(
        "",
        "## 四、向后分级外科修复与结构工单",
        `- **A 级局部安全替换**: 成功落地 **${appliedCnt}** 处 / 尝试 ${run.repairLog?.length ?? 0} 处`,
        ...(run.repairLog ?? []).map(
          (r) =>
            `  - [Ch.${r.chapterNumber} | ${r.applied ? "APPLIED" : `REJECTED: ${r.rejectReason ?? ""}`}] 「${r.original.slice(0, 32)}」→「${r.revised.slice(0, 32)}」（${r.reason}）`,
        ),
        ...(run.structuralTickets && run.structuralTickets.length > 0
          ? [
              `- **B 级结构性工单 (${run.structuralTickets.length} 项，绝不做硬字面糊弄)**:`,
              ...run.structuralTickets.map(
                (t) =>
                  `  - [Ch.${t.chapterNumber} | ${t.recommendedAction}] ${t.issueSummary}${t.appliedBridgeText ? ` → 已写入强制过渡桥` : ""}`,
              ),
            ]
          : []),
      );
    }

    const ecg = this.store.getQualityEcg();
    if (ecg.length > 0) {
      lines.push(
        "",
        "## 五、质量心电图走势（Quality ECG）",
        ...ecg.map(
          (p) =>
            `- Ch.${p.chapterRange[0]}~${p.chapterRange[1]}${p.arcId ? ` (${p.arcId})` : ""}: **总分 ${p.finalScore.toFixed(2)}** | L1=${p.layer1Score.toFixed(2)} | 法医=${p.aiForensicScore?.toFixed(2) ?? "-"} | 考据=${p.logicContinuityScore?.toFixed(2) ?? "-"} | 老书虫=${p.veteranReaderScore?.toFixed(2) ?? "-"} | Blocker=${p.blockerTotal} | 外科修复=${p.repairedCount}`,
        ),
      );
    }

    lines.push("");
    return lines.join("\n");
  }

  async runBookEvaluation(
    options: RunBookEvaluationOptions = {},
    signal?: AbortSignal,
  ): Promise<BookEvaluationRunRecord> {
    const allChapters = this.store.listChapters();
    if (allChapters.length === 0) {
      throw new Error("当前书籍尚无已提交章节，无法执行全书测评。");
    }

    const startCh = options.chapterRange?.[0] ?? allChapters[0]!.chapterNumber;
    const endCh =
      options.chapterRange?.[1] ??
      allChapters[allChapters.length - 1]!.chapterNumber;
    const scopedChapters = allChapters.filter(
      (c) => c.chapterNumber >= startCh && c.chapterNumber <= endCh,
    );
    if (scopedChapters.length === 0) {
      throw new Error(
        `指定章节区间 [${startCh}, ${endCh}] 内无已提交章节，无法测评。`,
      );
    }

    const scope: EvaluationScope = options.scope ?? "full_book";
    const applyFeedbackLoop =
      options.applyFeedbackLoop ?? scope === "arc_incremental";
    const enableSurgicalRepair =
      options.enableSurgicalRepair ??
      (applyFeedbackLoop &&
        (this.config.evaluation?.enableSurgicalRepair ?? true));

    const now = Date.now();
    const runId = `${scope === "arc_incremental" ? "arceval" : "eval"}_${now}_${randomUUID().slice(0, 6)}`;
    const run: BookEvaluationRunRecord = {
      runId,
      scope,
      ...(options.arcId ? { arcId: options.arcId } : {}),
      stage: "LAYER1_DETERMINISTIC",
      chapterRange: [
        scopedChapters[0]!.chapterNumber,
        scopedChapters[scopedChapters.length - 1]!.chapterNumber,
      ],
      totalChaptersEvaluated: scopedChapters.length,
      triggerReason: options.triggerReason ?? "manual",
      deterministicMetrics: {},
      judgeReports: [],
      layer1Score: 0,
      layer2WeightedScore: 0,
      blendedUncappedScore: 0,
      appliedCeilingCap: 10,
      ceilingReasons: [],
      finalScore: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.transitionStage(run, "LAYER1_DETERMINISTIC");

    try {
      signal?.throwIfAborted();

      // 1. Layer 1 pure deterministic evaluation (scoped to arc range in incremental mode)
      const detMetrics = evaluateBookDeterministicMetrics(
        this.store,
        scope === "arc_incremental"
          ? { chapterRange: run.chapterRange }
          : undefined,
      );
      run.deterministicMetrics = detMetrics as unknown as Record<string, unknown>;
      run.layer1Score = detMetrics.deterministicBaseScore;
      this.store.saveEvaluationRun(run);

      const existingDetailLocksSummary = this.formatDetailLocksSummary(
        this.store.getCanonicalDetailLocks(),
      );
      const tropeLedgerSummary =
        this.store.getTropeFingerprintLedger()?.compactSummary ?? "";
      const existingObligationsSummary = this.formatObligationsSummary();

      const evalCfg = this.config.evaluation;
      const configuredJudges: EvaluationJudgeConfig[] =
        options.judgesOverride && options.judgesOverride.length > 0
          ? options.judgesOverride
          : evalCfg?.judges ?? [];

      const activeJudges = options.skipLayer2
        ? []
        : configuredJudges.filter(
            (j) =>
              j.enabled &&
              (!options.judgeIds ||
                options.judgeIds.length === 0 ||
                options.judgeIds.includes(j.id)),
          );

      const profile = this.store.getAuthorProfile();
      const constitution = this.store.getConstitution();
      const bookTitle =
        this.config.project.title ||
        profile?.coreHooks?.[0]?.slice(0, 24) ||
        "未命名长篇小说";
      const genreHint = [
        profile?.templateId ?? "",
        ...(constitution?.styleGuide?.slice(0, 2) ?? []),
      ]
        .filter(Boolean)
        .join(" | ");

      // 2. Layer 2 heterogeneous blind Map-Reduce evaluation
      if (activeJudges.length > 0) {
        this.transitionStage(run, "LAYER2_MAP_CHUNKS");
        const chunkSize = Math.max(
          3,
          options.chunkSizeChapters ?? evalCfg?.chunkSizeChapters ?? 10,
        );
        const blindPayloads: BlindEvaluationChapterPayload[] = scopedChapters.map(
          (c) => ({
            chapterNumber: c.chapterNumber,
            title: c.title,
            content: c.content,
          }),
        );
        const allChaptersByNum = new Map(
          blindPayloads.map((c) => [c.chapterNumber, c]),
        );
        const chunks = chunkArray(blindPayloads, chunkSize);
        const layer1PromptSummary = buildCalibratedAuditRubricPrompt(detMetrics);
        const maxConcurrency = Math.max(1, evalCfg?.maxConcurrentJudges ?? 3);

        const judgeReports = await runWithConcurrency(
          activeJudges,
          maxConcurrency,
          async (judge): Promise<JudgeAuditReport> => {
            const startedAt = Date.now();
            const execResolved = this.roleRunner.invoker.runtime.resolveRoleExecution(
              "auditor",
              undefined,
              buildJudgeExecutionOverrides(judge),
            );
            try {
              const chunkResults: JudgeChunkAuditResult[] = [];
              let carryover = "";
              for (let idx = 0; idx < chunks.length; idx++) {
                signal?.throwIfAborted();
                const mapOut = await this.roleRunner.runJudgeChunkAudit({
                  bookTitle,
                  genreHint,
                  judge,
                  chunkIndex: idx,
                  totalChunks: chunks.length,
                  chapters: chunks[idx]!,
                  priorRunningNotes: carryover || undefined,
                  tropeLedgerSummary: tropeLedgerSummary || undefined,
                  existingDetailLocksSummary:
                    existingDetailLocksSummary || undefined,
                  signal,
                });
                chunkResults.push(mapOut.chunkResult);
                if (mapOut.runningFactsCarryover) {
                  carryover = [carryover, `[Ch.${mapOut.chunkResult.chapterRange[0]}~${mapOut.chunkResult.chapterRange[1]}] ${mapOut.runningFactsCarryover}`]
                    .filter(Boolean)
                    .join("\n")
                    .slice(-1400);
                }
              }

              signal?.throwIfAborted();
              const reduced = await this.roleRunner.runJudgeReduceSynthesis({
                bookTitle,
                genreHint,
                judge,
                totalChapters: scopedChapters.length,
                chapterRange: run.chapterRange,
                layer1SummaryPrompt: layer1PromptSummary,
                chunkResults,
                allChaptersByNum,
                tropeLedgerSummary: tropeLedgerSummary || undefined,
                existingDetailLocksSummary:
                  existingDetailLocksSummary || undefined,
                existingObligationsSummary:
                  existingObligationsSummary || undefined,
                signal,
              });

              const scored = computeSingleJudgeRubricScore(
                reduced.evidenceItems,
                judge.focus,
              );

              return {
                judgeId: judge.id,
                judgeName: judge.name,
                focus: judge.focus,
                weight: judge.weight,
                provider: execResolved.profile.provider,
                modelId: execResolved.model.id,
                thinkingLevel: execResolved.profile.thinkingLevel,
                temperature: execResolved.profile.temperature,
                status: "completed",
                chunksAudited: chunkResults.length,
                rubricScore: scored.rubricScore,
                blockerCount: scored.blockerCount,
                majorCount: scored.majorCount,
                meritCount: scored.meritCount,
                verdictSummary: reduced.verdictSummary,
                topDefects: reduced.topDefects,
                topMerits: reduced.topMerits,
                evidenceItems: reduced.evidenceItems,
                chunkResults,
                steeringRecommendations: reduced.steeringRecommendations,
                extractedDetailLocks: reduced.extractedDetailLocks,
                repairCandidates: reduced.repairCandidates,
                durationMs: Date.now() - startedAt,
              };
            } catch (err) {
              return {
                judgeId: judge.id,
                judgeName: judge.name,
                focus: judge.focus,
                weight: judge.weight,
                provider: execResolved.profile.provider,
                modelId: execResolved.model.id,
                thinkingLevel: execResolved.profile.thinkingLevel,
                temperature: execResolved.profile.temperature,
                status: "failed",
                error: err instanceof Error ? err.message : String(err),
                chunksAudited: 0,
                rubricScore: 0,
                blockerCount: 0,
                majorCount: 0,
                meritCount: 0,
                verdictSummary: "",
                topDefects: [],
                topMerits: [],
                evidenceItems: [],
                durationMs: Date.now() - startedAt,
              };
            }
          },
        );

        run.judgeReports = judgeReports;
        this.transitionStage(run, "LAYER2_REDUCE_JUDGES");
      }

      // 3. Layer 2.5 Calibration + Cross-Judge Barrel Ceiling Caps
      this.transitionStage(run, "CALIBRATING");

      const completedJudges = run.judgeReports.filter(
        (j) => j.status === "completed",
      );
      if (completedJudges.length > 0) {
        const totalWeight = completedJudges.reduce(
          (sum, j) => sum + Math.max(0.01, j.weight),
          0,
        );
        const weightedSum = completedJudges.reduce(
          (sum, j) => sum + j.rubricScore * Math.max(0.01, j.weight),
          0,
        );
        run.layer2WeightedScore =
          Math.round((weightedSum / totalWeight) * 100) / 100;
        run.blendedUncappedScore =
          Math.round(
            (run.layer1Score * 0.4 + run.layer2WeightedScore * 0.6) * 100,
          ) / 100;
      } else {
        run.layer2WeightedScore = run.layer1Score;
        run.blendedUncappedScore = run.layer1Score;
      }

      let ceilingCap = detMetrics.hardCeilingCap;
      const ceilingReasons = [...detMetrics.ceilingReasons];

      const logicJudge = completedJudges.find(
        (j) => j.focus === "logic_continuity",
      );
      if (logicJudge) {
        if (logicJudge.blockerCount >= 2) {
          ceilingCap = Math.min(ceilingCap, 6.5);
          ceilingReasons.push(
            `Layer 2.5 连续性硬伤木桶封顶(<=6.5)：${logicJudge.judgeName} 实锤 ${logicJudge.blockerCount} 处 Blocker 级硬矛盾/断层`,
          );
        } else if (logicJudge.blockerCount === 1) {
          ceilingCap = Math.min(ceilingCap, 6.8);
          ceilingReasons.push(
            `Layer 2.5 连续性硬伤木桶封顶(<=6.8)：${logicJudge.judgeName} 实锤 1 处 Blocker 级硬矛盾/断层`,
          );
        }
      }

      const forensicJudge = completedJudges.find(
        (j) => j.focus === "ai_forensic",
      );
      if (forensicJudge) {
        if (forensicJudge.rubricScore < 5.5) {
          ceilingCap = Math.min(ceilingCap, 6.4);
          ceilingReasons.push(
            `Layer 2.5 反舒适区 AI 文案法医封顶(<=6.4)：${forensicJudge.judgeName} 席位分 ${forensicJudge.rubricScore.toFixed(2)}（AI 味与套话泛滥）`,
          );
        } else if (
          forensicJudge.rubricScore < 6.0 ||
          forensicJudge.blockerCount >= 1
        ) {
          ceilingCap = Math.min(ceilingCap, 6.7);
          ceilingReasons.push(
            `Layer 2.5 反舒适区 AI 文案法医封顶(<=6.7)：${forensicJudge.judgeName} 席位分 ${forensicJudge.rubricScore.toFixed(2)}（Blocker=${forensicJudge.blockerCount}）`,
          );
        }
      }

      const lowestJudge = completedJudges.reduce<JudgeAuditReport | undefined>(
        (min, cur) => (!min || cur.rubricScore < min.rubricScore ? cur : min),
        undefined,
      );
      if (lowestJudge && lowestJudge.rubricScore < 5.0) {
        ceilingCap = Math.min(ceilingCap, 6.5);
        ceilingReasons.push(
          `Layer 2.5 短板木桶封顶(<=6.5)：席位【${lowestJudge.judgeName}】跌破 5.0（${lowestJudge.rubricScore.toFixed(2)}）`,
        );
      }

      run.appliedCeilingCap = Math.round(ceilingCap * 100) / 100;
      run.ceilingReasons = ceilingReasons;
      run.finalScore =
        Math.round(Math.min(run.blendedUncappedScore, run.appliedCeilingCap) * 100) /
        100;

      // 3.5 Feedback Loop: Feed-Forward Steering Patch + Backward Class-A/B Surgical Repairs + ECG
      if (applyFeedbackLoop && completedJudges.length > 0) {
        const protectedEntityNames = this.collectProtectedEntityNames();
        const {
          steeringPatch,
          allLocks,
          classACandidates,
          sceneRewriteCandidates,
          classBCandidates,
        } = this.distillAndPersistFeedbackPatch(run, protectedEntityNames);
        run.steeringPatch = steeringPatch;

        if (
          enableSurgicalRepair &&
          (classACandidates.length > 0 ||
            sceneRewriteCandidates.length > 0 ||
            classBCandidates.length > 0)
        ) {
          this.transitionStage(run, "SURGICAL_REPAIRING");
          const { repairLog, structuralTickets } =
            await this.executeBackwardSurgicalAndBridgeRepairs(
              run,
              classACandidates,
              sceneRewriteCandidates,
              classBCandidates,
              allLocks,
              protectedEntityNames,
              signal,
            );
          run.repairLog = repairLog;
          run.structuralTickets = structuralTickets;
        }

        const veteranJudge = completedJudges.find(
          (j) => j.focus === "veteran_reader",
        );
        const blockerTotal = completedJudges.reduce(
          (sum, j) => sum + j.blockerCount,
          0,
        );
        const repairedCount = (run.repairLog ?? []).filter((r) => r.applied).length;
        const ecgPoint: QualityEcgPoint = {
          runId: run.runId,
          ...(run.arcId ? { arcId: run.arcId } : {}),
          chapterRange: run.chapterRange,
          layer1Score: run.layer1Score,
          aiForensicScore: forensicJudge?.rubricScore,
          logicContinuityScore: logicJudge?.rubricScore,
          veteranReaderScore: veteranJudge?.rubricScore,
          finalScore: run.finalScore,
          blockerTotal,
          repairedCount,
          createdAt: Date.now(),
        };
        this.store.appendQualityEcgPoint(ecgPoint, run.chapterRange[1]);
      }

      // 4. Materialize JSON & Markdown reports to exports/
      try {
        const exportDir = this.config.workspace.exportDir;
        mkdirSync(exportDir, { recursive: true });
        const baseName =
          scope === "arc_incremental"
            ? `arc-eval-ch${run.chapterRange[0]}-ch${run.chapterRange[1]}`
            : "evaluation-report";
        const jsonPath = join(exportDir, `${baseName}.json`);
        const mdPath = join(exportDir, `${baseName}.md`);
        run.jsonReportPath = jsonPath;
        run.markdownReportPath = mdPath;
        atomicWriteText(jsonPath, `${JSON.stringify(run, null, 2)}\n`);
        atomicWriteText(mdPath, this.renderMarkdownReport(bookTitle, run));
        const ecgAll = this.store.getQualityEcg();
        if (ecgAll.length > 0) {
          atomicWriteText(
            join(exportDir, "quality-ecg.json"),
            `${JSON.stringify(
              {
                ecg: ecgAll,
                detailLocks: this.store.getCanonicalDetailLocks(),
                latestSteeringPatch: this.store.getNextArcSteeringPatch(),
                tropeLedger: this.store.getTropeFingerprintLedger(),
              },
              null,
              2,
            )}\n`,
          );
        }
      } catch {
        // Export failure should not roll back completed DB record
      }

      this.transitionStage(run, "COMPLETED");
      return run;
    } catch (err) {
      run.lastError = err instanceof Error ? err.message : String(err);
      this.transitionStage(run, "FAILED");
      throw err;
    }
  }
}
