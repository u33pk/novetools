import type {
  AftershockDebt,
  BriefCandidateSnapshot,
  BriefGateReport,
  BriefGateViolation,
  CanonicalDetailLock,
  ChapterBrief,
  ChapterOutlineCard,
  ChapterRunRecord,
  ForeshadowingRecord,
  NarrativeObligation,
  SceneAction,
  SceneExperienceGoal,
} from "../domain/index.js";
import type { TypedDecisionProvider } from "../decision/index.js";

export interface DirectorBriefGateInput {
  brief: ChapterBrief;
  foreshadowing: ForeshadowingRecord[];
  aftershockDebts: AftershockDebt[];
  obligations: NarrativeObligation[];
  canonicalDetailLocks: CanonicalDetailLock[];
  entityIds?: Set<string>;
  entityNames?: Record<string, string>;
  stageIds?: Set<string>;
  suppressedEntityIds?: Set<string>;
  prePlannedCard?: ChapterOutlineCard;
}

const VALID_GOALS = new Set<SceneExperienceGoal>([
  "advance_plot",
  "expose_character",
  "deepen_bond",
  "moral_choice",
  "process_aftershock",
  "slice_of_life",
  "duel",
  "farewell",
]);
const VALID_ACTIONS = new Set([
  "conceal",
  "destroy",
  "injure",
  "transfer",
  "inspect",
  "send",
  "disclose",
]);
const VALID_MODES = new Set(["close_up", "selective", "skeletal", "ellipsis"]);

const BODY_FACETS: Record<string, { side: "left" | "right"; facet: string }> = {
  right_hand_back: { side: "right", facet: "right_hand_back" },
  left_hand_back: { side: "left", facet: "left_hand_back" },
  right_hand: { side: "right", facet: "right_hand" },
  left_hand: { side: "left", facet: "left_hand" },
};

function bodyFacet(value: string | undefined): {
  side?: "left" | "right";
  facet?: string;
} {
  return value ? (BODY_FACETS[value] ?? {}) : {};
}

function hasActionableViolations(report: BriefGateReport): boolean {
  return report.violations.some(
    (violation) => violation.severity === "blocker" || violation.severity === "major",
  );
}

export function requiresBriefStructuralRepair(report: BriefGateReport): boolean {
  return report.violations.some(
    (violation) =>
      violation.repairScope === "structural_replan" &&
      (violation.severity === "blocker" || violation.severity === "major"),
  );
}

