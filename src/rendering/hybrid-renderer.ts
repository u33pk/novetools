import type {
  IsolatedRoleAgentRunner,
  RoleExecutionOverrides,
} from "../agents/index.js";
import type {
  RenderedSegmentSemanticAuditResult,
  TypedDecisionProvider,
} from "../decision/index.js";
import type {
  ChapterBrief,
  ChapterDraftPayload,
  RoleModelProfile,
  StyleEditReplacement,
  StyleRenderReport,
  StyleRenderSegmentTelemetry,
  StyleRendererConfig,
} from "../domain/index.js";
import { applySafeStyleReplacements } from "../quality/index.js";
import {
  buildLocalRepairPrompt,
  buildStyleRendererPrompt,
  countEffectiveChars,
  detectChapterCrossSegmentRepeats,
  evaluateSegmentL0Gate,
  extractCleanPrevTail,
  type L0GateEvaluation,
  type StyleRenderSegmentSpec,
} from "./l0-segment-gate.js";
import {
  OpenAiLocalStyleSeedClient,
  type LocalStyleSeedCandidate,
  type StyleSeedSampler,
} from "./local-seed-client.js";
import { segmentChapterDraft } from "./segmenter.js";

export interface AtomicFactJudgeResult {
  passed: boolean;
  beatResults: Array<{
    beatIndex: number;
    covered: boolean;
    issue?: string;
  }>;
  absurdityIssues: string[];
  contradictionIssues: string[];
}

export interface HybridSegmentRenderOutput {
  segment: StyleRenderSegmentSpec;
  finalText: string;
  telemetry: StyleRenderSegmentTelemetry;
}

export interface HybridChapterRenderResult {
  renderedContent: string;
  segments: HybridSegmentRenderOutput[];
  report: StyleRenderReport;
}

export interface StyleRenderIntegratorAdapter {
  integrate(input: {
    segment: StyleRenderSegmentSpec;
    rawLocalPrompt: string;
    candidates: LocalStyleSeedCandidate[];
    prevSegmentText?: string;
    prevTail: string;
    targetCharsRange: [number, number];
    cluster: string;
    preferredSeedIndex?: number;
    repairContext?: {
      attempt: number;
      previousIntegratedText: string;
      issues: string[];
    };
    signal?: AbortSignal;
  }): Promise<{ text: string; selectedSeedIndex?: number; modelId?: string }>;
}

export interface AtomicFactJudgeAdapter {
  judge(input: {
    segment: StyleRenderSegmentSpec;
    candidateText: string;
    prevSegmentText?: string;
    checkAbsurdityAndContradiction: boolean;
    signal?: AbortSignal;
  }): Promise<AtomicFactJudgeResult>;
}

export interface StageDSurgicalAdapter {
  proposeReplacements(input: {
    content: string;
    findings: string[];
    signal?: AbortSignal;
  }): Promise<StyleEditReplacement[]>;
}

export interface HybridStyleRendererOptions {
  config: StyleRendererConfig;
  roleRunner?: IsolatedRoleAgentRunner;
  decisionProvider?: TypedDecisionProvider;
  seedSampler?: StyleSeedSampler;
  integrator?: StyleRenderIntegratorAdapter;
  factJudge?: AtomicFactJudgeAdapter;
  stageDSurgical?: StageDSurgicalAdapter;
  onSegmentProgress?: (event: {
    index: number;
    total: number;
    segmentId: string;
    phase: "sampling" | "integrating" | "gating" | "repairing" | "done";
    detail?: string;
  }) => void;
}

function toExecutionOverrides(
  override?: Partial<RoleModelProfile>,
): RoleExecutionOverrides | undefined {
  if (!override) return undefined;
  return {
    ...(override.provider ? { providerOverride: override.provider } : {}),
    ...(override.modelId ? { modelIdOverride: override.modelId } : {}),
    ...(override.thinkingLevel ? { thinkingLevel: override.thinkingLevel } : {}),
    ...(override.temperature !== undefined
      ? { temperature: override.temperature }
      : {}),
    ...(override.maxTokens !== undefined ? { maxTokens: override.maxTokens } : {}),
    ...(override.samplingParams
      ? { samplingParams: override.samplingParams }
      : {}),
    ...(override.headers ? { headers: override.headers } : {}),
  };
}

function cleanIntegratedText(raw: string): string {
  let text = (raw ?? "").trim();
  // Strip accidental markdown code fences or leading label
  text = text.replace(/^```(?:text|markdown)?\s*/i, "").replace(/\s*```$/i, "").trim();
  text = text.replace(/^\[正文\]\s*/i, "").trim();
  // Normalize excessive blank lines inside a single 150-320 char segment
  text = text.replace(/\n{3,}/g, "\n\n").trim();
  return text;
}

function describeClusterVoice(cluster: string): string {
  if (cluster === "style_intimate") {
    return "细腻克制的近景白描（注重动作微距、留白与呼吸感，贴近现代真人长篇质感）";
  }
  return "经典章回体白话（口语自然、句长参差、行动利落、不端架子、无现代翻译腔与公文腔）";
}

