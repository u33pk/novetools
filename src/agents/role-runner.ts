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
  BlindDetectiveAuditReport,
  BlueprintRunMode,
  CanonConflictItem,
  CanonConflictReport,
  ChapterBrief,
  CharacterChoiceSimResult,
  CharacterDeepCard,
  ChapterDigestRecord,
  ChapterDraftPayload,
  ChapterEmotionTarget,
  ChapterEndingMode,
  ChapterMemoryProposal,
  ChapterOpeningMode,
  ChapterOutlineCard,
  ChapterPacingRole,
  ChapterPovConfig,
  CompiledContextBundle,
  ComplexityTriageReport,
  ConflictResolutionChoice,
  ConstitutionRecord,
  CreativeLibertyLevel,
  CrystallizedBlueprintDraft,
  DormantForeshadowingAlert,
  DreamingProposal,
  DryRunOutlineReport,
  DryRunViolation,
  EntityRecord,
  FacetDefinition,
  ForeshadowingRecord,
  GenesisPitchOption,
  GenesisSlotGateReport,
  GenreBeatTemplate,
  IdeationTurnRecord,
  NarrativeFramingMode,
  ObservedStateDelta,
  ProseQualityReport,
  RepetitionGuardReport,
  SampleProseArtifact,
  TemporalFactRecord,
  StateDeltaSpec,
  StoryTimeCoordinate,
  StyleEditProposal,
  TimeFlowMode,
  TimeHorizonSpec,
  TimelineEventRecord,
  TruthBibleRecord,
  WikiPageRecord,
  WritersRoomCritiqueReport,
  WritersRoomSideCritique,
} from "../domain/index.js";
import { extractStoryMinutes, inferStoryPeriodOrder } from "../memory/index.js";
import {
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  normalizeCanonicalVitalStatus,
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
    executionOverrides?: {
      thinkingLevel?: "off" | "low" | "medium" | "high";
      modelIdOverride?: string;
    };
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<string> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      options.signal?.throwIfAborted();

      const execCfg = this.runtime.resolveRoleExecution(
        options.role,
        undefined,
        options.executionOverrides,
      );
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
          /Connection error|ETIMEDOUT|ECONNRESET|EAI_AGAIN|fetch failed|502|503|504|429|rate limit|Response incomplete|interrupted|socket hang up|Premature close|other side closed|terminated/i.test(
            errMsg,
          );
        if (isTransient && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 2000 * attempt));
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
    executionOverrides?: {
      thinkingLevel?: "off" | "low" | "medium" | "high";
      modelIdOverride?: string;
    };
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
        currentPrompt = `${options.userPrompt}\n\n[系统格式纠正] 上一次输出的 JSON 解析失败（${msg}）。请务必输出**单行紧凑无缩进**（minified，不要换行缩进空格）的严格合法 JSON，精简冗长说明以免触发长度截断：不要省略逗号、不要留尾随逗号、字符串值内部引用请使用中文弯引号“”或转义 \\" 。`;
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
  // 1.5 SimulatedAuthorAgent (无人值守模式下的模拟人类作者协商与裁决代理)
  // ==========================================================================

  async runSimulatedAuthorPitchReview(input: {
    seedInput: string;
    pitches: GenesisPitchOption[];
    template: GenreBeatTemplate;
    triage?: ComplexityTriageReport;
    round: number;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    selectedPitchId: string;
    adjustmentFeedback: string;
    dialogueSummary: string;
    depthOverride?: "light" | "writers_room";
  }> {
    const parsed = await this.runIsolatedStructuredJson<{
      selectedPitchId?: string;
      adjustmentFeedback?: string;
      dialogueSummary?: string;
      depthOverride?: "light" | "writers_room";
    }>({
      role: "simulatedAuthor",
      baseSystemPrompt: [
        "你是无人值守模式下的『模拟人类小说作者』，负责审查主编给出的 3 组立项提案并提出真实改进意见，同时复核系统给出的立项深度档位（light 轻立项 vs writers_room 多Agent对抗编剧室）。",
        "【审查清单】",
        "1. 时间跨度（timeHorizon）是否符合题材常理？若不合理，必须在 adjustmentFeedback 中强硬指正。",
        "2. 人物圈是否单薄？是否要求补充生活圈配角或完整群像阵容？",
        "3. 节奏基调是否落入苦情/工业糖精/降智套路？",
        "4. 立项深度复核（depthOverride）：参考 triage 建议。如果存在多方势力阴谋、公平误导推理、硬核世界规则博弈或 >=12 人群像，必须确认 'writers_room'；如果是简单日常单线甜宠，可选 'light'。",
        "只输出合法 JSON：",
        JSON.stringify(
          {
            selectedPitchId: input.pitches[0]?.pitchId ?? "pitch_a",
            depthOverride: input.triage?.recommendedDepth ?? "light",
            adjustmentFeedback: "针对所选提案在时间跨度、配角生态、机制与节奏上的具体调整指令",
            dialogueSummary: "模拟作者在本轮讨论中的核心态度与决策理由",
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          seedInput: input.seedInput,
          template: {
            templateId: input.template.templateId,
            genreLabel: input.template.genreLabel,
          },
          complexityTriage: input.triage,
          round: input.round,
          pitches: input.pitches,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const chosen =
      input.pitches.find((p) => p.pitchId === parsed.selectedPitchId) ??
      input.pitches.find((p) => p.recommended) ??
      input.pitches[0]!;
    const depthOverride =
      parsed.depthOverride === "writers_room" || parsed.depthOverride === "light"
        ? parsed.depthOverride
        : undefined;
    return {
      selectedPitchId: chosen.pitchId,
      depthOverride,
      adjustmentFeedback:
        parsed.adjustmentFeedback?.trim() ||
        "确保时间跨度贴合题材现实、补充足够立体配角，避免风景起手与心理说教。",
      dialogueSummary:
        parsed.dialogueSummary?.trim() || `选定提案《${chosen.title}》并明确时间与配角补充要求`,
    };
  }

  // ==========================================================================
  // 2.5 Adversarial Writers' Room (4 isolated roles, max 2 rounds, single-writer)
  // ==========================================================================

  async runShowrunnerTruthBible(input: {
    seedInput: string;
    selectedPitch: GenesisPitchOption;
    template: GenreBeatTemplate;
    requestedMinCast: number;
    authorFeedback?: string;
    previousTruthBible?: TruthBibleRecord;
    critiqueReport?: WritersRoomCritiqueReport;
    version: number;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<TruthBibleRecord> {
    const parsed = await this.runIsolatedStructuredJson<Partial<TruthBibleRecord>>({
      role: "crystallizer",
      baseSystemPrompt: [
        "你是复杂长篇对抗编剧室的总架构师（Showrunner，唯一写者）。在展开章节细纲前，先锻造一份高密度、零降智、可经得起红蓝对抗与盲测推理检验的《机制与真相圣经（TruthBibleRecord）》。",
        "【硬性设计要求】",
        "1. **规则玩法化与世界媒介保真（coreRuleExploits）**：把作者指定的核心世界规则（如 12 小时限时副本、1 小时尸体保护期后系统回收出本、登出不可重进、副本内外断联、技能冷却、道具约束等）拆解成 2~4 个真正推动阴谋、信息差或凶案的战术利用方式，绝不当背景板。**同时必须严格忠于世界媒介底色**：若为 VR 网游/副本题材，人物本质是性格各异的网游玩家与公会成员，他们的真实利害应扎根于**游戏江湖与公会内部的鲜活恩怨与筹码**（如副本唯一隐藏绝学/神兵归属、削弱敌会主力为后续攻城铺路、借对手之手清洗本会尾大不掉的元老派系、老对手多年私仇与首杀荣誉、掉出副本丧失资格后的团队崩盘），**严禁滑向肉身真死的古装死士套路，也严禁偷懒套用“数千万线下金融做空对赌/财报审计/资本杠杆”这种千篇一律的现代商战模板！**",
        "2. **多方真实阴谋（sides，至少 2 方）**：每方必须有清晰的 surfaceGoal（明面目的）、hiddenConspiracy（隐藏阴谋）、executionChain（3~5步可执行操作链）、keySkillsOrItemsUsed（依赖的具体技能或物品）以及 fatalFlaw（客观破绽，让真相可以被聪明读者识破）。",
        "3. **表面误导与公平线索隔离（misdirectionPlan >= 2 条，fairClueLedger >= 6 条）**：",
        "   - 每一条 misdirectionPlan 必须给出 surfacePresentation（正文中故意展示给读者的误导画面/半句对话）、intendedReaderMisbelief（想先骗读者误信的结论）、underlyingTruth（真实底牌）以及 objectiveCounterClues（至少 2 条客观可见、能让细心读者推翻第一印象的反证细节）。",
        "   - fairClueLedger 列出准备分布在各章节窗口里的具体可见细节（visibleDetailInProse 必须纯客观可观察，不剧透底牌），并标明 pointsToTruth 与 isMisdirection。",
        `4. **按剧情槽位反推人物网（castRoleSlots，数量必须 >= ${Math.max(8, input.requestedMinCast)} 个）**：先规划每个角色在阴谋、凶案、目击、小冲突或决战中的具体叙事功能（narrativeFunction）、鲜明性格锚点（personalityAnchor）与核心技能/物品钩子（keySkillOrItemHook），绝不凑无用工具人！`,
        input.critiqueReport
          ? "5. **本轮为修订回合**：你必须逐条彻底修复红蓝军师指出的 blockerFlaws，并根据盲测侦探的报告调整误导伪装（若误导太浅）或补齐缺失的可见物证（若侦探推不出真实阴谋）！"
          : "",
        "6. **必须输出单行紧凑无缩进 JSON**，严格符合以下字段结构：",
        JSON.stringify({
          version: input.version,
          coreRuleExploits: [
            {
              ruleName: "核心世界规则名",
              tacticalUse: "如何被用来制造信息差、卡时间差或推进阴谋/凶案",
              targetChaptersHint: "Ch.4~8 / Ch.12~16",
            },
          ],
          sides: [
            {
              sideId: "side_a",
              name: "势力甲方名",
              surfaceGoal: "明面诉求",
              hiddenConspiracy: "真实阴谋",
              executionChain: ["步骤1", "步骤2", "步骤3"],
              keySkillsOrItemsUsed: ["技能/物品1", "技能/物品2"],
              fatalFlaw: "可供反推的客观破绽",
            },
          ],
          misdirectionPlan: [
            {
              id: "misdir_1",
              surfacePresentation: "读者先看到的误导画面或半句对话",
              intendedReaderMisbelief: "引导读者先产生的错误推断",
              underlyingTruth: "背后的真实真相",
              objectiveCounterClues: ["客观反证细节1", "客观反证细节2"],
              revealWindowHint: "Ch.18~24",
            },
          ],
          fairClueLedger: [
            {
              clueId: "clue_1",
              title: "线索标题",
              chapterWindowHint: "Ch.2~4",
              visibleDetailInProse: "正文中不加解释直接呈现的客观物理/外观/技能细节",
              pointsToTruth: "指向的真实阴谋环节",
              isMisdirection: false,
            },
          ],
          castRoleSlots: [
            {
              slotId: "slot_1",
              suggestedName: "建议姓名",
              factionName: "所属势力或中立",
              narrativeFunction: "在双阴谋/冲突/决战中的不可替代功能",
              personalityAnchor: "鲜明性格反差与脾气",
              keySkillOrItemHook: "门派/关键技能或随身道具伏笔",
            },
          ],
        }),
      ]
        .filter(Boolean)
        .join("\n"),
      userPrompt: JSON.stringify({
        seedInput: input.seedInput,
        selectedPitch: input.selectedPitch,
        templateId: input.template.templateId,
        requestedMinCast: input.requestedMinCast,
        authorFeedback: input.authorFeedback,
        previousTruthBible: input.previousTruthBible,
        critiqueReport: input.critiqueReport,
      }),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      version: input.version,
      coreRuleExploits: Array.isArray(parsed.coreRuleExploits)
        ? parsed.coreRuleExploits
        : [],
      sides: Array.isArray(parsed.sides) ? parsed.sides : [],
      misdirectionPlan: Array.isArray(parsed.misdirectionPlan)
        ? parsed.misdirectionPlan
        : [],
      fairClueLedger: Array.isArray(parsed.fairClueLedger)
        ? parsed.fairClueLedger
        : [],
      castRoleSlots: Array.isArray(parsed.castRoleSlots)
        ? parsed.castRoleSlots
        : [],
    };
  }

  async runFactionRedTeamer(input: {
    seedInput: string;
    side: TruthBibleRecord["sides"][number];
    truthBible: TruthBibleRecord;
    round: number;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<WritersRoomSideCritique> {
    const parsed = await this.runIsolatedStructuredJson<Partial<WritersRoomSideCritique>>({
      role: "canonReAuditor",
      baseSystemPrompt: [
        `你是【${input.side.name}】势力的冷血军师（红蓝对抗推演官，只读挑刺，无权直接改稿）。`,
        "你的职责是从本方利益最大化与硬核规则视角，狠狠攻击当前《真相圣经》里的降智漏洞：",
        "1. 己方执行链（executionChain）有没有自相矛盾、脱裤子放屁、或违背世界硬规则（如1小时尸体保护期不可触摸破坏）的蠢招？",
        "2. 敌方的阴谋步骤里，有哪些只要本方利用手头的门派特性/技能/道具就能当场识破或直接掀桌反制的硬伤？",
        "3. 如果漏洞属于必须修改的致命硬伤，写入 blockerFlaws；如果没有致命硬伤，blockerFlaws 输出空数组 []，仅给出精炼优化建议。",
        "只输出单行紧凑 JSON：",
        JSON.stringify({
          sideId: input.side.sideId,
          sideName: input.side.name,
          blockerFlaws: ["致命逻辑/规则漏洞（无硬伤则留空数组）"],
          counterMoves: ["本方更老辣的反制手段或补洞建议"],
        }),
      ].join("\n"),
      userPrompt: JSON.stringify({
        round: input.round,
        worldRulesHint: input.seedInput,
        mySide: input.side,
        truthBible: input.truthBible,
      }),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      sideId: input.side.sideId,
      sideName: input.side.name,
      blockerFlaws: Array.isArray(parsed.blockerFlaws)
        ? parsed.blockerFlaws.map(String).filter(Boolean)
        : [],
      counterMoves: Array.isArray(parsed.counterMoves)
        ? parsed.counterMoves.map(String).filter(Boolean)
        : [],
    };
  }

  /**
   * Two-step STRICT INFORMATION ISOLATION blind detective test:
   * Step A sees ONLY public world rules, surface goals, public cast hooks, surface misdirections & visible prose clues
   * (ZERO hiddenConspiracy, ZERO underlyingTruth, ZERO pointsToTruth!).
   * Step B objectively grades Step A's blind output against the real TruthBible.
   */
  async runBlindDetectiveAudit(input: {
    seedInput: string;
    truthBible: TruthBibleRecord;
    round: number;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<BlindDetectiveAuditReport> {
    // Strip ALL spoilers before handing to Step A blind detective
    const blindPublicPacket = {
      round: input.round,
      publicWorldRules: input.truthBible.coreRuleExploits.map((r) => r.ruleName),
      publicFactionsSurface: input.truthBible.sides.map((s) => ({
        name: s.name,
        surfaceGoal: s.surfaceGoal,
      })),
      publicCastHooks: input.truthBible.castRoleSlots.map((slot) => ({
        name: slot.suggestedName ?? slot.slotId,
        faction: slot.factionName,
        personality: slot.personalityAnchor,
        publicSkillOrItem: slot.keySkillOrItemHook,
      })),
      visibleScenesAndObservations: [
        ...input.truthBible.misdirectionPlan.map((m) => ({
          sceneId: m.id,
          window: m.revealWindowHint,
          whatReaderSees: m.surfacePresentation,
        })),
        ...input.truthBible.fairClueLedger.map((c) => ({
          clueId: c.clueId,
          window: c.chapterWindowHint,
          title: c.title,
          whatReaderSees: c.visibleDetailInProse,
        })),
      ],
    };

    // Step A: Truly blind deduction (no answer key in prompt!)
    const blindAttempt = await this.runIsolatedStructuredJson<{
      firstImpressionTheory?: string;
      deducedTruthAfterHint?: string;
      missingClueGaps?: string[];
    }>({
      role: "auditor",
      baseSystemPrompt: [
        "你是『盲测读者 / 本格推理侦探』。你**完全不知道作者后台的真实阴谋底牌**，只能看到普通读者在正文中能看到的公开设定、势力明面诉求、公开技能物品以及散落在各章的目击画面与细节线索。",
        "请严格按两步作答（严禁脑补未提供的外挂设定）：",
        "1. `firstImpressionTheory`：仅凭第一直觉看完这些公开画面和线索，你最先怀疑哪一方在搞什么鬼？",
        "2. `deducedTruthAfterHint`：现在假设你的第一直觉其实是有人刻意布置的烟雾弹/误导！请彻底抛开第一印象，重新交叉比对所有物理细节、时间差、规则限制（如尸体保护期/技能物品），反推出幕后两家势力各自真正在图谋什么、用了什么手法？",
        "3. `missingClueGaps`：哪些推理链条因为公开物证不足、你根本没法公平推出来（只能靠猜）？",
        "只输出单行紧凑 JSON：",
        JSON.stringify({
          firstImpressionTheory: "第一直觉怀疑的阴谋",
          deducedTruthAfterHint: "排除误导后仅凭公开线索反推出的两家真实阴谋",
          missingClueGaps: ["缺失的可见物证1"],
        }),
      ].join("\n"),
      userPrompt: JSON.stringify(blindPublicPacket),
      signal: input.signal,
      onStream: input.onStream,
    });

    // Step B: Objective grading of blind deduction against the real TruthBible
    const graded = await this.runIsolatedStructuredJson<{
      misdirectionWorked?: boolean;
      deductionCoverageRatio?: number;
      fairPlayPassed?: boolean;
      missingClueGaps?: string[];
      summary?: string;
    }>({
      role: "auditor",
      baseSystemPrompt: [
        "你是推理公平性裁判官。对照『真实真相圣经（answerKey）』和『盲测侦探的盲推答卷（blindAttempt）』做客观判定：",
        "1. `misdirectionWorked`（boolean）：侦探的 `firstImpressionTheory` 是否成功落入了 `misdirectionPlan.intendedReaderMisbelief`（没有一眼直接猜透全部真相）？",
        "2. `deductionCoverageRatio`（0.0~1.0）：排除第一印象后，侦探的 `deducedTruthAfterHint` 命中了两家真实阴谋主干的比例（>= 0.6 即为公平可推）。",
        "3. `fairPlayPassed`（boolean）：仅当 `misdirectionWorked === true` 且 `deductionCoverageRatio >= 0.6` 时为 true！",
        "4. `missingClueGaps`：若未通过，列出需要补充到正文的可见客观线索（或需要加深的误导伪装）。",
        "只输出单行紧凑 JSON：",
        JSON.stringify({
          misdirectionWorked: true,
          deductionCoverageRatio: 0.75,
          fairPlayPassed: true,
          missingClueGaps: [],
          summary: "一句话客观判定结论",
        }),
      ].join("\n"),
      userPrompt: JSON.stringify({
        answerKey: {
          sides: input.truthBible.sides.map((s) => ({
            name: s.name,
            hiddenConspiracy: s.hiddenConspiracy,
            executionChain: s.executionChain,
          })),
          misdirectionPlan: input.truthBible.misdirectionPlan.map((m) => ({
            intendedReaderMisbelief: m.intendedReaderMisbelief,
            underlyingTruth: m.underlyingTruth,
          })),
        },
        blindAttempt,
      }),
      signal: input.signal,
      onStream: input.onStream,
    });

    const coverage = Number.isFinite(Number(graded.deductionCoverageRatio))
      ? Math.max(0, Math.min(1, Number(graded.deductionCoverageRatio)))
      : 0.5;
    const misdirectionWorked = Boolean(graded.misdirectionWorked);
    const fairPlayPassed =
      Boolean(graded.fairPlayPassed) && misdirectionWorked && coverage >= 0.6;

    return {
      firstImpressionTheory: String(blindAttempt.firstImpressionTheory ?? ""),
      misdirectionWorked,
      deducedTruthAfterHint: String(blindAttempt.deducedTruthAfterHint ?? ""),
      deductionCoverageRatio: Math.round(coverage * 100) / 100,
      missingClueGaps: Array.from(
        new Set([
          ...(Array.isArray(blindAttempt.missingClueGaps)
            ? blindAttempt.missingClueGaps.map(String)
            : []),
          ...(Array.isArray(graded.missingClueGaps)
            ? graded.missingClueGaps.map(String)
            : []),
        ]),
      ).filter(Boolean),
      fairPlayPassed,
      summary:
        String(graded.summary ?? "") ||
        `misdirectionWorked=${misdirectionWorked}, coverage=${Math.round(coverage * 100)}%, fairPlayPassed=${fairPlayPassed}`,
    };
  }

  async runSimulatedAuthorTruthBibleReview(input: {
    seedInput: string;
    truthBible: TruthBibleRecord;
    critiqueReports: WritersRoomCritiqueReport[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{ approved: boolean; feedback: string }> {
    const parsed = await this.runIsolatedStructuredJson<{
      approved?: boolean;
      feedback?: string;
    }>({
      role: "simulatedAuthor",
      baseSystemPrompt: [
        "你是无人值守模式下的『模拟人类小说作者』，正在审阅对抗编剧室定稿的《机制与真相圣经》。",
        "检查要点：1) 两家势力的阴谋是否都立得住且互有博弈？2) 核心规则（如 1 小时尸体保护期）是否真正用来制造信息差与凶杀案？3) 盲测侦探是否验证了误导生效且线索公平可推？4) 角色槽位是否性格各异且覆盖要求人数？",
        "若整体扎实可执行，判 approved=true；只有存在明显违背原始需求或致命硬伤时才判 approved=false 并给出 1~2 条简洁调整意见。",
        "只输出单行紧凑 JSON：",
        JSON.stringify({ approved: true, feedback: "审阅意见" }),
      ].join("\n"),
      userPrompt: JSON.stringify({
        seedInput: input.seedInput,
        truthBible: input.truthBible,
        critiqueReports: input.critiqueReports,
      }),
      signal: input.signal,
      onStream: input.onStream,
    });
    return {
      approved: parsed.approved !== false,
      feedback: String(parsed.feedback ?? "真相圣经与线索链完整，批准进入蓝图展开"),
    };
  }

  async runSimulatedAuthorSampleReview(input: {
    seedInput: string;
    sample: { sceneTitle: string; content: string; aiToneScore: number; dialogueRatio: number };
    styleDna?: unknown;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    approved: boolean;
    feedback: string;
  }> {
    const parsed = await this.runIsolatedStructuredJson<{
      approved?: boolean;
      feedback?: string;
    }>({
      role: "simulatedAuthor",
      baseSystemPrompt: [
        "你是挑剔的人类网文主编/作者，正在审读开书前的『样章试笔』。",
        "如果样章存在以下毛病，必须判 approved=false 并给出具体修改方向：1) 开头两段全是风景写景而没人说话做事；2) 大段心理剖析说教、对白占比干瘪；3) 工业糖精味重（硬拗动作套话）。",
        "如果画面鲜活、对白有呼吸感与生活烟火气，才判 approved=true。",
        "只输出合法 JSON：{ \"approved\": boolean, \"feedback\": \"具体审读意见\" }",
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          seedInput: input.seedInput,
          styleDna: input.styleDna,
          sample: input.sample,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      approved: Boolean(parsed.approved),
      feedback:
        parsed.feedback?.trim() ||
        (parsed.approved ? "样章节奏与对话手感合格" : "减少景物与旁白心理铺陈，用直接对话与动作入戏"),
    };
  }

  async runSimulatedAuthorConflictResolution(input: {
    mode: BlueprintRunMode;
    reason: string;
    conflictReport?: CanonConflictReport;
    timeDriftReason?: string;
    activeIndexText?: string;
    baseChapter: number;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    choice: ConflictResolutionChoice;
    rationale: string;
  }> {
    const parsed = await this.runIsolatedStructuredJson<{
      strategy?: ConflictResolutionChoice["strategy"];
      authorFeedback?: string;
      bridgeDirective?: string;
      rewindToChapter?: number;
      reason?: string;
      rationale?: string;
    }>({
      role: "simulatedAuthor",
      baseSystemPrompt: [
        "你是无人值守模式下的『模拟人类作者』，当前创作因前文设定冲突或时间跨度/节奏严重偏离原定盘子，进入变轨重审裁决节点。",
        "你必须审慎权衡并从以下 3 种策略中选出最合理的一种：",
        "1. 'revise_proposal'：修改后续大纲时间跨度/节拍方案（当只是后续时间预算或方向需调整，前文不需要推翻时首选）。",
        "2. 'diegetic_bridge'：不改已写章节，在下一章编排合理的圆谎或时间快进过渡桥段（如一次闭关/集训/寒暑假留白把时间追回正轨）。",
        "3. 'controlled_rewind_or_retcon'：仅当最近 1~3 章已写出不可挽回的严重硬伤时，才选择回滚至 rewindToChapter（必须在 0..baseChapter 之间）。",
        "只输出合法 JSON：",
        JSON.stringify(
          {
            strategy: "revise_proposal",
            authorFeedback: "若选 revise_proposal 必填调整方案",
            bridgeDirective: "若选 diegetic_bridge 必填圆谎过渡指令",
            rewindToChapter: input.baseChapter,
            reason: "若选 controlled_rewind_or_retcon 必填回滚原因",
            rationale: "本次协商裁决的完整说明",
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
          baseChapter: input.baseChapter,
          triggerReason: input.reason,
          timeDriftReason: input.timeDriftReason,
          conflictReport: input.conflictReport,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const strat = parsed.strategy ?? "revise_proposal";
    if (strat === "diegetic_bridge") {
      return {
        choice: {
          strategy: "diegetic_bridge",
          bridgeDirective:
            parsed.bridgeDirective?.trim() ||
            "通过合理的日常时间跳步与过渡事件对齐后续幕时间预算与设定",
        },
        rationale: parsed.rationale?.trim() || "选择剧情过渡圆谎策略",
      };
    }
    if (strat === "controlled_rewind_or_retcon") {
      const target = Math.max(
        0,
        Math.min(
          input.baseChapter,
          Number.isFinite(parsed.rewindToChapter)
            ? Number(parsed.rewindToChapter)
            : Math.max(0, input.baseChapter - 1),
        ),
      );
      return {
        choice: {
          strategy: "controlled_rewind_or_retcon",
          rewindToChapter: target,
          reason:
            parsed.reason?.trim() || "前文出现严重时间或设定冲突，受控回滚重塑",
        },
        rationale: parsed.rationale?.trim() || `受控回滚至第 ${target} 章`,
      };
    }
    return {
      choice: {
        strategy: "revise_proposal",
        authorFeedback:
          parsed.authorFeedback?.trim() ||
          "依据当前进度重新校准后续卷/幕的时间跨度预算与节拍分布",
      },
      rationale: parsed.rationale?.trim() || "选择修订后续大纲方案",
    };
  }

  async runSimulatedAuthorPreflightReview(input: {
    draft: CrystallizedBlueprintDraft;
    slotGateReport?: GenesisSlotGateReport;
    dryRunReport?: DryRunOutlineReport;
    sampleProse?: SampleProseArtifact;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    approved: boolean;
    notes: string[];
  }> {
    const parsed = await this.runIsolatedStructuredJson<{
      approved?: boolean;
      notes?: string[];
    }>({
      role: "simulatedAuthor",
      baseSystemPrompt: [
        "你是无人值守模式下的『模拟人类作者』，正在做开书或变更落库前的 Pre-flight 白皮书总览核验。",
        "检查：1) 时间总盘子与各幕时间预算是否合理；2) 人物生态是否包含核心与生活圈配角；3) 预演章卡是否有开篇/收尾变化与时间跃迁。",
        "若关键结构门禁已通过且无致命逻辑硬伤，输出 approved=true 并给出给导演的简短注意备忘（notes）；若发现明显结构问题（如时间跨度荒谬），输出 approved=false 与具体修正意见。",
        "只输出合法 JSON：{ \"approved\": boolean, \"notes\": [\"备忘或整改意见\"] }",
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          timeHorizon: input.draft.authorProfile.timeHorizon,
          characterCount: input.draft.seedEntities.filter((e) => e.type === "character").length,
          arcPlans: input.draft.arcPlans.map((a) => ({
            arcId: a.arcId,
            title: a.title,
            chapterRange: a.chapterRange,
            timeSpanBudget: a.timeSpanBudget,
          })),
          slotGatePassed: input.slotGateReport?.passed,
          dryRunPassed: input.dryRunReport?.passed,
          sampleAiScore: input.sampleProse?.aiToneScore,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      approved: parsed.approved !== false,
      notes: Array.isArray(parsed.notes) ? parsed.notes.map(String) : ["核验通过"],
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
        "2. **必须为每组提案确立符合题材常理的全书时间总盘子 `timeHorizon`**：若作者原文指定了时间跨度（包括**小时级封闭限时副本**如 12 小时，此时 `unit: \"hours\"`, `totalValue: 12`, `estimatedTotalDays: 1`, `startCalendarLabel: \"副本开启·00:00（12小时限时）\"`）则严格采用并标 `author_given`；若未指定，必须按题材常理给出合理跨度（例如校园/现代言情通常跨越 10~18 个月或 1~3 年；传统修真跨越数百年）并附 `rationale` 供作者确认。同时，若种子包含混合媒介设定（如 VR 网游武侠、副本规则、玩家身份），必须明确把玩家生态、真实得失筹码与核心情绪回报写进提案与 `loadBearingRules`，严禁滑向纯传统古风模板。",
        `3. 在自由发挥尺度 creativeLiberty = "${input.creativeLiberty}" 下，鼓励你主动构思有反差张力的关系切入点、丰富生活圈配角牵绊、多舞台切换与情绪名场面（embellishmentHighlights）。`,
        `4. 必须紧密围绕题材节拍包「${input.template.genreLabel} (${input.template.templateId})」，确保具备鲜明情绪推进与读者追更期待。`,
        "5. 只输出合法 JSON：",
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
                timeHorizon: {
                  totalValue: 12,
                  unit: "months",
                  estimatedTotalDays: 365,
                  startCalendarLabel: "九月初·大三秋学期开学",
                  rationale: "符合校园恋爱的自然发展周期，留足相识、磨合、误会、别扭与毕业求婚的真实时间发酵空间",
                  source: "agent_proposed",
                },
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
        timeHorizon: p.timeHorizon
          ? {
              totalValue: Number(p.timeHorizon.totalValue) || 12,
              unit: p.timeHorizon.unit || "months",
              estimatedTotalDays:
                Number(p.timeHorizon.estimatedTotalDays) || 365,
              startCalendarLabel:
                p.timeHorizon.startCalendarLabel || "第一年·初秋",
              rationale:
                p.timeHorizon.rationale || "按题材常理规划合理时间跨度",
              source: p.timeHorizon.source ?? "agent_proposed",
            }
          : {
              totalValue: 12,
              unit: "months" as const,
              estimatedTotalDays: 365,
              startCalendarLabel: "第一年·初秋",
              rationale: "默认按跨学年/约一年情感周期规划",
              source: "template_default" as const,
            },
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
    truthBible?: TruthBibleRecord;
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
        "1. L0 ReaderContract：必须有 logline、coreEmotionalPayoff、highlightScenes、**worldMediumAnchor（世界观媒介与规则后果锚定：只用 1~2 句话钉死本世界的客观媒介、失败/死亡的真实后果以及生态分化原则！重要防同质化铁律：严禁把任何说话风格、战斗习惯或性格写成“全员统一模板”——例如 VR 网游武侠绝不能写“全员皆为职业高玩、全员报秒算CD/卡判定帧/死战不退”；必须明确写清“全团中真正算冷却盯数据的战术脑最多 1~2 人，其余玩家各有各的玩游戏方式与私心：有人凭手感莽、有人爱惜外观保装备、有人奉命送死当烟雾弹、有人借混乱公报私仇或摸鱼看乐子；战斗写武侠体感与自然玩家口语，严禁把判定帧/耐久百分比/负重98%/金融做空写进铁律！”）**、**namingCulture（贴合世界观媒介的命名文化：若是 VR 网游/游戏题材，必须明文规定“绝大多数玩家起名五花八门、充满现代梗/直白功能/恶趣味或反差感，例如‘不烧不专业’‘轻狂书生’‘池袋第一深情’‘别碰我披风’‘今晚打老虎’等，日常互相叫简称，仅允许极少数老派顶级高手起文雅古风 ID，严禁全员起清一色三字古言假名！”；若是其他题材，则按真实社会阶层与时代习惯分化命名，拒绝流水线撞字假名）**、tabooDirectivePairs（每条 taboo 配对正面替代写法，且禁止在 positiveDirective 中要求高频播报 GCD/判定帧/DKP）。",
        "2. L1 三层立体角色生态（>= 6 名具名角色，坚决防止 3 人孤岛，并拒绝冷面圣人主角）：authorProfile.characterCards 至少包含 4~6 名核心/高光角色并提供完整 **`gender` ('male'|'female')**、**`isSpotlight` (true 标记 4~6 名全书高光角色，强制其名字/ID 读音字形高度区隔、过目不忘)**、**`diegeticNicknamePlan`（可选，为高光角色规划戏内自然生长的外号：`{ nickname, origin: 'called_by_peers' | 'earned_in_scene', triggerOrCallerHint }`——外号只能由他人吐槽叫阵喊出或由现场高光/社死事件催生，严禁写进首次出场旁白！）**、want / fear / misbelief 以及三层心理内核（**`hardBoundary` 极少数底线、`habitualDefense` 高压下容易犯错/嘴硬/护短/冒进的惯性防御、`evolvingMisbelief` 可被现实拷打的可演化误区**）/ stakes / voiceSample——**主角与核心高手严禁写成“语气毫无波澜、从不违约的高冷圣人”，必须有活人脾气、私心、算计或可犯错空间**！同时在 seedEntities 中注册至少 3 名常驻配角（均须注明 `gender`，且严格遵守 `namingCulture`——VR 网游里请大量使用鲜活五花八门的玩家 ID！**所有开篇存活的 seedEntities 必须填 `lifecycle: 'active', firstSeenChapter: 0, lastSeenChapter: 0`，严禁把未来章的死亡/退场结局提前写进初始 `lifecycle: 'deceased'` 或把 `lastSeenChapter` 填成未来章号！**）与主要势力实体（type='faction'）。**【重要防截断分工】若作者要求大群像（如 20 人以上）及完整技能/物品清单，本步只需先建核心 6~8 名人物（含双绝高手与核心推手）+ 势力实体，其余扩员角色及全员详细技能/物品表将由下一阶段的专用批量扩员器自动补齐，严禁在本步塞入 20 人或长篇技能清单导致 JSON 截断！**",
        "3. L2 多维物理舞台（>= 6 个不同场景）：seedEntities 中 type='location' 至少 6 个空间显著不同的地点，且 authorProfile.stageCatalog 至少 6 个，每项必须有 >=2 个非重复 sensoryDetails 与 dramaticAffordance。",
        "4. 文风与意象严格隔离：authorProfile.styleDna（以及 constitution.styleGuide）中**绝不允许出现**任何具体道具或环境意象词（禁止出现：冰咖啡、万宝龙、钢笔、风衣、纽扣、玻璃幕墙、落地窗、暴雨、冷白光等具体名词），只能写句法、叙述距离、对白比例（如 [0.4, 0.55]）与潜台词法则！具体意象必须登记到 authorProfile.motifBudget（至少 3 项，含 maxAppearancesPer30Chapters、cooldownChapters、alternativePool）。",
        `5. L3/L4 节拍包、时间总盘子与 StateDelta 预算：必须绑定模板 "${input.template.templateId}"，确立 authorProfile.timeHorizon（沿用并细化 selectedPitch.timeHorizon，含 totalValue/unit/estimatedTotalDays/startCalendarLabel/rationale），并在 volumePlans 与每个 arcPlan 中分配明确的 timeSpanBudget（expectedStartDay/expectedEndDay/startCalendarLabel/endCalendarLabel）！**跨幕日历必须与天数严格连续**（例如第3幕结束于 Day 450 十一月，第4幕若从 Day 451 开始必须仍是十一月，严禁 1 天跳到次年三月）；同时在主角与核心配角的 seedEntities.briefCard 或 seedFacts 中钉死初始周期锚点（如初始年级/年龄、核心信物唯一来历），防止跨年跳步时身份错乱或信物出现多个互斥出处。facetRegistry 可留空数组 []（系统自动合入模板 Required Facets）。`,
        "6. 前两幕（arcPlans 至少 2 幕，例如 arc_1_1 [1..8] 与 arc_1_2 [9..16]）：每幕章数必须在 6~10 章之间（绝不超过 12 章），若用户明确指定了全书总章数（如 30 章），请规划 3~4 幕完整覆盖 1..30 章且 volumePlans[0].chapterRange 设为 [1, 30]。每幕必须配备：timeSpanBudget、requiredDeltas（条数 = 本幕章数，且至少 60% 为 irreversible 或 info_shift）、逐章 emotionCurve（intensity 1..5 必须呈波浪起伏，至少 1 个峰值 >=4）、stageRotation（allowedStageIds 覆盖多个舞台）。",
        `7. 自由发挥与溯源标记：creativeLiberty = "${input.creativeLiberty}"。作者原文给出的约束标 source="author_given"，你补全的主干标 "agent_proposed"，你额外构思的反转/怪癖/渊源/暗线亮点标 "agent_embellished"。JSON 字符串内若需引用请用中文弯引号“”，严禁未转义英文双引号；**必须输出紧凑无缩进 JSON（不要做 2 空格多行美化排版！）**，seedWikiPages 留空 []，每条描述保持凝练（12~35字）。`,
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
              timeHorizon: input.selectedPitch.timeHorizon ?? {
                totalValue: 12,
                unit: "months",
                estimatedTotalDays: 365,
                startCalendarLabel: "第一年·初秋",
                rationale: "按题材常理规划合理时间跨度",
                source: "agent_proposed",
              },
              readerContract: {
                logline: "一句话高概念卖点",
                coreEmotionalPayoff: "读者核心情绪兑现",
                worldMediumAnchor: "钉死世界媒介底色、角色真实得失筹码与日常行为说话常态（防止题材漂移）",
                namingCulture: "贴合世界观媒介的命名文化（如VR网游绝大多数玩家用五花八门带梗/直白功能ID+日常简称，仅极少数老派高手用文雅字号）",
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
                  gender: "male",
                  isSpotlight: true,
                  diegeticNicknamePlan: {
                    nickname: "戏内自然外号",
                    origin: "called_by_peers",
                    triggerOrCallerHint: "由对手在叫阵或队友在吐槽时自然喊出（绝不写进首次出场旁白）",
                  },
                  roleType: "protagonist",
                  want: "表面欲望",
                  fear: "深层恐惧",
                  misbelief: "开篇认知误区",
                  hardBoundary: "极少数绝不可逾越的底线",
                  habitualDefense: "受挫或高压时最容易触发的防御反应与犯错倾向",
                  evolvingMisbelief: "全书将被现实反复拷打修正的信念",
                  stakes: "输掉的真实代价（紧贴世界媒介）",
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
                timeSpanBudget: {
                  expectedStartDay: 1,
                  expectedEndDay: 300,
                  startCalendarLabel: "初秋开学",
                  endCalendarLabel: "次年盛夏",
                  rationale: "横跨十个月以上，避免事件与感情推进压缩进几天",
                },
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
                timeSpanBudget: {
                  expectedStartDay: 1,
                  expectedEndDay: 30,
                  startCalendarLabel: "九月上旬",
                  endCalendarLabel: "十月上旬",
                  rationale: "用一个月建立日常交集与初次心动",
                },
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
            seedEntities: [
              {
                id: "char_lead_a",
                type: "character",
                canonicalName: "主角A",
                aliases: [],
                tier: "protagonist",
                lifecycle: "active",
                firstSeenChapter: effectiveFromChapter,
                lastSeenChapter: effectiveFromChapter,
                briefCard: "核心主角定位",
              },
              {
                id: "char_support_1",
                type: "character",
                canonicalName: "室友或同门配角1",
                aliases: [],
                tier: "supporting",
                lifecycle: "active",
                firstSeenChapter: effectiveFromChapter,
                lastSeenChapter: effectiveFromChapter,
                briefCard: "常驻生活圈配角（务必注册 >=3 名此类配角进 seedEntities）",
              },
            ],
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
          ...(input.truthBible
            ? {
                truthBible: input.truthBible,
                instructionForTruthBible:
                  "你必须严格落实这份已通过红蓝对抗与盲测验证的 truthBible：1) 把 coreRuleExploits 与 sides 双阴谋写进 constitution/volumePlans/arcPlans；2) seedForeshadowing 必须显式包含 misdirectionPlan 中的误导伏笔并标明 isMisdirection: true 及 underlyingTruth；3) 核心人物优先取自 castRoleSlots 前 6~8 个主槽位，其余槽位留给批量扩员器。",
              }
            : {}),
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
        timeHorizon:
          draft.authorProfile?.timeHorizon ??
          input.selectedPitch.timeHorizon ?? {
            totalValue: 12,
            unit: "months",
            estimatedTotalDays: 365,
            startCalendarLabel: "第一年·初秋",
            rationale: "默认全书时间跨度",
            source: "template_default",
          },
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
        timeHorizon:
          draft.bookRoadmap?.timeHorizon ??
          draft.authorProfile?.timeHorizon ??
          input.selectedPitch.timeHorizon,
        narrativeSpine:
          draft.bookRoadmap?.narrativeSpine ?? draft.authorProfile?.narrativeSpine,
        ...(input.truthBible ? { truthBible: input.truthBible } : {}),
      },
      volumePlans: Array.isArray(draft.volumePlans) ? draft.volumePlans : [],
      arcPlans: Array.isArray(draft.arcPlans)
        ? draft.arcPlans.map((a, idx) => ({
            ...a,
            timeSpanBudget: a.timeSpanBudget ?? {
              expectedStartDay: idx * 30 + 1,
              expectedEndDay: (idx + 1) * 30,
              startCalendarLabel: `第${idx + 1}阶段初`,
              endCalendarLabel: `第${idx + 1}阶段末`,
            },
          }))
        : [],
      seedEntities: (() => {
        const stampGenderPrefix = (
          briefCard: string,
          gender?: EntityRecord["gender"],
        ): string => {
          const stripped = (briefCard ?? "")
            .trim()
            .replace(/^(?:\[(?:男|女)\]\s*)+/, "");
          if (gender === "male") return `[男] ${stripped}`;
          if (gender === "female") return `[女] ${stripped}`;
          return (briefCard ?? "").trim();
        };
        const map = new Map<string, EntityRecord>();
        for (const e of Array.isArray(draft.seedEntities) ? draft.seedEntities : []) {
          if (!e?.id) continue;
          const cardBrief = e.briefCard ?? e.canonicalName;
          map.set(e.id, {
            ...e,
            aliases: Array.isArray(e.aliases) ? e.aliases : [],
            firstSeenChapter: e.firstSeenChapter ?? effectiveFromChapter,
            lastSeenChapter: e.lastSeenChapter ?? effectiveFromChapter,
            briefCard:
              e.type === "character"
                ? stampGenderPrefix(cardBrief, e.gender)
                : cardBrief,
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
            if (c.gender && !existing.gender) {
              existing.gender = c.gender;
              existing.briefCard = stampGenderPrefix(existing.briefCard, c.gender);
            }
            continue;
          }
          map.set(c.entityId, {
            id: c.entityId,
            canonicalName: c.name,
            aliases: [],
            gender: c.gender,
            type: "character",
            tier,
            lifecycle: "active",
            firstSeenChapter: effectiveFromChapter,
            lastSeenChapter: effectiveFromChapter,
            briefCard: stampGenderPrefix(
              `${c.name}（${c.roleType}）：渴望${c.want}`,
              c.gender,
            ),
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
      seedForeshadowing: ((): ForeshadowingRecord[] => {
        const list: ForeshadowingRecord[] = (Array.isArray(draft.seedForeshadowing)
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
          isMisdirection: Boolean(fs?.isMisdirection),
          underlyingTruth: fs?.underlyingTruth ? String(fs.underlyingTruth) : undefined,
          status:
            fs?.status === "hinted" ||
            fs?.status === "paid_off" ||
            fs?.status === "abandoned"
              ? fs.status
              : "open",
          priority: fs?.priority ?? "main_plot",
          updates: Array.isArray(fs?.updates) ? fs.updates : [],
        }));
        if (input.truthBible) {
          const existingIds = new Set(list.map((f) => f.id));
          for (const m of input.truthBible.misdirectionPlan) {
            const mid = `fs_${m.id}`;
            if (existingIds.has(mid) || existingIds.has(m.id)) continue;
            existingIds.add(mid);
            list.push({
              id: mid,
              title: `误导局：${m.intendedReaderMisbelief.slice(0, 26)}`,
              type: "mystery",
              plantedChapter: effectiveFromChapter,
              plantedSummary: `${m.surfacePresentation}（反证：${m.objectiveCounterClues.join("；")}）`,
              involvedEntityIds: [],
              expectedArcHint: m.revealWindowHint,
              isMisdirection: true,
              underlyingTruth: m.underlyingTruth,
              status: "open",
              priority: "main_plot",
              updates: [],
            });
          }
          for (const c of input.truthBible.fairClueLedger.slice(0, 6)) {
            const cid = `fs_${c.clueId}`;
            if (existingIds.has(cid) || existingIds.has(c.clueId)) continue;
            existingIds.add(cid);
            list.push({
              id: cid,
              title: c.title,
              type: "mystery",
              plantedChapter: effectiveFromChapter,
              plantedSummary: c.visibleDetailInProse,
              involvedEntityIds: [],
              expectedArcHint: c.chapterWindowHint,
              isMisdirection: Boolean(c.isMisdirection),
              underlyingTruth: c.pointsToTruth,
              status: "open",
              priority: "arc",
              updates: [],
            });
          }
        }
        return list;
      })(),
      ...(input.truthBible ? { truthBible: input.truthBible } : {}),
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

  /**
   * Isolated batch cast-roster & structured loadout expander.
   * Used when the author specifies a large ensemble cast (e.g. >= 20 named characters)
   * or requires complete structured skill/item/sect loadouts stored in genre-agnostic
   * `custom_facet:character_loadout` temporal facts without bloating single-shot blueprint JSON.
   */
  async runCastRosterExpander(input: {
    seedInput: string;
    draft: CrystallizedBlueprintDraft;
    neededNewCount: number;
    existingCharactersMissingLoadout: EntityRecord[];
    truthBible?: TruthBibleRecord;
    batchIndex: number;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{
    newEntities: EntityRecord[];
    newFacts: TemporalFactRecord[];
  }> {
    const existingChars = input.draft.seedEntities.filter(
      (e) => e.type === "character",
    );
    const factions = input.draft.seedEntities.filter((e) => e.type === "faction");
    const existingIds = new Set(input.draft.seedEntities.map((e) => e.id));
    const existingNames = new Set(
      existingChars.map((e) => e.canonicalName),
    );

    const parsed = await this.runIsolatedStructuredJson<{
      loadoutBackfills?: Array<{
        entityId: string;
        factionId?: string;
        loadout: Record<string, unknown>;
      }>;
      newCharacters?: Array<{
        id: string;
        canonicalName: string;
        aliases?: string[];
        gender?: "male" | "female" | "other" | "unspecified";
        tier?: "major" | "supporting" | "minor";
        briefCard: string;
        factionId?: string;
        loadout: Record<string, unknown>;
      }>;
    }>({
      role: "crystallizer",
      baseSystemPrompt: [
        "你是超长篇群像角色阵容与配置档案扩展器（Cast Roster Expander）。你的任务是在不重复已有姓名/ID的前提下，补齐既有角色的完整配置（流派/门派特性、完整技能列表、完整随身物品列表）并批量扩充性格各异的新角色，全部以严格 JSON 输出。",
        "【硬性设计准则】",
        "1. **拒绝工具人，严格遵守命名文化（namingCulture）与世界媒介底色**：每个新角色必须明确标注 `gender`（'male'|'female'），并在 briefCard 中注明性格反差、团队职责与阵营立场。**【极其重要】必须严格执行输入中的 `namingCulture`**：若本作品是 VR 网游/游戏副本，**75% 以上的新玩家 ID 必须五花八门、接地气、带现代梗/直白功能/恶趣味或反差感**（例如“不烧不专业”“池袋第一深情”“别碰我披风”“今晚打老虎”“只奶不救傻子”“铁锅炖大鹅”“轻狂书生”“三块五一斤”这类真实玩家网名），同时在 `aliases` 中只放队友常叫的自然简称（如“不烧”“深情”），**绝对禁止 20 个人全起成整齐划一的三字古风假名（如青霜/怜雪/行舟/无痕）！** 严禁在 `briefCard` 里写“外号叫XXX”的简历式套话！",
        "2. **完整结构化配置（loadout）**：每个角色的 loadout 必须包含：",
        "   - `sect`: 门派/流派名",
        "   - `sectTraits`: 1~2条独特门派被动特性或机制优势/短板",
        "   - `skills`: 3~4个具名技能/招式数组，每项含 `{ name, cooldownOrCost, effect, counterOrFlaw }`",
        "   - `items`: 3~4件随身装备/暗器/丹药/关键道具数组，每项含 `{ name, kind, effect, qty }`",
        "3. **严禁撞名、高同构名字与撞 ID**：所有新角色 ID 必须以 `char_` 开头且使用全英文下划线，绝不与已有列表冲突；**更严禁给两个不同角色起句式/前缀高度雷同的名字（例如绝不同时出现“别碰我披风”与“别摸我裤衩”，也不同时出现“青霜/青衣”），确保任意两名角色的首字、句式与听感高度区隔，从源头杜绝跨章串名笔误！**",
        "4. 为防止超长截断，**必须输出单行紧凑无缩进 JSON（不要换行缩进空格）**，单条描述凝练有力。",
        "严格按以下 JSON 结构输出：",
        JSON.stringify(
          {
            loadoutBackfills: [
              {
                entityId: "char_existing_id",
                factionId: "fac_xxx",
                loadout: {
                  sect: "门派名",
                  sectTraits: ["门派核心特性"],
                  skills: [
                    {
                      name: "招式名",
                      cooldownOrCost: "冷却12秒/耗内力30",
                      effect: "效果简述",
                      counterOrFlaw: "破绽或克制条件",
                    },
                  ],
                  items: [
                    {
                      name: "随身物品名",
                      kind: "武器/丹药/暗器/杂物",
                      effect: "功用",
                      qty: 1,
                    },
                  ],
                },
              },
            ],
            newCharacters: [
              {
                id: "char_new_1",
                canonicalName: "角色名",
                aliases: ["江湖外号/玩家ID"],
                gender: "male",
                tier: "supporting",
                briefCard: "[男] 门派/外号 + 鲜明性格反差 + 阵营或团队定位",
                factionId: "fac_xxx",
                loadout: {
                  sect: "门派名",
                  sectTraits: ["特性"],
                  skills: [
                    {
                      name: "招式名",
                      cooldownOrCost: "冷却/消耗",
                      effect: "效果",
                      counterOrFlaw: "破绽",
                    },
                  ],
                  items: [
                    {
                      name: "物品名",
                      kind: "类别",
                      effect: "效果",
                      qty: 1,
                    },
                  ],
                },
              },
            ],
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          seedInput: input.seedInput,
          worldMediumAnchor: input.draft.authorProfile.readerContract?.worldMediumAnchor,
          namingCulture: input.draft.authorProfile.readerContract?.namingCulture,
          worldLaws: input.draft.constitution.worldLaws,
          factions: factions.map((f) => ({
            id: f.id,
            name: f.canonicalName,
            brief: f.briefCard,
          })),
          existingCharacters: existingChars.map((c) => ({
            id: c.id,
            name: c.canonicalName,
            tier: c.tier,
            brief: c.briefCard,
          })),
          charactersNeedingLoadoutBackfill:
            input.existingCharactersMissingLoadout.map((c) => ({
              id: c.id,
              name: c.canonicalName,
              brief: c.briefCard,
            })),
          requiredNewCharactersInThisBatch: input.neededNewCount,
          batchIndex: input.batchIndex,
          ...(input.truthBible?.castRoleSlots?.length
            ? {
                assignedCastRoleSlotsFromTruthBible:
                  input.truthBible.castRoleSlots
                    .filter(
                      (slot) =>
                        !slot.suggestedName ||
                        !existingNames.has(slot.suggestedName),
                    )
                    .slice(0, Math.max(input.neededNewCount + 2, 6)),
                truthBibleCoreRules: input.truthBible.coreRuleExploits.map(
                  (r) => `${r.ruleName}: ${r.tacticalUse}`,
                ),
              }
            : {}),
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const newEntities: EntityRecord[] = [];
    const newFacts: TemporalFactRecord[] = [];
    const effCh = input.draft.effectiveFromChapter ?? 0;

    // 1. Backfill loadouts for existing core characters
    for (const bf of Array.isArray(parsed.loadoutBackfills)
      ? parsed.loadoutBackfills
      : []) {
      const eid = String(bf?.entityId ?? "").trim();
      if (!eid || !existingIds.has(eid) || !bf.loadout) continue;
      newFacts.push({
        id: `fact_loadout_${eid}`,
        subjectId: eid,
        predicate: "custom_facet:character_loadout",
        value: bf.loadout as any,
        validFromChapter: effCh,
        validToChapter: null,
        provenance: {
          sourceChapter: effCh,
          evidenceQuote: "立项初始门派特性、技能列表与随身物品配置",
        },
      });
      if (bf.factionId && existingIds.has(bf.factionId)) {
        newFacts.push({
          id: `fact_belong_${eid}`,
          subjectId: eid,
          predicate: "belongs_to",
          objectEntityId: bf.factionId,
          value: bf.factionId,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: "立项阵营归属",
          },
        });
      }
    }

    // 2. Register new ensemble characters + their loadout/vital/faction facts
    let seq = existingChars.length + 1;
    for (const nc of Array.isArray(parsed.newCharacters)
      ? parsed.newCharacters
      : []) {
      const name = String(nc?.canonicalName ?? "").trim();
      if (!name || existingNames.has(name)) continue;
      let id = String(nc?.id ?? `char_roster_${seq}`)
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, "_");
      if (!id.startsWith("char_")) id = `char_${id}`;
      while (existingIds.has(id)) {
        id = `${id}_${seq++}`;
      }
      existingIds.add(id);
      existingNames.add(name);
      seq++;

      const tier: EntityRecord["tier"] =
        nc.tier === "major" || nc.tier === "supporting" || nc.tier === "minor"
          ? nc.tier
          : "supporting";
      const gender: EntityRecord["gender"] =
        nc.gender === "male" || nc.gender === "female" ? nc.gender : undefined;
      const rawBrief = String(nc.briefCard ?? `${name}（江湖玩家）`)
        .slice(0, 140)
        .trim()
        .replace(/^(?:\[(?:男|女)\]\s*)+/, "");
      const briefCard =
        gender === "male"
          ? `[男] ${rawBrief}`
          : gender === "female"
            ? `[女] ${rawBrief}`
            : rawBrief;

      newEntities.push({
        id,
        type: "character",
        canonicalName: name,
        aliases: Array.isArray(nc.aliases) ? nc.aliases.map(String) : [],
        gender,
        tier,
        lifecycle: "active",
        briefCard,
        firstSeenChapter: effCh,
        lastSeenChapter: effCh,
      });

      newFacts.push({
        id: `fact_alive_${id}`,
        subjectId: id,
        predicate: "exists_status",
        value: "alive",
        validFromChapter: effCh,
        validToChapter: null,
        provenance: {
          sourceChapter: effCh,
          evidenceQuote: "开局活跃玩家初始状态",
        },
      });

      if (nc.loadout) {
        newFacts.push({
          id: `fact_loadout_${id}`,
          subjectId: id,
          predicate: "custom_facet:character_loadout",
          value: nc.loadout as any,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: `${name} 初始门派特性、完整技能表与随身物品配置`,
          },
        });
      }

      if (nc.factionId && existingIds.has(nc.factionId)) {
        newFacts.push({
          id: `fact_belong_${id}`,
          subjectId: id,
          predicate: "belongs_to",
          objectEntityId: nc.factionId,
          value: nc.factionId,
          validFromChapter: effCh,
          validToChapter: null,
          provenance: {
            sourceChapter: effCh,
            evidenceQuote: `${name} 所属势力`,
          },
        });
      }
    }

    return { newEntities, newFacts };
  }

  async runOutlineDryRunner(input: {
    draft: CrystallizedBlueprintDraft;
    template: GenreBeatTemplate;
    targetArcs?: CrystallizedBlueprintDraft["arcPlans"];
    startStoryTime?: StoryTimeCoordinate;
    repairViolations?: DryRunViolation[];
    previousCardsSummary?: string;
    unintroducedCharacterIds?: string[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<ChapterOutlineCard[]> {
    const targetArcs =
      input.targetArcs && input.targetArcs.length > 0
        ? input.targetArcs
        : input.draft.arcPlans.slice(0, 2);
    const parsed = await this.runIsolatedStructuredJson<{ cards?: ChapterOutlineCard[] }>({
      role: "director",
      baseSystemPrompt: [
        "你是超长篇小说大纲俯瞰排片师（Outline Dry-Runner）。在不生成任何正文的前提下，将 targetArcs 展开为逐章 ChapterOutlineCard[]，统筹时间跨度、连续事件簇 vs 跳时间节点、平缓/高潮波形、开篇切入/收尾模式与剧情驱动的视角切换。",
        "【硬性排片指标（逐条对照，违反任意条都会被打回重排！）】",
        "1. 覆盖全部 targetArcs 的每一章，连续无遗漏。",
        "2. 每一章的 plannedDeltas 必须包含至少 1 条 irreversibility 为 'irreversible' 或 'info_shift' 的具体 StateDeltaSpec！禁止原地空转。",
        "3. **时间流与结构化时钟（严禁跳步撞钩或两章原地冻结！）**：必须严格对齐每幕 `timeSpanBudget` 与 `timeHorizon`。**若全书为小时级封闭限时副本（`timeHorizon.unit === 'hours'`，如 12 小时大型副本）**：所有章均落在 `day: 1`，必须在 `targetStoryTime` 中填写严格递增的数值字段 **`elapsedMinutes`（0..720）**（例如 Ch.1 `elapsedMinutes: 10`, Ch.2 `elapsedMinutes: 35`, Ch.3 `elapsedMinutes: 65`… 直至终章 `710`，非平行视角章严禁连续两章停在同一分钟！）并同步标明 `period` 与 `label`（如 `第1天·00:35（副本第1小时）`），**且严禁把 12 小时误写作“十二个时辰”（1 时辰 = 2 小时，12 小时 = 6 个时辰）**，将 1 小时尸体保护期满系统回收出本的时间账算清！若为跨天/跨月长周期题材，则填写 `calendarMonth`（1..12）并显式交替安排 `continuous_cluster` / `routine_skip` / `time_jump_montage`，严守跳步前章必须 `quiet_cut` 或 `dialogue_cutoff` 收口。",
        "4. **三轨节奏波浪、结构化去重键与角色抉择标记（硬门禁）**：**绝不允许连续 3 章维持高强度张力（`intensity >= 4` 或 `climax_cluster`）**，每 2 章高压推进后必须插入 1 章 `aftermath` 或 `daily_breather`；重大折损/出局后的 1~2 章内必须留有余波消化窗；**严禁在不同章节重复安排同一真相的公审或大型场面**——涉及重大揭示的章请填 `revealTopicKey`（如 `fake_weapon_clue`），涉及大型公共场面的章请填 `setpieceKey`，涉及核心人物两难/背叛/重大抉择的章请设 `requiresCharacterSim: true`。",
        "5. **打破八股：开篇与收尾形态必须多样化**：显式安排 `openingMode`（`mid_action` / `dialogue_cut_in` / `aftermath_cut` / `slice_of_life_detail`）与 `endingMode`（`quiet_cut` / `dialogue_cutoff` / `unresolved_action` / `dramatic_hook`）。**禁止连续 3 章用同一种开篇模式，也禁止连续 3 章都挂 dramatic_hook**（连续叙事的日常/过渡/余波章应以 `quiet_cut` 或 `dialogue_cutoff` 自然收束）。",
        "6. **剧情驱动的视角调度（`povConfig`）**：以主角视角为主（`main_lead`），在需要打破单一视角疲劳、交代对手阴谋或制造信息差缝隙时安排 `co_lead` 或 `parallel_cutaway`（如反派/配角的半段暗线，可搭配 `narrativeFraming`: `'half_revealed_clue'` 或 `'misdirection_framing'`，并标明 `surfacePresentation` 与真实底牌 `underlyingTruth`）。",
        "7. **三层配角与群演站位**：标明推进本集变化的 `focusCastIds`（核心角色/配角 ID）和营造氛围的非持久 `ambientCast`（如 `[\"外围放风的公会小队\", \"蹲在石阶上啃回血馒头的散人\"]`）。",
        "8. stageId 必须来自 stageCatalog，同一 stageId 禁止连续出现超过 2 章；signatureActionTags 遵守 4~6 章冷却期；emotionTarget.intensity 呈波浪起伏（不能连平 3 章，每幕至少 1 个峰值 >=4）；" +
          (input.template.templateId === "romance_v1"
            ? `双主角互动占比 >= ${Math.round(input.template.structuralRules.minLeadInteractionRatio * 100)}% 且绝不允许连续 > ${input.template.structuralRules.maxChaptersWithoutPrimaryDelta} 章无主轴情感推进。`
            : `群像多方对手戏占比 >= ${Math.round(input.template.structuralRules.minLeadInteractionRatio * 100)}%，轮换调度 20+ 名不同性格角色出场（严禁全程只写两三个人）；**每隔 2~3 章必须安排一场具体的小冲突或小规模交锋**（实战展示不同门派技能与物品）；全书必须穿插 **>= 2 处 misdirection_framing 或 half_revealed_clue 公平误导/线索章**（明确给出读者可见的 surfacePresentation 误导表象与线索，以及后台真实的 underlyingTruth），并在核心规则与巅峰决战节点推向高潮！`),
        input.repairViolations?.length
          ? `\n【上一轮大纲预演违规清单（必须精准修正以下具体章节！）】\n${input.repairViolations.map((v) => `- [${v.ruleId}] ${v.chapterNumber ? `Ch.${v.chapterNumber} ` : ""}${v.message}`).join("\n")}${
              input.previousCardsSummary
                ? `\n【上一轮各章强度/开合快照（对照精准微调违规章，切勿改崩其他合规章！）】\n${input.previousCardsSummary}`
                : ""
            }`
          : "",
        "只输出合法 JSON：{ \"cards\": ChapterOutlineCard[] }，每张卡片严格包含以下字段：",
        JSON.stringify(
          {
            cards: [
              {
                chapterNumber: targetArcs[0]?.chapterRange[0] ?? 1,
                arcId: targetArcs[0]?.arcId ?? "arc_1_1",
                workingTitle: "暂定章名",
                stageId: "loc_xxx",
                participantIds: ["char_lead_a", "char_lead_b"],
                focusCastIds: ["char_lead_a", "char_lead_b"],
                ambientCast: ["起哄的两名队友"],
                conflictType: "日常斗嘴试探",
                timeFlowMode: "routine_skip",
                targetStoryTime: {
                  day: input.startStoryTime?.day ?? targetArcs[0]?.timeSpanBudget?.expectedStartDay ?? 1,
                  period: "下午",
                  periodOrder: 4,
                  label: "第1天·下午",
                  calendarHint: "九月上旬·午后",
                },
                pacingRole: "buildup",
                openingMode: "dialogue_cut_in",
                endingMode: "quiet_cut",
                povConfig: {
                  povEntityId: "char_lead_a",
                  povMode: "main_lead",
                  reason: "紧贴主视角推进互动",
                },
                narrativeFraming: "straight",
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
                  chapterNumber: targetArcs[0]?.chapterRange[0] ?? 1,
                  primaryEmotion: "一见钟情的心动雀跃",
                  intensity: 3,
                  readerPayoff: "读者情绪回报",
                },
                signatureActionTags: [],
                motifLabelsUsed: [],
                hookType: "生活余韵",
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
          timeHorizon: input.draft.authorProfile.timeHorizon,
          startStoryTime: input.startStoryTime,
          targetArcs,
          characterEntities: input.draft.seedEntities
            .filter((e) => e.type === "character")
            .map((e) => ({
              id: e.id,
              name: e.canonicalName,
              tier: e.tier,
              briefCard: e.briefCard,
            })),
          characterCards: input.draft.authorProfile.characterCards,
          ...(input.unintroducedCharacterIds?.length
            ? {
                unintroducedCharacterIdsMustRotateIn:
                  input.unintroducedCharacterIds,
              }
            : {}),
          stageCatalog: input.draft.authorProfile.stageCatalog,
          motifBudget: input.draft.authorProfile.motifBudget,
          templateStructuralRules: input.template.structuralRules,
          ...(input.draft.truthBible ?? input.draft.bookRoadmap.truthBible
            ? {
                truthBible:
                  input.draft.truthBible ?? input.draft.bookRoadmap.truthBible,
                seedForeshadowing: input.draft.seedForeshadowing,
              }
            : {}),
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const rawCards = Array.isArray(parsed.cards) ? parsed.cards : [];
    const fallbackStage = input.draft.authorProfile.stageCatalog?.[0]?.entityId ?? "loc_1";
    const defaultStartDay =
      input.startStoryTime?.day ??
      targetArcs[0]?.timeSpanBudget?.expectedStartDay ??
      1;
    const defaultLead =
      input.draft.authorProfile.characterCards?.[0]?.entityId ??
      input.draft.seedEntities.find((e) => e.type === "character")?.id ??
      "char_lead_a";

    return rawCards.map((c: any, idx: number) => {
      const chNum = Number(c?.chapterNumber ?? (targetArcs[0]?.chapterRange[0] ?? 1) + idx);
      const rawDay = Number(c?.targetStoryTime?.day);
      const day = Number.isFinite(rawDay) && rawDay >= 1 ? rawDay : defaultStartDay + idx * 3;
      const period = String(c?.targetStoryTime?.period ?? "下午");
      return {
        chapterNumber: chNum,
        arcId: String(c?.arcId ?? targetArcs[0]?.arcId ?? "arc_1_1"),
        workingTitle: String(c?.workingTitle ?? `第${chNum}章`),
        stageId: String(c?.stageId ?? c?.locationId ?? fallbackStage),
        participantIds: Array.isArray(c?.participantIds)
          ? c.participantIds.map(String)
          : Array.isArray(c?.participants)
            ? c.participants.map(String)
            : [],
        focusCastIds: Array.isArray(c?.focusCastIds)
          ? c.focusCastIds.map(String)
          : undefined,
        ambientCast: Array.isArray(c?.ambientCast)
          ? c.ambientCast.map(String)
          : undefined,
        conflictType: String(c?.conflictType ?? "日常情感互动"),
        timeFlowMode: (c?.timeFlowMode as TimeFlowMode | undefined) ?? "routine_skip",
        targetStoryTime: {
          day,
          period,
          periodOrder:
            typeof c?.targetStoryTime?.periodOrder === "number"
              ? c.targetStoryTime.periodOrder
              : inferStoryPeriodOrder({ day, period, label: period }),
          label: String(c?.targetStoryTime?.label ?? `第${day}天·${period}`),
          calendarHint: c?.targetStoryTime?.calendarHint
            ? String(c.targetStoryTime.calendarHint)
            : undefined,
        },
        pacingRole: (c?.pacingRole as ChapterPacingRole | undefined) ?? "buildup",
        openingMode:
          (c?.openingMode as ChapterOpeningMode | undefined) ??
          (["dialogue_cut_in", "mid_action", "aftermath_cut", "slice_of_life_detail"][idx % 4] as ChapterOpeningMode),
        endingMode:
          (c?.endingMode as ChapterEndingMode | undefined) ??
          (["quiet_cut", "dialogue_cutoff", "unresolved_action", "dramatic_hook"][idx % 4] as ChapterEndingMode),
        povConfig: c?.povConfig?.povEntityId
          ? {
              povEntityId: String(c.povConfig.povEntityId),
              povMode: (c.povConfig.povMode as ChapterPovConfig["povMode"]) ?? "main_lead",
              reason: c.povConfig.reason ? String(c.povConfig.reason) : undefined,
            }
          : {
              povEntityId: defaultLead,
              povMode: "main_lead",
            },
        narrativeFraming:
          (c?.narrativeFraming as NarrativeFramingMode | undefined) ?? "straight",
        surfacePresentation: c?.surfacePresentation
          ? String(c.surfacePresentation)
          : undefined,
        underlyingTruth: c?.underlyingTruth
          ? String(c.underlyingTruth)
          : undefined,
        plannedDeltas: Array.isArray(c?.plannedDeltas) ? c.plannedDeltas : [],
        emotionTarget: {
          chapterNumber: Number(c?.emotionTarget?.chapterNumber ?? chNum),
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
        hookType: String(c?.hookType ?? "生活余韵"),
        summary: String(c?.summary ?? c?.workingTitle ?? "推进主线情感"),
      };
    });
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
  // 3.9 Character Choice Simulation (P2: 关键抉择点单轮隔离角色预演)
  // ==========================================================================

  async runCharacterChoiceSimulation(input: {
    targetChapterNumber: number;
    character: CharacterDeepCard;
    worldMediumAnchor?: string;
    currentSituation: string;
    knownFactsForCharacter: string[];
    explicitBlindspots: string[];
    availableChoicesOrPressures: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<CharacterChoiceSimResult> {
    const c = input.character;
    const parsed = await this.runIsolatedStructuredJson<Partial<CharacterChoiceSimResult>>({
      role: "director",
      baseSystemPrompt: [
        `你现在完全代入角色【${c.name}】进行单轮隔离心理抉择推演。你**不是**上帝视角的大纲执行者，你只能站在【${c.name}】此刻有限的认知、偏见、欲望与惯性防御里做决定。`,
        "【角色推演铁律】",
        "1. 严格忠于本角色的三层内核：只有在触及 `hardBoundary`（极少数真正底线）时才会寸步不让；其余时候，压力会触发你的 `habitualDefense`（惯性防御/易犯错反应）并受限于你的 `evolvingMisbelief`（当前尚未被完全打破的误区）。",
        "2. 严禁使用你不知道的信息！你绝不知道 `explicitBlindspots` 中的对手底牌，禁止开上帝视角算无遗策。",
        "3. 允许且鼓励你做出**不完美、有私心、嘴硬、犹豫甚至事后会后悔却完全符合你人设的真实决定**——真实人物不是永远正确的道德标兵。",
        ...(input.worldMediumAnchor
          ? [`4. 严守世界观媒介与真实筹码：${input.worldMediumAnchor}`]
          : []),
        "只输出合法 JSON：",
        JSON.stringify(
          {
            entityId: c.entityId,
            characterName: c.name,
            trueDesireNow: "此刻真正最想保住或拿到的东西（20~45字）",
            fearOfLosing: "此刻最害怕暴露或失去的代价（20~45字）",
            mostTemptingMove: "眼下最有诱惑力但也带风险或私心的念头（20~50字）",
            selfJustification: "你会用什么看似合理的理由说服自己这么做（20~50字）",
            likelyFlawedOrCostlyAction: "最终你最可能采取的具体有代价行动（允许嘴硬/偏心/暂压证据/冒进等真实人性反应，30~70字）",
            unspokenLine: "一句极符合你说话口吻、藏在喉咙里未必说出口的短台词（10~28字）",
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          targetChapterNumber: input.targetChapterNumber,
          characterCore: {
            name: c.name,
            gender: c.gender,
            roleType: c.roleType,
            want: c.want,
            fear: c.fear,
            hardBoundary: c.hardBoundary ?? "极少数不可逾越的底线",
            habitualDefense: c.habitualDefense ?? `面临「${c.fear}」时的惯性防御反应`,
            evolvingMisbelief: c.evolvingMisbelief ?? c.misbelief,
            stakes: c.stakes,
            voiceSample: c.voiceSample,
          },
          currentSituation: input.currentSituation,
          knownFactsForCharacter: input.knownFactsForCharacter,
          explicitBlindspots: input.explicitBlindspots,
          availableChoicesOrPressures: input.availableChoicesOrPressures,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    return {
      entityId: c.entityId,
      characterName: c.name,
      trueDesireNow: String(parsed.trueDesireNow || c.want),
      fearOfLosing: String(parsed.fearOfLosing || c.fear),
      mostTemptingMove: String(parsed.mostTemptingMove || "在压力下优先保全眼前最看重的筹码"),
      selfJustification: String(parsed.selfJustification || c.evolvingMisbelief || c.misbelief),
      likelyFlawedOrCostlyAction: String(
        parsed.likelyFlawedOrCostlyAction || "在不确定全貌的情况下做出带代价的折中或冒进选择",
      ),
      unspokenLine: String(parsed.unspokenLine || c.voiceSample),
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
    hostRepetitionGuard?: RepetitionGuardReport;
    prePlannedCard?: ChapterOutlineCard;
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
        "你是超长篇小说单章『三轨分镜导演』（Three-Track Storyboarding Director）。必须同时统筹【世界轨（后台不得违背的事实约束）】、【人物轨（核心人物三层心理内核：底线/惯性防御/可演化误区）】与【读者体验轨（认知负荷预算、余波债务、全书防重播）】。",
        "核心创作铁律：",
        "1. **前台/后台分离**：TruthBible、技能/物品面板与伏笔台账只是【后台不得违背的事实约束】，绝不是每章必须逐项点卯的 KPI！每场戏只设 1 个唯一 `primaryExperienceGoal`（'advance_plot'|'expose_character'|'deepen_bond'|'moral_choice'|'process_aftershock'|'slice_of_life'|'duel'|'farewell'）。",
        "2. **人物驱动与预演优先，禁止工具人**：若输入中提供了 `CharacterChoiceSimulation`（角色隔离抉择预演），必须以其中角色的有代价、不完美行动作为本集分镜脊柱！同时充分利用 `evolvingMisbelief` 与 `habitualDefense`，并严格忠于 `<pinned_constitution>` 中的 `worldMediumAnchor`（如 VR 网游副本里的人必须是鲜活玩家而非纯古装死士）。",
        "3. **严禁重播已确认揭示 + 三轨覆盖权**：凡在 `confirmedReveals` 中已确认的真相，禁止退回重演公审或科普式复盘！当预排章卡（`Pre-Planned ChapterOutlineCard`）与 `confirmedReveals` 冲突，或 `mustInsertSequel=true`（存在逾期余波债务/已连打高强度章）时，你**必须主动行使三轨覆盖权**，保留时间坐标与开合模式但改写冲突戏份为新两难、代价后果或余波停留！",
        "4. **Scene-Sequel 余波与认知负荷**：若存在未消化的 `pendingAftershockDebts` 或 `mustInsertSequel=true`，本章必须优先安排 `process_aftershock / deepen_bond / slice_of_life` 戏份（通过具体动作、停顿、旧物和嘴硬停留人情，严禁再塞新大揭示）；单章最多重点投放 1 条新核心线索，每场戏最多 1 条显式推理链，严禁在分镜里要求正文写三十度倾角/小数秒前摇等装饰性工程参数。",
        "5. **实体与时空红线铁律（v6.5/v7 硬拦截）**：participantIds / focusCastIds / stageId 必须使用已存在实体 ID，临时路人放 `ambientCast`；严守 `expiredTimedRuleAlerts`（已过期保护期严禁写读秒）；**严格核对每个角色的所属阵营（belongs_to），安排独立阵营闭门密谋或分头行动分镜时，严禁把敌对阵营角色错派入本方隐秘场景（若需窃听/潜入必须在分镜明确写出潜行过程）！** **严格遵守『未来存活与未到高潮红线』（protectedSurvivalEntities 中在后章还有关键戏份的角色，本章严禁安排其死亡/血条归零/系统回收出局，也严禁提前抢演其后章标志事件！）**；**严格遵守『已死亡/已淘汰出局角色黑名单』，绝不可让已死/出局角色复活参战**；**严格遵守『当前物理阻隔分组（isolatedGroups）』，未安排明确破壁/绕行/机关重开合流分镜前，严禁将不同隔绝组的角色排入同一物理场景**；若存在 `threadPrevExitState`，回切该线时必须在首镜自然交代其挂起动作；若输入有『群像全员轮换覆盖提醒』，请自然抽调 1~2 名未登场建档角色入戏。",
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
              pacingRole: "buildup",
              primaryExperienceGoal: "deepen_bond",
            },
            stageId: "loc_xxx",
            povConfig: {
              povEntityId: "char_lead_a",
              povMode: "main_lead",
              reason: "主视角推进",
            },
            emotionTarget: {
              chapterNumber: input.targetChapterNumber,
              primaryEmotion: "隐忍试心与江湖余温",
              intensity: 3,
              readerPayoff: "让读者在克制对话和细节里真正关心这两个人",
            },
            plannedDeltas: [
              {
                id: `delta_ch${input.targetChapterNumber}_1`,
                dimension: "relationship",
                subjectId: "char_lead_a",
                objectId: "char_lead_b",
                fromState: "wary_rivals",
                toState: "reluctant_respect",
                irreversibility: "irreversible",
                costOrTrigger: "共饮劣酒时不点破伤口却互推完好酒碗",
              },
            ],
            signatureActions: ["ACTION_TAG"],
            continuityAnchor: {
              timeGap: "与上一章的时间跨度说明",
              timeFlowMode: "routine_skip",
              targetStoryTime: {
                day: 12,
                period: "下午",
                periodOrder: 4,
                label: "第12天·下午",
                calendarHint: "九月下旬·晴",
              },
              openingMode: "dialogue_cut_in",
              endingMode: "quiet_cut",
              targetExitHook: "章末收尾落点（非折点章请自然收束，不必强拉悬念）",
            },
            beats: {
              coreProblemToSolve: "本章人物面临的核心两难或人情推进（而非单纯线索核销）",
              scenes: [
                {
                  sceneIndex: 1,
                  locationId: "loc_xxx",
                  participantIds: ["char_xxx"],
                  focusCastIds: ["char_xxx"],
                  ambientCast: ["酒棚角落沉默添炭的老仆"],
                  primaryExperienceGoal: "deepen_bond",
                  shotEntryPoint: "直接从角色具体小动作或半句台词切入",
                  shotExitPoint: "本镜收在沉默动作或克制留白上",
                  narrativeFraming: "straight",
                  sceneGoal: "本场戏唯一前台目标",
                  conflictAndTension: "人物之间的心理角力或价值观摩擦",
                  emotionalTurn: "情绪从防备转向极轻微的松动",
                  unspokenTension: "两人都明白却谁也不点破的那层痛处",
                  backgroundConstraints: ["仅作后台不得违背的事实约束，严禁正文主动背诵"],
                  weightRatio: 1.0,
                  characterMotivations: [
                    {
                      characterName: "角色中文名",
                      immediateGoal: "表面即时目的",
                      misunderstandingOrBlindspot: "认知盲区或误区",
                      unspokenSubtext: "藏在心底绝不直说的潜台词",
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

    const card = input.prePlannedCard;
    const hostRg = input.hostRepetitionGuard;
    const mergeArr = (a?: string[], b?: string[]): string[] =>
      Array.from(new Set([...(a ?? []), ...(b ?? [])]));

    const rawTargetTime =
      parsed.continuityAnchor?.targetStoryTime ?? card?.targetStoryTime;
    const normalizedTargetTime = rawTargetTime
      ? {
          day: Number(rawTargetTime.day) || card?.targetStoryTime?.day || 1,
          period: rawTargetTime.period ?? "下午",
          periodOrder:
            typeof rawTargetTime.periodOrder === "number"
              ? rawTargetTime.periodOrder
              : inferStoryPeriodOrder(rawTargetTime),
          label:
            rawTargetTime.label ||
            `第${Number(rawTargetTime.day) || 1}天·${rawTargetTime.period ?? "下午"}`,
          calendarHint:
            rawTargetTime.calendarHint ?? card?.targetStoryTime?.calendarHint,
        }
      : undefined;

    return {
      chapterTarget: {
        chapterNumber:
          parsed.chapterTarget?.chapterNumber ?? input.targetChapterNumber,
        volumeNumber: parsed.chapterTarget?.volumeNumber ?? 1,
        arcId: parsed.chapterTarget?.arcId ?? card?.arcId ?? "arc_1_1",
        workingTitle:
          parsed.chapterTarget?.workingTitle ?? card?.workingTitle ?? "无题",
        targetWordRange: parsed.chapterTarget?.targetWordRange ?? [2200, 2800],
        pacingGoal: parsed.chapterTarget?.pacingGoal ?? "稳步推进主线冲突",
        pacingRole: parsed.chapterTarget?.pacingRole ?? card?.pacingRole,
        primaryExperienceGoal: parsed.chapterTarget?.primaryExperienceGoal,
      },
      continuityAnchor: {
        prevExitState: parsed.continuityAnchor?.prevExitState,
        threadPrevExitState: parsed.continuityAnchor?.threadPrevExitState,
        threadPrevChapterNumber: parsed.continuityAnchor?.threadPrevChapterNumber,
        timeGap: parsed.continuityAnchor?.timeGap ?? "按大纲时间坐标推进",
        timeFlowMode:
          parsed.continuityAnchor?.timeFlowMode ?? card?.timeFlowMode,
        targetStoryTime: normalizedTargetTime,
        openingMode: parsed.continuityAnchor?.openingMode ?? card?.openingMode,
        endingMode: parsed.continuityAnchor?.endingMode ?? card?.endingMode,
        targetExitHook:
          parsed.continuityAnchor?.targetExitHook ??
          card?.hookType ??
          "自然收束",
      },
      povConfig: parsed.povConfig ?? card?.povConfig,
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
              focusCastIds: Array.isArray(s.focusCastIds)
                ? s.focusCastIds
                : undefined,
              ambientCast: Array.isArray(s.ambientCast)
                ? s.ambientCast.map(String)
                : idx === 0
                  ? card?.ambientCast
                  : undefined,
              primaryExperienceGoal: s.primaryExperienceGoal,
              shotEntryPoint: s.shotEntryPoint
                ? String(s.shotEntryPoint)
                : undefined,
              shotExitPoint: s.shotExitPoint
                ? String(s.shotExitPoint)
                : undefined,
              narrativeFraming:
                s.narrativeFraming ??
                (idx === 0 ? card?.narrativeFraming : undefined),
              surfacePresentation:
                s.surfacePresentation ??
                (idx === 0 ? card?.surfacePresentation : undefined),
              underlyingTruth:
                s.underlyingTruth ??
                (idx === 0 ? card?.underlyingTruth : undefined),
              sceneGoal: s.sceneGoal ?? "",
              conflictAndTension: s.conflictAndTension ?? "",
              emotionalTurn: s.emotionalTurn ? String(s.emotionalTurn) : undefined,
              unspokenTension: s.unspokenTension ? String(s.unspokenTension) : undefined,
              backgroundConstraints: Array.isArray(s.backgroundConstraints)
                ? s.backgroundConstraints.map(String)
                : undefined,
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
        : card?.plannedDeltas,
      emotionTarget:
        (parsed.emotionTarget as ChapterEmotionTarget | undefined) ??
        card?.emotionTarget,
      stageId:
        parsed.stageId ??
        parsed.activeStageMap?.currentLocationId ??
        card?.stageId,
      signatureActions: Array.isArray(parsed.signatureActions)
        ? parsed.signatureActions
        : card?.signatureActionTags,
      readerLoadBudget: parsed.readerLoadBudget,
      pendingAftershockDebts: parsed.pendingAftershockDebts,
      backgroundConstraints: Array.isArray(parsed.backgroundConstraints)
        ? parsed.backgroundConstraints.map(String)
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
        currentLocationId:
          parsed.activeStageMap?.currentLocationId ?? card?.stageId ?? "",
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
        recentTropeTagsToAvoid: mergeArr(
          hostRg?.recentTropeTagsToAvoid,
          parsed.repetitionGuard?.recentTropeTagsToAvoid,
        ),
        recentOpeningPatternsToAvoid: mergeArr(
          hostRg?.recentOpeningPatternsToAvoid,
          parsed.repetitionGuard?.recentOpeningPatternsToAvoid,
        ),
        recentEndingHooksToAvoid: mergeArr(
          hostRg?.recentEndingHooksToAvoid,
          parsed.repetitionGuard?.recentEndingHooksToAvoid,
        ),
        overusedPhrasesToBan: mergeArr(
          hostRg?.overusedPhrasesToBan,
          parsed.repetitionGuard?.overusedPhrasesToBan,
        ),
        bannedActionTags: mergeArr(
          hostRg?.bannedActionTags,
          parsed.repetitionGuard?.bannedActionTags,
        ),
        forcedStageCandidates: mergeArr(
          hostRg?.forcedStageCandidates,
          parsed.repetitionGuard?.forcedStageCandidates,
        ),
        cooledMotifLabels: mergeArr(
          hostRg?.cooledMotifLabels,
          parsed.repetitionGuard?.cooledMotifLabels,
        ),
        confirmedRevealsDoNotReplay: mergeArr(
          hostRg?.confirmedRevealsDoNotReplay,
          parsed.repetitionGuard?.confirmedRevealsDoNotReplay,
        ),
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

    const wordRange = input.brief.chapterTarget.targetWordRange;
    const midWords = Math.round((wordRange[0] + wordRange[1]) / 2);
    const raw = await this.runIsolatedAgent({
      role: "writer",
      baseSystemPrompt: [
        "你是顶尖长篇小说主笔作家。你处于完全隔离的纯净创作窗口中，任务是围绕本场戏唯一前台目标，把活生生的人情、停顿、两难和江湖呼吸写透。",
        "【核心准则】",
        `1. 篇幅克制：严格落在 ${wordRange[0]} ~ ${wordRange[1]} 字（中心约 ${midWords} 字，写完即收笔，切忌拖沓注水）。`,
        "2. 前台写人，后台守规：技能面板、物品清单与阴谋底牌只是**后台不得违背的事实**，绝不是让你在正文里挨个背诵或写侦探/法医/金融复盘报告！只保留真正改变人物抉择的数字（如还剩几把飞刀），把角度、小数秒前摇等机械参数转化为人的肉眼体感与呼吸顿挫。",
        "3. 允许人情停留与留白：遇到哀悼、对饮、试心或告别戏，用具体旧物、倒酒、推碗、停顿和嘴硬承载情绪，切忌三句话就急着切回案情推导或机械背诵潜台词。",
        "4. 信息差与误导隔离：严格遵守信息差红线；遇到写一半留一半或误导镜头只按表象演出；已确立的旧真相严禁人物再次当众科普重演。",
        "5. 经典样本探索：动笔前可调用 1 次 `explore_classic_samples` 工具体会真人名作白描与呼吸节奏；完成后调用 `submit_draft` 工具提交（或直接输出含标题正文）。",
      ].join("\n"),
      systemSections: input.compiledContext.systemSections,
      userPrompt,
      tools: input.tools,
      afterToolCall: input.afterToolCall,
      signal: input.signal,
      onStream: input.onStream,
    });

    const submitted = input.getSubmittedDraft();
    const targetStoryTime = input.brief.continuityAnchor.targetStoryTime;
    if (submitted) {
      if (
        targetStoryTime &&
        submitted.exitAnchor?.storyTime &&
        input.brief.povConfig?.povMode !== "parallel_cutaway" &&
        submitted.exitAnchor.storyTime.day < targetStoryTime.day
      ) {
        submitted.exitAnchor.storyTime = { ...targetStoryTime };
      }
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
    const fallbackStoryTime = targetStoryTime
      ? { ...targetStoryTime }
      : prevStoryTime
        ? {
            day: prevStoryTime.day,
            period: prevStoryTime.period ?? "夜晚",
            periodOrder: inferStoryPeriodOrder(prevStoryTime),
            label: prevStoryTime.label || `第${prevStoryTime.day}天·${prevStoryTime.period ?? "夜晚"}`,
            calendarHint: prevStoryTime.calendarHint,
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

    const baseStyleSystemPrompt = [
      "你是专注于消除小说'AI味'与'描写用力过猛'的资深文学总监。你的任务是对纯代码风格扫描器检测出的具体病灶句子进行手术刀式的局部精修。",
      "【修文绝对铁律】",
      "1. 严禁整段大改或重写情节！你必须且只能针对下面给出的 offendingSpans 违规句子输出局部替换补丁。",
      "2. 按病灶分类精准施治：",
      "   - `meta_leak`（元话术泄露，如'本卷终/任务完成/注：'）：将 `revised` 设为 `\"\"`（空字符串）彻底切除！",
      "   - `modifier_overload`（多重定语堆砌/语义冲突）：执行**定语剥壳**！砍掉连串的“……的……的”，每个名词最多留 1 个核心特征，大胆使用干净的裸名词和短句，严禁换一批更华丽的形容词凑数！",
      "   - `intensifier_overload`（程度副词或日常戏动作过载）：直接删去多余的“极为/格外/无比/近乎”，把日常戏里过猛的“骤然/死死/猝然/重重/狠狠”降级为自然平实的动作动词。",
      "   - `low_dialogue`（大段纯心理旁白导致对白干瘪）：把该段压缩并改写为 2~4 个灵动短对白回合夹杂具体小动作，潜台词藏在话锋与停顿里，绝不让角色直白宣讲心理活动。",
      "   - `word_count_overflow`（字数超标注水）：将该段冗长铺陈瘦身压缩 40% 以上，只留推进剧情的关键动作与信息。",
      "   - `decorative_number` / `jargon_overload`（装饰性工程数字或冰冷拆帧/面板播报腔）：保留影响生死抉择的关键计数，将冰冷的系统播报与机械参数改写为肉眼体感动作白描或自然鲜活的玩家口语！",
      "   - `medium_drift`（世界观媒介失真或全员口吻机器人化）：在不改变剧情事实的前提下，将该段人物台词与心理反应拉回本世界真实筹码与该角色独特脾气。",
      "   - `exposition_dump`（**解说转潜台词 `exposition_to_subtext`**）：删掉角色替作者复盘原理、简历式介绍外号或大段说教的句子，改写为 2~4 句极简短对白 + 具体动作与停顿留白！",
      "   - `cliche` / `pathological_number` / `preachy_narrator` / `structural_pacing`：切除高频套话、机械数字、说教总结与“窗外暮色+哲理感悟”收尾。",
      "3. **安全替换铁律（违反将被程序直接拦截）**：",
      "   - 保持原句的核心情节推进、出场角色真实姓名与关键剧情道具**绝对不变**——严禁删改、替换或用外号替代任何已出现的人物名字！",
      "   - 除 `meta_leak` 外，每条 `original` 必须截取**完整子句或整句（至少 10 个字以上，且包含完整上下文锚点与句末标点）**，严禁只截取 2~5 个字的短词或人名！",
      "   - `revised` 必须保留与原句相衔接的标点边界，确保替换后句子通顺完整、不缺字不粘连。",
      "4. 必须只输出合法 JSON，结构如下：",
      JSON.stringify(
        {
          replacements: [
            {
              original: "原违规句子片段（必须精确匹配草稿中存在的子串）",
              revised: "修润后的自然简洁表达（切除 meta_leak 时传空字符串 \"\"）",
              reason: "修改依据说明",
            },
          ],
          overallRationale: "局部修润说明",
        },
        null,
        2,
      ),
    ].join("\n");

    // P-3: Partition non-overlapping offendingSpans by paragraph and edit each target paragraph
    // in parallel with a tight +/-1 neighbor paragraph window (~400 chars) instead of sending the whole chapter.
    const paragraphs: Array<{ idx: number; start: number; end: number; text: string }> = [];
    let scanPos = 0;
    for (const rawLine of input.draft.content.split(/\n/)) {
      const start = scanPos;
      const end = start + rawLine.length;
      scanPos = end + 1;
      if (rawLine.trim().length > 0) {
        paragraphs.push({ idx: paragraphs.length, start, end, text: rawLine });
      }
    }

    const spansByParaIdx = new Map<number, ProseQualityReport["offendingSpans"]>();
    for (const span of input.report.offendingSpans.slice(0, 18)) {
      const matched =
        paragraphs.find((p) => span.start >= p.start && span.start <= p.end) ??
        paragraphs.find(
          (p) => span.originalText.length >= 4 && p.text.includes(span.originalText),
        );
      if (!matched) continue;
      const list = spansByParaIdx.get(matched.idx) ?? [];
      list.push(span);
      spansByParaIdx.set(matched.idx, list);
    }

    const targetParaEntries = Array.from(spansByParaIdx.entries())
      .sort((a, b) => a[0] - b[0])
      .slice(0, 6);

    if (targetParaEntries.length >= 2) {
      const parallelResults = await Promise.all(
        targetParaEntries.map(async ([pIdx, pSpans]) => {
          const prevPara = pIdx > 0 ? paragraphs[pIdx - 1]?.text : undefined;
          const curPara = paragraphs[pIdx]!.text;
          const nextPara =
            pIdx + 1 < paragraphs.length ? paragraphs[pIdx + 1]?.text : undefined;
          const spansText = pSpans
            .map(
              (s, i) =>
                `[病灶 ${i + 1}] 原文：“${s.originalText}” | 分类：${s.category} | 严重度：${s.severity} | 诊断：${s.diagnostic}`,
            )
            .join("\n");
          try {
            const subParsed = await this.runIsolatedStructuredJson<
              Partial<StyleEditProposal>
            >({
              role: "styleEditor",
              baseSystemPrompt: baseStyleSystemPrompt,
              systemSections: {
                role_duty:
                  "你只负责对当前这一个目标自然段做局部手术刀精修，绝不修改前后参照段！",
              },
              userPrompt: [
                `# 《${input.draft.title}》局部段落精修（第 ${pIdx + 1} 段）`,
                ...(prevPara ? ["【前一段（只读上下文参照，严禁修改）】", prevPara, ""] : []),
                "【目标待修段落（只针对此段输出 replacements）】",
                curPara,
                "",
                ...(nextPara ? ["【后一段（只读上下文参照，严禁修改）】", nextPara, ""] : []),
                "## 本段病灶清单",
                spansText,
                "",
                "请仅针对【目标待修段落】中的病灶输出局部替换补丁 JSON：",
              ].join("\n"),
              signal: input.signal,
              onStream: input.onStream,
            });
            return Array.isArray(subParsed.replacements)
              ? subParsed.replacements
              : [];
          } catch {
            return [];
          }
        }),
      );

      const mergedReplacements = parallelResults.flat();
      return {
        replacements: mergedReplacements,
        overallRationale: `段落级并行精修完成（并发处理 ${targetParaEntries.length} 个病灶段，产出 ${mergedReplacements.length} 条补丁）`,
      };
    }

    const spansList = input.report.offendingSpans
      .slice(0, 18)
      .map(
        (s, idx) =>
          `[病灶 ${idx + 1}] 原文：“${s.originalText}” | 问题分类：${s.category} | 严重度：${s.severity} | 诊断：${s.diagnostic}`,
      )
      .join("\n");

    const parsed = await this.runIsolatedStructuredJson<Partial<StyleEditProposal>>({
      role: "styleEditor",
      baseSystemPrompt: baseStyleSystemPrompt,
      systemSections: {
        role_duty: "你只负责局部切除AI病灶与定语减负，绝不重写整章！",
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
    activeIndexSection?: string;
    prevChapterTail?: string;
    styleQualityReport?: ProseQualityReport;
    systemOneConsistencyAlerts?: string[];
    /** P-4 / S-3: dynamic thinking tier routed by System One fast-check ("medium" for clean chapters, "high" for flagged/climax chapters) */
    auditTier?: "medium" | "high";
    brief: ChapterBrief;
    draft: ChapterDraftPayload;
    participatingEntitiesSummary: string;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<AuditReport> {
    let executionOverrides:
      | { thinkingLevel?: "off" | "low" | "medium" | "high"; modelIdOverride?: string }
      | undefined;
    if (input.auditTier === "medium") {
      const baseExec = this.runtime.resolveRoleExecution("auditor");
      const baseModelId = baseExec.model.id;
      const downgradedModelId = /-high$/i.test(baseModelId)
        ? baseModelId.replace(/-high$/i, "-medium")
        : undefined;
      executionOverrides = {
        thinkingLevel: "medium",
        ...(downgradedModelId ? { modelIdOverride: downgradedModelId } : {}),
      };
    }

    const parsed = await this.runIsolatedStructuredJson<Partial<AuditReport>>({
      role: "auditor",
      executionOverrides,
      baseSystemPrompt: [
        "你是负责把关长篇小说逻辑连续性、叙事节奏与可读性的客观审校官。严禁凭主观好感放水，必须采用【基准 7.0 证据扣分制 + 木桶封顶律】逐项核查！",
        "【客观扣分与驳回硬准则（每条违规必须给出正文原文证据）】",
        "1. 元话术泄露（Blocker，直接封顶 <= 6.0 并判 MINOR_REVISION）：正文若出现任何‘本卷终 / 全书完 / 任务完成 / 请继续指引 / （注：正文…）’等非小说旁白，category='hard_law', severity='blocker'。",
        "2. 跨章跳步断层、提前写死/死人复活与物理阻隔穿帮（Blocker，-1.5）：逐项核查以下硬伤，凡中任意一条必须判 Blocker：",
        "   - **提前写死受保护角色或抢演后章高潮**：对照 `brief.protectedSurvivalEntities`，若正文违规把未来还有关键戏份的角色提前写死/写血条归零/系统回收出局/化光淘汰，判 category='continuity', severity='blocker'！",
        "   - **已死/已淘汰角色复活**：对照 ActiveIndex 中的『已死亡/已淘汰出局角色黑名单』，若已出局角色在正文再次开口说话或参战，判 category='continuity', severity='blocker'！",
        "   - **无视物理阻隔跨组瞬移合流**：对照 ActiveIndex / `brief.activeIsolatedGroups`，若存在未关闭的物理隔绝分组，正文未写出破壁/暗道/机关重开过程就让不同隔绝组人物直接同场，判 category='continuity', severity='blocker'！",
        "   - 核查正文时间流逝与 brief.continuityAnchor.targetStoryTime、prevChapterTail 是否自洽；小时级副本（如 12 小时）若误写成“十二个时辰（24 小时）”，判 category='continuity', severity='major'！",
        "   - 若本章跨越数周/数月却硬接上章当晚未完动作、违背铁律、信息差剧透、把 misdirection_framing 底牌当众戳破、或关键道具来历与已知设定明显冲突，判 category='continuity' 或 'epistemic_leak', severity='blocker'。",
        "3. 潜台词变辩论赛与 OOC（Major，-0.5）：若角色在吵架或拉扯中直接用排比句/分析腔把 brief 里的 unspokenSubtext 当面背出来（替作者剖析心理动机），或在人物出场旁白里简历式硬塞“他外号叫XXX”，判 MINOR_REVISION，category='ooc', severity='major'。",
        "4. 反套路、防重播与媒介/性别/门派一致性（Major/Blocker，-0.8~-1.0）：对照 ActiveIndex 中的 recentDigests、recentResolvedProblems、confirmedReveals 与 repetitionGuard，若本章把已确认真相换批人重新公审复盘、或逐段核对主角与焦点角色的性别代词（他/她）与档案中 `[男]/[女]` 标注明显矛盾、或门派/职业称谓写串（如书生/治疗被误叫成刺客）、或严重偏离 `<pinned_constitution>` 中的 `worldMediumAnchor`（例如 VR 网游玩家彻底失真演成肉身真死的古装死士毫无玩家感），判 MINOR_REVISION 并给出具体修改段落！",
        "5. 文风用力过猛与字数/对白失衡（Major，-0.3~-0.5）：对照 styleQualityReport，若仍残留严重多重定语堆砌/语义打架、全章对白干瘪（<18%）且大段说教、字数注水超出上限 35% 以上、或违背 openingMode/endingMode，判 MINOR_REVISION 并指出具体需返工段落。",
        "6. 判决门槛：从 7.0 起按证据扣分（亮点有原文证据最多 +0.2），**只有 auditScore >= 6.5 且不存在任何 blocker/major 违规时，才能判 PASS**！",
        "7. 严格枚举约束：verdict 仅限 'PASS' | 'MINOR_REVISION' | 'REJECT_STRUCTURAL'；每个 violation.severity 必须严格为 'blocker' | 'major' | 'minor'（严禁写 high/medium/low！）；violation.category 仅限 'continuity' | 'ooc' | 'epistemic_leak' | 'hard_law' | 'foreshadowing' | 'pacing_or_cliche' | 'scale_inflation'。",
        "必须只输出如下结构的 AuditReport JSON：",
        JSON.stringify(
          {
            verdict: "PASS",
            auditScore: 7.2,
            ceilingCapApplied: "",
            summary: "基于基准7.0证据扣分制核查后的客观结论",
            violations: [
              {
                category: "continuity",
                severity: "major",
                locationHint: "精确引用原文片段或段落位置",
                description: "客观问题描述",
                fixInstruction: "具体可执行的局部修改指令",
              },
            ],
          },
          null,
          2,
        ),
        "（无违规时 violations 输出空数组 []，ceilingCapApplied 留空字符串。）",
      ].join("\n"),
      systemSections: {
        invariants: input.invariantsSection,
        ...(input.activeIndexSection ? { active_index: input.activeIndexSection } : {}),
      },
      userPrompt: JSON.stringify(
        {
          brief: input.brief,
          prevChapterTail: input.prevChapterTail,
          styleQualityReport: input.styleQualityReport
            ? {
                aiToneScore: input.styleQualityReport.aiToneScore,
                dialogueRatio: input.styleQualityReport.dialogueRatio,
                singleSentenceParagraphRatio:
                  input.styleQualityReport.singleSentenceParagraphRatio,
                modifierStackPerThousandWords:
                  input.styleQualityReport.modifierStackPerThousandWords,
                intensifierPerThousandWords:
                  input.styleQualityReport.intensifierPerThousandWords,
                melodramaVerbPerThousandWords:
                  input.styleQualityReport.melodramaVerbPerThousandWords,
                metaLeakHits: input.styleQualityReport.metaLeakHits,
                wordCount: input.styleQualityReport.wordCount,
                wordCountOverflowRatio:
                  input.styleQualityReport.wordCountOverflowRatio,
                semanticNaturalnessScore:
                  input.styleQualityReport.semanticNaturalnessScore,
                semanticAuditorHints:
                  input.styleQualityReport.semanticAuditorHints,
                offendingSpansCount: input.styleQualityReport.offendingSpans.length,
              }
            : undefined,
          participatingEntitiesSummary: input.participatingEntitiesSummary,
          ...(input.systemOneConsistencyAlerts?.length
            ? {
                systemOneConsistencyAlerts: input.systemOneConsistencyAlerts,
              }
            : {}),
          draft: input.draft,
        },
        null,
        2,
      ),
      signal: input.signal,
      onStream: input.onStream,
    });

    const normalizeSeverity = (
      raw: unknown,
    ): "blocker" | "major" | "minor" => {
      const s = String(raw ?? "").trim().toLowerCase();
      if (s === "blocker" || s === "critical" || s === "high" || s === "severe" || s === "error") {
        return "blocker";
      }
      if (s === "major" || s === "medium" || s === "moderate" || s === "warn" || s === "warning") {
        return "major";
      }
      return "minor";
    };

    const allowedCategories = new Set([
      "continuity",
      "ooc",
      "epistemic_leak",
      "hard_law",
      "foreshadowing",
      "pacing_or_cliche",
      "scale_inflation",
    ]);

    const normalizedViolations = Array.isArray(parsed.violations)
      ? parsed.violations.map((v: any) => ({
          category: (allowedCategories.has(String(v?.category))
            ? String(v.category)
            : "continuity") as AuditReport["violations"][number]["category"],
          severity: normalizeSeverity(v?.severity),
          locationHint: String(v?.locationHint ?? "待核查段落"),
          description: String(v?.description ?? "审校检出问题"),
          fixInstruction: String(v?.fixInstruction ?? "按审校意见修订对应段落"),
        }))
      : [];

    const rawVerdict = String(parsed.verdict ?? "PASS").trim().toUpperCase();
    const verdict: AuditReport["verdict"] =
      rawVerdict === "REJECT_STRUCTURAL"
        ? "REJECT_STRUCTURAL"
        : rawVerdict === "MINOR_REVISION"
          ? "MINOR_REVISION"
          : "PASS";

    // Defensive synthesis: if verdict is non-PASS but model omitted violations array, ensure revision has concrete feedback
    if (verdict !== "PASS" && normalizedViolations.length === 0) {
      normalizedViolations.push({
        category: "continuity",
        severity: verdict === "REJECT_STRUCTURAL" ? "blocker" : "major",
        locationHint: "全章",
        description: parsed.summary ?? "审校未通过，请按摘要修订",
        fixInstruction: parsed.summary ?? "逐项排查并修复审校摘要中指出的问题",
      });
    }

    return {
      verdict,
      summary: parsed.summary ?? (verdict === "PASS" ? "审校通过" : "审校未通过"),
      violations: normalizedViolations,
      auditScore:
        typeof parsed.auditScore === "number" && Number.isFinite(parsed.auditScore)
          ? Math.max(0, Math.min(10, Math.round(parsed.auditScore * 100) / 100))
          : undefined,
      ceilingCapApplied: parsed.ceilingCapApplied
        ? String(parsed.ceilingCapApplied)
        : undefined,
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
    verifierFeedback?: string;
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
        "2. factTransitions 中的 predicate 严格限制为 9 个通用谓词（'exists_status' | 'located_at' | 'isolated_group' | 'belongs_to' | 'controls_or_holds' | 'relation' | 'knows' | 'belief' | 'personality_phase'）或已注册的 'custom_facet:<facetKey>'，严禁自造非标谓词！",
        "   - **【v6.5 存活/死亡枚举铁律】** `predicate='exists_status'` 的 `value` 严格限定为 5 个规范枚举之一：**`'alive' | 'injured' | 'incapacitated' | 'dead' | 'eliminated'`**（详细伤势或过程写进 `evidenceQuote` 或 `wikiNotes`，严禁用中文长句充当 `exists_status` 值！）。**凡正文中出现角色死亡、血条归零淘汰或被系统回收出本，必须同时输出 `exists_status: 'dead' | 'eliminated'` 与 `lifecycleUpdates: [{ entityId, lifecycle: 'deceased' }]`！**",
        "   - **【v6.5 物理阻隔持久化铁律】** 若正文发生断龙石封门、坍塌隔绝、分队失联等物理阻隔，必须为受困/分队角色写入 `predicate='isolated_group'`（`value: { groupId: '英文标识', barrier: '阻隔原因' }`）；当后续章节明确写出破壁、暗道绕行、机关重开或传送合流时，必须以 `action: 'close_only', predicate: 'isolated_group'` 关闭隔离状态！",
        "   - **【v6.5 小时级时钟与自然外号沉淀】** 若 `targetStoryTime` 含 `elapsedMinutes`（或全书为小时级封闭副本），`exitAnchor.storyTime` **必须填写数值型 `elapsedMinutes`（如 45、130）**；若正文中角色在他人对话吐槽或高光/社死事件起哄中被喊出并沿用了新外号或简称，必须输出到 `aliasAdditions: [{ entityId, alias, evidenceQuote }]`！",
        "3. **反误导铁律**：遇到分镜标注为 misdirection_framing / half_revealed_clue 或反派撒谎/烟雾弹时，**绝对禁止把表面误导写入客观 factTransitions**！角色误信的假象只能记作 predicate='belief'，悬疑烟雾弹请在 foreshadowingUpdates 中标明 isMisdirection: true 及真实底牌 underlyingTruth。",
        "4. **群演零污染铁律**：newEntities 只允许注册跨章节长期复用的核心新角色（type='character'）、新舞台地点（loc_）、新组织（org_）或核心关键信物（item_）；分镜中的 ambientCast 临时群演/路人以及一次性纸质回执/传真严禁注册进 newEntities！",
        "5. chapterDigest 必须同时填写剧情推进（oneLineHook / resolvedProblems）与情感双轴（relationshipShift / emotionalResidue）。",
        "6. 对照 userPrompt 中的 foreshadowingDirectives（mustPlant / mustHint / mustPayOff），凡在本章正文中已落地的伏笔，必须在 foreshadowingUpdates 中逐条输出对应的 'plant' | 'hint' | 'pay_off' 记录，并标注 6 阶生命周期 `revealStageAfter`（'seeded'|'noticed'|'interpreted'|'confirmed'|'acted_upon'|'metabolized'）！",
        "7. 如果某个 custom_facet:<facetKey> 要求 requireCausalEvent: true，则必须在 timelineEvents 中同步记录一条包含该 subjectId 且 facetTargetKeys 包含该 facetKey 的因果事件，且 custom_facet 的 value 必须严格取自该 facet 的 orderedValues（双主角关系轴如 intimacy 发生推进时，请同步更新双方实体或保持一致）。",
        "8. 若本章消化了 `pendingAftershockDebts` 中的重大事件余波，请在 `metabolizedAftershockIds` 中列出已消化的债务 ID；若核心人物的内在误区（misbelief）或防御模式在本章发生动摇、犯错或付出代价，请记录到 `characterArcShifts`。",
        "8. 若输入中包含 `verifierFeedback`（确定性校验驳回反馈），说明上次抽取的字段/步长或引用有误：请严格对照反馈中的当前有效值域与最大允许步长调整 `factTransitions` / `timelineEvents` / `evidenceQuote`。",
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
              setpieceKey: "若本章含大型公共场面则填唯一英文下划线标识，否则留空字符串",
              openingPattern: "开场方式",
              endingHookType: "章末钩子类型",
              tokenEstimate: 140,
            },
            exitAnchor: input.draft.exitAnchor,
            newEntities: [],
            lifecycleUpdates: [],
            aliasAdditions: [
              {
                entityId: "char_xxx",
                alias: "戏内他人对话喊出的外号或简称（无新增则输出空数组[]）",
                evidenceQuote: "摘自本章正文他人台词的原文证据",
              },
            ],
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
                shockType: "none",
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
          povConfig: input.brief.povConfig,
          targetStoryTime: input.brief.continuityAnchor.targetStoryTime,
          sceneFramings: input.brief.beats.scenes.map((s) => ({
            sceneIndex: s.sceneIndex,
            ambientCast: s.ambientCast,
            narrativeFraming: s.narrativeFraming,
            surfacePresentation: s.surfacePresentation,
            underlyingTruth: s.underlyingTruth,
          })),
          foreshadowingDirectives: input.brief.foreshadowingDirectives,
          prevExitState: input.brief.continuityAnchor.prevExitState,
          draft: input.draft,
          existingEntitiesSummary: input.existingEntitiesSummary,
          facetRegistry: input.facetRegistry,
          activeForeshadowingSummary: input.activeForeshadowingSummary,
          ...(input.verifierFeedback ? { verifierFeedback: input.verifierFeedback } : {}),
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

    // Enforce storyTime monotonicity & targetStoryTime floor from Director/Outline
    const rawExitAnchor = parsed.exitAnchor ?? input.draft.exitAnchor;
    const prevTime = input.brief.continuityAnchor.prevExitState?.storyTime;
    const targetTime = input.brief.continuityAnchor.targetStoryTime;
    const isParallel = input.brief.povConfig?.povMode === "parallel_cutaway";

    if (targetTime && rawExitAnchor.storyTime && !isParallel) {
      if (rawExitAnchor.storyTime.day < targetTime.day) {
        rawExitAnchor.storyTime.day = targetTime.day;
        rawExitAnchor.storyTime.period = targetTime.period ?? rawExitAnchor.storyTime.period;
        rawExitAnchor.storyTime.periodOrder =
          targetTime.periodOrder ?? inferStoryPeriodOrder(targetTime);
        rawExitAnchor.storyTime.label = targetTime.label;
      }
      if (!rawExitAnchor.storyTime.calendarHint && targetTime.calendarHint) {
        rawExitAnchor.storyTime.calendarHint = targetTime.calendarHint;
      }
      // Guarantee structured elapsedMinutes is populated whenever targetTime is hour/minute-tracked
      if (
        typeof rawExitAnchor.storyTime.elapsedMinutes !== "number" ||
        !Number.isFinite(rawExitAnchor.storyTime.elapsedMinutes)
      ) {
        const parsedMins = extractStoryMinutes(rawExitAnchor.storyTime);
        const targetMins = extractStoryMinutes(targetTime);
        const fallbackMins = parsedMins ?? targetMins;
        if (fallbackMins !== undefined) {
          rawExitAnchor.storyTime.elapsedMinutes = fallbackMins;
        }
      }
    }
    if (prevTime && rawExitAnchor.storyTime && !isParallel) {
      if (rawExitAnchor.storyTime.day < prevTime.day) {
        rawExitAnchor.storyTime.day = prevTime.day;
      }
      if (rawExitAnchor.storyTime.day === prevTime.day) {
        const prevMins = extractStoryMinutes(prevTime);
        const currMins = extractStoryMinutes(rawExitAnchor.storyTime);
        if (prevMins !== undefined && currMins !== undefined) {
          if (currMins < prevMins) {
            rawExitAnchor.storyTime.elapsedMinutes = prevMins;
            rawExitAnchor.storyTime.period = prevTime.period;
            rawExitAnchor.storyTime.label = prevTime.label;
          } else {
            rawExitAnchor.storyTime.elapsedMinutes = currMins;
          }
        } else {
          const prevOrder = inferStoryPeriodOrder(prevTime);
          const currOrder = inferStoryPeriodOrder(rawExitAnchor.storyTime);
          if (currOrder < prevOrder) {
            rawExitAnchor.storyTime.period = prevTime.period;
            rawExitAnchor.storyTime.periodOrder = prevOrder;
            rawExitAnchor.storyTime.label = prevTime.label;
          }
        }
      }
    }

    const ambientNames = new Set(
      input.brief.beats.scenes.flatMap((s) => s.ambientCast ?? []).map((n) => n.trim()),
    );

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
        .filter(
          (e) =>
            !isDisposablePaperArtifactName(e.id, e.canonicalName) &&
            !ambientNames.has(e.canonicalName.trim()),
        ),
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
      aliasAdditions: (Array.isArray(parsed.aliasAdditions)
        ? parsed.aliasAdditions
        : []
      )
        .map((a: any) => ({
          entityId: String(a?.entityId ?? "").trim(),
          alias: String(a?.alias ?? "").trim(),
          evidenceQuote: String(a?.evidenceQuote ?? "").trim(),
        }))
        .filter(
          (a) =>
            a.entityId.length > 0 &&
            a.alias.length >= 2 &&
            a.alias.length <= 20 &&
            a.evidenceQuote.length > 0 &&
            !a.alias.includes("无新增"),
        ),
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
        ...(ev.shockType ? { shockType: ev.shockType } : {}),
        facetTargetKeys: Array.isArray(ev.facetTargetKeys)
          ? ev.facetTargetKeys
          : [],
      })),
      factTransitions: (Array.isArray(parsed.factTransitions)
        ? parsed.factTransitions
        : []
      ).map((ft) => {
        const normPred = normalizeCanonicalPredicate(ft.predicate, facetsByKey);
        let value = ft.value;
        if (normPred === "exists_status") {
          const normVital = normalizeCanonicalVitalStatus(value);
          if (normVital) {
            value = normVital;
          }
        }
        return {
          ...ft,
          action: ft.action ?? "upsert_and_close_previous",
          predicate: normPred,
          value,
          evidenceQuote:
            ft.evidenceQuote && ft.evidenceQuote.trim().length > 0
              ? ft.evidenceQuote
              : input.draft.content.slice(0, 80),
        };
      }),
      foreshadowingUpdates: rawFsUpdates,
      wikiNotes: Array.isArray(parsed.wikiNotes) ? parsed.wikiNotes : [],
      observedDeltas: Array.isArray(parsed.observedDeltas)
        ? (parsed.observedDeltas as ObservedStateDelta[])
        : undefined,
      metabolizedAftershockIds: Array.isArray(parsed.metabolizedAftershockIds)
        ? parsed.metabolizedAftershockIds.map(String)
        : undefined,
      characterArcShifts: Array.isArray(parsed.characterArcShifts)
        ? parsed.characterArcShifts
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
    salienceHints?: Array<{ id: string; salience: number; keepActive: boolean }>;
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<DreamingProposal> {
    const parsed = await this.runIsolatedStructuredJson<Partial<DreamingProposal>>({
      role: "dreamer",
      baseSystemPrompt: [
        "你是超长篇小说离线睡眠整理引擎 (Dreamer)。执行：1.超长伏笔生命周期巡检 2.人物性格阶段定版与 Wiki 压实 3.旧舞台/旧卷退场活跃角色降级为 dormant（主动遗忘，**严禁把已死亡/已淘汰的 deceased 角色改回 dormant 或 active！**） 4.对账物品/关系（**reconciledFactTransitions 中 predicate='exists_status' 严禁写中文长句，必须严格限定为 'alive'|'injured'|'incapacitated'|'dead'|'eliminated'，详细经历写进 compactedWikiPages！**） 5.尺度与战力防通胀审计 (scaleInflationAlerts) 6.生成不可变 ArcSummary（及卷末 VolumeSummary，需附结构化宏观桥段指纹 archetypeSignature 防止跨卷结构同构）。只输出合法的 DreamingProposal JSON：",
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
          ...(input.salienceHints?.length
            ? { salienceHints: input.salienceHints }
            : {}),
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
