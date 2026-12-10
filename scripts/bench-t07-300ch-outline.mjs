import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  auditBookPlanCompletion,
  createNovelEngineHost,
  evaluateTimeBudgetDrift,
  extractVolumeMechanicTerms,
  loadOrInitNoveConfig,
  reconcileArcOutcome,
  reconcileVolumeOutcome,
  sha256Hex,
} from "../dist/index.js";

const TARGET_CHAPTERS = 300;
const executeChaptersArg = process.argv.find((arg) =>
  arg.startsWith("--execute-chapters="),
);
const EXECUTION_CHAPTERS = executeChaptersArg
  ? Math.max(1, Math.min(TARGET_CHAPTERS, Number(executeChaptersArg.split("=")[1]) || TARGET_CHAPTERS))
  : TARGET_CHAPTERS;
const runNameArg = process.argv.find((arg) => arg.startsWith("--run-name="));
const runName = runNameArg?.split("=").slice(1).join("=").trim();
if (runName && !/^[a-zA-Z0-9._-]+$/.test(runName)) {
  throw new Error("--run-name 仅允许字母、数字、点、下划线和连字符");
}
const BENCH_DIR = resolve(
  process.cwd(),
  ".nove",
  "bench-t07-300ch",
  ...(EXECUTION_CHAPTERS < TARGET_CHAPTERS
    ? [`smoke-${EXECUTION_CHAPTERS}${runName ? `-${runName}` : ""}`]
    : runName
      ? [runName]
      : []),
);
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
devConfig.project.title = "T-07：单主角传统修仙·三百章连续规划压测";
devConfig.project.targetTotalChapters = TARGET_CHAPTERS;
devConfig.workspace.dataDir = BENCH_DIR;
devConfig.workspace.sqlitePath = resolve(BENCH_DIR, "novel.sqlite");
devConfig.workspace.exportDir = resolve(BENCH_DIR, "exports");
devConfig.workspace.autoMaterializeOutbox = true;
devConfig.embedding.enabled = false; // Pure outline stress test; skip vector HTTP calls
const plannerModelArg = process.argv.find((arg) => arg.startsWith("--planner-model="));
const plannerProviderArg = process.argv.find((arg) => arg.startsWith("--planner-provider="));
if (plannerModelArg) {
  devConfig.roles.outlinePlanner.modelId = plannerModelArg.split("=").slice(1).join("=").trim();
}
if (plannerProviderArg) {
  devConfig.roles.outlinePlanner.provider = plannerProviderArg.split("=").slice(1).join("=").trim();
}
devConfig.genesis = {
  ...(devConfig.genesis ?? {
    defaultInteractionMode: "autopilot_test",
    creativeLiberty: "expansive",
    defaultTemplateId: "solo_progression_v1",
    maxChaptersPerArc: 12,
    maxConsecutiveSameStage: 2,
    sampleProseWordRange: [800, 1200],
  }),
  defaultInteractionMode: "autopilot_test",
  maxChaptersPerArc: 10,
  autoAdvanceVolume: true,
};