function buildPositionRuleText(
  segmentPos: StyleRenderSegmentSpec["segmentPos"],
  cluster: string,
): string {
  const isModernCluster = cluster !== "style_zhanghui";
  if (segmentPos === "chapter_open") {
    return isModernCluster
      ? "本段是【章首段 (chapter_open)】：自然切入当前场景与人物动作，严禁出现“话说 / 却说 / 且看下文 / 下回分解 / 正是：”等古风章回套语。"
      : "本段是【章首段 (chapter_open)】：允许自然起兴（最多 1 处），但严禁使用任何章尾套语（如“且看下文 / 下回分解 / 正是：”）。";
  }
  if (segmentPos === "chapter_close") {
    return isModernCluster
      ? "本段是【章尾段 (chapter_close)】：以具体动作、细节或留白自然收束，严禁出现“却说 / 话说 / 且看下文 / 下回分解 / 正是：”等古风章回套语，也不要空泛抒情升华。"
      : "本段是【章尾段 (chapter_close)】：允许自然收束或留白悬念，但严禁在开头使用“却说 / 话说 / 再说 / 且说”。";
  }
  return "本段是【章中正文段 (body)】：① 严禁出现任何章回起承或收尾套语（绝对禁止“却说 / 话说 / 再说 / 且说 / 话分两头 / 闲话休提 / 正是： / 但见： / 且看下文 / 且听下回 / 下回分解 / 毕竟……如何”）；② 严禁在段尾强行做工整总结、情绪升华、表态收束或“计议已定 / 心中稍安”类闭合句——事件动作或对白落定即可自然截出！";
}

function createDefaultIntegratorAdapter(
  roleRunner: IsolatedRoleAgentRunner,
  config: StyleRendererConfig,
): StyleRenderIntegratorAdapter {
  const overrides: RoleExecutionOverrides = {
    thinkingLevel: "off",
    temperature: 0.45,
    maxTokens: 4096,
    ...(toExecutionOverrides(config.integrator) ?? {}),
  };

  return {
    async integrate(input) {
      const [minChars, maxChars] = input.targetCharsRange;
      const idealMin = Math.min(maxChars - 20, minChars + 25);
      const idealMax = Math.max(idealMin + 20, maxChars - 30);

      const baseSystemPrompt = [
        `你是小说局部正文的【受限语感整合编辑】，目标文风为：${describeClusterVoice(input.cluster)}。`,
        "你不是自由改写作家！你必须严格遵守【四不准契约】：",
        "1. 【选底稿 + 局部外科修正，严禁整段重造】必须从提供的本地 14B 候选中挑选语感最自然、句长最参差的一份作为语感底稿，保留其地道用词与呼吸感，只针对事实偏差、漏写事件、物理常识荒谬、不合情理的废话对白以及前后接缝做局部修正。",
        `2. 【严禁概括压缩与现代说明文】正文有效字数（不含空白）必须严格落在 ${minChars}～${maxChars} 字之间（理想 ${idealMin}～${idealMax} 字），绝不可把候选中鲜活的动作、器物细节与短对白压缩成干瘪梗概。`,
        `3. 【分位置禁套语与禁机器节拍】${buildPositionRuleText(input.segment.segmentPos, input.cluster)}`,
        "4. 【严禁回吸照抄前文】[前文] 仅用于顺接主语、空间、天气、光源与动作惯性；绝对禁止把 [前文] 中的任何完整分句、人物台词或连续 10 字以上原话重新抄进本段，直接顺着下一拍起笔！",
        "5. 【事实零篡改 + 切除种子荒谬 + 禁编造名单外人名与串视角】必须 100% 兑现 [事件] 中全部主体、客体、否定、数字与动作结果；若本地候选中混入物理荒谬（如船放慢脚步、木箱竹编、听见灯笼声、靠岸反写上船、潜行时高声解释）、凭空编造的名单外具名人名（非 [实体]/[事件] 中的人名一律改为无名泛称如“老摊主/路人/伙计”或删去称呼），或擅自钻入非 [状态] 视角人物的内部心理/触觉描写，必须彻底切除并改写为合乎情理、符合当前视角的具体可见动作。",
        "直接输出最终局部正文纯文本，不要输出标题、解释、编号、JSON 或 Markdown 代码块。",
      ].join("\n");

      const candidateBlocks = input.candidates
        .map((c, idx) => {
          const preferredTag =
            input.preferredSeedIndex === idx ? "（优先参考底稿）" : "";
          return `--- 本地 14B 候选 #${idx + 1}（seed=${c.seed}, ${countEffectiveChars(c.text)}字）${preferredTag} ---\n${c.text}`;
        })
        .join("\n\n");

      const userParts = [
        `【原始局部任务 Prompt（唯一事实准绳）】\n${input.rawLocalPrompt.trim()}`,
        input.segment.dialogueAnchors?.length
          ? `【必须以直接引语保留的对白回合（切勿压扁成第三人称旁白）】\n${input.segment.dialogueAnchors.map((d, i) => `${i + 1}. ${d}`).join("\n")}`
          : "",
        input.segment.mustAvoid?.length
          ? `【本段硬留白与视角/钩子禁区（严格遵守，不得写破）】\n${input.segment.mustAvoid.map((m, i) => `${i + 1}. ${m}`).join("\n")}`
          : "",
        input.prevSegmentText?.trim()
          ? `【上一段已过检完整正文（只作状态承接参照，严禁照抄其中任何 >=10 字原句）】\n${input.prevSegmentText.trim()}`
          : "",
        `【本地 14B 多路风格候选】\n${candidateBlocks}`,
      ];

      if (input.repairContext) {
        userParts.push(
          [
            `【定向返修（第 ${input.repairContext.attempt} 轮）——上一版整合稿触发了以下硬门禁，请只修病灶、保留其余自然语感】`,
            `上一版整合稿（${countEffectiveChars(input.repairContext.previousIntegratedText)}字）：`,
            input.repairContext.previousIntegratedText,
            "必须逐条解决的违规清单：",
            ...input.repairContext.issues.map((item, idx) => `${idx + 1}. ${item}`),
            `再次提醒：最终有效字数必须严格在 ${minChars}～${maxChars} 字之间，且绝不照抄上一段任何连续 10 字原句。`,
          ].join("\n"),
        );
      }

      const text = await roleRunner.invoker.runIsolatedAgent({
        role: "styleEditor",
        baseSystemPrompt,
        userPrompt: userParts.filter(Boolean).join("\n\n"),
        executionOverrides: overrides,
        signal: input.signal,
      });

      const resolvedModel =
        config.integrator?.modelId ??
        roleRunner.invoker.runtime.resolveModelForRole("styleEditor").id;

      return {
        text: cleanIntegratedText(text),
        selectedSeedIndex: input.preferredSeedIndex ?? 0,
        modelId: resolvedModel,
      };
    },
  };
}

