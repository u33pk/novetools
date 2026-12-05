import { randomUUID } from "node:crypto";
import type { AgentOptions, AgentTool } from "@earendil-works/pi-agent-core";
import type {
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
  StateDeltaSpec,
  StoryTimeCoordinate,
  StyleEditProposal,
  TemporalFactRecord,
  TimeFlowMode,
  TimeHorizonSpec,
  TimelineEventRecord,
  TruthBibleRecord,
  WikiPageRecord,
  WritersRoomCritiqueReport,
  WritersRoomSideCritique,
} from "../../domain/index.js";
import { extractStoryMinutes, inferStoryPeriodOrder } from "../../memory/index.js";
import {
  inferCanonicalEntityType,
  isDisposablePaperArtifactName,
  normalizeCanonicalPredicate,
  normalizeCanonicalVitalStatus,
} from "../../storage/index.js";
import type { AgentRuntimeInvoker, RoleStreamObserver } from "../agent-invoker.js";

export class AutopilotReviewRoles {
  constructor(private readonly invoker: AgentRuntimeInvoker) {}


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
    const parsed = await this.invoker.runIsolatedStructuredJson<{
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
    const parsed = await this.invoker.runIsolatedStructuredJson<{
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
        "2. 人物圈是否单薄？按作者指定的 narrativeFocus 检查生活圈配角是否足够，配角人数多不等于群像，禁止把单主角故事扩成群像。",
        "3. 节奏基调是否落入苦情/工业糖精/降智套路？",
        "4. 立项深度复核（depthOverride）：参考 triage.workstreams 与建议。只有需要公平误导/盲测推理或独立多方势力红队时才确认 'writers_room'；严格规则、长程成长或大量配角可以走 'light + 对应门禁'，不得仅因 >=12 人、300 章或题材关键词强制编剧室。",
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


  async runSimulatedAuthorTruthBibleReview(input: {
    seedInput: string;
    truthBible: TruthBibleRecord;
    critiqueReports: WritersRoomCritiqueReport[];
    signal?: AbortSignal;
    onStream?: RoleStreamObserver;
  }): Promise<{ approved: boolean; feedback: string }> {
    const parsed = await this.invoker.runIsolatedStructuredJson<{
      approved?: boolean;
      feedback?: string;
    }>({
      role: "simulatedAuthor",
      baseSystemPrompt: [
        "你是无人值守模式下的『模拟人类小说作者』，正在审阅对抗编剧室定稿的《机制与真相圣经》。",
        "检查要点：1) 各方势力的诉求、暗线与内部裂痕是否都立得住且互有博弈？2) 核心世界规则/议程机制是否真正用来制造信息差与反转杠杆？3) 盲测侦探是否验证了误导生效且线索公平可推？4) 角色与势力槽位是否性格各异且覆盖作者要求的规模与拓扑？",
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
    const parsed = await this.invoker.runIsolatedStructuredJson<{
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
    const parsed = await this.invoker.runIsolatedStructuredJson<{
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
    const parsed = await this.invoker.runIsolatedStructuredJson<{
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
}
