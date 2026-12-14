import type {
  IsolatedRoleAgentRunner,
  RoleExecutionOverrides,
} from "../agents/index.js";
import type {
  ChapterBrief,
  ChapterDraftPayload,
  RoleModelProfile,
  StyleRenderSegmentPosition,
} from "../domain/index.js";
import { countEffectiveChars, type StyleRenderSegmentSpec } from "./l0-segment-gate.js";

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

interface RawSegmentResponse {
  segments?: Array<{
    id?: string;
    tone?: string;
    entities?: string[];
    beats?: string[];
    dialogueAnchors?: string[];
    mustAvoid?: string[];
    storyState?: {
      time?: string;
      location?: string;
      pov?: string;
      establishedFacts?: string[];
    };
  }>;
}

function sanitizeDiegeticTimeLabel(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/第\s*\d+\s*[天日]\s*[·・,，\-]?\s*/g, "")
    .replace(/\bDay\s*\d+\b\s*[·・,，\-]?\s*/gi, "")
    .trim();
  return cleaned || undefined;
}

function assignSegmentPositions(
  items: Array<Omit<StyleRenderSegmentSpec, "segmentPos">>,
): StyleRenderSegmentSpec[] {
  return items.map((item, idx) => {
    const segmentPos: StyleRenderSegmentPosition =
      idx === 0
        ? "chapter_open"
        : idx === items.length - 1
          ? "chapter_close"
          : "body";
    return {
      ...item,
      segmentPos,
    };
  });
}

/**
 * Deterministic fallback segmenter when a draft is short or structured JSON output is sparse.
 * Groups non-empty body paragraphs into balanced chunks and splits sentences into atomic beats.
 */
export function buildDeterministicFallbackSegments(input: {
  content: string;
  knownEntities?: string[];
  targetSegmentChars?: number;
}): StyleRenderSegmentSpec[] {
  const targetChars = input.targetSegmentChars ?? 220;
  const paragraphs = (input.content ?? "")
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith("#") && !/^第[零一二三四五六七八九十百千\d]+章/.test(p));

  if (paragraphs.length === 0) {
    return [];
  }

  const buckets: string[][] = [];
  let current: string[] = [];
  let currentChars = 0;

  for (const para of paragraphs) {
    const pLen = countEffectiveChars(para);
    if (current.length > 0 && currentChars + pLen > targetChars * 1.25) {
      buckets.push(current);
      current = [para];
      currentChars = pLen;
    } else {
      current.push(para);
      currentChars += pLen;
    }
  }
  if (current.length > 0) {
    if (
      buckets.length > 0 &&
      currentChars < targetChars * 0.45 &&
      countEffectiveChars(buckets[buckets.length - 1]!.join("")) + currentChars <=
        targetChars * 1.6
    ) {
      buckets[buckets.length - 1]!.push(...current);
    } else {
      buckets.push(current);
    }
  }

  const cleanKnown = Array.from(
    new Set((input.knownEntities ?? []).map((e) => e.trim()).filter((e) => e.length >= 2)),
  );

  const rawItems = buckets.map((group, idx) => {
    const joined = group.join("\n");
    const sentences = joined
      .split(/(?<=[。！？])/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);
    const beats: string[] = [];
    if (sentences.length <= 4) {
      beats.push(...(sentences.length > 0 ? sentences : [joined]));
    } else {
      const stride = Math.ceil(sentences.length / 4);
      for (let i = 0; i < sentences.length; i += stride) {
        beats.push(sentences.slice(i, i + stride).join(""));
      }
    }
    const matchedEntities = cleanKnown.filter((e) => joined.includes(e)).slice(0, 8);
    return {
      id: `seg_${String(idx + 1).padStart(2, "0")}`,
      tone: "自然推进",
      entities: matchedEntities,
      beats,
    };
  });

  return assignSegmentPositions(rawItems);
}

/**
 * Decomposes a Writer plain-prose draft into 10..15 ordered event segments
 * suitable for sliding-window 14B style rendering (docs/19 §2).
 */
