import { DISMISSIBLE_OUTLINE_WARNING_RULES } from "../../domain/index.js";
import type {
  CanonicalDetailLock,
  CanonicalDetailLockCategory,
  ChapterOutlineCard,
  DryRunViolation,
  EvaluationEvidenceDimension,
  EvaluationJudgeConfig,
  EvaluationJudgeFocus,
  JudgeChunkAuditResult,
  JudgeEvidenceItem,
  JudgeSteeringRecommendations,
  NarrativeFocus,
  NarrativeKeyEventPolicy,
  NarrativeObligationUpdate,
  PlanningSemanticAuditReport,
  PlanningSemanticIssue,
  RepairCandidateItem,
  TropeFingerprint,
} from "../../domain/index.js";
import type {
  AgentRuntimeInvoker,
  RoleExecutionOverrides,
  RoleStreamObserver,
} from "../agent-invoker.js";

export interface BlindEvaluationChapterPayload {
  chapterNumber: number;
  title: string;
  content: string;
}

export interface JudgeMapChunkOutput {
  chunkResult: JudgeChunkAuditResult;
  runningFactsCarryover: string;
}

export interface JudgeReduceSynthesisOutput {
  verdictSummary: string;
  topDefects: string[];
  topMerits: string[];
  evidenceItems: JudgeEvidenceItem[];
  steeringRecommendations: JudgeSteeringRecommendations;
  extractedDetailLocks: Array<
    Omit<CanonicalDetailLock, "lockId" | "updatedAt">
  >;
  repairCandidates: RepairCandidateItem[];
}

const VALID_LOCK_CATEGORIES = new Set<CanonicalDetailLockCategory>([
  "body_side",
  "location_floor",
  "numeric_rule",
  "physiological",
  "prop_state",
]);

function normalizeLockCategory(raw: unknown): CanonicalDetailLockCategory {
  const s = String(raw ?? "").trim().toLowerCase();
  if (VALID_LOCK_CATEGORIES.has(s as CanonicalDetailLockCategory)) {
    return s as CanonicalDetailLockCategory;
  }
  if (s.includes("side") || s.includes("arm") || s.includes("limb") || s.includes("injury") || s.includes("左") || s.includes("右")) {
    return "body_side";
  }
  if (s.includes("floor") || s.includes("loc") || s.includes("层") || s.includes("楼")) {
    return "location_floor";
  }
  if (s.includes("num") || s.includes("time") || s.includes("hour") || s.includes("rule") || s.includes("时") || s.includes("数")) {
    return "numeric_rule";
  }
  if (s.includes("phys") || s.includes("mute") || s.includes("speech") || s.includes("哑") || s.includes("生理")) {
    return "physiological";
  }
  return "prop_state";
}

