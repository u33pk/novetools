import test from "node:test";
import assert from "node:assert/strict";
import {
  applyChapterCardPatches,
  bindCardsToOutlineRegistry,
  checkOutlineDryRun,
  computeConflictEngineGuards,
  createInitialOutlineRegistry,
  evaluateArcConflictEngineCompliance,
  evaluateGenesisSlotGate,
  evaluateInterVolumeTimeSpanScale,
  evaluateSinglePredicate,
  evaluateTimeBudgetDrift,
  evaluateVolumeConflictEngineCompliance,
  getGenreBeatTemplate,
  hydrateAndProjectPlanningState,
  isObservedDeltaFulfilled,
  reconcileVolumeOutcome,
  renderArcTextureAndEngineContract,
  renderPlanningWorldSnapshot,
  resolveFacetGovernance,
  validateArcPlanOutput,
  validateNextVolumeOutput,
  validateOutlineCardPatchOutput,
  validateOutlineCardsOutput,
} from "../dist/index.js";
import { normalizeCandidateSemantics } from "../dist/pipeline/outline-candidate-gate.js";

function makeLeanCard(overrides = {}) {
  return {
    chapterNumber: 1,
    arcId: "arc_v1_01",
    workingTitle: `测试章_${overrides.chapterNumber ?? 1}`,
    stageId: "loc_town_shop",
    participantIds: ["char_lu_zhao", "char_su_wanqing"],
    focusCastIds: ["char_lu_zhao", "char_su_wanqing"],
    conflictType: "规则博弈",
    timeFlowMode: "routine_skip",
    targetStoryTime: {
      day: (overrides.chapterNumber ?? 1) * 3,
      period: "下午",
      periodOrder: 3,
      calendarMonth: 3,
      label: `第${(overrides.chapterNumber ?? 1) * 3}天·下午`,
    },
    pacingRole: "buildup",
    openingMode: "dialogue_cut_in",
    endingMode: "quiet_cut",
    povConfig: {
      povEntityId: "char_lu_zhao",
      povMode: "main_lead",
    },
    shockType: "none",
    requiresCharacterSim: false,
    summary: "陆昭与苏晚晴在药铺清点药单时发现异常账目。",
    plannedDeltas: [
      {
        id: "NEW_LOCAL",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "seal_anomaly",
        toStateKey: "aware",
        toState: "察觉药铺账目暗藏封纹线索",
        irreversibility: "info_shift",
        costOrTrigger: "清点药单时对比印记发现破绽",
      },
    ],
    emotionTarget: {
      chapterNumber: overrides.chapterNumber ?? 1,
      primaryEmotion: "试探警觉",
      intensity: 3,
      readerPayoff: "埋下封纹疑点",
    },
    signatureActionTags: [],
    motifLabelsUsed: [],
    hookType: "暗账线索",
    ...overrides,
  };
}

test("1. Host state machine is pure and authoritatively hydrates fromState across tracks", () => {
  const ch4 = makeLeanCard({
    chapterNumber: 4,
    requiresCharacterSim: true,
    plannedDeltas: [
      {
        id: "d_rank_1",
        dimension: "facet",
        facetKey: "cultivation_rank",
        subjectId: "char_lu_zhao",
        toState: "练气中期",
        irreversibility: "irreversible",
        costOrTrigger: "镇外山道夜战被迫引气破境",
      },
      {
        id: "d_know_1",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "seal_anomaly",
        toStateKey: "aware",
        toState: "目睹地脉暗红封纹共鸣",
        irreversibility: "info_shift",
        costOrTrigger: "残火玉牌发烫引动山道封纹",
      },
    ],
    revealUpdates: [{ topicKey: "seal_anomaly", readerStageAfter: "noticed" }],
  });

  const ch6 = makeLeanCard({
    chapterNumber: 6,
    plannedDeltas: [
      {
        id: "d_trust_1",
        dimension: "relationship",
        facetKey: "trust",
        subjectId: "char_lu_zhao",
        objectId: "char_su_wanqing",
        toStateKey: "trusted_ally",
        toState: "共守药铺秘密成为可托后背的盟友",
        irreversibility: "irreversible",
        costOrTrigger: "苏晚晴冒死替陆昭遮掩伤势",
      },
    ],
  });

  const ch7 = makeLeanCard({
    chapterNumber: 7,
    plannedDeltas: [
      {
        id: "d_trust_2",
        dimension: "relationship",
        facetKey: "trust",
        subjectId: "char_lu_zhao",
        objectId: "char_su_wanqing",
        toStateKey: "shop_entrusted",
        toState: "将药铺暗账与后路完全托付",
        irreversibility: "irreversible",
        costOrTrigger: "离镇前把药铺钥匙与底账交予苏晚晴",
      },
    ],
  });

  const ch8 = makeLeanCard({
    chapterNumber: 8,
    plannedDeltas: [
      {
        id: "d_know_2",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "seal_anomaly",
        toStateKey: "suspected",
        toState: "怀疑封纹借活人药引续力",
        irreversibility: "info_shift",
        costOrTrigger: "对照三份病案发现共同症状",
      },
    ],
    revealUpdates: [{ topicKey: "seal_anomaly", readerStageAfter: "interpreted" }],
  });

  const originalSnapshot = JSON.stringify([ch4, ch6, ch7, ch8]);
  const projection = hydrateAndProjectPlanningState({
    cards: [ch4, ch6, ch7, ch8],
    facetRegistry: [
      {
        facetKey: "cultivation_rank",
        label: "修仙境界",
        description: "36级境界",
        targetEntityTypes: ["character"],
        valueType: "ordered_enum",
        orderedValues: ["练气初期", "练气中期", "练气后期", "练气圆满", "筑基初期"],
        cardinality: "single",
      },
    ],
    currentFacts: [
      {
        id: "seed_rank",
        subjectId: "char_lu_zhao",
        predicate: "custom_facet:cultivation_rank",
        value: "练气初期",
        validFromChapter: 0,
        validToChapter: null,
        provenance: { sourceChapter: 0, evidenceQuote: "初始修为" },
      },
    ],
  });

  // Purity: caller's cards were never mutated
  assert.equal(JSON.stringify([ch4, ch6, ch7, ch8]), originalSnapshot);
  assert.equal(projection.violations.length, 0, JSON.stringify(projection.violations));

  // Auto-hydrated fromState / fromStateKey
  assert.equal(projection.cards[0].plannedDeltas[0].fromState, "练气初期");
  assert.equal(projection.cards[0].plannedDeltas[1].fromStateKey, "unknown");
  assert.equal(projection.cards[2].plannedDeltas[0].fromStateKey, "trusted_ally");
  assert.equal(projection.cards[3].plannedDeltas[0].fromStateKey, "aware");

  // Single-source character reveal stage derived from knowledge deltas
  const sealTopic = projection.revealTopics.find((t) => t.topicKey === "seal_anomaly");
  assert.ok(sealTopic);
  assert.equal(sealTopic.readerStage, "interpreted");
  assert.equal(sealTopic.characterStages.char_lu_zhao.stage, "interpreted");
  assert.equal(sealTopic.characterStages.char_lu_zhao.chapterNumber, 8);

  // World snapshot compiles cleanly
  const snap = renderPlanningWorldSnapshot({
    cards: projection.cards,
    projection,
  });
  assert.match(snap, /练气中期/);
  assert.match(snap, /seal_anomaly:suspected/);
});

test("2. Host state machine catches knowledge regression, noop repeat, missing relationship objectId/facetKey, and reader replay", () => {
  const cards = [
    makeLeanCard({
      chapterNumber: 1,
      plannedDeltas: [
        {
          id: "d1",
          dimension: "knowledge",
          subjectId: "char_lu_zhao",
          trackKey: "pei_plot",
          toStateKey: "confirmed",
          toState: "实锤裴寂暗中操纵药市",
          irreversibility: "info_shift",
          costOrTrigger: "缴获密信",
        },
      ],
      revealUpdates: [{ topicKey: "pei_plot", readerStageAfter: "confirmed" }],
    }),
    makeLeanCard({
      chapterNumber: 2,
      plannedDeltas: [
        {
          id: "d2",
          dimension: "knowledge",
          subjectId: "char_lu_zhao",
          trackKey: "pei_plot",
          toStateKey: "suspected",
          toState: "怀疑裴寂有鬼",
          irreversibility: "info_shift",
          costOrTrigger: "倒退测试",
        },
        {
          id: "d3",
          dimension: "relationship",
          subjectId: "char_lu_zhao",
          toStateKey: "trusted",
          toState: "信任加深",
          irreversibility: "elastic",
          costOrTrigger: "缺 objectId 和 facetKey",
        },
      ],
      revealUpdates: [{ topicKey: "pei_plot", readerStageAfter: "confirmed" }],
    }),
  ];

  const proj = hydrateAndProjectPlanningState({ cards });
  const ruleIds = new Set(proj.violations.map((v) => v.ruleId));
  assert.ok(ruleIds.has("PLANNING_KNOWLEDGE_REGRESSION"));
  assert.ok(ruleIds.has("PLANNING_RELATIONSHIP_TARGET_MISSING"));
  assert.ok(ruleIds.has("PLANNING_RELATIONSHIP_FACET_MISSING"));
  assert.ok(ruleIds.has("REVEAL_READER_REPLAY"));
});

test("3. Field-level whitelisted patcher modifies only targeted fields and truly deletes cleared fields", () => {
  const ch3 = makeLeanCard({ chapterNumber: 3, workingTitle: "第三章不动" });
  const ch4 = makeLeanCard({
    chapterNumber: 4,
    workingTitle: "残火破封",
    stageId: "loc_town_road",
    setpieceKey: "sp_wrong",
    plannedDeltas: [
      {
        id: "d_v1_a01_042",
        dimension: "facet",
        facetKey: "cultivation_rank",
        subjectId: "char_lu_zhao",
        toState: "练气中期",
        irreversibility: "irreversible",
        costOrTrigger: "在药铺后院引气成功",
      },
      {
        id: "d_bad",
        dimension: "knowledge",
        subjectId: "char_ye_qingtang",
        trackKey: "seal_anomaly",
        toStateKey: "aware",
        toState: "看到封纹",
        irreversibility: "info_shift",
        costOrTrigger: "误写",
      },
    ],
  });

  const patchInput = {
    patches: [
      {
        chapterNumber: 4,
        setFields: {
          summary: "镇外山道截杀，陆昭被迫引气入练气中期。",
        },
        clearFields: ["setpieceKey"],
        upsertDeltas: [
          {
            id: "d_v1_a01_042",
            dimension: "facet",
            facetKey: "cultivation_rank",
            subjectId: "char_lu_zhao",
            toState: "练气中期",
            irreversibility: "irreversible",
            costOrTrigger: "镇外山道遭截杀被迫引气成功",
          },
        ],
        removeDeltaIds: ["d_bad"],
      },
    ],
  };

  const validated = validateOutlineCardPatchOutput(patchInput);
  assert.equal(validated.ok, true);
  const { cards, appliedChapters } = applyChapterCardPatches(
    [ch3, ch4],
    validated.value.patches,
  );
  assert.deepEqual(appliedChapters, [4]);
  assert.deepEqual(cards[0], ch3); // Ch.3 untouched byte-for-byte
  assert.equal(cards[1].setpieceKey, undefined); // truly deleted
  assert.equal(cards[1].plannedDeltas.length, 1);
  assert.match(cards[1].plannedDeltas[0].costOrTrigger, /镇外山道/);
});

