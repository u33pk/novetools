import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDeterministicFallbackSegments,
  buildStyleRendererPrompt,
  detectChapterCrossSegmentRepeats,
  evaluateSegmentL0Gate,
  extractCleanPrevTail,
  HybridStyleRenderer,
} from "../dist/index.js";

const BASE_CONFIG = {
  mode: "seed_integrated",
  cluster: "style_zhanghui",
  localSeed: {
    baseUrl: "http://127.0.0.1:8000/v1",
    modelId: "style-zhanghui",
    apiMode: "chat",
    seedCount: 3,
    baseSeed: 42,
  },
  targetCharsRange: [150, 320],
  maxRepairAttempts: 2,
  enableSystemOneGuard: true,
};

const CLEAN_SEG1 =
  "夜色沉沉，雨点顺着旧盐仓的瓦檐往下砸，墙外那两盏雾灯被水汽裹得只剩昏黄一团。陈渡拉着林晚伏在墙角废弃木箱后头，眼睛盯着墙头巡逻哨的灯笼光影，心里默数着换岗的工夫。林晚凑到他耳边，声音压得极低，说账房就在西侧二楼，今晚贺三爷的人加了一倍岗哨，等会儿换岗的空当至多只有一刻钟。陈渡微微颔首，把腰间铁钩往掌心里紧了紧，只等墙头脚步挪开。";

const CLEAN_SEG2 =
  "墙头巡哨刚转过拐角，陈渡借着浓雾贴着潮湿墙根滑了过去，把铁钩探进排水暗格的锈缝里使劲一撬，铁条咯吱一声松了半寸。林晚紧跟着弯腰钻进院里，反手将暗格严严实实复位，连半点新撬痕也没留。院中堆着几座盖满油布的盐垛，两人借着油布阴影屏息绕行，一前一后摸到了西楼楼梯口旁，只听里头隐约传来两个伙计碰碗喝酒与发牢骚的动静。";

test("1. L0 gate blocks body chapter clichés (却说/再说/正是：/且看下文) while allowing natural prose", () => {
  const dirtyBody =
    "却说陈渡与阿禾伏在草席底下，听着岸上官差叫骂，大气也不敢出一口。船老大把长篙一撑，那运粪船便顺水溜进芦荡深处，岸上追兵哪里追得上。船头芦叶擦得沙沙作响，河面黑沉沉的，一时也看不清前头水道。正是：一篙撑出是非场，且看下文分解。";
  const res = evaluateSegmentL0Gate(dirtyBody, {
    segmentPos: "body",
    entities: ["陈渡", "阿禾"],
    beats: ["陈渡与阿禾伏在草席下", "船老大撑船进芦荡"],
    targetCharsRange: [80, 320],
  });
  assert.equal(res.passed, false);
  assert.ok(res.bodyClicheHits.some((h) => h.includes("却说")));
  assert.ok(res.bodyClicheHits.some((h) => h.includes("正是")));
  assert.ok(res.bodyClicheHits.some((h) => h.includes("且看下文")));

  const openRes = evaluateSegmentL0Gate(
    "却说那夜雨势正急，陈渡拉着林晚伏在旧盐仓墙角木箱后头，眼睛盯着墙头灯笼光影。林晚低声告诉陈渡，账房在西侧二楼，今晚贺三爷加了一倍岗哨，动手只有一刻钟空当。两人不再多言，只等巡哨转弯。",
    {
      segmentPos: "chapter_open",
      entities: ["陈渡", "林晚", "旧盐仓"],
      beats: ["陈渡和林晚伏在旧盐仓墙角", "林晚说账房在西侧二楼，只有一刻钟空当"],
      targetCharsRange: [80, 320],
    },
  );
  assert.equal(openRes.bodyClicheHits.length, 0);
  assert.equal(openRes.passed, true);
});

