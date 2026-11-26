import { randomUUID } from "node:crypto";
import {
  Agent,
  type AgentOptions,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, SystemMessage } from "@earendil-works/pi-ai";
import type {
  AgentRoleName,
  AuditReport,
  AuthorIntentDelta,
  BlueprintRunMode,
  CanonConflictItem,
  CanonConflictReport,
  ChapterBrief,
  ChapterDigestRecord,
  ChapterDraftPayload,
  ChapterEmotionTarget,
  ChapterMemoryProposal,
  ChapterOutlineCard,
  CompiledContextBundle,
  ConstitutionRecord,
  CreativeLibertyLevel,
  CrystallizedBlueprintDraft,
  DormantForeshadowingAlert,
  DreamingProposal,
  DryRunViolation,
  EntityRecord,
  FacetDefinition,
  ForeshadowingRecord,
  GenesisPitchOption,
  GenreBeatTemplate,
  IdeationTurnRecord,
  ObservedStateDelta,
  ProseQualityReport,
  StateDeltaSpec,
  StyleEditProposal,
  TimelineEventRecord,
  WikiPageRecord,
} from "../domain/index.js";
import { inferStoryPeriodOrder } from "../memory/index.js";
import {
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
} from "../storage/index.js";
import { extractStructuredJson } from "./json-extract.js";
import type { NovelModelRuntime } from "./model-runtime.js";

export type RoleStreamObserver = (delta: {
  role: AgentRoleName;
  deltaType: "text" | "thinking" | "tool_start" | "tool_end";
  textDelta?: string;
  toolName?: string;
}) => void;

export class IsolatedRoleAgentRunner {
  constructor(private readonly runtime: NovelModelRuntime) {}

  /**
   * Executes a single isolated Agent run with fresh transcript state, SystemMessage.sections,
   * and full AbortSignal propagation.
   */
  private async runIsolatedAgent(options: {
    role: AgentRoleName;
    baseSystemPrompt: string;
    systemSections?: Record<string, string | null>;
    userPrompt: string;
    tools?: AgentTool<any>[];
    afterToolCall?: AgentOptions["afterToolCall"];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<string> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      options.signal?.throwIfAborted();

      const execCfg = this.runtime.resolveRoleExecution(options.role);
      const leadingSystemMessage: SystemMessage = {
        role: "system",
        content: options.baseSystemPrompt,
        ...(options.systemSections ? { sections: options.systemSections } : {}),
        timestamp: Date.now(),
      };

      const agent = new Agent({
        initialState: {
          model: execCfg.model,
          thinkingLevel: execCfg.profile.thinkingLevel,
          tools: options.tools ?? [],
          messages: [leadingSystemMessage],
        },
        sessionId: execCfg.sessionId,
        streamFn: execCfg.streamFn,
        getApiKey: execCfg.getApiKey,
        afterToolCall: options.afterToolCall,
      });

      const onAbort = () => {
        agent.abort();
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const unsubscribe = agent.subscribe((event) => {
        if (event.type === "message_update") {
          if (event.assistantMessageEvent.type === "text_delta") {
            options.onStream?.({
              role: options.role,
              deltaType: "text",
              textDelta: event.assistantMessageEvent.delta,
            });
          } else if (event.assistantMessageEvent.type === "thinking_delta") {
            options.onStream?.({
              role: options.role,
              deltaType: "thinking",
              textDelta: event.assistantMessageEvent.delta,
            });
          }
        } else if (event.type === "tool_execution_start") {
          options.onStream?.({
            role: options.role,
            deltaType: "tool_start",
            toolName: event.toolName,
          });
        } else if (event.type === "tool_execution_end") {
          options.onStream?.({
            role: options.role,
            deltaType: "tool_end",
            toolName: event.toolName,
          });
        }
      });

      try {
        await agent.prompt(options.userPrompt);
        await agent.waitForIdle();
      } finally {
        unsubscribe();
        options.signal?.removeEventListener("abort", onAbort);
      }

      options.signal?.throwIfAborted();

      if (agent.state.errorMessage) {
        const errMsg = agent.state.errorMessage;
        const isTransient =
          /Connection error|ETIMEDOUT|ECONNRESET|EAI_AGAIN|fetch failed|502|503|504|429|rate limit/i.test(
            errMsg,
          );
        if (isTransient && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 1500 * attempt));
          continue;
        }
        throw new Error(
          `[${options.role}] Agent execution failed: ${errMsg}`,
        );
      }

      const assistantMessages = agent.state.messages.filter(
        (m): m is AssistantMessage => m.role === "assistant",
      );
      const lastAssistant = assistantMessages[assistantMessages.length - 1];
      if (!lastAssistant) {
        return "";
      }

      return lastAssistant.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n")
        .trim();
    }