function createDefaultFactJudgeAdapter(
  roleRunner: IsolatedRoleAgentRunner,
  config: StyleRendererConfig,
): AtomicFactJudgeAdapter {
  const overrides: RoleExecutionOverrides = {
    thinkingLevel: "low",
    temperature: 0.05,
    maxTokens: 4096,
    ...(toExecutionOverrides(config.factJudge) ?? {}),
  };

  return {
    async judge(input) {
      const baseSystemPrompt = [
        "你是只读原子事实核查裁判（绝不重写正文）。请逐条核对【候选正文】是否准确兑现了【目标事件列表】的每一条事实。",
        "【核查标准】",
        "1. 逐条检查每条事件：主体是谁、客体是谁、否定语义（没有/未曾/不肯/绝不）、数字/时辰/数量、动作结果是否 100% 一致。合理文学化表达或自然对白视作 covered=true；但漏写、张冠李戴（换主客体）、否定反转、数字篡改、结果相反必须判 covered=false 并写出简明原因。",
        "2. 同时检查是否存在明显物理/常识荒谬（如把船写成放慢脚步、木箱竹编、听见灯笼声、潜行时自曝、把船比成轿子等），若有请写入 `absurdityIssues`；无则为空数组。",
        "3. 若提供了【上一段过检正文】，检查候选正文是否与上段天气/光源/持物/伤势/位置/动作方向直接矛盾（如上段雨停本段被雨淋湿、靠岸却反写上船），若有请写入 `contradictionIssues`；无则为空数组。",
        "只输出严格合法 JSON：",
        JSON.stringify(
          {
            passed: true,
            beatResults: [
              { beatIndex: 1, covered: true, issue: "" },
            ],
            absurdityIssues: [],
            contradictionIssues: [],
          },
          null,
          2,
        ),
      ].join("\n");

      const userPrompt = JSON.stringify(
        {
          segmentPos: input.segment.segmentPos,
          entities: input.segment.entities,
          beats: input.segment.beats.map((b, i) => ({ beatIndex: i + 1, event: b })),
          ...(input.prevSegmentText?.trim()
            ? { previousPassedSegment: input.prevSegmentText.trim().slice(-400) }
            : {}),
          candidateProse: input.candidateText,
        },
        null,
        2,
      );

      const parsed = await roleRunner.invoker.runIsolatedStructuredJson<Partial<AtomicFactJudgeResult>>({
        role: "extractor",
        baseSystemPrompt,
        userPrompt,
        executionOverrides: overrides,
        signal: input.signal,
        validate: (raw) => {
          if (!raw || typeof raw !== "object") {
            return { ok: false, errors: ["返回结果不是 JSON 对象"] };
          }
          const obj = raw as Partial<AtomicFactJudgeResult>;
          if (!Array.isArray(obj.beatResults)) {
            return { ok: false, errors: ["缺少 beatResults 数组"] };
          }
          return { ok: true, value: obj };
        },
      });

      const beatResults = input.segment.beats.map((_b, idx) => {
        const hit = (parsed.beatResults ?? []).find((r) => r.beatIndex === idx + 1);
        const covered = hit ? Boolean(hit.covered) : true;
        return {
          beatIndex: idx + 1,
          covered,
          ...(hit?.issue && !covered ? { issue: String(hit.issue).trim() } : {}),
        };
      });
      const absurdityIssues = Array.isArray(parsed.absurdityIssues)
        ? parsed.absurdityIssues.map((s) => String(s ?? "").trim()).filter(Boolean)
        : [];
      const contradictionIssues = Array.isArray(parsed.contradictionIssues)
        ? parsed.contradictionIssues.map((s) => String(s ?? "").trim()).filter(Boolean)
        : [];

      const allBeatsCovered = beatResults.every((b) => b.covered);
      const semanticClean =
        !input.checkAbsurdityAndContradiction ||
        (absurdityIssues.length === 0 && contradictionIssues.length === 0);

      return {
        passed: allBeatsCovered && semanticClean,
        beatResults,
        absurdityIssues,
        contradictionIssues,
      };
    },
  };
}