export async function segmentChapterDraft(input: {
  roleRunner: IsolatedRoleAgentRunner;
  draft: ChapterDraftPayload;
  brief?: ChapterBrief;
  knownEntities?: string[];
  targetCharsRange?: [number, number];
  segmenterOverride?: Partial<RoleModelProfile>;
  signal?: AbortSignal;
}): Promise<StyleRenderSegmentSpec[]> {
  const totalChars = countEffectiveChars(input.draft.content);
  const [minChars, maxChars] = input.targetCharsRange ?? [150, 320];
  const midpoint = Math.round((minChars + maxChars) / 2);
  const targetMinChapterWords =
    input.brief?.chapterTarget?.targetWordRange?.[0] ?? 0;
  // Anchor segment count to both the Writer draft and the chapter's minimum target words
  // so downstream 150-320 char segments never under-shoot requiresStructuralRepair (0.8 * minWords).
  const expectedAvgCharsPerSeg = Math.max(175, Math.min(215, midpoint));
  const desiredByDraft = Math.round(totalChars / expectedAvgCharsPerSeg);
  const desiredByBrief =
    targetMinChapterWords > 0
      ? Math.ceil((targetMinChapterWords * 1.05) / expectedAvgCharsPerSeg)
      : 0;
  const desiredSegments = Math.max(
    4,
    Math.min(16, Math.max(desiredByDraft, desiredByBrief)),
  );
  const minSegments = Math.max(3, desiredSegments - 1);
  const maxSegments = Math.min(18, desiredSegments + 2);

  const knownEntities = Array.from(
    new Set((input.knownEntities ?? []).map((e) => e.trim()).filter((e) => e.length >= 2)),
  ).slice(0, 40);

  const briefMeta = input.brief
    ? {
        chapterNumber: input.brief.chapterTarget.chapterNumber,
        pov: input.brief.povConfig?.povEntityId,
        targetStoryTime: sanitizeDiegeticTimeLabel(
          input.brief.continuityAnchor?.targetStoryTime?.label,
        ),
        targetExitHook: input.brief.continuityAnchor?.targetExitHook,
        epistemicBoundaries: (input.brief.epistemicBoundaries ?? [])
          .slice(0, 6)
          .map((e) => e.leakForbiddenNote || e.secretSummary)
          .filter(Boolean),
        scenes: input.brief.beats.scenes.map((s) => ({
          sceneIndex: s.sceneIndex,
          location: s.locationId,
          goal: s.primaryExperienceGoal ?? s.sceneGoal,
          mustRemainUnsaid: s.descriptionPlan?.mustRemainUnsaid,
          stopWhen: s.descriptionPlan?.stopWhen,
        })),
      }
    : undefined;

  const baseSystemPrompt = [
    "你是小说文本结构化切分器，负责把一章已经写好逻辑的初稿无损切分为若干连续事件段，供下游局部文风渲染器逐段滑窗渲染。",
    "【铁律】",
    `1. 将整章正文按完整动作、情绪转折或对白回合，切分为 ${minSegments}～${maxSegments} 段（每段对应下游约 ${minChars}～${maxChars} 字渲染体量）。`,
    "2. 100% 保真原文所有事实：人物姓名、动作主客体、否定词（没有/未曾/不肯）、精确数字、物品归属变化、关键对话意图、伏笔线索、不可逆后果，一条都不能漏、不能改！",
    "3. 每段提炼 2～4 条简洁、客观、原子化的 `beats`（事件句）；凡原文包含人物交谈/试探/反问，必须在 `beats` 中明确标出谁开口说了什么，同时把原文最有味道的 1～3 句关键对白原意摘入 `dialogueAnchors`（防止下游渲染把对白吞成干瘪旁白！）。",
    "4. `entities` 只列出本段真正出场或提及的人名、地名与关键器物名（优先使用已知实体清单中的规范名，严禁编造名单外人名）。",
    "5. `tone` 用 4～8 字准确概括本段现场基调（如“冷峻潜行”“市井机锋”“急转直下”“暗流试探”“劫后余温”）。",
    "6. `storyState` 简洁标注本段发生的时间、地点、视角及 1～2 条本段开场前已确立的关键状态；**`storyState.time` 必须写故事内自然时辰/天色（如“雨夜黄昏”“深秋傍晚”“三更”），严禁出现“第1天”“Day 1”等制作层日历编号！**",
    "7. `mustAvoid` 承接 `chapterBriefContext` 中与本段相关的 0～2 条留白/视角/独处禁区或收尾钩子顺序（如“不写心理独白说破疑心”“独处时不自言自语”“末句落点停在对街驼背影子上”），保证渲染稿下游审校一次通过。",
    "只输出严格合法 JSON，不要附带任何解释：",
    JSON.stringify(
      {
        segments: [
          {
            id: "seg_01",
            tone: "夜行遇阻",
            entities: ["陈渡", "周掌柜", "青铜秘钥"],
            storyState: {
              time: "三更雨夜",
              location: "客栈后院",
              pov: "陈渡",
              establishedFacts: ["外头假官差正在前院搜查"],
            },
            beats: [
              "第一条原子事实事件。",
              "第二条原子事实事件（含关键对话回合）。",
              "第三条原子事实事件。",
            ],
            dialogueAnchors: ["周掌柜试探：‘这物件从哪儿来的？’", "陈渡只答：‘不便相告。’"],
            mustAvoid: ["不写陈渡内心推理独白"],
          },
        ],
      },
      null,
      2,
    ),
  ].join("\n");

  const userPrompt = JSON.stringify(
    {
      chapterTitle: input.draft.title,
      draftCharCount: totalChars,
      desiredSegmentCount: desiredSegments,
      knownEntities,
      ...(briefMeta ? { chapterBriefContext: briefMeta } : {}),
      draftContent: input.draft.content,
    },
    null,
    2,
  );

  const overrides = toExecutionOverrides(input.segmenterOverride) ?? {
    thinkingLevel: "low",
    temperature: 0.1,
  };

  try {
    const parsed = await input.roleRunner.invoker.runIsolatedStructuredJson<RawSegmentResponse>({
      role: "extractor",
      baseSystemPrompt,
      userPrompt,
      executionOverrides: overrides,
      signal: input.signal,
      validate: (raw) => {
        if (!raw || typeof raw !== "object") {
          return { ok: false, errors: ["返回结果不是 JSON 对象"] };
        }
        const obj = raw as RawSegmentResponse;
        if (!Array.isArray(obj.segments) || obj.segments.length < 2) {
          return { ok: false, errors: ["segments 必须为至少包含 2 段的数组"] };
        }
        const errs: string[] = [];
        obj.segments.forEach((seg, idx) => {
          if (!seg || typeof seg !== "object") {
            errs.push(`segments[${idx}] 不是对象`);
            return;
          }
          if (!Array.isArray(seg.beats) || seg.beats.filter((b) => typeof b === "string" && b.trim().length > 0).length === 0) {
            errs.push(`segments[${idx}].beats 不能为空`);
          }
        });
        if (errs.length > 0) return { ok: false, errors: errs };
        return { ok: true, value: obj };
      },
    });

    const normalized = (parsed.segments ?? [])
      .map((seg, idx) => ({
        id:
          typeof seg.id === "string" && seg.id.trim()
            ? seg.id.trim()
            : `seg_${String(idx + 1).padStart(2, "0")}`,
        tone:
          typeof seg.tone === "string" && seg.tone.trim()
            ? seg.tone.trim()
            : "自然推进",
        entities: Array.from(
          new Set(
            (Array.isArray(seg.entities) ? seg.entities : [])
              .map((e) => String(e ?? "").trim())
              .filter(Boolean),
          ),
        ),
        beats: (Array.isArray(seg.beats) ? seg.beats : [])
          .map((b) => String(b ?? "").trim())
          .filter(Boolean),
        ...(Array.isArray(seg.dialogueAnchors) && seg.dialogueAnchors.length > 0
          ? {
              dialogueAnchors: seg.dialogueAnchors
                .map((d) => String(d ?? "").trim())
                .filter(Boolean)
                .slice(0, 4),
            }
          : {}),
        ...(Array.isArray(seg.mustAvoid) && seg.mustAvoid.length > 0
          ? {
              mustAvoid: seg.mustAvoid
                .map((m) => String(m ?? "").trim())
                .filter(Boolean)
                .slice(0, 3),
            }
          : {}),
        ...(seg.storyState && typeof seg.storyState === "object"
          ? {
              storyState: {
                ...(sanitizeDiegeticTimeLabel(
                  seg.storyState.time ? String(seg.storyState.time) : undefined,
                )
                  ? {
                      time: sanitizeDiegeticTimeLabel(
                        String(seg.storyState.time),
                      )!,
                    }
                  : {}),
                ...(seg.storyState.location
                  ? { location: String(seg.storyState.location).trim() }
                  : {}),
                ...(seg.storyState.pov ? { pov: String(seg.storyState.pov).trim() } : {}),
                ...(Array.isArray(seg.storyState.establishedFacts)
                  ? {
                      establishedFacts: seg.storyState.establishedFacts
                        .map((f) => String(f ?? "").trim())
                        .filter(Boolean)
                        .slice(0, 3),
                    }
                  : {}),
              },
            }
          : {}),
      }))
      .filter((seg) => seg.beats.length > 0);

    if (normalized.length >= 2) {
      return assignSegmentPositions(normalized);
    }
  } catch (err) {
    if (input.signal?.aborted) throw err;
  }

  return buildDeterministicFallbackSegments({
    content: input.draft.content,
    knownEntities,
    targetSegmentChars: midpoint,
  });
}
