import type { StyleRenderSegmentPosition } from "../domain/index.js";
import { detectMetaLeaks } from "../quality/index.js";

export interface StyleRenderStoryState {
  time?: string;
  location?: string;
  pov?: string;
  establishedFacts?: string[];
}

export interface StyleRenderSegmentSpec {
  id: string;
  segmentPos: StyleRenderSegmentPosition;
  tone: string;
  entities: string[];
  beats: string[];
  /** Key spoken exchanges from the Writer draft that should remain live dialogue instead of flattened narration */
  dialogueAnchors?: string[];
  /** Scene-level subtext/POV/hook guardrails preserved from ChapterBrief so rendered prose passes Auditor cleanly */
  mustAvoid?: string[];
  storyState?: StyleRenderStoryState;
  /** Optional explicit prev tail override (in sliding window mode, filled dynamically from prev passed segment) */
  prevTail?: string;
}

export type L0ViolationCode =
  | "LENGTH_OUT_OF_RANGE"
  | "BODY_CHAPTER_CLICHE"
  | "CROSS_SEGMENT_VERBATIM_REPEAT"
  | "INTRA_SEGMENT_VERBATIM_REPEAT"
  | "FORMAT_OR_QUOTE_BROKEN"
  | "WHITELIST_ENTITY_CORRUPTED";

export interface L0Violation {
  code: L0ViolationCode;
  severity: "hard" | "soft";
  message: string;
  snippet?: string;
}

export interface L0GateEvaluation {
  passed: boolean;
  effectiveCharCount: number;
  inLengthRange: boolean;
  bodyClicheHits: string[];
  crossSegmentRepeats: string[];
  missingRequiredEntities: string[];
  leakedClassicNames: string[];
  violations: L0Violation[];
}

export interface ChapterCrossRepeatFinding {
  earlierSegmentIndex: number;
  laterSegmentIndex: number;
  earlierSegmentId: string;
  laterSegmentId: string;
  repeatedSnippet: string;
  normalizedLength: number;
}

export const DEFAULT_FORBIDDEN_CLASSIC_NAMES: readonly string[] = [
  "宋江", "武松", "林冲", "鲁智深", "晁盖", "吴用", "李逵", "潘金莲", "西门庆", "燕青", "卢俊义",
  "贾宝玉", "林黛玉", "薛宝钗", "王熙凤", "贾母",
  "曹操", "刘备", "关羽", "张飞", "诸葛亮", "孙权", "周瑜", "吕布",
  "孙悟空", "猪八戒", "沙悟净", "唐僧",
  "郭靖", "黄蓉", "杨过", "小龙女", "张无忌", "令狐冲", "乔峰", "段誉", "虚竹", "韦小宝",
  "陆小凤", "楚留香", "李寻欢", "叶孤城", "西门吹雪",
];