test("2. L0 gate catches >=10 char cross-segment verbatim repeat even with punctuation changes and intra-segment duplicate", () => {
  const prev =
    "四野静悄悄的，只有芦苇丛中水鸟扑啦啦响了几声罢了。船老大把篙一收，指着前头白鹤埠。";
  const repeatedNext =
    "此时将近四更，四野静悄悄的！只有芦苇丛中水鸟扑啦啦响了几声罢了。陈渡扶着阿禾踏上石阶，摸了摸怀里的青铜秘钥和账册，心里这才踏实下来，领着阿禾拐进了冷清的雨巷。";
  const res = evaluateSegmentL0Gate(repeatedNext, {
    segmentPos: "body",
    entities: ["陈渡", "阿禾", "青铜秘钥"],
    beats: ["陈渡扶阿禾上岸", "摸怀里的青铜秘钥进雨巷"],
    prevSegmentText: prev,
    targetCharsRange: [60, 320],
  });
  assert.equal(res.passed, false);
  assert.ok(res.violations.some((v) => v.code === "CROSS_SEGMENT_VERBATIM_REPEAT"));
  assert.ok(res.crossSegmentRepeats.length >= 1);

  const intraDup =
    "陈渡屏息敛气蹲在柴堆之后只把青铜秘钥按在怀中，阿禾递来船票嘱他三更离埠。两人商议妥当，陈渡屏息敛气蹲在柴堆之后只把青铜秘钥按在怀中，等外头脚步声远去。";
  const intraRes = evaluateSegmentL0Gate(intraDup, {
    segmentPos: "body",
    entities: ["陈渡", "阿禾", "青铜秘钥"],
    beats: ["阿禾递来船票", "陈渡守住青铜秘钥"],
    targetCharsRange: [60, 320],
  });
  assert.ok(intraRes.violations.some((v) => v.code === "INTRA_SEGMENT_VERBATIM_REPEAT"));
});

test("3. L0 gate catches length overflow/underflow, broken quotes, tag leaks, missing beat entities, and classic name leaks", () => {
  const broken =
    "[正文] 贺三爷冷笑一声，道：“你以为能跑掉吗？武松在门外守着呢，陆照根本走不出盐仓";
  const res = evaluateSegmentL0Gate(broken, {
    segmentPos: "body",
    entities: ["陈渡", "贺三爷"],
    beats: ["贺三爷威胁陈渡"],
    targetCharsRange: [150, 320],
  });
  assert.equal(res.passed, false);
  const codes = new Set(res.violations.map((v) => v.code));
  assert.ok(codes.has("FORMAT_OR_QUOTE_BROKEN"));
  assert.ok(codes.has("LENGTH_OUT_OF_RANGE"));
  assert.ok(codes.has("WHITELIST_ENTITY_CORRUPTED"));
  assert.ok(res.missingRequiredEntities.includes("陈渡"));
  assert.ok(res.leakedClassicNames.includes("武松"));
});

test("4. extractCleanPrevTail and buildStyleRendererPrompt preserve exact format and clamp safely under max_model_len", () => {
  const tail = extractCleanPrevTail(CLEAN_SEG1, 80, 120);
  assert.ok(tail.length >= 60 && tail.length <= 125);
  const prompt = buildStyleRendererPrompt({
    cluster: "style_zhanghui",
    segment: {
      id: "B02",
      segmentPos: "body",
      tone: "潜行试探",
      entities: ["陈渡", "林晚", "排水暗格", "铁钩"],
      beats: ["陈渡撬松排水暗格。", "林晚钻入院内并复位暗格。"],
      storyState: {
        time: "三更",
        location: "旧盐仓外墙",
        pov: "陈渡",
        establishedFacts: ["A".repeat(400)],
      },
    },
    prevTail: "B".repeat(400),
    targetCharsRange: [150, 320],
  });
  assert.ok(prompt.startsWith("<|style:style_zhanghui|>\n[位置] body\n"));
  assert.ok(prompt.includes("[长度] 150–320字"));
  assert.ok(prompt.endsWith("[正文]\n"));
  assert.ok(prompt.length < 900, `Expected clamped prompt < 900 chars, got ${prompt.length}`);
});