export function validateDirectorBrief(
  input: DirectorBriefGateInput,
): BriefGateReport {
  const { brief } = input;
  const chapterNumber = brief.chapterTarget.chapterNumber;
  const violations: BriefGateViolation[] = [];
  const add = (
    code: string,
    severity: BriefGateViolation["severity"],
    repairScope: BriefGateViolation["repairScope"],
    path: string,
    message: string,
    suggestion: string,
  ) => {
    violations.push({ code, severity, repairScope, path, message, suggestion });
  };
  const scenes = brief.beats?.scenes ?? [];
  const deltas = brief.plannedDeltas ?? [];
  const sceneIndexes = new Set<number>();
  const deltaIds = new Set<string>();
  const [minimumWords, maximumWords] = brief.chapterTarget.targetWordRange;

  if (!Number.isFinite(minimumWords) || !Number.isFinite(maximumWords) || minimumWords <= 0 || maximumWords < minimumWords) {
    add(
      "WORD_RANGE_INVALID",
      "major",
      "structural_replan",
      "chapterTarget.targetWordRange",
      `字数区间无效：${minimumWords}~${maximumWords}`,
      "重新分配可执行的全章字数区间",
    );
  }
  if (scenes.length === 0) {
    add(
      "SCENES_EMPTY",
      "blocker",
      "structural_replan",
      "beats.scenes",
      "未生成任何场景",
      "重新生成包含可执行动作的完整分镜",
    );
  }
  if (
    input.prePlannedCard?.pacingRole &&
    brief.chapterTarget.pacingRole !== input.prePlannedCard.pacingRole &&
    !brief.contractOverrideReason?.trim()
  ) {
    add(
      "PACING_CONTRACT_CHANGED",
      "major",
      "structural_replan",
      "chapterTarget.pacingRole",
      `章卡要求 ${input.prePlannedCard.pacingRole}，分镜改为 ${brief.chapterTarget.pacingRole}`,
      "恢复章卡节奏定位，或提供可验证的三轨覆盖理由",
    );
  }
  if (
    input.prePlannedCard?.emotionTarget?.intensity !== undefined &&
    brief.emotionTarget?.intensity !== input.prePlannedCard.emotionTarget.intensity &&
    !brief.contractOverrideReason?.trim()
  ) {
    add(
      "EMOTION_CONTRACT_CHANGED",
      "major",
      "structural_replan",
      "emotionTarget.intensity",
      `章卡情绪强度 ${input.prePlannedCard.emotionTarget.intensity}，分镜为 ${brief.emotionTarget?.intensity}`,
      "恢复本章情绪强度，不得擅自降级高潮或余波",
    );
  }

  const realization = new Map<string, Set<number>>();
  const registerDelta = (deltaId: string, sceneIndex: number, path: string) => {
    if (!deltaIds.has(deltaId)) {
      add(
        "UNKNOWN_DELTA_REFERENCE",
        "major",
        "objective_patch",
        path,
        `引用了不存在的 Delta ${deltaId}`,
        "改为 plannedDeltas 中已声明的 ID，或补充对应 Delta",
      );
      return;
    }
    const indexes = realization.get(deltaId) ?? new Set<number>();
    indexes.add(sceneIndex);
    realization.set(deltaId, indexes);
  };

  for (const [deltaIndex, delta] of deltas.entries()) {
    if (!delta.id?.trim()) {
      add(
        "DELTA_ID_MISSING",
        "major",
        "objective_patch",
        `plannedDeltas[${deltaIndex}].id`,
        "Delta 缺少稳定 ID",
        "补齐唯一 Delta ID",
      );
      continue;
    }
    if (deltaIds.has(delta.id)) {
      add(
        "DELTA_ID_DUPLICATE",
        "major",
        "objective_patch",
        `plannedDeltas[${deltaIndex}].id`,
        `Delta ID ${delta.id} 重复`,
        "确保每个 Delta ID 唯一",
      );
    }
    deltaIds.add(delta.id);
    for (const [field, value] of [
      ["fromState", delta.fromState],
      ["toState", delta.toState],
    ] as const) {
      if (!value?.trim() || value.trim().toLowerCase() === "undefined") {
        add(
          "DELTA_STATE_UNDEFINED",
          "major",
          "objective_patch",
          `plannedDeltas[${deltaIndex}].${field}`,
          `${delta.id} 的 ${field} 为空或为 undefined`,
          "填写明确可验证的状态，不允许 undefined",
        );
      }
    }
    for (const sceneIndex of delta.realizedBySceneIndexes ?? []) {
      if (!scenes.some((scene) => scene.sceneIndex === sceneIndex)) {
        add(
          "DELTA_SCENE_MISSING",
          "major",
          "objective_patch",
          `plannedDeltas[${deltaIndex}].realizedBySceneIndexes`,
          `${delta.id} 指向不存在的场景 ${sceneIndex}`,
          "修正场景编号，或补充真正兑现该 Delta 的场景",
        );
      } else {
        registerDelta(delta.id, sceneIndex, `plannedDeltas[${deltaIndex}]`);
      }
    }
  }

  const objectLocations = new Map<string, string>();
  const destroyedTargets = new Set<string>();
  for (const [sceneIndex, scene] of scenes.entries()) {
    const path = `beats.scenes[${sceneIndex}]`;
    if (sceneIndexes.has(scene.sceneIndex)) {
      add(
        "SCENE_INDEX_DUPLICATE",
        "major",
        "objective_patch",
        `${path}.sceneIndex`,
        `场景编号 ${scene.sceneIndex} 重复`,
        "确保场景编号唯一且顺序正确",
      );
    }
    sceneIndexes.add(scene.sceneIndex);
    if (!VALID_GOALS.has(scene.primaryExperienceGoal ?? "advance_plot")) {
      add(
        "SCENE_GOAL_INVALID",
        "major",
        "objective_patch",
        `${path}.primaryExperienceGoal`,
        `非法场景目标 ${scene.primaryExperienceGoal}`,
        "使用注册的场景体验目标枚举",
      );
    }
    if (!scene.locationId?.trim()) {
      add(
        "SCENE_LOCATION_MISSING",
        "major",
        "single_scene",
        `${path}.locationId`,
        `场景 ${scene.sceneIndex} 缺少地点`,
        "补齐实际舞台 ID，不得用场景标签代替移动过程",
      );
    } else if (input.stageIds && !input.stageIds.has(scene.locationId)) {
      add(
        "SCENE_LOCATION_UNKNOWN",
        "major",
        "single_scene",
        `${path}.locationId`,
        `场景 ${scene.sceneIndex} 使用未注册舞台 ${scene.locationId}`,
        "改用已注册舞台，或先补充舞台定义",
      );
    }
    if (!scene.descriptionPlan?.focalDetail?.trim()) {
      add(
        "FOCAL_DETAIL_MISSING",
        "major",
        "single_scene",
        `${path}.descriptionPlan.focalDetail`,
        `场景 ${scene.sceneIndex} 缺少唯一焦点`,
        "指定一个能改变动作、画面或关系的焦点",
      );
    }
    if (!scene.descriptionPlan?.stopWhen?.trim()) {
      add(
        "STOP_WHEN_MISSING",
        "major",
        "single_scene",
        `${path}.descriptionPlan.stopWhen`,
        `场景 ${scene.sceneIndex} 缺少收镜点`,
        "写明达到哪个动作或信息后立即收镜",
      );
    }
    if (!VALID_MODES.has(scene.descriptionPlan?.descriptionMode ?? "")) {
      add(
        "DESCRIPTION_MODE_INVALID",
        "major",
        "objective_patch",
        `${path}.descriptionPlan.descriptionMode`,
        `非法详略模式 ${scene.descriptionPlan?.descriptionMode}`,
        "使用 close_up/selective/skeletal/ellipsis",
      );
    }
    if (!Number.isFinite(scene.weightRatio) || scene.weightRatio <= 0) {
      add(
        "SCENE_WEIGHT_INVALID",
        "major",
        "single_scene",
        `${path}.weightRatio`,
        `场景 ${scene.sceneIndex} 权重无效`,
        "使用大于 0 的场景权重",
      );
    }

    const participants = new Set([
      ...(scene.participantIds ?? []),
      ...(scene.focusCastIds ?? []),
    ]);
    for (const entityId of participants) {
      if (input.entityIds && !input.entityIds.has(entityId)) {
        add(
          "PARTICIPANT_UNKNOWN",
          "major",
          "objective_patch",
          `${path}.participantIds`,
          `场景 ${scene.sceneIndex} 引用了未知实体 ${entityId}`,
          "改用已注册实体 ID，临时人物放 ambientCast",
        );
      }
      if (input.suppressedEntityIds?.has(entityId)) {
        add(
          "SUPPRESSED_ENTITY_PRESENT",
          "major",
          "single_scene",
          `${path}.participantIds`,
          `场景 ${scene.sceneIndex} 安排了冷却期禁入实体 ${entityId}`,
          "移除该实体及其动机/台词，或安排合法替代人物",
        );
      }
    }
    for (const deltaId of scene.fulfillsDeltaIds ?? []) {
      registerDelta(deltaId, scene.sceneIndex, `${path}.fulfillsDeltaIds`);
    }

    for (const [actionIndex, action] of (scene.actions ?? []).entries()) {
      const actionPath = `${path}.actions[${actionIndex}]`;
      validateAction({
        action,
        actionPath,
        sceneLocationId: scene.locationId,
        sceneParticipantIds: scene.participantIds ?? [],
        chapterNumber,
        brief,
        input,
        add,
        objectLocations,
        destroyedTargets,
        registerDelta,
      });
    }
  }

  for (const [deltaIndex, delta] of deltas.entries()) {
    if (!(realization.get(delta.id)?.size)) {
      add(
        "DELTA_WITHOUT_SCENE",
        "major",
        "structural_replan",
        `plannedDeltas[${deltaIndex}]`,
        `${delta.id} 只在计划中声明，没有对应场景或核心动作兑现`,
        "在 realizedBySceneIndexes、scene.fulfillsDeltaIds 或 action.fulfillsDeltaIds 中建立真实映射",
      );
    }
  }

  const foreshadowingById = new Map(input.foreshadowing.map((record) => [record.id, record]));
  for (const [index, directive] of brief.foreshadowingDirectives.mustPayOff.entries()) {
    const id = directive.foreshadowingId;
    if (!id) {
      add(
        "FORESHADOWING_ID_MISSING",
        "major",
        "objective_patch",
        `foreshadowingDirectives.mustPayOff[${index}]`,
        "兑现指令缺少伏笔 ID",
        "关联已注册伏笔，禁止自造无法追踪的 ID",
      );
      continue;
    }
    const record = foreshadowingById.get(id);
    if (!record) {
      add(
        "FORESHADOWING_UNKNOWN",
        "major",
        "objective_patch",
        `foreshadowingDirectives.mustPayOff[${index}]`,
        `兑现未知伏笔 ${id}`,
        "改用伏笔台账中的真实 ID",
      );
      continue;
    }
    const minimum = directive.expectedPayoffWindow?.[0] ?? record.expectedPayoffMinChapter;
    if (minimum !== undefined && chapterNumber < minimum) {
      add(
        "FORESHADOWING_TOO_EARLY",
        "blocker",
        "structural_replan",
        `foreshadowingDirectives.mustPayOff[${index}]`,
        `${id} 计划在第 ${minimum} 章后才允许兑现，当前为第 ${chapterNumber} 章`,
        "将 mustPayOff 降级为 mustHint/mustPlant，禁止提前烧掉揭示窗口",
      );
    }
  }
  const maxNewClues = brief.readerLoadBudget?.maxNewCoreClues;
  if (maxNewClues !== undefined && brief.foreshadowingDirectives.mustPlant.length > maxNewClues) {
    add(
      "NEW_CLUE_BUDGET_EXCEEDED",
      "major",
      "structural_replan",
      "foreshadowingDirectives.mustPlant",
      `新核心线索 ${brief.foreshadowingDirectives.mustPlant.length} 条，超过预算 ${maxNewClues}`,
      "减少本章新核心线索，旧线索只能改变意义不能重播",
    );
  }

  const sceneObligations = new Set(
    scenes.flatMap((scene) => scene.fulfillsObligationIds ?? []),
  );
  const knownObligationIds = new Set([
    ...input.aftershockDebts.map((debt) => debt.id),
    ...input.obligations.map((obligation) => obligation.obligationId),
  ]);
  for (const scene of scenes) {
    for (const obligationId of scene.fulfillsObligationIds ?? []) {
      if (!knownObligationIds.has(obligationId)) {
        add(
          "UNKNOWN_OBLIGATION_REFERENCE",
          "major",
          "objective_patch",
          `beats.scenes[${scene.sceneIndex}].fulfillsObligationIds`,
          `场景 ${scene.sceneIndex} 引用了未登记欠账 ${obligationId}`,
          "改用当前余波/欠账台账中的真实 ID，不得自造销账记录",
        );
      }
      const debt = input.aftershockDebts.find((item) => item.id === obligationId);
      const participants = new Set([
        ...scene.participantIds,
        ...(scene.focusCastIds ?? []),
      ]);
      if (
        debt &&
        debt.affectedEntityIds.length > 0 &&
        !debt.affectedEntityIds.some((id) => participants.has(id))
      ) {
        add(
          "AFTERSHOCK_WRONG_SCENE",
          "major",
          "structural_replan",
          `beats.scenes[${scene.sceneIndex}].fulfillsObligationIds`,
          `余波 ${obligationId} 被挂到没有受影响人物的替代场景`,
          "至少保留一名真实受影响人物，演出反应、两难或选择；不能只换路人执行动作",
        );
      }
    }
  }
  const deferred = new Map<string, { obligationId: string; reason: string; carryToChapter: number }>();
  for (const [index, item] of (brief.deferredObligations ?? []).entries()) {
    const path = `deferredObligations[${index}]`;
    if (!item.obligationId?.trim()) {
      add(
        "DEFERRED_OBLIGATION_INVALID",
        "major",
        "objective_patch",
        `${path}.obligationId`,
        "延期缺少 obligationId",
        "使用 obligationId 关联真实余波/欠账；兼容的 id 输入必须先归一化",
      );
    } else if (!knownObligationIds.has(item.obligationId)) {
      add(
        "DEFERRED_OBLIGATION_UNTRACKED",
        "minor",
        "objective_patch",
        `${path}.obligationId`,
        `${item.obligationId} 是未来承接意图，不是当前余波/欠账台账 ID`,
        "可以保留剧情桥承接说明，但它不能豁免任何真实到期欠账；如需延期到期项必须关联台账 ID",
      );
    }
    if (!Number.isInteger(item.carryToChapter) || item.carryToChapter <= chapterNumber) {
      add(
        "DEFERRED_OBLIGATION_INVALID",
        "major",
        "objective_patch",
        `${path}.carryToChapter`,
        `延期承接章 ${item.carryToChapter} 不晚于当前章 ${chapterNumber}`,
        "指定真正晚于本章的承接章，不得用本章延期绕过兑现",
      );
    }
    if (!item.reason?.trim()) {
      add(
        "DEFERRED_OBLIGATION_INVALID",
        "major",
        "objective_patch",
        `${path}.reason`,
        "延期缺少剧情内理由",
        "说明为什么此时无法兑现，以及后续由谁承担",
      );
    }
    if (item.obligationId?.trim() && !deferred.has(item.obligationId)) {
      deferred.set(item.obligationId, item);
    }
  }
  const addressed = new Set(brief.addressedObligationIds ?? []);
  for (const obligationId of addressed) {
    if (!sceneObligations.has(obligationId)) {
      add(
        "AFTERSHOCK_DECLARED_WITHOUT_SCENE",
        "major",
        "structural_replan",
        "addressedObligationIds",
        `${obligationId} 被声明处理，但没有场景 fulfillsObligationIds 证据`,
        "在实际人物行动场景中登记 fulfillsObligationIds，不得只改元数据",
      );
    }
  }
  const dueDebts = input.aftershockDebts.filter(
    (debt) => debt.status === "pending" && debt.dueByChapter <= chapterNumber,
  );
  for (const debt of dueDebts) {
    if (sceneObligations.has(debt.id)) continue;
    const deferral = deferred.get(debt.id);
    if (deferral && deferral.carryToChapter > chapterNumber && deferral.reason.trim()) continue;
    add(
      "AFTERSHOCK_NOT_DRAMATIZED",
      "major",
      "structural_replan",
      "beats.scenes",
      `到期余波 ${debt.id} 未在场景中兑现，也没有合法延期`,
      "安排受影响人物的 reaction/dilemma/choice，并在场景登记 fulfillsObligationIds",
    );
  }
  for (const obligation of input.obligations) {
    if (
      obligation.dueByChapter > chapterNumber ||
      !["open", "scheduled"].includes(obligation.status)
    ) {
      continue;
    }
    if (sceneObligations.has(obligation.obligationId)) continue;
    const deferral = deferred.get(obligation.obligationId);
    if (deferral && deferral.carryToChapter > chapterNumber && deferral.reason.trim()) continue;
    add(
      "OBLIGATION_NOT_DRAMATIZED",
      "major",
      "structural_replan",
      "beats.scenes",
      `到期叙事欠账 ${obligation.obligationId} 未正面兑现`,
      "安排相关人物行动、代价或选择，不得借路人转述销账",
    );
  }
  if (brief.readerLoadBudget?.mustInsertSequel) {
    const hasSequel = scenes.some((scene) =>
      ["process_aftershock", "deepen_bond", "slice_of_life"].includes(
        scene.primaryExperienceGoal ?? "",
      ),
    );
    if (!hasSequel) {
      add(
        "SEQUEL_MISSING",
        "major",
        "structural_replan",
        "beats.scenes",
        "读者轨要求 Sequel，但没有任何余波/关系/日常场景",
        "增加真实反应与两难场景，不得只加高强度动作",
      );
    }
  }

  return {
    passed: !violations.some(
      (violation) => violation.severity === "blocker" || violation.severity === "major",
    ),
    violations,
    semanticAlerts: [],
    checkedAt: Date.now(),
  };
}

