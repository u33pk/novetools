import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createNovelEngineHost,
  evaluateTimeBudgetDrift,
  extractVolumeMechanicTerms,
  loadOrInitNoveConfig,
  reconcileArcOutcome,
  reconcileVolumeOutcome,
  registerRevealTopic,
  sha256Hex,
} from "../dist/index.js";

const TARGET_CHAPTERS = 300;
const BENCH_DIR = resolve(process.cwd(), ".nove", "bench-t05-300ch");
const RESET = process.argv.includes("--reset");

if (RESET) {
  rmSync(BENCH_DIR, { recursive: true, force: true });
}
mkdirSync(BENCH_DIR, { recursive: true });

const { config: baseConfig } = loadOrInitNoveConfig({
  projectRootDir: process.cwd(),
});

// Force deepseek-v4.1-flash via opencode-go across all planning roles (zero prose writing)
const devConfig = structuredClone(baseConfig);
devConfig.project.title = "T-05：位面搜打撤·三百章分形规划压测";
devConfig.project.targetTotalChapters = TARGET_CHAPTERS;
devConfig.workspace.dataDir = BENCH_DIR;
devConfig.workspace.sqlitePath = resolve(BENCH_DIR, "novel.sqlite");
devConfig.workspace.exportDir = resolve(BENCH_DIR, "exports");
devConfig.workspace.autoMaterializeOutbox = true;
devConfig.embedding.enabled = false; // Pure outline stress test; skip vector HTTP calls
devConfig.genesis = {
  ...(devConfig.genesis ?? {
    defaultInteractionMode: "autopilot_test",
    creativeLiberty: "expansive",
    defaultTemplateId: "general_ensemble_v1",
    maxChaptersPerArc: 12,
    maxConsecutiveSameStage: 2,
    sampleProseWordRange: [800, 1200],
  }),
  defaultInteractionMode: "autopilot_test",
  maxChaptersPerArc: 10,
  autoAdvanceVolume: true,
};

const T05_SEED = [
  `【T-05：“搜打撤”多世界快穿｜300 章分形跨卷版】`,
  `总章数与卷结构：严格 300 章（请将 authorProfile.targetTotalChapters 设为 300，规划 6~7 个宏观 phases 覆盖 1..300 章；第 1 卷定为 45 章 [1..45]，后续第 2~7 卷每卷约 40~45 章由跨卷分形立项动态展开）。`,
  `核心设计原则（1 个大卷 = 1 个深度展开的小世界 + 卷尾中转站结算）：`,
  `- 每个独立小世界充分展开 30~40 章（3~4 幕），时间跨度放宽至 15~60 天，绝不草率 3 章过场；最后 4~8 章撤离回外层中转站“残响港”销赃、还债、推进外层主线与埋下新卷引子；终局卷收束外层总清算。`,
  `- 每个小世界必须建档并写活 6~10 名贴合当地时代与命名文化的本土人物（含本土掌权反派、体制内追查者、地头蛇、可合作/可反水的本土变量），充分展开本土暗规则、奇物争夺与土著察觉外来者后的硬核反围剿。`,
  `- 卷与卷之间小世界题材必须剧烈切换（如第 1 卷民国谍战租界 → 第 2 卷蒸汽朋克瘟疫港城 → 第 3 卷雪山中世纪修道院宗教审判 → 第 4 卷赛博地下义体黑市 → 第 5 卷架空大旱盐帮水寨 → 第 6 卷深海封闭科考站 → 第 7 卷残响港总清算），切卷后上个世界本土配角与地图干净归档休眠，杜绝串味；同时主角带出的战利品、伤势代价与因果债在后续卷持续产生连锁反噬。`,
  `时空坐标：外层主线横跨 2.5 年（约 900 天，残响港债务清算总倒计时）× 内层每个小世界 15~60 天封闭停留周期。`,
  `外层长程主线与多线并行：`,
  `1. 主角“陈渡”是背负位面锚点债务的灰市打捞员，身怀“跨界带货不留原生印记但会残留人格/习惯残响”的残缺秘钥；外层有位面管理局稽查官“沈砚”、同行死敌猎手“白鸦”与黑市庄家/当铺多方角力贯穿 300 章。`,
  `2. 三线并行：副本内 30~40 章深度搜打撤执行线 × 原世界本土势力与群像反围剿线 × 外层位面管理局/猎手截胡线。副本封闭停留期间主角物理隔绝不得随意回中转站，外层动向仅通过平行视角或随行追猎者穿插。`,
].join("\n");

const host = createNovelEngineHost({ config: devConfig });

const tokenStats = {
  totalCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  byRole: {},
};

host.roleRunner.invoker.onUsage(({ role, modelId, usage }) => {
  tokenStats.totalCalls += 1;
  tokenStats.inputTokens += usage.input;
  tokenStats.outputTokens += usage.output;
  tokenStats.totalTokens += usage.totalTokens;
  const bucket = (tokenStats.byRole[role] ??= {
    modelId,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  });
  bucket.calls += 1;
  bucket.inputTokens += usage.input;
  bucket.outputTokens += usage.output;
  bucket.totalTokens += usage.totalTokens;
});

const telemetry = {
  startedAt: new Date().toISOString(),
  targetChapters: TARGET_CHAPTERS,
  model: `${devConfig.roles.outlinePlanner.provider}/${devConfig.roles.outlinePlanner.modelId}`,
  genesisDurationMs: 0,
  volumesPlanned: [],
  arcsPlanned: [],
  planningSnapshotTokens: [],
  reconciliations: [],
  errors: [],
};