function createDefaultStageDSurgicalAdapter(
  roleRunner: IsolatedRoleAgentRunner,
  config: StyleRendererConfig,
): StageDSurgicalAdapter {
  const overrides: RoleExecutionOverrides = {
    thinkingLevel: "low",
    temperature: 0.25,
    maxTokens: 4096,
    ...(toExecutionOverrides(config.integrator) ?? {}),
  };

  return {
    async proposeReplacements(input) {
      const parsed = await roleRunner.invoker.runIsolatedStructuredJson<{
        replacements?: StyleEditReplacement[];
      }>({
        role: "styleEditor",
        baseSystemPrompt: [
          "你是整章终态微复读手术刀编辑器。严禁重写全章！只针对下面列出的极少数跨段重复句或多余套语，提出精确的单句局部替换。",
          "每条替换的 `original` 必须是正文中的精确连续原句（长度 >= 8 字），`revised` 在保留全部事实与人名的前提下消除重复或套语。",
          "只输出合法 JSON：{ \"replacements\": [ { \"original\": \"...\", \"revised\": \"...\", \"reason\": \"...\" } ] }",
        ].join("\n"),
        userPrompt: JSON.stringify(
          {
            findings: input.findings,
            chapterContent: input.content,
          },
          null,
          2,
        ),
        executionOverrides: overrides,
        signal: input.signal,
      });
      return Array.isArray(parsed.replacements) ? parsed.replacements : [];
    },
  };
}

interface EvaluatedCandidate {
  text: string;
  source: StyleRenderSegmentTelemetry["source"];
  selectedSeedIndex?: number;
  l0: L0GateEvaluation;
  systemOne: RenderedSegmentSemanticAuditResult | null;
  factJudge: AtomicFactJudgeResult;
  hardIssueCount: number;
  softIssueCount: number;
  issues: string[];
  allPassed: boolean;
}

function summarizeCandidateEvaluation(input: {
  text: string;
  source: StyleRenderSegmentTelemetry["source"];
  selectedSeedIndex?: number;
  l0: L0GateEvaluation;
  systemOne: RenderedSegmentSemanticAuditResult | null;
  factJudge: AtomicFactJudgeResult;
}): EvaluatedCandidate {
  const issues: string[] = [];
  let hardIssueCount = 0;
  let softIssueCount = 0;

  for (const v of input.l0.violations) {
    issues.push(`[L0:${v.code}] ${v.message}`);
    if (v.severity === "hard") hardIssueCount += 1;
    else softIssueCount += 1;
  }

  if (input.systemOne) {
    for (const flag of input.systemOne.flags) {
      issues.push(flag.diagnostic);
      if (flag.code === "MECHANICAL_CLOSURE_SLOP") {
        softIssueCount += 1;
      } else {
        hardIssueCount += 1;
      }
    }
  }

  for (const br of input.factJudge.beatResults) {
    if (!br.covered) {
      hardIssueCount += 1;
      issues.push(
        `[事实漏错·事件${br.beatIndex}] ${br.issue || "未完整兑现该事件的主客体/否定/数字/动作结果"}`,
      );
    }
  }
  for (const abs of input.factJudge.absurdityIssues) {
    hardIssueCount += 1;
    issues.push(`[事实裁判·常识荒谬] ${abs}`);
  }
  for (const con of input.factJudge.contradictionIssues) {
    hardIssueCount += 1;
    issues.push(`[事实裁判·跨段矛盾] ${con}`);
  }

  return {
    text: input.text,
    source: input.source,
    selectedSeedIndex: input.selectedSeedIndex,
    l0: input.l0,
    systemOne: input.systemOne,
    factJudge: input.factJudge,
    hardIssueCount,
    softIssueCount,
    issues,
    allPassed: hardIssueCount === 0 && softIssueCount === 0,
  };
}

function rankCandidatesBestFirst(
  a: EvaluatedCandidate,
  b: EvaluatedCandidate,
): number {
  // 1. Prefer candidates that passed everything
  if (a.allPassed !== b.allPassed) return a.allPassed ? -1 : 1;
  // 2. Prefer zero hard L0 format/cliché/repeat/entity errors
  const aHardL0 = a.l0.violations.filter((v) => v.severity === "hard").length;
  const bHardL0 = b.l0.violations.filter((v) => v.severity === "hard").length;
  if (aHardL0 !== bHardL0) return aHardL0 - bHardL0;
  // 3. Prefer 100% atomic beats covered
  const aMissedBeats = a.factJudge.beatResults.filter((r) => !r.covered).length;
  const bMissedBeats = b.factJudge.beatResults.filter((r) => !r.covered).length;
  if (aMissedBeats !== bMissedBeats) return aMissedBeats - bMissedBeats;
  // 4. Prefer fewer total hard issues (absurdity / contradiction)
  if (a.hardIssueCount !== b.hardIssueCount) return a.hardIssueCount - b.hardIssueCount;
  // 5. Prefer within length window
  if (a.l0.inLengthRange !== b.l0.inLengthRange) return a.l0.inLengthRange ? -1 : 1;
  // 6. Prefer fewer soft issues (mechanical closure slop / grace length)
  return a.softIssueCount - b.softIssueCount;
}

function rankLocalSeedPreFilter(
  candidate: LocalStyleSeedCandidate,
  l0: L0GateEvaluation,
): number {
  let score = 100;
  for (const v of l0.violations) {
    if (v.code === "FORMAT_OR_QUOTE_BROKEN") score -= 60;
    else if (v.code === "BODY_CHAPTER_CLICHE") score -= 35;
    else if (v.code === "CROSS_SEGMENT_VERBATIM_REPEAT") score -= 35;
    else if (v.code === "WHITELIST_ENTITY_CORRUPTED") score -= 30;
    else if (v.code === "LENGTH_OUT_OF_RANGE") score -= v.severity === "hard" ? 25 : 10;
    else score -= 20;
  }
  return score;
}

