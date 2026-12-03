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

export class MemoryConsolidationRoles {
  constructor(private readonly invoker: AgentRuntimeInvoker) {}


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
    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<ChapterMemoryProposal>>({
      role: "extractor",
      baseSystemPrompt: [
        "你是超长篇小说时序状态与记忆抽取器。从已通过审校的本章终稿中抽取 ChapterMemoryProposal JSON（只输出合法 JSON）。",
        "铁律：",
        "1. 所有 factTransitions 与 foreshadowingUpdates 必须附带真实的原文引用 evidenceQuote（严禁留空）。",
        "2. factTransitions 中的 predicate 严格限制为 10 个通用谓词（'exists_status' | 'located_at' | 'isolated_group' | 'belongs_to' | 'part_of' | 'controls_or_holds' | 'relation' | 'knows' | 'belief' | 'personality_phase'）或已注册的 'custom_facet:<facetKey>'，严禁自造非标谓词！",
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
          ...(input.brief.activeIsolatedGroups &&
          input.brief.activeIsolatedGroups.length > 0
            ? {
                activeIsolatedGroupsBeforeChapter:
                  input.brief.activeIsolatedGroups,
                isolatedGroupClosureHint:
                  "若本章正文已明确写出上述隔离组成员解除封锁、通过旁路/通道走出隔离区或与外界合法合流，务必为对应 subjectId 输出 { action: 'close_only', subjectId, predicate: 'isolated_group', value: 'released', evidenceQuote: '正文解封/合流原句' } 以关闭旧隔离状态！",
              }
            : {}),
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
    const parsed = await this.invoker.runIsolatedStructuredJson<Partial<DreamingProposal>>({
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
              archetypeSignature: {
                environmentArchetype: "核心环境/舞台类型（简短概括）",
                antagonistArchetype: "核心对手原型",
                coreResolutionPattern: "本幕真正破局的核心手段（开放描述，15-40字，供后续反同构避重）",
                highFreqMechanicTerms: ["本幕高频出现的战术词或核心道具词1", "高频词2"],
                climaxMechanism: "终局兑现方式简述",
              },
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