test("5. HybridStyleRenderer (seed_integrated) triggers targeted repair on L0 + JEV + Fact failure and threads clean tail", async () => {
  const seenPrevTails = [];
  const repairPromptsSeen = [];
  let seg2Calls = 0;

  const mockSampler = {
    async sampleSeeds({ prompt }) {
      const m = prompt.match(/\[前文\] ([^\n]+)/);
      seenPrevTails.push(m ? m[1] : "");
      return {
        modelId: "style-zhanghui",
        elapsedMs: 12,
        candidates: [
          { seedIndex: 0, seed: 42, text: CLEAN_SEG1 },
          { seedIndex: 1, seed: 43, text: CLEAN_SEG2 },
        ],
      };
    },
  };

  const mockIntegrator = {
    async integrate(input) {
      if (input.segment.id === "B01") {
        return { text: CLEAN_SEG1, selectedSeedIndex: 0, modelId: "mimo-v2.6-pro" };
      }
      seg2Calls += 1;
      if (seg2Calls === 1) {
        // Attempt 1 intentionally leaks a body cliché AND a physical absurdity
        return {
          text: "却说墙头巡哨刚转过拐角，陈渡贴着墙根滑了过去，用铁钩撬松了排水暗格。林晚紧跟钻进院内复位暗格，两人借着油布阴影绕向西楼楼梯口，听见灯笼照地的声音，正是：暗格无声潜入去。",
          selectedSeedIndex: 0,
          modelId: "mimo-v2.6-pro",
        };
      }
      repairPromptsSeen.push(input.repairContext);
      return { text: CLEAN_SEG2, selectedSeedIndex: 1, modelId: "mimo-v2.6-pro" };
    },
  };

  const mockDecision = {
    isEnabled: () => true,
    async auditRenderedSegmentWithSystemOne({ segmentText }) {
      if (segmentText.includes("灯笼照地的声音")) {
        return {
          passed: false,
          physicalAbsurdityProb: 0.91,
          flags: [
            {
              code: "PHYSICAL_ABSURDITY",
              probability: 0.91,
              threshold: 0.65,
              diagnostic: "[JEV 常识/物理荒谬 p=0.91] 听见灯笼照地的声音违背常识",
            },
          ],
        };
      }
      return { passed: true, physicalAbsurdityProb: 0.05, flags: [] };
    },
  };

  const mockFactJudge = {
    async judge({ segment }) {
      return {
        passed: true,
        beatResults: segment.beats.map((_, i) => ({ beatIndex: i + 1, covered: true })),
        absurdityIssues: [],
        contradictionIssues: [],
      };
    },
  };

  const renderer = new HybridStyleRenderer({
    config: BASE_CONFIG,
    seedSampler: mockSampler,
    integrator: mockIntegrator,
    decisionProvider: mockDecision,
    factJudge: mockFactJudge,
  });

  const res = await renderer.renderSegments({
    segments: [
      {
        id: "B01",
        segmentPos: "chapter_open",
        tone: "平缓铺垫",
        entities: ["陈渡", "林晚", "旧盐仓", "雾灯"],
        beats: ["陈渡和林晚伏在旧盐仓墙角木箱后", "林晚说账房在西侧二楼，只有一刻钟空当"],
      },
      {
        id: "B02",
        segmentPos: "body",
        tone: "潜行试探",
        entities: ["陈渡", "林晚", "排水暗格", "铁钩"],
        beats: ["陈渡用铁钩撬松排水暗格", "林晚钻进院内并复位暗格", "两人绕向西楼楼梯口"],
      },
    ],
  });

  assert.equal(seg2Calls, 2);
  assert.equal(repairPromptsSeen.length, 1);
  assert.ok(repairPromptsSeen[0].issues.some((i) => i.includes("BODY_CHAPTER_CLICHE")));
  assert.ok(repairPromptsSeen[0].issues.some((i) => i.includes("常识/物理荒谬")));
  assert.equal(res.report.bodyClicheLeakCount, 0);
  assert.equal(res.report.crossSegmentRepeatCount, 0);
  assert.equal(res.report.inLengthRangeCount, 2);
  assert.equal(res.report.factPassedCount, 2);
  assert.equal(seenPrevTails[0], "（章首无前文）");
  assert.ok(seenPrevTails[1].includes("陈渡微微颔首"), "Segment 2 must slide from Segment 1 passed prose");
});