    throw new Error(`[${options.role}] Exhausted retry attempts.`);
  }

  /**
   * Executes an isolated agent run and parses structured JSON, automatically retrying up to 2 times
   * if the LLM produces malformed JSON syntax (e.g. unescaped quotes or missing commas in large payloads).
   */
  private async runIsolatedStructuredJson<T>(options: {
    role: AgentRoleName;
    baseSystemPrompt: string;
    systemSections?: Record<string, string | null>;
    userPrompt: string;
    tools?: AgentTool<any>[];
    afterToolCall?: AgentOptions["afterToolCall"];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
    maxJsonAttempts?: number;
  }): Promise<T> {
    const maxJsonAttempts = options.maxJsonAttempts ?? 3;
    let lastError: unknown;
    let currentPrompt = options.userPrompt;

    for (let attempt = 1; attempt <= maxJsonAttempts; attempt++) {
      const raw = await this.runIsolatedAgent({
        ...options,
        userPrompt: currentPrompt,
      });
      try {
        return extractStructuredJson<T>(raw, options.role);
      } catch (err) {
        lastError = err;
        if (attempt >= maxJsonAttempts || options.signal?.aborted) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        currentPrompt = `${options.userPrompt}\n\n[系统格式纠正] 上一次输出的 JSON 解析失败（${msg}）。请确保输出严格合法的单段 JSON：不要省略逗号、不要留尾随逗号、字符串值内部引用请使用中文弯引号“”或转义 \\" ，不要截断。`;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`[${options.role}] Structured JSON parse failed.`);
  }

  // ==========================================================================
  // 1. IdeationAgent ("以醋推饺" 立项与中期脑洞引导师)
  // ==========================================================================

  async runIdeationTurn(input: {
    mode: BlueprintRunMode;
    dialogueHistory: IdeationTurnRecord[];
    activeIndexText?: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    agentReply: string;
    intentDelta: AuthorIntentDelta;
  }> {
    const parsed = await this.runIsolatedStructuredJson<{
      agentReply?: string;
      intentDelta?: Partial<AuthorIntentDelta>;
    }>({
      role: "ideation",
      baseSystemPrompt: [
        "你是超长篇小说（1000章+）的立项与主线引导架构师。你的职责是通过‘以醋推饺’法，帮助作者提炼核心爽点/名场面（醋）、绝对雷区（taboos）、支撑该醋点的底层代价规则（loadBearingRules）以及创作偏好。",
        "你必须只输出一个合法的 JSON 对象，严格匹配以下结构（不要输出 JSON 之外的解释）：",
        JSON.stringify(
          {
            agentReply: "给作者的简明引导回复或确认提问",
            intentDelta: {
              coreHooks: ["核心卖点/醋点1"],
              taboos: ["反套路雷点/禁区1"],
              loadBearingRules: ["支撑醋点的底层代价/硬规则1"],
              preferenceNotes: {
                narrativePerspective: "第三人称限制视角",
                pacingPreference: "快节奏强悬念",
                romancePolicy: "无女主或单女主",
                toneBenchmarks: ["冷峻克制"],
              },
              worldAndPlotIntents: ["世界观与主线构想1"],
              openQuestionsForAuthor: ["待确认选择题1"],
              readyToCrystallize: true,
            },
          },
          null,
          2,
        ),
      ].join("\n"),
      systemSections: input.activeIndexText
        ? { active_index: input.activeIndexText }
        : undefined,
      userPrompt: JSON.stringify(
        {
          mode: input.mode,
          dialogueHistory: input.dialogueHistory,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const delta = parsed.intentDelta ?? {};
    return {
      agentReply: parsed.agentReply ?? "已记录核心创作意图。",
      intentDelta: {
        coreHooks: Array.isArray(delta.coreHooks) ? delta.coreHooks : [],
        taboos: Array.isArray(delta.taboos) ? delta.taboos : [],
        loadBearingRules: Array.isArray(delta.loadBearingRules)
          ? delta.loadBearingRules
          : [],
        preferenceNotes: delta.preferenceNotes ?? {},
        worldAndPlotIntents: Array.isArray(delta.worldAndPlotIntents)
          ? delta.worldAndPlotIntents
          : [],
        openQuestionsForAuthor: Array.isArray(delta.openQuestionsForAuthor)
          ? delta.openQuestionsForAuthor
          : [],
        readyToCrystallize: delta.readyToCrystallize ?? true,
      },
    };
  }

  // ==========================================================================
  // 2.5 Proposal-First Genesis v2 Methods (Pitch / Layer Expander / Sample / Dry-Run)
  // ==========================================================================

  async runGenesisPitchGenerator(input: {
    seedInput: string;
    template: GenreBeatTemplate;
    creativeLiberty: CreativeLibertyLevel;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    pitches: GenesisPitchOption[];
    intentDelta: AuthorIntentDelta;
  }> {
    const parsed = await this.runIsolatedStructuredJson<{
      pitches?: GenesisPitchOption[];
      intentDelta?: Partial<AuthorIntentDelta>;
    }>({
      role: "ideation",
      baseSystemPrompt: [
        "你是超长篇网文/小说立项主编。作者只提供了一段灵感种子（甚至只有一句话），你需要用『全提案制』一次性产出 3 组差异化的立项提案（pitch_a / pitch_b / pitch_c），并标出 1 组最推荐（recommended: true）。",
        "【铁律】",
        "1. 作者明确给出的核心前提、人物关系、硬性禁区属于 author_given 不可侵犯约束，3 组提案都必须尊重，不得擅自抹掉。",
        `2. 在自由发挥尺度 creativeLiberty = "${input.creativeLiberty}" 下，鼓励你主动构思有反差张力的关系切入点、配角牵绊、多舞台切换与情绪名场面（embellishmentHighlights）。`,
        `3. 必须紧密围绕题材节拍包「${input.template.genreLabel} (${input.template.templateId})」，确保具备鲜明情绪推进与读者追更期待。`,
        "4. 只输出合法 JSON：",
        JSON.stringify(
          {
            pitches: [
              {
                pitchId: "pitch_a",
                title: "提案标题（有辨识度）",
                logline: "一句话高概念卖点",
                coreEmotionalPayoff: "读者追更的核心情绪回报（如：嘴硬克制下的破防偏爱与心跳拉扯）",
                leadDynamic: "双主角性格反差与互动化学反应",
                keyTwistOrContrast: "前30章核心反转/拉扯看点",
                recommended: true,
                embellishmentHighlights: ["AI自由发挥亮点1（如：隐藏旧渊源）", "亮点2"],
                source: "agent_proposed",
              },
            ],
            intentDelta: {
              coreHooks: ["核心卖点"],
              taboos: ["反套路雷区"],
              loadBearingRules: ["支撑核心体验的规则"],
              preferenceNotes: {
                narrativePerspective: "第三人称限制视角",
                pacingPreference: "强情感拉扯与双线推进",
                romancePolicy: "双强拉扯/渐进心动",
                toneBenchmarks: ["克制细腻但不冷血"],
              },
              worldAndPlotIntents: ["故事主线方向"],
              openQuestionsForAuthor: [],
              readyToCrystallize: true,
            },
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          seedInput: input.seedInput,
          templateId: input.template.templateId,
          genreLabel: input.template.genreLabel,
          creativeLiberty: input.creativeLiberty,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const pitches = (Array.isArray(parsed.pitches) ? parsed.pitches : []).map(
      (p, idx) => ({
        pitchId: p.pitchId || `pitch_${idx + 1}`,
        title: p.title || `立项提案 ${idx + 1}`,
        logline: p.logline || input.seedInput.slice(0, 100),
        coreEmotionalPayoff: p.coreEmotionalPayoff || "强烈的情感拉扯与命运反转",
        leadDynamic: p.leadDynamic || "势均力敌、暗潮涌动",
        keyTwistOrContrast: p.keyTwistOrContrast || "立场对立下的意外护短",
        recommended: idx === 0 ? p.recommended !== false : Boolean(p.recommended),
        embellishmentHighlights: Array.isArray(p.embellishmentHighlights)
          ? p.embellishmentHighlights
          : [],
        source: p.source ?? "agent_proposed",
      }),
    );

    if (pitches.length > 0 && !pitches.some((p) => p.recommended)) {
      pitches[0]!.recommended = true;
    }

    const delta = parsed.intentDelta ?? {};
    return {
      pitches,
      intentDelta: {
        coreHooks: Array.isArray(delta.coreHooks) ? delta.coreHooks : [input.seedInput],
        taboos: Array.isArray(delta.taboos) ? delta.taboos : [],
        loadBearingRules: Array.isArray(delta.loadBearingRules)
          ? delta.loadBearingRules
          : [],
        preferenceNotes: delta.preferenceNotes ?? {},
        worldAndPlotIntents: Array.isArray(delta.worldAndPlotIntents)
          ? delta.worldAndPlotIntents
          : [input.seedInput],
        openQuestionsForAuthor: [],
        readyToCrystallize: true,
      },
    };
  }

  async runBlueprintLayerExpander(input: {
    mode: BlueprintRunMode;
    baseChapter: number;
    seedInput: string;
    selectedPitch: GenesisPitchOption;
    template: GenreBeatTemplate;
    creativeLiberty: CreativeLibertyLevel;
    intentDelta: AuthorIntentDelta;
    dialogueHistory: IdeationTurnRecord[];
    existingConstitution?: ConstitutionRecord;
    existingFacets: FacetDefinition[];
    slotRepairFeedback?: string[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<CrystallizedBlueprintDraft> {
    const effectiveFromChapter =
      input.mode === "genesis" ? 0 : input.baseChapter + 1;
    const draft = await this.runIsolatedStructuredJson<Partial<CrystallizedBlueprintDraft>>({
      role: "crystallizer",
      baseSystemPrompt: [
        "你是超长篇小说六层蓝图建筑师（Blueprint Layer Expander）。请将选定提案与作者种子展开为完整、可直接过确定性槽位门禁 (GenesisSlotGate) 的 CrystallizedBlueprintDraft JSON（只输出合法 JSON）。",
        "【硬性门禁要求 —— 缺少任何一项都会被打回重填！】",
        "1. L0 ReaderContract：必须有 logline、coreEmotionalPayoff、highlightScenes、tabooDirectivePairs（每条 taboo 必须配对一条正面替代写法 positiveDirective，防止把模型憋成木头）。",
        "2. L1 立体角色（>= 4 名具名角色）：seedEntities 中 type='character' 至少 4 人（含 protagonist、love_interest、antagonist、ally_or_foil），且 authorProfile.characterCards 必须为这 4+ 人提供完整的 want / fear / misbelief / stakes / voiceSample（附真实对话口吻样本），同时提供 relationshipGraph（entryState -> volumeExitTarget）。",
        "3. L2 多维物理舞台（>= 6 个不同场景）：seedEntities 中 type='location' 至少 6 个空间显著不同的地点（如会议室、雨夜街头/车内、老旧公寓厨房、医院走廊、机场或高档晚宴厅、日常小馆），且 authorProfile.stageCatalog 至少 6 个，每项必须有 >=2 个非重复 sensoryDetails 与 dramaticAffordance。",
        "4. 文风与意象严格隔离：authorProfile.styleDna（以及 constitution.styleGuide）中**绝不允许出现**任何具体道具或环境意象词（禁止出现：冰咖啡、万宝龙、钢笔、风衣、纽扣、玻璃幕墙、落地窗、暴雨、冷白光等具体名词），只能写句法、叙述距离、对白比例（如 [0.4, 0.55]）与潜台词法则！具体意象必须登记到 authorProfile.motifBudget（至少 3 项，含 maxAppearancesPer30Chapters、cooldownChapters、alternativePool）。",
        `5. L3/L4 节拍包与 StateDelta 预算：必须绑定模板 "${input.template.templateId}"，在 authorProfile.narrativeSpine 中规划全卷脊柱。facetRegistry 可留空数组 []（系统自动合入模板 Required Facets，若有额外自创 Facet 再填入）。`,
        "6. 前两幕（arcPlans 至少 2 幕，例如 arc_1_1 [1..8] 与 arc_1_2 [9..16]）：每幕章数必须在 6~10 章之间（绝不超过 12 章），若用户明确指定了全书总章数（如 30 章），请规划 3~4 幕完整覆盖 1..30 章且 volumePlans[0].chapterRange 设为 [1, 30]。每幕必须配备：requiredDeltas（条数 = 本幕章数，且至少 60% 为 irreversible 或 info_shift）、逐章 emotionCurve（intensity 1..5 必须呈波浪起伏，至少 1 个峰值 >=4）、stageRotation（allowedStageIds 覆盖多个舞台）。",
        `7. 自由发挥与溯源标记：creativeLiberty = "${input.creativeLiberty}"。作者原文给出的约束标 source="author_given"，你补全的主干标 "agent_proposed"，你额外构思的反转/怪癖/渊源/暗线亮点标 "agent_embellished"。JSON 字符串内若需引用请用中文弯引号“”，严禁未转义英文双引号；为防超长截断，请输出紧凑单行/少缩进 JSON，seedWikiPages 可留空 []（由系统从 characterCards 自动合成），每个描述保持凝练（15~40字）。`,
        input.slotRepairFeedback?.length
          ? `\n【上一轮槽位门禁未通过项（本轮必须全部修复！）】\n${input.slotRepairFeedback.map((s) => `- ${s}`).join("\n")}`
          : "",
        "JSON 字段骨架示例（保持字段名精确一致）：",
        JSON.stringify(
          {
            effectiveFromChapter,
            authorProfile: {
              coreHooks: ["卖点1"],
              taboos: ["雷区1"],
              narrativePerspective: "第三人称限制视角",
              pacingPreference: "情感拉扯与现实交锋双线并进",
              romancePolicy: "双强拉扯渐进心动",
              toneBenchmarks: ["灵动有呼吸感"],
              targetTotalChapters: 1000,
              targetChapterWords: { min: 2500, max: 3500 },
              updatedAtChapter: effectiveFromChapter,
              templateId: input.template.templateId,
              readerContract: {
                logline: "一句话高概念卖点",
                coreEmotionalPayoff: "读者核心情绪兑现",
                highlightScenes: ["名场面1", "名场面2"],
                toneBenchmarks: ["参考质感"],
                tabooDirectivePairs: [
                  {
                    taboo: "禁止廉价降智误会",
                    positiveDirective: "用真实立场冲突与不得不隐瞒的信息差制造两难",
                    source: "agent_proposed",
                  },
                ],
                source: "agent_proposed",
              },
              styleDna: {
                narrativeDistance: "贴近主角主观体感与呼吸节奏的第三人称限制视角",
                dialogueRatioRange: [0.4, 0.55],
                sentenceRhythm: "动作短句推进交锋，情绪转折前保留生活感官停顿",
                sensoryPriority: ["声音温度", "体温与距离", "食物或天气带来的体感"],
                subtextRule: "人物嘴上说正事或斗嘴时，用小动作和停顿暴露真实在乎",
                source: "agent_proposed",
              },
              characterCards: [
                {
                  entityId: "char_lead_a",
                  name: "角色A",
                  roleType: "protagonist",
                  want: "表面欲望",
                  fear: "深层恐惧",
                  misbelief: "开篇认知误区",
                  stakes: "输掉的代价",
                  voiceSample: "一句有辨识度的台词样本",
                  quirkOrSubtext: "自由发挥的鲜活怪癖",
                  source: "author_given",
                },
              ],
              relationshipGraph: [
                {
                  id: "rel_leads",
                  fromEntityId: "char_lead_a",
                  toEntityId: "char_lead_b",
                  relationLabel: "对手兼合作方",
                  entryState: "hostile_strangers",
                  volumeExitTarget: "committed_bond",
                  coreTension: "核心纠葛",
                  source: "agent_proposed",
                },
              ],
              stageCatalog: [
                {
                  entityId: "loc_1",
                  name: "地点1",
                  category: "办公/室内",
                  sensoryDetails: ["细节1", "细节2"],
                  dramaticAffordance: "适合制造何种互动",
                  source: "agent_proposed",
                },
              ],
              motifBudget: [
                {
                  label: "某开篇道具或天气意象",
                  maxAppearancesPer30Chapters: 3,
                  cooldownChapters: 6,
                  alternativePool: ["热茶", "路边糖炒栗子", "走廊声控灯"],
                  source: "agent_proposed",
                },
              ],
              detailBank: ["行业细节1", "生活烟火细节2"],
              narrativeSpine: {
                templateId: input.template.templateId,
                mainThreadSummary: "主线概览",
                relationshipThreadSummary: "情感线推进路径",
                mysteryThreadSummary: "悬念暗线",
                spineBeats: input.template.beats.slice(0, 6).map((b) => ({
                  beatId: b.beatId,
                  name: b.name,
                  relativeWindow: b.relativeWindow,
                  targetSummary: b.narrativePurpose,
                })),
              },
            },
            constitution: {
              worldLaws: ["现实因果"],
              scaleAnchors: ["资金与职位变更严格受现实规则约束"],
              protagonistCore: ["主角底线"],
              styleGuide: ["多用对话交锋与生活感官展现人物心动，避免公文式排比句"],
              taboos: ["禁止工业糖精降智误会"],
              updatedAtChapter: effectiveFromChapter,
            },
            facetRegistry: [],
            bookRoadmap: {
              coreTheme: "核心母题",
              endgameVision: "终局愿景",
              majorMysteries: ["核心谜题1"],
              phases: [
                {
                  phaseIndex: 1,
                  title: "第一卷 破冰与绑定",
                  estimatedChapterSpan: [1, 80],
                  thematicGoal: "从对抗试探到互相托底",
                  scaleLimitNote: "信任度与关系稳步跃迁",
                },
              ],
              updatedAtChapter: effectiveFromChapter,
              templateId: input.template.templateId,
            },
            volumePlans: [
              {
                volumeNumber: 1,
                title: "第一卷 卷名",
                chapterRange: [1, 80],
                coreConflict: "第一卷核心矛盾",
                climaxTarget: "第一卷高潮",
                facetCaps: { intimacy: "committed_bond", trust: 90 },
                effectiveFromChapter,
                revisionVersion: 1,
                relationshipExitGoal: "双方打破误区并公开站队确认关系",
              },
            ],
            arcPlans: [
              {
                arcId: "arc_1_1",
                volumeNumber: 1,
                title: "第一幕 幕名",
                chapterRange: [1, 8],
                coreProblem: "本幕核心变化问题",
                expectedPayoffForeshadowingIds: [],
                expectedPlantForeshadowingTitles: ["开篇伏笔"],
                exitGoal: "出幕时关系与局势到达何处",
                effectiveFromChapter,
                revisionVersion: 1,
                entryStateSnapshot: { intimacy: "hostile_strangers" },
                exitStateSnapshot: { intimacy: "unspoken_awareness" },
                targetBeatIds: ["status_quo_imbalance", "inciting_collision", "forced_proximity", "first_spark"],
                requiredDeltas: [
                  {
                    id: "delta_1",
                    dimension: "facet",
                    facetKey: "intimacy",
                    subjectId: "char_lead_a",
                    objectId: "char_lead_b",
                    fromState: "hostile_strangers",
                    toState: "wary_allies",
                    irreversibility: "irreversible",
                    costOrTrigger: "共同应对第一次突发危机",
                    source: "agent_proposed",
                  },
                ],
                emotionCurve: [
                  { chapterNumber: 1, primaryEmotion: "锋芒碰撞", intensity: 3, readerPayoff: "初见惊艳" },
                ],
                stageRotation: {
                  allowedStageIds: ["loc_1", "loc_2", "loc_3"],
                  maxConsecutiveSameStage: 2,
                },
                maxChaptersLimit: 12,
              },
            ],
            seedEntities: [],
            seedFacts: [],
            seedForeshadowing: [],
            seedWikiPages: [],
          },
          null,
          2,
        ),
      ]
        .filter(Boolean)
        .join("\n"),
      userPrompt: JSON.stringify(
        {
          mode: input.mode,
          effectiveFromChapter,
          seedInput: input.seedInput,
          selectedPitch: input.selectedPitch,
          template: {
            templateId: input.template.templateId,
            genreLabel: input.template.genreLabel,
            beats: input.template.beats,
            requiredFacetSeeds: input.template.requiredFacetSeeds,
          },
          intentDelta: input.intentDelta,
          dialogueHistory: input.dialogueHistory,
          existingConstitution: input.existingConstitution,
          existingFacets: input.existingFacets,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    // Ensure template required facets are always merged into facetRegistry
    const rawFacets = Array.isArray(draft.facetRegistry) ? draft.facetRegistry : [];
    const facetMap = new Map<string, FacetDefinition>();
    for (const f of input.template.requiredFacetSeeds) {
      facetMap.set(f.facetKey, f);
    }
    for (const f of rawFacets) {
      if (f?.facetKey) {
        facetMap.set(f.facetKey, f);
      }
    }

    return {
      effectiveFromChapter,
      authorProfile: {
        coreHooks: draft.authorProfile?.coreHooks ?? input.intentDelta.coreHooks,
        taboos: draft.authorProfile?.taboos ?? input.intentDelta.taboos,
        narrativePerspective:
          draft.authorProfile?.narrativePerspective ?? "第三人称限制视角",
        pacingPreference:
          draft.authorProfile?.pacingPreference ?? "高情感张力与强节拍推进",
        romancePolicy:
          draft.authorProfile?.romancePolicy ?? input.selectedPitch.leadDynamic,
        toneBenchmarks:
          draft.authorProfile?.toneBenchmarks ?? [input.selectedPitch.coreEmotionalPayoff],
        targetTotalChapters: draft.authorProfile?.targetTotalChapters ?? 1000,
        targetChapterWords: draft.authorProfile?.targetChapterWords ?? {
          min: 2500,
          max: 3500,
        },
        updatedAtChapter: effectiveFromChapter,
        templateId: draft.authorProfile?.templateId ?? input.template.templateId,
        readerContract: draft.authorProfile?.readerContract,
        styleDna: draft.authorProfile?.styleDna,
        characterCards: draft.authorProfile?.characterCards,
        relationshipGraph: draft.authorProfile?.relationshipGraph,
        stageCatalog: draft.authorProfile?.stageCatalog,
        motifBudget: draft.authorProfile?.motifBudget,
        detailBank: draft.authorProfile?.detailBank,
        narrativeSpine: draft.authorProfile?.narrativeSpine,
      },
      constitution: {
        worldLaws: draft.constitution?.worldLaws ?? input.intentDelta.loadBearingRules,
        scaleAnchors: draft.constitution?.scaleAnchors ?? ["严禁数值与设定无序膨胀"],
        protagonistCore: draft.constitution?.protagonistCore ?? [],
        styleGuide: draft.constitution?.styleGuide ?? [],
        taboos: draft.constitution?.taboos ?? input.intentDelta.taboos,
        updatedAtChapter: effectiveFromChapter,
      },
      facetRegistry: Array.from(facetMap.values()),
      bookRoadmap: {
        coreTheme: draft.bookRoadmap?.coreTheme ?? input.selectedPitch.title,
        endgameVision: draft.bookRoadmap?.endgameVision ?? input.selectedPitch.coreEmotionalPayoff,
        majorMysteries: draft.bookRoadmap?.majorMysteries ?? [],
        phases: draft.bookRoadmap?.phases ?? [],
        updatedAtChapter: effectiveFromChapter,
        templateId: input.template.templateId,
        narrativeSpine:
          draft.bookRoadmap?.narrativeSpine ?? draft.authorProfile?.narrativeSpine,
      },
      volumePlans: Array.isArray(draft.volumePlans) ? draft.volumePlans : [],
      arcPlans: Array.isArray(draft.arcPlans) ? draft.arcPlans : [],
      seedEntities: (() => {
        const map = new Map<string, EntityRecord>();
        for (const e of Array.isArray(draft.seedEntities) ? draft.seedEntities : []) {
          if (!e?.id) continue;
          map.set(e.id, {
            ...e,
            aliases: Array.isArray(e.aliases) ? e.aliases : [],
            firstSeenChapter: e.firstSeenChapter ?? effectiveFromChapter,
            lastSeenChapter: e.lastSeenChapter ?? effectiveFromChapter,
            briefCard: e.briefCard ?? e.canonicalName,
          });
        }
        for (const c of draft.authorProfile?.characterCards ?? []) {
          if (!c?.entityId) continue;
          const tier =
            c.roleType === "protagonist"
              ? "protagonist"
              : c.roleType === "love_interest" || c.roleType === "antagonist"
                ? "major"
                : "supporting";
          const existing = map.get(c.entityId);
          if (existing) {
            if (tier === "protagonist" && existing.tier !== "protagonist") {
              existing.tier = "protagonist";
            }
            continue;
          }
          map.set(c.entityId, {
            id: c.entityId,
            canonicalName: c.name,
            aliases: [],
            type: "character",
            tier,
            lifecycle: "active",
            firstSeenChapter: effectiveFromChapter,
            lastSeenChapter: effectiveFromChapter,
            briefCard: `${c.name}（${c.roleType}）：渴望${c.want}`,
          });
        }
        // Guarantee at least one character entity carries tier="protagonist" if any character exists
        const allItems = Array.from(map.values());
        const firstChar = allItems.find((e) => e.type === "character");
        if (firstChar && !allItems.some((e) => e.type === "character" && e.tier === "protagonist")) {
          firstChar.tier = "protagonist";
        }
        for (const st of draft.authorProfile?.stageCatalog ?? []) {
          if (!st?.entityId || map.has(st.entityId)) continue;
          map.set(st.entityId, {
            id: st.entityId,
            canonicalName: st.name,
            aliases: [],
            type: "location",
            tier: "supporting",
            lifecycle: "active",
            firstSeenChapter: effectiveFromChapter,
            lastSeenChapter: effectiveFromChapter,
            briefCard: `${st.name}（${st.category}）`,
          });
        }
        return Array.from(map.values());
      })(),
      seedFacts: (Array.isArray(draft.seedFacts) ? draft.seedFacts : [])
        .map((f: any, idx) => ({
          ...f,
          id: f?.id ?? `fact_seed_${idx}`,
          subjectId: String(f?.subjectId ?? f?.entityId ?? "").trim(),
          predicate: String(f?.predicate ?? "").trim() as any,
          validFromChapter: f?.validFromChapter ?? effectiveFromChapter,
          validToChapter: null,
          provenance: {
            sourceChapter:
              f?.provenance?.sourceChapter ?? effectiveFromChapter,
            evidenceQuote: f?.provenance?.evidenceQuote ?? "立项初始基线设定",
          },
        }))
        .filter((f) => Boolean(f.subjectId && f.predicate)),
      seedForeshadowing: (Array.isArray(draft.seedForeshadowing)
        ? draft.seedForeshadowing
        : []
      ).map((fs: any, idx) => ({
        ...fs,
        id: fs?.id ?? fs?.foreshadowingId ?? `fs_seed_${idx}`,
        title: String(fs?.title ?? `伏笔 ${idx + 1}`),
        type: fs?.type ?? "mystery",
        plantedChapter: fs?.plantedChapter ?? effectiveFromChapter,
        plantedSummary: String(fs?.plantedSummary ?? fs?.note ?? fs?.title ?? "初始伏笔"),
        involvedEntityIds: Array.isArray(fs?.involvedEntityIds)
          ? fs.involvedEntityIds
          : [],
        expectedPayoffMaxChapter:
          fs?.expectedPayoffMaxChapter ?? fs?.targetResolveChapter,
        status:
          fs?.status === "hinted" ||
          fs?.status === "paid_off" ||
          fs?.status === "abandoned"
            ? fs.status
            : "open",
        priority: fs?.priority ?? "main_plot",
        updates: Array.isArray(fs?.updates) ? fs.updates : [],
      })),
      seedWikiPages: ((): WikiPageRecord[] => {
        const rawPages = Array.isArray(draft.seedWikiPages)
          ? draft.seedWikiPages
          : [];
        if (rawPages.length > 0) {
          return rawPages.map((w) => ({
            ...w,
            personalityPhases: Array.isArray(w.personalityPhases)
              ? w.personalityPhases
              : [],
            tokenEstimate: w.tokenEstimate ?? 50,
            updatedAtChapter: w.updatedAtChapter ?? effectiveFromChapter,
            contentHash: w.contentHash ?? "init",
          }));
        }
        return (draft.authorProfile?.characterCards ?? []).map((c) => {
          const md = `# ${c.name}\n- 定位：${c.roleType}\n- 渴望：${c.want}\n- 恐惧：${c.fear}\n- 误区：${c.misbelief}\n- 声线样本：${c.voiceSample}`;
          return {
            entityId: c.entityId,
            pageType: "character",
            contentMarkdown: md,
            personalityPhases: [
              {
                phaseIndex: 1,
                fromChapter: effectiveFromChapter,
                traitSummary: `${c.want}；${c.quirkOrSubtext ?? ""}`.trim(),
                speechAndBehaviorNote: c.voiceSample,
              },
            ],
            tokenEstimate: Math.ceil(md.length * 0.65),
            updatedAtChapter: effectiveFromChapter,
            contentHash: `init_${c.entityId}`,
          };
        });
      })(),
    };
  }

  async runSampleProseWriter(input: {
    draft: CrystallizedBlueprintDraft;
    wordRange: [number, number];
    authorFeedback?: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    sceneTitle: string;
    content: string;
  }> {
    const raw = await this.runIsolatedAgent({
      role: "writer",
      baseSystemPrompt: [
        "你是顶尖小说主笔作家。现在处于立项『样章试笔』环节，请只写一个最具代表性的核心互动高光片段（" +
          `${input.wordRange[0]}~${input.wordRange[1]} 字），让作者立刻确认文风手感、人物呼吸感与化学反应。`,
        "【写样章铁律】",
        "1. 严格遵循 StyleDNA 的叙述距离、对白比例与潜台词准则；不要写成设定说明书。",
        "2. 必须有真实的感官细节、肢体距离变化与情绪试探（如果是言情，必须让人感受到心动或张力），严禁使用『仿佛/一丝/深吸一口气/微不可察地/下颌线紧绷/指节泛白』等 AI 套话。",
        "3. 只输出合法 JSON：{ \"sceneTitle\": \"试写片段标题\", \"content\": \"试写正文\" }。",
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          readerContract: input.draft.authorProfile.readerContract,
          styleDna: input.draft.authorProfile.styleDna,
          characterCards: input.draft.authorProfile.characterCards,
          stageCatalog: input.draft.authorProfile.stageCatalog?.slice(0, 3),
          firstArc: input.draft.arcPlans[0],
          authorFeedback: input.authorFeedback,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    try {
      const parsed = extractStructuredJson<{
        sceneTitle?: string;
        content?: string;
      }>(raw, "writer");
      return {
        sceneTitle: parsed.sceneTitle || "试笔高光样章",
        content: (parsed.content || raw).trim(),
      };
    } catch {
      return {
        sceneTitle: "试笔高光样章",
        content: raw.trim(),
      };
    }
  }

  async runOutlineDryRunner(input: {
    draft: CrystallizedBlueprintDraft;
    template: GenreBeatTemplate;
    repairViolations?: DryRunViolation[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterOutlineCard[]> {
    const targetArcs = input.draft.arcPlans.slice(0, 2);
    const parsed = await this.runIsolatedStructuredJson<{ cards?: ChapterOutlineCard[] }>({
      role: "director",
      baseSystemPrompt: [
        "你是超长篇小说大纲预演规划师。在不生成任何正文的前提下，将前两幕（Arc 1..2）展开为逐章 ChapterOutlineCard[] 轻量章卡，交由确定性检查器 OutlineDryRunChecker 质检。",
        "【硬性预演指标（逐条对照，违反任意条都会被打回重排！）】",
        "1. 覆盖全部 targetArcs 的每一章（例如第1章到第16章，连续无遗漏）。",
        "2. 每一章的 plannedDeltas 必须包含至少 1 条 irreversibility 为 'irreversible' 或 'info_shift' 的具体 StateDeltaSpec！禁止任何章原地空转。",
        "3. stageId 必须来自 stageCatalog，且同一 stageId 绝对禁止连续出现超过 2 章；两幕累计使用至少 4 个不同舞台。",
        "4. signatureActionTags 对同一高辨识度动作（如 SIGN_AGREEMENT / THIRD_PARTY_INTRUSION / PUBLIC_CONFRONTATION / CONFESSION_OR_KISS）必须遵守 4~6 章冷却期，禁止相邻或隔章复用。",
        "5. emotionTarget.intensity (1..5) 必须呈波浪起伏，严禁连续 3 章相同强度；每一幕必须至少有 1 章峰值 >=4。",
        `6. 双主角互动占比 >= ${Math.round(input.template.structuralRules.minLeadInteractionRatio * 100)}%，且绝不允许连续 > ${input.template.structuralRules.maxChaptersWithoutPrimaryDelta} 章没有核心关系/情感主轴 Delta。`,
        input.repairViolations?.length
          ? `\n【上一轮大纲预演违规清单（必须彻底修正！）】\n${input.repairViolations.map((v) => `- [${v.ruleId}] ${v.chapterNumber ? `Ch.${v.chapterNumber} ` : ""}${v.message}`).join("\n")}`
          : "",
        "只输出合法 JSON：{ \"cards\": ChapterOutlineCard[] }，每张卡片严格包含以下字段：",
        JSON.stringify(
          {
            cards: [
              {
                chapterNumber: 1,
                arcId: "arc_1_1",
                workingTitle: "暂定章名",
                stageId: "loc_xxx",
                participantIds: ["char_lead_a", "char_lead_b"],
                conflictType: "误解碰撞/甜蜜试探",
                plannedDeltas: [
                  {
                    id: "delta_ch1_1",
                    dimension: "facet",
                    facetKey: "intimacy",
                    subjectId: "char_lead_a",
                    objectId: "char_lead_b",
                    fromState: "strangers",
                    toState: "curious_spark",
                    irreversibility: "irreversible",
                    costOrTrigger: "触发变化的具体事件",
                    source: "agent_proposed",
                  },
                ],
                emotionTarget: {
                  chapterNumber: 1,
                  primaryEmotion: "一见钟情的心动雀跃",
                  intensity: 3,
                  readerPayoff: "读者情绪回报",
                },
                signatureActionTags: [],
                motifLabelsUsed: [],
                hookType: "悬念或心动钩子",
                summary: "20~40字本章核心推进",
              },
            ],
          },
          null,
          2,
        ),
      ]
        .filter(Boolean)
        .join("\n"),
      userPrompt: JSON.stringify(
        {
          targetArcs,
          characterCards: input.draft.authorProfile.characterCards,
          stageCatalog: input.draft.authorProfile.stageCatalog,
          motifBudget: input.draft.authorProfile.motifBudget,
          templateStructuralRules: input.template.structuralRules,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const rawCards = Array.isArray(parsed.cards) ? parsed.cards : [];
    const fallbackStage = input.draft.authorProfile.stageCatalog?.[0]?.entityId ?? "loc_1";
    return rawCards.map((c: any, idx: number) => ({
      chapterNumber: Number(c?.chapterNumber ?? idx + 1),
      arcId: String(c?.arcId ?? targetArcs[0]?.arcId ?? "arc_1_1"),
      workingTitle: String(c?.workingTitle ?? `第${c?.chapterNumber ?? idx + 1}章`),
      stageId: String(c?.stageId ?? c?.locationId ?? fallbackStage),
      participantIds: Array.isArray(c?.participantIds)
        ? c.participantIds.map(String)
        : Array.isArray(c?.participants)
          ? c.participants.map(String)
          : [],
      conflictType: String(c?.conflictType ?? "日常情感互动"),
      plannedDeltas: Array.isArray(c?.plannedDeltas) ? c.plannedDeltas : [],
      emotionTarget: {
        chapterNumber: Number(c?.emotionTarget?.chapterNumber ?? c?.chapterNumber ?? idx + 1),
        primaryEmotion: String(c?.emotionTarget?.primaryEmotion ?? "情感递进"),
        intensity: (Number(c?.emotionTarget?.intensity ?? 3) as 1 | 2 | 3 | 4 | 5),
        readerPayoff: String(c?.emotionTarget?.readerPayoff ?? "心动拉扯"),
      },
      signatureActionTags: Array.isArray(c?.signatureActionTags)
        ? c.signatureActionTags.map(String)
        : [],
      motifLabelsUsed: Array.isArray(c?.motifLabelsUsed)
        ? c.motifLabelsUsed.map(String)
        : [],
      hookType: String(c?.hookType ?? "情绪钩子"),
      summary: String(c?.summary ?? c?.workingTitle ?? "推进主线情感"),
    }));
  }

  // ==========================================================================
  // 2. CrystallizerAgent (模糊概念 -> 确定性 Schema 结晶器)
  // ==========================================================================

  async runCrystallizer(input: {
    mode: BlueprintRunMode;
    baseChapter: number;
    dialogueHistory: IdeationTurnRecord[];
    intentDelta: AuthorIntentDelta;
    existingConstitution?: ConstitutionRecord;
    existingFacets: FacetDefinition[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<CrystallizedBlueprintDraft> {
    const effectiveFromChapter =
      input.mode === "genesis" ? 0 : input.baseChapter + 1;
    const draft = await this.runIsolatedStructuredJson<Partial<CrystallizedBlueprintDraft>>({
      role: "crystallizer",
      baseSystemPrompt: [
        "你是超长篇小说设定结晶编译器。将作者模糊意图编译为严格遵循以下字段结构的 CrystallizedBlueprintDraft JSON（只输出合法 JSON）：",
        "- constitution 总字数必须精简（< 1000 tokens），包含 worldLaws, scaleAnchors, protagonistCore, styleGuide, taboos。",
        "- facetRegistry 注册本书特有的动态属性（valueType 仅限 'ordered_enum' | 'number_range' | 'string' | 'json_object'，cardinality 仅限 'single' | 'multi'），如果是 ordered_enum 必须提供 orderedValues 字符串数组，并配置 scaleGovernance（globalCeiling, maxDeltaPerArc, volumeCaps）。",
        "- seedEntities 中必须包含主角（tier: 'protagonist', type: 'character', lifecycle: 'active'）、至少 1 个起始地点（type: 'location'）和初始配角，ID 采用英文下划线如 char_xxx, loc_xxx。",
        "- seedFacts 中 predicate 仅使用 'exists_status' | 'located_at' | 'belongs_to' | 'controls_or_holds' | 'relation' | 'knows' | 'personality_phase' 或 'custom_facet:<facetKey>'，且必须包含 provenance: { sourceChapter: 0, evidenceQuote: '...' }。",
        "JSON 结构模板如下：",
        JSON.stringify(
          {
            effectiveFromChapter,
            authorProfile: {
              coreHooks: ["..."],
              taboos: ["..."],
              narrativePerspective: "第三人称限制视角",
              pacingPreference: "高密度悬念",
              romancePolicy: "无女主",
              toneBenchmarks: ["冷峻"],
              targetTotalChapters: 1000,
              targetChapterWords: { min: 2500, max: 3500 },
              updatedAtChapter: effectiveFromChapter,
            },
            constitution: {
              worldLaws: ["..."],
              scaleAnchors: ["..."],
              protagonistCore: ["..."],
              styleGuide: ["..."],
              taboos: ["..."],
              updatedAtChapter: effectiveFromChapter,
            },
            facetRegistry: [
              {
                facetKey: "power_or_custom_tier",
                label: "题材核心阶位",
                description: "说明",
                targetEntityTypes: ["character"],
                valueType: "ordered_enum",
                orderedValues: ["一阶", "二阶", "三阶", "四阶"],
                cardinality: "single",
                transitionRule: { maxStepJump: 1, requireCausalEvent: true },
                scaleGovernance: {
                  globalCeiling: "四阶",
                  maxDeltaPerArc: 1,
                  volumeCaps: { "1": "二阶" },
                  costSymmetry: "代价说明",
                },
              },
            ],
            bookRoadmap: {
              coreTheme: "核心母题",
              endgameVision: "终局意向",
              majorMysteries: ["终极悬念1"],
              phases: [
                {
                  phaseIndex: 1,
                  title: "第一阶段",
                  estimatedChapterSpan: [1, 100],
                  thematicGoal: "阶段目标",
                  scaleLimitNote: "上限说明",
                },
              ],
              updatedAtChapter: effectiveFromChapter,
            },
            volumePlans: [
              {
                volumeNumber: 1,
                title: "第一卷 卷名",
                chapterRange: [1, 100],
                coreConflict: "本卷核心冲突",
                climaxTarget: "卷末高潮",
                facetCaps: { power_or_custom_tier: "二阶" },
                effectiveFromChapter,
                revisionVersion: 1,
              },
            ],
            arcPlans: [
              {
                arcId: "arc_1_1",
                volumeNumber: 1,
                title: "第一幕 幕名",
                chapterRange: [1, 20],
                coreProblem: "本幕要解决的具体问题",
                expectedPayoffForeshadowingIds: [],
                expectedPlantForeshadowingTitles: ["开篇伏笔"],
                exitGoal: "出幕目标",
                effectiveFromChapter,
                revisionVersion: 1,
              },
            ],
            seedEntities: [
              {
                id: "char_protagonist",
                type: "character",
                canonicalName: "主角名",
                aliases: [],
                tier: "protagonist",
                lifecycle: "active",
                homeRegionId: "loc_start",
                firstSeenChapter: effectiveFromChapter,
                lastSeenChapter: effectiveFromChapter,
                briefCard: "一句话定位",
              },
              {
                id: "loc_start",
                type: "location",
                canonicalName: "起始地点名",
                aliases: [],
                tier: "major",
                lifecycle: "active",
                firstSeenChapter: effectiveFromChapter,
                lastSeenChapter: effectiveFromChapter,
                briefCard: "起始舞台描述",
              },
            ],
            seedFacts: [
              {
                id: "fact_1",
                subjectId: "char_protagonist",
                predicate: "located_at",
                objectEntityId: "loc_start",
                value: "起始地点",
                validFromChapter: effectiveFromChapter,
                validToChapter: null,
                provenance: {
                  sourceChapter: effectiveFromChapter,
                  evidenceQuote: "立项初始设定",
                },
              },
            ],
            seedForeshadowing: [
              {
                id: "fs_init_1",
                title: "伏笔标题",
                type: "mystery",
                plantedChapter: effectiveFromChapter,
                plantedSummary: "伏笔摘要",
                involvedEntityIds: ["char_protagonist"],
                expectedPayoffMinChapter: 10,
                expectedPayoffMaxChapter: 30,
                status: "open",
                priority: "main_plot",
                updates: [],
              },
            ],
            seedWikiPages: [
              {
                entityId: "char_protagonist",
                pageType: "character",
                contentMarkdown: "# 主角名\n\n人物底色与习惯描写",
                personalityPhases: [
                  {
                    phaseIndex: 1,
                    fromChapter: effectiveFromChapter,
                    traitSummary: "初始性格",
                    speechAndBehaviorNote: "言行特征",
                  },
                ],
                tokenEstimate: 50,
                updatedAtChapter: effectiveFromChapter,
                contentHash: "init",
              },
            ],
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          mode: input.mode,
          effectiveFromChapter,
          intentDelta: input.intentDelta,
          dialogueHistory: input.dialogueHistory,
          existingConstitution: input.existingConstitution,
          existingFacets: input.existingFacets,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      effectiveFromChapter,
      authorProfile: {
        coreHooks: draft.authorProfile?.coreHooks ?? input.intentDelta.coreHooks,
        taboos: draft.authorProfile?.taboos ?? input.intentDelta.taboos,
        narrativePerspective:
          draft.authorProfile?.narrativePerspective ?? "第三人称限制视角",
        pacingPreference:
          draft.authorProfile?.pacingPreference ?? "强悬念快节奏",
        romancePolicy: draft.authorProfile?.romancePolicy ?? "无特定限制",
        toneBenchmarks: draft.authorProfile?.toneBenchmarks ?? [],
        targetTotalChapters: draft.authorProfile?.targetTotalChapters ?? 1000,
        targetChapterWords: draft.authorProfile?.targetChapterWords ?? {
          min: 2500,
          max: 3500,
        },
        updatedAtChapter: effectiveFromChapter,
      },
      constitution: {
        worldLaws: draft.constitution?.worldLaws ?? input.intentDelta.loadBearingRules,
        scaleAnchors: draft.constitution?.scaleAnchors ?? ["严禁战力或数值无序膨胀"],
        protagonistCore: draft.constitution?.protagonistCore ?? [],
        styleGuide: draft.constitution?.styleGuide ?? [],
        taboos: draft.constitution?.taboos ?? input.intentDelta.taboos,
        updatedAtChapter: effectiveFromChapter,
      },
      facetRegistry: Array.isArray(draft.facetRegistry) ? draft.facetRegistry : [],
      bookRoadmap: {
        coreTheme: draft.bookRoadmap?.coreTheme ?? "",
        endgameVision: draft.bookRoadmap?.endgameVision ?? "",
        majorMysteries: draft.bookRoadmap?.majorMysteries ?? [],
        phases: draft.bookRoadmap?.phases ?? [],
        updatedAtChapter: effectiveFromChapter,
      },
      volumePlans: Array.isArray(draft.volumePlans) ? draft.volumePlans : [],
      arcPlans: Array.isArray(draft.arcPlans) ? draft.arcPlans : [],
      seedEntities: (Array.isArray(draft.seedEntities) ? draft.seedEntities : []).map(
        (e) => ({
          ...e,
          aliases: Array.isArray(e.aliases) ? e.aliases : [],
          firstSeenChapter: e.firstSeenChapter ?? effectiveFromChapter,
          lastSeenChapter: e.lastSeenChapter ?? effectiveFromChapter,
          briefCard: e.briefCard ?? e.canonicalName,
        }),
      ),
      seedFacts: (Array.isArray(draft.seedFacts) ? draft.seedFacts : [])
        .map((f: any, idx) => ({
          ...f,
          id: f?.id ?? `fact_seed_${idx}`,
          subjectId: String(f?.subjectId ?? f?.entityId ?? "").trim(),
          predicate: String(f?.predicate ?? "").trim() as any,
          validFromChapter: f?.validFromChapter ?? effectiveFromChapter,
          validToChapter: null,
          provenance: {
            sourceChapter:
              f?.provenance?.sourceChapter ?? effectiveFromChapter,
            evidenceQuote: f?.provenance?.evidenceQuote ?? "立项初始基线设定",
          },
        }))
        .filter((f) => Boolean(f.subjectId && f.predicate)),
      seedForeshadowing: (Array.isArray(draft.seedForeshadowing)
        ? draft.seedForeshadowing
        : []
      ).map((fs: any, idx) => ({
        ...fs,
        id: fs?.id ?? fs?.foreshadowingId ?? `fs_seed_${idx}`,
        title: String(fs?.title ?? `伏笔 ${idx + 1}`),
        type: fs?.type ?? "mystery",
        plantedChapter: fs?.plantedChapter ?? effectiveFromChapter,
        plantedSummary: String(fs?.plantedSummary ?? fs?.note ?? fs?.title ?? "初始伏笔"),
        involvedEntityIds: Array.isArray(fs?.involvedEntityIds)
          ? fs.involvedEntityIds
          : [],
        expectedPayoffMaxChapter:
          fs?.expectedPayoffMaxChapter ?? fs?.targetResolveChapter,
        status:
          fs?.status === "hinted" ||
          fs?.status === "paid_off" ||
          fs?.status === "abandoned"
            ? fs.status
            : "open",
        priority: fs?.priority ?? "main_plot",
        updates: Array.isArray(fs?.updates) ? fs.updates : [],
      })),
      seedWikiPages: (Array.isArray(draft.seedWikiPages)
        ? draft.seedWikiPages
        : []
      ).map((w) => ({
        ...w,
        personalityPhases: Array.isArray(w.personalityPhases)
          ? w.personalityPhases
          : [],
        tokenEstimate: w.tokenEstimate ?? 50,
        updatedAtChapter: w.updatedAtChapter ?? effectiveFromChapter,
        contentHash: w.contentHash ?? "init",
      })),
    };
  }

  // ==========================================================================
  // 3. CanonReAuditor (前文冲突重审器)
  // ==========================================================================

  async runCanonReAuditor(input: {
    baseChapter: number;
    draft: CrystallizedBlueprintDraft;
    deterministicConflicts: CanonConflictItem[];
    activeIndexText: string;
    relatedExcerpts: string[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<CanonConflictReport> {
    const report = await this.runIsolatedStructuredJson<Partial<CanonConflictReport>>({
      role: "canonReAuditor",
      baseSystemPrompt: [
        "你是超长篇小说前文一致性重审官。核对拟变更的 CrystallizedBlueprintDraft 是否与第 1..N 章已定稿事实、铁律、伏笔、生死及尺度天花板发生冲突。",
        "只输出合法的 CanonConflictReport JSON，格式如下：",
        JSON.stringify(
          {
            compatible: true,
            items: [
              {
                id: "conflict_1",
                severity: "hard_conflict",
                category: "entity_vital_or_state",
                conflictingChapter: 1,
                evidenceQuote: "原文证据",
                description: "冲突描述",
                blastRadiusEntityIds: ["char_xxx"],
                blastRadiusForeshadowingIds: [],
                suggestedBridge: "建议圆谎方案",
              },
            ],
            recommendedResolution: "diegetic_bridge",
          },
          null,
          2,
        ),
      ].join("\n"),
      systemSections: {
        active_index: input.activeIndexText,
      },
      userPrompt: JSON.stringify(
        {
          baseChapter: input.baseChapter,
          deterministicConflicts: input.deterministicConflicts,
          crystallizedDraft: input.draft,
          relatedExcerpts: input.relatedExcerpts,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const mergedMap = new Map<string, CanonConflictItem>();
    for (const dc of input.deterministicConflicts) {
      mergedMap.set(dc.id, dc);
    }
    for (const item of report.items ?? []) {
      if (item?.id && !mergedMap.has(item.id)) {
        mergedMap.set(item.id, item);
      }
    }
    const allItems = Array.from(mergedMap.values());
    const hasHardConflict = allItems.some(
      (i) => i.severity === "hard_conflict",
    );
    return {
      compatible: !hasHardConflict && report.compatible !== false,
      items: allItems,
      recommendedResolution: report.recommendedResolution,
    };
  }

  // ==========================================================================
  // 4. Director (单章导演与 ChapterBrief 编剧)
  // ==========================================================================

  async runDirector(input: {
    targetChapterNumber: number;
    invariantsSection: string;
    activeIndexSection: string;
    userPrompt: string;
    rejectionFeedback?: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterBrief> {
    const promptWithFeedback = input.rejectionFeedback
      ? `${input.userPrompt}\n\n【上一轮结构驳回原因 (必须修正)】\n${input.rejectionFeedback}`
      : input.userPrompt;

    const parsed = await this.runIsolatedStructuredJson<Partial<ChapterBrief>>({
      role: "director",
      baseSystemPrompt: [
        "你是超长篇小说单章总导演。根据常驻铁律、ActiveIndex、当前卷幕目标与 StateDelta 池、可用舞台目录、上一章结尾定格锚点与反套路冷却雷达，输出严格的 ChapterBrief JSON（只输出合法 JSON）。",
        "注意：participantIds 与 currentLocationId/stageId 必须使用 ActiveIndex 或 StageCatalog 中已存在的实体 ID（如 char_xxx, loc_xxx）。",
        "强制要求：1) plannedDeltas 必须至少包含 1 条非 elastic 的不可逆或信息差变化；2) 必须给出 emotionTarget（primaryEmotion, intensity 1..5, readerPayoff）；3) 严禁选择 repetitionGuard.forcedStageCandidates 之外的饱和舞台或 bannedActionTags 中的冷却动作！",
        "JSON 结构模板如下：",
        JSON.stringify(
          {
            chapterTarget: {
              chapterNumber: input.targetChapterNumber,
              volumeNumber: 1,
              arcId: "arc_1_1",
              workingTitle: "本章拟定标题",
              targetWordRange: [2200, 2800],
              pacingGoal: "本章叙事节奏目标",
            },
            stageId: "loc_xxx",
            emotionTarget: {
              chapterNumber: input.targetChapterNumber,
              primaryEmotion: "暧昧试探与克制心动",
              intensity: 4,
              readerPayoff: "让读者感到气氛骤然拉近的心跳停顿",
            },
            plannedDeltas: [
              {
                id: `delta_ch${input.targetChapterNumber}_1`,
                dimension: "facet",
                facetKey: "intimacy",
                subjectId: "char_lead_a",
                objectId: "char_lead_b",
                fromState: "wary_allies",
                toState: "unspoken_awareness",
                irreversibility: "irreversible",
                costOrTrigger: "雨夜共困故障电梯中的意外坦白",
              },
            ],
            signatureActions: ["ACTION_TAG"],
            continuityAnchor: {
              timeGap: "与上一章的时间跨度",
              targetExitHook: "章末必须留下的悬念钩子",
            },
            beats: {
              coreProblemToSolve: "本章解决或推进的核心冲突",
              scenes: [
                {
                  sceneIndex: 1,
                  locationId: "loc_xxx",
                  participantIds: ["char_xxx"],
                  sceneGoal: "场景目标",
                  conflictAndTension: "冲突张力点",
                  weightRatio: 1.0,
                  characterMotivations: [
                    {
                      characterName: "角色中文名",
                      immediateGoal: "表面即时目的",
                      misunderstandingOrBlindspot: "认知盲区或误判",
                      unspokenSubtext: "未说出口的潜台词",
                    },
                  ],
                },
              ],
            },
            foreshadowingDirectives: {
              mustPlant: [],
              mustHint: [
                {
                  foreshadowingId: "fs_xxx",
                  title: "伏笔名",
                  instruction: "本章如何暗线提示",
                },
              ],
              mustPayOff: [],
            },
            epistemicBoundaries: [
              {
                secretSummary: "某秘密内容",
                knownByEntityIds: ["char_a"],
                unknownToEntityIds: ["char_b"],
                leakForbiddenNote: "禁止剧透说明",
              },
            ],
            activeStageMap: {
              currentLocationId: "loc_xxx",
              locationName: "地点名称",
              connectedLocationIds: [],
              travelAndRuleConstraints: ["舞台约束"],
              activeLocalFactionIds: [],
            },
            repetitionGuard: {
              recentTropeTagsToAvoid: [],
              recentOpeningPatternsToAvoid: [],
              recentEndingHooksToAvoid: [],
              overusedPhrasesToBan: [],
            },
            scaleConstraintNotes: ["本章战力/尺度硬约束"],
          },
          null,
          2,
        ),
      ].join("\n"),
      systemSections: {
        invariants: input.invariantsSection,
        active_index: input.activeIndexSection,
      },
      userPrompt: promptWithFeedback,
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      chapterTarget: {
        chapterNumber:
          parsed.chapterTarget?.chapterNumber ?? input.targetChapterNumber,
        volumeNumber: parsed.chapterTarget?.volumeNumber ?? 1,
        arcId: parsed.chapterTarget?.arcId ?? "arc_1_1",
        workingTitle: parsed.chapterTarget?.workingTitle ?? "无题",
        targetWordRange: parsed.chapterTarget?.targetWordRange ?? [2200, 2800],
        pacingGoal: parsed.chapterTarget?.pacingGoal ?? "稳步推进主线冲突",
      },
      continuityAnchor: {
        prevExitState: parsed.continuityAnchor?.prevExitState,
        timeGap: parsed.continuityAnchor?.timeGap ?? "紧接上文",
        targetExitHook:
          parsed.continuityAnchor?.targetExitHook ?? "章末悬念收束",
      },
      beats: {
        coreProblemToSolve:
          parsed.beats?.coreProblemToSolve ?? "推进当前幕核心问题",
        scenes: Array.isArray(parsed.beats?.scenes)
          ? parsed.beats.scenes.map((s, idx) => ({
              sceneIndex: s.sceneIndex ?? idx + 1,
              locationId: s.locationId ?? "",
              participantIds: Array.isArray(s.participantIds)
                ? s.participantIds
                : [],
              sceneGoal: s.sceneGoal ?? "",
              conflictAndTension: s.conflictAndTension ?? "",
              weightRatio: s.weightRatio ?? 1,
              characterMotivations: Array.isArray(s.characterMotivations)
                ? s.characterMotivations.map((m: any) => ({
                    characterName: String(m.characterName || ""),
                    immediateGoal: String(m.immediateGoal || ""),
                    misunderstandingOrBlindspot: m.misunderstandingOrBlindspot
                      ? String(m.misunderstandingOrBlindspot)
                      : undefined,
                    unspokenSubtext: m.unspokenSubtext
                      ? String(m.unspokenSubtext)
                      : undefined,
                  }))
                : undefined,
            }))
          : [],
      },
      plannedDeltas: Array.isArray(parsed.plannedDeltas)
        ? (parsed.plannedDeltas as StateDeltaSpec[])
        : undefined,
      emotionTarget: parsed.emotionTarget as ChapterEmotionTarget | undefined,
      stageId: parsed.stageId ?? parsed.activeStageMap?.currentLocationId,
      signatureActions: Array.isArray(parsed.signatureActions)
        ? parsed.signatureActions
        : undefined,
      foreshadowingDirectives: {
        mustPlant: Array.isArray(parsed.foreshadowingDirectives?.mustPlant)
          ? parsed.foreshadowingDirectives.mustPlant
          : [],
        mustHint: Array.isArray(parsed.foreshadowingDirectives?.mustHint)
          ? parsed.foreshadowingDirectives.mustHint
          : [],
        mustPayOff: Array.isArray(parsed.foreshadowingDirectives?.mustPayOff)
          ? parsed.foreshadowingDirectives.mustPayOff
          : [],
      },
      epistemicBoundaries: Array.isArray(parsed.epistemicBoundaries)
        ? parsed.epistemicBoundaries
        : [],
      activeStageMap: {
        currentLocationId: parsed.activeStageMap?.currentLocationId ?? "",
        locationName: parsed.activeStageMap?.locationName ?? "",
        connectedLocationIds: Array.isArray(
          parsed.activeStageMap?.connectedLocationIds,
        )
          ? parsed.activeStageMap.connectedLocationIds
          : [],
        travelAndRuleConstraints: Array.isArray(
          parsed.activeStageMap?.travelAndRuleConstraints,
        )
          ? parsed.activeStageMap.travelAndRuleConstraints
          : [],
        activeLocalFactionIds: Array.isArray(
          parsed.activeStageMap?.activeLocalFactionIds,
        )
          ? parsed.activeStageMap.activeLocalFactionIds
          : [],
      },
      repetitionGuard: {
        recentTropeTagsToAvoid: Array.isArray(
          parsed.repetitionGuard?.recentTropeTagsToAvoid,
        )
          ? parsed.repetitionGuard.recentTropeTagsToAvoid
          : [],
        recentOpeningPatternsToAvoid: Array.isArray(
          parsed.repetitionGuard?.recentOpeningPatternsToAvoid,
        )
          ? parsed.repetitionGuard.recentOpeningPatternsToAvoid
          : [],
        recentEndingHooksToAvoid: Array.isArray(
          parsed.repetitionGuard?.recentEndingHooksToAvoid,
        )
          ? parsed.repetitionGuard.recentEndingHooksToAvoid
          : [],
        overusedPhrasesToBan: Array.isArray(
          parsed.repetitionGuard?.overusedPhrasesToBan,
        )
          ? parsed.repetitionGuard.overusedPhrasesToBan
          : [],
      },
      mandatoryBridgeDirectives: parsed.mandatoryBridgeDirectives,
      scaleConstraintNotes: Array.isArray(parsed.scaleConstraintNotes)
        ? parsed.scaleConstraintNotes
        : [],
    };
  }

  // ==========================================================================
  // 5. Writer (隔离写手 Agent：极简只读工具 + 纯净窗口)
  // ==========================================================================

  async runWriter(input: {
    compiledContext: CompiledContextBundle;
    brief: ChapterBrief;
    tools: AgentTool<any>[];
    afterToolCall?: AgentOptions["afterToolCall"];
    revisionFeedback?: AuditReport;
    previousDraft?: ChapterDraftPayload;
    getSubmittedDraft: () => ChapterDraftPayload | undefined;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterDraftPayload> {
    const userPrompt =
      input.revisionFeedback && input.previousDraft
        ? [
            input.compiledContext.userPromptPayload,
            "",
            "## 四、当前待局部精修的草稿",
            `标题：${input.previousDraft.title}`,
            input.previousDraft.content,
            "",
            "## 五、审校局部修订指令 (MINOR_REVISION —— 仅针对性修复以下违规点，保留其余优质段落，完成后调用 submit_draft 工具提交)",
            JSON.stringify(input.revisionFeedback, null, 2),
          ].join("\n")
        : input.compiledContext.userPromptPayload;

    const raw = await this.runIsolatedAgent({
      role: "writer",
      baseSystemPrompt: [
        "你是顶尖长篇小说主笔作家。你处于完全隔离的纯净创作窗口中。",
        "【执行准则】",
        "1. 你的核心任务是写出情节抓人、文风沉浸的高质量正文。本章正文必须充分展开，目标篇幅 2200 ~ 2800 字（中心 2500 字）。多写人物具体的肢体动作、空间温度感官与对话交锋，严禁提纲式概括剧情！",
        "2. 叙事呼吸与体感准则：用视觉、触觉、环境参照物传递空间与时间变化（不写尺子式的厘米/毫米测量与机械报时）；通过小动作、停顿、视线错位（Show）展现情绪与心动波澜，不靠旁白直接替角色下结论（Tell）。",
        "3. 人物对话必须带各自声线与潜台词；严格遵守信息差红线，未知秘密的角色绝不能流露全知视角。",
        "4. 经典样本探索：动笔前可调用 1 次 `explore_classic_samples` 工具，按任务包第三部分给出的小说路径与行号范围（或前后滑动行号/检索情感关键词）阅读真人名作切片体会节奏；如需核对设定最多调用 1 次 `lookup_entity` 或 `search_memory`；切勿连续多次调用工具。",
        "5. 完成正文后调用 submit_draft 工具提交，或直接输出本章正文内容（包含标题）。",
      ].join("\n"),
      systemSections: input.compiledContext.systemSections,
      userPrompt,
      tools: input.tools,
      afterToolCall: input.afterToolCall,
      signal: input.signal,
      onStream: input.onStream,
    });

    const submitted = input.getSubmittedDraft();
    if (submitted) {
      return submitted;
    }

    let parsed: Partial<ChapterDraftPayload> = {};
    try {
      parsed = extractStructuredJson<Partial<ChapterDraftPayload>>(
        raw,
        "writer",
      );
    } catch {
      const trimmed = raw.trim();
      const titleMatch =
        /^(?:#+\s*|\*\*《|《)(?:第[0-9一二三四五六七八九十百千]+章\s*)?([^》*\n]+)(?:》\*\*|》|\*\*)?\s*\n+/.exec(
          trimmed,
        );
      if (titleMatch) {
        parsed = {
          title: titleMatch[1]!.trim(),
          content: trimmed.slice(titleMatch[0].length).trim(),
        };
      } else {
        parsed = {
          title: input.brief.chapterTarget.workingTitle,
          content: trimmed,
        };
      }
    }
    const content = parsed.content ?? raw;
    const prevStoryTime = input.brief.continuityAnchor.prevExitState?.storyTime;
    const fallbackStoryTime = prevStoryTime
      ? {
          day: prevStoryTime.day,
          period: prevStoryTime.period ?? "夜晚",
          periodOrder: inferStoryPeriodOrder(prevStoryTime),
          label: prevStoryTime.label || `第${prevStoryTime.day}天·${prevStoryTime.period ?? "夜晚"}`,
        }
      : {
          day: 1,
          period: "夜晚",
          periodOrder: 6,
          label: "第1天·夜晚",
        };
    return {
      title: parsed.title ?? input.brief.chapterTarget.workingTitle,
      content,
      wordCount: content.length,
      exitAnchor: parsed.exitAnchor ?? {
        locationId:
          input.brief.stageId || input.brief.activeStageMap.currentLocationId,
        presentEntityIds:
          input.brief.beats.scenes[input.brief.beats.scenes.length - 1]
            ?.participantIds ?? [],
        ongoingAction: "章节收束",
        emotionalTone:
          input.brief.emotionTarget?.primaryEmotion ?? "悬念与余温未决",
        lastLineOrMoment: content.slice(-80),
        storyTime: fallbackStoryTime,
        unresolvedBeatHook: input.brief.continuityAnchor.targetExitHook,
      },
    };
  }

  // ==========================================================================
  // 5.5 StyleEditor (专职局部修文 Agent：消除 AI 味与局部手术刀替换)
  // ==========================================================================

  async runStyleEditor(input: {
    draft: ChapterDraftPayload;
    report: ProseQualityReport;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<StyleEditProposal> {
    if (input.report.offendingSpans.length === 0) {
      return { replacements: [], overallRationale: "无违规病灶，无需修改" };
    }

    const spansList = input.report.offendingSpans
      .slice(0, 15)
      .map(
        (s, idx) =>
          `[病灶 ${idx + 1}] 原文：“${s.originalText}” | 问题分类：${s.category} | 诊断：${s.diagnostic}`,
      )
      .join("\n");

    const parsed = await this.runIsolatedStructuredJson<Partial<StyleEditProposal>>({
      role: "styleEditor",
      baseSystemPrompt: [
        "你是专注于消除小说'AI味'的资深文学总监。你的任务是对纯代码风格扫描器检测出的具体病灶句子进行手术刀式的局部精修。",
        "【修文绝对铁律】",
        "1. 严禁整章重写！你必须且只能针对下面给出的 offendingSpans 违规句子输出局部替换补丁。",
        "2. 坚决切除'仿佛/一丝/不禁/深吸一口气/嘴角微扬/赫然'等典型低劣套话；消除病态精确的毫米/厘米测量与钟点报时（改为体感、目测与动作）；改写'不是……而是……'转折自嗨与作者越位式说教。",
        "3. 保持原句的核心情节推进、出场角色真实姓名与关键剧情道具绝对不变，替换必须与上下文语境无缝嵌合！",
        "4. 必须只输出合法 JSON，结构如下：",
        JSON.stringify(
          {
            replacements: [
              {
                original: "原违规句子片段（必须精确匹配草稿中存在的子串）",
                revised: "修润后的自然文学化表达",
                reason: "修改依据说明",
              },
            ],
            overallRationale: "整章修润思路总结",
          },
          null,
          2,
        ),
      ].join("\n"),
      systemSections: {
        role_duty: "你只负责局部切除AI病灶，绝不重写整章！",
      },
      userPrompt: [
        "# 当前待局部精修的小说草稿",
        `《${input.draft.title}》`,
        input.draft.content,
        "",
        "## 风格扫描器标出的病灶清单 (Offending Spans)",
        spansList,
        "",
        "请对上述病灶逐一给出局部替换方案，直接输出合法 JSON：",
      ].join("\n"),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      replacements: Array.isArray(parsed.replacements)
        ? parsed.replacements.map((r: any) => ({
            original: String(r.original || "").trim(),
            revised: String(r.revised || "").trim(),
            reason: String(r.reason || "局部消除AI味"),
          }))
        : [],
      overallRationale: parsed.overallRationale ?? "完成局部AI病灶切除",
    };
  }

  // ==========================================================================
  // 6. Auditor (一致性与文风审校 Agent)
  // ==========================================================================

  async runAuditor(input: {
    invariantsSection: string;
    brief: ChapterBrief;
    draft: ChapterDraftPayload;
    participatingEntitiesSummary: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<AuditReport> {
    const parsed = await this.runIsolatedStructuredJson<Partial<AuditReport>>({
      role: "auditor",
      baseSystemPrompt: [
        "你是负责把关长篇小说逻辑连续性的审校官。你的核心职责是防止设定穿帮与恶性崩坏。",
        "【判决准则（极其重要）】",
        "1. 优先通过原则：超长篇小说追求稳步推进。只要草稿没有出现：已死之人行动、直接违反铁律/战力天花板、严重人物出戏崩坏(OOC)、或在对话中严重剧透信息差秘密等致命硬伤，**同时确实落实了 brief.plannedDeltas 与核心情绪体验（未原地拖延空转）**，verdict 判定为 PASS！普通的文笔润色建议或轻微节奏快慢绝不可作为驳回理由。",
        "2. 若存在硬性设定冲突，或本章完全违背 brief.plannedDeltas 原地空转（例如计划关系破冰/关键交锋却写成了重复前章对话毫无推进），才判定为 MINOR_REVISION，并在 violations 中指明修改点（severity 标为 major 或 blocker）。",
        "3. 只有当正文彻底偏离大纲场景、写成完全无关内容时，才判定为 REJECT_STRUCTURAL。",
        "必须只输出如下结构的 AuditReport JSON：",
        JSON.stringify(
          {
            verdict: "PASS",
            summary: "审校总结（只要无设定硬冲突，默认 PASS）",
            violations: [],
          },
          null,
          2,
        ),
      ].join("\n"),
      systemSections: {
        invariants: input.invariantsSection,
      },
      userPrompt: JSON.stringify(
        {
          brief: input.brief,
          participatingEntitiesSummary: input.participatingEntitiesSummary,
          draft: input.draft,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      verdict: parsed.verdict ?? "PASS",
      summary: parsed.summary ?? "审校通过",
      violations: Array.isArray(parsed.violations) ? parsed.violations : [],
    };
  }

  // ==========================================================================
  // 7. Extractor (带原文证据溯源的时序状态抽取 Agent)
  // ==========================================================================

  async runExtractor(input: {
    brief: ChapterBrief;
    draft: ChapterDraftPayload;
    existingEntitiesSummary: string;
    facetRegistry: FacetDefinition[];
    activeForeshadowingSummary: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterMemoryProposal> {
    const chNum = input.brief.chapterTarget.chapterNumber;
    const parsed = await this.runIsolatedStructuredJson<Partial<ChapterMemoryProposal>>({
      role: "extractor",
      baseSystemPrompt: [
        "你是超长篇小说时序状态与记忆抽取器。从已通过审校的本章终稿中抽取 ChapterMemoryProposal JSON（只输出合法 JSON）。",
        "铁律：",
        "1. 所有 factTransitions 与 foreshadowingUpdates 必须附带真实的原文引用 evidenceQuote（严禁留空）。",
        "2. factTransitions 中的 predicate 严格限制为 7 个通用谓词（'exists_status' | 'located_at' | 'belongs_to' | 'controls_or_holds' | 'relation' | 'knows' | 'personality_phase'）或已注册的 'custom_facet:<facetKey>'，严禁自造 holds_item / status / signed_by 等非标谓词！",
        "3. newEntities 只允许注册跨章节长期复用的新角色（type='character'）、新舞台地点（type='location'，ID以 loc_ 开头）、新组织（type='faction'，ID以 org_ 开头）或核心关键信物（type='artifact'，ID以 item_ 开头）；一次性普通纸质回执/传真/临时协议严禁注册进 newEntities！",
        "4. chapterDigest 必须同时填写剧情推进（oneLineHook / resolvedProblems）与情感双轴（relationshipShift：本章双主角关系/心动/防线发生了什么变化；emotionalResidue：章末留给下一章的情绪余温与距离）。",
        "5. 对照 userPrompt 中的 foreshadowingDirectives（mustPlant / mustHint / mustPayOff），凡在本章正文中已落地的伏笔，必须在 foreshadowingUpdates 中逐条输出对应的 'plant' | 'hint' | 'pay_off' 记录！",
        "6. 如果某个 custom_facet:<facetKey> 要求 requireCausalEvent: true，则必须在 timelineEvents 中同步记录一条包含该 subjectId 且 facetTargetKeys 包含该 facetKey 的因果事件，且 custom_facet 的 value 必须严格取自该 facet 的 orderedValues（不得跨多级跳变或超出本卷上限）。",
        "JSON 结构模板如下：",
        JSON.stringify(
          {
            chapterDigest: {
              chapterNumber: chNum,
              volumeNumber: input.brief.chapterTarget.volumeNumber,
              arcId: input.brief.chapterTarget.arcId,
              title: input.draft.title,
              oneLineHook: "一句话本章核心推进梗概",
              sceneBreakdown: ["场景1摘要"],
              resolvedProblems: ["解决或推进的具体问题"],
              relationshipShift: "本章两人情感防线、信任或心动张力的具体推进",
              emotionalResidue: "章末定格时的情绪余温与未说破的潜台词张力",
              foreshadowingTouchedIds: [],
              tropeTags: ["桥段标签"],
              openingPattern: "开场方式",
              endingHookType: "章末钩子类型",
              tokenEstimate: 140,
            },
            exitAnchor: input.draft.exitAnchor,
            newEntities: [],
            lifecycleUpdates: [],
            timelineEvents: [
              {
                id: `ev_ch${chNum}_1`,
                chapter: chNum,
                storyTime: input.draft.exitAnchor.storyTime,
                summary: "关键客观事件描述",
                participantIds: input.draft.exitAnchor.presentEntityIds,
                locationId: input.draft.exitAnchor.locationId,
                causalParentIds: [],
                weight: 2,
                facetTargetKeys: [],
              },
            ],
            factTransitions: [
              {
                action: "upsert_and_close_previous",
                subjectId: "char_xxx",
                predicate: "located_at",
                objectEntityId: "loc_xxx",
                value: "具体位置描述",
                evidenceQuote: "摘自本章正文的原句证据",
              },
            ],
            foreshadowingUpdates: [
              {
                action: "plant",
                foreshadowingId: "fs_xxx",
                title: "伏笔标题",
                type: "mystery",
                priority: "arc",
                involvedEntityIds: ["char_xxx"],
                note: "伏笔埋设或推进说明",
                evidenceQuote: "摘自本章正文的原句证据",
              },
            ],
            wikiNotes: [
              {
                entityId: "char_xxx",
                appendObservation: "本章展现的人物新细节或心理动态",
              },
            ],
            observedDeltas: [
              {
                plannedDeltaId: input.brief.plannedDeltas?.[0]?.id,
                dimension: "facet",
                facetKey: "intimacy",
                subjectId: "char_xxx",
                fromState: "变化前状态",
                toState: "变化后状态",
                irreversibility: "irreversible",
                evidenceQuote: "摘自本章正文的原句证据",
              },
            ],
            detectedActionTags: ["本章发生的核心签名动作标签（如 SIGN_AGREEMENT）"],
            detectedMotifLabels: ["本章高频使用的环境/道具意象词"],
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          chapterTarget: input.brief.chapterTarget,
          plannedDeltas: input.brief.plannedDeltas ?? [],
          emotionTarget: input.brief.emotionTarget,
          foreshadowingDirectives: input.brief.foreshadowingDirectives,
          prevExitState: input.brief.continuityAnchor.prevExitState,
          draft: input.draft,
          existingEntitiesSummary: input.existingEntitiesSummary,
          facetRegistry: input.facetRegistry,
          activeForeshadowingSummary: input.activeForeshadowingSummary,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const facetsByKey = new Map(
      input.facetRegistry.map((f) => [f.facetKey, f]),
    );

    // Ensure storyTime in exitAnchor never regresses behind prevExitState due to LLM omission
    const rawExitAnchor = parsed.exitAnchor ?? input.draft.exitAnchor;
    const prevTime = input.brief.continuityAnchor.prevExitState?.storyTime;
    if (prevTime && rawExitAnchor.storyTime) {
      if (rawExitAnchor.storyTime.day < prevTime.day) {
        rawExitAnchor.storyTime.day = prevTime.day;
      }
      if (rawExitAnchor.storyTime.day === prevTime.day) {
        const prevOrder = inferStoryPeriodOrder(prevTime);
        const currOrder = inferStoryPeriodOrder(rawExitAnchor.storyTime);
        if (currOrder < prevOrder) {
          rawExitAnchor.storyTime.period = prevTime.period;
          rawExitAnchor.storyTime.periodOrder = prevOrder;
          rawExitAnchor.storyTime.label = prevTime.label;
        }
      }
    }

    // Backfill foreshadowingUpdates from brief.foreshadowingDirectives if Extractor omitted them
    const rawFsUpdates = (
      Array.isArray(parsed.foreshadowingUpdates)
        ? parsed.foreshadowingUpdates
        : []
    ).map((fs) => ({
      ...fs,
      evidenceQuote:
        fs.evidenceQuote && fs.evidenceQuote.trim().length > 0
          ? fs.evidenceQuote
          : input.draft.content.slice(0, 80),
    }));

    const coveredFsTitles = new Set(
      rawFsUpdates.flatMap((u) => [u.foreshadowingId, u.title].filter(Boolean)),
    );
    for (const mp of input.brief.foreshadowingDirectives?.mustPlant ?? []) {
      if (
        !coveredFsTitles.has(mp.foreshadowingId) &&
        !coveredFsTitles.has(mp.title)
      ) {
        rawFsUpdates.push({
          action: "plant",
          foreshadowingId: mp.foreshadowingId,
          title: mp.title,
          type: mp.type ?? "mystery",
          priority: mp.priority ?? "arc",
          note: mp.instruction,
          evidenceQuote: input.draft.content.slice(0, 80),
        });
      }
    }
    for (const mh of input.brief.foreshadowingDirectives?.mustHint ?? []) {
      if (
        mh.foreshadowingId &&
        !coveredFsTitles.has(mh.foreshadowingId) &&
        !coveredFsTitles.has(mh.title)
      ) {
        rawFsUpdates.push({
          action: "hint",
          foreshadowingId: mh.foreshadowingId,
          title: mh.title,
          note: mh.instruction,
          evidenceQuote: input.draft.content.slice(0, 80),
        });
      }
    }

    return {
      chapterDigest: {
        chapterNumber: chNum,
        volumeNumber:
          parsed.chapterDigest?.volumeNumber ??
          input.brief.chapterTarget.volumeNumber,
        arcId: parsed.chapterDigest?.arcId ?? input.brief.chapterTarget.arcId,
        title: parsed.chapterDigest?.title ?? input.draft.title,
        oneLineHook: parsed.chapterDigest?.oneLineHook ?? input.draft.title,
        sceneBreakdown: Array.isArray(parsed.chapterDigest?.sceneBreakdown)
          ? parsed.chapterDigest.sceneBreakdown
          : [],
        resolvedProblems: Array.isArray(parsed.chapterDigest?.resolvedProblems)
          ? parsed.chapterDigest.resolvedProblems
          : [],
        relationshipShift:
          parsed.chapterDigest?.relationshipShift ??
          input.brief.emotionTarget?.primaryEmotion,
        emotionalResidue:
          parsed.chapterDigest?.emotionalResidue ??
          rawExitAnchor.emotionalTone,
        foreshadowingTouchedIds: Array.isArray(
          parsed.chapterDigest?.foreshadowingTouchedIds,
        )
          ? parsed.chapterDigest.foreshadowingTouchedIds
          : rawFsUpdates
              .map((u) => u.foreshadowingId)
              .filter((id): id is string => Boolean(id)),
        tropeTags: Array.isArray(parsed.chapterDigest?.tropeTags)
          ? parsed.chapterDigest.tropeTags
          : [],
        openingPattern: parsed.chapterDigest?.openingPattern ?? "",
        endingHookType: parsed.chapterDigest?.endingHookType ?? "",
        tokenEstimate: parsed.chapterDigest?.tokenEstimate ?? 140,
      },
      exitAnchor: rawExitAnchor,
      newEntities: ((parsed.newEntities as Array<Record<string, unknown>> | undefined) ?? [])
        .filter((e) => Boolean(e && typeof e === "object"))
        .map((e, idx) => {
          const canonicalName =
            (e["canonicalName"] as string | undefined) ||
            (e["name"] as string | undefined) ||
            `新实体${idx + 1}`;
          const id =
            (e["id"] as string | undefined) ||
            `ent_${chNum}_${idx + 1}_${randomUUID().slice(0, 6)}`;
          const canonicalType = inferCanonicalEntityType(
            id,
            canonicalName,
            e["type"] as string | undefined,
          );
          return {
            id,
            canonicalName,
            type: canonicalType,
            tier: (e["tier"] as EntityRecord["tier"] | undefined) ?? "supporting",
            lifecycle: (e["lifecycle"] as EntityRecord["lifecycle"] | undefined) ?? "active",
            aliases: Array.isArray(e["aliases"]) ? (e["aliases"] as string[]) : [],
            homeRegionId: e["homeRegionId"] as string | undefined,
            firstSeenChapter: (e["firstSeenChapter"] as number | undefined) ?? chNum,
            lastSeenChapter: (e["lastSeenChapter"] as number | undefined) ?? chNum,
            briefCard: (e["briefCard"] as string | undefined) ?? canonicalName,
          };
        })
        .filter((e) => !isDisposablePaperArtifactName(e.id, e.canonicalName)),
      lifecycleUpdates: (Array.isArray(parsed.lifecycleUpdates)
        ? parsed.lifecycleUpdates
        : []
      )
        .map((lc: any) => {
          const entityId = String(lc?.entityId ?? "").trim();
          const rawLc = String(
            lc?.lifecycle ?? lc?.toLifecycle ?? lc?.newLifecycle ?? lc?.status ?? "",
          )
            .trim()
            .toLowerCase();
          const action = String(lc?.action ?? "").trim().toLowerCase();
          let lifecycle: EntityRecord["lifecycle"] | undefined;
          if (
            rawLc === "active" ||
            rawLc === "dormant" ||
            rawLc === "deceased" ||
            rawLc === "resolved"
          ) {
            lifecycle = rawLc;
          } else if (action === "activate" || action === "reactivate" || action === "active") {
            lifecycle = "active";
          } else if (action === "dormant" || action === "deactivate") {
            lifecycle = "dormant";
          } else if (action === "resolve" || action === "resolved") {
            lifecycle = "resolved";
          } else if (action === "deceased" || action === "die") {
            lifecycle = "deceased";
          }
          return entityId && lifecycle ? { entityId, lifecycle } : null;
        })
        .filter((lc): lc is { entityId: string; lifecycle: EntityRecord["lifecycle"] } => lc !== null),
      timelineEvents: (Array.isArray(parsed.timelineEvents)
        ? parsed.timelineEvents
        : []
      ).map((ev, idx) => ({
        id: ev.id ?? `ev_ch${chNum}_${idx + 1}`,
        chapter: chNum,
        storyTime: ev.storyTime ?? rawExitAnchor.storyTime,
        summary: ev.summary ?? "",
        participantIds: Array.isArray(ev.participantIds)
          ? ev.participantIds
          : [],
        locationId: ev.locationId,
        causalParentIds: Array.isArray(ev.causalParentIds)
          ? ev.causalParentIds
          : [],
        weight: ev.weight ?? 1,
        facetTargetKeys: Array.isArray(ev.facetTargetKeys)
          ? ev.facetTargetKeys
          : [],
      })),
      factTransitions: (Array.isArray(parsed.factTransitions)
        ? parsed.factTransitions
        : []
      ).map((ft) => ({
        ...ft,
        action: ft.action ?? "upsert_and_close_previous",
        predicate: normalizeCanonicalPredicate(ft.predicate, facetsByKey),
        evidenceQuote:
          ft.evidenceQuote && ft.evidenceQuote.trim().length > 0
            ? ft.evidenceQuote
            : input.draft.content.slice(0, 80),
      })),
      foreshadowingUpdates: rawFsUpdates,
      wikiNotes: Array.isArray(parsed.wikiNotes) ? parsed.wikiNotes : [],
      observedDeltas: Array.isArray(parsed.observedDeltas)
        ? (parsed.observedDeltas as ObservedStateDelta[])
        : undefined,
      detectedActionTags: Array.isArray(parsed.detectedActionTags)
        ? parsed.detectedActionTags
        : undefined,
      detectedMotifLabels: Array.isArray(parsed.detectedMotifLabels)
        ? parsed.detectedMotifLabels
        : undefined,
    };
  }

  // ==========================================================================
  // 8. Dreamer (跨卷离线整理与防通胀巡检 Agent)
  // ==========================================================================

  async runDreamer(input: {
    chapterRange: [number, number];
    invariantsSection: string;
    digests: ChapterDigestRecord[];
    events: TimelineEventRecord[];
    openForeshadowing: ForeshadowingRecord[];
    dormantAlerts: DormantForeshadowingAlert[];
    wikiPages: WikiPageRecord[];
    activeEntities: EntityRecord[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<DreamingProposal> {
    const parsed = await this.runIsolatedStructuredJson<Partial<DreamingProposal>>({
      role: "dreamer",
      baseSystemPrompt: [
        "你是超长篇小说离线睡眠整理引擎 (Dreamer)。执行：1.超长伏笔生命周期巡检 2.人物性格阶段定版与 Wiki 压实 3.旧舞台角色降级为 dormant（主动遗忘） 4.对账物品/关系 5.尺度与战力防通胀审计 (scaleInflationAlerts) 6.生成不可变 ArcSummary。只输出合法的 DreamingProposal JSON：",
        JSON.stringify(
          {
            chapterRange: input.chapterRange,
            dormantAlerts: input.dormantAlerts,
            abandonedForeshadowingIds: [],
            hintUpgrades: [],
            lifecycleChanges: [
              {
                entityId: "loc_or_char_xxx",
                fromLifecycle: "active",
                toLifecycle: "dormant",
                reason: "阶段退场原因",
              },
            ],
            reconciledFactTransitions: [
              {
                action: "upsert_and_close_previous",
                subjectId: "char_xxx",
                predicate: "exists_status",
                value: "状态总结",
                evidenceQuote: "跨章整理依据",
              },
            ],
            compactedWikiPages: [
              {
                entityId: "char_xxx",
                pageType: "character",
                contentMarkdown: "# 角色名\n压实后的核心档案（不超过300 tokens）",
                personalityPhases: [],
                tokenEstimate: 180,
                updatedAtChapter: input.chapterRange[1],
                contentHash: "dream",
              },
            ],
            scaleInflationAlerts: [
              {
                facetOrDimension: "属性或战力维度",
                observedTrend: "近期变化趋势观察",
                lateralTensionDirective: "下一阶段横向张力建议",
              },
            ],
            arcSummary: {
              arcId: input.digests[input.digests.length - 1]?.arcId ?? "arc_1_1",
              volumeNumber: input.digests[input.digests.length - 1]?.volumeNumber ?? 1,
              chapterRange: input.chapterRange,
              summary: "本幕剧情与情感弧线总结",
              milestoneEventIds: [],
              tokenEstimate: 250,
              createdAtChapter: input.chapterRange[1],
            },
          },
          null,
          2,
        ),
      ].join("\n"),
      systemSections: {
        invariants: input.invariantsSection,
      },
      userPrompt: JSON.stringify(
        {
          chapterRange: input.chapterRange,
          digests: input.digests,
          events: input.events,
          openForeshadowing: input.openForeshadowing,
          dormantAlerts: input.dormantAlerts,
          wikiPages: input.wikiPages,
          activeEntities: input.activeEntities,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const endCh = input.chapterRange[1];
    return {
      chapterRange: parsed.chapterRange ?? input.chapterRange,
      dormantAlerts: Array.isArray(parsed.dormantAlerts)
        ? parsed.dormantAlerts
        : input.dormantAlerts,
      abandonedForeshadowingIds: Array.isArray(parsed.abandonedForeshadowingIds)
        ? parsed.abandonedForeshadowingIds
        : [],
      hintUpgrades: Array.isArray(parsed.hintUpgrades)
        ? parsed.hintUpgrades
        : [],
      lifecycleChanges: (Array.isArray(parsed.lifecycleChanges)
        ? parsed.lifecycleChanges
        : []
      )
        .map((lc: any) => ({
          entityId: String(lc?.entityId ?? "").trim(),
          fromLifecycle: (lc?.fromLifecycle ?? lc?.oldStatus ?? "active") as EntityRecord["lifecycle"],
          toLifecycle: (lc?.toLifecycle ?? lc?.newStatus ?? "dormant") as EntityRecord["lifecycle"],
          reason: String(lc?.reason ?? "Dreaming 阶段整理降级"),
        }))
        .filter((lc) => Boolean(lc.entityId && lc.toLifecycle)),
      reconciledFactTransitions: (Array.isArray(parsed.reconciledFactTransitions)
        ? parsed.reconciledFactTransitions
        : []
      )
        .map((ft: any) => ({
          action: (ft?.action === "close_only"
            ? "close_only"
            : "upsert_and_close_previous") as "upsert_and_close_previous" | "close_only",
          subjectId: String(ft?.subjectId ?? "").trim(),
          predicate: String(ft?.predicate ?? ft?.factKey ?? "exists_status") as any,
          objectEntityId:
            typeof ft?.objectEntityId === "string" ? ft.objectEntityId : undefined,
          value: (ft?.value ?? ft?.toValue ?? "") as any,
          evidenceQuote: String(
            ft?.evidenceQuote ?? ft?.evidence ?? `Dreaming Ch.${endCh}`,
          ),
        }))
        .filter((ft) => Boolean(ft.subjectId && ft.predicate)),
      compactedWikiPages: (Array.isArray(parsed.compactedWikiPages)
        ? parsed.compactedWikiPages
        : []
      )
        .map((w: any) => ({
          entityId: String(w?.entityId ?? "").trim(),
          pageType:
            (w?.pageType as EntityRecord["type"] | undefined) ??
            inferCanonicalEntityType(String(w?.entityId ?? ""), String(w?.entityId ?? "")),
          contentMarkdown: String(w?.contentMarkdown ?? "").trim(),
          personalityPhases: Array.isArray(w?.personalityPhases)
            ? w.personalityPhases
            : [],
          tokenEstimate: Number(w?.tokenEstimate) || 150,
          updatedAtChapter: Number(w?.updatedAtChapter) || endCh,
          contentHash: String(w?.contentHash ?? "dream"),
        }))
        .filter((w) => Boolean(w.entityId && w.contentMarkdown)),
      scaleInflationAlerts: Array.isArray(parsed.scaleInflationAlerts)
        ? parsed.scaleInflationAlerts
        : [],
      arcSummary: parsed.arcSummary,
      volumeSummary: parsed.volumeSummary,
    };
  }
}