const T07_SEED = [
  `【T-07：单主角传统修仙｜300 章单世界连续规划基线】`,
  `总章数严格 300，故事总跨度 350 年（约 127750 天），authorProfile.targetTotalChapters=300；Roadmap 以 6~8 个阶段覆盖 1..300 章，第 1 卷约 45~50 章，后续卷由滚动跨卷立项展开。全书是同一连续世界，不换世界、不靠群像分线、不要求惊喜反转，只要求传统升级小说无规划穿帮地落地。`,
  `验收模式：authorProfile.planningSemanticPolicy={strict:true,allowHumanOverride:false}；所有结构 warning、语义 warning、审计不可用或证据缺失均禁止提交，不允许人工忽略。`,
  `人物结构：唯一男主角“陆昭”（male，唯一持续 POV 与行动主线）+ 两位女主角“苏晚晴”“叶青棠”（female，均有独立目标与连续成长，但不是并列主角）；全书约 30 名重要配角按地域和阶段轮换，其他不重要配角只作生活生态。明确持续反派“裴寂”，目标、资源、知识边界与备选计划必须长期自洽，禁止降智、越权知情或为主角升级故意放水。`,
  `严格成长：在 FacetRegistry 注册 character 级 cultivation_rank ordered_enum，九个大境界依次为 练气、筑基、金丹、元婴、化神、炼虚、合体、大乘、渡劫，每个大境界细分 初期、中期、后期、圆满，共 36 个有序值。陆昭从“练气初期”出发，最终必须到“渡劫圆满”；maxStepJump=1、minChaptersPerStep=4、requireCausalEvent=true，每卷用 facetCaps 锁定上限，禁止跳级、无因回退或终局新增境界。`,
  `有限论道：仅 8 次大境界突破使用论道，小层次提升不靠论道顿悟。开书时在 authorProfile.keyEventPolicies 分别登记 discourse_foundation、discourse_core、discourse_nascent_soul、discourse_spirit、discourse_void、discourse_body、discourse_mahayana、discourse_tribulation，各 maxOccurrences=1、requiredConflictTypes=["规则博弈","多方谈判","信息差反转"]、requiredSceneFunctions=["cognitive_challenge","evidence_driven_reframe","breakthrough_caused_by_new_understanding"]，并给每次事件配置合理不重叠的章窗与 requiredDeltaTarget：dimension=facet、facetKey=cultivation_rank、subjectId=陆昭实体ID，toState 依次为 筑基初期、金丹初期、元婴初期、化神初期、炼虚初期、合体初期、大乘初期、渡劫初期。章卡必须以 keyEventKey 引用对应事件，且同章 plannedDeltas 必须兑现目标突破并绑定对应里程碑；不得额外安排论道。`,
  `地图扩张：小镇 → 县域 → 宗门与地域势力 → 大陆核心 → 秘境和隐蔽世家 → 终局区域。stageCatalog 必须按书级剧情建立 discoveryPredicates 和 connections：开局已经知道的普通小镇、药铺、道路等舞台一律不要设置 discoveryPredicates；只有真正隐秘/受限地点才用结构化陆昭 knows 谓词锁定（subjectId=陆昭实体ID、predicate="knows"、objectEntityId=地点ID、op="exists"、label 完整），禁止写自然语言字符串。connections 按实际道路双向登记并注明 minTravelMinutes；先发现后使用，严禁瞬移、未解锁秘境/隐世家族突然救场。地图和旅程必须与 350 年、各境界寿命、伤势和配角衰老一致。`,
  `里程碑血缘：Roadmap/Volume milestoneDeltas 必须覆盖各大境界与最终“渡劫圆满”，滚幕 Delta 用 fulfillsMilestoneIds 绑定父里程碑。两位女主、重要配角、反派计划和核心伏笔均需连续收束；每幕结束独立复核裴寂当时知道什么、有哪些合理行动、为何实际选择没有降智。`,
].join("\n");

const host = createNovelEngineHost({ config: devConfig });

const tokenStats = {
  totalCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  byRole: {},
};

host.roleRunner.invoker.onUsage(({ role, modelId, usage, durationMs }) => {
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
  log(
    `[LLM] ${role} 完成：${(durationMs / 1000).toFixed(1)}s | input=${usage.input} output=${usage.output} total=${usage.totalTokens} | ${modelId}`,
  );
});