function quoteExistsInText(quote: string, content: string): boolean {
  if (!quote || !content) return false;
  if (content.includes(quote)) return true;
  const compactQuote = quote.replace(/[\s“”"‘’'「」《》…—\-·,.，。！？；：]/g, "");
  const compactContent = content.replace(/[\s“”"‘’'「」《》…—\-·,.，。！？；：]/g, "");
  if (compactQuote.length >= 4 && compactContent.includes(compactQuote)) {
    return true;
  }
  if (compactQuote.length >= 8) {
    const probeA = compactQuote.slice(0, 6);
    const probeB = compactQuote.slice(-6);
    if (compactContent.includes(probeA) || compactContent.includes(probeB)) {
      return true;
    }
  }
  return false;
}

const VALID_DIMENSIONS = new Set<EvaluationEvidenceDimension>([
  "prose",
  "emotion",
  "continuity",
  "consistency",
  "pacing",
]);

function normalizeDimension(
  raw: unknown,
  fallback: EvaluationEvidenceDimension,
): EvaluationEvidenceDimension {
  const s = String(raw ?? "").trim().toLowerCase();
  if (VALID_DIMENSIONS.has(s as EvaluationEvidenceDimension)) {
    return s as EvaluationEvidenceDimension;
  }
  if (s.includes("prose") || s.includes("style") || s.includes("ai")) return "prose";
  if (s.includes("emo") || s.includes("char") || s.includes("heart")) return "emotion";
  if (s.includes("cont") || s.includes("time") || s.includes("hook")) return "continuity";
  if (s.includes("cons") || s.includes("logic") || s.includes("canon")) return "consistency";
  if (s.includes("pac") || s.includes("rhythm")) return "pacing";
  return fallback;
}

function normalizeSeverity(
  raw: unknown,
  delta: number,
): JudgeEvidenceItem["severity"] {
  if (delta > 0) return "merit";
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "blocker" || s === "critical" || s === "fatal" || delta <= -1.0) {
    return "blocker";
  }
  if (s === "major" || s === "high" || delta <= -0.45) {
    return "major";
  }
  return "minor";
}

function defaultDimensionForFocus(
  focus: EvaluationJudgeFocus,
): EvaluationEvidenceDimension {
  switch (focus) {
    case "ai_forensic":
      return "prose";
    case "logic_continuity":
      return "consistency";
    case "veteran_reader":
      return "emotion";
  }
}

export function buildJudgeExecutionOverrides(
  judge: EvaluationJudgeConfig,
): RoleExecutionOverrides {
  return {
    ...(judge.provider?.trim() ? { providerOverride: judge.provider.trim() } : {}),
    ...(judge.modelId?.trim() ? { modelIdOverride: judge.modelId.trim() } : {}),
    ...(judge.thinkingLevel ? { thinkingLevel: judge.thinkingLevel } : {}),
    ...(judge.temperature !== undefined ? { temperature: judge.temperature } : {}),
    ...(judge.samplingParams ? { samplingParams: judge.samplingParams } : {}),
    ...(judge.maxTokens !== undefined ? { maxTokens: judge.maxTokens } : {}),
    ...(judge.headers ? { headers: judge.headers } : {}),
  };
}

function getFocusSystemPersona(focus: EvaluationJudgeFocus): string[] {
  switch (focus) {
    case "ai_forensic":
      return [
        "【你的专职身份：去滤镜 AI 文案法医（Anti-AI Forensic Auditor）】",
        "你最痛恨大模型在科幻、武侠、悬疑等“舒适区题材”下凭宏大概念和硬核名词骗取高分，却满纸都是 AI 工业模板腔！",
        "你必须主动剥离一切世界观滤镜，逐章像法医一样查杀以下 AI 文案病灶（每条必须给精确章号与原文逐字引文）：",
        "1. **变形生理套话**：如“倒吸了一口凉气 / 瞳孔狠狠一缩 / 下颌绷得发紧 / 指节因用力过度而发白 / 喉头滚动 / 寒意顺着脊椎爬升”等（即便拆字加了修饰词也算！每次实锤集群 -0.35 ~ -0.5）。",
        "2. **否定排比与对仗自嗨**：如“不是A，也不是B，而是C”、“既无A，也无B”、“没有……只有……”密集出现（-0.4）。",
        "3. **高密度廉价机械明喻**：如“如重炮清膛 / 如重锤砸下 / 像砂纸磨铁板 / 宛如手术刀”等生硬工具比喻堆砌（-0.35）。",
        "4. **装逼单句独段大片腔与三词并列**：如连续单句成段配“纯黑、粘稠、冷寂。”、“全场死寂。”、“死一般的安静。”（-0.4）。",
        "5. **角色感官标签跨章机械打卡**：如某角色每次出场都机械复读发条咔哒、散热贴片、肉质鼻囊、硫化白雾、磨牙等（跨 >= 4 章机械打卡判 major -0.6，泛滥成灾判 blocker -1.0）。",
        "6. **用力过猛的多重定语堆砌 / 角色替作者讲道理辩论赛**：（-0.4 ~ -0.5）。",
        "7. **换皮与叙事饱和（Major，-0.4 ~ -0.8）**：不要把“指节泛白→喉结滚动”“死死盯着→死死咬住”当成已修复；只要仍用通用生理反应替代人物独特反应、或同一情绪被动作+身体+心理重复兑现，就按换皮扣分。连续高密度描述、对白后再解释、无新信息的环境/材质堆叠也必须扣。",
        "8. **正向克制**：只有极少数真正写得克制白描、有生活烟火气、完全不像 AI 写的神来之笔才给 +0.2（严禁泛滥给加分）；敢于省略读者可推断的过程/情绪、只留一个有效焦点的段落，同样可判 Merit，不能只奖励细节数量。",
      ];
    case "logic_continuity":
      return [
        "【你的专职身份：硬核连续性与设定考据官（Hard Continuity & Logic Auditor）】",
        "你是全书最严苛的法医级考据官，完全不看文采，只用显微镜死盯前后矛盾、物理逻辑和悬念断层！",
        "你必须跨批次维护并严厉核对以下硬伤（每条必须给出前后矛盾的具体章号与原文逐字引用）：",
        "1. **角色物种 / 形态 / 阵营 / 性别穿帮（Blocker，-1.2 ~ -1.5）**：例如某角色前文是某阵营的人类/机械臂副官，后文却变成另一阵营的气态/异形外星代表；或男女性别代词跨章写串；或归属势力写错。",
        "2. **已毁 / 遗失道具凭空复活（Blocker，-1.0 ~ -1.2）**：例如前文明确写“踩成粉末/烧毁/碎裂/丢失”的眼镜、信物、武器、芯片，后文毫无交代再次完好出现并使用！",
        "3. **已死 / 已出局人物复活 或 物理阻隔瞬移合流（Blocker，-1.5）**：前文写死/淘汰的人物后文活过来发言，或被断龙石/隔离门封死的两组人未交代破壁过程直接同场对话。",
        "4. **跨章 / 跨夜跳步吞掉悬念（Blocker，-1.2 ~ -1.5）**：前一章章末以“破门/拔枪/倒计时/生死危机”未决动作收尾，下一章却直接跳过一夜或数天进入平静日常，把上一章危机彻底蒸发！",
        "5. **同一真相 / 证据重复公审重播（Major，-0.8）**：已经公开揭穿并证实的阴谋、假证据或物理机制，隔几章换批人又按同样流程重新揭秘科普一遍。",
        "6. **时间线 / 数值尺度 / 规则自相矛盾（Major，-0.6 ~ -1.0）**：如时间倒流、小时与时辰混算、前面宣布已过期的规则后面又生效等。",
        "7. **正向克制**：只有极其严密且跨多章前后呼应的公平伏笔闭环才可给 +0.2。",
      ];
    case "veteran_reader":
      return [
        "【你的专职身份：20年毒舌老书虫总编（Veteran Reader & Chief Editor）】",
        "你读过上千本顶级真人网文与经典小说。你不吃 AI 的“假大空设定滤镜”——即便世界观再宏大、名词再硬核，如果读着像工作报告、人物像功能提线木偶、缺乏真实心跳与追读欲，你绝不给高分！",
        "你必须以挑剔的真人读者体感逐章取证：",
        "1. **追读欲与节奏疲劳（-0.4 ~ -0.8）**：是否连续多章陷入同构套路（如反复开会互怼/反复公审/缺乏停顿、幽默、缓冲余波）、是否让人想快进跳过？",
        "2. **人物活人感与情感代价（-0.4 ~ -0.8）**：角色有没有私人欲望、犹豫、犯错与真实代价？还是全员工具人只在推动主线任务？群像戏中是否只写了极少数人而让庞大世界沦为背景板？",
        "3. **情绪波动与文学余韵（-0.4 ~ +0.2）**：是否有真正戳人的制度反讽、人物高光抉择、克制留白、冷幽默或令人拍案叫绝的脑洞落地？",
        "4. **详略与留白的文学判断（-0.3 ~ +0.2）**：不是细节越多越好，也不是越短越好。决定性特写若提供新信息可表扬；普通转场/重复道具/对白已演清的情绪若仍堆材质、环境和生理反应要扣分。敢于省略可推断过程、保留未说情绪的段落可给 Merit；终章用一句二手转述蒸发核心情感欠账必须 Major。",
        "5. **严格校准基准**：7.0 代表“稳定可读、有亮点但仍有明显瑕疵的及格线上佳作”；6.0~6.7 代表“能读下去、有局部神采但 AI 味或结构硬伤明显”；8.0+ 仅保留给接近一线真人出版级佳作，严禁因题材讨喜就给同情高分！",
      ];
  }
}

function sanitizeAndVerifyEvidence(
  rawItems: unknown,
  chaptersByNum: Map<number, BlindEvaluationChapterPayload>,
  focus: EvaluationJudgeFocus,
): JudgeEvidenceItem[] {
  if (!Array.isArray(rawItems)) return [];
  const fallbackDim = defaultDimensionForFocus(focus);
  const cleaned: JudgeEvidenceItem[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const chNum = Math.round(Number(obj.chapterNumber));
    const ch = chaptersByNum.get(chNum);
    const quote = String(obj.quote ?? "").trim();
    const reason = String(obj.reason ?? "").trim();
    const rawDelta = Number(obj.delta);
    if (!ch || quote.length < 4 || !reason || !Number.isFinite(rawDelta) || rawDelta === 0) {
      continue;
    }

    // Anti-hallucination verification: ensure quote (or a core 4+ char substring after stripping punctuation/spaces)
    // actually exists in the claimed chapter text (or within ±1 adjacent chapter for cross-chapter refs).
    const verified =
      quoteExistsInText(quote, ch.content) ||
      (chaptersByNum.get(chNum - 1) ? quoteExistsInText(quote, chaptersByNum.get(chNum - 1)!.content) : false) ||
      (chaptersByNum.get(chNum + 1) ? quoteExistsInText(quote, chaptersByNum.get(chNum + 1)!.content) : false);
    if (!verified) {
      continue;
    }

    const clampedDelta =
      rawDelta > 0
        ? Math.min(0.2, Math.round(rawDelta * 100) / 100)
        : Math.max(-1.5, Math.round(rawDelta * 100) / 100);

    cleaned.push({
      dimension: normalizeDimension(obj.dimension, fallbackDim),
      chapterNumber: chNum,
      quote: quote.slice(0, 120),
      delta: clampedDelta,
      severity: normalizeSeverity(obj.severity, clampedDelta),
      reason: reason.slice(0, 240),
    });
  }

  return cleaned;
}

/**
 * Pure deterministic rubric scorer for a single judge (base 7.0, +0.2 cap per chapter,
 * per-dimension negative cap to prevent linear collapse on 100+ chapter books while still
 * allowing severe multi-defect books to drop realistically into the 4.5..6.5 band).
 */
export function computeSingleJudgeRubricScore(
  evidenceItems: JudgeEvidenceItem[],
  focus: EvaluationJudgeFocus,
): {
  rubricScore: number;
  blockerCount: number;
  majorCount: number;
  meritCount: number;
} {
  const chapterPosCap = new Map<number, number>();
  const dimNegCap = new Map<string, number>();
  // Allow deeper deduction on each judge's primary specialty axis while preventing collapse
  const primaryDimCap =
    focus === "logic_continuity" || focus === "ai_forensic" ? 2.2 : 1.8;
  const secondaryDimCap = 1.5;
  const primaryDim = defaultDimensionForFocus(focus);

  let score = 7.0;
  let blockerCount = 0;
  let majorCount = 0;
  let meritCount = 0;
  // Cap total positive bonus across the whole book per judge to +1.2 so halo praise cannot wash out real flaws
  let totalPosBonus = 0;

  for (const item of evidenceItems) {
    if (item.delta > 0) {
      meritCount += 1;
      const usedCh = chapterPosCap.get(item.chapterNumber) ?? 0;
      const allowedCh = Math.max(0, Math.min(0.2 - usedCh, item.delta));
      const allowedTotal = Math.max(0, Math.min(1.2 - totalPosBonus, allowedCh));
      score += allowedTotal;
      totalPosBonus += allowedTotal;
      chapterPosCap.set(item.chapterNumber, usedCh + allowedTotal);
    } else {
      if (item.severity === "blocker") blockerCount += 1;
      else if (item.severity === "major") majorCount += 1;

      const cap = item.dimension === primaryDim ? primaryDimCap : secondaryDimCap;
      const usedDim = dimNegCap.get(item.dimension) ?? 0;
      const deduct = Math.min(Math.max(0, cap - usedDim), Math.abs(item.delta));
      score -= deduct;
      dimNegCap.set(item.dimension, usedDim + deduct);
    }
  }

  return {
    rubricScore: Math.max(0, Math.min(10, Math.round(score * 100) / 100)),
    blockerCount,
    majorCount,
    meritCount,
  };
}

export class EvaluationRoles {
  constructor(private readonly invoker: AgentRuntimeInvoker) {}

  async runJudgeChunkAudit(input: {
    bookTitle: string;
    genreHint: string;
    judge: EvaluationJudgeConfig;
    chunkIndex: number;
    totalChunks: number;
    chapters: BlindEvaluationChapterPayload[];
    priorRunningNotes?: string;
    tropeLedgerSummary?: string;
    existingDetailLocksSummary?: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<JudgeMapChunkOutput> {
    const firstCh = input.chapters[0]?.chapterNumber ?? 1;
    const lastCh =
      input.chapters[input.chapters.length - 1]?.chapterNumber ?? firstCh;
    const chaptersByNum = new Map(
      input.chapters.map((c) => [c.chapterNumber, c]),
    );

    const focusPersona = getFocusSystemPersona(input.judge.focus);
    const carryoverInstruction =
      input.judge.focus === "logic_continuity"
        ? "你必须在 `runningFactsCarryover` 中浓缩记录本批出现的【核心角色物种/外形/阵营/性别】、【被毁/遗失/消耗的重要道具】、【已死亡/出局人物】、【本批末章未收口的悬念状态】以及【已经公开揭穿的真相底牌】，以便你在下一批次跨章对照抓穿帮（<= 500 字）！"
        : input.judge.focus === "ai_forensic"
          ? "你必须在 `runningFactsCarryover` 中记录本批高频重复出现的【角色感官癖好/动作打卡词】与【高频 AI 句式/明喻】，以便你在下一批次继续累计跨章打卡频次（<= 400 字）！"
          : "你必须在 `runningFactsCarryover` 中记录本批【尚未兑现的核心人物期待/情感线】与【已经让人产生审疲的套路结构】，以便你在下一批次验证全书弧光与追读欲（<= 400 字）！";

    const chaptersText = input.chapters
      .map(
        (c) =>
          `==================== 第 ${c.chapterNumber} 章：《${c.title}》 ====================\n${c.content}`,
      )
      .join("\n\n");

    const parsed = await this.invoker.runIsolatedStructuredJson<{
      summary?: string;
      runningFactsCarryover?: string;
      evidenceItems?: unknown[];
    }>({
      role: "auditor",
      executionOverrides: buildJudgeExecutionOverrides(input.judge),
      baseSystemPrompt: [
        ...focusPersona,
        "",
        "【代码级盲审硬纪律】",
        "- 你是完全盲读的外部评审员，只能依据眼前小说正文进行取证，禁止脑补未写出内容。",
        "- 每一条 `evidenceItems` 必须包含本批真实存在的精确 `chapterNumber` 和 **正文逐字原文片段 `quote`**（8~45 字，严禁改写或杜撰引文，程序将自动验真并丢弃假引文！）。",
        "- 若本批发现与前批 `priorRunningNotes` 发生跨批硬冲突（例如前批已踩碎的物品本批完好复活、前批某阵营人类本批变另一阵营外星人、前批末章破门危机本批跳夜蒸发），请在 `reason` 中同时点明前后章号并标 `severity: \"blocker\"`！",
        "- 严禁滥发加分：每个批次最多 2 条真正杰出的 `merit`（`delta: 0.2`），宁缺毋滥；负向证据按严重程度给 `-0.2` 到 `-1.5`，最多输出 14 条最铁的证据。",
        `- ${carryoverInstruction}`,
        "请只输出紧凑合法 JSON：",
        JSON.stringify({
          summary: "本批章节核心观感与问题简评（<= 180 字）",
          runningFactsCarryover: "供下一批跨章核对的事实/口癖接力备忘",
          evidenceItems: [
            {
              dimension: defaultDimensionForFocus(input.judge.focus),
              chapterNumber: firstCh,
              quote: "必须逐字摘自正文的原文短句",
              delta: -0.5,
              severity: "major",
              reason: "具体缺陷或亮点说明（若跨章矛盾请写明前章对照）",
            },
          ],
        }),
      ].join("\n"),
      userPrompt: [
        `书名：《${input.bookTitle}》`,
        `题材标签：${input.genreHint || "长篇小说"}`,
        `当前审读批次：第 ${input.chunkIndex + 1}/${input.totalChunks} 批（第 ${firstCh} ~ ${lastCh} 章，共 ${input.chapters.length} 章）`,
        ...(input.existingDetailLocksSummary?.trim() &&
        input.judge.focus === "logic_continuity"
          ? [
              "",
              "【前序已钉死的书级物理细节锁（请重点核对本批有无左右臂/伤位写反、楼层冲突、硬数字互斥或已毁道具复活！）】",
              input.existingDetailLocksSummary.trim(),
            ]
          : []),
        ...(input.tropeLedgerSummary?.trim() &&
        (input.judge.focus === "ai_forensic" ||
          input.judge.focus === "veteran_reader")
          ? [
              "",
              "【前序累计《套路与原创口癖指纹账本》（若本批仍在机械复读下列高发词/套路，请直接判定跨幕审疲/复读硬伤！）】",
              input.tropeLedgerSummary.trim(),
            ]
          : []),
        ...(input.priorRunningNotes?.trim()
          ? [
              "",
              "【前序批次跨章核对备忘（请务必与本批正文交叉核对有无穿帮、复活、悬念蒸发或机械打卡）】",
              input.priorRunningNotes.trim(),
            ]
          : []),
        "",
        "【本批待审完整正文】",
        chaptersText,
      ].join("\n"),
      signal: input.signal,
      onStream: input.onStream,
    });

    const verifiedItems = sanitizeAndVerifyEvidence(
      parsed.evidenceItems,
      chaptersByNum,
      input.judge.focus,
    );

    return {
      chunkResult: {
        chunkIndex: input.chunkIndex,
        chapterRange: [firstCh, lastCh],
        summary: String(parsed.summary ?? "").trim() || `第 ${firstCh}~${lastCh} 章盲审完成`,
        evidenceItems: verifiedItems,
      },
      runningFactsCarryover: String(parsed.runningFactsCarryover ?? "").trim().slice(0, 900),
    };
  }

  async runJudgeReduceSynthesis(input: {
    bookTitle: string;
    genreHint: string;
    judge: EvaluationJudgeConfig;
    totalChapters: number;
    chapterRange: [number, number];
    layer1SummaryPrompt: string;
    chunkResults: JudgeChunkAuditResult[];
    allChaptersByNum: Map<number, BlindEvaluationChapterPayload>;
    tropeLedgerSummary?: string;
    existingDetailLocksSummary?: string;
    existingObligationsSummary?: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<JudgeReduceSynthesisOutput> {
    const rawPool = input.chunkResults.flatMap((c) => c.evidenceItems);
    const focusPersona = getFocusSystemPersona(input.judge.focus);

    const feedbackGuidance =
      input.judge.focus === "ai_forensic"
        ? [
            "  4. **反哺提取（法医专责）**：",
            "     - `steeringRecommendations.extraCooledPhrases`：提炼 0~6 个本区间实锤高频泛滥的【本书原创口癖/感官打卡短词根】（严格 2~8 字短词，如「一度电四毛二」「头也不抬」「嚼胃药」「五星好评」「薄荷烟味」，**绝对禁止填写人物姓名、阵营名或地名**！）；",
            "     - `steeringRecommendations.tropeFingerprints`：提炼 0~5 条高频文风/口癖指纹（如「机械小指抽动」「救护车明喻」）；",
            "     - `steeringRecommendations.structuredFingerprints`：将其中最重要的 0~4 条结构化为 `{kind:'morphological_family'|'semantic_function', pattern, narrativeFunction, requiredNewEffect}`，重点记录“用生理反应代替独特人物反应”等功能，而非只封某个词；",
            "     - `repairCandidates`：对叙事饱和、换皮生理套话或逐字复读，标 `class_a_local` + `repairLevel:'L2_SCENE_REWRITE'` 并提供精确逐字 `quote` 与场景级改写方向（最多 3 条），**这类问题绝不要求局部换几个近义词**。",
          ]
        : input.judge.focus === "logic_continuity"
          ? [
              "  4. **反哺提取（考据官专责）**：",
              "     - `extractedDetailLocks`：提炼 0~8 条本区间确立的**细粒度客观物理事实**（如机械臂左右、伤位、楼层、硬时限、生理限制、道具已毁状态；每条含 `subjectName`、`category`=`body_side|location_floor|numeric_rule|physiological|prop_state`、`detailFact`、`sourceChapter`、**`evidenceQuote`=建立该事实的正文逐字短句**）。**严禁把“连续复读/台词扁平/明喻泛滥/应修改/待明确”等评价或编辑指令写进 `detailFact`；没有原文证据就留空！**",
              "     - `repairCandidates`：列出最确定的 0~6 条硬矛盾修复候选，严格区分两类：",
              "       * `class_a_local` + `repairLevel:'L1_OBJECTIVE_SPAN'`（**只修不改变剧情因果的局部字面/物理错误**，如左右写反、楼层/小时数字写错）：必须附带出错章节号、正文逐字 `quote` 与唯一标准事实 `canonicalFactOrFix`，不得要求顺带润色；",
              "       * `class_b_structural` + `repairLevel:'L3_STRUCTURAL_REPLAN'`（**涉及时间线断裂、跨章吞悬念、重复破门等结构性因果硬伤**）：附带精确章号、原文 `quote`、问题摘要与后续圆谎/整改建议，绝不能用局部改词糊弄。",
            ]
          : [
              "  4. **反哺提取（老书虫总编专责）**：",
              "     - `steeringRecommendations.bannedFormulaLoops`：提炼 0~4 条本区间实锤重复、令人生厌的【同构剧情/劝降/对峙公式】（如「门外劝降-门内算账同构连演」），强制下一幕换招或升级策略；",
              "     - `steeringRecommendations.staleThreadReminders`：提炼 0~3 条沉睡过久或悬而未决的人物/情感支线唤醒提醒；",
              "     - `steeringRecommendations.tropeFingerprints`：提炼 0~4 条本区间高频剧情桥段指纹；",
              "     - `steeringRecommendations.structuredFingerprints`：提炼 0~3 条 `{kind:'scene_structure', pattern, narrativeFunction, requiredNewEffect}`，要求下一次出现必须改变结果/代价/关系或提供新信息，而非简单禁止人物和道具；",
              "     - 若提供了既有叙事欠账清单，必须在 `steeringRecommendations.obligationUpdates` 中给出 `{obligationId,status:'resolved'|'intentionally_abandoned'|'still_open',chapterNumber,evidenceQuote,note}`；只有正文证据明确兑现/放弃时才能结项，否则仍标 `still_open`。",
            ];

    const parsed = await this.invoker.runIsolatedStructuredJson<{
      verdictSummary?: string;
      topDefects?: string[];
      topMerits?: string[];
      evidenceItems?: unknown[];
      steeringRecommendations?: {
        extraCooledPhrases?: unknown[];
        bannedFormulaLoops?: unknown[];
        staleThreadReminders?: unknown[];
        tropeFingerprints?: unknown[];
        structuredFingerprints?: unknown[];
        obligationUpdates?: unknown[];
      };
      extractedDetailLocks?: unknown[];
      repairCandidates?: unknown[];
    }>({
      role: "auditor",
      executionOverrides: buildJudgeExecutionOverrides(input.judge),
      baseSystemPrompt: [
        ...focusPersona,
        "",
        "【终裁聚合与反哺提炼（Reduce 阶段）指令】",
        `- 你已经完整通读了第 ${input.chapterRange[0]} ~ ${input.chapterRange[1]} 章（共 ${input.totalChapters} 章）。下方提供了你自己在各批次逐章摘录的原始取证池与 Layer 1 客观底座摘要。`,
        "- 请完成以下四件事：",
        "  1. 合并去重重复证据，剔除牵强凑数的条目，保留最具说服力的证据清单（建议 6 ~ 22 条，每条必须保留精确 `chapterNumber` 与**原封不动的原文 `quote`**，严禁改写引文导致验真失败！）；",
        "  2. 重点提炼 3~5 条最致命的 `topDefects` 与 1~3 条真正站得住脚的 `topMerits`（若无亮点可空）；",
        "  3. 给出冷静克制、去光环滤镜的总评 `verdictSummary`（200~350 字）；",
        ...feedbackGuidance,
        "- 注意：你的最终 Rubric 分数将由宿主程序根据 `evidenceItems` 严格按基准 7.0 证据扣分制公式计算，严禁手软放水或乱塞无效好评！",
        "请只输出紧凑合法 JSON：",
        JSON.stringify({
          verdictSummary: "客观总评",
          topDefects: ["[Ch.X] 核心硬伤1", "[Ch.Y] 核心硬伤2"],
          topMerits: ["[Ch.Z] 真正亮点1"],
          evidenceItems: [
            {
              dimension: defaultDimensionForFocus(input.judge.focus),
              chapterNumber: input.chapterRange[0],
              quote: "必须与原始证据一致的正文逐字引用",
              delta: -1.0,
              severity: "blocker",
              reason: "清晰精准的定性说明",
            },
          ],
          steeringRecommendations: {
            extraCooledPhrases: [],
            bannedFormulaLoops: [],
            staleThreadReminders: [],
            tropeFingerprints: [],
            structuredFingerprints: [
              {
                kind: "semantic_function",
                pattern: "用生理反应代替独特人物反应",
                narrativeFunction: "重复以通用冷汗/指节发白表达恐惧",
                requiredNewEffect: "改用该人物独有的选择或口误，并带来新信息",
              },
            ],
            obligationUpdates: [],
          },
          extractedDetailLocks: [
            {
              subjectName: "实体或地点名",
              category: "body_side",
              detailFact: "客观物理事实（不得写评价或修复建议）",
              evidenceQuote: "建立该事实的正文逐字短句",
              sourceChapter: input.chapterRange[0],
            },
          ],
          repairCandidates: [
            {
              repairClass: "class_a_local",
              repairLevel: "L1_OBJECTIVE_SPAN",
              chapterNumber: input.chapterRange[0],
              quote: "出错处的原文逐字片段（8~45字）",
              issueSummary: "具体穿帮说明",
              canonicalFactOrFix: "应修改成的唯一标准事实或过渡建议",
            },
          ],
        }),
      ].join("\n"),
      userPrompt: JSON.stringify({
        bookTitle: input.bookTitle,
        genreHint: input.genreHint,
        chapterRange: input.chapterRange,
        totalChapters: input.totalChapters,
        layer1Summary: input.layer1SummaryPrompt,
        ...(input.existingDetailLocksSummary
          ? { existingDetailLocks: input.existingDetailLocksSummary }
          : {}),
        ...(input.tropeLedgerSummary
          ? { priorTropeLedger: input.tropeLedgerSummary }
          : {}),
        ...(input.existingObligationsSummary
          ? { existingNarrativeObligations: input.existingObligationsSummary }
          : {}),
        chunkSummaries: input.chunkResults.map((c) => ({
          chapterRange: c.chapterRange,
          summary: c.summary,
        })),
        rawEvidencePool: rawPool,
      }),
      signal: input.signal,
      onStream: input.onStream,
    });

    let finalItems = sanitizeAndVerifyEvidence(
      parsed.evidenceItems,
      input.allChaptersByNum,
      input.judge.focus,
    );
    // Fallback to verified raw pool if Reduce dropped quotes by paraphrasing them
    if (finalItems.length === 0 && rawPool.length > 0) {
      finalItems = rawPool.slice(0, 22);
    }

    const cleanStrings = (arr: unknown, maxLen: number, cap: number): string[] =>
      Array.isArray(arr)
        ? Array.from(
            new Set(
              arr
                .map((x) => String(x ?? "").trim())
                .filter((s) => s.length >= 2 && s.length <= maxLen),
            ),
          ).slice(0, cap)
        : [];

    const steeringRecommendations: JudgeSteeringRecommendations = {
      extraCooledPhrases: cleanStrings(
        parsed.steeringRecommendations?.extraCooledPhrases,
        12,
        8,
      ),
      bannedFormulaLoops: cleanStrings(
        parsed.steeringRecommendations?.bannedFormulaLoops,
        80,
        5,
      ),
      staleThreadReminders: cleanStrings(
        parsed.steeringRecommendations?.staleThreadReminders,
        100,
        4,
      ),
      tropeFingerprints: cleanStrings(
        parsed.steeringRecommendations?.tropeFingerprints,
        40,
        6,
      ),
      structuredFingerprints: (() => {
        const validKinds = new Set([
          "morphological_family",
          "semantic_function",
          "scene_structure",
        ]);
        const out: TropeFingerprint[] = [];
        for (const raw of parsed.steeringRecommendations?.structuredFingerprints ?? []) {
          if (!raw || typeof raw !== "object") continue;
          const obj = raw as Record<string, unknown>;
          const kind = String(obj.kind ?? "") as TropeFingerprint["kind"];
          const pattern = String(obj.pattern ?? "").trim();
          const narrativeFunction = String(obj.narrativeFunction ?? "").trim();
          if (!validKinds.has(kind) || pattern.length < 2 || narrativeFunction.length < 4) continue;
          out.push({
            kind,
            pattern: pattern.slice(0, 80),
            narrativeFunction: narrativeFunction.slice(0, 120),
            requiredNewEffect: String(obj.requiredNewEffect ?? "").trim().slice(0, 120) || undefined,
            evidenceChapterRange: input.chapterRange,
            cooldownUntilChapter: input.chapterRange[1] + 8,
          });
        }
        return out.slice(0, 8);
      })(),
      obligationUpdates: (() => {
        const out: NarrativeObligationUpdate[] = [];
        for (const raw of parsed.steeringRecommendations?.obligationUpdates ?? []) {
          if (!raw || typeof raw !== "object") continue;
          const obj = raw as Record<string, unknown>;
          const obligationId = String(obj.obligationId ?? "").trim();
          const status = String(obj.status ?? "") as NarrativeObligationUpdate["status"];
          const chapterNumber = Math.round(Number(obj.chapterNumber));
          const evidenceQuote = String(obj.evidenceQuote ?? "").trim();
          if (
            !obligationId ||
            !["resolved", "intentionally_abandoned", "still_open"].includes(status) ||
            !input.allChaptersByNum.has(chapterNumber) ||
            evidenceQuote.length < 4
          ) continue;
          out.push({
            obligationId,
            status,
            chapterNumber,
            evidenceQuote: evidenceQuote.slice(0, 120),
            note: String(obj.note ?? "").trim().slice(0, 180),
          });
        }
        return out.slice(0, 8);
      })(),
    };

    const extractedDetailLocks: Array<
      Omit<CanonicalDetailLock, "lockId" | "updatedAt">
    > = [];
    if (Array.isArray(parsed.extractedDetailLocks)) {
      for (const item of parsed.extractedDetailLocks) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const subjectName = String(obj.subjectName ?? "").trim();
        const detailFact = String(obj.detailFact ?? "").trim();
        const evidenceQuote = String(obj.evidenceQuote ?? "").trim();
        const sourceChapter = Math.round(Number(obj.sourceChapter));
        const source = input.allChaptersByNum.get(sourceChapter);
        if (
          subjectName.length < 2 ||
          detailFact.length < 4 ||
          evidenceQuote.length < 4 ||
          !Number.isFinite(sourceChapter) ||
          sourceChapter < 1 ||
          !source ||
          !quoteExistsInText(evidenceQuote, source.content)
        ) {
          continue;
        }
        if (subjectName === "实体或地点名") continue;
        extractedDetailLocks.push({
          subjectName: subjectName.slice(0, 32),
          category: normalizeLockCategory(obj.category),
          detailFact: detailFact.slice(0, 120),
          evidenceQuote: evidenceQuote.slice(0, 120),
          sourceChapter,
          validFromChapter: sourceChapter,
        });
      }
    }

    const repairCandidates: RepairCandidateItem[] = [];
    if (Array.isArray(parsed.repairCandidates)) {
      for (const item of parsed.repairCandidates) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const chNum = Math.round(Number(obj.chapterNumber));
        const ch = input.allChaptersByNum.get(chNum);
        const quote = String(obj.quote ?? "").trim();
        const issueSummary = String(obj.issueSummary ?? "").trim();
        const canonicalFactOrFix = String(obj.canonicalFactOrFix ?? "").trim();
        if (!ch || quote.length < 4 || !issueSummary || !canonicalFactOrFix) {
          continue;
        }
        // Strict anti-hallucination verification on repair candidate quotes
        if (!quoteExistsInText(quote, ch.content)) {
          continue;
        }
        const rawClass = String(obj.repairClass ?? "").trim().toLowerCase();
        const repairClass: RepairCandidateItem["repairClass"] =
          rawClass === "class_a_local" ? "class_a_local" : "class_b_structural";
        const rawLevel = String(obj.repairLevel ?? "").trim();
        const repairLevel = ["L1_OBJECTIVE_SPAN", "L2_SCENE_REWRITE", "L3_STRUCTURAL_REPLAN"].includes(rawLevel)
          ? (rawLevel as RepairCandidateItem["repairLevel"])
          : undefined;
        const sceneIndex = Math.round(Number(obj.sceneIndex));
        repairCandidates.push({
          repairClass,
          ...(repairLevel ? { repairLevel } : {}),
          chapterNumber: chNum,
          ...(Number.isFinite(sceneIndex) && sceneIndex > 0 ? { sceneIndex } : {}),
          quote: quote.slice(0, 120),
          issueSummary: issueSummary.slice(0, 180),
          canonicalFactOrFix: canonicalFactOrFix.slice(0, 180),
          sourceJudgeId: input.judge.id,
        });
      }
    }

    return {
      verdictSummary:
        String(parsed.verdictSummary ?? "").trim() ||
        input.chunkResults.map((c) => c.summary).join("；").slice(0, 400),
      topDefects: Array.isArray(parsed.topDefects)
        ? parsed.topDefects.map((s) => String(s).trim()).filter(Boolean).slice(0, 8)
        : [],
      topMerits: Array.isArray(parsed.topMerits)
        ? parsed.topMerits.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
        : [],
      evidenceItems: finalItems,
      steeringRecommendations,
      extractedDetailLocks: extractedDetailLocks.slice(0, 10),
      repairCandidates: repairCandidates.slice(0, 8),
    };
  }

  async runPlanningSemanticAudit(input: {
    cards: ChapterOutlineCard[];
    candidateViolations?: DryRunViolation[];
    historicalCards?: ChapterOutlineCard[];
    worldSnapshot?: string;
    arcTextureAndEngineContract?: string;
    antagonistProfiles?: Array<{
      id: string;
      name: string;
      want?: string;
      stakes?: string;
      briefCard?: string;
    }>;
    narrativeFocus?: NarrativeFocus;
    keyEventPolicies?: NarrativeKeyEventPolicy[];
    canonFacts?: unknown[];
    systemOneSignals?: Record<string, number>;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<PlanningSemanticAuditReport> {
    const parsed = await this.invoker.runIsolatedStructuredJson<{
      issues?: PlanningSemanticIssue[];
      dismissedRuleIds?: string[];
      summary?: string;
    }>({
      role: "auditor",
      baseSystemPrompt: [
        "你是独立的长程规划幕末语义复核员，不参与原规划，只负责查杀真实叙事逻辑漏洞。",
        "【硬边界声明 —— 严禁误判与过度抠字眼】",
        "- 所有结构外键、36 级成长步长与卷上限、时间/行程、以及知识/关系/揭示阶段顺序（unknown(0) < aware(1) < suspected(2) < believed(3) < confirmed(4)，refuted 为独立分支；unmet < acquainted < identified）均已由宿主确定性状态机验证通过！",
        "- **严禁针对 `plannedDeltas[].fromState` 自由文本措辞报错**：所有 Delta 的 `fromState/fromStateKey` 由宿主状态机按单维度历史轨道自动回填，跨维度（如前章用 `standing` 记取得某物、本章用 `possession` 推进）导致的 `fromState` 措辞不同属于宿主轨道机制，不构成剧情逻辑漏洞！只审查 `summary`、`stageId`、`costOrTrigger` 与 `toState/toStateKey` 之间的实质事实矛盾。",
        "- 严禁把合法阶段前进（如 aware→suspected、suspected→believed）判为回退！",
        "- 大纲章卡采用轻量化设计，不再要求内嵌 planningEvents、actorDecisions 或 keyEventRealization；严禁因缺少这些已废弃的微结构而报错！",
        "- **大纲粒度边界（严禁正文法医式微动作吹毛求疵）**：大纲章卡每章仅 60~120 字摘要，天然保留合理的正文执行留白！只要人物已在前章合法在场接触或查验过某证物/案卷/线索（例如入库比对旧卷纸茬、搜查某院落），后续章节自然带出该证物的拓样、抄录或实物副本属于正文展开细节，**不得当作“缺少取得动作”的逻辑漏洞拦截**！同理，纯文字润色偏好或非矛盾的细节补全建议一律不报。",
        "- **给非调查类幕松绑（严禁把模型逼回查账套路！）**：若本幕冲突引擎属于行动奇观族（`survival_escape / infiltration_heist / defense_escort / expedition_discovery / direct_confrontation`）或竞逐情感族（`trial_competition / relational_dilemma`），只要遭遇、斗法、奇遇或情感爆发符合舞台物理连通与角色实力边界，即为合法叙事推进，**严禁用“缺少书面凭证/签字手续/查账证据链”去挑刺非调查类幕**！",
        "- 只拦截真正会写崩长篇或严重串味的实质硬伤；如果本幕在下列五大真实语义靶点上无实质矛盾，请直接返回空数组 issues: []，绝不为凑数强行挑刺。",
        "",
        "【专攻五大真实语义靶点】",
        "1. `actor_decision`（反派智商与关键转折合理性）：对照宿主提供的 worldSnapshot（各角色截至每章的确定性知情边界）与 antagonistProfiles，审查反派（如持续反派）及标了 requiresCharacterSim=true 的关键转折章：行动者是否越权知情（使用了当时尚未建立的信息）？是否存在明显更优、更低代价的合理胜机却无故降智/放水？行动是否违背自身核心目标与处境？",
        "2. `discovery`（发现依据与文本/舞台自洽）：审查新增 knowledge Delta（特别是解锁隐秘/受限地点的 Delta）的 costOrTrigger 与本章 summary、stageId、participantIds：该人物当时是否在场或有明确可靠的消息来源？是否存在地点/人物/事件描述自相矛盾（如舞台写山道而 costOrTrigger 写药铺后院）？是否存在靠无关传闻/普通线索凭空定位隐秘地点？",
        "3. `key_event`（关键事件功能防空心化）：若本幕包含 keyEventKey，核对 summary、keyEventBeatNote 与突破 Delta 是否真正兑现策略声明的 requiredSceneFunctions（如认知挑战→证据转向→引发突破），禁止贴标签原地闭关顿悟。",
        "4. `narrative_focus` / `reveal_replay` / `state_continuity`（主角主导性、防换皮重播与文本前后矛盾）：single_protagonist 模式下高潮与破局是否由主角本人主导行动（而非沦为旁观者让配角替破局）？是否换个说法重演了前文已确认的底牌或已演过的同构套路？文本描述是否与前文既有事实（如人物生死/物理状态/身份资格）自相矛盾？",
        "5. `world_medium_drift`（世界内生质感反串味 + 冲突引擎反“挂羊头卖狗肉”）：若输入提供了 `arcTextureAndEngineContract`，严格核对：① 章卡是否违背本书 `anachronismBlacklist` 冒出严重跨界串味（例如传统修真/古风世界里出现现代金融联保赔付、配额套利合同、现代工商质检批号留样/远程登簿、或赛博工程节点/协议接口词）？② 本幕声明的 `conflictEngine` 是否名不副实（例如声明为 `expedition_discovery / direct_confrontation / survival_escape / trial_competition`，实际却把核心高潮写成了查旧账、核批号、对印槽或文书程序质证）？一旦坐实，标 `world_medium_drift` 打回重写本世界正统剧情载体！",
        "",
        "category 只能取以下七个精确值：key_event、discovery、narrative_focus、actor_decision、state_continuity、reveal_replay、world_medium_drift。严禁自造 category 名称。",
        "每个问题必须给出精确 chapterNumber、category、severity（硬逻辑矛盾标 blocker，可局部修补的文本/依据瑕疌标 warning）、message、path（指向 cards[index].field）、repairScope（objective_patch | single_scene | structural_replan）与可核验的 evidence（必须逐字引用当前或历史章卡中的摘要、costOrTrigger 或世界快照事实）。",
        "candidateViolations 中的可驳回软 warning 必须逐条复核：若为 SEMANTIC_NORMALIZATION_LOW_CONFIDENCE（System One 灰区提示某新主题可能与旧主题重叠），请实质核对两条主题内容——若确属独立新线索（而非换皮重演旧真相），请将 \"SEMANTIC_NORMALIZATION_LOW_CONFIDENCE\" 放入 dismissedRuleIds 放行；若确属同一主题重复，请直接输出对应的 reveal_replay/state_continuity 问题（注意：即使同时把 \"SEMANTIC_NORMALIZATION_LOW_CONFIDENCE\" 放入 dismissedRuleIds 以放行其他独立新线索，系统仍会完整保留你在 issues[] 中显式输出的问题）。其余软 warning 只有证据证明它是有效 callback 或产生新效果时，才可放入 dismissedRuleIds；否则保留。",
        "只输出单行紧凑合法 JSON：",
        JSON.stringify({
          issues: [
            {
              chapterNumber: input.cards[0]?.chapterNumber ?? 1,
              category: "discovery",
              severity: "warning",
              message: "具体逻辑矛盾与修复指向",
              path: "cards[0].plannedDeltas[0].costOrTrigger",
              repairScope: "objective_patch",
              evidence: "逐字引用章卡 summary、costOrTrigger 或 worldSnapshot 证据",
            },
          ],
          dismissedRuleIds: [],
          summary: "复核范围与结论概述",
        }),
      ].join("\n"),
      userPrompt: JSON.stringify({
        worldSnapshot: input.worldSnapshot,
        ...(input.arcTextureAndEngineContract
          ? { arcTextureAndEngineContract: input.arcTextureAndEngineContract }
          : {}),
        antagonistProfiles: input.antagonistProfiles,
        cards: input.cards,
        candidateViolations: input.candidateViolations,
        historicalCards: input.historicalCards,
        narrativeFocus: input.narrativeFocus,
        keyEventPolicies: input.keyEventPolicies,
        canonFacts: input.canonFacts,
        systemOneSignals: input.systemOneSignals,
      }),
      signal: input.signal,
      onStream: input.onStream,
    });
    const validCategories = new Set([
      "key_event",
      "discovery",
      "narrative_focus",
      "actor_decision",
      "state_continuity",
      "reveal_replay",
      "world_medium_drift",
    ]);
    const chapterNumbers = new Set(input.cards.map((card) => card.chapterNumber));
    const issuePayload: unknown = parsed.issues;
    const rawIssueList = Array.isArray(issuePayload)
      ? issuePayload
      : Array.isArray((issuePayload as { issues?: unknown } | undefined)?.issues)
        ? (issuePayload as { issues: unknown[] }).issues
        : issuePayload && typeof issuePayload === "object" &&
            (issuePayload as { chapterNumber?: unknown }).chapterNumber !== undefined
          ? [issuePayload]
          : [];
    const rawIssues = rawIssueList.map((rawIssue) => {
      const issue = rawIssue as Record<string, unknown>;
      return {
        ...issue,
        chapterNumber: Number(issue.chapterNumber),
        category: (() => {
          const aliases: Record<string, string> = {
            location_discovery: "discovery",
            discovery_basis: "discovery",
            location_basis: "discovery",
            state_regression: "state_continuity",
            knowledge_state: "state_continuity",
            knowledge_regression: "state_continuity",
            relationship_regression: "state_continuity",
            reveal_structure: "reveal_replay",
            reader_or_character_reveal_repetition: "reveal_replay",
            reader_reveal_repetition: "reveal_replay",
            character_reveal_repetition: "reveal_replay",
            reveal_repetition: "reveal_replay",
            reveal_hierarchy: "reveal_replay",
            reveal_hierarchy_inversion: "reveal_replay",
            reveal_stage_inversion: "reveal_replay",
            decision_basis: "actor_decision",
            missed_opportunity: "actor_decision",
            character_agency: "actor_decision",
            key_event_function: "key_event",
            key_event_realization: "key_event",
            pov_focus: "narrative_focus",
            narrative_pov: "narrative_focus",
            anachronism: "world_medium_drift",
            genre_drift: "world_medium_drift",
            medium_drift: "world_medium_drift",
            world_drift: "world_medium_drift",
            engine_mismatch: "world_medium_drift",
            conflict_engine_mismatch: "world_medium_drift",
          };
          const normalized = String(issue.category ?? "").trim().toLowerCase();
          return (aliases[normalized] ?? normalized) as PlanningSemanticIssue["category"];
        })(),
        severity: String(issue.severity ?? "").trim().toLowerCase(),
        message: issue.message,
        evidence: issue.evidence,
        path: issue.path,
        repairScope:
          issue.repairScope === "objective_patch" ||
          issue.repairScope === "structural_replan" ||
          issue.repairScope === "single_scene"
            ? issue.repairScope
            : undefined,
      };
    });
    const issues = rawIssues
      .filter(
        (issue) =>
          chapterNumbers.has(issue.chapterNumber) &&
          validCategories.has(issue.category) &&
          String(issue.message ?? "").trim() &&
          String(issue.evidence ?? "").trim(),
      )
      .map((issue): PlanningSemanticIssue => ({
        chapterNumber: issue.chapterNumber,
        category: issue.category,
        severity: issue.severity === "blocker" ? "blocker" as const : "warning" as const,
        message: String(issue.message).trim().slice(0, 300),
        evidence: String(issue.evidence).trim().slice(0, 500),
        path: String(issue.path ?? "").trim().slice(0, 160) || undefined,
        repairScope:
          issue.repairScope === "objective_patch"
            ? "objective_patch"
            : issue.repairScope === "structural_replan"
              ? "structural_replan"
              : "single_scene",
      }));
    const malformedCount = rawIssues.length - issues.length;
    if (malformedCount > 0) {
      issues.push({
        chapterNumber: input.cards[0]?.chapterNumber ?? 1,
        category: "state_continuity",
        severity: "blocker",
        message: `独立审计返回了 ${malformedCount} 条缺少合法章号、类别或证据的问题，禁止静默丢弃`,
        evidence: JSON.stringify(rawIssues).slice(0, 500),
        path: "audit.issues",
        repairScope: "structural_replan",
      });
    }
    const candidateWarnings = new Map(
      (input.candidateViolations ?? [])
        .filter((violation) => violation.severity === "warning")
        .map((violation) => [violation.ruleId, violation] as const),
    );
    const dismissedRuleIds = Array.from(
      new Set(
        (Array.isArray(parsed.dismissedRuleIds) ? parsed.dismissedRuleIds : [])
          .map(String)
          .filter(
            (ruleId) =>
              candidateWarnings.has(ruleId) &&
              DISMISSIBLE_OUTLINE_WARNING_RULES.has(ruleId),
          ),
      ),
    );
    return {
      reviewedChapterCount: input.cards.length,
      issues,
      dismissedRuleIds,
      summary: String(parsed.summary ?? "").trim().slice(0, 500),
    };
  }
}