test("6. HybridStyleRenderer (select_first_with_fallback) adopts clean local seed with 0 integrator calls and falls back only when needed", async () => {
  let integratorCalls = 0;

  const renderer = new HybridStyleRenderer({
    config: { ...BASE_CONFIG, mode: "select_first_with_fallback" },
    seedSampler: {
      async sampleSeeds({ prompt }) {
        const isFirst = prompt.includes("[位置] chapter_open");
        return {
          modelId: "style-zhanghui",
          elapsedMs: 10,
          candidates: isFirst
            ? [{ seedIndex: 0, seed: 42, text: CLEAN_SEG1 }]
            : [{ seedIndex: 0, seed: 52, text: "却说太短了。" }],
        };
      },
    },
    integrator: {
      async integrate() {
        integratorCalls += 1;
        return { text: CLEAN_SEG2, selectedSeedIndex: 0, modelId: "mimo-v2.6-pro" };
      },
    },
    factJudge: {
      async judge({ segment }) {
        return {
          passed: true,
          beatResults: segment.beats.map((_, i) => ({ beatIndex: i + 1, covered: true })),
          absurdityIssues: [],
          contradictionIssues: [],
        };
      },
    },
  });

  const res = await renderer.renderSegments({
    segments: [
      {
        id: "B01",
        segmentPos: "chapter_open",
        tone: "平缓铺垫",
        entities: ["陈渡", "林晚", "旧盐仓", "雾灯"],
        beats: ["陈渡和林晚伏在旧盐仓墙角木箱后", "林晚说账房在西侧二楼"],
      },
      {
        id: "B02",
        segmentPos: "body",
        tone: "潜行试探",
        entities: ["陈渡", "林晚", "排水暗格", "铁钩"],
        beats: ["陈渡用铁钩撬松排水暗格", "林晚钻进院内并复位暗格"],
      },
    ],
  });

  assert.equal(res.report.localDirectAdoptedCount, 1);
  assert.equal(integratorCalls, 1, "Only the failed segment should call the external integrator");
  assert.equal(res.segments[0].telemetry.source, "local_direct");
  assert.equal(res.segments[1].telemetry.source, "seed_integrated");
});

test("7. HybridStyleRenderer (local_only) runs local repair prompt with zero cloud integrator", async () => {
  const seenPrompts = [];
  let callIdx = 0;

  const renderer = new HybridStyleRenderer({
    config: { ...BASE_CONFIG, mode: "local_only" },
    seedSampler: {
      async sampleSeeds({ prompt }) {
        seenPrompts.push(prompt);
        callIdx += 1;
        if (callIdx === 1) {
          // Initial local candidate fails body cliché
          return {
            modelId: "style-zhanghui",
            elapsedMs: 10,
            candidates: [
              {
                seedIndex: 0,
                seed: 42,
                text: `却说${CLEAN_SEG2}`,
              },
            ],
          };
        }
        return {
          modelId: "style-zhanghui",
          elapsedMs: 10,
          candidates: [{ seedIndex: 0, seed: 143, text: CLEAN_SEG2 }],
        };
      },
    },
    factJudge: {
      async judge({ segment }) {
        return {
          passed: true,
          beatResults: segment.beats.map((_, i) => ({ beatIndex: i + 1, covered: true })),
          absurdityIssues: [],
          contradictionIssues: [],
        };
      },
    },
  });

  const res = await renderer.renderSegments({
    segments: [
      {
        id: "B02",
        segmentPos: "body",
        tone: "潜行试探",
        entities: ["陈渡", "林晚", "排水暗格", "铁钩"],
        beats: ["陈渡用铁钩撬松排水暗格", "林晚钻进院内并复位暗格"],
      },
    ],
  });

  assert.equal(callIdx, 2);
  assert.ok(seenPrompts[1].includes("[上一稿]") && seenPrompts[1].includes("[纠错]"));
  assert.equal(res.segments[0].telemetry.source, "local_repaired");
  assert.equal(res.segments[0].telemetry.l0Passed, true);
});