let schemaFailureSeq = 0;
host.roleRunner.invoker.onSchemaFailure((event) => {
  schemaFailureSeq += 1;
  const failDir = resolve(BENCH_DIR, "schema-failures");
  mkdirSync(failDir, { recursive: true });
  const filePath = resolve(
    failDir,
    `${String(schemaFailureSeq).padStart(3, "0")}_${event.role}_attempt${event.attempt}.json`,
  );
  writeFileSync(filePath, JSON.stringify(event, null, 2), "utf8");
  log(
    `[SCHEMA-FAIL #${schemaFailureSeq}] ${event.role} attempt ${event.attempt}/${event.maxAttempts} -> ${filePath} | ${event.errorMessage.slice(0, 180)}`,
  );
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

function assertSemanticRunAccepted(run, label) {
  if ((run.dryRunCards?.length ?? 0) === 0) return;
  const cardsHash = sha256Hex(JSON.stringify(run.dryRunCards));
  if (!run.semanticAudit?.passed || run.semanticAudit.cardsHash !== cardsHash) {
    throw new Error(
      `${label} 未通过提交前语义验收：stage=${run.stage}，issues=${run.semanticAudit?.issues?.length ?? "missing"}`,
    );
  }
}

function getAcceptedProjection() {
  const existing = host.store.getOutlineProjectionState();
  const canonicalFacts = host.store.listTemporalFacts({
    includeHistorical: true,
    source: "canon",
  });
  const facts = new Map(canonicalFacts.map((fact) => [fact.id, fact]));
  for (const fact of existing?.facts ?? []) facts.set(fact.id, fact);
  const foreshadowingById = Object.fromEntries(
    host.store.listForeshadowing({ source: "canon" }).map((record) => [record.id, record]),
  );
  Object.assign(foreshadowingById, existing?.foreshadowingById ?? {});
  return existing
    ? { ...existing, facts: Array.from(facts.values()), foreshadowingById }
    : {
        mode: "outline_projection",
        chapters: [],
        facts: Array.from(facts.values()),
        foreshadowingById,
        entityLifecycleById: {},
        updatedAtChapter: 0,
      };
}

function applyProjectionFactTransitions(facts, transitions, chapterNumber) {
  const next = structuredClone(facts);
  for (const transition of transitions) {
    for (const fact of next) {
      if (
        fact.validToChapter === null &&
        fact.subjectId === transition.subjectId &&
        fact.predicate === transition.predicate &&
        (fact.objectEntityId ?? "") === (transition.objectEntityId ?? "")
      ) {
        fact.validToChapter = chapterNumber;
      }
    }
    if (transition.action === "upsert_and_close_previous") {
      next.push({
        id: `projection_fact_${chapterNumber}_${next.length}`,
        subjectId: transition.subjectId,
        predicate: transition.predicate,
        ...(transition.objectEntityId ? { objectEntityId: transition.objectEntityId } : {}),
        value: transition.value ?? "",
        validFromChapter: chapterNumber,
        validToChapter: null,
        provenance: {
          sourceChapter: chapterNumber,
          evidenceQuote: transition.evidenceQuote,
        },
      });
    }
  }
  return next;
}

/**
 * Accepts a validated chapter card into the outline-only projection, never into prose Canon.
 */
function projectChapterFromCard(card, volumeNumber) {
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

  const projectedDeltas = (card.plannedDeltas ?? []).map((d) => ({
    basis: "outline_projection",
    plannedDeltaId: d.id,
    dimension: d.dimension,
    ...(d.facetKey ? { facetKey: d.facetKey } : {}),
    ...(d.trackKey ? { trackKey: d.trackKey } : {}),
    subjectId: d.subjectId,
    ...(d.objectId ? { objectId: d.objectId } : {}),
    fromState: d.fromState,
    toState: d.toState,
    ...(d.fromStateKey ? { fromStateKey: d.fromStateKey } : {}),
    ...(d.toStateKey ? { toStateKey: d.toStateKey } : {}),
    irreversibility: d.irreversibility,
    ...(d.fulfillsMilestoneIds?.length
      ? { fulfillsMilestoneIds: d.fulfillsMilestoneIds }
      : {}),
    evidenceQuote: `[规划投影 Ch.${chNum}] ${d.costOrTrigger}`,
  }));

  // Materialize lightweight Canon factTransitions & lifecycleUpdates so temporal_facts, deceasedEntityIds & exitPredicates are genuinely exercised
  const entitiesById = new Map(host.store.listEntities().map((e) => [e.id, e]));
  const factTransitions = [];
  const lifecycleUpdates = [];
  for (const d of projectedDeltas) {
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
        ...(d.objectId ? { objectEntityId: d.objectId } : {}),
        value: d.trackKey
          ? { trackKey: d.trackKey, stage: d.toStateKey, label: d.toState }
          : d.toState,
        evidenceQuote: d.evidenceQuote,
      });
      if (d.facetKey) {
        factTransitions.push({
          action: "upsert_and_close_previous",
          subjectId: d.subjectId,
          predicate: `custom_facet:${d.facetKey}`,
          ...(d.objectId ? { objectEntityId: d.objectId } : {}),
          value: d.toStateKey ?? d.toState,
          evidenceQuote: d.evidenceQuote,
        });
      }
    } else if (d.dimension === "relationship" && d.facetKey) {
      factTransitions.push({
        action: "upsert_and_close_previous",
        subjectId: d.subjectId,
        predicate: `custom_facet:${d.facetKey}`,
        ...(d.objectId ? { objectEntityId: d.objectId } : {}),
        value: d.toStateKey ?? d.toState,
        evidenceQuote: d.evidenceQuote,
      });
    } else if (d.dimension === "vitality") {
      const isFatal = d.toState === "dead" || d.toState === "eliminated";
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

  const runId = `projection_ch_${chNum}_${now}`;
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
  const timelineEvents = (card.planningEvents?.length
    ? card.planningEvents
    : [
        {
          eventKey: `chapter_summary_${chNum}`,
          actorIds: card.participantIds ?? [],
          summary: card.summary,
          stageId: card.stageId,
          presentation: "onscreen",
          shockType: card.shockType,
        },
      ]
  ).map((event) => ({
    id: `projection_event_${chNum}_${event.eventKey}`,
    chapter: chNum,
    storyTime: card.targetStoryTime,
    summary: event.summary,
    participantIds: event.actorIds,
    locationId: event.stageId ?? card.stageId,
    causalParentIds: (event.sourceEventKeys ?? []).map(
      (key) => `projection_event_${chNum}_${key}`,
    ),
    weight:
      (event.shockType && event.shockType !== "none") ||
      (card.emotionTarget?.intensity ?? 0) >= 4
        ? 3
        : 2,
    ...(event.shockType ? { shockType: event.shockType } : {}),
  }));
  const digest = {
    chapterNumber: chNum,
    volumeNumber,
    arcId: card.arcId,
    title,
    oneLineHook: card.hookType ?? card.workingTitle,
    sceneBreakdown: [card.summary],
    resolvedProblems: (card.plannedDeltas ?? [])
      .slice(0, 2)
      .map((d) => `${d.subjectId}:${d.fromState}->${d.toState}`),
    relationshipShift: card.emotionTarget?.readerPayoff,
    foreshadowingTouchedIds: [],
    tropeTags: card.signatureActionTags ?? [],
    ...(card.setpieceKey ? { setpieceKey: card.setpieceKey } : {}),
    openingPattern: card.openingMode ?? "mid_action",
    endingHookType: card.endingMode ?? card.hookType ?? "quiet_cut",
    tokenEstimate: Math.ceil(stubContent.length / 2),
  };

  host.store.withTransaction(() => {
    const projection = getAcceptedProjection();
    projection.facts = applyProjectionFactTransitions(
      projection.facts,
      factTransitions,
      chNum,
    );
    for (const update of lifecycleUpdates) {
      projection.entityLifecycleById[update.entityId] = update.lifecycle;
    }
    for (const update of foreshadowingUpdates) {
      const record = projection.foreshadowingById[update.foreshadowingId];
      if (!record) continue;
      const statusAfter = update.action === "pay_off" ? "paid_off" : "hinted";
      record.status = statusAfter;
      if (update.revealStageAfter) record.revealStage = update.revealStageAfter;
      record.updates = [
        ...(record.updates ?? []),
        {
          chapter: chNum,
          note: update.note,
          evidenceQuote: update.evidenceQuote,
          statusAfter,
          ...(update.revealStageAfter
            ? { revealStageAfter: update.revealStageAfter }
            : {}),
        },
      ];
      projection.foreshadowingById[record.id] = record;
    }
    projection.chapters = projection.chapters.filter(
      (record) => record.chapter.chapterNumber !== chNum,
    );
    projection.chapters.push({
      runId,
      chapter: chapterRecord,
      digest,
      projectedDeltas,
      timelineEvents,
      createdAt: now,
    });
    projection.chapters.sort(
      (left, right) => left.chapter.chapterNumber - right.chapter.chapterNumber,
    );
    projection.updatedAtChapter = chNum;
    host.store.saveOutlineProjectionState(projection);
  });
}

function finalizeArcSummaryAndReconciliation(arc, lastCard) {
  const projectedDeltasInArc = [];
  for (let ch = arc.chapterRange[0]; ch <= arc.chapterRange[1]; ch++) {
    const projected = getAcceptedProjection().chapters.find(
      (record) => record.chapter.chapterNumber === ch,
    );
    projectedDeltasInArc.push(...(projected?.projectedDeltas ?? []));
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
  const rec = {
    ...reconcileArcOutcome({
      arc,
      projectedDeltasInArc,
      activeEntities: host.store.listEntities(),
      activeFacts: host.store.listTemporalFacts({ atChapter: arc.chapterRange[1] }),
      facetRegistry: host.store.getFacetRegistry(),
      latestStoryTime: lastCard?.targetStoryTime,
      timeBudgetHardDrift: timeDrift.severity === "hard_drift",
      reconciledAtChapter: arc.chapterRange[1],
    }),
    evidenceBasis: "projected",
  };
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
      majorStateShifts: projectedDeltasInArc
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

function finalizeVolumeAndReconcile(volPlan) {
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

  const projectedDeltasInVolume = [];
  for (let ch = volPlan.chapterRange[0]; ch <= volPlan.chapterRange[1]; ch++) {
    const projected = getAcceptedProjection().chapters.find(
      (record) => record.chapter.chapterNumber === ch,
    );
    projectedDeltasInVolume.push(...(projected?.projectedDeltas ?? []));
  }
  const lastVolStoryTime =
    lastVolChapter?.storyTime ?? volCards[volCards.length - 1]?.targetStoryTime;
  const lastArc = volArcs[volArcs.length - 1];
  const timeDrift = evaluateTimeBudgetDrift({
    currentChapter: volPlan.chapterRange[1],
    storyTime: lastVolStoryTime,
    timeHorizon: host.memory.getAuthorProfile()?.timeHorizon,
    volumePlan: volPlan,
    arcPlan: lastArc,
    isArcBoundary: true,
  });
  const volumeReport = {
    ...reconcileVolumeOutcome({
      volume: volPlan,
      arcs: volArcs,
      projectedDeltasInVolume,
      activeEntities: allEntities,
      activeFacts: host.store.listTemporalFacts({ atChapter: volPlan.chapterRange[1] }),
      facetRegistry: host.store.getFacetRegistry(),
      latestStoryTime: lastVolStoryTime,
      timeBudgetHardDrift: timeDrift.severity === "hard_drift",
      reconciledAtChapter: volPlan.chapterRange[1],
    }),
    evidenceBasis: "projected",
  };
  host.store.upsertVolumeReconciliation(volumeReport);
  log(
    `[Volume ${volNum} 对账] status=${volumeReport.status} | missedDeltas=${volumeReport.missedDeltaIds.length} | missedMilestones=${volumeReport.missedMilestoneIds.length}`,
  );

  // Extract data-driven high-frequency mechanic terms from this volume's cards (open blacklist)
  const extractedTerms = extractVolumeMechanicTerms(volCards, {
    excludeNames: entityNames,
    maxTerms: 12,
  });

  const toDormant = [];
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
  log(`启动 T-07 300 章纯规划压测（模型：${telemetry.model}，无 Skill）`);

  // Step 1: Genesis (auto-resume from DRY_RUNNING_OUTLINE checkpoint if available!)
  if (!host.store.hasCommittedGenesis()) {
    const gStart = Date.now();
    const existingActiveBp = host.blueprint.getActiveRun();
    let bpRun;
    if (
      existingActiveBp &&
      existingActiveBp.mode === "genesis" &&
      existingActiveBp.crystallizedDraft &&
      (existingActiveBp.slotGateReport?.passed ||
        existingActiveBp.stage === "SLOT_GATING")
    ) {
      log(
        `Step 1: 检测到开书断点 (${existingActiveBp.runId}, stage=${existingActiveBp.stage})，先规范化并重验槽位，再从 DRY_RUNNING_OUTLINE 续跑...`,
      );
      bpRun = await host.blueprint.resumeFromDryRun(existingActiveBp.runId);
    } else {
      log("Step 1: 执行开书立项 (genesis, autopilot_test, blueprintDepth=light, solo_progression_v1, no skill)...");
      bpRun = await host.blueprint.startRun({
        mode: "genesis",
        triggerSource: "author",
        initialInput: T07_SEED,
        interactionMode: "autopilot_test",
        blueprintDepth: "light",
        creativeLiberty: "conservative",
        templateId: "solo_progression_v1",
        skillIds: [],
      });
    }
    telemetry.genesisDurationMs = Date.now() - gStart;
    if (bpRun.stage !== "COMMITTED") {
      throw new Error(`开书立项未提交，当前 stage=${bpRun.stage}, err=${bpRun.lastError}`);
    }
    assertSemanticRunAccepted(bpRun, "开书立项");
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
  const retriedVolumeReconciliations = new Set();
  while (host.store.getLatestCommittedChapterNumber() < EXECUTION_CHAPTERS) {
    const latest = host.store.getLatestCommittedChapterNumber();
    const nextCh = latest + 1;
    const activeIdx = host.memory.getActiveIndex(latest);

    if (activeIdx.needsVolumeReconciliation) {
      const vols = host.memory.getVolumePlans();
      const completedVol = vols[vols.length - 1];
      if (!completedVol) throw new Error("找不到已完成卷");
      const existingReport = host.store
        .getVolumeReconciliations()
        .find((r) => r.volumeNumber === completedVol.volumeNumber);
      if (
        !existingReport ||
        (existingReport.status !== "reconciled" &&
          !retriedVolumeReconciliations.has(completedVol.volumeNumber))
      ) {
        retriedVolumeReconciliations.add(completedVol.volumeNumber);
        finalizeVolumeAndReconcile(completedVol);
        continue;
      }
      throw new Error(
        `第 ${completedVol.volumeNumber} 卷卷级对账未通过（status=${existingReport.status}, missedDeltas=${existingReport.missedDeltaIds.length}, missedMilestones=${existingReport.missedMilestoneIds.length}），禁止换卷`,
      );
    }

    if (activeIdx.needsNextVolumeGenesis) {
      const vols = host.memory.getVolumePlans();
      const completedVol = vols[vols.length - 1];
      if (!completedVol) throw new Error("找不到已完成卷");
      if (
        !host.store
          .getVolumeReconciliations()
          .some((r) => r.volumeNumber === completedVol.volumeNumber)
      ) {
        finalizeVolumeAndReconcile(completedVol);
      }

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
          authorNextVolumeDirection: `开启第 ${completedVol.volumeNumber + 1} 卷（约 40~45 章）：严格紧扣 BookRoadmap 对应阶段，在同一连续大陆扩展下一层地图与势力；陆昭保持唯一主视角，苏晚晴、叶青棠和裴寂的状态必须连续，重要配角按地域自然轮换。逐卷核对 cultivation_rank 卷级上限、36 档成长链、8 次论道事件章窗、地图发现谓词与可达连接；不得新增境界、额外论道、未解锁舞台或临时机械降神。终局卷必须兑现渡劫圆满和反派长期计划，不留核心里程碑欠账。`,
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
      assertSemanticRunAccepted(run, `第 ${completedVol.volumeNumber + 1} 卷跨卷立项`);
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
      const activeArcBp = host.blueprint.getActiveRun();
      const existingArcBp =
        activeArcBp?.mode === "arc_planning"
          ? activeArcBp
          : host.blueprint
              .listRuns()
              .filter(
                (run) =>
                  run.mode === "arc_planning" &&
                  run.stage === "ABORTED" &&
                  run.crystallizedDraft &&
                  run.slotGateReport?.passed,
              )
              .sort((a, b) => a.createdAt - b.createdAt)
              .at(-1);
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
            "延续同一连续世界的成长与地图扩张：陆昭始终为唯一主焦点，逐幕推进本卷里程碑和裴寂的有效反制；严格检查成长间隔、卷级上限、论道 keyEventKey、地点发现与旅程时间。临近卷末必须兑现本卷 exitPredicates 和 milestoneDeltas，不得把核心 Delta 留到下一卷。",
          triggerSource: "arc_boundary",
        });
      }
      if (arcRun.stage !== "COMMITTED") {
        throw new Error(
          `第 ${nextCh} 章滚幕未提交：stage=${arcRun.stage}，semanticIssues=${arcRun.semanticAudit?.issues?.length ?? "missing"}`,
        );
      }
      assertSemanticRunAccepted(arcRun, `第 ${nextCh} 章滚幕`);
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

    projectChapterFromCard(card, activeIdx.currentVolume);

    // If we just reached the end of an arc, run deterministic reconciliation + ArcSummary
    const matchedArc = host.store
      .getArcPlans(activeIdx.currentVolume)
      .find((a) => a.arcId === card.arcId);
    if (matchedArc && nextCh === matchedArc.chapterRange[1]) {
      finalizeArcSummaryAndReconciliation(matchedArc, card);
    }
    const matchedVol = host.memory
      .getVolumePlans()
      .find((v) => v.volumeNumber === activeIdx.currentVolume);
    if (matchedVol && nextCh === matchedVol.chapterRange[1]) {
      finalizeVolumeAndReconcile(matchedVol);
    }
  }

  const finalVolume = host.memory.getVolumePlans().at(-1);
  if (finalVolume && EXECUTION_CHAPTERS === TARGET_CHAPTERS) {
    finalizeVolumeAndReconcile(finalVolume);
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
  for (let ch = 1; ch <= EXECUTION_CHAPTERS; ch++) {
    if (!cardNums.has(ch)) missingChapters.push(ch);
  }

  const deathChapterById = new Map();
  for (const fact of host.store.listTemporalFacts({
    predicate: "exists_status",
    includeHistorical: true,
  })) {
    if (fact.value === "dead" || fact.value === "eliminated") {
      const previous = deathChapterById.get(fact.subjectId) ?? Number.POSITIVE_INFINITY;
      deathChapterById.set(fact.subjectId, Math.min(previous, fact.validFromChapter));
    }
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
      const deathChapter = deathChapterById.get(pid);
      if (deceasedIds.has(pid) && deathChapter !== undefined && c.chapterNumber > deathChapter) {
        deceasedAppearances += 1;
      }
    }
  }

  // Check arc ordering monotonicity
  let arcOrderBroken = 0;
  for (let i = 1; i < allArcs.length; i++) {
    if (allArcs[i].chapterRange[0] <= allArcs[i - 1].chapterRange[0]) {
      arcOrderBroken += 1;
    }
  }

  const authorProfile = host.memory.getAuthorProfile();
  const bookAudit = auditBookPlanCompletion({
    targetChapters: EXECUTION_CHAPTERS,
    ...(EXECUTION_CHAPTERS === TARGET_CHAPTERS
      ? {
          roadmap,
          volumes: allVolumes,
          keyEventPolicies: authorProfile?.keyEventPolicies,
          volumeReconciliations: host.store.getVolumeReconciliations(),
          activeEntities: entities,
          getFactsAtChapter: (chapter) =>
            host.store.listTemporalFacts({ atChapter: chapter }),
        }
      : { volumes: [] }),
    cards: allCards.filter((card) => card.chapterNumber <= EXECUTION_CHAPTERS),
  });
  const acceptedRuns = host.blueprint
    .listRuns()
    .filter((run) => run.stage === "COMMITTED" && run.semanticAudit);
  const semanticAudits = acceptedRuns.map((run) => ({
    arcId: run.crystallizedDraft?.arcPlans?.[0]?.arcId ?? run.dryRunCards?.[0]?.arcId,
    runId: run.runId,
    ...run.semanticAudit,
  }));
  const acceptedChapters = new Set(
    acceptedRuns.flatMap((run) =>
      run.semanticAudit?.passed
        ? (run.dryRunCards ?? []).map((card) => card.chapterNumber)
        : [],
    ),
  );
  const uncoveredCards = allCards.filter(
    (card) => card.chapterNumber <= EXECUTION_CHAPTERS && !acceptedChapters.has(card.chapterNumber),
  );
  if (uncoveredCards.length > 0) {
    semanticAudits.push({
      arcId: "coverage",
      status: "needs_human",
      passed: false,
      reviewedChapterCount: uncoveredCards.length,
      issues: uncoveredCards.map((card) => ({
        chapterNumber: card.chapterNumber,
        category: "state_continuity",
        severity: "blocker",
        message: "章卡缺少已提交且通过的语义审计",
        evidence: `Ch.${card.chapterNumber} 未出现在任何 accepted semanticAudit 中`,
        path: "semanticCoverage",
      })),
      summary: `缺少 ${uncoveredCards.length} 张已验收章卡`,
    });
  }
  const semanticBlockerCount = semanticAudits.reduce(
    (count, audit) =>
      count + audit.issues.filter((issue) => issue.severity === "blocker").length,
    0,
  );
  const semanticWarningCount = semanticAudits.reduce(
    (count, audit) =>
      count + audit.issues.filter((issue) => issue.severity === "warning").length,
    0,
  );
  const formalChapterCount = host.store.db
    .prepare("SELECT COUNT(*) AS count FROM chapters")
    .get().count;
  const formalChapterRunCount = host.store.db
    .prepare("SELECT COUNT(*) AS count FROM chapter_runs")
    .get().count;
  const projectionFactLeakCount = host.store.db
    .prepare("SELECT COUNT(*) AS count FROM temporal_facts WHERE evidence_quote LIKE '[规划投影%'")
    .get().count;
  const projectionChapterCount = getAcceptedProjection().chapters.length;
  const deterministicHardFailures =
    !bookAudit.passed ||
    timeRegressions > 0 ||
    deceasedAppearances > 0 ||
    arcOrderBroken > 0 ||
    formalChapterCount > 0 ||
    formalChapterRunCount > 0 ||
    projectionFactLeakCount > 0;
  const overallStatus = deterministicHardFailures
    ? "FAIL"
    : semanticBlockerCount > 0 || semanticWarningCount > 0
      ? "NEEDS_SEMANTIC_REVIEW"
      : "PASS";
  const overallPassed = overallStatus === "PASS";

  const totalDurationMs = Date.now() - t0;
  const persistentLlmUsage = host.store.getLlmUsageSummary();
  const allFacts = host.store.listTemporalFacts();
  const allForeshadowing = host.store.listForeshadowing();
  const summary = {
    overallPassed,
    projection: {
      mode: "outline_projection",
      chapterCount: projectionChapterCount,
      formalChapterCount,
      formalChapterRunCount,
      projectionFactLeakCount,
    },
    bookAudit,
    semanticBlockerCount,
    semanticWarningCount,
    semanticAudits,
    finishedAt: new Date().toISOString(),
    totalDurationSec: Number((totalDurationMs / 1000).toFixed(1)),
    targetChapters: EXECUTION_CHAPTERS,
    bookTargetChapters: TARGET_CHAPTERS,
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

  const jsonPath = resolve(BENCH_DIR, "t07-300ch-outline-report.json");
  writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  const mdLines = [
    `# T-07《单主角传统修仙》300 章连续规划压测报告`,
    ``,
    `- **总体验收**：${overallStatus} | 全书硬审计=${bookAudit.passed ? "PASS" : "FAIL"} | 语义 blocker=${semanticBlockerCount} | 语义 warning=${semanticWarningCount}`,
    `- **测试模型**：\`${telemetry.model}\`（纯规划零正文，无 Skill）`,
    `- **状态源隔离**：outline_projection=${projectionChapterCount} 章 | 正式 chapters=${formalChapterCount} | 正式 chapter_runs=${formalChapterRunCount} | projection 事实泄漏=${projectionFactLeakCount}`,
    `- **本次进程耗时/调用**：${summary.totalDurationSec}s | ${tokenStats.totalCalls} 次 | ${tokenStats.totalTokens.toLocaleString()} tokens`,
    `- **全书累计 SQLite 成本账本**：${(persistentLlmUsage.totalDurationMs / 1000).toFixed(1)}s | ${persistentLlmUsage.totalCalls} 次 | ${persistentLlmUsage.totalTokens.toLocaleString()} tokens（input=${persistentLlmUsage.inputTokens.toLocaleString()}, output=${persistentLlmUsage.outputTokens.toLocaleString()}）`,
    `- **覆盖完整性**：${summary.plannedCardsCount} / ${EXECUTION_CHAPTERS} 章（全书立项 ${TARGET_CHAPTERS} 章，缺失 ${summary.missingChaptersCount} 章）`,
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
    `## 二、全书里程碑与关键事件审计`,
    `- 已兑现里程碑 ${bookAudit.fulfilledMilestoneIds.length} | 未兑现 ${bookAudit.missedMilestoneIds.length}`,
    ...(bookAudit.issues.length > 0
      ? bookAudit.issues.map((issue) => `- [${issue.ruleId}] ${issue.message}`)
      : ["- 无全书硬审计问题"]),
    ``,
    `## 三、各幕滚动排片与对账轨迹`,
    ...summary.arcs.map(
      (a) =>
        `- \`${a.arcId}\` (Vol ${a.volumeNumber}) **《${a.title}》** [Ch.${a.range[0]}..${a.range[1]}] | ${a.timeBudget} | Deltas=${a.deltas} | 对账=\`${a.reconciliation}\``,
    ),
    ``,
    `## 四、独立语义审计`,
    ...semanticAudits.flatMap((audit) =>
      audit.issues.map(
        (issue) =>
          `- ${audit.arcId} Ch.${issue.chapterNumber} [${issue.severity}/${issue.category}] ${issue.message}｜证据：${issue.evidence}`,
      ),
    ),
    ...(semanticAudits.every((audit) => audit.issues.length === 0)
      ? ["- 独立审计未报告语义问题；System One 无告警不等同数学意义绝对正确。"]
      : []),
    ``,
    `## 五、PlanningCanonSnapshot Token 定长曲线`,
    ...telemetry.planningSnapshotTokens.map(
      (p) =>
        `- Ch.${p.chapter} (Vol ${p.volume}): **${p.tokens} tokens** (活跃实体=${p.activeEntities}, 活跃伏笔=${p.activeForeshadowing})`,
    ),
    ``,
  ];
  const mdPath = resolve(BENCH_DIR, "t07-300ch-outline-report.md");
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