const INSTRUCTION_LEAK_RE =
  /(\[位置\]|\[基调\]|\[状态\]|\[已确认\]|\[实体\]|\[前文\]|\[事件\]|\[长度\]|\[任务\]|\[约束\]|\[上一稿\]|\[纠错\]|\[修复要求\]|\[正文\]|<\|style:|<\|endoftext\|>|<\|im_end\|>|上轮漏写|请重写本段|请严格按实体表|按审校意见|以下是重写|以下是修正|修正后的正文|(?:^|[，。！？\n\s“"「])(?:第\d+天(?:清晨|上午|中午|午后|傍晚|夜晚|深夜)?|Day\s*\d+))/i;

const BODY_OPEN_CLICHE_RE =
  /(?:^|[。！？\n\s“"「])(?:却说|话说|且说|再说|话分两头|闲话休提|单表)/g;

const BODY_CLOSE_CLICHE_RE =
  /(?:正是[：:]|但见[：:]|且看下文|且听下回|下回分解|欲知后事如何|毕竟后事如何|毕竟[^。！？\n]{1,14}如何)/g;

const OPEN_FORBIDDEN_CLOSE_CLICHE_RE =
  /(?:且看下文|且听下回|下回分解|欲知后事如何|毕竟后事如何|毕竟[^。！？\n]{1,14}如何|正是[：:])/g;

const RUNAWAY_LOOP_RE = /(.{6,24})\1{2,}/;
const CLEAN_END_RE = /[。！？…”"」』）】]$/;

export function countEffectiveChars(text: string): number {
  return (text ?? "").replace(/\s+/g, "").length;
}

/**
 * Extracts the trailing 80..120 chars of previous passed prose at a clean punctuation boundary.
 */
export function extractCleanPrevTail(
  prose: string,
  minChars = 80,
  maxChars = 120,
): string {
  const clean = (prose ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const tail = clean.slice(-maxChars);
  const maxCut = tail.length - minChars;
  if (maxCut > 0) {
    const punctMatch = tail.slice(0, maxCut).match(/[，。！？；：、…”"」]/);
    if (punctMatch && punctMatch.index !== undefined) {
      const sliced = tail.slice(punctMatch.index + 1).trim();
      if (sliced.length >= Math.floor(minChars * 0.72)) {
        return sliced;
      }
    }
  }
  return tail.trim();
}

/**
 * Exact local 14B strict_render prompt format matching docs/18 §9.1.
 * Clamps prevTail and establishedFacts so total prompt stays safely under vLLM max_model_len (2048).
 */
export function buildStyleRendererPrompt(input: {
  cluster: string;
  segment: StyleRenderSegmentSpec;
  prevTail: string;
  targetCharsRange?: [number, number];
  task?: "strict_render" | "free_render";
}): string {
  const [minChars, maxChars] = input.targetCharsRange ?? [150, 320];
  const task = input.task ?? "strict_render";
  const st = input.segment.storyState;
  const time = st?.time?.trim() || "未明";
  const location = st?.location?.trim() || "未明";
  const pov = st?.pov?.trim() || "未明";

  const clampedPrevTail = input.prevTail.trim().slice(-140);
  const established = (st?.establishedFacts ?? [])
    .map((f) => f.trim())
    .filter(Boolean)
    .join("；")
    .slice(0, 160);

  const lines = [
    `<|style:${input.cluster}|>`,
    `[位置] ${input.segment.segmentPos}`,
    `[基调] ${input.segment.tone || "自然叙事"}`,
    `[状态] 时间=${time}；地点=${location}；视角=${pov}`,
  ];
  if (established) {
    lines.push(`[已确认] ${established}`);
  }
  lines.push(
    `[实体] ${input.segment.entities.join("、")}`,
    `[前文] ${clampedPrevTail || "（章首无前文）"}`,
    `[事件]`,
    ...input.segment.beats.map((beat, idx) => `${idx + 1}. ${beat.trim()}`),
    `[长度] ${minChars}–${maxChars}字`,
    `[任务] ${task}`,
    `[约束] 完整兑现全部事件；不得新增人物或背景设定；不得改变主体、客体、否定、数字和动作结果；仅可补充连接动作、语气与必要对白。`,
    `[正文]`,
  );
  return `${lines.join("\n")}\n`;
}

/**
 * Local 14B repair prompt format matching docs/18 §9.2 (used in `local_only` mode).
 */
export function buildLocalRepairPrompt(input: {
  cluster: string;
  segment: StyleRenderSegmentSpec;
  prevTail: string;
  previousDraft: string;
  correctionInstruction: string;
  targetCharsRange?: [number, number];
}): string {
  const [minChars, maxChars] = input.targetCharsRange ?? [150, 320];
  const st = input.segment.storyState;
  const time = st?.time?.trim() || "未明";
  const location = st?.location?.trim() || "未明";
  const pov = st?.pov?.trim() || "未明";
  const clampedPrevTail = input.prevTail.trim().slice(-120);

  const lines = [
    `<|style:${input.cluster}|>`,
    `[位置] ${input.segment.segmentPos}`,
    `[基调] ${input.segment.tone || "自然叙事"}`,
    `[状态] 时间=${time}；地点=${location}；视角=${pov}`,
    `[实体] ${input.segment.entities.join("、")}`,
    `[前文] ${clampedPrevTail || "（章首无前文）"}`,
    `[事件]`,
    ...input.segment.beats.map((beat, idx) => `${idx + 1}. ${beat.trim()}`),
    `[长度] ${minChars}–${maxChars}字`,
    `[上一稿]`,
    input.previousDraft.trim().slice(0, 480),
    `[纠错] ${input.correctionInstruction.trim().slice(0, 260)}`,
    `[修复要求] 输出完整修正稿；保留未指出错误的内容；不得续写上一稿，不得只输出修改句。`,
    `[正文]`,
  ];
  return `${lines.join("\n")}\n`;
}

interface NormalizedCharMap {
  norm: string;
  /** Maps each index in `norm` back to original string index */
  origIndices: number[];
}

function normalizeForVerbatimOverlap(text: string): NormalizedCharMap {
  const chars: string[] = [];
  const origIndices: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/[\u4e00-\u9fa5a-zA-Z0-9]/.test(ch)) {
      chars.push(ch.toLowerCase());
      origIndices.push(i);
    }
  }
  return { norm: chars.join(""), origIndices };
}

/**
 * Finds contiguous normalized overlaps of length >= `minRunChars` between `currentText` and `referenceText`.
 * Returns exact original snippets from `currentText` (deduplicated, maximal runs).
 */
export function findVerbatimOverlaps(
  currentText: string,
  referenceText: string,
  minRunChars = 10,
): string[] {
  if (!currentText || !referenceText || minRunChars < 4) return [];
  const cur = normalizeForVerbatimOverlap(currentText);
  const ref = normalizeForVerbatimOverlap(referenceText);
  if (cur.norm.length < minRunChars || ref.norm.length < minRunChars) return [];

  const refWindows = new Set<string>();
  for (let i = 0; i <= ref.norm.length - minRunChars; i++) {
    refWindows.add(ref.norm.slice(i, i + minRunChars));
  }

  const hits: string[] = [];
  let i = 0;
  while (i <= cur.norm.length - minRunChars) {
    const win = cur.norm.slice(i, i + minRunChars);
    if (!refWindows.has(win)) {
      i += 1;
      continue;
    }
    // Expand maximal overlap against ref.norm
    let end = i + minRunChars;
    while (
      end < cur.norm.length &&
      ref.norm.includes(cur.norm.slice(i, end + 1))
    ) {
      end += 1;
    }
    const origStart = cur.origIndices[i]!;
    const origEnd = cur.origIndices[end - 1]! + 1;
    const snippet = currentText.slice(origStart, origEnd).trim();
    if (snippet && !hits.includes(snippet)) {
      hits.push(snippet);
    }
    i = end;
  }
  return hits;
}

/**
 * Detects long verbatim duplicate clauses repeated inside the same segment.
 */
export function findIntraSegmentRepeats(
  text: string,
  minRunChars = 14,
): string[] {
  const cur = normalizeForVerbatimOverlap(text);
  if (cur.norm.length < minRunChars * 2) return [];

  const firstPos = new Map<string, number>();
  const hits: string[] = [];
  let i = 0;
  while (i <= cur.norm.length - minRunChars) {
    const win = cur.norm.slice(i, i + minRunChars);
    const prev = firstPos.get(win);
    if (prev !== undefined && i - prev >= minRunChars) {
      let end = i + minRunChars;
      let prevEnd = prev + minRunChars;
      while (
        end < cur.norm.length &&
        prevEnd < i &&
        cur.norm[end] === cur.norm[prevEnd]
      ) {
        end += 1;
        prevEnd += 1;
      }
      const snippet = text
        .slice(cur.origIndices[i]!, cur.origIndices[end - 1]! + 1)
        .trim();
      if (snippet && !hits.includes(snippet)) {
        hits.push(snippet);
      }
      i = end;
      continue;
    }
    if (prev === undefined) {
      firstPos.set(win, i);
    }
    i += 1;
  }
  return hits;
}

function hasUnbalancedQuotes(text: string): string | null {
  const pairChecks: Array<[string, string, string]> = [
    ["“", "”", "中文双引号“”"],
    ["「", "」", "直角引号「」"],
    ["『", "』", "双直角引号『』"],
  ];
  for (const [open, close, label] of pairChecks) {
    let balance = 0;
    for (const ch of text) {
      if (ch === open) balance += 1;
      else if (ch === close) {
        balance -= 1;
        if (balance < 0) return `${label}出现多余闭合符`;
      }
    }
    if (balance !== 0) return `${label}未闭合（差 ${balance} 个）`;
  }
  const asciiDoubleQuotes = (text.match(/"/g) ?? []).length;
  if (asciiDoubleQuotes % 2 !== 0) {
    return `英文双引号 " 数量为奇数 (${asciiDoubleQuotes})，未配对`;
  }
  return null;
}

function collectRegexMatches(text: string, pattern: RegExp): string[] {
  const hits: string[] = [];
  pattern.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(text)) !== null) {
    const clean = m[0].replace(/^[。！？\n\s“"「]+/, "").trim();
    if (clean && !hits.includes(clean)) {
      hits.push(clean);
    }
  }
  return hits;
}

/**
 * Pure deterministic L0 segment gate (docs/19 §3.2, <1ms, zero LLM calls).
 */
export function evaluateSegmentL0Gate(
  text: string,
  options: {
    segmentPos: StyleRenderSegmentPosition;
    entities: string[];
    beats: string[];
    prevSegmentText?: string;
    prevTail?: string;
    targetCharsRange?: [number, number];
    minCrossRepeatChars?: number;
    forbiddenClassicNames?: readonly string[];
  },
): L0GateEvaluation {
  const trimmed = (text ?? "").trim();
  const [minChars, maxChars] = options.targetCharsRange ?? [150, 320];
  const minCrossRepeatChars = options.minCrossRepeatChars ?? 10;
  const effectiveCharCount = countEffectiveChars(trimmed);
  const inLengthRange =
    effectiveCharCount >= minChars && effectiveCharCount <= maxChars;
  const violations: L0Violation[] = [];

  // 1. Format / meta leak / quote / punctuation completeness
  if (!trimmed) {
    violations.push({
      code: "FORMAT_OR_QUOTE_BROKEN",
      severity: "hard",
      message: "渲染输出为空文本",
    });
  } else {
    const leakMatch = INSTRUCTION_LEAK_RE.exec(trimmed);
    if (leakMatch) {
      violations.push({
        code: "FORMAT_OR_QUOTE_BROKEN",
        severity: "hard",
        message: `正文出现提示词/标签泄漏「${leakMatch[0]}」`,
        snippet: leakMatch[0],
      });
    }
    const metaLeaks = detectMetaLeaks(trimmed);
    if (metaLeaks.length > 0) {
      violations.push({
        code: "FORMAT_OR_QUOTE_BROKEN",
        severity: "hard",
        message: `正文出现非正文元话术「${metaLeaks[0]!.text}」`,
        snippet: metaLeaks[0]!.text,
      });
    }
    const loopMatch = RUNAWAY_LOOP_RE.exec(trimmed);
    if (loopMatch) {
      violations.push({
        code: "FORMAT_OR_QUOTE_BROKEN",
        severity: "hard",
        message: `正文出现异常死循环重复片段「${loopMatch[1]}」`,
        snippet: loopMatch[1],
      });
    }
    const quoteErr = hasUnbalancedQuotes(trimmed);
    if (quoteErr) {
      violations.push({
        code: "FORMAT_OR_QUOTE_BROKEN",
        severity: "hard",
        message: `引号不配对：${quoteErr}`,
      });
    }
    if (!CLEAN_END_RE.test(trimmed)) {
      violations.push({
        code: "FORMAT_OR_QUOTE_BROKEN",
        severity: "hard",
        message: `段落结尾疑似截断，缺少句末标点（末尾为「${trimmed.slice(-12)}」）`,
        snippet: trimmed.slice(-12),
      });
    }
  }

  // 2. Hard length window
  if (!inLengthRange) {
    const diff =
      effectiveCharCount < minChars
        ? `偏短 ${minChars - effectiveCharCount} 字`
        : `偏长 ${effectiveCharCount - maxChars} 字`;
    // Soft if within 15% grace margin only for final fallback ranking, but flagged as violation for repair
    const withinGrace =
      effectiveCharCount >= Math.floor(minChars * 0.85) &&
      effectiveCharCount <= Math.ceil(maxChars * 1.15);
    violations.push({
      code: "LENGTH_OUT_OF_RANGE",
      severity: withinGrace ? "soft" : "hard",
      message: `有效字数 ${effectiveCharCount} 超出目标区间 [${minChars}, ${maxChars}]（${diff}）`,
    });
  }

  // 3. Position-aware chapter cliché ban
  const bodyClicheHits: string[] = [];
  if (options.segmentPos === "body") {
    bodyClicheHits.push(
      ...collectRegexMatches(trimmed, BODY_OPEN_CLICHE_RE),
      ...collectRegexMatches(trimmed, BODY_CLOSE_CLICHE_RE),
    );
  } else if (options.segmentPos === "chapter_open") {
    bodyClicheHits.push(
      ...collectRegexMatches(trimmed, OPEN_FORBIDDEN_CLOSE_CLICHE_RE),
    );
  }
  const uniqueCliches = Array.from(new Set(bodyClicheHits));
  if (uniqueCliches.length > 0) {
    violations.push({
      code: "BODY_CHAPTER_CLICHE",
      severity: "hard",
      message: `${options.segmentPos} 段禁止出现章回起承/收尾套语：${uniqueCliches.map((s) => `「${s}」`).join("、")}`,
      snippet: uniqueCliches[0],
    });
  }

  // 4. Cross-segment verbatim repeat (>= 10 contiguous normalized chars)
  const crossReference = [options.prevSegmentText ?? "", options.prevTail ?? ""]
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n");
  const crossSegmentRepeats = findVerbatimOverlaps(
    trimmed,
    crossReference,
    minCrossRepeatChars,
  );
  if (crossSegmentRepeats.length > 0) {
    violations.push({
      code: "CROSS_SEGMENT_VERBATIM_REPEAT",
      severity: "hard",
      message: `与上段过检正文存在连续 >=${minCrossRepeatChars} 字照抄复读：${crossSegmentRepeats.map((s) => `「${s}」`).join("、")}`,
      snippet: crossSegmentRepeats[0],
    });
  }

  // 4b. Intra-segment verbatim sentence copy-paste (>= 14 chars)
  const intraRepeats = findIntraSegmentRepeats(trimmed, 14);
  if (intraRepeats.length > 0) {
    violations.push({
      code: "INTRA_SEGMENT_VERBATIM_REPEAT",
      severity: "hard",
      message: `本段内部出现长句整句重复：「${intraRepeats[0]}」`,
      snippet: intraRepeats[0],
    });
  }

  // 5. Whitelist entity integrity & classic training-name leak prevention
  const beatsJoined = (options.beats ?? []).join("\n");
  const missingRequiredEntities: string[] = [];
  for (const rawEntity of options.entities ?? []) {
    const entity = rawEntity.trim();
    if (entity.length < 2) continue;
    // Only require literal appearance if the entity actually appears in this segment's beats
    if (beatsJoined.includes(entity) && !trimmed.includes(entity)) {
      missingRequiredEntities.push(entity);
    }
  }
  if (missingRequiredEntities.length > 0) {
    violations.push({
      code: "WHITELIST_ENTITY_CORRUPTED",
      severity: "hard",
      message: `事件中明确出现的关键实体在正文中缺失或被改写：${missingRequiredEntities.join("、")}`,
      snippet: missingRequiredEntities[0],
    });
  }

  const forbiddenPool = Array.from(
    new Set([
      ...DEFAULT_FORBIDDEN_CLASSIC_NAMES,
      ...(options.forbiddenClassicNames ?? []),
    ]),
  );
  const allowedText = `${(options.entities ?? []).join(" ")} ${beatsJoined} ${options.prevTail ?? ""}`;
  const leakedClassicNames = forbiddenPool.filter(
    (name) => name.length >= 2 && !allowedText.includes(name) && trimmed.includes(name),
  );
  if (leakedClassicNames.length > 0) {
    violations.push({
      code: "WHITELIST_ENTITY_CORRUPTED",
      severity: "hard",
      message: `正文泄漏训练语料原著专名：${leakedClassicNames.join("、")}`,
      snippet: leakedClassicNames[0],
    });
  }

  return {
    passed: violations.length === 0,
    effectiveCharCount,
    inLengthRange,
    bodyClicheHits: uniqueCliches,
    crossSegmentRepeats,
    missingRequiredEntities,
    leakedClassicNames,
    violations,
  };
}

/**
 * Stage D chapter-level deterministic scan across all stitched segments (including non-adjacent pairs).
 */
export function detectChapterCrossSegmentRepeats(
  segments: Array<{ id: string; text: string }>,
  minRunChars = 12,
): {
  crossRepeats: ChapterCrossRepeatFinding[];
  totalZhengShiFormulaCount: number;
} {
  const crossRepeats: ChapterCrossRepeatFinding[] = [];
  let totalZhengShiFormulaCount = 0;

  for (const seg of segments) {
    const matches = seg.text.match(/正是[：:]/g);
    if (matches) totalZhengShiFormulaCount += matches.length;
  }

  for (let j = 1; j < segments.length; j++) {
    const later = segments[j]!;
    for (let i = 0; i < j; i++) {
      const earlier = segments[i]!;
      const overlaps = findVerbatimOverlaps(later.text, earlier.text, minRunChars);
      for (const snippet of overlaps) {
        const normLen = normalizeForVerbatimOverlap(snippet).norm.length;
        crossRepeats.push({
          earlierSegmentIndex: i,
          laterSegmentIndex: j,
          earlierSegmentId: earlier.id,
          laterSegmentId: later.id,
          repeatedSnippet: snippet,
          normalizedLength: normLen,
        });
      }
    }
  }

  return {
    crossRepeats,
    totalZhengShiFormulaCount,
  };
}
