import type {
  ChapterOutlineCard,
  DryRunViolation,
  KnowledgeLifecycleStage,
  NarrativeKeyEventPolicy,
  OutlineRegistry,
  RevealLifecycleStage,
  RevealProgressUpdate,
  StateDeltaSpec,
} from "../domain/index.js";

interface TrackPoint {
  stateKey: string;
  toState: string;
  chapterNumber: number;
  deltaId: string;
}

const KNOWLEDGE_RANK: Record<string, number> = {
  unknown: 0,
  aware: 1,
  suspected: 2,
  believed: 3,
  confirmed: 4,
};

function normalizeForwardDelta(
  delta: StateDeltaSpec,
  previous: TrackPoint | undefined,
): void {
  if (!previous || !delta.trackKey || delta.fromStateKey === previous.stateKey) return;
  let forward = false;
  if (delta.dimension === "knowledge") {
    forward =
      (KNOWLEDGE_RANK[delta.toStateKey ?? ""] ?? -1) >
      (KNOWLEDGE_RANK[previous.stateKey] ?? -1);
  } else if (delta.dimension === "relationship" && delta.facetKey === "acquaintance") {
    forward =
      (ACQUAINTANCE_RANK[delta.toStateKey ?? ""] ?? -1) >
      (ACQUAINTANCE_RANK[previous.stateKey] ?? -1);
  }
  if (forward) {
    delta.fromStateKey = previous.stateKey;
    delta.fromState = previous.toState;
  }
}

export interface PlanningStateProjection {
  tracks: Record<string, TrackPoint>;
  revealTopics: OutlineRegistry["revealTopics"];
  violations: DryRunViolation[];
}

const REVEAL_RANK: Record<RevealLifecycleStage, number> = {
  seeded: 0,
  noticed: 1,
  interpreted: 2,
  confirmed: 3,
  acted_upon: 4,
  metabolized: 5,
};

const KNOWLEDGE_STAGES = new Set<KnowledgeLifecycleStage>([
  "unknown",
  "aware",
  "suspected",
  "believed",
  "confirmed",
  "refuted",
]);

const ACQUAINTANCE_RANK: Record<string, number> = {
  unmet: 0,
  acquainted: 1,
  identified: 2,
};

function storageKey(delta: StateDeltaSpec): string {
  return [
    delta.dimension,
    delta.subjectId,
    delta.objectId ?? "",
    delta.facetKey ?? "",
    delta.trackKey ?? "",
  ].join("::");
}

function initialReaderStage(
  topic: OutlineRegistry["revealTopics"][number],
): RevealLifecycleStage {
  if (topic.readerStage) return topic.readerStage;
  if (topic.status === "confirmed") return "confirmed";
  if (topic.status === "metabolized") return "metabolized";
  return "seeded";
}

function eventKeys(card: ChapterOutlineCard): Set<string> {
  return new Set((card.planningEvents ?? []).map((event) => event.eventKey));
}

function validateEvents(
  card: ChapterOutlineCard,
  violations: DryRunViolation[],
): void {
  const seen = new Set<string>();
  const participants = new Set(card.participantIds ?? []);
  for (const event of card.planningEvents ?? []) {
    if (seen.has(event.eventKey)) {
      violations.push({
        ruleId: "PLANNING_EVENT_DUPLICATE_ID",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章规划事件 ID "${event.eventKey}" 重复`,
      });
    }
    seen.add(event.eventKey);
    if (event.presentation === "onscreen") {
      const absent = event.actorIds.filter((id) => !participants.has(id));
      if (absent.length > 0) {
        violations.push({
          ruleId: "PLANNING_EVENT_ACTOR_NOT_PRESENT",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章事件 "${event.eventKey}" 的幕内行动者未进入 participantIds：${absent.join("、")}`,
        });
      }
    } else if (
      (event.witnessOrReporterIds ?? []).length === 0 &&
      (event.sourceEventKeys ?? []).length === 0
    ) {
      violations.push({
        ruleId: "PLANNING_OFFSCREEN_SOURCE_MISSING",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章幕外事件 "${event.eventKey}" 缺少 witnessOrReporterIds 或 sourceEventKeys`,
      });
    } else {
      const reporters = new Set(event.witnessOrReporterIds ?? []);
      const hasDirectReporter = [...reporters].some((id) => participants.has(id));
      if (!hasDirectReporter && (event.sourceEventKeys ?? []).length === 0) {
        violations.push({
          ruleId: "PLANNING_OFFSCREEN_REPORTER_NOT_PRESENT",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章幕外事件 "${event.eventKey}" 没有在场报告者，也没有来源事件`,
        });
      }
    }
  }
}