test("8. Stage D catches non-adjacent chapter cross-repeat and applies safe surgical replacement", async () => {
  const seg1 =
    "雨点打在石阶上溅起细白水花，陈渡摸了摸袖中冰凉的铁钩，抬头望向旧盐仓黑漆漆的飞檐。林晚缩在檐下喘了口气，压低声音提醒他二楼账房的油灯刚熄，墙头巡哨的灯笼已经拐过东角，再拖一刻钟便要折返，今晚贺三爷加了双倍岗哨不可大意。两人互看一眼，各自把湿透的衣襟拧干几分，顺着滑腻的青砖墙根轻手轻脚往西侧挪去，生怕惊动院里守夜的伙计。";
  const seg2 =
    "西楼外墙的雨水管锈得发红，陈渡先试了两下铁箍，确认钉子还咬得住砖缝，这才率先踩着管身攀上去。林晚紧随其后踩着湿滑砖棱往上爬，靴底沾满青苔，险些一脚踩空滑下去，幸亏陈渡俯身一把拉住她手腕才稳住身形。两人一前一后翻上二楼账房外狭窄的木窗台，借着江风呜咽掩护，拿薄刀片轻轻拨开了里头松动的木插销，悄悄推开一条仅容侧身的窄缝。";
  const seg3 =
    "刚翻进屋里，雨点打在石阶上溅起细白水花，陈渡摸了摸袖中冰凉的铁钩，立刻蹲身躲到算盘桌后。门外隐约传来两个伙计走动说话的脚步声，陈渡屏住呼吸伸手摸向桌底木板，按动机关弹出隐藏暗格，将油纸包着的铁皮清单一把抄进怀里，仔细核过页码无误，又把事先备好的伪造副页塞回原位，随即轻轻合上暗格不留声响，静待外头脚步远去。";

  const scan = detectChapterCrossSegmentRepeats(
    [
      { id: "S1", text: seg1 },
      { id: "S2", text: seg2 },
      { id: "S3", text: seg3 },
    ],
    12,
  );
  assert.equal(scan.crossRepeats.length, 1);
  assert.equal(scan.crossRepeats[0].earlierSegmentId, "S1");
  assert.equal(scan.crossRepeats[0].laterSegmentId, "S3");

  const textById = { S1: seg1, S2: seg2, S3: seg3 };
  const renderer = new HybridStyleRenderer({
    config: BASE_CONFIG,
    seedSampler: {
      async sampleSeeds({ prompt }) {
        const text = prompt.includes("伪造副页")
          ? seg3
          : prompt.includes("雨水管")
            ? seg2
            : seg1;
        return { modelId: "style-zhanghui", elapsedMs: 5, candidates: [{ seedIndex: 0, seed: 42, text }] };
      },
    },
    integrator: {
      async integrate({ segment }) {
        return { text: textById[segment.id], selectedSeedIndex: 0, modelId: "mimo-v2.6-pro" };
      },
    },
    factJudge: {
      async judge({ segment }) {
        return {
          passed: true,
          beatResults: segment.beats.map((_, i) => ({ beatIndex: i + 1, covered: true })),
          absurdityIssues: [],
          contradictionIssues: [],
        };
      },
    },
    stageDSurgical: {
      async proposeReplacements() {
        return [
          {
            original: "刚翻进屋里，雨点打在石阶上溅起细白水花，陈渡摸了摸袖中冰凉的铁钩，立刻蹲身躲到算盘桌后。",
            revised: "刚翻进屋里，窗外雨势丝毫未歇，陈渡反手将铁钩插回腰带，立刻蹲身躲到算盘桌后。",
            reason: "消除与首段跨段重复分句",
          },
        ];
      },
    },
  });

  const res = await renderer.renderSegments({
    segments: [
      { id: "S1", segmentPos: "chapter_open", tone: "潜行", entities: ["陈渡", "林晚"], beats: ["陈渡与林晚靠近旧盐仓"] },
      { id: "S2", segmentPos: "body", tone: "攀爬", entities: ["陈渡", "林晚"], beats: ["两人攀雨水管上二楼窗台"] },
      { id: "S3", segmentPos: "chapter_close", tone: "取物", entities: ["陈渡", "铁皮清单"], beats: ["陈渡取走铁皮清单并塞入伪造副页"] },
    ],
    protectedEntityNames: ["陈渡", "林晚"],
  });

  assert.equal(res.report.stageDSurgicalEditsApplied, 1);
  assert.ok(res.renderedContent.includes("陈渡反手将铁钩插回腰带"));
  assert.equal(
    detectChapterCrossSegmentRepeats(
      res.renderedContent.split("\n\n").map((text, i) => ({ id: `P${i}`, text })),
      12,
    ).crossRepeats.length,
    0,
  );
});

