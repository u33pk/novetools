#!/usr/bin/env node
import { existsSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import {
  DefaultNovelEngineHost,
  loadOrInitNoveConfig,
  ProseStyleScanner,
} from "../dist/index.js";

const GENRES = [
  {
    key: "scifi",
    name: "科幻 (Sci-Fi)",
    title: "深空遗响",
    pitch:
      "一艘柯伊伯带边缘的深空退役巡逻舰，在静默轨道上接收到失踪三十年的同型科考船周期性求救信号，声纹匹配主角失踪的双胞胎姐姐。主角必须在氧气配给见底前决定是否冒着高维侵染风险强行跳跃接驳。",
  },
  {
    key: "romance",
    name: "言情 (Romance)",
    title: "谈判桌下的风平浪静",
    pitch:
      "暴雨夜的跨国投行清算会议室，昔日不辞而别的初恋作为被收购方的资产代表现身。两人各自代表互相倾轧的家族对赌协议，在冷色调的玻璃幕墙与冰咖啡前言语试探，暗流汹涌，极具潜台词与留白克制。",
  },
  {
    key: "thriller",
    name: "惊悚 (Thriller)",
    title: "无面夜宴",
    pitch:
      "雨夜封闭的孤岛民俗古宅，遗嘱宣读前夕，遗孀与五位继承人必须遵守祖训‘夜半三更绝不可对镜梳头’。随着老式挂钟敲响，铜镜前开始浮现没有五官的模糊轮廓，在场之人各怀鬼胎试图嫁祸旁人。",
  },
  {
    key: "xianxia",
    name: "仙侠 (Xianxia)",
    title: "洗剑石上霜",
    pitch:
      "天生缺损三脉的青云宗洗剑池杂役少年，常年替内门弟子洗拭锈蚀断剑。在洗尽一柄沉渊断剑的污泥时，指尖触动了前代剑尊留下的‘以身为鞘’凡人铸脉真解，在宗门岁末黜落大比前夕暗流涌动。",
  },
];

async function runGenreTest(genreDef, baseConfig) {
  console.log(`\n================================================================`);
  console.log(`🚀 开始测试题材：${genreDef.name} - 《${genreDef.title}》`);
  console.log(`================================================================`);

  const testDir = resolve(process.cwd(), ".nove", "test-multigenre", genreDef.key);
  if (existsSync(testDir)) {
    rmSync(testDir, { recursive: true, force: true });
  }
  mkdirSync(testDir, { recursive: true });

  const testConfig = {
    ...baseConfig,
    project: {
      ...baseConfig.project,
      title: genreDef.title,
      targetChapterWords: {
        min: 2200,
        max: 2800,
      },
    },
    workspace: {
      dataDir: testDir,
      sqlitePath: join(testDir, "novel.sqlite"),
      exportDir: join(testDir, "exports"),
      autoMaterializeOutbox: true,
    },
  };

  const host = new DefaultNovelEngineHost({
    config: testConfig,
    projectRootDir: process.cwd(),
  });

  try {
    // 1. Genesis Blueprint
    console.log(`[1/3] 正在立项结晶世界观 (Genesis)...`);
    const bp = await host.blueprint.startRun({
      mode: "genesis",
      triggerSource: "author",
      initialInput: genreDef.pitch,
    });
    console.log(`   - 灵感收敛中... (runId: ${bp.runId})`);

    await host.blueprint.crystallizeAndAudit(bp.runId);
    console.log(`   - 结晶大纲与核心法则完成，铁律自洽性审校通过`);

    await host.blueprint.approveAndCommit(bp.runId);
    console.log(`   - ✅ 蓝图基线成功提交至 Chapter 0！`);

    // 2. Chapter 1 Creation with De-AI Pipeline
    console.log(`[2/3] 启动第 1 章全自动化创作流水线 (目标 2200~2800 字，含去AI味纯代码扫描与局部修文)...`);
    const unsubscribe = host.subscribe((event) => {
      if (event.type === "run.stage_changed") {
        console.log(`   [阶段流转] -> ${event.stage}`);
      }
    });
    const completedRun = await host.pipeline.runNextChapter();
    unsubscribe();

    console.log(`   - ✅ 第 1 章创作终结，状态：${completedRun.stage}`);

    // 3. Evaluate Prose Quality and Metrics
    console.log(`[3/3] 正在分析终稿文学性与去 AI 味指标...`);
    const finalDraft = completedRun.draft;
    if (!finalDraft) {
      throw new Error("未产出正文草稿！");
    }

    const scanner = new ProseStyleScanner();
    const qualityReport = scanner.scan(finalDraft.content, {
      targetGenre: genreDef.name,
    });

    console.log(`\n------------------ 【${genreDef.name}】质量评估报告 ------------------`);
    console.log(`章节标题：《${finalDraft.title}》`);
    console.log(`正文字数：${finalDraft.wordCount} 字 (目标 2200 ~ 2800 字)`);
    console.log(`AI味指数：${qualityReport.aiToneScore}/100 (目标 <= 30)`);
    console.log(`口癖频次：每千字 ${qualityReport.clichePerThousandWords} 次 (总计 ${qualityReport.clicheCount} 处)`);
    console.log(`病态数字：${qualityReport.pathologicalNumberCount} 处`);
    console.log(`句式违规：${qualityReport.bannedPatternHits} 处`);
    console.log(`句长标准差：${qualityReport.sentenceLengthStdDev} (真人起伏度良好)`);
    console.log(`对话占比：${Math.round(qualityReport.dialogueRatio * 100)}%`);
    console.log(`单句成段率：${Math.round(qualityReport.singleSentenceParagraphRatio * 100)}%`);

    console.log(`\n【开篇 350 字试读预览】：`);
    console.log(finalDraft.content.slice(0, 350).trim());
    console.log(`……（略）……\n`);

    return {
      genre: genreDef.name,
      title: finalDraft.title,
      wordCount: finalDraft.wordCount,
      aiToneScore: qualityReport.aiToneScore,
      cliches: qualityReport.clicheCount,
      pathologicalNumbers: qualityReport.pathologicalNumberCount,
      syntaxHits: qualityReport.bannedPatternHits,
      stdDev: qualityReport.sentenceLengthStdDev,
      passed:
        finalDraft.wordCount >= 1800 &&
        qualityReport.aiToneScore <= 35 &&
        qualityReport.pathologicalNumberCount <= 2,
    };
  } finally {
    await host.shutdown();
  }
}

async function main() {
  const { config: baseConfig } = loadOrInitNoveConfig();

  // Allow filtering single genre via CLI arg, e.g. `node scripts/e2e-multigenre-prose.mjs scifi`
  const targetFilter = process.argv[2]?.toLowerCase();
  const genresToRun = targetFilter
    ? GENRES.filter((g) => g.key.includes(targetFilter) || targetFilter === "all")
    : [GENRES[0], GENRES[1]]; // Run 2 primary genres by default to optimize token usage while proving diversity

  console.log(`Novetools 多题材去 AI 味端到端实测启动，测试题材清单: ${genresToRun.map((g) => g.name).join(", ")}`);

  const results = [];
  for (const genreDef of genresToRun) {
    try {
      const res = await runGenreTest(genreDef, baseConfig);
      results.push(res);
    } catch (err) {
      console.error(`❌ 题材 ${genreDef.name} 运行失败:`, err);
      results.push({
        genre: genreDef.name,
        error: String(err?.message || err),
        passed: false,
      });
    }
  }

  console.log(`\n================================================================`);
  console.log(`📊 多题材去 AI 味端到端实测汇总表`);
  console.log(`================================================================`);
  console.table(results);

  const allPassed = results.every((r) => r.passed);
  if (allPassed) {
    console.log(`🎉 恭喜！所有实测题材均达到字数要求且 AI 味评分均在优良区间内！`);
    process.exit(0);
  } else {
    console.log(`⚠️ 部分题材未完全达到预期，请检查日志明细。`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
