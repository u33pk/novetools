#!/usr/bin/env node
/**
 * Live 12-Segment Sliding-Window Acceptance Runner for HybridStyleRenderer (docs/19 §5.2)
 *
 * Uses the real production HybridStyleRenderer stack:
 * - Local 14B vLLM multi-seed sampler (e.g. style-zhanghui / style-intimate)
 * - Constrained Integrator (default: opencode-go/mimo-v2.6-pro)
 * - L0 deterministic gate + JEV-1.14 System One guard + Read-Only Atomic Fact Judge
 * - Stage D mechanical stitch + surgical cross-repeat guard
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createDecisionProvider,
  detectChapterCrossSegmentRepeats,
  HybridStyleRenderer,
  IsolatedRoleAgentRunner,
  loadOrInitNoveConfig,
  NovelModelRuntime,
  ProseStyleScanner,
} from "../dist/index.js";

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const MODE = getArg("mode", "seed_integrated");
const CLUSTER = getArg("cluster", "style_zhanghui");
const LOCAL_BASE_URL = getArg("base-url", "http://10.4.36.127:8000/v1");
const LOCAL_API_KEY = getArg("api-key", process.env.STYLE_RENDERER_API_KEY || "");
const LOCAL_MODEL = getArg("model", "style-zhanghui");
const INTEGRATOR_PROVIDER = getArg("integrator-provider", "opencode-go");
const INTEGRATOR_MODEL = getArg("integrator-model", "mimo-v2.6-pro");
const FACT_PROVIDER = getArg("fact-provider", "opencode-go");
const FACT_MODEL = getArg("fact-model", "deepseek-v4.1-flash");
const SEED_COUNT = Number(getArg("seed-count", "3")) || 3;
const MIN_CHARS = Number(getArg("min-chars", "150")) || 150;
const MAX_CHARS = Number(getArg("max-chars", "320")) || 320;
const MAX_REPAIRS = Number(getArg("max-repairs", "2")) || 2;
const LIMIT_SEGMENTS = Number(getArg("limit", "12")) || 12;
const RUN_NAME = getArg(
  "run-name",
  `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${MODE}-${LOCAL_MODEL}`,
);

const fixturePath = resolve(
  process.cwd(),
  "scripts/fixtures/style-renderer-eval-set.json",
);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const setB = fixture.setB_chapter;
const segments = setB.segments.slice(0, LIMIT_SEGMENTS).map((seg) => ({
  id: seg.id,
  segmentPos: seg.segment_pos,
  tone: seg.tone,
  entities: seg.entities,
  beats: seg.beats,
  storyState: {
    time: "夜半江雾",
    location: "旧盐仓至外围渡口",
    pov: "陈渡",
  },
}));

const { config } = loadOrInitNoveConfig({ projectRootDir: process.cwd() });
const styleRendererConfig = {
  mode: MODE,
  cluster: CLUSTER,
  localSeed: {
    baseUrl: LOCAL_BASE_URL,
    apiKey: LOCAL_API_KEY,
    apiKeyEnv: "STYLE_RENDERER_API_KEY",
    modelId: LOCAL_MODEL,
    apiMode: "chat",
    seedCount: SEED_COUNT,
    baseSeed: 42,
    temperature: 0.82,
    topP: 0.95,
    minP: 0.06,
    repetitionPenalty: 1.06,
    maxTokens: 480,
    maxModelLen: 2048,
    timeoutMs: 90_000,
  },
  integrator: {
    provider: INTEGRATOR_PROVIDER,
    modelId: INTEGRATOR_MODEL,
    thinkingLevel: "off",
    temperature: 0.45,
    maxTokens: 4096,
  },
  factJudge: {
    provider: FACT_PROVIDER,
    modelId: FACT_MODEL,
    thinkingLevel: "low",
    temperature: 0.05,
    maxTokens: 1024,
  },
  targetCharsRange: [MIN_CHARS, MAX_CHARS],
  maxRepairAttempts: MAX_REPAIRS,
  enableSystemOneGuard: true,
  forbiddenClassicNames: fixture.defaultForbiddenClassicNames,
};

const modelRuntime = new NovelModelRuntime(config);
const roleRunner = new IsolatedRoleAgentRunner(modelRuntime);
const decisionProvider = createDecisionProvider(config.decision);

const llmUsage = { calls: 0, input: 0, output: 0, total: 0, byRole: {} };
roleRunner.invoker.onUsage(({ role, modelId, usage, durationMs }) => {
  llmUsage.calls += 1;
  llmUsage.input += usage.input;
  llmUsage.output += usage.output;
  llmUsage.total += usage.totalTokens;
  const key = `${role}:${modelId}`;
  const b = (llmUsage.byRole[key] ??= { calls: 0, input: 0, output: 0, totalMs: 0 });
  b.calls += 1;
  b.input += usage.input;
  b.output += usage.output;
  b.totalMs += durationMs;
});

function log(msg) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

log(
  `启动混合文风渲染实跑验收：mode=${MODE} | local=${LOCAL_MODEL}@${LOCAL_BASE_URL} (seeds=${SEED_COUNT}) | integrator=${INTEGRATOR_PROVIDER}/${INTEGRATOR_MODEL} | factJudge=${FACT_PROVIDER}/${FACT_MODEL} | JEV=${decisionProvider.isEnabled()} | segments=${segments.length} | range=${MIN_CHARS}-${MAX_CHARS}字`,
);

const renderer = new HybridStyleRenderer({
  config: styleRendererConfig,
  roleRunner,
  decisionProvider,
  onSegmentProgress: (ev) => {
    log(`[${ev.index + 1}/${ev.total} ${ev.segmentId}] ${ev.phase}: ${ev.detail ?? ""}`);
  },
});

const result = await renderer.renderSegments({
  segments,
  protectedEntityNames: Array.from(
    new Set(segments.flatMap((s) => s.entities)),
  ),
});

const scanner = new ProseStyleScanner();
const proseMetrics = scanner.scan(result.renderedContent, {
  protectedEntityNames: Array.from(new Set(segments.flatMap((s) => s.entities))),
  targetWordRange: [MIN_CHARS * segments.length, MAX_CHARS * segments.length],
});
const chapterRepeatScan = detectChapterCrossSegmentRepeats(
  result.segments.map((s) => ({ id: s.segment.id, text: s.finalText })),
  10,
);

const outDir = resolve(process.cwd(), ".nove", "hybrid-style-renderer-eval", RUN_NAME);
mkdirSync(outDir, { recursive: true });
const manuscriptPath = resolve(outDir, "chapter.md");
const reportJsonPath = resolve(outDir, "report.json");
const reportMdPath = resolve(outDir, "report.md");

writeFileSync(
  manuscriptPath,
  `# ${setB.chapterTitle}\n\n${result.renderedContent}\n`,
  "utf8",
);

const summaryPayload = {
  runName: RUN_NAME,
  chapterTitle: setB.chapterTitle,
  config: {
    mode: MODE,
    cluster: CLUSTER,
    localModel: LOCAL_MODEL,
    integrator: `${INTEGRATOR_PROVIDER}/${INTEGRATOR_MODEL}`,
    factJudge: `${FACT_PROVIDER}/${FACT_MODEL}`,
    jevEnabled: decisionProvider.isEnabled(),
    seedCount: SEED_COUNT,
    targetCharsRange: [MIN_CHARS, MAX_CHARS],
    maxRepairAttempts: MAX_REPAIRS,
  },
  report: result.report,
  proseMetrics: {
    aiToneScore: proseMetrics.aiToneScore,
    clicheCount: proseMetrics.clicheCount,
    pathologicalNumberCount: proseMetrics.pathologicalNumberCount,
    sentenceLengthStdDev: proseMetrics.sentenceLengthStdDev,
    dialogueRatio: proseMetrics.dialogueRatio,
    metaLeakHits: proseMetrics.metaLeakHits ?? 0,
  },
  chapterRepeatScan,
  llmUsage,
};

writeFileSync(reportJsonPath, `${JSON.stringify(summaryPayload, null, 2)}\n`, "utf8");

const mdLines = [
  `# 混合文风渲染 12 段滑窗整章验收报告（${RUN_NAME}）`,
  "",
  `- **章节**：${setB.chapterTitle}（${result.report.totalSegments} 段，总有效字数 **${result.report.totalChars}** 字）`,
  `- **配置**：\`mode=${MODE}\` | 本地种子 \`${LOCAL_MODEL}\` (seeds=${SEED_COUNT}) | 整合器 \`${INTEGRATOR_MODEL}\` | 事实裁判 \`${FACT_MODEL}\` | JEV=\`${decisionProvider.isEnabled()}\``,
  `- **总耗时**：**${(result.report.totalElapsedMs / 1000).toFixed(1)}s**（单段均耗 ${(result.report.totalElapsedMs / Math.max(1, result.report.totalSegments) / 1000).toFixed(1)}s）`,
  `- **云端 LLM 调用**：${llmUsage.calls} 次，总计 ${llmUsage.total} tokens（input=${llmUsage.input}, output=${llmUsage.output}）`,
  "",
  "## docs/19 §5.2 上线红线核对",
  "",
  `| 指标 | 实测 | 红线 |`,
  `| :--- | :---: | :---: |`,
  `| body 段章回套语泄漏 | **${result.report.bodyClicheLeakCount}** | 0 |`,
  `| 相邻跨段 >=10 字照抄复读 | **${result.report.crossSegmentRepeatCount}** | 0 |`,
  `| 全章任意两段 >=10 字重复 | **${chapterRepeatScan.crossRepeats.length}** | 0 |`,
  `| 全章“正是：”公式出现次数 | **${chapterRepeatScan.totalZhengShiFormulaCount}** | <= 1 |`,
  `| 定长区间合格率 (${MIN_CHARS}–${MAX_CHARS}字) | **${result.report.inLengthRangeCount} / ${result.report.totalSegments}** | >= 11/12 |`,
  `| 原子事件事实核查通过 | **${result.report.factPassedCount} / ${result.report.totalSegments}** | 12/12 |`,
  `| JEV-1.14 终态未消告警段数 | **${result.report.systemOneFlaggedCount}** | 0 |`,
  `| Stage D 手术刀微修数 | ${result.report.stageDSurgicalEditsApplied} | — |`,
  `| ProseStyleScanner AI 味指数 | **${proseMetrics.aiToneScore}/100**（口癖 ${proseMetrics.clicheCount} / 句长标准差 ${proseMetrics.sentenceLengthStdDev}） | — |`,
  "",
  "## 逐段遥测明细",
  "",
  "| 段 | 位置 | 来源 | 字数 | 返修 | L0 | JEV | 事实 | 耗时(s) |",
  "| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ...result.report.segments.map(
    (s) =>
      `| ${s.segmentId} | ${s.segmentPos} | ${s.source} | ${s.charCount}${s.inLengthRange ? "" : "!"} | ${s.repairAttempts} | ${s.l0Passed ? "PASS" : "FAIL"} | ${s.systemOnePassed ? "PASS" : "FLAG"} | ${s.factJudgePassed ? "PASS" : "FAIL"} | ${(s.elapsedMs / 1000).toFixed(1)} |`,
  ),
  "",
  ...(result.report.warnings.length > 0
    ? ["## 告警清单", "", ...result.report.warnings.map((w) => `- ${w}`), ""]
    : []),
  "## 整章渲染正文",
  "",
  result.renderedContent,
  "",
];
writeFileSync(reportMdPath, mdLines.join("\n"), "utf8");

log(`验收完成！产物已写入：\n  - ${manuscriptPath}\n  - ${reportMdPath}\n  - ${reportJsonPath}`);
log(
  `核心结果：${result.report.totalChars}字 | 定长=${result.report.inLengthRangeCount}/${result.report.totalSegments} | body套语=${result.report.bodyClicheLeakCount} | 跨段复读=${result.report.crossSegmentRepeatCount} | 事实=${result.report.factPassedCount}/${result.report.totalSegments} | JEV告警=${result.report.systemOneFlaggedCount} | AI味=${proseMetrics.aiToneScore}/100 | 耗时=${(result.report.totalElapsedMs / 1000).toFixed(1)}s`,
);