function log(msg) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] ${msg}`);
}

/**
 * Simulates committing a planned chapter WITHOUT calling Writer/StyleEditor/Auditor,
 * exercising real Canon state transitions, storyTime advancement, and arc-end reconciliation.
 */
function commitSimulatedChapterFromCard(card, volumeNumber) {
  const chNum = card.chapterNumber;
  const now = Date.now();
  const title = card.workingTitle || `第${chNum}章`;
  const stubContent = `[OUTLINE-ONLY BENCH STUB Ch.${chNum}] ${title}\n舞台：${card.stageId} | 冲突：${card.conflictType}\n概要：${card.summary}`;
  const exitAnchor = {
    locationId: card.stageId,
    presentEntityIds: card.participantIds ?? [],
    ongoingAction: card.summary,
    emotionalTone: card.emotionTarget?.primaryEmotion ?? "紧张推进",
    lastLineOrMoment: card.hookType ?? "段落收束",
    storyTime: card.targetStoryTime,
    unresolvedBeatHook: card.hookType ?? "推进至下一节拍",
  };

  // Simulate 92% plannedDelta fulfillment; intentionally leave 1 delta unfulfilled every ~25 chapters to test carryoverDeltas
  const observedDeltas = (card.plannedDeltas ?? [])
    .filter((_, idx) => !(chNum % 25 === 0 && idx === (card.plannedDeltas.length - 1) && card.plannedDeltas.length > 1))
    .map((d) => ({
      plannedDeltaId: d.id,
      dimension: d.dimension,
      ...(d.facetKey ? { facetKey: d.facetKey } : {}),
      subjectId: d.subjectId,
      ...(d.objectId ? { objectId: d.objectId } : {}),
      fromState: d.fromState,
      toState: d.toState,
      irreversibility: d.irreversibility,
      evidenceQuote: `[模拟兑现 Ch.${chNum}] ${d.costOrTrigger}`,
    }));

  // Materialize lightweight Canon factTransitions & lifecycleUpdates so temporal_facts, deceasedEntityIds & exitPredicates are genuinely exercised
  const entitiesById = new Map(host.store.listEntities().map((e) => [e.id, e]));
  const factTransitions = [];
  const lifecycleUpdates = [];
  const DEATH_SIGNAL_RE =
    /(死亡|阵亡|身亡|被杀|处决|抹杀|毙命|咽气|淘汰出局|彻底陨落|尸骨无存|\bdead\b|\bkilled\b|\bdeceased\b)/i;

  for (const d of observedDeltas) {
    const subj = entitiesById.get(d.subjectId);
    if (d.dimension === "location") {
      factTransitions.push({
        action: "upsert_and_close_previous",
        subjectId: d.subjectId,
        predicate: "located_at",
        objectEntityId: card.stageId,
        value: d.toState,
        evidenceQuote: d.evidenceQuote,
      });
    } else if (d.dimension === "possession") {
      factTransitions.push({
        action: "upsert_and_close_previous",
        subjectId: d.subjectId,
        predicate: "controls_or_holds",
        ...(d.objectId ? { objectEntityId: d.objectId } : {}),
        value: d.toState,
        evidenceQuote: d.evidenceQuote,
      });
    } else if (d.dimension === "standing") {
      factTransitions.push({
        action: "upsert_and_close_previous",
        subjectId: d.subjectId,
        predicate: "belongs_to",
        ...(d.objectId ? { objectEntityId: d.objectId } : {}),
        value: d.toState,
        evidenceQuote: d.evidenceQuote,
      });
    } else if (d.dimension === "knowledge") {
      factTransitions.push({
        action: "upsert_and_close_previous",
        subjectId: d.subjectId,
        predicate: "knows",
        value: d.toState,
        evidenceQuote: d.evidenceQuote,
      });
    } else if (d.dimension === "vitality") {
      const isFatal =
        DEATH_SIGNAL_RE.test(`${d.toState} ${d.evidenceQuote}`) &&
        subj?.tier !== "protagonist";
      factTransitions.push({
        action: "upsert_and_close_previous",
        subjectId: d.subjectId,
        predicate: "exists_status",
        value: isFatal ? "dead" : d.toState,
        evidenceQuote: d.evidenceQuote,
      });
      if (isFatal && subj && subj.lifecycle !== "deceased") {
        lifecycleUpdates.push({
          entityId: d.subjectId,
          lifecycle: "deceased",
          reason: `Ch.${chNum} 模拟生命体征终结：${d.toState}`,
        });
      }
    } else if (d.dimension === "facet" && d.facetKey) {
      factTransitions.push({
        action: "upsert_and_close_previous",
        subjectId: d.subjectId,
        predicate: `custom_facet:${d.facetKey}`,
        ...(d.objectId ? { objectEntityId: d.objectId } : {}),
        value: d.toState,
        evidenceQuote: d.evidenceQuote,
      });
    }
  }

  // Materialize lightweight foreshadowingUpdates so LongArcVault & payoff tracking see real state transitions
  const foreshadowingUpdates = [];
  const matchedArcForFs = host.store
    .getArcPlans(volumeNumber)
    .find((a) => a.arcId === card.arcId);
  const allFs = host.store.listForeshadowing();
  const fsById = new Map(allFs.map((f) => [f.id, f]));
  if (matchedArcForFs && chNum === matchedArcForFs.chapterRange[1]) {
    for (const fsId of matchedArcForFs.expectedPayoffForeshadowingIds ?? []) {
      const rec = fsById.get(fsId);
      if (rec && (rec.status === "open" || rec.status === "hinted")) {
        foreshadowingUpdates.push({
          action: "pay_off",
          foreshadowingId: rec.id,
          title: rec.title,
          note: `Ch.${chNum} 随幕《${matchedArcForFs.title}》收尾兑现回收`,
          evidenceQuote: `[模拟伏笔回收 Ch.${chNum}] ${card.summary}`,
          revealStageAfter: "confirmed",
        });
      }
    }
  } else if (card.revealTopicKey) {
    const participants = new Set(card.participantIds ?? []);
    const candidate = allFs.find(
      (f) =>
        f.status === "open" &&
        f.plantedChapter < chNum &&
        (f.involvedEntityIds.some((id) => participants.has(id)) ||
          f.priority === "main_plot"),
    );
    if (candidate) {
      foreshadowingUpdates.push({
        action: "hint",
        foreshadowingId: candidate.id,
        title: candidate.title,
        note: `Ch.${chNum} 揭示议题 ${card.revealTopicKey} 呼应推进`,
        evidenceQuote: `[模拟伏笔呼应 Ch.${chNum}] ${card.summary}`,
        revealStageAfter: "noticed",
      });
    }
  }

  const runId = `sim_ch_${chNum}_${now}`;
  const runRecord = {
    runId,
    chapterNumber: chNum,
    volumeNumber,
    arcId: card.arcId,
    stage: "COMMITTING",
    revisionCount: 0,
    replanCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  host.store.saveChapterRun(runRecord);

  const chapterRecord = {
    chapterNumber: chNum,
    volumeNumber,
    arcId: card.arcId,
    title,
    content: stubContent,
    wordCount: stubContent.length,
    storyTime: card.targetStoryTime,
    exitAnchor,
    contentHash: sha256Hex(stubContent),
    createdAt: now,
  };

  const memoryProposal = {
    chapterDigest: {
      chapterNumber: chNum,
      volumeNumber,
      arcId: card.arcId,
      title,
      oneLineHook: card.hookType ?? card.workingTitle,
      sceneBreakdown: [card.summary],
      resolvedProblems: (card.plannedDeltas ?? [])
        .slice(0, 2)
        .map((d) => `${d.subjectId}:${d.fromState}->${d.toState}`),
      openThreads: card.hookType ? [card.hookType] : [],
      tropeTags: card.signatureActionTags ?? [],
      ...(card.setpieceKey ? { setpieceKey: card.setpieceKey } : {}),
    },
    exitAnchor,
    newEntities: [],
    lifecycleUpdates,
    timelineEvents: [
      {
        id: `evt_sim_${chNum}`,
        chapter: chNum,
        storyTime: card.targetStoryTime,
        summary: card.summary,
        participantIds: card.participantIds ?? [],
        locationId: card.stageId,
        causalParentIds: [],
        weight: card.emotionTarget?.intensity >= 4 ? 3 : 2,
      },
    ],
    factTransitions,
    foreshadowingUpdates,
    wikiNotes: [],
    observedDeltas,
    detectedActionTags: card.signatureActionTags ?? [],
    detectedMotifLabels: card.motifLabelsUsed ?? [],
  };

  host.store.commitChapterRun(runId, chapterRecord, memoryProposal, {
    enableTierBProseChunks: false,
  });

  // Update reveal topic status if card had a revealTopicKey
  if (card.revealTopicKey) {
    const reg = host.store.getOutlineRegistry();
    if (reg) {
      registerRevealTopic(reg, card.revealTopicKey, {
        status: "confirmed",
        confirmedChapter: chNum,
      });
      reg.updatedAtChapter = chNum;
      host.store.saveOutlineRegistry(reg, chNum);
    }
  }
}

function finalizeArcSummaryAndReconciliation(arc, lastCard) {
  const observedDeltasInArc = [];
  for (let ch = arc.chapterRange[0]; ch <= arc.chapterRange[1]; ch++) {
    const committed = host.store
      .listChapterRuns(ch)
      .find((r) => r.stage === "COMMITTED");
    for (const d of committed?.memoryProposal?.observedDeltas ?? []) {
      observedDeltasInArc.push(d);
    }
  }
  const volumePlan = host.memory
    .getVolumePlans()
    .find((volume) => volume.volumeNumber === arc.volumeNumber);
  const timeDrift = evaluateTimeBudgetDrift({
    currentChapter: arc.chapterRange[1],
    storyTime: lastCard?.targetStoryTime,
    timeHorizon: host.memory.getAuthorProfile()?.timeHorizon,
    volumePlan,
    arcPlan: arc,
    isArcBoundary: true,
  });
  const rec = reconcileArcOutcome({
    arc,
    observedDeltasInArc,
    activeEntities: host.store.listEntities(),
    activeFacts: host.store.listTemporalFacts({ atChapter: arc.chapterRange[1] }),
    latestStoryTime: lastCard?.targetStoryTime,
    timeBudgetHardDrift: timeDrift.severity === "hard_drift",
    reconciledAtChapter: arc.chapterRange[1],
  });
  host.store.upsertArcReconciliation(rec);
  arc.reconciliationStatus =
    rec.status === "reconciled"
      ? "reconciled"
      : rec.status === "carryover_required"
        ? "carryover"
        : "drifted";
  host.store.saveArcPlans([arc]);
  telemetry.reconciliations.push({
    arcId: rec.arcId,
    range: rec.chapterRange,
    completed: rec.completedDeltaIds.length,
    planned: rec.plannedDeltaCount,
    carryover: rec.carryoverDeltas.length,
    status: rec.status,
  });

  // Write compact ArcSummaryRecord so subsequent ArcPlanner sees real arc history
  host.store.withTransaction(() => {
    const summaryObj = {
      arcId: arc.arcId,
      volumeNumber: arc.volumeNumber,
      title: arc.title,
      chapterRange: arc.chapterRange,
      summary: `本幕《${arc.title}》覆盖 Ch.${arc.chapterRange[0]}..${arc.chapterRange[1]}，推进「${arc.coreProblem}」，达成「${arc.exitGoal}」，实测完成 ${rec.completedDeltaIds.length}/${rec.plannedDeltaCount} 条核心变化。`,
      resolvedForeshadowingIds: arc.expectedPayoffForeshadowingIds ?? [],
      majorStateShifts: observedDeltasInArc
        .slice(0, 5)
        .map((d) => `${d.subjectId}:${d.fromState}->${d.toState}`),
      createdAtChapter: arc.chapterRange[1],
    };
    host.store.db
      .prepare(
        `INSERT INTO arc_summaries (arc_id, volume_number, summary_json, created_at_chapter)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(arc_id) DO UPDATE SET summary_json = excluded.summary_json, created_at_chapter = excluded.created_at_chapter`,
      )
      .run(arc.arcId, arc.volumeNumber, JSON.stringify(summaryObj), arc.chapterRange[1]);
  });
}

function finalizeVolumeAndRetireLocalCast(volPlan) {
  const volNum = volPlan.volumeNumber;
  const volArcs = host.store.getArcPlans(volNum);
  const volCards = host.store
    .getOutlineChapterCards()
    .filter(
      (c) =>
        c.chapterNumber >= volPlan.chapterRange[0] &&
        c.chapterNumber <= volPlan.chapterRange[1],
    );
  const allEntities = host.store.listEntities();
  const entityNames = allEntities.map((e) => e.canonicalName);

  // Sync actualEndDay back into volume_plans so next volume smoothly redistributes remaining book days
  const lastVolChapter = host.store.getChapter(volPlan.chapterRange[1]);
  const actualEndDay =
    lastVolChapter?.storyTime?.day ??
    volCards[volCards.length - 1]?.targetStoryTime?.day ??
    volPlan.timeSpanBudget?.expectedEndDay;
  if (typeof actualEndDay === "number" && actualEndDay > 0) {
    host.store.syncVolumeActualEndDay(volNum, actualEndDay);
  }

  const observedDeltasInVolume = [];
  for (let ch = volPlan.chapterRange[0]; ch <= volPlan.chapterRange[1]; ch++) {
    const committed = host.store
      .listChapterRuns(ch)
      .find((run) => run.stage === "COMMITTED");
    for (const delta of committed?.memoryProposal?.observedDeltas ?? []) {
      observedDeltasInVolume.push(delta);
    }
  }
  const lastArc = volArcs[volArcs.length - 1];
  const timeDrift = evaluateTimeBudgetDrift({
    currentChapter: volPlan.chapterRange[1],
    storyTime: lastVolChapter?.storyTime,
    timeHorizon: host.memory.getAuthorProfile()?.timeHorizon,
    volumePlan: volPlan,
    arcPlan: lastArc,
    isArcBoundary: true,
  });
  const volumeReport = reconcileVolumeOutcome({
    volume: volPlan,
    arcs: volArcs,
    observedDeltasInVolume,
    activeEntities: allEntities,
    activeFacts: host.store.listTemporalFacts({ atChapter: volPlan.chapterRange[1] }),
    latestStoryTime: lastVolChapter?.storyTime,
    timeBudgetHardDrift: timeDrift.severity === "hard_drift",
    reconciledAtChapter: volPlan.chapterRange[1],
  });
  host.store.upsertVolumeReconciliation(volumeReport);
  log(
    `[Volume ${volNum} 对账] status=${volumeReport.status} | missedDeltas=${volumeReport.missedDeltaIds.length} | missedMilestones=${volumeReport.missedMilestoneIds.length}`,
  );

  // Extract data-driven high-frequency mechanic terms from this volume's cards (open blacklist)
  const extractedTerms = extractVolumeMechanicTerms(volCards, {
    excludeNames: entityNames,
    maxTerms: 12,
  });

  // Retire ALL volume-scoped locations, factions, artifacts, and supporting/minor characters to dormant (hub entities have scopeVolume=undefined and remain global!)
  const toDormant = allEntities.filter(
    (e) =>
      e.lifecycle === "active" &&
      e.scopeVolume === volNum &&
      (e.type === "location" ||
        e.type === "faction" ||
        e.type === "artifact" ||
        (e.tier !== "protagonist" && e.tier !== "major")),
  );
  host.store.withTransaction(() => {
    for (const ent of toDormant) {
      host.store.db
        .prepare("UPDATE entities SET lifecycle = 'dormant' WHERE id = ?")
        .run(ent.id);
    }
    const planArch = volPlan.archetypePlan;
    const volSummary = {
      volumeNumber: volNum,
      title: volPlan.title,
      chapterRange: volPlan.chapterRange,
      summary: `第${volNum}卷《${volPlan.title}》[Ch.${volPlan.chapterRange[0]}..${volPlan.chapterRange[1]}] 历经 ${volArcs.length} 幕，实测收官 Day ${actualEndDay ?? "?"}，完成核心冲突「${volPlan.coreConflict}」与高潮「${volPlan.climaxTarget}」。休眠本卷局部实体 ${toDormant.length} 个。`,
      majorTurningPoints: volArcs.map((a) => `${a.arcId}:${a.title}`),
      archetypeSignature: {
        environmentArchetype:
          planArch?.environmentArchetype ?? `vol${volNum}_${volPlan.title.slice(0, 12)}`,
        antagonistArchetype:
          planArch?.antagonistArchetype ?? volPlan.coreConflict.slice(0, 28),
        coreResolutionPattern:
          planArch?.coreResolutionPattern ?? volPlan.climaxTarget.slice(0, 48),
        highFreqMechanicTerms: extractedTerms,
        climaxMechanism:
          planArch?.climaxMechanism ?? volPlan.climaxTarget.slice(0, 40),
        ...(planArch?.differentiationNote
          ? { differentiationNote: planArch.differentiationNote }
          : {}),
      },
      createdAtChapter: volPlan.chapterRange[1],
    };
    host.store.db
      .prepare(
        `INSERT INTO volume_summaries (volume_number, summary_json, created_at_chapter)
         VALUES (?, ?, ?)
         ON CONFLICT(volume_number) DO UPDATE SET summary_json = excluded.summary_json, created_at_chapter = excluded.created_at_chapter`,
      )
      .run(volNum, JSON.stringify(volSummary), volPlan.chapterRange[1]);
  });
  log(
    `[Volume ${volNum} 结算] 已回写 actualEndDay=${actualEndDay ?? "?"}，提取高频机制词=[${extractedTerms.slice(0, 6).join("、")}]，并将 ${toDormant.length} 个本卷局部实体归档为 dormant`,
  );
}

async function main() {
  const t0 = Date.now();
  log(`启动 T-05 300 章纯规划压测（模型：${telemetry.model}）`);

  // Step 1: Genesis (auto-resume from DRY_RUNNING_OUTLINE checkpoint if available!)
  if (!host.store.hasCommittedGenesis()) {
    const gStart = Date.now();
    const existingActiveBp = host.blueprint.getActiveRun();
    let bpRun;
    if (
      existingActiveBp &&
      existingActiveBp.mode === "genesis" &&
      existingActiveBp.crystallizedDraft &&
      existingActiveBp.slotGateReport?.passed
    ) {
      log(
        `Step 1: 检测到已完成编剧室与槽位门禁的开书断点 (${existingActiveBp.runId}, stage=${existingActiveBp.stage})，直接从 DRY_RUNNING_OUTLINE 续跑...`,
      );
      bpRun = await host.blueprint.resumeFromDryRun(existingActiveBp.runId);
    } else {
      log("Step 1: 执行开书立项 (genesis, autopilot_test, blueprintDepth=light, skill=multiverse-extraction)...");
      bpRun = await host.blueprint.startRun({
        mode: "genesis",
        triggerSource: "author",
        initialInput: T05_SEED,
        interactionMode: "autopilot_test",
        blueprintDepth: "light",
        creativeLiberty: "expansive",
        templateId: "general_ensemble_v1",
        skillIds: ["multiverse-extraction"],
      });
    }
    telemetry.genesisDurationMs = Date.now() - gStart;
    if (bpRun.stage !== "COMMITTED") {
      throw new Error(`开书立项未提交，当前 stage=${bpRun.stage}, err=${bpRun.lastError}`);
    }
    const v1 = host.memory.getVolumePlans()[0];
    const arcs = host.memory.getArcPlans();
    const activeSkills = host.memory.getAuthorProfile()?.activeSkillIds ?? [];
    log(
      `开书立项完成 (${(telemetry.genesisDurationMs / 1000).toFixed(1)}s): Vol 1=[${v1?.chapterRange?.join("..")}], 初始幕数=${arcs.length}, 初始章卡=${host.store.getOutlineChapterCards().length}, activeSkills=[${activeSkills.join(", ")}]`,
    );
    telemetry.volumesPlanned.push({
      volumeNumber: v1?.volumeNumber ?? 1,
      title: v1?.title,
      range: v1?.chapterRange,
      durationMs: telemetry.genesisDurationMs,
    });
  } else {
    log(
      `检测到已有立项基线，继续断点压测（当前已模拟至第 ${host.store.getLatestCommittedChapterNumber()} 章）`,
    );
  }

  // Step 2: Advance chapter-by-chapter to TARGET_CHAPTERS (outline-only, zero prose!)
  while (host.store.getLatestCommittedChapterNumber() < TARGET_CHAPTERS) {
    const latest = host.store.getLatestCommittedChapterNumber();
    const nextCh = latest + 1;
    const activeIdx = host.memory.getActiveIndex(latest);

    if (activeIdx.needsNextVolumeGenesis) {
      const vols = host.memory.getVolumePlans();
      const completedVol = vols[vols.length - 1];
      if (!completedVol) throw new Error("找不到已完成卷");
      finalizeVolumeAndRetireLocalCast(completedVol);

      const vStart = Date.now();
      const existingInterVolBp = host.blueprint.getActiveRun();
      let balanceSheet = { longArcVaultToAwaken: [], deceasedEntityIds: [] };
      let run;
      if (
        existingInterVolBp &&
        existingInterVolBp.mode === "inter_volume_genesis" &&
        existingInterVolBp.stage === "DRY_RUNNING_OUTLINE" &&
        existingInterVolBp.crystallizedDraft &&
        existingInterVolBp.slotGateReport?.passed
      ) {
        log(
          `[Ch.${nextCh}] 检测到已完成展开与槽位门禁的跨卷断点 (${existingInterVolBp.runId}, stage=${existingInterVolBp.stage})，直接从 DRY_RUNNING_OUTLINE 续跑...`,
        );
        run = await host.blueprint.resumeFromDryRun(existingInterVolBp.runId);
      } else {
        if (
          existingInterVolBp &&
          existingInterVolBp.mode === "inter_volume_genesis"
        ) {
          log(
            `[Ch.${nextCh}] 清理上次未完成槽位门禁的跨卷残留 (${existingInterVolBp.runId}, stage=${existingInterVolBp.stage})，重新执行跨卷立项...`,
          );
          host.blueprint.abortRun(existingInterVolBp.runId);
        }
        log(
          `[Ch.${nextCh}] 触发分形跨卷立项：规划第 ${completedVol.volumeNumber + 1} 卷...`,
        );
        const res = await host.blueprint.startNextVolumeGenesis({
          completedVolumeNumber: completedVol.volumeNumber,
          authorNextVolumeDirection: `开启第 ${completedVol.volumeNumber + 1} 卷（约 40~45 章）：严格紧扣 BookRoadmap 对应阶段的全新异质世界（入界 3~5 章 + 30~36 章深度本土搜打撤 + 卷尾 5~7 章回残响港结算；建档 6~8 名贴合当地时代与命名文化的本土群像/反派并填实 gender，舞台标注 zoneGroup="world_v${completedVol.volumeNumber + 1}" 区分外层 "hub"）；若已进入终局卷则收束外层残响港总清算；全程至少唤醒/呼应 1 条跨卷长线伏笔。`,
          interactionMode: "autopilot_test",
          blueprintDepth: "light",
          creativeLiberty: "expansive",
        });
        balanceSheet = res.balanceSheet;
        run = res.run;
      }
      const vDur = Date.now() - vStart;
      if (run.stage !== "COMMITTED") {
        throw new Error(
          `第 ${completedVol.volumeNumber + 1} 卷跨卷立项失败：stage=${run.stage}, err=${run.lastError}`,
        );
      }
      const newVol = host.memory
        .getVolumePlans()
        .find((v) => v.volumeNumber === completedVol.volumeNumber + 1);
      log(
        `第 ${newVol?.volumeNumber} 卷《${newVol?.title}》[${newVol?.chapterRange?.join("..")}] 立项落库 (${(vDur / 1000).toFixed(1)}s) | 唤醒伏笔=${balanceSheet.longArcVaultToAwaken.length} | 亡者黑名单=${balanceSheet.deceasedEntityIds.length}`,
      );
      telemetry.volumesPlanned.push({
        volumeNumber: newVol?.volumeNumber,
        title: newVol?.title,
        range: newVol?.chapterRange,
        durationMs: vDur,
        awakenedVaultCandidates: balanceSheet.longArcVaultToAwaken.length,
      });
      continue;
    }

    if (activeIdx.needsArcPlanning) {
      const snap = host.contextCompiler.compilePlanningCanonSnapshot(
        latest,
        activeIdx.currentVolume,
      );
      telemetry.planningSnapshotTokens.push({
        chapter: nextCh,
        volume: activeIdx.currentVolume,
        tokens: snap.tokenEstimate,
        activeEntities: snap.activeEntities.length,
        activeForeshadowing: snap.activeForeshadowing.length,
      });

      const aStart = Date.now();
      const existingArcBp = host.blueprint.getActiveRun();
      let arcRun;
      if (
        existingArcBp &&
        existingArcBp.mode === "arc_planning" &&
        existingArcBp.crystallizedDraft &&
        existingArcBp.slotGateReport?.passed
      ) {
        log(
          `[Ch.${nextCh}] 检测到已完成幕规划的滚幕断点 (${existingArcBp.runId}, stage=${existingArcBp.stage})，直接从 DRY_RUNNING_OUTLINE 续跑...`,
        );
        arcRun = await host.blueprint.resumeFromDryRun(existingArcBp.runId);
      } else {
        if (existingArcBp && existingArcBp.mode === "arc_planning") {
          host.blueprint.abortRun(existingArcBp.runId);
        }
        log(
          `[Ch.${nextCh}] 触发卷内滚幕 (ArcPlanner, Vol ${activeIdx.currentVolume}, snapshot=${snap.tokenEstimate} tokens)...`,
        );
        arcRun = await host.blueprint.planNextArcInVolume({
          volumeNumber: activeIdx.currentVolume,
          authorHint:
            "延续当前卷小世界的深度展开（充分调度本卷本土群像与反围剿线；若已临近本卷收官幕则安排极限撤离并回残响港结算、推进外层主线与长线伏笔），期间主角未完成撤离前不得无故瞬移回残响港。",
          triggerSource: "arc_boundary",
        });
      }
      const aDur = Date.now() - aStart;
      const newArc = arcRun.crystallizedDraft?.arcPlans?.[0];
      log(
        `新幕 ${newArc?.arcId}《${newArc?.title}》[${newArc?.chapterRange?.join("..")}] 通过门禁落库 (${(aDur / 1000).toFixed(1)}s, dryRunAttempts=${arcRun.dryRunReport?.attempts})`,
      );
      telemetry.arcsPlanned.push({
        arcId: newArc?.arcId,
        volume: newArc?.volumeNumber,
        title: newArc?.title,
        range: newArc?.chapterRange,
        durationMs: aDur,
        dryRunAttempts: arcRun.dryRunReport?.attempts ?? 1,
      });
      continue;
    }

    // Card should already exist from genesis / inter_volume_genesis / arc_planning
    const card = host.store.getOutlineChapterCard(nextCh);
    if (!card) {
      throw new Error(
        `第 ${nextCh} 章缺失预演章卡且未触发滚幕/换卷（vol=${activeIdx.currentVolume}, arc=${activeIdx.currentArcId}）`,
      );
    }

    commitSimulatedChapterFromCard(card, activeIdx.currentVolume);

    // If we just reached the end of an arc, run deterministic reconciliation + ArcSummary
    const matchedArc = host.store
      .getArcPlans(activeIdx.currentVolume)
      .find((a) => a.arcId === card.arcId);
    if (matchedArc && nextCh === matchedArc.chapterRange[1]) {
      finalizeArcSummaryAndReconciliation(matchedArc, card);
    }
  }

  // Final full-book audit of all 300 planned chapter cards!
  const allVolumes = host.memory.getVolumePlans();
  const allArcs = host.memory.getArcPlans();
  const allCards = host.store.getOutlineChapterCards();
  const registry = host.memory.getOutlineRegistry();
  const reconciliations = host.memory.getArcReconciliations();
  const roadmap = host.memory.getBookRoadmap();
  const entities = host.store.listEntities();
  const deceasedIds = new Set(
    entities.filter((e) => e.lifecycle === "deceased").map((e) => e.id),
  );

  // Check exact coverage 1..300
  const cardNums = new Set(allCards.map((c) => c.chapterNumber));
  const missingChapters = [];
  for (let ch = 1; ch <= TARGET_CHAPTERS; ch++) {
    if (!cardNums.has(ch)) missingChapters.push(ch);
  }

  // Check monotonic time & deceased safety & arc sorting
  let timeRegressions = 0;
  let deceasedAppearances = 0;
  let prevDay = 0;
  for (const c of allCards) {
    if (c.povConfig?.povMode !== "parallel_cutaway" && c.targetStoryTime?.day < prevDay) {
      timeRegressions += 1;
    }
    if (c.targetStoryTime?.day > prevDay) {
      prevDay = c.targetStoryTime.day;
    }
    for (const pid of c.participantIds ?? []) {
      if (deceasedIds.has(pid)) deceasedAppearances += 1;
    }
  }

  // Check arc ordering monotonicity
  let arcOrderBroken = 0;
  for (let i = 1; i < allArcs.length; i++) {
    if (allArcs[i].chapterRange[0] <= allArcs[i - 1].chapterRange[0]) {
      arcOrderBroken += 1;
    }
  }

  const totalDurationMs = Date.now() - t0;
  const persistentLlmUsage = host.store.getLlmUsageSummary();
  const allFacts = host.store.listTemporalFacts();
  const allForeshadowing = host.store.listForeshadowing();
  const summary = {
    finishedAt: new Date().toISOString(),
    totalDurationSec: Number((totalDurationMs / 1000).toFixed(1)),
    targetChapters: TARGET_CHAPTERS,
    plannedCardsCount: allCards.length,
    missingChaptersCount: missingChapters.length,
    missingChaptersSample: missingChapters.slice(0, 10),
    volumesCount: allVolumes.length,
    arcsCount: allArcs.length,
    arcOrderBroken,
    roadmapPhasesCount: roadmap?.phases?.length ?? 0,
    totalStoryDaysCovered: prevDay,
    timeRegressions,
    deceasedAppearances,
    totalEntities: entities.length,
    activeEntitiesAtEnd: entities.filter((e) => e.lifecycle === "active").length,
    dormantEntitiesAtEnd: entities.filter((e) => e.lifecycle === "dormant").length,
    deceasedEntitiesAtEnd: entities.filter((e) => e.lifecycle === "deceased").length,
    temporalFactsCount: allFacts.length,
    foreshadowingStats: {
      total: allForeshadowing.length,
      open: allForeshadowing.filter((f) => f.status === "open").length,
      hinted: allForeshadowing.filter((f) => f.status === "hinted").length,
      paidOff: allForeshadowing.filter((f) => f.status === "paid_off").length,
    },
    outlineRegistryStats: registry
      ? {
          deltaSeq: registry.counters.deltaSeq,
          arcOrderSeq: registry.counters.arcOrderSeq,
          revealTopics: registry.revealTopics.length,
          setpieces: registry.setpieces.length,
        }
      : null,
    reconciliationsCount: reconciliations.length,
    planningSnapshotTokenCurve: telemetry.planningSnapshotTokens,
    tokenStats,
    persistentLlmUsage,
    volumes: allVolumes.map((v) => ({
      volumeNumber: v.volumeNumber,
      title: v.title,
      range: v.chapterRange,
      timeBudget: v.timeSpanBudget,
      actualEndDay: v.actualEndDay,
      plannedExpectedEndDay: v.plannedExpectedEndDay,
      archetypePlan: v.archetypePlan,
      coreConflict: v.coreConflict,
    })),
    arcs: allArcs.map((a) => ({
      arcId: a.arcId,
      arcOrder: a.arcOrder,
      volumeNumber: a.volumeNumber,
      title: a.title,
      range: a.chapterRange,
      deltas: a.requiredDeltas?.length ?? 0,
      timeBudget: a.timeSpanBudget
        ? `Day ${a.timeSpanBudget.expectedStartDay}..${a.timeSpanBudget.expectedEndDay}`
        : "-",
      reconciliation: a.reconciliationStatus ?? "pending",
    })),
  };

  const jsonPath = resolve(BENCH_DIR, "t05-300ch-outline-report.json");
  writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  const mdLines = [
    `# T-05《搜打撤·高速多世界快穿》300 章分形大纲压测报告`,
    ``,
    `- **测试模型**：\`${telemetry.model}\`（纯规划零正文）`,
    `- **本次进程耗时/调用**：${summary.totalDurationSec}s | ${tokenStats.totalCalls} 次 | ${tokenStats.totalTokens.toLocaleString()} tokens`,
    `- **全书累计 SQLite 成本账本**：${(persistentLlmUsage.totalDurationMs / 1000).toFixed(1)}s | ${persistentLlmUsage.totalCalls} 次 | ${persistentLlmUsage.totalTokens.toLocaleString()} tokens（input=${persistentLlmUsage.inputTokens.toLocaleString()}, output=${persistentLlmUsage.outputTokens.toLocaleString()}）`,
    `- **覆盖完整性**：${summary.plannedCardsCount} / ${TARGET_CHAPTERS} 章（缺失 ${summary.missingChaptersCount} 章）`,
    `- **分形层级**：${summary.roadmapPhasesCount} 阶段灯塔 → ${summary.volumesCount} 卷 → ${summary.arcsCount} 幕（幕序错乱=${summary.arcOrderBroken}）`,
    `- **一致性硬指标**：时间倒退=${summary.timeRegressions} | 亡者复活=${summary.deceasedAppearances} | 总跨度=Day ${summary.totalStoryDaysCovered} | 时序事实=${summary.temporalFactsCount} 条`,
    `- **实体与伏笔隔离**：总实体 ${summary.totalEntities}（末章活跃 ${summary.activeEntitiesAtEnd} / 历史休眠 ${summary.dormantEntitiesAtEnd} / 已亡 ${summary.deceasedEntitiesAtEnd}）| 伏笔 ${summary.foreshadowingStats.total}（已回收 ${summary.foreshadowingStats.paidOff} / 已呼应 ${summary.foreshadowingStats.hinted} / 开放 ${summary.foreshadowingStats.open}）`,
    `- **受控注册表**：签发 Delta=${registry?.counters.deltaSeq ?? 0} | 幕序号=${registry?.counters.arcOrderSeq ?? 0} | 受控揭示=${registry?.revealTopics.length ?? 0} | 受控大场面=${registry?.setpieces.length ?? 0}`,
    ``,
    `## 一、各卷骨架`,
    ...summary.volumes.map(
      (v) =>
        `- **第 ${v.volumeNumber} 卷《${v.title}》** [Ch.${v.range[0]}..${v.range[1]}]（Day ${v.timeBudget?.expectedStartDay ?? "?"}..${v.timeBudget?.expectedEndDay ?? "?"}）：${v.coreConflict}`,
    ),
    ``,
    `## 二、各幕滚动排片与对账轨迹`,
    ...summary.arcs.map(
      (a) =>
        `- \`${a.arcId}\` (Vol ${a.volumeNumber}) **《${a.title}》** [Ch.${a.range[0]}..${a.range[1]}] | ${a.timeBudget} | Deltas=${a.deltas} | 对账=\`${a.reconciliation}\``,
    ),
    ``,
    `## 三、PlanningCanonSnapshot Token 定长曲线`,
    ...telemetry.planningSnapshotTokens.map(
      (p) =>
        `- Ch.${p.chapter} (Vol ${p.volume}): **${p.tokens} tokens** (活跃实体=${p.activeEntities}, 活跃伏笔=${p.activeForeshadowing})`,
    ),
    ``,
  ];
  const mdPath = resolve(BENCH_DIR, "t05-300ch-outline-report.md");
  writeFileSync(mdPath, mdLines.join("\n"), "utf8");

  log(`压测完成！报告已写入：\n  - ${jsonPath}\n  - ${mdPath}`);
  log(
    `核心结论：${summary.plannedCardsCount}/${TARGET_CHAPTERS} 章，${summary.volumesCount} 卷 ${summary.arcsCount} 幕，时间倒退=${summary.timeRegressions}，亡者复活=${summary.deceasedAppearances}，耗时=${summary.totalDurationSec}s，Token=${tokenStats.totalTokens}`,
  );
  await host.shutdown();
}

main().catch(async (err) => {
  console.error("BENCH_FAILED:", err);
  try {
    await host.shutdown();
  } catch {}
  process.exit(1);
});