test("9. buildDeterministicFallbackSegments preserves open/body/close positions", () => {
  const content = [
    "第一章 夜探",
    "陈渡伏在盐仓外墙根下，看着雾灯晃动，心里默数着巡哨的步点。林晚压低声音提醒他只有一刻钟。",
    "哨兵刚过拐角，陈渡摸出铁钩撬开排水暗格。林晚紧跟着钻了进去，顺手把铁格复位，两人摸向西楼。",
    "二楼账房里一片漆黑，陈渡摸到算盘桌下的暗格，迅速取出铁皮清单并换上伪造副页。",
    "远处钟楼忽然响起四更，两人借着水闸暗道退到渡口，踏上早已候着的小船离岸而去。",
  ].join("\n\n");
  const segs = buildDeterministicFallbackSegments({
    content,
    knownEntities: ["陈渡", "林晚", "铁皮清单"],
    targetSegmentChars: 70,
  });
  assert.ok(segs.length >= 3);
  assert.equal(segs[0].segmentPos, "chapter_open");
  assert.equal(segs[segs.length - 1].segmentPos, "chapter_close");
  assert.ok(segs.slice(1, -1).every((s) => s.segmentPos === "body"));
});

test("10. L0 gate blocks leaked story-calendar timestamps like 第1天傍晚 / Day 1", () => {
  const leaked =
    "第1天傍晚，雨从午后就没歇过。陈渡肩搭包袱站在客栈门口，鞋底带着湿泥，斗笠沿上水珠一滴滴落在青石门槛上。掌柜何九擦着算盘抬头招呼他进来喝碗热酒，阿禾抢先一步跨进堂屋把包袱放在条凳干处，悄悄打量着檐下那个不肯收伞的汉子。";
  const res = evaluateSegmentL0Gate(leaked, {
    segmentPos: "chapter_open",
    entities: ["陈渡", "何九", "阿禾"],
    beats: ["陈渡与阿禾雨夜进客栈", "何九招呼喝热酒"],
    targetCharsRange: [80, 320],
  });
  assert.equal(res.passed, false);
  assert.ok(
    res.violations.some((v) => v.code === "FORMAT_OR_QUOTE_BROKEN"),
    JSON.stringify(res.violations),
  );
});
