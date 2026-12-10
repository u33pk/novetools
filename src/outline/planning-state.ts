import type {
  ChapterOutlineCard,
  DryRunViolation,
  EntityRecord,
  FacetDefinition,
  KnowledgeLifecycleStage,
  NarrativeKeyEventPolicy,
  OutlineRegistry,
  RevealLifecycleStage,
  RevealProgressUpdate,
  StageLocationSpec,
  StateDeltaSpec,
  TemporalFactRecord,
} from "../domain/index.js";

export interface TrackPoint {
  dimension: StateDeltaSpec["dimension"];
  subjectId: string;
  objectId?: string;
  facetKey?: string;
  trackKey: string;
  stateKey: string;
  toState: string;
  chapterNumber: number;
  deltaId: string;
}

export interface PlanningStateProjection {
  cards: ChapterOutlineCard[];
  tracks: Record<string, TrackPoint>;
  revealTopics: OutlineRegistry["revealTopics"];
  violations: DryRunViolation[];
}

export const KNOWLEDGE_RANK: Record<string, number> = {
  unknown: 0,
  aware: 1,
  suspected: 2,
  believed: 3,
  confirmed: 4,
};

export const KNOWLEDGE_STAGES = new Set<KnowledgeLifecycleStage>([
  "unknown",
  "aware",
  "suspected",
  "believed",
  "confirmed",
  "refuted",
]);

export const ACQUAINTANCE_RANK: Record<string, number> = {
  unmet: 0,
  acquainted: 1,
  identified: 2,
};

const ACQUAINTANCE_STAGES = new Set<string>(Object.keys(ACQUAINTANCE_RANK));

/** Pure colon-delimiter token unwrap (e.g. "acquaintance:char_a:char_b:acquainted" -> "acquainted"). */
function unwrapExactEnumToken(
  raw: string | undefined,
  validSet: ReadonlySet<string>,
): string | undefined {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (validSet.has(trimmed)) return trimmed;
  if (trimmed.includes(":")) {
    const tail = trimmed.split(":").pop()?.trim();
    if (tail && validSet.has(tail)) return tail;
  }
  return undefined;
}

export const REVEAL_RANK: Record<RevealLifecycleStage, number> = {
  seeded: 0,
  noticed: 1,
  interpreted: 2,
  confirmed: 3,
  acted_upon: 4,
  metabolized: 5,
};

function normalizeTopicToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^(?:rev_\d+_)+/i, "")
    .replace(/^(?:reveal_|topic_)+/i, "")
    .replace(/[\s\-—·/\\:：，。、“”"''()（）【】[\]]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function canonicalTrackStorageKey(delta: StateDeltaSpec): string {
  if (delta.dimension === "facet") {
    return delta.objectId
      ? `facet::${delta.subjectId}::${delta.objectId}::${delta.facetKey ?? ""}`
      : `facet::${delta.subjectId}::${delta.facetKey ?? ""}`;
  }
  if (delta.dimension === "relationship") {
    return `relationship::${delta.subjectId}::${delta.objectId ?? ""}::${delta.facetKey ?? ""}`;
  }
  if (delta.dimension === "knowledge" || delta.dimension === "belief") {
    return `${delta.dimension}::${delta.subjectId}::${delta.trackKey ?? ""}`;
  }
  return `${delta.dimension}::${delta.subjectId}::${delta.objectId ?? delta.trackKey ?? ""}`;
}

export function knowledgeStageToRevealStage(
  stage: string | undefined,
): RevealLifecycleStage | undefined {
  if (stage === "aware") return "noticed";
  if (stage === "suspected" || stage === "believed") return "interpreted";
  if (stage === "confirmed") return "confirmed";
  return undefined;
}

function initialReaderStage(
  topic: OutlineRegistry["revealTopics"][number],
): RevealLifecycleStage {
  if (topic.readerStage) return topic.readerStage;
  if (topic.status === "confirmed") return "confirmed";
  if (topic.status === "metabolized") return "metabolized";
  return "seeded";
}

function seedTracksFromCanonFacts(
  tracks: Record<string, TrackPoint>,
  currentFacts: TemporalFactRecord[] | undefined,
): void {
  if (!currentFacts?.length) return;
  for (const fact of currentFacts) {
    if (fact.validToChapter !== null) continue;
    const rawVal =
      fact.value ??
      (fact as unknown as { objectValue?: unknown }).objectValue;
    if (rawVal === undefined || rawVal === null) continue;
    const val = (typeof rawVal === "string" ? rawVal : JSON.stringify(rawVal)).trim();
    if (!val || val === "undefined" || val === "null") continue;
    if (fact.predicate.startsWith("custom_facet:")) {
      const facetKey = fact.predicate.slice("custom_facet:".length);
      const storageKey = fact.objectEntityId
        ? `facet::${fact.subjectId}::${fact.objectEntityId}::${facetKey}`
        : `facet::${fact.subjectId}::${facetKey}`;
      const point: TrackPoint = {
        dimension: "facet",
        subjectId: fact.subjectId,
        ...(fact.objectEntityId ? { objectId: fact.objectEntityId } : {}),
        facetKey,
        trackKey: facetKey,
        stateKey: val,
        toState: val,
        chapterNumber: fact.validFromChapter,
        deltaId: fact.id,
      };
      tracks[storageKey] = point;
      if (fact.objectEntityId) {
        tracks[`relationship::${fact.subjectId}::${fact.objectEntityId}::${facetKey}`] = {
          ...point,
          dimension: "relationship",
        };
      }
    } else if (fact.predicate === "knows" && fact.objectEntityId) {
      const trackKey = fact.objectEntityId;
      const storageKey = `knowledge::${fact.subjectId}::${trackKey}`;
      tracks[storageKey] = {
        dimension: "knowledge",
        subjectId: fact.subjectId,
        objectId: fact.objectEntityId,
        trackKey,
        stateKey: "confirmed",
        toState: val,
        chapterNumber: fact.validFromChapter,
        deltaId: fact.id,
      };
    } else if (fact.predicate === "relation" && fact.objectEntityId) {
      const storageKey = `relationship::${fact.subjectId}::${fact.objectEntityId}::trust`;
      tracks[storageKey] = {
        dimension: "relationship",
        subjectId: fact.subjectId,
        objectId: fact.objectEntityId,
        facetKey: "trust",
        trackKey: `trust:${fact.objectEntityId}`,
        stateKey: val,
        toState: val,
        chapterNumber: fact.validFromChapter,
        deltaId: fact.id,
      };
    }
  }
}

function hydrateAndValidateDelta(
  delta: StateDeltaSpec,
  card: ChapterOutlineCard,
  tracks: Record<string, TrackPoint>,
  facetsByKey: Map<string, FacetDefinition>,
  violations: DryRunViolation[],
  report: boolean,
): void {
  // Normalize canonical trackKey per dimension
  if (delta.dimension === "facet" && delta.facetKey && !delta.trackKey) {
    delta.trackKey = delta.facetKey;
  }
  if (delta.dimension === "relationship") {
    if (report && !delta.objectId?.trim()) {
      violations.push({
        ruleId: "PLANNING_RELATIONSHIP_TARGET_MISSING",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章关系 Delta "${delta.id}" 缺少 objectId（关系另一方），无法区分对不同人物的相遇/信任轨道`,
      });
    }
    if (report && !delta.facetKey?.trim()) {
      violations.push({
        ruleId: "PLANNING_RELATIONSHIP_FACET_MISSING",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章关系 Delta "${delta.id}" 缺少 facetKey（如 acquaintance 或 trust），相遇历史与动态信任必须分轨`,
      });
    }
    if (delta.facetKey && delta.objectId) {
      delta.trackKey = `${delta.facetKey}:${delta.objectId}`;
    }
  }

  const key = canonicalTrackStorageKey(delta);
  const previous =
    tracks[key] ??
    (delta.dimension === "facet" && delta.objectId && delta.facetKey
      ? tracks[`relationship::${delta.subjectId}::${delta.objectId}::${delta.facetKey}`]
      : delta.dimension === "relationship" && delta.objectId && delta.facetKey
        ? tracks[`facet::${delta.subjectId}::${delta.objectId}::${delta.facetKey}`]
        : undefined);

  if (delta.dimension === "knowledge") {
    if (report && !delta.trackKey?.trim()) {
      violations.push({
        ruleId: "PLANNING_TRACK_KEY_MISSING",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章知识 Delta "${delta.id}" 缺少稳定 trackKey`,
      });
      return;
    }
    const toKey =
      unwrapExactEnumToken(delta.toStateKey, KNOWLEDGE_STAGES) ??
      unwrapExactEnumToken(delta.toState, KNOWLEDGE_STAGES);
    if (!toKey || !KNOWLEDGE_STAGES.has(toKey as KnowledgeLifecycleStage)) {
      if (report) {
        violations.push({
          ruleId: "PLANNING_KNOWLEDGE_STAGE_INVALID",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章知识 Delta "${delta.id}" 的 toStateKey="${delta.toStateKey ?? ""}" 必须是 [unknown|aware|suspected|believed|confirmed|refuted] 之一`,
        });
      }
      return;
    }
    delta.toStateKey = toKey;
    const prevKey = previous?.stateKey ?? "unknown";
    const prevLabel = previous?.toState ?? (delta.fromState?.trim() || "未知");
    // Host state machine authoritatively fills fromStateKey / fromState from previous point,
    // while preserving author/patcher descriptive initial fromState when no prior delta exists.
    delta.fromStateKey = prevKey;
    delta.fromState = prevLabel;

    if (report) {
      if (toKey === "unknown") {
        violations.push({
          ruleId: "PLANNING_KNOWLEDGE_REGRESSION",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章知识轨道 "${delta.trackKey}" (${delta.subjectId}) 非法退回 unknown`,
        });
      } else if (previous) {
        const prevDeltaTag = previous.deltaId ? ` Delta "${previous.deltaId}"` : "";
        const prevExcerpt = previous.toState ? `（第 ${previous.chapterNumber} 章${prevDeltaTag}已建立：「${previous.toState.slice(0, 40)}」）` : "";
        if (prevKey === "confirmed" && toKey !== "refuted") {
          const fixHint =
            previous.chapterNumber === card.chapterNumber
              ? `（同章重复轨道：请用 removeDeltaIds: ["${delta.id}"] 删除冗余低阶条，或拆分为不同事实的新主题）`
              : `（Delta "${delta.id}"${prevExcerpt}：已确认真相不可重复确认或退回；若 "${delta.id}" 为本幕必达 Delta，请改为降级或删除第 ${previous.chapterNumber} 章的先行${prevDeltaTag || " Delta"}，否则用 removeDeltaIds: ["${delta.id}"] 删除本条，切勿仅改 trackKey 名称绕过）`;
          violations.push({
            ruleId:
              toKey === "confirmed"
                ? "PLANNING_STATE_NOOP_REPEAT"
                : "PLANNING_KNOWLEDGE_REGRESSION",
            chapterNumber: card.chapterNumber,
            arcId: card.arcId,
            severity: "blocker",
            message:
              toKey === "confirmed"
                ? `第 ${card.chapterNumber} 章知识轨道 "${delta.trackKey}" (${delta.subjectId}) 已在第 ${previous.chapterNumber} 章达到 confirmed，禁止重复确认${fixHint}`
                : `第 ${card.chapterNumber} 章知识轨道 "${delta.trackKey}" (${delta.subjectId}) 从第 ${previous.chapterNumber} 章的 confirmed 非法退回 ${toKey}${fixHint}`,
          });
        } else {
          const prevRank = KNOWLEDGE_RANK[prevKey];
          const nextRank = KNOWLEDGE_RANK[toKey];
          if (prevRank !== undefined && nextRank !== undefined) {
            const nextStageHint =
              prevKey === "aware"
                ? "suspected/believed/confirmed"
                : prevKey === "suspected"
                  ? "believed/confirmed"
                  : "confirmed";
            const fixHint =
              previous.chapterNumber === card.chapterNumber
                ? `（同章重复轨道：请用 removeDeltaIds: ["${delta.id}"] 删除冗余条，或拆分为不同事实的新主题）`
                : `（Delta "${delta.id}"${prevExcerpt}：请将 toStateKey 推进至更高阶段 [${nextStageHint}] 并写出新进展，或用 removeDeltaIds: ["${delta.id}"] 删除重复认知，切勿仅改 trackKey 名称绕过）`;
            if (nextRank < prevRank) {
              violations.push({
                ruleId: "PLANNING_KNOWLEDGE_REGRESSION",
                chapterNumber: card.chapterNumber,
                arcId: card.arcId,
                severity: "blocker",
                message: `第 ${card.chapterNumber} 章知识轨道 "${delta.trackKey}" (${delta.subjectId}) 从第 ${previous.chapterNumber} 章的 ${prevKey} 非法退回 ${toKey}${fixHint}`,
              });
            } else if (nextRank === prevRank) {
              violations.push({
                ruleId: "PLANNING_STATE_NOOP_REPEAT",
                chapterNumber: card.chapterNumber,
                arcId: card.arcId,
                severity: "blocker",
                message: `第 ${card.chapterNumber} 章知识轨道 "${delta.trackKey}" (${delta.subjectId}) 停留在第 ${previous.chapterNumber} 章已建立的 ${prevKey}，未产生认知推进${fixHint}`,
              });
            }
          }
        }
      }
    }
    tracks[key] = {
      dimension: delta.dimension,
      subjectId: delta.subjectId,
      ...(delta.objectId ? { objectId: delta.objectId } : {}),
      trackKey: delta.trackKey!,
      stateKey: toKey,
      toState: delta.toState,
      chapterNumber: card.chapterNumber,
      deltaId: delta.id,
    };
    return;
  }

  if (delta.dimension === "relationship") {
    if (!delta.objectId?.trim() || !delta.facetKey?.trim()) return;
    let toKey = (delta.toStateKey ?? delta.toState ?? "").trim().toLowerCase();
    if (delta.facetKey === "acquaintance") {
      toKey =
        unwrapExactEnumToken(delta.toStateKey, ACQUAINTANCE_STAGES) ??
        unwrapExactEnumToken(delta.toState, ACQUAINTANCE_STAGES) ??
        toKey;
    }
    if (!toKey) {
      if (report) {
        violations.push({
          ruleId: "PLANNING_STATE_TARGET_MISSING",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章关系 Delta "${delta.id}" 缺少 toStateKey/toState`,
        });
      }
      return;
    }
    delta.toStateKey = toKey;
    if (delta.facetKey === "acquaintance") {
      const prevKey = previous?.stateKey ?? "unmet";
      const prevLabel = previous?.toState ?? (delta.fromState?.trim() || "初始相识状态");
      delta.fromStateKey = prevKey;
      delta.fromState = prevLabel;
      const prevRank = ACQUAINTANCE_RANK[prevKey];
      const nextRank = ACQUAINTANCE_RANK[toKey];
      if (report && (prevRank === undefined || nextRank === undefined || nextRank <= prevRank)) {
        violations.push({
          ruleId: "PLANNING_ACQUAINTANCE_REGRESSION",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章相遇历史 (${delta.subjectId}→${delta.objectId}) 从 ${prevKey} 到 ${toKey} 非法（必须严格沿 unmet→acquainted→identified 递增，信任波动请用 facetKey="trust"）`,
        });
      }
    } else {
      delta.fromStateKey = previous?.stateKey ?? delta.fromStateKey ?? "initial";
      delta.fromState = previous?.toState ?? delta.fromState ?? "初始关系";
      if (report && previous && toKey === previous.stateKey) {
        violations.push({
          ruleId: "PLANNING_STATE_NOOP_REPEAT",
          chapterNumber: card.chapterNumber,
          arcId: card.arcId,
          severity: "blocker",
          message: `第 ${card.chapterNumber} 章关系轨道 ${delta.facetKey} (${delta.subjectId}→${delta.objectId}) 停留在第 ${previous.chapterNumber} 章的 ${previous.stateKey}，无实质变化`,
        });
      }
    }
    tracks[key] = {
      dimension: delta.dimension,
      subjectId: delta.subjectId,
      objectId: delta.objectId,
      facetKey: delta.facetKey,
      trackKey: delta.trackKey!,
      stateKey: toKey,
      toState: delta.toState,
      chapterNumber: card.chapterNumber,
      deltaId: delta.id,
    };
    return;
  }

  if (delta.dimension === "belief") {
    if (report && !delta.trackKey?.trim()) {
      violations.push({
        ruleId: "PLANNING_TRACK_KEY_MISSING",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章信念 Delta "${delta.id}" 缺少稳定 trackKey`,
      });
      return;
    }
    const toKey = (delta.toStateKey ?? delta.toState ?? "").trim();
    delta.toStateKey = toKey;
    delta.fromStateKey = previous?.stateKey ?? delta.fromStateKey ?? "initial";
    delta.fromState = previous?.toState ?? delta.fromState ?? "初始信念";
    if (report && previous && toKey === previous.stateKey) {
      violations.push({
        ruleId: "PLANNING_STATE_NOOP_REPEAT",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章信念轨道 "${delta.trackKey}" (${delta.subjectId}) 停留在第 ${previous.chapterNumber} 章状态，无实质演进`,
      });
    }
    tracks[key] = {
      dimension: delta.dimension,
      subjectId: delta.subjectId,
      trackKey: delta.trackKey!,
      stateKey: toKey,
      toState: delta.toState,
      chapterNumber: card.chapterNumber,
      deltaId: delta.id,
    };
    return;
  }

  if (delta.dimension === "facet" && delta.facetKey) {
    const facet = facetsByKey.get(delta.facetKey);
    if (previous) {
      delta.fromState = previous.toState;
      delta.fromStateKey = previous.stateKey;
    } else if (!delta.fromState?.trim() && facet?.orderedValues?.length) {
      const toIdx = facet.orderedValues.indexOf(delta.toState);
      delta.fromState =
        toIdx > 0 ? facet.orderedValues[toIdx - 1]! : facet.orderedValues[0]!;
      delta.fromStateKey = delta.fromState;
    } else if (!delta.fromState?.trim()) {
      delta.fromState = "初始状态";
    }
    delta.toStateKey = delta.toState;
    tracks[key] = {
      dimension: delta.dimension,
      subjectId: delta.subjectId,
      facetKey: delta.facetKey,
      trackKey: delta.facetKey,
      stateKey: delta.toState,
      toState: delta.toState,
      chapterNumber: card.chapterNumber,
      deltaId: delta.id,
    };
    return;
  }

  // Other dimensions (location / possession / standing / vitality):
  // - `location` is single-valued (a character occupies one place at a time), so always hydrate from previous.
  // - `possession / standing / vitality` are multi-aspect prose tracks (multiple items, titles, injuries);
  //   hydrate from previous when omitted or placeholder, but preserve an explicit non-placeholder fromState
  //   so Patcher edits are never reverted by unrelated earlier deltas on the same broad dimension.
  const isMultiAspectOpenDim =
    delta.dimension === "possession" ||
    delta.dimension === "standing" ||
    delta.dimension === "vitality";
  const rawFrom = delta.fromState?.trim() ?? "";
  const isPlaceholderFrom =
    !rawFrom || rawFrom.startsWith("变化前(") || rawFrom === "初始状态";
  if (previous) {
    if (!isMultiAspectOpenDim || isPlaceholderFrom) {
      delta.fromState = previous.toState;
      delta.fromStateKey = previous.stateKey;
    } else if (!delta.fromStateKey?.trim()) {
      delta.fromStateKey = previous.stateKey;
    }
  } else if (!rawFrom) {
    delta.fromState = `变化前(${delta.dimension})`;
  }
  delta.toStateKey = delta.toStateKey ?? delta.toState;
  tracks[key] = {
    dimension: delta.dimension,
    subjectId: delta.subjectId,
    ...(delta.objectId ? { objectId: delta.objectId } : {}),
    trackKey: delta.trackKey ?? delta.dimension,
    stateKey: delta.toStateKey,
    toState: delta.toState,
    chapterNumber: card.chapterNumber,
    deltaId: delta.id,
  };
}

function findOrCreateRevealTopic(
  topics: OutlineRegistry["revealTopics"],
  rawKey: string,
): OutlineRegistry["revealTopics"][number] {
  const norm = normalizeTopicToken(rawKey);
  const existing = topics.find(
    (candidate) =>
      candidate.topicKey === rawKey ||
      normalizeTopicToken(candidate.topicKey) === norm ||
      normalizeTopicToken(candidate.canonicalLabel) === norm,
  );
  if (existing) return existing;
  const created: OutlineRegistry["revealTopics"][number] = {
    topicKey: rawKey,
    canonicalLabel: rawKey,
    relatedForeshadowingIds: [],
    status: "planned",
    readerStage: "seeded",
    characterStages: {},
  };
  topics.push(created);
  return created;
}

function syncDerivedCharacterRevealFromKnowledge(
  topics: OutlineRegistry["revealTopics"],
  delta: StateDeltaSpec,
  card: ChapterOutlineCard,
): void {
  if (delta.dimension !== "knowledge" || !delta.trackKey) return;
  const stage = knowledgeStageToRevealStage(delta.toStateKey);
  if (!stage) return;
  const norm = normalizeTopicToken(delta.trackKey);
  const topic = topics.find(
    (candidate) =>
      candidate.topicKey === delta.trackKey ||
      normalizeTopicToken(candidate.topicKey) === norm ||
      normalizeTopicToken(candidate.canonicalLabel) === norm,
  );
  if (!topic) return;
  const characterStages = { ...(topic.characterStages ?? {}) };
  const prev = characterStages[delta.subjectId];
  if (!prev || REVEAL_RANK[stage] >= REVEAL_RANK[prev.stage]) {
    characterStages[delta.subjectId] = {
      stage,
      chapterNumber: card.chapterNumber,
    };
  }
  topic.characterStages = characterStages;
}

function applyReaderRevealUpdate(
  topics: OutlineRegistry["revealTopics"],
  update: RevealProgressUpdate,
  card: ChapterOutlineCard,
  violations: DryRunViolation[],
  report: boolean,
): void {
  const topic = findOrCreateRevealTopic(topics, update.topicKey);
  const readerBefore = initialReaderStage(topic);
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
  // Backward-compatible validation if legacy characterProgress was supplied
  if (update.characterProgress?.length) {
    const characterStages = { ...(topic.characterStages ?? {}) };
    for (const progress of update.characterProgress) {
      const previous = characterStages[progress.entityId];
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
        }
      }
      characterStages[progress.entityId] = {
        stage: progress.stageAfter,
        chapterNumber: card.chapterNumber,
      };
    }
    topic.characterStages = characterStages;
  }
}

function validateKeyEventBeat(
  card: ChapterOutlineCard,
  keyEventPolicies: NarrativeKeyEventPolicy[] | undefined,
  violations: DryRunViolation[],
): void {
  if (!card.keyEventKey) return;
  const policy = keyEventPolicies?.find(
    (candidate) => candidate.eventKey === card.keyEventKey,
  );
  if (
    policy?.requiredSceneFunctions?.length &&
    !card.keyEventBeatNote?.trim() &&
    !card.keyEventRealization
  ) {
    violations.push({
      ruleId: "KEY_EVENT_BEAT_NOTE_MISSING",
      chapterNumber: card.chapterNumber,
      arcId: card.arcId,
      severity: "blocker",
      message: `第 ${card.chapterNumber} 章关键事件 "${card.keyEventKey}" 缺少 keyEventBeatNote，请用 1~2 句话说明本章如何兑现声明功能 [${policy.requiredSceneFunctions.join("、")}]`,
    });
  }
}

/**
 * Pure host state machine projection:
 * - Never mutates caller's cards or registry
 * - Hydrates `fromState` / `fromStateKey` authoritatively from historical + canon state
 * - Derives per-character reveal stages single-source from `knowledge` deltas
 * - Enforces monotonic progression on knowledge, acquaintance, and reader reveals
 */
export function hydrateAndProjectPlanningState(input: {
  cards: ChapterOutlineCard[];
  historicalCards?: ChapterOutlineCard[];
  registry?: OutlineRegistry;
  facetRegistry?: FacetDefinition[];
  keyEventPolicies?: NarrativeKeyEventPolicy[];
  currentFacts?: TemporalFactRecord[];
}): PlanningStateProjection {
  const tracks: Record<string, TrackPoint> = {};
  const revealTopics = structuredClone(input.registry?.revealTopics ?? []);
  const violations: DryRunViolation[] = [];
  const facetsByKey = new Map(
    (input.facetRegistry ?? []).map((f) => [f.facetKey, f] as const),
  );

  seedTracksFromCanonFacts(tracks, input.currentFacts);

  const clonedHistory = structuredClone(input.historicalCards ?? []);
  const clonedCandidates = structuredClone(input.cards);
  const candidateChapters = new Set(clonedCandidates.map((card) => card.chapterNumber));
  const allCards = [...clonedHistory, ...clonedCandidates].sort(
    (left, right) => left.chapterNumber - right.chapterNumber,
  );

  for (const card of allCards) {
    const report = candidateChapters.has(card.chapterNumber);
    if (report) {
      validateKeyEventBeat(card, input.keyEventPolicies, violations);
    }
    // Apply reader reveals first so matching reveal topics exist for single-source character sync
    for (const update of card.revealUpdates ?? []) {
      applyReaderRevealUpdate(revealTopics, update, card, violations, report);
    }
    if (report && card.revealTopicKey && (card.revealUpdates ?? []).length === 0) {
      violations.push({
        ruleId: "REVEAL_STRUCTURE_MISSING",
        chapterNumber: card.chapterNumber,
        arcId: card.arcId,
        severity: "blocker",
        message: `第 ${card.chapterNumber} 章标了 revealTopicKey="${card.revealTopicKey}"，必须同章提供 revealUpdates（含 topicKey 与 readerStageAfter）`,
      });
    }
    for (const delta of card.plannedDeltas ?? []) {
      hydrateAndValidateDelta(delta, card, tracks, facetsByKey, violations, report);
      syncDerivedCharacterRevealFromKnowledge(revealTopics, delta, card);
    }
  }

  return {
    cards: clonedCandidates.sort((a, b) => a.chapterNumber - b.chapterNumber),
    tracks,
    revealTopics,
    violations,
  };
}

/** Backwards-compatible pure alias */
export function projectPlanningState(input: {
  cards: ChapterOutlineCard[];
  historicalCards?: ChapterOutlineCard[];
  registry?: OutlineRegistry;
  facetRegistry?: FacetDefinition[];
  keyEventPolicies?: NarrativeKeyEventPolicy[];
  currentFacts?: TemporalFactRecord[];
  additionalKnownTrackKeys?: Set<string>;
}): PlanningStateProjection {
  return hydrateAndProjectPlanningState(input);
}

/**
 * Renders a compact full-history ledger of knowledge/relationship/belief/facet tracks
 * so planners and patchers know every exact endpoint without guessing.
 */
export function renderPlanningTrackLedger(
  cards: ChapterOutlineCard[],
  options: { maxTracks?: number; maxPointsPerTrack?: number; maxChars?: number } = {},
): string {
  const maxTracks = options.maxTracks ?? 40;
  const maxPointsPerTrack = options.maxPointsPerTrack ?? 4;
  const maxChars = options.maxChars ?? 4200;
  const groups = new Map<string, { label: string; points: string[] }>();
  for (const card of [...cards].sort((left, right) => left.chapterNumber - right.chapterNumber)) {
    for (const delta of card.plannedDeltas ?? []) {
      if (
        delta.dimension !== "knowledge" &&
        delta.dimension !== "relationship" &&
        delta.dimension !== "belief" &&
        delta.dimension !== "facet"
      ) {
        continue;
      }
      const key = canonicalTrackStorageKey(delta);
      const label =
        delta.dimension === "relationship"
          ? `relationship(${delta.facetKey ?? "?"})｜${delta.subjectId}→${delta.objectId ?? "?"}`
          : delta.dimension === "facet"
            ? `facet(${delta.facetKey ?? "?"})｜${delta.subjectId}`
            : `${delta.dimension}｜${delta.subjectId}｜track=${delta.trackKey ?? "?"}`;
      const group = groups.get(key) ?? { label, points: [] };
      group.points.push(
        `Ch.${card.chapterNumber}: ${delta.fromStateKey ?? delta.fromState ?? "?"}→${delta.toStateKey ?? delta.toState ?? "?"}（${String(delta.toState ?? "").slice(0, 48)}）`,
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

/**
 * Compiles a deterministic world & knowledge state snapshot for the independent
 * end-of-arc semantic auditor (and patcher), eliminating manual state arithmetic by LLMs.
 */
export function renderPlanningWorldSnapshot(input: {
  cards: ChapterOutlineCard[];
  historicalCards?: ChapterOutlineCard[];
  projection: PlanningStateProjection;
  entities?: EntityRecord[];
  stageCatalog?: StageLocationSpec[];
  antagonistEntityIds?: string[];
}): string {
  const nameOf = new Map(
    (input.entities ?? []).map((e) => [e.id, `${e.canonicalName}(${e.id})`] as const),
  );
  const stageNameOf = new Map(
    (input.stageCatalog ?? []).map((s) => [s.entityId, `${s.name}(${s.entityId})`] as const),
  );
  const labelEntity = (id: string): string => nameOf.get(id) ?? id;
  const labelStage = (id: string): string => stageNameOf.get(id) ?? id;

  const lines: string[] = [];

  // 1. Per-character knowledge & facet & relationship endpoints
  const bySubject = new Map<string, TrackPoint[]>();
  for (const point of Object.values(input.projection.tracks)) {
    const list = bySubject.get(point.subjectId) ?? [];
    list.push(point);
    bySubject.set(point.subjectId, list);
  }
  lines.push("【一、截至本幕末各角色确定性状态与知情边界（宿主状态机计算）】");
  for (const [subjectId, points] of bySubject.entries()) {
    const facets = points
      .filter((p) => p.dimension === "facet")
      .map((p) => `${p.facetKey}=${p.toState}(Ch.${p.chapterNumber})`);
    const knows = points
      .filter((p) => p.dimension === "knowledge")
      .map((p) => `${p.trackKey}:${p.stateKey}(Ch.${p.chapterNumber}，「${p.toState.slice(0, 32)}」)`);
    const rels = points
      .filter((p) => p.dimension === "relationship")
      .map((p) => `${p.facetKey}→${labelEntity(p.objectId ?? "?")}:${p.stateKey}(Ch.${p.chapterNumber})`);
    const parts = [
      facets.length ? `阶位/属性=[${facets.join("；")}]` : "",
      knows.length ? `已知情报=[${knows.join("；")}]` : "",
      rels.length ? `关系=[${rels.join("；")}]` : "",
    ].filter(Boolean);
    if (parts.length > 0) {
      lines.push(`- ${labelEntity(subjectId)}：${parts.join(" | ")}`);
    }
  }

  // 2. Reader reveal table
  if (input.projection.revealTopics.length > 0) {
    lines.push("\n【二、读者揭示进度表（宿主单源派生）】");
    for (const topic of input.projection.revealTopics) {
      const chars = Object.entries(topic.characterStages ?? {})
        .map(([eid, st]) => `${labelEntity(eid)}=${st.stage}(Ch.${st.chapterNumber})`)
        .join("、");
      lines.push(
        `- ${topic.topicKey}：读者阶段=${topic.readerStage ?? topic.status}${topic.confirmedChapter ? `(Ch.${topic.confirmedChapter}确认)` : ""}${chars ? `｜人物认知=[${chars}]` : ""}`,
      );
    }
  }

  // 3. Antagonist & critical decision chapters spotlight
  const antagonistSet = new Set(input.antagonistEntityIds ?? []);
  const criticalChapters = input.cards.filter(
    (card) =>
      card.requiresCharacterSim ||
      Boolean(card.keyEventKey) ||
      (card.shockType && card.shockType !== "none") ||
      (card.participantIds ?? []).some((id) => antagonistSet.has(id)),
  );
  if (criticalChapters.length > 0) {
    lines.push("\n【三、本幕重点复核章（关键抉择 / 关键事件 / 反派出场）】");
    for (const card of criticalChapters) {
      const tags = [
        card.requiresCharacterSim ? "关键抉择" : "",
        card.keyEventKey ? `关键事件:${card.keyEventKey}` : "",
        card.shockType && card.shockType !== "none" ? `冲击:${card.shockType}` : "",
        (card.participantIds ?? []).some((id) => antagonistSet.has(id)) ? "反派在场" : "",
      ].filter(Boolean);
      lines.push(
        `- Ch.${card.chapterNumber}《${card.workingTitle}》[${tags.join("/")}] 舞台=${labelStage(card.stageId)}｜Day ${card.targetStoryTime?.day ?? "?"}｜在场=[${(card.participantIds ?? []).map(labelEntity).join("、")}]${card.keyEventBeatNote ? `｜事件戏核：${card.keyEventBeatNote}` : ""}`,
      );
    }
  }

  // 4. Restricted stages discovery status
  const restrictedStages = (input.stageCatalog ?? []).filter(
    (s) => (s.discoveryPredicates?.length ?? 0) > 0,
  );
  if (restrictedStages.length > 0) {
    lines.push("\n【四、受限/隐秘舞台清单】");
    for (const st of restrictedStages) {
      lines.push(
        `- ${st.name}(${st.entityId})：解锁条件=${st.discoveryPredicates!.map((p) => `${p.subjectId} ${p.predicate} ${p.objectEntityId ?? p.label}`).join(" & ")}`,
      );
    }
  }

  return lines.join("\n").slice(0, 6000);
}