function validateKnowledgeTransition(
  delta: StateDeltaSpec,
  previous: TrackPoint,
  card: ChapterOutlineCard,
  violations: DryRunViolation[],
): void {
  const from = delta.fromStateKey;
  const to = delta.toStateKey;
  if (!from || !to || !KNOWLEDGE_STAGES.has(from as KnowledgeLifecycleStage) || !KNOWLEDGE_STAGES.has(to as KnowledgeLifecycleStage)) {
    violations.push({
      ruleId: "PLANNING_KNOWLEDGE_STAGE_INVALID",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "blocker",
      message: `第 ${card.chapterNumber} 章知识 Delta "${delta.id}" 必须使用规范知识阶段`,
    });
    return;
  }
  if (to === "unknown" || (previous.stateKey === "confirmed" && !["confirmed", "refuted"].includes(to))) {
    violations.push({
      ruleId: "PLANNING_KNOWLEDGE_REGRESSION",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "blocker",
      message: `第 ${card.chapterNumber} 章知识 Delta "${delta.id}" 从 ${previous.stateKey} 非法退回 ${to}`,
    });
  }
}

function validateDelta(
  delta: StateDeltaSpec,
  card: ChapterOutlineCard,
  previous: TrackPoint | undefined,
  availableEventKeys: Set<string>,
  violations: DryRunViolation[],
): void {
  const tracked =
    delta.dimension === "knowledge" ||
    delta.dimension === "relationship" ||
    delta.dimension === "belief";
  if (!tracked) return;
  if (delta.dimension === "relationship" && !delta.objectId) {
    violations.push({
      ruleId: "PLANNING_RELATIONSHIP_TARGET_MISSING",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "blocker",
      message: `第 ${card.chapterNumber} 章关系 Delta "${delta.id}" 缺少 objectId（关系另一方），无法区分对不同人物的信任/相遇轨道`,
    });
  }
  if (!delta.trackKey || !delta.fromStateKey || !delta.toStateKey) {
    violations.push({
      ruleId: "PLANNING_STATE_STRUCTURE_MISSING",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "warning",
      message: `第 ${card.chapterNumber} 章 ${delta.dimension} Delta "${delta.id}" 缺少 trackKey/fromStateKey/toStateKey，无法进行长程状态核验`,
    });
    return;
  }
  if ((delta.causedByEventKeys ?? []).length === 0) {
    violations.push({
      ruleId: "PLANNING_DELTA_CAUSE_MISSING",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "warning",
      message: `第 ${card.chapterNumber} 章 Delta "${delta.id}" 缺少 causedByEventKeys`,
    });
  }
  for (const key of delta.causedByEventKeys ?? []) {
    if (!availableEventKeys.has(key)) {
      violations.push({
        ruleId: "PLANNING_DELTA_CAUSE_UNKNOWN",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章 Delta "${delta.id}" 引用了不存在的规划事件 "${key}"`,
      });
    }
  }
  if (!previous) return;
  if (previous.stateKey !== delta.fromStateKey) {
    violations.push({
      ruleId: "PLANNING_STATE_CHAIN_BREAK",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "blocker",
      message: `第 ${card.chapterNumber} 章 Delta "${delta.id}" 起点 "${delta.fromStateKey}" 与第 ${previous.chapterNumber} 章 Delta "${previous.deltaId}" 终点 "${previous.stateKey}" 不一致`,
    });
  }
  if (delta.dimension === "knowledge") {
    validateKnowledgeTransition(delta, previous, card, violations);
  }
  if (delta.dimension === "relationship" && delta.facetKey === "acquaintance") {
    const previousRank = ACQUAINTANCE_RANK[previous.stateKey];
    const nextRank = ACQUAINTANCE_RANK[delta.toStateKey ?? ""];
    if (previousRank === undefined || nextRank === undefined || nextRank < previousRank) {
      violations.push({
        ruleId: "PLANNING_ACQUAINTANCE_REGRESSION",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章相遇历史从 ${previous.stateKey} 非法退回 ${delta.toStateKey}；信任变化应使用独立关系 Facet`,
      });
    }
  }
}

