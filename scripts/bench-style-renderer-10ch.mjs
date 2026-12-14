#!/usr/bin/env node
/**
 * 10-Chapter Continuous End-to-End Prose Validation for HybridStyleRenderer
 *
 * Runs full NovelEngineHost (Genesis -> Director -> Writer -> RENDERING_STYLE ->
 * STYLE_SCANNING -> AUDITING -> EXTRACTING_DELTA -> VERIFYING_DELTA -> COMMITTING)
 * across 10 consecutive chapters for `style_zhanghui` and/or `style_intimate`.
 *
 * Suites run SEQUENTIALLY when `--suite=both` to avoid queueing contention on
 * a single local 4xT10 vLLM server.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createNovelEngineHost,
  loadOrInitNoveConfig,
  ProseStyleScanner,
} from "../dist/index.js";

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const SUITE = getArg("suite", "both"); // zhanghui | intimate | both
const CHAPTERS = Math.max(1, Number(getArg("chapters", "10")) || 10);
const LOCAL_BASE_URL = getArg("base-url", "http://10.4.36.127:8000/v1");
const LOCAL_API_KEY = getArg(
  "api-key",
  process.env.STYLE_RENDERER_API_KEY || "",
);
const INTEGRATOR_PROVIDER = getArg("integrator-provider", "opencode-go");
const INTEGRATOR_MODEL = getArg("integrator-model", "mimo-v2.6-pro");
const FACT_PROVIDER = getArg("fact-provider", "opencode-go");
const FACT_MODEL = getArg("fact-model", "deepseek-v4.1-flash");
const MODE = getArg("mode", "seed_integrated");
const SEED_COUNT = Number(getArg("seed-count", "3")) || 3;
const RUN_TAG = getArg("run-tag", "v1");
const RESET = process.argv.includes("--reset");

const SUITES = {
  zhanghui: {
    key: "zhanghui",
    title: "白鹤渡暗镖",
    cluster: "style_zhanghui",
    localModelId: "style-zhanghui",
    templateId: "solo_progression_v1",
    targetTotalChapters: 30,
    seed: [
      "【《白鹤渡暗镖》｜传统江湖武侠悬案｜30 章中短篇（实测连续 10 章）】",
      "全书总章数 30 章，故事总跨度 25 天，地点沿晚明江南漕河沿线展开：槐安镇旧客栈 → 青石古道茶棚 → 芦荡水路 → 白鹤渡码头 → 城南旧镖局 → 漕运私盐仓。",
      "唯一男主角陈渡（male，二十岁落魄走镖少年，身手利落、心思细密、重诺守信）；核心配角包括机灵重义的小厮阿禾（male）、白鹤渡摆渡孤女苏青娘（female，外冷内热、熟谙水路暗桩）、师父旧友沈砚（male，行踪神秘的城南当铺东家）；明确反派为勾结私盐帮的青衣总管周伯达（male）及其手下假官差头目赵驼子（male）。",
      "主线：陈渡奉师父临终遗命，怀揣半枚青铜秘钥与一口贴着黑漆封条的沉木匣赶赴白鹤渡寻沈砚交接，却在雨夜槐安镇被周伯达识破行藏、遭假官差连环追杀；一路在雨夜客栈破围、运粪船藏身、芦荡智脱追兵、白鹤渡认亲试探与私盐仓暗夜潜行中步步拆招，揭开沉木匣与当年漕船沉没旧案的真相。",
      "文风与戏剧铁律：纯正经典章回白话江湖质感——重夜行潜伏、身法过招、市井茶棚听风、船上脱险、人情机锋与草莽义气；严禁任何现代金融/法务/审案/对账/配给公文腔；严禁降智反派或主角开挂；第 1 卷控制在 18~20 章（2 幕），确保前 10 章紧凑连贯、章章有具体动作推进与真代价。",
    ].join("\n"),
  },
  intimate: {
    key: "intimate",
    title: "深秋旧书街",
    cluster: "style_intimate",
    localModelId: "style-intimate",
    templateId: "romance_v1",
    targetTotalChapters: 30,
    seed: [
      "【《深秋旧书街》｜现代都市克制慢热情感长篇｜30 章中短篇（实测连续 10 章）】",
      "全书总章数 30 章，故事总跨度 60 天（深秋至初冬临海老城雨季），舞台聚焦老城旧书街、祖传“栖云旧书店”、修缮中的百年钟楼、街口深夜便利店、渡口老轮渡与古建测绘院办公室。",
      "双主角：男主林屿（male，二十八岁古建筑修复师，克制话少、习惯把情绪藏在测量尺和修缮草图后）；女主沈念（female，二十七岁，三年前不辞而别，如今独自守着外婆留下的旧书店与满屋潮湿孤本，外柔内倔）。重要生活圈配角包括老街茶水铺陈姨（female）、林屿的测绘院前辈周明远（male）、急于推进旧改签约的项目代表许嘉言（male）、常来旧书店蹭暖气的高中生阿泽（male）。",
      "主线：林屿接手老城旧书街保护性测绘与外立面修缮项目，在深秋傍晚的雨檐下意外重逢三年前突然离开的沈念。一方背负改造工期与结构危房验收压力，一方死守不肯签字的搬迁协议与外婆遗留的旧书目手记；两人在雨天共撑一把旧伞、暴雨夜抢救受潮古籍、深夜便利店关东煮、脚手架勘测意外与老街邻里烟火中重新靠近，一点点剥开三年前各自咽下未说出口的隐忍与误会。",
      "文风与戏剧铁律：细腻克制的现代近景白描，注重日常小动作、停顿、目光回避、物象细节与潜台词留白；严禁狗血嘶吼、霸总强吻、工业糖精和现代财经PPT术语；严禁古风章回套语；第 1 卷控制在 18~20 章，前 10 章循序推进两人从疏离戒备到并肩护书、松动防线的真实情感曲线。",
    ].join("\n"),
  },
};

function log(prefix, msg) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] [${prefix}] ${msg}`);
}

function writeSuiteArtifacts(suiteDir, suiteCfg, host, chapterSummaries, startedAt, errorNote) {
  const committedChapters = [];
  const latest = host.store.getLatestCommittedChapterNumber();
  for (let ch = 1; ch <= latest; ch++) {
    const rec = host.memory.getChapter(ch);
    if (rec) committedChapters.push(rec);
  }

  const fullBookPath = resolve(suiteDir, "full-10-chapters.md");
  const bookMd = [
    `# 《${suiteCfg.title}》（${suiteCfg.cluster} · ${committedChapters.length} 章实测合集）`,
    "",
    ...committedChapters.flatMap((c) => [
      `## 第 ${c.chapterNumber} 章 ${c.title}`,
      "",
      c.content.trim(),
      "",
      "---",
      "",
    ]),
  ].join("\n");
  writeFileSync(fullBookPath, bookMd, "utf8");

  const reportJsonPath = resolve(suiteDir, "10ch-style-report.json");
  const reportMdPath = resolve(suiteDir, "10ch-style-report.md");

  const payload = {
    suite: suiteCfg.key,
    title: suiteCfg.title,
    cluster: suiteCfg.cluster,
    localModelId: suiteCfg.localModelId,
    mode: MODE,
    integrator: `${INTEGRATOR_PROVIDER}/${INTEGRATOR_MODEL}`,
    factJudge: `${FACT_PROVIDER}/${FACT_MODEL}`,
    committedChapters: committedChapters.length,
    targetChapters: CHAPTERS,
    elapsedSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
    errorNote: errorNote || null,
    chapters: chapterSummaries,
  };
  writeFileSync(reportJsonPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  const totalSegs = chapterSummaries.reduce((a, c) => a + (c.renderSegments || 0), 0);
  const inRangeSegs = chapterSummaries.reduce((a, c) => a + (c.renderInRange || 0), 0);
  const bodyCliches = chapterSummaries.reduce((a, c) => a + (c.bodyClicheLeaks || 0), 0);
  const crossRepeats = chapterSummaries.reduce((a, c) => a + (c.crossSegmentRepeats || 0), 0);
  const factPassed = chapterSummaries.reduce((a, c) => a + (c.factPassed || 0), 0);
  const jevFlags = chapterSummaries.reduce((a, c) => a + (c.jevFlagged || 0), 0);
  const avgAiTone =
    chapterSummaries.length > 0
      ? (
          chapterSummaries.reduce((a, c) => a + (c.aiToneScore || 0), 0) /
          chapterSummaries.length
        ).toFixed(1)
      : "N/A";
  const avgWords =
    chapterSummaries.length > 0
      ? Math.round(
          chapterSummaries.reduce((a, c) => a + (c.wordCount || 0), 0) /
            chapterSummaries.length,
        )
      : 0;

  const md = [
    `# ${suiteCfg.cluster} 10 章连续全链路实测报告：《${suiteCfg.title}》`,
    "",
    `- **完成章数**：${committedChapters.length} / ${CHAPTERS}${errorNote ? `（中断原因：${errorNote}）` : ""}`,
    `- **配置**：\`mode=${MODE}\` | 本地 \`${suiteCfg.localModelId}\` (seeds=${SEED_COUNT}) | 整合器 \`${INTEGRATOR_MODEL}\` | 事实裁判 \`${FACT_MODEL}\``,
    `- **累计耗时**：${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    `- **汇总指标**：均字数 **${avgWords}** 字 | 渲染定长 **${inRangeSegs}/${totalSegs}** | body 套语 **${bodyCliches}** | 跨段复读 **${crossRepeats}** | 原子事实 **${factPassed}/${totalSegs}** | JEV 未消告警 **${jevFlags}** | 均 AI 味 **${avgAiTone}/100**`,
    `- **合集正文**：\`${fullBookPath}\``,
    "",
    "## 逐章验收明细",
    "",
    "| 章 | 标题 | 字数 | 渲染段/定长 | 套语/复读 | 事实/JEV | 审校 | AI味 | 耗时(s) |",
    "| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    ...chapterSummaries.map(
      (c) =>
        `| Ch.${c.chapterNumber} | ${c.title} | ${c.wordCount} | ${c.renderInRange}/${c.renderSegments} | ${c.bodyClicheLeaks}/${c.crossSegmentRepeats} | ${c.factPassed}/${c.jevFlagged} | ${c.auditVerdict}${c.auditScore !== undefined ? ` (${c.auditScore})` : ""} | ${c.aiToneScore} | ${c.elapsedSec} |`,
    ),
    "",
    "## 逐章首尾试读摘录",
    "",
    ...committedChapters.flatMap((c) => {
      const clean = c.content.trim();
      return [
        `### 第 ${c.chapterNumber} 章 《${c.title}》（${clean.length} 字）`,
        "",
        `> **开篇**：${clean.slice(0, 220).replace(/\n+/g, " / ")}……`,
        "",
        `> **收尾**：……${clean.slice(-180).replace(/\n+/g, " / ")}`,
        "",
      ];
    }),
  ].join("\n");
  writeFileSync(reportMdPath, md, "utf8");
}

async function runSuite(suiteCfg) {
  const suiteDir = resolve(
    process.cwd(),
    ".nove",
    "bench-style-10ch",
    `${suiteCfg.key}-${RUN_TAG}`,
  );
  if (RESET) {
    rmSync(suiteDir, { recursive: true, force: true });
  }
  mkdirSync(suiteDir, { recursive: true });

  const { config: baseConfig } = loadOrInitNoveConfig({
    projectRootDir: process.cwd(),
  });
  const devConfig = structuredClone(baseConfig);
  devConfig.project = {
    title: suiteCfg.title,
    targetTotalChapters: suiteCfg.targetTotalChapters,
    targetChapterWords: {
      min: 2000,
      max: 2600,
    },
  };
  devConfig.workspace = {
    dataDir: suiteDir,
    sqlitePath: resolve(suiteDir, "novel.sqlite"),
    exportDir: resolve(suiteDir, "exports"),
    autoMaterializeOutbox: true,
  };
  devConfig.genesis = {
    ...(devConfig.genesis ?? {
      defaultInteractionMode: "autopilot_test",
      creativeLiberty: "expansive",
      defaultTemplateId: suiteCfg.templateId,
      maxChaptersPerArc: 10,
      maxConsecutiveSameStage: 2,
      sampleProseWordRange: [700, 1100],
    }),
    defaultInteractionMode: "autopilot_test",
    defaultTemplateId: suiteCfg.templateId,
    maxChaptersPerArc: 10,
    autoAdvanceVolume: false,
  };
  devConfig.styleRenderer = {
    mode: MODE,
    cluster: suiteCfg.cluster,
    localSeed: {
      baseUrl: LOCAL_BASE_URL,
      apiKey: LOCAL_API_KEY,
      apiKeyEnv: "STYLE_RENDERER_API_KEY",
      modelId: suiteCfg.localModelId,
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
      maxTokens: 4096,
    },
    segmenter: {
      provider: FACT_PROVIDER,
      modelId: FACT_MODEL,
      thinkingLevel: "low",
      temperature: 0.1,
    },
    targetCharsRange: [150, 320],
    maxRepairAttempts: 2,
    enableSystemOneGuard: true,
  };

  const host = createNovelEngineHost({ config: devConfig });
  const scanner = new ProseStyleScanner();
  const startedAt = Date.now();
  const chapterSummaries = [];
  const prefix = suiteCfg.key;

  const unsubscribe = host.subscribe((ev) => {
    if (ev.type === "run.stage_changed") {
      log(prefix, `[${ev.runKind}${ev.chapterNumber ? ` Ch.${ev.chapterNumber}` : ""}] -> ${ev.stage}`);
    } else if (
      ev.type === "agent.stream_delta" &&
      ev.textDelta?.startsWith("[RENDERING_STYLE")
    ) {
      log(prefix, ev.textDelta.trim());
    }
  });

  try {
    log(prefix, `=== 启动 ${CHAPTERS} 章全链路实测：《${suiteCfg.title}》 (${suiteCfg.cluster} / ${suiteCfg.localModelId}) ===`);

    // 1. Genesis (idempotent resume if already committed)
    if (!host.store.hasCommittedGenesis()) {
      const gStart = Date.now();
      const activeBp = host.blueprint.getActiveRun();
      let bpRun;
      if (
        activeBp &&
        activeBp.mode === "genesis" &&
        activeBp.crystallizedDraft &&
        (activeBp.slotGateReport?.passed || activeBp.stage === "SLOT_GATING")
      ) {
        log(prefix, `从开书断点续跑 (${activeBp.runId}, stage=${activeBp.stage})...`);
        bpRun = await host.blueprint.resumeFromDryRun(activeBp.runId);
      } else {
        if (activeBp) {
          await host.blueprint.abortRun(activeBp.runId);
        }
        log(prefix, `执行开书立项 (genesis, autopilot_test, light, ${suiteCfg.templateId})...`);
        bpRun = await host.blueprint.startRun({
          mode: "genesis",
          triggerSource: "author",
          initialInput: suiteCfg.seed,
          interactionMode: "autopilot_test",
          blueprintDepth: "light",
          creativeLiberty: "expansive",
          templateId: suiteCfg.templateId,
          skillIds: [],
        });
      }
      if (bpRun.stage !== "COMMITTED") {
        throw new Error(`开书立项未提交：stage=${bpRun.stage}, err=${bpRun.lastError}`);
      }
      log(
        prefix,
        `开书立项完成 (${((Date.now() - gStart) / 1000).toFixed(1)}s): 初始幕数=${host.memory.getArcPlans().length}, 初始章卡=${host.store.getOutlineChapterCards().length}`,
      );
    } else {
      log(
        prefix,
        `检测到已有立项，当前已提交至第 ${host.store.getLatestCommittedChapterNumber()} 章`,
      );
    }

    // 2. Write chapters 1..CHAPTERS continuously
    const staleActiveChapterId = host.pipeline.getGlobalStatus().activeChapterRunId;
    if (staleActiveChapterId) {
      const staleRun = host.pipeline.getChapterRun(staleActiveChapterId);
      if (
        staleRun &&
        staleRun.stage === "PAUSED" &&
        staleRun.rawDraftBeforeStyleRender &&
        (staleRun.revisionCount ?? 0) === 0 &&
        (staleRun.replanCount ?? 0) === 0
      ) {
        log(prefix, `检测到可续跑的干净暂停章流程 (${staleActiveChapterId}, lastActive=${staleRun.lastActiveStage})，保留草稿直接续跑...`);
      } else {
        log(prefix, `清理上次中断遗留的未提交章流程 (${staleActiveChapterId}, rev=${staleRun?.revisionCount ?? 0}, replan=${staleRun?.replanCount ?? 0})...`);
        await host.pipeline.abortChapterRun(staleActiveChapterId);
      }
    }

    while (host.store.getLatestCommittedChapterNumber() < CHAPTERS) {
      const targetCh = host.store.getLatestCommittedChapterNumber() + 1;
      const chStart = Date.now();
      log(prefix, `--- 开始创作第 ${targetCh}/${CHAPTERS} 章 ---`);

      let run;
      for (let transientAttempt = 0; transientAttempt <= 2; transientAttempt++) {
        try {
          const pausedId = host.pipeline.getGlobalStatus().activeChapterRunId;
          run = pausedId
            ? await host.pipeline.resumeChapterRun(pausedId)
            : await host.pipeline.runNextChapter();
          if (run.stage === "PAUSED" && transientAttempt < 2) {
            log(prefix, `第 ${targetCh} 章暂停 (${run.lastError ?? "transient"})，尝试断点续跑 (${transientAttempt + 1}/2)...`);
            continue;
          }
          break;
        } catch (err) {
          const pausedId = host.pipeline.getGlobalStatus().activeChapterRunId;
          const pausedRun = pausedId ? host.pipeline.getChapterRun(pausedId) : undefined;
          if (pausedRun?.stage === "PAUSED" && transientAttempt < 2) {
            log(prefix, `第 ${targetCh} 章遇瞬时异常已自动暂停 (${err instanceof Error ? err.message : String(err)})，断点续跑 (${transientAttempt + 1}/2)...`);
            continue;
          }
          throw err;
        }
      }

      if (run.stage !== "COMMITTED") {
        const errMsg = `第 ${targetCh} 章停止在 stage=${run.stage}: ${run.lastError ?? "未知原因"}`;
        log(prefix, `⚠️ ${errMsg}`);
        writeSuiteArtifacts(suiteDir, suiteCfg, host, chapterSummaries, startedAt, errMsg);
        return { suite: suiteCfg.key, ok: false, committed: host.store.getLatestCommittedChapterNumber(), errMsg };
      }

      const chapter = host.memory.getChapter(targetCh);
      const sr = run.styleRenderReport;
      const quality =
        run.styleQualityReport ??
        (chapter ? scanner.scan(chapter.content) : undefined);

      const item = {
        chapterNumber: targetCh,
        title: chapter?.title ?? run.draft?.title ?? `第${targetCh}章`,
        wordCount: chapter?.content.length ?? run.draft?.wordCount ?? 0,
        renderSegments: sr?.totalSegments ?? 0,
        renderInRange: sr?.inLengthRangeCount ?? 0,
        bodyClicheLeaks: sr?.bodyClicheLeakCount ?? 0,
        crossSegmentRepeats: sr?.crossSegmentRepeatCount ?? 0,
        factPassed: sr?.factPassedCount ?? 0,
        jevFlagged: sr?.systemOneFlaggedCount ?? 0,
        stageDEdits: sr?.stageDSurgicalEditsApplied ?? 0,
        revisions: run.revisionCount,
        replans: run.replanCount,
        auditVerdict: run.auditReport?.verdict ?? "N/A",
        auditScore: run.auditReport?.auditScore,
        aiToneScore: quality?.aiToneScore ?? 0,
        elapsedSec: Number(((Date.now() - chStart) / 1000).toFixed(1)),
      };
      chapterSummaries.push(item);
      writeSuiteArtifacts(suiteDir, suiteCfg, host, chapterSummaries, startedAt);

      log(
        prefix,
        `✅ Ch.${targetCh}《${item.title}》COMMITTED (${item.elapsedSec}s) | ${item.wordCount}字 | 渲染定长=${item.renderInRange}/${item.renderSegments} 套语=${item.bodyClicheLeaks} 复读=${item.crossSegmentRepeats} 事实=${item.factPassed}/${item.renderSegments} JEV告警=${item.jevFlagged} | 审校=${item.auditVerdict} | AI味=${item.aiToneScore}/100`,
      );
    }

    log(prefix, `🎉 《${suiteCfg.title}》${CHAPTERS} 章全链路实测全部完成！报告：${resolve(suiteDir, "10ch-style-report.md")}`);
    return { suite: suiteCfg.key, ok: true, committed: host.store.getLatestCommittedChapterNumber() };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    log(prefix, `❌ 异常终止：${errMsg}`);
    writeSuiteArtifacts(suiteDir, suiteCfg, host, chapterSummaries, startedAt, errMsg);
    return { suite: suiteCfg.key, ok: false, committed: host.store.getLatestCommittedChapterNumber(), errMsg };
  } finally {
    unsubscribe();
    await host.shutdown();
  }
}

async function main() {
  const toRun =
    SUITE === "both"
      ? [SUITES.zhanghui, SUITES.intimate]
      : SUITES[SUITE]
        ? [SUITES[SUITE]]
        : [];
  if (toRun.length === 0) {
    throw new Error(`未知 --suite=${SUITE}，可选 zhanghui | intimate | both`);
  }

  const results = [];
  for (const cfg of toRun) {
    results.push(await runSuite(cfg));
  }
  console.log("\n=== 10 章双 LoRA 实测总览 ===");
  console.table(results);
  if (results.some((r) => !r.ok)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
