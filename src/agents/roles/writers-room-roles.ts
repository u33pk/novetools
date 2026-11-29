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

export class WritersRoomRoles {
  constructor(private readonly invoker: AgentRuntimeInvoker) {}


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
    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<TruthBibleRecord>>({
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
    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<WritersRoomSideCritique>>({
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
    const blindAttempt = await this.invoker.runIsolatedStructuredJson<{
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
    const graded = await this.invoker.runIsolatedStructuredJson<{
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
}