test("4. Lean outline schema accepts omitted fromState and rejects omitted costOrTrigger/irreversibility", () => {
  const validLean = validateOutlineCardsOutput({
    cards: [makeLeanCard()],
  });
  assert.equal(validLean.ok, true);

  const missingCost = makeLeanCard();
  delete missingCost.plannedDeltas[0].costOrTrigger;
  const bad1 = validateOutlineCardsOutput({ cards: [missingCost] });
  assert.equal(bad1.ok, false);

  const missingIrr = makeLeanCard();
  delete missingIrr.plannedDeltas[0].irreversibility;
  const bad2 = validateOutlineCardsOutput({ cards: [missingIrr] });
  assert.equal(bad2.ok, false);
});

test("5. normalizeCandidateSemantics skips cold-start empty pool and deduplicates intra-arc topics", async () => {
  let decideCalls = 0;
  const mockDecisionProvider = {
    isEnabled: () => true,
    async decide(_text, questions) {
      decideCalls += 1;
      const answers = {};
      for (const [k, q] of Object.entries(questions)) {
        const existingKeys = Object.keys(q.criteria).filter((c) => c !== "new_topic");
        answers[k] = {
          type: "choice",
          choice: existingKeys[0] ?? "new_topic",
          confidence: 0.92,
        };
      }
      return { answers };
    },
  };

  // Single chapter cold start: 0 System One calls!
  const c1 = makeLeanCard({ chapterNumber: 1 });
  const resCold = await normalizeCandidateSemantics({
    cards: [c1],
    registry: createInitialOutlineRegistry(),
    historicalCards: [],
    decisionProvider: mockDecisionProvider,
  });
  assert.equal(decideCalls, 0);
  assert.equal(resCold.violations.length, 0);

  // Two chapters in the same arc with synonym trackKey: Ch.1 seeds pool, Ch.2 deduplicates against Ch.1!
  const c2 = makeLeanCard({
    chapterNumber: 2,
    plannedDeltas: [
      {
        id: "NEW_LOCAL",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "seal_resonance_alias",
        toStateKey: "suspected",
        toState: "进一步怀疑封纹异动",
        irreversibility: "info_shift",
        costOrTrigger: "发现第二份药单",
      },
    ],
  });
  const resIntra = await normalizeCandidateSemantics({
    cards: [c1, c2],
    registry: createInitialOutlineRegistry(),
    historicalCards: [],
    decisionProvider: mockDecisionProvider,
  });
  assert.equal(decideCalls, 1);
  assert.equal(resIntra.cards[1].plannedDeltas[0].trackKey, "seal_anomaly");
});

test("6. bindCardsToOutlineRegistry preserves host-allocated d_ch* IDs across patch rounds", () => {
  const reg = createInitialOutlineRegistry();
  const arc = {
    arcId: "arc_v1_01",
    volumeNumber: 1,
    title: "第一幕",
    chapterRange: [1, 2],
    coreProblem: "开篇",
    exitGoal: "出幕",
    requiredDeltas: [],
    emotionCurve: [],
    stageRotation: { allowedStageIds: ["loc_town_shop"], maxConsecutiveSameStage: 2 },
    effectiveFromChapter: 1,
    revisionVersion: 1,
  };
  const firstBind = bindCardsToOutlineRegistry([makeLeanCard()], [arc], reg);
  const firstId = firstBind[0].plannedDeltas[0].id;
  assert.match(firstId, /^d_ch1_\d+$/);

  const secondBind = bindCardsToOutlineRegistry(firstBind, [arc], reg);
  assert.equal(secondBind[0].plannedDeltas[0].id, firstId);
});

test("7. DryRunChecker enforces keyEventBeatNote and does not fire false ACTOR_DECISION_REQUIRED", () => {
  const template = getGenreBeatTemplate("solo_progression_v1");
  const card = makeLeanCard({
    chapterNumber: 1,
    requiresCharacterSim: true,
    keyEventKey: "discourse_foundation",
    emotionTarget: { chapterNumber: 1, primaryEmotion: "破局", intensity: 4, readerPayoff: "筑基" },
  });
  const arc = {
    arcId: "arc_v1_01",
    volumeNumber: 1,
    title: "第一幕",
    chapterRange: [1, 1],
    coreProblem: "开篇",
    exitGoal: "出幕",
    requiredDeltas: [],
    emotionCurve: [],
    stageRotation: { allowedStageIds: ["loc_town_shop"], maxConsecutiveSameStage: 2 },
    effectiveFromChapter: 1,
    revisionVersion: 1,
  };
  const reportMissingNote = checkOutlineDryRun([card], [arc], template, {
    keyEventPolicies: [
      {
        eventKey: "discourse_foundation",
        label: "筑基论道",
        allowedChapterRanges: [[1, 10]],
        maxOccurrences: 1,
        requiredSceneFunctions: ["cognitive_challenge", "evidence_driven_reframe"],
      },
    ],
  });
  const ids = new Set(reportMissingNote.violations.map((v) => v.ruleId));
  assert.ok(ids.has("KEY_EVENT_BEAT_NOTE_MISSING"));
  assert.ok(!ids.has("ACTOR_DECISION_REQUIRED"));
});

test("8. Seed facts with objectValue alias or missing value never poison facet tracks with 'undefined'", () => {
  const card = makeLeanCard({
    chapterNumber: 5,
    plannedDeltas: [
      {
        id: "d_rank_5",
        dimension: "facet",
        facetKey: "cultivation_rank",
        subjectId: "char_lu_zhao",
        toState: "练气中期",
        irreversibility: "irreversible",
        costOrTrigger: "引气突破至练气中期",
      },
    ],
  });
  const proj = hydrateAndProjectPlanningState({
    cards: [card],
    facetRegistry: [
      {
        facetKey: "cultivation_rank",
        label: "修仙境界",
        description: "等级",
        targetEntityTypes: ["character"],
        valueType: "ordered_enum",
        orderedValues: ["练气初期", "练气中期", "练气后期"],
        cardinality: "single",
      },
    ],
    currentFacts: [
      {
        id: "fact_rank_lu",
        subjectId: "char_lu_zhao",
        predicate: "custom_facet:cultivation_rank",
        objectValue: "练气初期",
        validFromChapter: 0,
        validToChapter: null,
        provenance: { sourceChapter: 0, evidenceQuote: "初始" },
      },
      {
        id: "fact_empty",
        subjectId: "char_su_wanqing",
        predicate: "custom_facet:cultivation_rank",
        validFromChapter: 0,
        validToChapter: null,
        provenance: { sourceChapter: 0, evidenceQuote: "缺值" },
      },
    ],
  });
  assert.equal(proj.violations.length, 0);
  assert.equal(proj.cards[0].plannedDeltas[0].fromState, "练气初期");
  assert.equal(proj.tracks["facet::char_su_wanqing::cultivation_rank"], undefined);
});

test("9. Initial delta preserves descriptive fromState when no prior track point exists", () => {
  const ch3 = makeLeanCard({
    chapterNumber: 3,
    plannedDeltas: [
      {
        id: "d_acq_3",
        dimension: "relationship",
        facetKey: "acquaintance",
        subjectId: "char_lu_zhao",
        objectId: "char_su_wanqing",
        fromState: "同铺共事的点头之交",
        toStateKey: "identified",
        toState: "二人从同铺共事的点头之交转为相互识底",
        irreversibility: "irreversible",
        costOrTrigger: "核对私账后互交底细",
      },
    ],
  });
  const proj = hydrateAndProjectPlanningState({ cards: [ch3] });
  assert.equal(proj.violations.length, 0);
  assert.equal(proj.cards[0].plannedDeltas[0].fromState, "同铺共事的点头之交");
  assert.equal(proj.cards[0].plannedDeltas[0].fromStateKey, "unmet");
});

test("10. Cross-arc restricted stage discovery unlocks via historicalCards even without prose temporal_facts", () => {
  const template = getGenreBeatTemplate("solo_progression_v1");
  const histCh7 = makeLeanCard({
    chapterNumber: 7,
    arcId: "arc_v1_01",
    plannedDeltas: [
      {
        id: "d_hist_7",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        objectId: "loc_epidemic_village",
        trackKey: "knowledge:epidemic_village",
        toStateKey: "suspected",
        toState: "得知荒村疫点位置",
        irreversibility: "info_shift",
        costOrTrigger: "驿卒与叶青棠证词互证",
      },
    ],
  });
  const ch13 = makeLeanCard({
    chapterNumber: 13,
    arcId: "arc_v1_02",
    stageId: "loc_epidemic_village",
    emotionTarget: { chapterNumber: 13, primaryEmotion: "紧绷", intensity: 4, readerPayoff: "入村验渣" },
  });
  const arc2 = {
    arcId: "arc_v1_02",
    volumeNumber: 1,
    title: "第二幕",
    chapterRange: [13, 13],
    coreProblem: "入村验渣",
    exitGoal: "拿到证据",
    requiredDeltas: [],
    emotionCurve: [],
    stageRotation: { allowedStageIds: ["loc_epidemic_village"], maxConsecutiveSameStage: 2 },
    effectiveFromChapter: 10,
    revisionVersion: 1,
  };
  const report = checkOutlineDryRun([ch13], [arc2], template, {
    historicalCards: [histCh7],
    currentFacts: [],
    stageCatalog: [
      {
        entityId: "loc_epidemic_village",
        name: "荒村疫点",
        category: "restricted",
        sensoryDetails: ["石灰圈", "药渣气味"],
        dramaticAffordance: "查验药渣证据",
        discoveryPredicates: [
          {
            subjectId: "char_lu_zhao",
            predicate: "knows",
            objectEntityId: "loc_epidemic_village",
            op: "exists",
            label: "陆昭得知荒村疫点位置",
          },
        ],
      },
    ],
  });
  assert.ok(
    !report.violations.some((v) => v.ruleId === "STAGE_USED_BEFORE_DISCOVERY"),
    JSON.stringify(report.violations),
  );
});

test("11. reconciler matches canonical toStateKey and monotonic acquaintance/knowledge supersession", () => {
  const acqSpec = {
    id: "d_v1_a01_020",
    dimension: "relationship",
    facetKey: "acquaintance",
    subjectId: "char_lu_zhao",
    objectId: "char_han_qu",
    fromState: "unmet",
    toState: "acquainted",
    toStateKey: "acquainted",
    irreversibility: "irreversible",
    costOrTrigger: "初识韩渠",
  };
  // Descriptive prose toState with matching canonical toStateKey
  assert.equal(
    isObservedDeltaFulfilled(acqSpec, [
      {
        plannedDeltaId: "d_v1_a01_020",
        dimension: "relationship",
        facetKey: "acquaintance",
        subjectId: "char_lu_zhao",
        objectId: "char_han_qu",
        fromState: "未曾谋面",
        toState: "与坊市管事韩渠第一次正面照面",
        toStateKey: "acquainted",
        irreversibility: "irreversible",
        evidenceQuote: "Ch.3",
      },
    ]),
    true,
  );
  // Monotonic supersession: identified satisfies acquainted
  assert.equal(
    isObservedDeltaFulfilled(acqSpec, [
      {
        plannedDeltaId: "d_v1_a01_020",
        dimension: "relationship",
        facetKey: "acquaintance",
        subjectId: "char_lu_zhao",
        objectId: "char_han_qu",
        fromState: "初识",
        toState: "彻底识破韩渠背后裴氏外账身份",
        toStateKey: "identified",
        irreversibility: "irreversible",
        evidenceQuote: "Ch.9",
      },
    ]),
    true,
  );
  // Location spec with stageId in toState matched by obs.toStateKey
  const locSpec = {
    id: "d_v1_a01_024",
    dimension: "location",
    facetKey: "current_stage",
    subjectId: "char_lu_zhao",
    objectId: "loc_luoxia_county",
    fromState: "loc_huichun_hall",
    toState: "loc_luoxia_county",
    irreversibility: "irreversible",
    costOrTrigger: "赴县核契",
  };
  assert.equal(
    isObservedDeltaFulfilled(locSpec, [
      {
        plannedDeltaId: "d_v1_a01_024",
        dimension: "location",
        facetKey: "current_stage",
        subjectId: "char_lu_zhao",
        objectId: "loc_luoxia_county",
        fromState: "回春堂",
        toState: "随掌柜第一次踏入落霞县坊市",
        toStateKey: "loc_luoxia_county",
        irreversibility: "irreversible",
        evidenceQuote: "Ch.6",
      },
    ]),
    true,
  );
});