/**
 * Production Hybrid Style Renderer orchestrating Stage A -> B -> C -> D (docs/19).
 */
export class HybridStyleRenderer {
  private readonly config: StyleRendererConfig;
  private readonly seedSampler: StyleSeedSampler;
  private readonly integrator?: StyleRenderIntegratorAdapter;
  private readonly factJudge?: AtomicFactJudgeAdapter;
  private readonly stageDSurgical?: StageDSurgicalAdapter;
  private readonly decisionProvider?: TypedDecisionProvider;
  private readonly roleRunner?: IsolatedRoleAgentRunner;
  private readonly onSegmentProgress?: HybridStyleRendererOptions["onSegmentProgress"];

  constructor(options: HybridStyleRendererOptions) {
    this.config = options.config;
    this.roleRunner = options.roleRunner;
    this.decisionProvider = options.decisionProvider;
    this.onSegmentProgress = options.onSegmentProgress;
    this.seedSampler =
      options.seedSampler ??
      new OpenAiLocalStyleSeedClient(options.config.localSeed);
    this.integrator =
      options.integrator ??
      (options.roleRunner
        ? createDefaultIntegratorAdapter(options.roleRunner, options.config)
        : undefined);
    this.factJudge =
      options.factJudge ??
      (options.roleRunner
        ? createDefaultFactJudgeAdapter(options.roleRunner, options.config)
        : undefined);
    this.stageDSurgical =
      options.stageDSurgical ??
      (options.roleRunner
        ? createDefaultStageDSurgicalAdapter(options.roleRunner, options.config)
        : undefined);
  }

  private async evaluateCandidate(input: {
    text: string;
    source: StyleRenderSegmentTelemetry["source"];
    selectedSeedIndex?: number;
    segment: StyleRenderSegmentSpec;
    prevSegmentText?: string;
    prevTail: string;
    targetCharsRange: [number, number];
    signal?: AbortSignal;
  }): Promise<EvaluatedCandidate> {
    // Gate C1: Pure deterministic L0 (<1ms)
    const l0 = evaluateSegmentL0Gate(input.text, {
      segmentPos: input.segment.segmentPos,
      entities: input.segment.entities,
      beats: input.segment.beats,
      prevSegmentText: input.prevSegmentText,
      prevTail: input.prevTail,
      targetCharsRange: input.targetCharsRange,
      forbiddenClassicNames: this.config.forbiddenClassicNames,
    });

    // Short-circuit remote JEV / FactJudge LLM calls if text is empty or severely format-broken
    const isEmptyOrUnusable =
      l0.effectiveCharCount === 0 ||
      l0.violations.some(
        (v) =>
          v.code === "FORMAT_OR_QUOTE_BROKEN" &&
          (v.message.includes("空文本") || v.message.includes("死循环")),
      );
    if (isEmptyOrUnusable) {
      return summarizeCandidateEvaluation({
        text: input.text,
        source: input.source,
        selectedSeedIndex: input.selectedSeedIndex,
        l0,
        systemOne: null,
        factJudge: {
          passed: false,
          beatResults: input.segment.beats.map((_b, idx) => ({
            beatIndex: idx + 1,
            covered: false,
            issue: "L0 硬闸门已拦截空文本或格式损坏，跳过冗余事实裁判",
          })),
          absurdityIssues: [],
          contradictionIssues: [],
        },
      });
    }

    // Gate C2 (JEV-1.14) + Gate C3 (Read-Only Atomic Fact Judge) run in parallel
    const useSystemOne =
      (this.config.enableSystemOneGuard ?? true) &&
      Boolean(this.decisionProvider?.isEnabled());

    const systemOnePromise = useSystemOne
      ? this.decisionProvider!
          .auditRenderedSegmentWithSystemOne(
            {
              segmentText: input.text,
              segmentPos: input.segment.segmentPos,
              prevSegmentText: input.prevSegmentText,
              prevTail: input.prevTail,
              beats: input.segment.beats,
            },
            input.signal,
          )
          .catch(() => null)
      : Promise.resolve(null);

    const factJudgePromise: Promise<AtomicFactJudgeResult> = this.factJudge
      ? this.factJudge.judge({
          segment: input.segment,
          candidateText: input.text,
          prevSegmentText: input.prevSegmentText,
          checkAbsurdityAndContradiction: true,
          signal: input.signal,
        })
      : Promise.resolve({
          passed: true,
          beatResults: input.segment.beats.map((_b, idx) => ({
            beatIndex: idx + 1,
            covered: true,
          })),
          absurdityIssues: [],
          contradictionIssues: [],
        });

    const [systemOne, factJudge] = await Promise.all([
      systemOnePromise,
      factJudgePromise,
    ]);

    return summarizeCandidateEvaluation({
      text: input.text,
      source: input.source,
      selectedSeedIndex: input.selectedSeedIndex,
      l0,
      systemOne,
      factJudge,
    });
  }