function validateActorDecisions(
  card: ChapterOutlineCard,
  tracks: Record<string, TrackPoint>,
  violations: DryRunViolation[],
  additionalKnownTrackKeys?: Set<string>,
): void {
  const events = new Map(
    (card.planningEvents ?? []).map((event) => [event.eventKey, event]),
  );
  const resultEventAncestors = new Set<string>();
  const visitAncestors = (eventKey: string): void => {
    for (const sourceKey of events.get(eventKey)?.sourceEventKeys ?? []) {
      if (resultEventAncestors.has(sourceKey)) continue;
      resultEventAncestors.add(sourceKey);
      visitAncestors(sourceKey);
    }
  };
  for (const decision of card.actorDecisions ?? []) {
    visitAncestors(decision.resultEventKey);
  }
  const currentPriorTrackKeys = (card.plannedDeltas ?? [])
    .filter(
      (delta) =>
        (delta.causedByEventKeys ?? []).length > 0 &&
        (delta.causedByEventKeys ?? []).every((key) => resultEventAncestors.has(key)),
    )
    .map((delta) => delta.trackKey)
    .filter((key): key is string => Boolean(key));
  const knownTracks = new Set<string>([
    ...Object.keys(tracks).map((key) => key.split("::").at(-1) as string),
    ...currentPriorTrackKeys,
    ...(additionalKnownTrackKeys ?? []),
  ]);
  const participants = new Set(card.participantIds ?? []);
  for (const decision of card.actorDecisions ?? []) {
    const optionKeys = new Set(decision.options.map((option) => option.optionKey));
    if (!optionKeys.has(decision.selectedOptionKey)) {
      violations.push({
        ruleId: "ACTOR_DECISION_OPTION_UNKNOWN",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章 ${decision.actorId} 选择了不存在的选项 "${decision.selectedOptionKey}"`,
      });
    }
    const resultEvent = events.get(decision.resultEventKey);
    if (!resultEvent) {
      violations.push({
        ruleId: "ACTOR_DECISION_EVENT_UNKNOWN",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章 ${decision.actorId} 的决策引用不存在的结果事件 "${decision.resultEventKey}"`,
      });
    } else if (
      resultEvent.presentation === "onscreen" &&
      (!participants.has(decision.actorId) || !resultEvent.actorIds.includes(decision.actorId))
    ) {
      violations.push({
        ruleId: "ACTOR_DECISION_ACTOR_MISMATCH",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章 ${decision.actorId} 不在其结果事件 "${decision.resultEventKey}" 的幕内行动者中`,
      });
    }
    const unknownTracks = decision.knownTrackKeys.filter((key) => {
      const unscoped = key.includes(":") ? key.split(":").at(-1) as string : key;
      return !knownTracks.has(key) && !knownTracks.has(unscoped);
    });
    if (unknownTracks.length > 0) {
      violations.push({
        ruleId: "ACTOR_DECISION_KNOWLEDGE_UNKNOWN",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "warning",
        message: `第 ${card.chapterNumber} 章 ${decision.actorId} 的决策引用未建立知识轨道：${unknownTracks.join("、")}`,
      });
    }
  }
  if (card.requiresCharacterSim && (card.actorDecisions ?? []).length === 0) {
    violations.push({
      ruleId: "ACTOR_DECISION_REQUIRED",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "warning",
      message: `第 ${card.chapterNumber} 章标记了角色抉择预演，但没有 actorDecisions 提供目标、知识、选项和约束`,
    });
  }
}

function validateKeyEventRealization(
  card: ChapterOutlineCard,
  input: { keyEventPolicies?: NarrativeKeyEventPolicy[] },
  violations: DryRunViolation[],
): void {
  if (!card.keyEventKey) return;
  const policy = input.keyEventPolicies?.find(
    (candidate) => candidate.eventKey === card.keyEventKey,
  );
  const realization = card.keyEventRealization;
  if (!realization) {
    if (policy?.requiredSceneFunctions?.length) {
      violations.push({
        ruleId: "KEY_EVENT_REALIZATION_MISSING",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章关键事件 "${card.keyEventKey}" 缺少功能兑现链`,
      });
    }
    return;
  }
  const missingFunctions = (policy?.requiredSceneFunctions ?? []).filter(
    (key) => !realization.functionKeys.includes(key),
  );
  if (missingFunctions.length > 0) {
    violations.push({
      ruleId: "KEY_EVENT_FUNCTION_MISSING",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "blocker",
      message: `第 ${card.chapterNumber} 章关键事件缺少声明功能：${missingFunctions.join("、")}`,
    });
  }
  const events = new Map(
    (card.planningEvents ?? []).map((event) => [event.eventKey, event]),
  );
  for (const key of realization.causalEventKeys) {
    if (!events.has(key)) {
      violations.push({
        ruleId: "KEY_EVENT_CAUSAL_EVENT_UNKNOWN",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章关键事件引用不存在的因果事件 "${key}"`,
      });
    }
  }
  for (let index = 1; index < realization.causalEventKeys.length; index++) {
    const eventKey = realization.causalEventKeys[index];
    if (!eventKey) continue;
    const event = events.get(eventKey);
    const earlier = new Set(realization.causalEventKeys.slice(0, index));
    if (event && !(event.sourceEventKeys ?? []).some((key) => earlier.has(key))) {
      violations.push({
        ruleId: "KEY_EVENT_CAUSAL_CHAIN_BREAK",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章事件 "${event.eventKey}" 未通过 sourceEventKeys 连接前序因果事件`,
      });
    }
  }
  const deltaIds = new Set((card.plannedDeltas ?? []).map((delta) => delta.id));
  const deltaTrackKeys = new Set(
    (card.plannedDeltas ?? []).map((delta) => delta.trackKey).filter(Boolean),
  );
  for (const id of realization.targetDeltaIds) {
    if (!deltaIds.has(id)) {
      violations.push({
        ruleId: "KEY_EVENT_TARGET_DELTA_UNKNOWN",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章关键事件引用不存在的目标 Delta "${id}"`,
      });
    }
  }
  const missingOutputTracks = realization.outputTrackKeys.filter(
    (key) => !deltaTrackKeys.has(key),
  );
  if (missingOutputTracks.length > 0) {
    violations.push({
      ruleId: "KEY_EVENT_OUTPUT_TRACK_UNKNOWN",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "blocker",
      message: `第 ${card.chapterNumber} 章关键事件输出轨道未落在本章 Delta：${missingOutputTracks.join("、")}`,
    });
  }
  const participants = new Set(card.participantIds ?? []);
  const absent = realization.participantIds.filter((id) => !participants.has(id));
  if (absent.length > 0) {
    violations.push({
      ruleId: "KEY_EVENT_PARTICIPANT_NOT_PRESENT",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "blocker",
      message: `第 ${card.chapterNumber} 章关键事件兑现者未进入 participantIds：${absent.join("、")}`,
    });
  }
}

function applyRevealUpdate(
  topics: OutlineRegistry["revealTopics"],
  update: RevealProgressUpdate,
  card: ChapterOutlineCard,
  availableEventKeys: Set<string>,
  violations: DryRunViolation[],
  report: boolean,
): void {
  let topic = topics.find((candidate) => candidate.topicKey === update.topicKey);
  if (!topic) {
    topic = {
      topicKey: update.topicKey,
      canonicalLabel: update.topicKey,
      relatedForeshadowingIds: [],
      status: "planned",
      readerStage: "seeded",
      characterStages: {},
    };
    topics.push(topic);
  }
  const readerBefore = initialReaderStage(topic);
  for (const key of update.sourceEventKeys ?? []) {
    if (report && !availableEventKeys.has(key)) {
      violations.push({
        ruleId: "REVEAL_SOURCE_EVENT_UNKNOWN",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章揭示 "${update.topicKey}" 引用不存在的事件 "${key}"`,
      });
    }
  }
  if (update.readerStageAfter) {
    const beforeRank = REVEAL_RANK[readerBefore];
    const afterRank = REVEAL_RANK[update.readerStageAfter];
    if (report && beforeRank >= REVEAL_RANK.confirmed && afterRank <= REVEAL_RANK.confirmed) {
      violations.push({
        ruleId: "REVEAL_READER_REPLAY",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章把读者已确认揭示 "${update.topicKey}" 再次退回公审阶段 ${update.readerStageAfter}`,
      });
    } else if (report && afterRank < beforeRank) {
      violations.push({
        ruleId: "REVEAL_READER_STAGE_REGRESSION",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章读者揭示 "${update.topicKey}" 从 ${readerBefore} 退回 ${update.readerStageAfter}`,
      });
    }
    topic.readerStage = update.readerStageAfter;
    topic.status =
      afterRank >= REVEAL_RANK.metabolized
        ? "metabolized"
        : afterRank >= REVEAL_RANK.confirmed
          ? "confirmed"
          : "planned";
    if (afterRank >= REVEAL_RANK.confirmed && topic.confirmedChapter === undefined) {
      topic.confirmedChapter = card.chapterNumber;
    }
  }
  const characterStages = { ...(topic.characterStages ?? {}) };
  for (const progress of update.characterProgress ?? []) {
    const previous = characterStages[progress.entityId];
    if (
      report &&
      progress.sourceEventKey &&
      !availableEventKeys.has(progress.sourceEventKey)
    ) {
      violations.push({
        ruleId: "REVEAL_SOURCE_EVENT_UNKNOWN",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章人物揭示 "${update.topicKey}" 引用不存在的事件 "${progress.sourceEventKey}"`,
      });
    }
    if (previous) {
      const beforeRank = REVEAL_RANK[previous.stage];
      const afterRank = REVEAL_RANK[progress.stageAfter];
      if (report && afterRank < beforeRank) {
        violations.push({
          ruleId: "REVEAL_CHARACTER_STAGE_REGRESSION",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章 ${progress.entityId} 对 "${update.topicKey}" 的认知从 ${previous.stage} 退回 ${progress.stageAfter}`,
        });
      } else if (
        report &&
        beforeRank >= REVEAL_RANK.confirmed &&
        afterRank <= REVEAL_RANK.confirmed
      ) {
        violations.push({
          ruleId: "REVEAL_CHARACTER_REPLAY",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "warning",
          message: `第 ${card.chapterNumber} 章 ${progress.entityId} 对 "${update.topicKey}" 重复执行确认，未推进到行动或消化`,
        });
      }
    }
    characterStages[progress.entityId] = {
      stage: progress.stageAfter,
      chapterNumber: card.chapterNumber,
      ...(progress.sourceEventKey ? { sourceEventKey: progress.sourceEventKey } : {}),
    };
  }
  topic.characterStages = characterStages;
}