function validateAction(args: {
  action: SceneAction;
  actionPath: string;
  sceneLocationId: string;
  sceneParticipantIds: string[];
  chapterNumber: number;
  brief: ChapterBrief;
  input: DirectorBriefGateInput;
  add: (
    code: string,
    severity: BriefGateViolation["severity"],
    repairScope: BriefGateViolation["repairScope"],
    path: string,
    message: string,
    suggestion: string,
  ) => void;
  objectLocations: Map<string, string>;
  destroyedTargets: Set<string>;
  registerDelta: (deltaId: string, sceneIndex: number, path: string) => void;
}): void {
  const {
    action,
    actionPath,
    sceneLocationId,
    sceneParticipantIds,
    chapterNumber,
    brief,
    input,
    add,
    objectLocations,
    destroyedTargets,
    registerDelta,
  } = args;
  if (!VALID_ACTIONS.has(action.type)) {
    add(
      "ACTION_TYPE_INVALID",
      "major",
      "objective_patch",
      `${actionPath}.type`,
      `非法核心动作类型 ${action.type}`,
      "使用 conceal/destroy/injure/transfer/inspect/send/disclose",
    );
    return;
  }
  if (!action.actorId?.trim() || !action.targetId?.trim()) {
    add(
      "ACTION_ENTITY_MISSING",
      "major",
      "objective_patch",
      actionPath,
      `${action.type} 缺少 actorId 或 targetId`,
      "为核心动作补齐执行者与作用对象",
    );
  }
  for (const deltaId of action.fulfillsDeltaIds ?? []) {
    registerDelta(deltaId, brief.beats.scenes.find((scene) => scene.actions?.includes(action))?.sceneIndex ?? -1, actionPath);
  }

  const actionLocation = action.fromLocationId ?? sceneLocationId;
  const previousLocation = objectLocations.get(action.targetId);
  const holderPresentInScene = Boolean(
    previousLocation &&
      (sceneParticipantIds.includes(previousLocation) ||
        action.actorId === previousLocation),
  );
  if (destroyedTargets.has(action.targetId) && action.type !== "inspect") {
    add(
      "DESTROYED_OBJECT_REUSED",
      "blocker",
      "structural_replan",
      actionPath,
      `${action.targetId} 已销毁后又执行 ${action.type}`,
      "删除复活动作，或在前面补出真实替代物与来源",
    );
  }
  const inspectOrUseMatchesLocation =
    !previousLocation ||
    previousLocation === actionLocation ||
    (holderPresentInScene &&
      (!action.fromLocationId ||
        action.fromLocationId === sceneLocationId ||
        action.fromLocationId === previousLocation));
  if (["destroy", "inspect", "injure"].includes(action.type) && !inspectOrUseMatchesLocation) {
    add(
      "OBJECT_LOCATION_CONFLICT",
      "blocker",
      "structural_replan",
      actionPath,
      `${action.targetId} 当前在 ${previousLocation}，却在 ${actionLocation} 执行 ${action.type}`,
      "补出取回/移动动作，或改为销毁仍留在现场的另一载体",
    );
  }
  const transferSourceMatches =
    !previousLocation ||
    actionLocation === previousLocation ||
    (holderPresentInScene &&
      (!action.fromLocationId || action.fromLocationId === sceneLocationId));
  if (
    (action.type === "conceal" || action.type === "transfer") &&
    !transferSourceMatches
  ) {
    add(
      "OBJECT_LOCATION_CONFLICT",
      "blocker",
      "structural_replan",
      `${actionPath}.fromLocationId`,
      `${action.targetId} 当前在 ${previousLocation}，动作却声明从 ${action.fromLocationId ?? actionLocation} 取走`,
      "先安排从实际位置取回的动作，再移交或藏匿；不能用 transfer 绕过位置校验",
    );
  }

  if (action.type === "conceal" || action.type === "transfer") {
    objectLocations.set(action.targetId, action.toLocationId ?? sceneLocationId);
    destroyedTargets.delete(action.targetId);
  } else if (action.type === "destroy") {
    destroyedTargets.add(action.targetId);
    objectLocations.set(action.targetId, actionLocation);
  }

  if (action.type === "injure" && action.bodyFacet) {
    const actual = bodyFacet(action.bodyFacet);
    const targetName = input.entityNames?.[action.targetId];
    for (const lock of input.canonicalDetailLocks) {
      if (lock.category !== "body_side") continue;
      if (lock.subjectEntityId && lock.subjectEntityId !== action.targetId) continue;
      if (!lock.subjectEntityId && targetName && lock.subjectName !== targetName) continue;
      if (!lock.subjectEntityId && !targetName && lock.subjectName !== action.targetId) continue;
      const expected =
        lock.facetKey === "body_facet" ? bodyFacet(lock.facetValue) : {};
      const expectedSide =
        lock.facetKey === "body_side" &&
        (lock.facetValue === "left" || lock.facetValue === "right")
          ? lock.facetValue
          : expected.side;
      if (actual.side && expectedSide && actual.side !== expectedSide) {
        add(
          "BODY_FACET_CONFLICT",
          "blocker",
          "objective_patch",
          `${actionPath}.bodyFacet`,
          `${action.actorId} 的伤位 ${action.bodyFacet} 与事实锁 ${lock.detailFact} 冲突`,
          `改为 ${lock.detailFact} 对应侧，不得左右手互换`,
        );
      } else if (actual.facet && expected.facet && actual.facet !== expected.facet) {
        add(
          "BODY_FACET_TOO_VAGUE",
          "minor",
          "objective_patch",
          `${actionPath}.bodyFacet`,
          `${action.actorId} 的伤位 ${action.bodyFacet} 不够精确，事实锁为 ${lock.detailFact}`,
          `细化为 ${expected.facet}`,
        );
      }
    }
  }

  if (action.type === "disclose") {
    const boundary = brief.epistemicBoundaries.find(
      (rule) =>
        rule.secretId === action.knowledgeKey ||
        (!rule.secretId && rule.secretSummary === action.targetId),
    );
    if (!boundary) {
      add(
        "SECRET_UNKNOWN",
        "major",
        "objective_patch",
        `${actionPath}.knowledgeKey`,
        `披露动作引用了未登记秘密 ${action.knowledgeKey ?? action.targetId}`,
        "在 epistemicBoundaries 中用同一 secretId 登记秘密与知悉者",
      );
    } else {
      const leaked = (action.recipientIds ?? []).filter((recipient) =>
        boundary.unknownToEntityIds.includes(recipient),
      );
      if (leaked.length > 0) {
        add(
          "EPISTEMIC_LEAK",
          "blocker",
          "structural_replan",
          actionPath,
          `${action.knowledgeKey} 被披露给禁止知悉者：${leaked.join("、")}`,
          "删除披露动作，保留动作/视线暗示，或改为合法知悉者",
        );
      }
    }
  }
}

