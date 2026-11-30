import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BlindEvaluationChapterPayload,
  buildJudgeExecutionOverrides,
  computeSingleJudgeRubricScore,
  type IsolatedRoleAgentRunner,
} from "../agents/index.js";
import type {
  BookEvaluationRunRecord,
  EvaluationJudgeConfig,
  EvaluationRunStage,
  JudgeAuditReport,
  JudgeChunkAuditResult,
  NoveConfig,
  RunBookEvaluationOptions,
} from "../domain/index.js";
import {
  buildCalibratedAuditRubricPrompt,
  evaluateBookDeterministicMetrics,
} from "../quality/index.js";
import type { NovelSqliteStore } from "../storage/index.js";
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
  ) {}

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

    const lines: string[] = [
      `# 全书三层客观盲审测评报告：《${bookTitle}》`,
      "",
      `- **测评 Run ID**: \`${run.runId}\``,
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

    const now = Date.now();
    const runId = `eval_${now}_${randomUUID().slice(0, 6)}`;
    const run: BookEvaluationRunRecord = {
      runId,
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

      // 1. Layer 1 pure deterministic evaluation
      const detMetrics = evaluateBookDeterministicMetrics(this.store);
      run.deterministicMetrics = detMetrics as unknown as Record<string, unknown>;
      run.layer1Score = detMetrics.deterministicBaseScore;
      this.store.saveEvaluationRun(run);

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
                layer1SummaryPrompt: layer1PromptSummary,
                chunkResults,
                allChaptersByNum,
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

      // 4. Materialize JSON & Markdown reports to exports/
      try {
        const exportDir = this.config.workspace.exportDir;
        mkdirSync(exportDir, { recursive: true });
        const jsonPath = join(exportDir, "evaluation-report.json");
        const mdPath = join(exportDir, "evaluation-report.md");
        run.jsonReportPath = jsonPath;
        run.markdownReportPath = mdPath;
        atomicWriteText(jsonPath, `${JSON.stringify(run, null, 2)}\n`);
        atomicWriteText(mdPath, this.renderMarkdownReport(bookTitle, run));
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