export function projectPlanningState(input: {
  cards: ChapterOutlineCard[];
  historicalCards?: ChapterOutlineCard[];
  registry?: OutlineRegistry;
  keyEventPolicies?: NarrativeKeyEventPolicy[];
  additionalKnownTrackKeys?: Set<string>;
}): PlanningStateProjection {
  const tracks: Record<string, TrackPoint> = {};
  const revealTopics = structuredClone(input.registry?.revealTopics ?? []);
  const violations: DryRunViolation[] = [];
  const candidateChapters = new Set(input.cards.map((card) => card.chapterNumber));
  const allCards = [...(input.historicalCards ?? []), ...input.cards].sort(
    (left, right) => left.chapterNumber - right.chapterNumber,
  );
  const previousEventChapters = new Map<string, Set<number>>();

  for (const card of allCards) {
    const report = candidateChapters.has(card.chapterNumber);
    const availableEventKeys = eventKeys(card);
    for (const [key, chapters] of previousEventChapters) {
      if (chapters.size === 1) availableEventKeys.add(key);
    }
    if (report) {
      validateEvents(card, violations);
      validateActorDecisions(card, tracks, violations, input.additionalKnownTrackKeys);
      validateKeyEventRealization(card, input, violations);
    }
    for (const delta of card.plannedDeltas ?? []) {
      if (report) {
        normalizeForwardDelta(delta, tracks[storageKey(delta)]);
        validateDelta(delta, card, tracks[storageKey(delta)], availableEventKeys, violations);
      }
      if (delta.trackKey && delta.toStateKey) {
        tracks[storageKey(delta)] = {
          stateKey: delta.toStateKey,
          toState: delta.toState,
          chapterNumber: card.chapterNumber,
          deltaId: delta.id,
        };
      }
    }
    if (report && card.revealTopicKey && (card.revealUpdates ?? []).length === 0) {
      violations.push({
        ruleId: "REVEAL_STRUCTURE_MISSING",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "warning",
        message: `第 ${card.chapterNumber} 章仍只有 revealTopicKey，缺少读者/人物双轨 revealUpdates`,
      });
    }
    for (const update of card.revealUpdates ?? []) {
      applyRevealUpdate(revealTopics, update, card, availableEventKeys, violations, report);
    }
    for (const event of card.planningEvents ?? []) {
      const chapters = previousEventChapters.get(event.eventKey) ?? new Set<number>();
      chapters.add(card.chapterNumber);
      previousEventChapters.set(event.eventKey, chapters);
    }
  }
  return { tracks, revealTopics, violations };
}