export async function evaluateDirectorBrief(
  input: DirectorBriefGateInput,
  decisionProvider?: TypedDecisionProvider,
  signal?: AbortSignal,
): Promise<BriefGateReport> {
  const report = validateDirectorBrief(input);
  if (!decisionProvider?.isEnabled() || hasActionableViolations(report)) {
    report.semanticReviewStatus = "not_run";
    return report;
  }

  const summary = JSON.stringify({
    chapterTarget: input.brief.chapterTarget,
    plannedDeltas: input.brief.plannedDeltas,
    scenes: input.brief.beats.scenes,
    activeStageMap: input.brief.activeStageMap,
    epistemicBoundaries: input.brief.epistemicBoundaries,
  });
  const response = await decisionProvider.decide(
    summary,
    {
      internal_contradiction: {
        type: "noul",
        instructions:
          "Does this Director brief contain a direct internal contradiction: the same object is concealed/moved and then used elsewhere without retrieval, a secret is explicitly disclosed while required to remain unknown, or an action contradicts its own stated constraint? Only flag clear contradictions, not creative alternatives.",
      },
      location_contradiction: {
        type: "noul",
        instructions:
          "Do scene locationIds and shot entry/exit descriptions conflict physically (for example a scene tagged at a basement ends at an apartment gate with no travel)? Only flag explicit spatial inconsistency.",
      },
      offscreen_overlap: {
        type: "noul",
        instructions:
          "Do shotEntryPoint/focalDetail/actions explicitly stage processes that descriptionPlan.offscreenEvents says must happen offscreen? Only flag direct overlap, not a brief necessary transition.",
      },
    },
    signal,
  );
  if (!response) {
    report.semanticReviewStatus = "unavailable";
    return report;
  }
  report.semanticReviewStatus = "completed";
  report.semanticSignals = Object.fromEntries(
    Object.entries(response.answers).flatMap(([id, answer]) =>
      answer.type === "noul" && Number.isFinite(answer.noul)
        ? [[id, answer.noul]]
        : [],
    ),
  );

  const checks = [
    ["internal_contradiction", "SEMANTIC_INTERNAL_CONTRADICTION", "分镜存在明确的内部动作或信息矛盾", "检查同一物品/秘密在各场景中的状态，不要只修措辞"],
    ["location_contradiction", "SEMANTIC_LOCATION_CONTRADICTION", "场景标签与实际开合地点不一致", "修正舞台或补出真实移动路径"],
    ["offscreen_overlap", "SEMANTIC_OFFSCREEN_OVERLAP", "幕外过程又被分镜要求正面演出", "删除重合镜头或取消对应幕外标记"],
  ] as const;
  for (const [id, code, message, suggestion] of checks) {
    const answer = response.answers[id];
    if (answer?.type !== "noul") continue;
    if (answer.noul >= 0.85) {
      report.violations.push({
        code,
        severity: "major",
        repairScope: "single_scene",
        path: "brief",
        message: `${message}（System One p=${answer.noul.toFixed(2)}）`,
        suggestion,
      });
    } else if (answer.noul >= 0.62) {
      report.semanticAlerts.push(`${code} p=${answer.noul.toFixed(2)}`);
    }
  }
  report.passed = !hasActionableViolations(report);
  return report;
}

