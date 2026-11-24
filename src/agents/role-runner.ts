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
  ChapterMemoryProposal,
  CompiledContextBundle,
  ConstitutionRecord,
  CrystallizedBlueprintDraft,
  DormantForeshadowingAlert,
  DreamingProposal,
  EntityRecord,
  FacetDefinition,
  ForeshadowingRecord,
  IdeationTurnRecord,
  ProseQualityReport,
  StyleEditProposal,
  TimelineEventRecord,
  WikiPageRecord,
} from "../domain/index.js";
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
    const raw = await this.runIsolatedAgent({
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

    const parsed = extractStructuredJson<{
      agentReply?: string;
      intentDelta?: Partial<AuthorIntentDelta>;
    }>(raw, "ideation");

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
    const raw = await this.runIsolatedAgent({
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

    const draft = extractStructuredJson<Partial<CrystallizedBlueprintDraft>>(
      raw,
      "crystallizer",
    );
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
      seedFacts: (Array.isArray(draft.seedFacts) ? draft.seedFacts : []).map(
        (f, idx) => ({
          ...f,
          id: f.id ?? `fact_seed_${idx}`,
          validFromChapter: f.validFromChapter ?? effectiveFromChapter,
          validToChapter: null,
          provenance: {
            sourceChapter:
              f.provenance?.sourceChapter ?? effectiveFromChapter,
            evidenceQuote: f.provenance?.evidenceQuote ?? "立项初始基线设定",
          },
        }),
      ),
      seedForeshadowing: (Array.isArray(draft.seedForeshadowing)
        ? draft.seedForeshadowing
        : []
      ).map((fs, idx) => ({
        ...fs,
        id: fs.id ?? `fs_seed_${idx}`,
        plantedChapter: fs.plantedChapter ?? effectiveFromChapter,
        involvedEntityIds: Array.isArray(fs.involvedEntityIds)
          ? fs.involvedEntityIds
          : [],
        status: fs.status ?? "open",
        priority: fs.priority ?? "main_plot",
        updates: Array.isArray(fs.updates) ? fs.updates : [],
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
    const raw = await this.runIsolatedAgent({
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

    const report = extractStructuredJson<Partial<CanonConflictReport>>(
      raw,
      "canonReAuditor",
    );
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

    const raw = await this.runIsolatedAgent({
      role: "director",
      baseSystemPrompt: [
        "你是超长篇小说单章总导演。根据常驻铁律、ActiveIndex、当前卷幕目标、上一章结尾定格锚点与反套路冷却雷达，输出严格的 ChapterBrief JSON（只输出合法 JSON）。",
        "注意：participantIds 与 currentLocationId 必须使用 ActiveIndex 中已存在的实体 ID（如 char_xxx, loc_xxx）。",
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

    const parsed = extractStructuredJson<Partial<ChapterBrief>>(raw, "director");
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
        "1. 你的核心任务是写出情节抓人、文风沉浸的高质量正文。本章正文必须充分展开，目标篇幅 2200 ~ 2800 字（中心 2500 字）。多写人物具体的肢体动作、环境感官与对话交锋，严禁提纲式概括剧情！",
        "2. 语言与文风禁忌：坚决摒弃病态精确的毫米/厘米级数字测量与钟点报时；坚决避免'仿佛'、'深吸一口气'、'眼底闪过一丝'、'嘴角微扬'、'倒吸凉气'等典型AI口癖；严禁使用'不是……而是……'说教转折句式。",
        "3. 人物对话必须有潜台词与情绪试探，不直接汇报心理结论；严格遵守信息差红线，未知秘密的角色绝不能流露全知视角。",
        "4. 如需核对未展开的极少数设定，最多只允许调用 1 次工具查询；查阅后必须立即开始写正文，绝不可连续多次查询！",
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
    return {
      title: parsed.title ?? input.brief.chapterTarget.workingTitle,
      content,
      wordCount: content.length,
      exitAnchor: parsed.exitAnchor ?? {
        locationId: input.brief.activeStageMap.currentLocationId,
        presentEntityIds:
          input.brief.beats.scenes[input.brief.beats.scenes.length - 1]
            ?.participantIds ?? [],
        ongoingAction: "章节收束",
        emotionalTone: "悬念未决",
        lastLineOrMoment: content.slice(-80),
        storyTime: {
          day:
            (input.brief.continuityAnchor.prevExitState?.storyTime.day ?? 0) +
            1,
          period: "夜晚",
          label: "夜",
        },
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

    const raw = await this.runIsolatedAgent({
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

    const parsed = extractStructuredJson<Partial<StyleEditProposal>>(
      raw,
      "styleEditor",
    );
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
    const raw = await this.runIsolatedAgent({
      role: "auditor",
      baseSystemPrompt: [
        "你是负责把关长篇小说逻辑连续性的审校官。你的核心职责是防止设定穿帮与恶性崩坏。",
        "【判决准则（极其重要）】",
        "1. 优先通过原则：超长篇小说追求稳步推进。只要草稿没有出现：已死之人行动、直接违反铁律/战力天花板、严重人物出戏崩坏(OOC)、或在对话中严重剧透信息差秘密等致命硬伤，verdict 必须判定为 PASS！普通的文笔润色建议、修辞偏好或轻微节奏快慢绝不可作为驳回理由（可写入 summary 供作者参考，但 verdict 仍给 PASS）。",
        "2. 仅当存在必须修正的硬性违规时，才判定为 MINOR_REVISION，并在 violations 中指明修改点（severity 标为 major 或 blocker）。",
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

    const parsed = extractStructuredJson<Partial<AuditReport>>(raw, "auditor");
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
    const raw = await this.runIsolatedAgent({
      role: "extractor",
      baseSystemPrompt: [
        "你是超长篇小说时序状态与记忆抽取器。从已通过审校的本章终稿中抽取 ChapterMemoryProposal JSON（只输出合法 JSON）。",
        "铁律：",
        "1. 所有 factTransitions 与 foreshadowingUpdates 必须附带真实的原文引用 evidenceQuote（严禁留空）。",
        "2. factTransitions 中的 subjectId / objectEntityId 必须是 existingEntitiesSummary 中的合法实体 ID 或你在 newEntities 中新增注册的实体 ID。",
        "3. 如果某个 custom_facet:<facetKey> 要求 requireCausalEvent: true，则必须在 timelineEvents 中同步记录一条包含该 subjectId 且 facetTargetKeys 包含该 facetKey 的因果事件，且 custom_facet 的 value 必须严格取自该 facet 的 orderedValues（不得跨多级跳变或超出本卷上限）。",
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
              foreshadowingTouchedIds: [],
              tropeTags: ["桥段标签"],
              openingPattern: "开场方式",
              endingHookType: "章末钩子类型",
              tokenEstimate: 120,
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
            foreshadowingUpdates: [],
            wikiNotes: [
              {
                entityId: "char_xxx",
                appendObservation: "本章展现的人物新细节或心理动态",
              },
            ],
          },
          null,
          2,
        ),
      ].join("\n"),
      userPrompt: JSON.stringify(
        {
          chapterTarget: input.brief.chapterTarget,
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

    const parsed = extractStructuredJson<Partial<ChapterMemoryProposal>>(
      raw,
      "extractor",
    );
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
        foreshadowingTouchedIds: Array.isArray(
          parsed.chapterDigest?.foreshadowingTouchedIds,
        )
          ? parsed.chapterDigest.foreshadowingTouchedIds
          : [],
        tropeTags: Array.isArray(parsed.chapterDigest?.tropeTags)
          ? parsed.chapterDigest.tropeTags
          : [],
        openingPattern: parsed.chapterDigest?.openingPattern ?? "",
        endingHookType: parsed.chapterDigest?.endingHookType ?? "",
        tokenEstimate: parsed.chapterDigest?.tokenEstimate ?? 120,
      },
      exitAnchor: parsed.exitAnchor ?? input.draft.exitAnchor,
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
          return {
            id,
            canonicalName,
            type: (e["type"] as EntityRecord["type"] | undefined) ?? "character",
            tier: (e["tier"] as EntityRecord["tier"] | undefined) ?? "supporting",
            lifecycle: (e["lifecycle"] as EntityRecord["lifecycle"] | undefined) ?? "active",
            aliases: Array.isArray(e["aliases"]) ? (e["aliases"] as string[]) : [],
            homeRegionId: e["homeRegionId"] as string | undefined,
            firstSeenChapter: (e["firstSeenChapter"] as number | undefined) ?? chNum,
            lastSeenChapter: (e["lastSeenChapter"] as number | undefined) ?? chNum,
            briefCard: (e["briefCard"] as string | undefined) ?? canonicalName,
          };
        }),
      lifecycleUpdates: Array.isArray(parsed.lifecycleUpdates)
        ? parsed.lifecycleUpdates
        : [],
      timelineEvents: (Array.isArray(parsed.timelineEvents)
        ? parsed.timelineEvents
        : []
      ).map((ev, idx) => ({
        id: ev.id ?? `ev_ch${chNum}_${idx + 1}`,
        chapter: chNum,
        storyTime: ev.storyTime ?? input.draft.exitAnchor.storyTime,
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
        evidenceQuote:
          ft.evidenceQuote && ft.evidenceQuote.trim().length > 0
            ? ft.evidenceQuote
            : input.draft.content.slice(0, 80),
      })),
      foreshadowingUpdates: (Array.isArray(parsed.foreshadowingUpdates)
        ? parsed.foreshadowingUpdates
        : []
      ).map((fs) => ({
        ...fs,
        evidenceQuote:
          fs.evidenceQuote && fs.evidenceQuote.trim().length > 0
            ? fs.evidenceQuote
            : input.draft.content.slice(0, 80),
      })),
      wikiNotes: Array.isArray(parsed.wikiNotes) ? parsed.wikiNotes : [],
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
    const raw = await this.runIsolatedAgent({
      role: "dreamer",
      baseSystemPrompt: [
        "你是超长篇小说离线睡眠整理引擎 (Dreamer)。执行：1.超长伏笔生命周期巡检 2.人物性格阶段定版与 Wiki 压实 3.旧舞台角色降级为 dormant（主动遗忘） 4.对账物品/关系 5.尺度与战力防通胀审计 (scaleInflationAlerts) 6.生成不可变 ArcSummary。只输出合法的 DreamingProposal JSON：",
        JSON.stringify(
          {
            chapterRange: input.chapterRange,
            dormantAlerts: input.dormantAlerts,
            abandonedForeshadowingIds: [],
            hintUpgrades: [],
            lifecycleChanges: [],
            reconciledFactTransitions: [],
            compactedWikiPages: [],
            scaleInflationAlerts: [
              {
                facetOrDimension: "属性或战力维度",
                observedTrend: "近期变化趋势观察",
                lateralTensionDirective: "下一阶段横向张力建议",
              },
            ],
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

    const parsed = extractStructuredJson<Partial<DreamingProposal>>(
      raw,
      "dreamer",
    );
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
      lifecycleChanges: Array.isArray(parsed.lifecycleChanges)
        ? parsed.lifecycleChanges
        : [],
      reconciledFactTransitions: Array.isArray(parsed.reconciledFactTransitions)
        ? parsed.reconciledFactTransitions
        : [],
      compactedWikiPages: Array.isArray(parsed.compactedWikiPages)
        ? parsed.compactedWikiPages
        : [],
      scaleInflationAlerts: Array.isArray(parsed.scaleInflationAlerts)
        ? parsed.scaleInflationAlerts
        : [],
      arcSummary: parsed.arcSummary,
      volumeSummary: parsed.volumeSummary,
    };
  }
}