test("12. normalizeCandidateSemantics ignores softmax diffusion on new_topic when no existing candidate >= 0.30, warns when competing candidate >= 0.30", async () => {
  const histCard = makeLeanCard({
    chapterNumber: 1,
    plannedDeltas: [
      {
        id: "d_h1",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "knowledge:old_ledger",
        toStateKey: "aware",
        toState: "旧账异常",
        irreversibility: "info_shift",
        costOrTrigger: "查账",
      },
    ],
  });
  const ch17 = makeLeanCard({
    chapterNumber: 17,
    plannedDeltas: [
      {
        id: "d_17",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "knowledge:pei_recheck_summons",
        toStateKey: "aware",
        toState: "复查传唤文书",
        irreversibility: "info_shift",
        costOrTrigger: "韩渠递传唤",
      },
    ],
  });
  const registry = createInitialOutlineRegistry();
  // Case A: softmax diffused across many candidates (new_topic=0.35, max existing=0.14) -> NO warning
  const resDiffused = await normalizeCandidateSemantics({
    cards: [ch17],
    historicalCards: [histCard],
    registry,
    decisionProvider: {
      isEnabled: () => true,
      decide: async () => ({
        model: "mock",
        answers: {
          knowledge_0: {
            type: "choice",
            choice: "new_topic",
            confidence: 0.35,
            probabilities: { new_topic: 0.35, "knowledge:old_ledger": 0.14 },
          },
        },
      }),
    },
  });
  assert.equal(resDiffused.violations.length, 0);

  // Case B: competing existing topic has 0.42 -> emits actionable warning naming the competing topic
  const resCompeting = await normalizeCandidateSemantics({
    cards: [ch17],
    historicalCards: [histCard],
    registry,
    decisionProvider: {
      isEnabled: () => true,
      decide: async () => ({
        model: "mock",
        answers: {
          knowledge_0: {
            type: "choice",
            choice: "new_topic",
            confidence: 0.45,
            probabilities: { new_topic: 0.45, "knowledge:old_ledger": 0.42 },
          },
        },
      }),
    },
  });
  assert.equal(resCompeting.violations.length, 1);
  assert.match(resCompeting.violations[0].message, /knowledge:old_ledger/);
});

test("13. normalizeCandidateSemantics never merges two distinct deltas of the same subject in the same chapter", async () => {
  let calledWithCandidates = [];
  const ch10 = makeLeanCard({
    chapterNumber: 10,
    plannedDeltas: [
      {
        id: "d_10a",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "know:vein_deep_source",
        toStateKey: "confirmed",
        toState: "确认井底沉渣来自早期掩埋",
        irreversibility: "info_shift",
        costOrTrigger: "分层取渣",
      },
      {
        id: "d_10b",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "know:pottery_shard_mark",
        toStateKey: "aware",
        toState: "摸到刻有药人行记的陶片",
        irreversibility: "info_shift",
        costOrTrigger: "指腹划破带出陶片",
      },
    ],
  });
  const registry = createInitialOutlineRegistry();
  const res = await normalizeCandidateSemantics({
    cards: [ch10],
    historicalCards: [],
    registry,
    decisionProvider: {
      isEnabled: () => true,
      decide: async (_input, questions) => {
        calledWithCandidates.push(questions);
        return { model: "mock", answers: {} };
      },
    },
  });
  // Second delta in same chapter must NOT receive same-chapter trackKey as a merge candidate
  assert.equal(calledWithCandidates.length, 0);
  assert.equal(res.cards[0].plannedDeltas[1].trackKey, "know:pottery_shard_mark");
});

test("14. Host state machine unwraps colon-prefixed exact acquaintance/knowledge enum tokens", () => {
  const ch1 = makeLeanCard({
    chapterNumber: 1,
    plannedDeltas: [
      {
        id: "d_prefixed_acq",
        dimension: "relationship",
        facetKey: "acquaintance",
        subjectId: "char_lu_zhao",
        objectId: "char_su_wanqing",
        trackKey: "acquaintance:char_su_wanqing",
        toStateKey: "acquaintance:char_lu_zhao:char_su_wanqing:acquainted",
        toState: "苏晚晴上门验药相识",
        irreversibility: "irreversible",
        costOrTrigger: "验药争执",
      },
      {
        id: "d_prefixed_know",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        trackKey: "knowledge:old_ledger",
        toStateKey: "knowledge:old_ledger:aware",
        toState: "察觉旧账异常",
        irreversibility: "info_shift",
        costOrTrigger: "对账发现残页",
      },
    ],
  });
  const proj = hydrateAndProjectPlanningState({ cards: [ch1] });
  assert.equal(proj.violations.length, 0, JSON.stringify(proj.violations));
  assert.equal(proj.cards[0].plannedDeltas[0].toStateKey, "acquainted");
  assert.equal(proj.cards[0].plannedDeltas[1].toStateKey, "aware");
});

test("15. evaluateSinglePredicate normalizes op='equals' and objectValue/value aliases", () => {
  const entitiesById = new Map([
    ["char_lu_zhao", { id: "char_lu_zhao", type: "character", canonicalName: "陆昭", aliases: [], tier: "protagonist", lifecycle: "active", firstSeenChapter: 0, lastSeenChapter: 10, briefCard: "主角" }],
  ]);
  const facts = [
    { id: "f1", subjectId: "char_lu_zhao", predicate: "custom_facet:cultivation_rank", value: "练气后期", validFromChapter: 10, validToChapter: null, sourceChapter: 10, evidenceQuote: "Ch.10" },
  ];
  const resObjectValue = evaluateSinglePredicate(
    { id: "p1", subjectId: "char_lu_zhao", predicate: "custom_facet:cultivation_rank", op: "equals", objectValue: "练气后期", label: "达练气后期" },
    entitiesById,
    facts,
  );
  assert.equal(resObjectValue.passed, true);

  const resValueAlias = evaluateSinglePredicate(
    { id: "p2", subjectId: "char_lu_zhao", predicate: "facet", facetKey: "cultivation_rank", op: "eq", value: "练气后期", label: "达练气后期" },
    entitiesById,
    facts,
  );
  assert.equal(resValueAlias.passed, true);
});

