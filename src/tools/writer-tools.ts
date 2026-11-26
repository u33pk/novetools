import type {
  AfterToolCallContext,
  AfterToolCallResult,
  AgentTool,
} from "@earendil-works/pi-agent-core";
import { arr, int, obj, opt, str } from "@earendil-works/pi-schema";
import type { ChapterDraftPayload } from "../domain/index.js";
import type { MemoryService } from "../memory/index.js";
import {
  readClassicSampleRange,
  searchClassicSamples,
} from "../quality/index.js";

export function truncateToolText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.65);
  const tail = maxChars - head;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n\n[Truncated ${omitted} chars by tool output guardrail]\n\n${text.slice(text.length - tail)}`;
}

/**
 * `afterToolCall` hook that guarantees no tool result ever bloats the agent context window.
 */
export function createToolOutputGuardrailHook(maxChars: number) {
  return async (
    ctx: AfterToolCallContext,
  ): Promise<AfterToolCallResult | undefined> => {
    let modified = false;
    const nextContent = ctx.result.content.map((item) => {
      if (item.type === "text" && item.text.length > maxChars) {
        modified = true;
        return {
          ...item,
          text: truncateToolText(item.text, maxChars),
        };
      }
      return item;
    });
    if (!modified) return undefined;
    return {
      content: nextContent,
    };
  };
}

const lookupEntitySchema = obj({
  query: str({
    description: "实体 ID、主名称或别名（如 char_lin_dong 或 青云剑尊）",
  }),
});

const searchMemorySchema = obj({
  query: str({
    description: "要检索的事件、伏笔、设定或意象关键词/短语",
  }),
  scope: opt(
    str({
      description:
        "检索范围：all | chapter_digest | timeline_event | foreshadowing | wiki | prose_chunk",
    }),
  ),
  chapterStart: opt(
    int({
      description: "可选起始章节号过滤",
    }),
  ),
  chapterEnd: opt(
    int({
      description: "可选结束章节号过滤",
    }),
  ),
});

const readChapterExcerptSchema = obj({
  chapterNumber: int({
    description: "要查阅的已定稿章节号（1..N-1）",
  }),
  queryOrSection: opt(
    str({
      description: "可选：定位到包含该关键词或台词的局部段落",
    }),
  ),
});

const exploreClassicSamplesSchema = obj({
  mode: str({
    description:
      "探索模式：'read_range'（按小说路径与行号范围读取样本切片）或 'search'（按本章情感/节奏需求检索可用样本路径与范围）",
  }),
  novelPath: opt(
    str({
      description:
        "样本小说相对路径（如 '.nove/samples/romance/yi_shu_urban.md'），mode='read_range' 时必填",
    }),
  ),
  lineStart: opt(
    int({
      description: "要读取的起始行号（可按推荐范围读取，也可前后滑动探索其它段落）",
    }),
  ),
  lineEnd: opt(
    int({
      description: "要读取的结束行号（建议每次读取 15~45 行）",
    }),
  ),
  emotionKeyword: opt(
    str({
      description: "mode='search' 时按情感需求或场景节奏检索的关键词（如 '心动'、'斗嘴'、'重逢'、'危机'）",
    }),
  ),
});

const submitDraftSchema = obj({
  title: str({ description: "本章正式标题（不含“第X章”前缀）" }),
  content: str({ description: "本章完整正文内容" }),
  locationId: str({ description: "章末最后一刻主舞台地点实体 ID" }),
  presentEntityIds: arr(str(), {
    description: "章末最后一刻在场的实体 ID 列表",
  }),
  ongoingAction: str({ description: "章末正在发生或刚落下的动作状态" }),
  emotionalTone: str({ description: "章末情绪温度与氛围基调" }),
  lastLineOrMoment: str({ description: "章末最后一句话或定格画面摘要" }),
  storyDay: int({ description: "故事内累计天数坐标（单调不减）" }),
  storyPeriod: str({ description: "时间段（如 清晨 / 正午 / 子夜）" }),
  unresolvedBeatHook: str({ description: "留给下一章的悬念或钩子" }),
});

export function createWriterReadOnlyTools(options: {
  memory: MemoryService;
  asOfChapter: number;
  maxChars: number;
  samplesDir?: string;
  onDraftSubmitted?: (draft: ChapterDraftPayload) => void;
  onSampleExplored?: (ref: string) => void;
}): AgentTool<any>[] {
  const {
    memory,
    asOfChapter,
    maxChars,
    samplesDir,
    onDraftSubmitted,
    onSampleExplored,
  } = options;
  let queryCallsCount = 0;
  const MAX_QUERY_CALLS = 2;
  let sampleExploreCallsCount = 0;
  const MAX_SAMPLE_EXPLORE_CALLS = 2;

  const checkQueryLimit = (): string | undefined => {
    queryCallsCount++;
    if (queryCallsCount > MAX_QUERY_CALLS) {
      return "已达到本章记忆库检索上限（最多2次）。当前上下文已包含完整的出场角色与大纲资料，请立即动笔撰写本章正文，完成后调用 submit_draft 提交。";
    }
    return undefined;
  };

  const checkSampleExploreLimit = (): string | undefined => {
    sampleExploreCallsCount++;
    if (sampleExploreCallsCount > MAX_SAMPLE_EXPLORE_CALLS) {
      return "已达到本章经典样本探索上限（最多2次）。请吸收刚刚体会到的句法节奏与留白呼吸感，立即动笔撰写本章正文。";
    }
    return undefined;
  };

  const lookupEntityTool: AgentTool<typeof lookupEntitySchema> = {
    name: "lookup_entity",
    label: "查询实体当前生效档案",
    description:
      "按 ID 或名称查询角色/势力/地点/宝物截至当前章节的生效时序状态与叙事百科（自动过滤已过期的历史状态）",
    parameters: lookupEntitySchema,
    executionMode: "parallel",
    execute: async (_toolCallId, params) => {
      const limitNotice = checkQueryLimit();
      if (limitNotice) {
        return {
          content: [{ type: "text", text: limitNotice }],
          details: { limited: true },
        };
      }
      const view = memory.getEntityView(params.query, asOfChapter);
      if (!view) {
        return {
          content: [
            {
              type: "text",
              text: `未找到匹配 "${params.query}" 的已注册实体。`,
            },
          ],
          details: { found: false, query: params.query },
        };
      }

      const factsText =
        view.activeFacts.length > 0
          ? view.activeFacts
              .map((f) =>
                f.objectEntityId
                  ? `- ${f.predicate} -> ${f.objectEntityId}: ${JSON.stringify(f.value)} (自第${f.validFromChapter}章生效)`
                  : `- ${f.predicate}: ${JSON.stringify(f.value)} (自第${f.validFromChapter}章生效)`,
              )
              .join("\n")
          : "- 无特殊动态事实";

      const text = truncateToolText(
        [
          `【实体】[${view.entity.id}] ${view.entity.canonicalName} (${view.entity.type} / ${view.entity.tier} / ${view.entity.lifecycle})`,
          `【别名】${view.entity.aliases.join("、") || "无"}`,
          `【简介】${view.entity.briefCard}`,
          `【当前生效时序状态 (截至第${asOfChapter}章)】`,
          factsText,
          view.wikiPage
            ? `【叙事百科】\n${view.wikiPage.contentMarkdown}`
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
        maxChars,
      );

      return {
        content: [{ type: "text", text }],
        details: { found: true, entityId: view.entity.id },
      };
    },
  };

  const searchMemoryTool: AgentTool<typeof searchMemorySchema> = {
    name: "search_memory",
    label: "检索记忆库与伏笔事件",
    description:
      "融合关键词与语义向量检索过往章节梗概、因果事件、伏笔账本、百科或原文意象片段",
    parameters: searchMemorySchema,
    executionMode: "parallel",
    execute: async (_toolCallId, params, signal) => {
      const limitNotice = checkQueryLimit();
      if (limitNotice) {
        return {
          content: [{ type: "text", text: limitNotice }],
          details: { limited: true },
        };
      }
      const validScopes = new Set([
        "all",
        "chapter_digest",
        "timeline_event",
        "foreshadowing",
        "wiki",
        "prose_chunk",
      ]);
      const scope =
        params.scope && validScopes.has(params.scope)
          ? (params.scope as
              | "all"
              | "chapter_digest"
              | "timeline_event"
              | "foreshadowing"
              | "wiki"
              | "prose_chunk")
          : "all";

      const chapterRange: [number, number] | undefined =
        params.chapterStart !== undefined || params.chapterEnd !== undefined
          ? [params.chapterStart ?? 0, params.chapterEnd ?? asOfChapter]
          : [0, asOfChapter];

      const hits = await memory.searchMemory(params.query, {
        scope,
        chapterRange,
        limit: 6,
        signal,
      });

      if (hits.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `未检索到与 "${params.query}" 相关的历史记忆记录。`,
            },
          ],
          details: { hitCount: 0 },
        };
      }

      const formatted = truncateToolText(
        hits
          .map(
            (h, idx) =>
              `${idx + 1}. [${h.sourceType} | 第${h.chapterNumber}章 | ${h.matchOrigin}] ${h.title}\n   ${h.snippet.replace(/\n+/g, " ")}`,
          )
          .join("\n\n"),
        maxChars,
      );

      return {
        content: [{ type: "text", text: formatted }],
        details: { hitCount: hits.length },
      };
    },
  };

  const readChapterExcerptTool: AgentTool<typeof readChapterExcerptSchema> = {
    name: "read_chapter_excerpt",
    label: "读取历史章节原文切片",
    description:
      "按章节号与可选关键词安全读取已定稿章节的局部原文切片（自带长度截断保护）",
    parameters: readChapterExcerptSchema,
    executionMode: "parallel",
    execute: async (_toolCallId, params) => {
      const limitNotice = checkQueryLimit();
      if (limitNotice) {
        return {
          content: [{ type: "text", text: limitNotice }],
          details: { limited: true },
        };
      }
      if (params.chapterNumber > asOfChapter || params.chapterNumber < 1) {
        return {
          content: [
            {
              type: "text",
              text: `只能查阅已定稿的第 1 ~ ${asOfChapter} 章原文（请求了第 ${params.chapterNumber} 章）。`,
            },
          ],
          details: { found: false },
        };
      }
      const res = memory.readChapterExcerpt(
        params.chapterNumber,
        params.queryOrSection,
        maxChars,
      );
      return {
        content: [
          {
            type: "text",
            text: res.found
              ? `【第 ${res.chapterNumber} 章《${res.title}》原文切片】\n${res.excerpt}`
              : res.excerpt,
          },
        ],
        details: {
          found: res.found,
          chapterNumber: res.chapterNumber,
          truncated: res.truncated,
        },
      };
    },
  };

  const exploreClassicSamplesTool: AgentTool<
    typeof exploreClassicSamplesSchema
  > = {
    name: "explore_classic_samples",
    label: "探索经典小说样本库 (.nove/samples)",
    description:
      "根据本章的情感需求与推荐样本路径/行号范围，在 .nove/samples 经典真人小说库中检索或读取指定行号区间的文本切片（仅用于体会真人句法呼吸与留白，严禁抄袭原句）",
    parameters: exploreClassicSamplesSchema,
    executionMode: "parallel",
    execute: async (_toolCallId, params) => {
      const limitNotice = checkSampleExploreLimit();
      if (limitNotice) {
        return {
          content: [{ type: "text", text: limitNotice }],
          details: { limited: true },
        };
      }

      if (params.mode === "search" || !params.novelPath) {
        const hits = searchClassicSamples({
          query: params.emotionKeyword,
          samplesDir,
        });
        const text = truncateToolText(
          [
            `【经典样本库检索结果（共 ${hits.length} 条匹配区间，可任选路径与 lineStart..lineEnd 调用 mode='read_range' 深入阅读）】`,
            ...hits.map(
              (h, idx) =>
                `${idx + 1}. 路径: ${h.novelPath} | 作品: 《${h.sourceWork}》(${h.author}, ${h.year}) | 章节段: ${h.sectionTitle}\n   推荐行号范围: lines ${h.recommendedLineRange[0]}..${h.recommendedLineRange[1]} (全书样本共 ${h.totalLines} 行)\n   匹配情感标签: [${h.emotionTags.join("、")}] (强度 ${h.intensityRange[0]}~${h.intensityRange[1]}/5)\n   节奏要领: ${h.rhythmNotes}`,
            ),
          ].join("\n\n"),
          maxChars,
        );
        return {
          content: [{ type: "text", text }],
          details: { mode: "search", count: hits.length },
        };
      }

      const sliceRes = readClassicSampleRange({
        novelPath: params.novelPath,
        lineStart: params.lineStart,
        lineEnd: params.lineEnd,
        samplesDir,
      });

      if (sliceRes.found) {
        const ref = `${sliceRes.novelPath}#L${sliceRes.lineRange[0]}-L${sliceRes.lineRange[1]}`;
        onSampleExplored?.(ref);
      }

      const text = truncateToolText(
        sliceRes.found
          ? [
              `【经典样本切片】路径: ${sliceRes.novelPath} (第 ${sliceRes.lineRange[0]}~${sliceRes.lineRange[1]} 行 / 共 ${sliceRes.totalLines} 行)`,
              "（提示：仅体会真人作家如何用日常动作、空间温度和潜台词传递情绪，严禁复刻样本中的具体人名或道具名词！）",
              "",
              sliceRes.excerpt,
            ].join("\n")
          : sliceRes.excerpt,
        maxChars,
      );

      return {
        content: [{ type: "text", text }],
        details: {
          mode: "read_range",
          found: sliceRes.found,
          novelPath: sliceRes.novelPath,
          lineRange: sliceRes.lineRange,
        },
      };
    },
  };

  const tools: AgentTool<any>[] = [
    lookupEntityTool,
    searchMemoryTool,
    readChapterExcerptTool,
    exploreClassicSamplesTool,
  ];

  if (onDraftSubmitted) {
    const submitDraftTool: AgentTool<typeof submitDraftSchema> = {
      name: "submit_draft",
      label: "提交本章草稿至 Staging 缓冲区",
      description:
        "完成正文写作后调用此工具将本章标题、完整正文及章末衔接锚点写入隔离的 Staging 区（不直接修改正式库）",
      parameters: submitDraftSchema,
      executionMode: "sequential",
      execute: async (_toolCallId, params) => {
        const draft: ChapterDraftPayload = {
          title: params.title.trim(),
          content: params.content.trim(),
          wordCount: params.content.trim().length,
          exitAnchor: {
            locationId: params.locationId,
            presentEntityIds: params.presentEntityIds,
            ongoingAction: params.ongoingAction,
            emotionalTone: params.emotionalTone,
            lastLineOrMoment: params.lastLineOrMoment,
            storyTime: {
              day: params.storyDay,
              period: params.storyPeriod,
              label: `第${params.storyDay}天·${params.storyPeriod}`,
            },
            unresolvedBeatHook: params.unresolvedBeatHook,
          },
        };
        onDraftSubmitted(draft);
        return {
          content: [
            {
              type: "text",
              text: `草稿《${draft.title}》（${draft.wordCount} 字）已安全写入 Staging 缓冲区。`,
            },
          ],
          details: { wordCount: draft.wordCount, title: draft.title },
          terminate: true,
        };
      },
    };
    tools.push(submitDraftTool);
  }

  return tools;
}