export function formatBriefGateFeedback(report: BriefGateReport): string {
  return report.violations
    .map(
      (violation) =>
        `- [${violation.severity}/${violation.repairScope}/${violation.code}] ${violation.path}: ${violation.message} -> ${violation.suggestion}`,
    )
    .join("\n");
}

function compareBriefCandidates(
  left: BriefCandidateSnapshot,
  right: BriefCandidateSnapshot,
): number {
  const leftPass = left.report.passed ? 1 : 0;
  const rightPass = right.report.passed ? 1 : 0;
  if (leftPass !== rightPass) return leftPass - rightPass;
  for (const severity of ["blocker", "major", "minor"] as const) {
    const leftCount = left.report.violations.filter((v) => v.severity === severity).length;
    const rightCount = right.report.violations.filter((v) => v.severity === severity).length;
    if (leftCount !== rightCount) return rightCount - leftCount;
  }
  return left.capturedAt - right.capturedAt;
}

export function recordBriefCandidate(
  run: Pick<ChapterRunRecord, "brief" | "briefRepairCount" | "replanCount" | "briefCandidateHistory">,
  report: BriefGateReport,
): void {
  if (!run.brief) return;
  const snapshot: BriefCandidateSnapshot = structuredClone({
    capturedAt: Date.now(),
    repairCount: run.briefRepairCount ?? 0,
    replanCount: run.replanCount,
    brief: run.brief,
    report,
  });
  const history = [...(run.briefCandidateHistory ?? []), snapshot];
  run.briefCandidateHistory = history.slice(-6);
}

export function restoreBestBriefCandidate(
  run: Pick<ChapterRunRecord, "brief" | "briefCandidateHistory" | "briefGateReport" | "compiledContext">,
): boolean {
  const best = [...(run.briefCandidateHistory ?? [])].sort(compareBriefCandidates).at(-1);
  if (!best) return false;
  run.brief = structuredClone(best.brief);
  run.briefGateReport = structuredClone(best.report);
  run.compiledContext = undefined;
  return true;
}