/**
 * Renders a compact full-history ledger of knowledge/relationship/belief tracks
 * so planners and repairers can continue from real endpoints instead of
 * regressing or replaying earlier reveals.
 */
export function renderPlanningTrackLedger(
  cards: ChapterOutlineCard[],
  options: { maxTracks?: number; maxPointsPerTrack?: number; maxChars?: number } = {},
): string {
  const maxTracks = options.maxTracks ?? 32;
  const maxPointsPerTrack = options.maxPointsPerTrack ?? 4;
  const maxChars = options.maxChars ?? 3600;
  const groups = new Map<string, { label: string; points: string[] }>();
  for (const card of [...cards].sort((left, right) => left.chapterNumber - right.chapterNumber)) {
    for (const delta of card.plannedDeltas ?? []) {
      if (!delta.trackKey) continue;
      if (
        delta.dimension !== "knowledge" &&
        delta.dimension !== "relationship" &&
        delta.dimension !== "belief"
      ) {
        continue;
      }
      const key = storageKey(delta);
      const group = groups.get(key) ?? {
        label: `${delta.dimension}｜${delta.subjectId}${delta.objectId ? `→${delta.objectId}` : ""}｜track=${delta.trackKey}`,
        points: [],
      };
      group.points.push(
        `Ch.${card.chapterNumber}: ${delta.fromStateKey ?? "?"}→${delta.toStateKey ?? "?"}（${String(delta.toState ?? "").slice(0, 56)}）`,
      );
      groups.set(key, group);
    }
  }
  if (groups.size === 0) return "";
  const lines: string[] = [];
  for (const { label, points } of Array.from(groups.values()).slice(-maxTracks)) {
    lines.push(`- ${label}`);
    for (const point of points.slice(-maxPointsPerTrack)) {
      lines.push(`  ${point}`);
    }
  }
  return lines.join("\n").slice(0, maxChars);
}