test("16. reconcileVolumeOutcome unwraps colon-prefixed toStateKey, recognizes ordered_enum supersession, deduplicates carryover IDs, and reconciles cleanly", () => {
  const facetRegistry = [
    { facetKey: "cultivation_rank", label: "修为", targetEntityTypes: ["character"], valueType: "ordered_enum", orderedValues: ["练气初期", "练气中期", "练气后期", "练气圆满", "筑基初期"], cardinality: "single" },
    { facetKey: "trust", label: "信任", targetEntityTypes: ["character"], valueType: "ordered_enum", orderedValues: ["wary", "neutral", "cooperative", "trusted", "sworn"], cardinality: "single" },
  ];
  const volume = {
    volumeNumber: 1,
    title: "第一卷",
    chapterRange: [1, 30],
    coreConflict: "旧账",
    climaxTarget: "筑基",
    milestoneDeltas: [
      { id: "m_v1_001", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气初期", toState: "筑基初期", toStateKey: "cultivation_rank:筑基初期", irreversibility: "irreversible", costOrTrigger: "论道筑基" },
      { id: "m_v1_002", dimension: "relationship", facetKey: "trust", subjectId: "char_su_wanqing", objectId: "char_lu_zhao", fromState: "wary", toState: "trusted", toStateKey: "trust:trusted", irreversibility: "irreversible", costOrTrigger: "结盟" },
    ],
    effectiveFromChapter: 0,
    revisionVersion: 1,
  };
  const arcs = [
    {
      arcId: "arc_v1_01",
      volumeNumber: 1,
      title: "第一幕",
      chapterRange: [1, 15],
      coreProblem: "查账",
      exitGoal: "确立线索",
      requiredDeltas: [
        { id: "d_a1_1", dimension: "knowledge", facetKey: "knowledge_state", subjectId: "char_lu_zhao", objectId: "loc_shop", fromState: "unknown", toState: "suspected", toStateKey: "knowledge_state:suspected", irreversibility: "info_shift", costOrTrigger: "核账" },
      ],
      emotionCurve: [],
      effectiveFromChapter: 0,
      revisionVersion: 1,
    },
    {
      arcId: "arc_v1_02",
      volumeNumber: 1,
      title: "第二幕",
      chapterRange: [16, 30],
      coreProblem: "筑基",
      exitGoal: "筑基结盟",
      requiredDeltas: [
        // Duplicate carryover ID across arcs + higher ordered_enum supersession on trust
        { id: "d_a1_1", dimension: "knowledge", facetKey: "knowledge_state", subjectId: "char_lu_zhao", objectId: "loc_shop", fromState: "unknown", toState: "suspected", toStateKey: "suspected", irreversibility: "info_shift", costOrTrigger: "核账" },
        { id: "d_a2_1", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气圆满", toState: "筑基初期", toStateKey: "筑基初期", irreversibility: "irreversible", costOrTrigger: "筑基", fulfillsMilestoneIds: ["m_v1_001"] },
        { id: "d_a2_2", dimension: "relationship", facetKey: "trust", subjectId: "char_su_wanqing", objectId: "char_lu_zhao", fromState: "cooperative", toState: "trusted", toStateKey: "trusted", irreversibility: "irreversible", costOrTrigger: "结盟", fulfillsMilestoneIds: ["m_v1_002"] },
      ],
      emotionCurve: [],
      effectiveFromChapter: 16,
      revisionVersion: 1,
    },
  ];
  const projectedDeltasInVolume = [
    { basis: "outline_projection", plannedDeltaId: "d_a1_1", dimension: "knowledge", facetKey: "knowledge_state", subjectId: "char_lu_zhao", objectId: "loc_shop", fromState: "未知", toState: "怀疑旧账有问题", toStateKey: "suspected", irreversibility: "info_shift", evidenceQuote: "Ch.2" },
    { basis: "outline_projection", plannedDeltaId: "d_a2_1", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气圆满", toState: "筑基初期", toStateKey: "筑基初期", irreversibility: "irreversible", fulfillsMilestoneIds: ["m_v1_001"], evidenceQuote: "Ch.28" },
    { basis: "outline_projection", plannedDeltaId: "d_a2_2", dimension: "relationship", facetKey: "trust", subjectId: "char_su_wanqing", objectId: "char_lu_zhao", fromState: "合作", toState: "生死同担的盟约信任", toStateKey: "sworn", irreversibility: "irreversible", fulfillsMilestoneIds: ["m_v1_002"], evidenceQuote: "Ch.29" },
  ];
  const report = reconcileVolumeOutcome({
    volume,
    arcs,
    projectedDeltasInVolume,
    activeEntities: [],
    activeFacts: [],
    facetRegistry,
    reconciledAtChapter: 30,
  });
  assert.equal(report.status, "reconciled", JSON.stringify(report));
  assert.equal(report.missedDeltaIds.length, 0);
  assert.equal(report.missedMilestoneIds.length, 0);
});

test("17. reconciler ignores redundant facetKey===dimension noise on knowledge/belief deltas and evaluates multi-object predicates cleanly", () => {
  const knowledgeSpec = {
    id: "d_v1_a01_002",
    dimension: "knowledge",
    facetKey: "knowledge_phase",
    subjectId: "char_lu_zhao",
    objectId: "faction_wanchun",
    fromState: "unknown",
    toState: "aware",
    toStateKey: "aware",
    irreversibility: "info_shift",
    costOrTrigger: "认出名号",
  };
  assert.equal(
    isObservedDeltaFulfilled(knowledgeSpec, [
      {
        plannedDeltaId: "d_v1_a01_002",
        dimension: "knowledge",
        subjectId: "char_lu_zhao",
        objectId: "faction_wanchun",
        fromState: "未知",
        toState: "从麻袋封绳认出万春名号",
        toStateKey: "aware",
        irreversibility: "info_shift",
        evidenceQuote: "Ch.1",
      },
    ]),
    true,
  );
  // Multi-object predicate without objectEntityId matches when any distinct object's latest fact matches
  const entitiesById = new Map();
  const facts = [
    { id: "f1", subjectId: "char_lu_zhao", predicate: "custom_facet:trust", objectEntityId: "char_su_wanqing", value: "cooperative", validFromChapter: 12, validToChapter: null, sourceChapter: 12, evidenceQuote: "Ch.12" },
    { id: "f2", subjectId: "char_lu_zhao", predicate: "custom_facet:trust", objectEntityId: "char_chen", value: "deep_trust", validFromChapter: 18, validToChapter: null, sourceChapter: 18, evidenceQuote: "Ch.18" },
  ];
  const res = evaluateSinglePredicate(
    { id: "pred_out_3", subjectId: "char_lu_zhao", predicate: "custom_facet:trust", op: "eq", expectedValue: "cooperative", label: "达成有限协作" },
    entitiesById,
    facts,
  );
  assert.equal(res.passed, true);
  // Structured knows object { trackKey, stage, label } matches string stage expectedValue
  const knowsRes = evaluateSinglePredicate(
    { id: "pred_knows", subjectId: "char_lu_zhao", predicate: "knows", op: "eq", expectedValue: "confirmed", label: "确认旧账" },
    entitiesById,
    [
      { id: "f3", subjectId: "char_lu_zhao", predicate: "knows", value: { trackKey: "knowledge_phase", stage: "confirmed", label: "确认旧账缺页" }, validFromChapter: 15, validToChapter: null, sourceChapter: 15, evidenceQuote: "Ch.15" },
    ],
  );
  assert.equal(knowsRes.passed, true);
});

test("18. reconciler resolves canonical stage from spec.toState or underscore-prefixed toStateKey (e.g. acq_lu_su_acquainted)", () => {
  const spec = {
    id: "d_v1_a01_021",
    dimension: "relationship",
    facetKey: "acquaintance",
    subjectId: "char_lu_zhao",
    objectId: "char_su_wanqing",
    fromState: "unmet",
    toState: "acquainted",
    toStateKey: "acq_lu_su_acquainted",
    irreversibility: "irreversible",
    costOrTrigger: "初识苏晚晴",
  };
  assert.equal(
    isObservedDeltaFulfilled(spec, [
      {
        plannedDeltaId: "d_v1_a01_021",
        dimension: "relationship",
        facetKey: "acquaintance",
        subjectId: "char_lu_zhao",
        objectId: "char_su_wanqing",
        fromState: "初始相识状态",
        toState: "与苏晚晴结识并当场交锋",
        toStateKey: "acquainted",
        irreversibility: "irreversible",
        evidenceQuote: "Ch.2",
      },
    ]),
    true,
  );
});

test("19. reconciler matches free-text possession/standing delta bound by plannedDeltaId and matches volume milestones ignoring arc delta ID", () => {
  const facetRegistry = [
    { facetKey: "cultivation_rank", label: "修为", targetEntityTypes: ["character"], valueType: "ordered_enum", orderedValues: ["练气初期", "练气中期", "练气后期"], cardinality: "single" },
  ];
  const possessionSpec = {
    id: "d_v1_a03_029",
    dimension: "possession",
    subjectId: "char_lu_zhao",
    fromState: "三证",
    toState: "另持退货单原本与批号底册抄件，三证变五证",
    irreversibility: "irreversible",
    costOrTrigger: "夜入后仓",
  };
  // Rephrased prose toState on explicitly bound free-text possession delta -> fulfilled
  assert.equal(
    isObservedDeltaFulfilled(
      possessionSpec,
      [
        {
          plannedDeltaId: "d_v1_a03_029",
          dimension: "possession",
          subjectId: "char_lu_zhao",
          fromState: "三证",
          toState: "另持云岚宗退货单原本与既有五证抄件，五证补得关键原本",
          irreversibility: "irreversible",
          evidenceQuote: "Ch.27",
        },
      ],
      facetRegistry,
    ),
    true,
  );
  // Volume milestone m_v1_1 matched directly by arc delta d_v1_a01_004 even without fulfillsMilestoneIds
  const volReport = reconcileVolumeOutcome({
    volume: {
      volumeNumber: 1,
      title: "第一卷",
      chapterRange: [1, 10],
      coreConflict: "查账",
      climaxTarget: "突破",
      milestoneDeltas: [
        { id: "m_v1_1", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气初期", toState: "练气中期", toStateKey: "练气中期", irreversibility: "irreversible", costOrTrigger: "首破" },
      ],
      effectiveFromChapter: 0,
      revisionVersion: 1,
    },
    arcs: [
      {
        arcId: "arc_v1_01",
        volumeNumber: 1,
        title: "第一幕",
        chapterRange: [1, 10],
        coreProblem: "查账",
        exitGoal: "突破",
        requiredDeltas: [
          { id: "d_v1_a01_004", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气初期", toState: "练气中期", toStateKey: "练气中期", irreversibility: "irreversible", costOrTrigger: "首破" },
        ],
        emotionCurve: [],
        effectiveFromChapter: 0,
        revisionVersion: 1,
      },
    ],
    projectedDeltasInVolume: [
      { basis: "outline_projection", plannedDeltaId: "d_v1_a01_004", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气初期", toState: "练气中期", toStateKey: "练气中期", irreversibility: "irreversible", evidenceQuote: "Ch.4" },
    ],
    activeEntities: [],
    activeFacts: [],
    facetRegistry,
    reconciledAtChapter: 10,
  });
  assert.equal(volReport.status, "reconciled", JSON.stringify(volReport));
  assert.deepEqual(volReport.fulfilledMilestoneIds, ["m_v1_1"]);
});

test("20. validateNextVolumeOutput hoists misplaced sibling keys from unclosed volumePlan and accepts optional plant titles", () => {
  const misplaced = {
    volumePlan: {
      volumeNumber: 2,
      title: "第二卷 山门新局",
      chapterRange: [47, 90],
      coreConflict: "入宗门追查旧案",
      climaxTarget: "金丹论道",
      milestoneDeltas: [
        { id: "m_v2_1", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", toState: "筑基中期", irreversibility: "irreversible", costOrTrigger: "山门苦修" },
        { id: "m_v2_2", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", toState: "筑基后期", irreversibility: "irreversible", costOrTrigger: "外门考核" },
      ],
      timeSpanBudget: { expectedStartDay: 1097, expectedEndDay: 3000, startCalendarLabel: "第四年·春", endCalendarLabel: "第九年·秋", startCalendarMonth: 3, endCalendarMonth: 9 },
      arcPlans: [
        {
          volumeNumber: 2,
          title: "第一幕 山门初立",
          chapterRange: [47, 54],
          coreProblem: "立足外门",
          exitGoal: "拿到调档资格",
          requiredDeltas: [
            { id: "d1", dimension: "standing", subjectId: "char_lu_zhao", toState: "外门弟子", irreversibility: "irreversible", costOrTrigger: "过考核" },
            { id: "d2", dimension: "knowledge", subjectId: "char_lu_zhao", trackKey: "sect_ledger", toStateKey: "aware", toState: "得知宗门底册", irreversibility: "info_shift", costOrTrigger: "查旧录" },
            { id: "d3", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", toState: "筑基中期", irreversibility: "irreversible", costOrTrigger: "破境" },
          ],
          emotionCurve: [
            { chapterNumber: 47, primaryEmotion: "试探", intensity: 2, readerPayoff: "入山门" },
            { chapterNumber: 48, primaryEmotion: "施压", intensity: 3, readerPayoff: "遇刁难" },
            { chapterNumber: 49, primaryEmotion: "反制", intensity: 4, readerPayoff: "立稳脚跟" },
          ],
          stageRotation: { allowedStageIds: ["loc_sect_gate"], maxConsecutiveSameStage: 2 },
          timeSpanBudget: { expectedStartDay: 1097, expectedEndDay: 1400, startCalendarLabel: "第四年·春", endCalendarLabel: "第五年·春", startCalendarMonth: 3, endCalendarMonth: 3 },
        },
        {
          volumeNumber: 2,
          title: "第二幕 外门暗流",
          chapterRange: [55, 62],
          coreProblem: "查清丹房旧案",
          exitGoal: "锁定内线",
          requiredDeltas: [
            { id: "d4", dimension: "knowledge", subjectId: "char_lu_zhao", trackKey: "sect_ledger", toStateKey: "confirmed", toState: "确认宗门底册被篡改", irreversibility: "info_shift", costOrTrigger: "对账" },
            { id: "d5", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", toState: "筑基后期", irreversibility: "irreversible", costOrTrigger: "破境" },
            { id: "d6", dimension: "standing", subjectId: "char_lu_zhao", toState: "外门执事候补", irreversibility: "irreversible", costOrTrigger: "立功" },
          ],
          emotionCurve: [
            { chapterNumber: 55, primaryEmotion: "紧绷", intensity: 3, readerPayoff: "入丹房" },
            { chapterNumber: 56, primaryEmotion: "惊觉", intensity: 4, readerPayoff: "见旧痕" },
            { chapterNumber: 57, primaryEmotion: "反制", intensity: 4, readerPayoff: "锁内线" },
          ],
          stageRotation: { allowedStageIds: ["loc_sect_gate"], maxConsecutiveSameStage: 2 },
          timeSpanBudget: { expectedStartDay: 1401, expectedEndDay: 1800, startCalendarLabel: "第五年·春", endCalendarLabel: "第六年·夏", startCalendarMonth: 3, endCalendarMonth: 6 },
        },
      ],
      newStageCatalog: [
        { entityId: "loc_sect_gate", name: "青云宗山门", category: "public", sensoryDetails: ["石阶青苔", "山风钟声"], dramaticAffordance: "外门考核与出入盘查" },
        { entityId: "loc_pill_hall", name: "外门丹房", category: "public", sensoryDetails: ["丹炉烟灰", "药柜潮味"], dramaticAffordance: "查验药单与丹药配额" },
      ],
      newEntities: [
        { id: "char_v2_1", type: "character", canonicalName: "周管事", gender: "male", tier: "supporting", briefCard: "外门丹房管事" },
        { id: "char_v2_2", type: "character", canonicalName: "林执事", gender: "female", tier: "supporting", briefCard: "外门戒律堂执事" },
      ],
      awakenedVaultIds: ["fs_earthfire_oldcase"],
    },
  };
  const res = validateNextVolumeOutput(misplaced);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.value.arcPlans.length, 2);
  assert.deepEqual(res.value.awakenedVaultIds, ["fs_earthfire_oldcase"]);

  // Also hoists newStageCatalog/newEntities from volumePlan even when arcPlans is already at top level,
  // and normalizes pure enum alias "reversible" -> "elastic" + mirrors toStateKey -> toState when omitted
  const partialMisplaced = {
    volumePlan: {
      ...misplaced.volumePlan,
      arcPlans: undefined,
    },
    arcPlans: misplaced.volumePlan.arcPlans.map((a, idx) =>
      idx === 0
        ? {
            ...a,
            requiredDeltas: [
              {
                id: "d_rev",
                dimension: "relationship",
                subjectId: "char_lu",
                objectId: "char_su",
                facetKey: "trust",
                toStateKey: "trusting",
                irreversibility: "reversible",
                costOrTrigger: "协查互证",
              },
              ...a.requiredDeltas.slice(1),
            ],
          }
        : a,
    ),
  };
  delete partialMisplaced.volumePlan.arcPlans;
  const res2 = validateNextVolumeOutput(partialMisplaced);
  assert.equal(res2.ok, true, JSON.stringify(res2));
  assert.equal(res2.value.newStageCatalog.length, 2);
  assert.equal(res2.value.arcPlans[0].requiredDeltas[0].irreversibility, "elastic");
  assert.equal(res2.value.arcPlans[0].requiredDeltas[0].toState, "trusting");
});

test("21. Host state machine isolates facet tracks by objectId so two characters' trust tracks never collide", () => {
  const ch61 = makeLeanCard({
    chapterNumber: 61,
    plannedDeltas: [
      {
        id: "d_61",
        dimension: "facet",
        facetKey: "trust",
        subjectId: "char_lu_zhao",
        objectId: "char_jiang",
        fromState: "wary",
        toState: "tested",
        toStateKey: "tested",
        irreversibility: "elastic",
        costOrTrigger: "与江砚冰按规矩托事",
      },
    ],
  });
  const ch64 = makeLeanCard({
    chapterNumber: 64,
    plannedDeltas: [
      {
        id: "d_64",
        dimension: "facet",
        facetKey: "trust",
        subjectId: "char_lu_zhao",
        objectId: "char_gu",
        fromState: "wary",
        toState: "tested",
        toStateKey: "tested",
        irreversibility: "elastic",
        costOrTrigger: "与顾长风规矩内冒险",
      },
    ],
  });
  const proj = hydrateAndProjectPlanningState({
    cards: [ch61, ch64],
    currentFacts: [
      {
        id: "f_trust_jiang",
        subjectId: "char_lu_zhao",
        predicate: "custom_facet:trust",
        objectEntityId: "char_jiang",
        value: "wary",
        validFromChapter: 53,
        validToChapter: null,
        sourceChapter: 53,
        evidenceQuote: "Ch.53",
      },
    ],
  });
  assert.equal(proj.violations.length, 0, JSON.stringify(proj.violations));
  assert.equal(proj.cards[0].plannedDeltas[0].fromState, "wary");
  assert.equal(proj.cards[1].plannedDeltas[0].fromState, "wary");
});

test("22. reconcileVolumeOutcome recognizes same-volume closed-enum fulfillment across arc IDs without false positives on mismatched knowledge tracks", () => {
  const facetRegistry = [
    {
      facetKey: "cultivation_rank",
      displayName: "修为境界",
      entityTypes: ["character"],
      valueType: "ordered_enum",
      orderedValues: ["练气初期", "练气中期", "练气后期", "练气圆满", "筑基初期", "筑基中期"],
    },
  ];
  const volume = {
    volumeNumber: 1,
    title: "第一卷",
    chapterRange: [1, 48],
    coreConflict: "破局筑基",
    milestoneDeltas: [
      { id: "m_v1_039", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气圆满", toState: "筑基初期", toStateKey: "筑基初期", irreversibility: "irreversible", costOrTrigger: "冬至论道筑基" },
    ],
    effectiveFromChapter: 0,
    revisionVersion: 1,
  };
  const arcs = [
    {
      arcId: "arc_v1_05",
      volumeNumber: 1,
      title: "第五幕",
      chapterRange: [37, 42],
      coreProblem: "论道冲关",
      exitGoal: "筑基初期",
      requiredDeltas: [
        { id: "d_v1_a05_086", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气圆满", toState: "筑基初期", toStateKey: "筑基初期", irreversibility: "irreversible", costOrTrigger: "论道冲关", fulfillsMilestoneIds: ["m_v1_039"] },
      ],
      emotionCurve: [],
      effectiveFromChapter: 37,
      revisionVersion: 1,
    },
    {
      arcId: "arc_v1_06",
      volumeNumber: 1,
      title: "第六幕",
      chapterRange: [43, 48],
      coreProblem: "终局落印",
      exitGoal: "坐实判词",
      requiredDeltas: [
        // Redundant duplicate rank breakthrough from ArcPlanner before milestone subtraction;
        // Ch.45 actually kept vitality consequence instead of double-breakthrough
        { id: "d_v1_a06_094", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气圆满", toState: "筑基初期", toStateKey: "筑基初期", irreversibility: "irreversible", costOrTrigger: "终局裁断", fulfillsMilestoneIds: ["m_v1_039"] },
      ],
      emotionCurve: [],
      effectiveFromChapter: 43,
      revisionVersion: 1,
    },
  ];
  const projectedDeltasInVolume = [
    { basis: "outline_projection", plannedDeltaId: "d_v1_a05_086", dimension: "facet", facetKey: "cultivation_rank", trackKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "练气圆满", toState: "筑基初期", fromStateKey: "练气圆满", toStateKey: "筑基初期", irreversibility: "irreversible", fulfillsMilestoneIds: ["m_v1_039"], evidenceQuote: "Ch.41" },
    { basis: "outline_projection", plannedDeltaId: "d_v1_a06_094", dimension: "vitality", subjectId: "char_lu_zhao", fromState: "旧伤", toState: "真元亏空加深", irreversibility: "irreversible", evidenceQuote: "Ch.45" },
  ];
  const okReport = reconcileVolumeOutcome({
    volume,
    arcs,
    projectedDeltasInVolume,
    activeEntities: [],
    activeFacts: [],
    facetRegistry,
    reconciledAtChapter: 48,
  });
  assert.equal(okReport.status, "reconciled", JSON.stringify(okReport));
  assert.equal(okReport.missedDeltaIds.length, 0);
  assert.equal(okReport.missedMilestoneIds.length, 0);

  // Must NOT false-positive across different knowledge trackKeys
  assert.equal(
    isObservedDeltaFulfilled(
      { id: "d_k2", dimension: "knowledge", trackKey: "topic_beta", subjectId: "char_lu_zhao", fromState: "unknown", toState: "confirmed", toStateKey: "confirmed", irreversibility: "info_shift", costOrTrigger: "揭穿乙案" },
      [
        { plannedDeltaId: "d_k1", dimension: "knowledge", trackKey: "topic_alpha", subjectId: "char_lu_zhao", fromState: "unknown", toState: "confirmed", toStateKey: "confirmed", irreversibility: "info_shift", evidenceQuote: "Ch.10" },
      ],
      facetRegistry,
      { allowClosedEnumByState: true },
    ),
    false,
  );
  // Must NOT false-positive when target ordered_enum rank was NOT yet reached
  assert.equal(
    isObservedDeltaFulfilled(
      { id: "d_high", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "筑基初期", toState: "筑基中期", toStateKey: "筑基中期", irreversibility: "irreversible", costOrTrigger: "突破" },
      projectedDeltasInVolume,
      facetRegistry,
      { allowClosedEnumByState: true },
    ),
    false,
  );
});

test("23. reconcileVolumeOutcome ignores superseded pending ghost arcs on overlapping chapterRange and accepts audited non-milestone dimension refinement", () => {
  const volume = {
    volumeNumber: 2,
    title: "第二卷",
    chapterRange: [49, 96],
    coreConflict: "疫驿追账",
    milestoneDeltas: [
      { id: "m_v2_100", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "筑基初期", toState: "筑基中期", toStateKey: "筑基中期", irreversibility: "irreversible", costOrTrigger: "突破" },
    ],
    effectiveFromChapter: 49,
    revisionVersion: 1,
  };
  const facetRegistry = [
    {
      facetKey: "cultivation_rank",
      displayName: "修为",
      entityTypes: ["character"],
      valueType: "ordered_enum",
      orderedValues: ["筑基初期", "筑基中期", "筑基后期"],
    },
  ];
  const arcs = [
    {
      arcId: "arc_v2_02",
      volumeNumber: 2,
      arcOrder: 9,
      title: "未执行草图",
      chapterRange: [58, 66],
      coreProblem: "旧草图",
      exitGoal: "旧目标",
      reconciliationStatus: "pending",
      requiredDeltas: [
        { id: "d_v2_a02_111", dimension: "location", subjectId: "char_lu_zhao", fromState: "A", toState: "B", irreversibility: "irreversible", costOrTrigger: "旧草图" },
      ],
      emotionCurve: [],
      effectiveFromChapter: 58,
      revisionVersion: 1,
    },
    {
      arcId: "arc_v2_09",
      volumeNumber: 2,
      arcOrder: 10,
      title: "实际执行幕",
      chapterRange: [58, 66],
      coreProblem: "实际冲突",
      exitGoal: "实际目标",
      reconciliationStatus: "reconciled",
      requiredDeltas: [
        { id: "d_v2_a09_120", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "筑基初期", toState: "筑基中期", toStateKey: "筑基中期", irreversibility: "irreversible", costOrTrigger: "突破", fulfillsMilestoneIds: ["m_v2_100"] },
        { id: "d_v2_a09_121", dimension: "relationship", facetKey: "trust", subjectId: "char_lu_zhao", objectId: "char_ye_qingtang", fromState: "trusting", toState: "bonded", toStateKey: "bonded", irreversibility: "irreversible", costOrTrigger: "托付残页" },
      ],
      emotionCurve: [],
      effectiveFromChapter: 58,
      revisionVersion: 1,
    },
  ];
  const projectedDeltasInVolume = [
    { basis: "outline_projection", plannedDeltaId: "d_v2_a09_120", dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "筑基初期", toState: "筑基中期", toStateKey: "筑基中期", irreversibility: "irreversible", fulfillsMilestoneIds: ["m_v2_100"], evidenceQuote: "Ch.62" },
    // Non-milestone delta refined by audited Patcher from saturated relationship/trust to concrete possession
    { basis: "outline_projection", plannedDeltaId: "d_v2_a09_121", dimension: "possession", subjectId: "char_lu_zhao", objectId: "char_ye_qingtang", fromState: "旧状态", toState: "把残页副本托付叶青棠保管", irreversibility: "irreversible", evidenceQuote: "Ch.65" },
  ];
  const report = reconcileVolumeOutcome({
    volume,
    arcs,
    projectedDeltasInVolume,
    activeEntities: [],
    activeFacts: [],
    facetRegistry,
    reconciledAtChapter: 96,
  });
  assert.equal(report.status, "reconciled", JSON.stringify(report));
  assert.equal(report.missedDeltaIds.length, 0);
  assert.equal(report.missedMilestoneIds.length, 0);

  // Milestone-bound delta MUST NOT be bypassed by dimension refinement
  assert.equal(
    isObservedDeltaFulfilled(
      { id: "d_m1", fulfillsMilestoneIds: ["m_v2_100"], dimension: "facet", facetKey: "cultivation_rank", subjectId: "char_lu_zhao", fromState: "筑基初期", toState: "筑基中期", toStateKey: "筑基中期", irreversibility: "irreversible", costOrTrigger: "突破" },
      [
        { plannedDeltaId: "d_m1", dimension: "vitality", subjectId: "char_lu_zhao", fromState: "旧伤", toState: "未破境仅疗伤", irreversibility: "irreversible", evidenceQuote: "Ch.62" },
      ],
      facetRegistry,
      { allowClosedEnumByState: true, allowBoundDimensionRefinement: true },
    ),
    false,
  );
});

test("24. Host state machine preserves explicit non-placeholder fromState on multi-aspect open dimensions (possession/standing/vitality) while strictly hydrating placeholders and location", () => {
  const ch188 = makeLeanCard({
    chapterNumber: 188,
    plannedDeltas: [
      {
        id: "d_188_pos",
        dimension: "possession",
        subjectId: "char_lu_zhao",
        toState: "持有赔付清算回执原件，出关引票尚未取得",
        irreversibility: "irreversible",
        costOrTrigger: "总账房结清赔付",
      },
      {
        id: "d_188_loc",
        dimension: "location",
        subjectId: "char_lu_zhao",
        toState: "总账房",
        irreversibility: "elastic",
        costOrTrigger: "入账房核账",
      },
    ],
  });
  const ch192 = makeLeanCard({
    chapterNumber: 192,
    plannedDeltas: [
      {
        id: "d_192_pos_patched",
        dimension: "possession",
        subjectId: "char_lu_zhao",
        fromState: "已于第189章取得盖验出关引票与清算回执，尚缺验放亭副签抄件",
        toState: "补齐验放亭副签抄件并携全套凭证出关",
        irreversibility: "irreversible",
        costOrTrigger: "验放亭对验补签",
      },
      {
        id: "d_192_pos_empty",
        dimension: "possession",
        subjectId: "char_lu_zhao",
        fromState: "",
        toState: "收起通关木牌",
        irreversibility: "elastic",
        costOrTrigger: "过关入囊",
      },
      {
        id: "d_192_loc",
        dimension: "location",
        subjectId: "char_lu_zhao",
        fromState: "模型乱写的假起点",
        toState: "验放亭",
        irreversibility: "elastic",
        costOrTrigger: "赴验放亭",
      },
    ],
  });
  const proj = hydrateAndProjectPlanningState({
    cards: [ch192],
    historicalCards: [ch188],
  });
  // Explicit non-placeholder possession fromState is preserved (breaks Auditor-Patcher revert loop)
  assert.equal(
    proj.cards[0].plannedDeltas[0].fromState,
    "已于第189章取得盖验出关引票与清算回执，尚缺验放亭副签抄件",
  );
  // Empty/placeholder possession fromState is still hydrated from previous possession track
  assert.equal(
    proj.cards[0].plannedDeltas[1].fromState,
    "补齐验放亭副签抄件并携全套凭证出关",
  );
  // Single-valued location ALWAYS authoritatively hydrated by host
  assert.equal(proj.cards[0].plannedDeltas[2].fromState, "总账房");
});

test("25. Top-level maxStepJump and minChaptersPerStep on FacetDefinition strictly block 4-tier jumps and rapid breakthroughs", () => {
  const facetWithTopLevelRules = {
    facetKey: "cultivation_rank",
    label: "修为境界",
    targetEntityTypes: ["character"],
    valueType: "ordered_enum",
    orderedValues: [
      "练气初期", "练气中期", "练气后期", "练气圆满",
      "筑基初期", "筑基中期", "筑基后期", "筑基圆满",
      "金丹初期",
    ],
    cardinality: "single",
    // Top-level aliases as emitted by crystallizer in v108
    maxStepJump: 1,
    minChaptersPerStep: 4,
    requireCausalEvent: true,
  };
  const gov = resolveFacetGovernance(facetWithTopLevelRules);
  assert.equal(gov.maxStepJump, 1);
  assert.equal(gov.minChaptersPerStep, 4);
  assert.equal(gov.requireCausalEvent, true);

  const histCh41 = makeLeanCard({
    chapterNumber: 41,
    plannedDeltas: [
      {
        id: "d_41",
        dimension: "facet",
        facetKey: "cultivation_rank",
        subjectId: "char_lu_zhao",
        fromState: "练气圆满",
        toState: "筑基初期",
        irreversibility: "irreversible",
        costOrTrigger: "冬至论道筑基",
      },
    ],
  });
  const jumpCh105 = makeLeanCard({
    chapterNumber: 105,
    arcId: "arc_v3_01",
    plannedDeltas: [
      {
        id: "d_105",
        dimension: "facet",
        facetKey: "cultivation_rank",
        subjectId: "char_lu_zhao",
        fromState: "筑基初期",
        toState: "金丹初期",
        irreversibility: "irreversible",
        costOrTrigger: "跳级结丹",
      },
    ],
  });
  const soonCh43 = makeLeanCard({
    chapterNumber: 43,
    arcId: "arc_v1_06",
    plannedDeltas: [
      {
        id: "d_43",
        dimension: "facet",
        facetKey: "cultivation_rank",
        subjectId: "char_lu_zhao",
        fromState: "筑基初期",
        toState: "筑基中期",
        irreversibility: "irreversible",
        costOrTrigger: "两章后立刻破境",
      },
    ],
  });
  const tpl = getGenreBeatTemplate("solo_progression_v1");
  const reportJump = checkOutlineDryRun([jumpCh105], [], tpl, {
    facetRegistry: [facetWithTopLevelRules],
    historicalCards: [histCh41],
  });
  assert.ok(
    reportJump.violations.some((v) => v.ruleId === "FACET_STEP_OVERFLOW"),
    `Expected FACET_STEP_OVERFLOW, got: ${JSON.stringify(reportJump.violations)}`,
  );
  const reportSoon = checkOutlineDryRun([soonCh43], [], tpl, {
    facetRegistry: [facetWithTopLevelRules],
    historicalCards: [histCh41],
  });
  assert.ok(
    reportSoon.violations.some((v) => v.ruleId === "FACET_STEP_TOO_SOON"),
    `Expected FACET_STEP_TOO_SOON, got: ${JSON.stringify(reportSoon.violations)}`,
  );
});

test("26. Inter-volume time scale gate blocks 350-year collapse while respecting geometric ramps and hour-scale stories, and drift check honors plannedExpectedEndDay", () => {
  const xianxiaHorizon = {
    totalValue: 350,
    unit: "years",
    estimatedTotalDays: 127750,
    startCalendarLabel: "灵历三七八一年",
    rationale: "350年长篇",
    source: "author_given",
  };
  // Vol 4 collapsing to 120 days when phase is 14600d and recommended smooth span is 31690d -> MUST FAIL
  const collapsed = evaluateInterVolumeTimeSpanScale({
    volumePlan: {
      volumeNumber: 4,
      title: "第4卷",
      chapterRange: [145, 192],
      coreConflict: "寒潮",
      timeSpanBudget: {
        expectedStartDay: 984,
        expectedEndDay: 1104,
        startCalendarLabel: "Day 984",
        endCalendarLabel: "Day 1104",
      },
      effectiveFromChapter: 145,
      revisionVersion: 1,
    },
    timeHorizon: xianxiaHorizon,
    phaseEstimatedDays: 14600,
    recommendedTimeSpanDays: 31690,
    isFinalVolume: false,
  });
  assert.equal(collapsed.passed, false);

  // Geometric ramp (7300d phase honored even when linear smooth average is 31690d) -> MUST PASS
  const healthyGeometric = evaluateInterVolumeTimeSpanScale({
    volumePlan: {
      volumeNumber: 3,
      title: "第3卷",
      chapterRange: [97, 144],
      coreConflict: "山门",
      timeSpanBudget: {
        expectedStartDay: 901,
        expectedEndDay: 8201,
        startCalendarLabel: "Day 901",
        endCalendarLabel: "Day 8201",
      },
      effectiveFromChapter: 97,
      revisionVersion: 1,
    },
    timeHorizon: xianxiaHorizon,
    phaseEstimatedDays: 7300,
    recommendedTimeSpanDays: 31690,
    isFinalVolume: false,
  });
  assert.equal(healthyGeometric.passed, true, healthyGeometric.detail);

  // Final volume ending far below 75% of 127750 days -> MUST FAIL
  const shortFinal = evaluateInterVolumeTimeSpanScale({
    volumePlan: {
      volumeNumber: 6,
      title: "终卷",
      chapterRange: [251, 300],
      coreConflict: "飞升",
      timeSpanBudget: {
        expectedStartDay: 30000,
        expectedEndDay: 60000,
        startCalendarLabel: "Day 30000",
        endCalendarLabel: "Day 60000",
      },
      effectiveFromChapter: 251,
      revisionVersion: 1,
    },
    timeHorizon: xianxiaHorizon,
    phaseEstimatedDays: 30000,
    recommendedTimeSpanDays: 97750,
    isFinalVolume: true,
  });
  assert.equal(shortFinal.passed, false);

  // Hour-scale closed dungeon (12 hours) -> exempted & PASS
  const hourDungeon = evaluateInterVolumeTimeSpanScale({
    volumePlan: {
      volumeNumber: 2,
      title: "下半夜",
      chapterRange: [11, 20],
      coreConflict: "逃脱",
      timeSpanBudget: {
        expectedStartDay: 1,
        expectedEndDay: 1,
        startCalendarLabel: "06:00",
        endCalendarLabel: "12:00",
      },
      effectiveFromChapter: 11,
      revisionVersion: 1,
    },
    timeHorizon: {
      totalValue: 12,
      unit: "hours",
      estimatedTotalDays: 1,
      startCalendarLabel: "00:00",
      rationale: "12小时限时副本",
      source: "author_given",
    },
    phaseEstimatedDays: 1,
    recommendedTimeSpanDays: 1,
  });
  assert.equal(hourDungeon.passed, true);

  // End-of-volume drift check honors original `plannedExpectedEndDay` even after `syncVolumeActualEndDay`
  const drift = evaluateTimeBudgetDrift({
    currentChapter: 96,
    storyTime: { day: 899, label: "Day 899" },
    timeHorizon: xianxiaHorizon,
    volumePlan: {
      volumeNumber: 2,
      title: "第2卷",
      chapterRange: [49, 96],
      coreConflict: "疫驿",
      plannedExpectedEndDay: 2913,
      actualEndDay: 899,
      timeSpanBudget: {
        expectedStartDay: 359,
        expectedEndDay: 899,
        startCalendarLabel: "Day 359",
        endCalendarLabel: "Day 899",
      },
      effectiveFromChapter: 49,
      revisionVersion: 1,
    },
    isArcBoundary: true,
  });
  assert.equal(drift.severity, "hard_drift", JSON.stringify(drift));
});

test("27. Conflict engine cooldown blocks consecutive same engine AND 3-arc same-family ping-pong (cerebral lock-in)", () => {
  const mkArc = (arcId, range, conflictEngine, protagonistOutcome = "costly_advance") => ({
    arcId,
    volumeNumber: 1,
    title: arcId,
    chapterRange: range,
    coreProblem: "核心冲突",
    expectedPayoffForeshadowingIds: [],
    expectedPlantForeshadowingTitles: [],
    exitGoal: "出幕",
    conflictEngine,
    protagonistOutcome,
    effectiveFromChapter: range[0],
    revisionVersion: 1,
  });

  // Arc 1 = investigation -> Arc 2 = investigation MUST FAIL
  const arc1 = mkArc("arc_v1_01", [1, 8], "investigation");
  const guard2 = computeConflictEngineGuards({
    allPreviousArcs: [arc1],
    currentVolumeArcs: [arc1],
    templateId: "solo_progression_v1",
  });
  assert.ok(guard2.bannedEnginesForNextArc.includes("investigation"));
  const sameEngineRes = evaluateArcConflictEngineCompliance({
    arc: mkArc("arc_v1_02", [9, 16], "investigation"),
    guard: guard2,
    currentVolumeArcs: [arc1],
    templateId: "solo_progression_v1",
  });
  assert.equal(sameEngineRes.passed, false);

  // Arc 1 = investigation (cerebral) -> Arc 2 = negotiation_politics (cerebral)
  // -> Arc 3 = investigation (3rd consecutive cerebral!) MUST BE BLOCKED by macro-family cap!
  const arc2 = mkArc("arc_v1_02", [9, 16], "negotiation_politics");
  const guard3 = computeConflictEngineGuards({
    allPreviousArcs: [arc1, arc2],
    currentVolumeArcs: [arc1, arc2],
    templateId: "solo_progression_v1",
  });
  assert.ok(guard3.bannedFamiliesForNextArc.includes("cerebral"));
  assert.ok(guard3.bannedEnginesForNextArc.includes("investigation"));
  assert.ok(guard3.bannedEnginesForNextArc.includes("negotiation_politics"));
  const pingPongRes = evaluateArcConflictEngineCompliance({
    arc: mkArc("arc_v1_03", [17, 26], "investigation"),
    guard: guard3,
    currentVolumeArcs: [arc1, arc2],
    templateId: "solo_progression_v1",
  });
  assert.equal(pingPongRes.passed, false);

  // Jumping into kinetic family (expedition_discovery) MUST PASS
  const kineticRes = evaluateArcConflictEngineCompliance({
    arc: mkArc("arc_v1_03", [17, 26], "expedition_discovery", "decisive_win"),
    guard: guard3,
    currentVolumeArcs: [arc1, arc2],
    templateId: "solo_progression_v1",
  });
  assert.equal(kineticRes.passed, true, kineticRes.detail);
});

test("28. Volume diversity enforces >=3 distinct engines, >=2 macro families, and non-monotone protagonistOutcome on closing arc", () => {
  const mkArc = (arcId, range, conflictEngine, protagonistOutcome) => ({
    arcId,
    volumeNumber: 1,
    title: arcId,
    chapterRange: range,
    coreProblem: "冲突",
    expectedPayoffForeshadowingIds: [],
    expectedPlantForeshadowingTitles: [],
    exitGoal: "出幕",
    conflictEngine,
    protagonistOutcome,
    effectiveFromChapter: range[0],
    revisionVersion: 1,
  });

  // 3 arcs alternating only 2 kinetic engines (all costly_advance)
  const prev3 = [
    mkArc("arc_v1_01", [1, 10], "survival_escape", "costly_advance"),
    mkArc("arc_v1_02", [11, 20], "direct_confrontation", "costly_advance"),
    mkArc("arc_v1_03", [21, 30], "survival_escape", "costly_advance"),
  ];
  const guard4 = computeConflictEngineGuards({
    allPreviousArcs: prev3,
    currentVolumeArcs: prev3,
    templateId: "solo_progression_v1",
  });
  // Trying 4th arc as direct_confrontation + costly_advance fails BOTH engine diversity (<3), family diversity (<2), and monotone outcome
  const fail4 = evaluateArcConflictEngineCompliance({
    arc: mkArc("arc_v1_04", [31, 40], "direct_confrontation", "costly_advance"),
    guard: guard4,
    currentVolumeArcs: prev3,
    isClosingArcInVolume: true,
    templateId: "solo_progression_v1",
  });
  assert.equal(fail4.passed, false);
  assert.ok(fail4.violations.length >= 2, JSON.stringify(fail4.violations));

  // Switching to trial_competition (character_arena family, 3rd distinct engine) + decisive_win passes cleanly
  const pass4 = evaluateArcConflictEngineCompliance({
    arc: mkArc("arc_v1_04", [31, 40], "trial_competition", "decisive_win"),
    guard: guard4,
    currentVolumeArcs: prev3,
    isClosingArcInVolume: true,
    templateId: "solo_progression_v1",
  });
  assert.equal(pass4.passed, true, pass4.detail);
});

test("29. Cross-volume primaryConflictEngine cooldown blocks back-to-back repeats, 3rd same-family volume, and identical opening arc engine", () => {
  const mkVol = (num, primaryConflictEngine) => ({
    volumeNumber: num,
    title: `Vol ${num}`,
    chapterRange: [(num - 1) * 45 + 1, num * 45],
    coreConflict: "主矛盾",
    climaxTarget: "高潮",
    facetCaps: {},
    primaryConflictEngine,
    effectiveFromChapter: (num - 1) * 45 + 1,
    revisionVersion: 1,
  });
  const mkArc = (arcId, vol, range, conflictEngine) => ({
    arcId,
    volumeNumber: vol,
    title: arcId,
    chapterRange: range,
    coreProblem: "冲突",
    expectedPayoffForeshadowingIds: [],
    expectedPlantForeshadowingTitles: [],
    exitGoal: "出幕",
    conflictEngine,
    effectiveFromChapter: range[0],
    revisionVersion: 1,
  });

  const v1 = mkVol(1, "investigation");
  const v2 = mkVol(2, "negotiation_politics");
  const v2Close = mkArc("arc_v2_05", 2, [81, 90], "direct_confrontation");

  // Vol 3 trying cerebral again (investigation) AND repeating closing arc direct_confrontation MUST FAIL
  const badV3 = evaluateVolumeConflictEngineCompliance({
    volume: mkVol(3, "investigation"),
    initialArcs: [
      mkArc("arc_v3_01", 3, [91, 99], "direct_confrontation"),
      mkArc("arc_v3_02", 3, [100, 108], "direct_confrontation"),
    ],
    previousVolumes: [v1, v2],
    previousClosingArc: v2Close,
    templateId: "solo_progression_v1",
  });
  assert.equal(badV3.passed, false);
  assert.equal(badV3.violations.length, 3, JSON.stringify(badV3.violations));

  // Vol 3 switching to expedition_discovery with distinct opening arcs passes
  const goodV3 = evaluateVolumeConflictEngineCompliance({
    volume: mkVol(3, "expedition_discovery"),
    initialArcs: [
      mkArc("arc_v3_01", 3, [91, 99], "expedition_discovery"),
      mkArc("arc_v3_02", 3, [100, 108], "trial_competition"),
    ],
    previousVolumes: [v1, v2],
    previousClosingArc: v2Close,
    templateId: "solo_progression_v1",
  });
  assert.equal(goodV3.passed, true, goodV3.detail);
});

test("30. romance_v1 relaxes relational_dilemma to 2 consecutive arcs, and arc schema normalizes case/hyphen tokens cleanly", () => {
  const arc1 = {
    arcId: "arc_v1_01",
    volumeNumber: 1,
    title: "初遇",
    chapterRange: [1, 8],
    coreProblem: "相识",
    expectedPayoffForeshadowingIds: [],
    expectedPlantForeshadowingTitles: [],
    exitGoal: "升温",
    conflictEngine: "relational_dilemma",
    effectiveFromChapter: 1,
    revisionVersion: 1,
  };
  const guardRom = computeConflictEngineGuards({
    allPreviousArcs: [arc1],
    currentVolumeArcs: [arc1],
    templateId: "romance_v1",
  });
  assert.equal(guardRom.bannedEnginesForNextArc.includes("relational_dilemma"), false);

  const schemaRes = validateArcPlanOutput({
    arcPlan: {
      arcId: "arc_v1_02",
      volumeNumber: 1,
      title: "第二幕",
      chapterRange: [9, 16],
      coreProblem: "探索古修遗府",
      conflictEngine: "Expedition-Discovery",
      protagonistOutcome: "Decisive-Win",
      exitGoal: "破禁夺宝",
      requiredDeltas: [
        { id: "d1", dimension: "location", subjectId: "char_a", toState: "秘境", irreversibility: "irreversible", costOrTrigger: "入谷" },
        { id: "d2", dimension: "possession", subjectId: "char_a", toState: "残卷", irreversibility: "irreversible", costOrTrigger: "破阵" },
        { id: "d3", dimension: "knowledge", subjectId: "char_a", trackKey: "t1", toState: "知悉", toStateKey: "aware", irreversibility: "info_shift", costOrTrigger: "解读" },
      ],
      emotionCurve: [
        { chapterNumber: 9, primaryEmotion: "紧张", intensity: 3, readerPayoff: "入局" },
        { chapterNumber: 10, primaryEmotion: "惊奇", intensity: 4, readerPayoff: "见奇观" },
        { chapterNumber: 11, primaryEmotion: "畅快", intensity: 5, readerPayoff: "破局" },
      ],
      stageRotation: { allowedStageIds: ["loc_1"], maxConsecutiveSameStage: 2 },
      timeSpanBudget: { expectedStartDay: 10, expectedEndDay: 40, startCalendarLabel: "D10", endCalendarLabel: "D40" },
    },
  });
  assert.equal(schemaRes.ok, true, JSON.stringify(schemaRes));
  assert.equal(schemaRes.value.arcPlan.conflictEngine, "expedition_discovery");
  assert.equal(schemaRes.value.arcPlan.protagonistOutcome, "decisive_win");
});

test("31. DiegeticGrammar contract renders world texture & anachronism blacklist, and Genesis SlotGate rejects missing diegeticGrammar or duplicate Arc 1/2 engines", () => {
  const rendered = renderArcTextureAndEngineContract({
    arc: {
      arcId: "arc_v2_01",
      volumeNumber: 2,
      title: "毒瘴寒潭",
      chapterRange: [49, 57],
      coreProblem: "秘境寻灵药",
      expectedPayoffForeshadowingIds: [],
      expectedPlantForeshadowingTitles: [],
      exitGoal: "夺丹脱身",
      conflictEngine: "expedition_discovery",
      protagonistOutcome: "decisive_win",
      effectiveFromChapter: 49,
      revisionVersion: 1,
    },
    worldMediumAnchor: "古典修真世界，实力、灵脉与寿元决定话语权",
    diegeticGrammar: {
      nativeConflictVehicles: ["古修秘境禁制", "宗门灵脉争夺", "丹器阵符斗法"],
      anachronismBlacklist: ["现代金融联保赔付/配额合同", "工商批号留样/赛博节点接口"],
      nativeBreakthroughPath: "功法体悟与生死斗法",
    },
  });
  assert.ok(rendered.includes('engine="expedition_discovery"'));
  assert.ok(rendered.includes("古修秘境禁制"));
  assert.ok(rendered.includes("现代金融联保赔付"));

  // Minimal Genesis draft missing diegeticGrammar & duplicating Arc 1/2 conflictEngine
  const badDraft = {
    effectiveFromChapter: 0,
    authorProfile: {
      coreHooks: ["凡人药徒逆天改命"],
      taboos: [],
      narrativePerspective: "第三人称限制视角",
      pacingPreference: "强节拍",
      romancePolicy: "双线独立",
      toneBenchmarks: ["沉稳"],
      targetTotalChapters: 300,
      targetChapterWords: { min: 2500, max: 3500 },
      updatedAtChapter: 0,
      templateId: "solo_progression_v1",
      readerContract: {
        logline: "药徒修仙",
        coreEmotionalPayoff: "步步破境",
        highlightScenes: ["秘境夺丹"],
        toneBenchmarks: ["古朴"],
        tabooDirectivePairs: [],
      },
    },
    constitution: { worldLaws: ["灵气有限"], scaleAnchors: [], protagonistCore: [], styleGuide: [], taboos: [], updatedAtChapter: 0 },
    facetRegistry: [],
    bookRoadmap: { coreTheme: "求道", endgameVision: "渡劫", majorMysteries: [], phases: [], updatedAtChapter: 0, templateId: "solo_progression_v1" },
    volumePlans: [{ volumeNumber: 1, title: "第一卷", chapterRange: [1, 48], coreConflict: "起步", climaxTarget: "筑基", facetCaps: {}, primaryConflictEngine: "investigation", effectiveFromChapter: 0, revisionVersion: 1 }],
    arcPlans: [
      { arcId: "arc_v1_01", volumeNumber: 1, title: "第一幕", chapterRange: [1, 8], coreProblem: "a", expectedPayoffForeshadowingIds: [], expectedPlantForeshadowingTitles: [], exitGoal: "b", conflictEngine: "investigation", effectiveFromChapter: 0, revisionVersion: 1 },
      { arcId: "arc_v1_02", volumeNumber: 1, title: "第二幕", chapterRange: [9, 16], coreProblem: "c", expectedPayoffForeshadowingIds: [], expectedPlantForeshadowingTitles: [], exitGoal: "d", conflictEngine: "investigation", effectiveFromChapter: 0, revisionVersion: 1 },
    ],
    seedEntities: [],
    seedFacts: [],
    seedForeshadowing: [],
    seedWikiPages: [],
  };
  const gate = evaluateGenesisSlotGate(badDraft, { templateId: "solo_progression_v1" });
  assert.ok(gate.missingSlotIds.includes("diegetic_grammar"));
  assert.ok(gate.missingSlotIds.includes("conflict_engine_rotation"));
});

test("32. KeyEvent requiredDeltaTarget matches deltas when policy omits facetKey (uses trackKey) or prefixes custom_facet:<key>=<val>", () => {
  const arc = {
    arcId: "arc_v1_01",
    volumeNumber: 1,
    title: "第一幕",
    chapterRange: [1, 3],
    coreProblem: "破围",
    expectedPayoffForeshadowingIds: [],
    expectedPlantForeshadowingTitles: [],
    exitGoal: "脱险",
    effectiveFromChapter: 1,
    revisionVersion: 1,
  };
  const cards = [
    {
      chapterNumber: 1,
      arcId: "arc_v1_01",
      workingTitle: "雨夜破围",
      stageId: "stage_inn",
      conflictType: "survival_escape",
      summary: "陈渡护匣突围肩头受刀伤",
      participantIds: ["char_chendu"],
      povEntityId: "char_chendu",
      timeFlowMode: "continuous_cluster",
      targetStoryTime: { day: 1, period: "night", label: "第1天夜" },
      keyEventKey: "rainy_night_inn_breakout",
      keyEventBeatNote: "证明实体代价",
      plannedDeltas: [
        {
          id: "d_ch1_1",
          dimension: "facet",
          facetKey: "physical_condition",
          trackKey: "physical_condition",
          subjectId: "char_chendu",
          fromState: "hale",
          toState: "custom_facet:physical_condition=wounded",
          toStateKey: "custom_facet:physical_condition=wounded",
          irreversibility: "irreversible",
          costOrTrigger: "护匣滚落石阶时肩头挨刀",
        },
      ],
    },
    {
      chapterNumber: 2,
      arcId: "arc_v1_01",
      workingTitle: "茶棚听风",
      stageId: "stage_tea",
      conflictType: "investigation",
      summary: "陈渡起疑追兵另有主使",
      participantIds: ["char_chendu"],
      povEntityId: "char_chendu",
      timeFlowMode: "continuous_cluster",
      targetStoryTime: { day: 2, period: "morning", label: "第2天晨" },
      keyEventKey: "tea_shed_rumor_trade",
      keyEventBeatNote: "情报交换",
      plannedDeltas: [
        {
          id: "d_ch2_1",
          dimension: "knowledge",
          facetKey: "truth_knowledge",
          trackKey: "truth_knowledge",
          subjectId: "char_chendu",
          fromState: "aware",
          toState: "suspected",
          toStateKey: "suspected",
          irreversibility: "info_shift",
          costOrTrigger: "换出腰牌不归本县的消息",
        },
      ],
    },
    {
      chapterNumber: 3,
      arcId: "arc_v1_01",
      workingTitle: "沉旗诱敌",
      stageId: "stage_dock",
      conflictType: "survival_escape",
      summary: "陈渡沉毁镖旗诱走追兵",
      participantIds: ["char_chendu"],
      povEntityId: "char_chendu",
      timeFlowMode: "continuous_cluster",
      targetStoryTime: { day: 3, period: "night", label: "第3天夜" },
      keyEventKey: "manure_boat_concealment",
      keyEventBeatNote: "有代价脱险",
      plannedDeltas: [
        {
          id: "d_ch3_1",
          dimension: "facet",
          facetKey: "escort_flag",
          trackKey: "escort_flag",
          subjectId: "char_chendu",
          fromState: "held",
          toState: "custom_facet:escort_flag=lost",
          toStateKey: "custom_facet:escort_flag=lost",
          irreversibility: "irreversible",
          costOrTrigger: "镖旗沉水磨烂再无法用",
        },
      ],
    },
  ];
  const report = checkOutlineDryRun(
    cards,
    [arc],
    getGenreBeatTemplate("solo_progression_v1"),
    {
      keyEventPolicies: [
      {
        eventKey: "rainy_night_inn_breakout",
        allowedChapterRanges: [[1, 3]],
        maxOccurrences: 1,
        requiredConflictTypes: ["survival_escape"],
        requiredDeltaTarget: {
          subjectId: "char_chendu",
          dimension: "facet",
          toState: "custom_facet:physical_condition=wounded",
          trackKey: "physical_condition",
        },
      },
      {
        eventKey: "tea_shed_rumor_trade",
        allowedChapterRanges: [[1, 3]],
        maxOccurrences: 1,
        requiredConflictTypes: ["investigation"],
        requiredDeltaTarget: {
          subjectId: "char_chendu",
          dimension: "knowledge",
          toState: "suspected",
          trackKey: "truth_knowledge",
        },
      },
      {
        eventKey: "manure_boat_concealment",
        allowedChapterRanges: [[1, 3]],
        maxOccurrences: 1,
        requiredConflictTypes: ["survival_escape"],
        requiredDeltaTarget: {
          subjectId: "char_chendu",
          dimension: "standing",
          toState: "custom_facet:escort_flag=lost",
          trackKey: "escort_flag",
        },
      },
    ],
  });
  const keyEventTargetMismatch = report.violations.filter(
    (v) => v.ruleId === "KEY_EVENT_DELTA_TARGET_MISMATCH",
  );
  assert.equal(keyEventTargetMismatch.length, 0, JSON.stringify(keyEventTargetMismatch));

  // Also test dimension="custom_facet:<key>" alias (e.g. romantic_tension / knowledge_state)
  const reportDimAlias = checkOutlineDryRun(
    [
      {
        chapterNumber: 1,
        arcId: "arc_v1_01",
        workingTitle: "雨檐重逢",
        stageId: "stage_shop",
        conflictType: "relational_dilemma",
        summary: "雨檐下共撑旧伞",
        participantIds: ["char_lin_yu"],
        povEntityId: "char_lin_yu",
        timeFlowMode: "continuous_cluster",
        targetStoryTime: { day: 1, period: "evening", label: "第1天傍晚" },
        keyEventKey: "ev_reunion_rain_eave",
        keyEventBeatNote: "雨檐重逢",
        plannedDeltas: [
          {
            id: "d_ch1_r",
            dimension: "facet",
            facetKey: "romantic_tension",
            trackKey: "romantic_tension",
            subjectId: "char_lin_yu",
            fromState: "1",
            toState: "3",
            toStateKey: "3",
            irreversibility: "irreversible",
            costOrTrigger: "共撑旧伞谁都没先松手",
          },
        ],
      },
      {
        chapterNumber: 2,
        arcId: "arc_v1_01",
        workingTitle: "旧书夹层",
        stageId: "stage_shop",
        conflictType: "investigation",
        summary: "发现旧测绘图残页",
        participantIds: ["char_shen_nian"],
        povEntityId: "char_shen_nian",
        timeFlowMode: "continuous_cluster",
        targetStoryTime: { day: 2, period: "morning", label: "第2天晨" },
        keyEventKey: "ev_old_map_foreshadow",
        keyEventBeatNote: "留下测绘图伏笔",
        plannedDeltas: [
          {
            id: "d_ch2_k",
            dimension: "knowledge",
            facetKey: "knowledge_state",
            trackKey: "knowledge_state",
            subjectId: "char_shen_nian",
            fromState: "未知",
            toState: "怀疑夹层是测绘图残页",
            toStateKey: "suspected",
            irreversibility: "info_shift",
            costOrTrigger: "摸出折痕不同的旧纸",
          },
        ],
      },
    ],
    [{ ...arc, chapterRange: [1, 2] }],
    getGenreBeatTemplate("romance_v1"),
    {
      keyEventPolicies: [
        {
          eventKey: "ev_reunion_rain_eave",
          allowedChapterRanges: [[1, 2]],
          maxOccurrences: 1,
          requiredConflictTypes: ["relational_dilemma"],
          requiredDeltaTarget: {
            subjectId: "char_lin_yu",
            dimension: "custom_facet:romantic_tension",
            toState: "3",
          },
        },
        {
          eventKey: "ev_old_map_foreshadow",
          allowedChapterRanges: [[1, 3]],
          maxOccurrences: 1,
          requiredConflictTypes: ["investigation"],
          requiredDeltaTarget: {
            subjectId: "char_shen_nian",
            dimension: "custom_facet:knowledge_state",
            toState: "suspected",
          },
        },
      ],
    },
  );
  const dimMismatch = reportDimAlias.violations.filter(
    (v) => v.ruleId === "KEY_EVENT_DELTA_TARGET_MISMATCH",
  );
  assert.equal(dimMismatch.length, 0, JSON.stringify(dimMismatch));
});