  /**
   * Renders an ordered list of event segments via true sliding window (Stage A -> B -> C -> D).
   */
  async renderSegments(input: {
    segments: StyleRenderSegmentSpec[];
    protectedEntityNames?: string[];
    signal?: AbortSignal;
  }): Promise<HybridChapterRenderResult> {
    if (this.config.mode === "off") {
      throw new Error("HybridStyleRenderer cannot run when styleRenderer.mode === 'off'.");
    }
    if (input.segments.length === 0) {
      throw new Error("HybridStyleRenderer requires at least 1 segment.");
    }

    const totalStartedAt = Date.now();
    const mode = this.config.mode;
    const cluster = this.config.cluster || "style_zhanghui";
    const targetCharsRange: [number, number] = this.config.targetCharsRange ?? [150, 320];
    const maxRepairAttempts = Math.max(0, this.config.maxRepairAttempts ?? 2);
    const seedCount = Math.max(1, this.config.localSeed.seedCount ?? 3);
    const baseSeedStart = this.config.localSeed.baseSeed ?? 42;

    const outputs: HybridSegmentRenderOutput[] = [];
    const warnings: string[] = [];
    let prevPassedText = "";
    let resolvedIntegratorModelId: string | undefined = this.config.integrator?.modelId;

    for (let idx = 0; idx < input.segments.length; idx++) {
      input.signal?.throwIfAborted();
      const seg = input.segments[idx]!;
      const segStartedAt = Date.now();
      const prevTail =
        idx === 0
          ? (seg.prevTail?.trim() ?? "")
          : extractCleanPrevTail(prevPassedText, 80, 120);
      const prevSegmentText = idx === 0 ? (seg.prevTail?.trim() ?? "") : prevPassedText;

      const rawLocalPrompt = buildStyleRendererPrompt({
        cluster,
        segment: seg,
        prevTail,
        targetCharsRange,
      });

      // Stage A: Local 14B multi-seed sampling
      this.onSegmentProgress?.({
        index: idx,
        total: input.segments.length,
        segmentId: seg.id,
        phase: "sampling",
        detail: `Sampling ${seedCount} seeds from ${this.config.localSeed.modelId}`,
      });
      const seedBatch = await this.seedSampler.sampleSeeds({
        prompt: rawLocalPrompt,
        seedCount,
        baseSeed: baseSeedStart + idx * 10,
        signal: input.signal,
      });

      // Rank local seeds by instant L0 quality to select the cleanest voice base
      const rankedLocal = seedBatch.candidates
        .map((candidate) => {
          const l0 = evaluateSegmentL0Gate(candidate.text, {
            segmentPos: seg.segmentPos,
            entities: seg.entities,
            beats: seg.beats,
            prevSegmentText,
            prevTail,
            targetCharsRange,
            forbiddenClassicNames: this.config.forbiddenClassicNames,
          });
          return {
            candidate,
            l0,
            score: rankLocalSeedPreFilter(candidate, l0),
          };
        })
        .sort((a, b) => b.score - a.score);

      const evaluatedPool: EvaluatedCandidate[] = [];
      let chosen: EvaluatedCandidate | undefined;
      let repairAttempts = 0;

      // Mode branch 1: `select_first_with_fallback` or `local_only` — try local seeds directly first
      if (mode === "select_first_with_fallback" || mode === "local_only") {
        this.onSegmentProgress?.({
          index: idx,
          total: input.segments.length,
          segmentId: seg.id,
          phase: "gating",
          detail: "Evaluating top local 14B candidates",
        });

        for (const item of rankedLocal) {
          const hasHardL0 = item.l0.violations.some((v) => v.severity === "hard");
          // In select_first mode, skip full JEV+Fact LLM check on candidates that already failed hard L0
          if (mode === "select_first_with_fallback" && hasHardL0) {
            continue;
          }
          const evalRes = await this.evaluateCandidate({
            text: item.candidate.text,
            source: "local_direct",
            selectedSeedIndex: item.candidate.seedIndex,
            segment: seg,
            prevSegmentText,
            prevTail,
            targetCharsRange,
            signal: input.signal,
          });
          evaluatedPool.push(evalRes);
          if (evalRes.allPassed) {
            chosen = evalRes;
            break;
          }
          if (mode === "local_only") {
            // Evaluate top 2 local candidates at most before local repair
            if (evaluatedPool.length >= 2) break;
          }
        }
      }

      // Mode branch 2: `local_only` repair loop (zero cloud Last-Writer)
      if (!chosen && mode === "local_only") {
        let currentBest =
          [...evaluatedPool].sort(rankCandidatesBestFirst)[0] ??
          (await this.evaluateCandidate({
            text: rankedLocal[0]!.candidate.text,
            source: "local_direct",
            selectedSeedIndex: rankedLocal[0]!.candidate.seedIndex,
            segment: seg,
            prevSegmentText,
            prevTail,
            targetCharsRange,
            signal: input.signal,
          }));
        if (!evaluatedPool.includes(currentBest)) {
          evaluatedPool.push(currentBest);
        }

        for (let attempt = 1; attempt <= maxRepairAttempts; attempt++) {
          if (currentBest.allPassed) break;
          repairAttempts = attempt;
          this.onSegmentProgress?.({
            index: idx,
            total: input.segments.length,
            segmentId: seg.id,
            phase: "repairing",
            detail: `Local 14B repair attempt ${attempt}/${maxRepairAttempts}`,
          });
          const repairPrompt = buildLocalRepairPrompt({
            cluster,
            segment: seg,
            prevTail,
            previousDraft: currentBest.text,
            correctionInstruction: currentBest.issues.slice(0, 4).join("；"),
            targetCharsRange,
          });
          const repairedBatch = await this.seedSampler.sampleSeeds({
            prompt: repairPrompt,
            seedCount: 1,
            baseSeed: baseSeedStart + idx * 10 + 100 + attempt,
            temperature: 0.72,
            signal: input.signal,
          });
          const repairedCand = repairedBatch.candidates[0];
          if (!repairedCand) continue;
          const evalRes = await this.evaluateCandidate({
            text: repairedCand.text,
            source: "local_repaired",
            selectedSeedIndex: currentBest.selectedSeedIndex,
            segment: seg,
            prevSegmentText,
            prevTail,
            targetCharsRange,
            signal: input.signal,
          });
          evaluatedPool.push(evalRes);
          currentBest = [...evaluatedPool].sort(rankCandidatesBestFirst)[0]!;
          if (currentBest.allPassed) {
            chosen = currentBest;
            break;
          }
        }
        chosen = chosen ?? [...evaluatedPool].sort(rankCandidatesBestFirst)[0]!;
      }

      // Mode branch 3: `seed_integrated` (or fallback from `select_first_with_fallback`)
      if (!chosen) {
        if (!this.integrator) {
          throw new Error(
            "HybridStyleRenderer requires an integrator adapter (or roleRunner) in seed_integrated / select_first_with_fallback mode.",
          );
        }

        const primarySeedIdx = rankedLocal[0]?.candidate.seedIndex ?? 0;
        const alternateSeedIdx = rankedLocal[1]?.candidate.seedIndex ?? primarySeedIdx;

        this.onSegmentProgress?.({
          index: idx,
          total: input.segments.length,
          segmentId: seg.id,
          phase: "integrating",
          detail: `Integrating ${seedBatch.candidates.length} local seeds`,
        });

        const firstInt = await this.integrator.integrate({
          segment: seg,
          rawLocalPrompt,
          candidates: seedBatch.candidates,
          prevSegmentText,
          prevTail,
          targetCharsRange,
          cluster,
          preferredSeedIndex: primarySeedIdx,
          signal: input.signal,
        });
        if (firstInt.modelId) resolvedIntegratorModelId = firstInt.modelId;

        this.onSegmentProgress?.({
          index: idx,
          total: input.segments.length,
          segmentId: seg.id,
          phase: "gating",
          detail: "Running L0 + JEV-1.14 + Atomic Fact Judge",
        });

        let latestEval = await this.evaluateCandidate({
          text: firstInt.text,
          source: "seed_integrated",
          selectedSeedIndex: firstInt.selectedSeedIndex ?? primarySeedIdx,
          segment: seg,
          prevSegmentText,
          prevTail,
          targetCharsRange,
          signal: input.signal,
        });
        evaluatedPool.push(latestEval);

        for (let attempt = 1; attempt <= maxRepairAttempts; attempt++) {
          if (latestEval.allPassed) break;
          repairAttempts = attempt;
          this.onSegmentProgress?.({
            index: idx,
            total: input.segments.length,
            segmentId: seg.id,
            phase: "repairing",
            detail: `Targeted repair ${attempt}/${maxRepairAttempts}: ${latestEval.issues[0]?.slice(0, 48) ?? ""}`,
          });

          const useAlternateBase = attempt === maxRepairAttempts && alternateSeedIdx !== primarySeedIdx;
          const repairedInt = await this.integrator.integrate({
            segment: seg,
            rawLocalPrompt,
            candidates: seedBatch.candidates,
            prevSegmentText,
            prevTail,
            targetCharsRange,
            cluster,
            preferredSeedIndex: useAlternateBase ? alternateSeedIdx : primarySeedIdx,
            repairContext: {
              attempt,
              previousIntegratedText: latestEval.text,
              issues: latestEval.issues,
            },
            signal: input.signal,
          });
          if (repairedInt.modelId) resolvedIntegratorModelId = repairedInt.modelId;

          latestEval = await this.evaluateCandidate({
            text: repairedInt.text,
            source: "seed_integrated",
            selectedSeedIndex: repairedInt.selectedSeedIndex,
            segment: seg,
            prevSegmentText,
            prevTail,
            targetCharsRange,
            signal: input.signal,
          });
          evaluatedPool.push(latestEval);
        }

        const best = [...evaluatedPool].sort(rankCandidatesBestFirst)[0]!;
        chosen = best.allPassed
          ? best
          : {
              ...best,
              source: "fallback_best_effort",
            };
        if (!best.allPassed) {
          warnings.push(
            `[${seg.id}] 经过 ${repairAttempts} 轮定向重整后仍余 ${best.issues.length} 项告警，已择优保留最佳候选：${best.issues.join(" | ")}`,
          );
        }
      }

      prevPassedText = chosen.text;
      const telemetry: StyleRenderSegmentTelemetry = {
        segmentId: seg.id,
        segmentPos: seg.segmentPos,
        source: chosen.source,
        charCount: chosen.l0.effectiveCharCount,
        inLengthRange: chosen.l0.inLengthRange,
        seedCount: seedBatch.candidates.length,
        selectedSeedIndex: chosen.selectedSeedIndex,
        repairAttempts,
        l0Passed: chosen.l0.passed,
        l0Violations: chosen.l0.violations.map((v) => `${v.code}: ${v.message}`),
        systemOneChecked: chosen.systemOne !== null,
        systemOnePassed: chosen.systemOne ? chosen.systemOne.passed : true,
        systemOneFlags: chosen.systemOne
          ? chosen.systemOne.flags.map((f) => `${f.code} (${f.probability.toFixed(2)})`)
          : [],
        factJudgePassed: chosen.factJudge.passed,
        factJudgeMissingBeats: chosen.factJudge.beatResults
          .filter((b) => !b.covered)
          .map((b) => `#${b.beatIndex}: ${b.issue || "未覆盖"}`),
        elapsedMs: Date.now() - segStartedAt,
      };

      outputs.push({
        segment: seg,
        finalText: chosen.text,
        telemetry,
      });

      this.onSegmentProgress?.({
        index: idx,
        total: input.segments.length,
        segmentId: seg.id,
        phase: "done",
        detail: `${telemetry.charCount}字 | ${telemetry.source} | repairs=${telemetry.repairAttempts}`,
      });
    }

    // Stage D: Mechanical Stitch + Lightweight Chapter-Wide Repeat / Formula Safety Scan
    let stitchedContent = outputs.map((o) => o.finalText).join("\n\n");
    let stageDSurgicalEditsApplied = 0;

    const chapterScan = detectChapterCrossSegmentRepeats(
      outputs.map((o) => ({ id: o.segment.id, text: o.finalText })),
      12,
    );
    const stageDFindings: string[] = [];
    for (const rep of chapterScan.crossRepeats.slice(0, 6)) {
      stageDFindings.push(
        `跨段整句重复（${rep.earlierSegmentId} 与 ${rep.laterSegmentId}）：「${rep.repeatedSnippet}」——请只改写后出现的那一处，保留所有事实与人物姓名`,
      );
    }
    if (chapterScan.totalZhengShiFormulaCount > 1) {
      stageDFindings.push(
        `全章出现 ${chapterScan.totalZhengShiFormulaCount} 处“正是：”章回韵语收束，请删改非章尾段中多余的“正是：”句`,
      );
    }

    if (stageDFindings.length > 0 && this.stageDSurgical && mode !== "local_only") {
      try {
        const replacements = await this.stageDSurgical.proposeReplacements({
          content: stitchedContent,
          findings: stageDFindings,
          signal: input.signal,
        });
        if (replacements.length > 0) {
          const allProtected = Array.from(
            new Set([
              ...(input.protectedEntityNames ?? []),
              ...input.segments.flatMap((s) => s.entities),
            ]),
          );
          const safe = applySafeStyleReplacements(
            stitchedContent,
            replacements,
            allProtected,
          );
          if (safe.applied.length > 0) {
            stitchedContent = safe.content;
            stageDSurgicalEditsApplied = safe.applied.length;
          }
        }
      } catch (err) {
        if (input.signal?.aborted) throw err;
        warnings.push(
          `[Stage D] 整章终态微复读手术刀调用失败，已保留机械拼接稿：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Recompute final stitched chapter metrics
    const finalParagraphs = stitchedContent
      .split(/\n{2,}/)
      .map((p, idx) => ({
        id: outputs[idx]?.segment.id ?? `seg_${idx + 1}`,
        text: p.trim(),
      }))
      .filter((p) => p.text.length > 0);
    const postScan = detectChapterCrossSegmentRepeats(finalParagraphs, 10);

    const bodyClicheLeakCount = outputs.filter(
      (o) =>
        o.segment.segmentPos === "body" &&
        o.telemetry.l0Violations.some((v) => v.startsWith("BODY_CHAPTER_CLICHE")),
    ).length;

    const report: StyleRenderReport = {
      mode,
      cluster,
      localModelId: this.config.localSeed.modelId,
      ...(resolvedIntegratorModelId
        ? { integratorModelId: resolvedIntegratorModelId }
        : {}),
      totalSegments: outputs.length,
      inLengthRangeCount: outputs.filter((o) => o.telemetry.inLengthRange).length,
      bodyClicheLeakCount,
      crossSegmentRepeatCount: postScan.crossRepeats.filter(
        (r) => r.laterSegmentIndex === r.earlierSegmentIndex + 1,
      ).length,
      factPassedCount: outputs.filter((o) => o.telemetry.factJudgePassed).length,
      systemOneFlaggedCount: outputs.filter((o) => !o.telemetry.systemOnePassed).length,
      localDirectAdoptedCount: outputs.filter(
        (o) => o.telemetry.source === "local_direct",
      ).length,
      stageDSurgicalEditsApplied,
      totalChars: countEffectiveChars(stitchedContent),
      totalElapsedMs: Date.now() - totalStartedAt,
      segments: outputs.map((o) => o.telemetry),
      warnings,
    };

    return {
      renderedContent: stitchedContent,
      segments: outputs,
      report,
    };
  }

  /**
   * Full ChapterStateMachine entrypoint: decomposes Writer plain-prose draft into segments
   * and executes sliding-window hybrid style rendering.
   */
  async renderChapterDraft(input: {
    draft: ChapterDraftPayload;
    brief?: ChapterBrief;
    knownEntities?: string[];
    signal?: AbortSignal;
  }): Promise<HybridChapterRenderResult> {
    if (!this.roleRunner) {
      throw new Error(
        "renderChapterDraft requires roleRunner to decompose the chapter draft into segments.",
      );
    }
    const segments = await segmentChapterDraft({
      roleRunner: this.roleRunner,
      draft: input.draft,
      brief: input.brief,
      knownEntities: input.knownEntities,
      targetCharsRange: this.config.targetCharsRange,
      segmenterOverride: this.config.segmenter,
      signal: input.signal,
    });
    return await this.renderSegments({
      segments,
      protectedEntityNames: input.knownEntities,
      signal: input.signal,
    });
  }
}
