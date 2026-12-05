import type {
  BookRoadmap,
  ChapterOutlineCard,
  EntityRecord,
  NarrativeKeyEventPolicy,
  StateDeltaSpec,
  TemporalFactRecord,
  VolumePlan,
  VolumeReconciliationReport,
} from "../domain/index.js";
import { evaluateSinglePredicate } from "./reconciler.js";

export interface BookPlanAuditIssue {
  ruleId: string;
  severity: "blocker" | "warning";
  message: string;
  milestoneId?: string;
  chapterNumber?: number;
}

export interface BookPlanAuditReport {
  passed: boolean;
  targetChapters: number;
  plannedCardsCount: number;
  missingChapters: number[];
  fulfilledMilestoneIds: string[];
  missedMilestoneIds: string[];
  issues: BookPlanAuditIssue[];
}

function sameDeltaTarget(left: StateDeltaSpec, right: StateDeltaSpec): boolean {
  return (
    left.subjectId === right.subjectId &&
    left.dimension === right.dimension &&
    left.facetKey === right.facetKey &&
    left.objectId === right.objectId &&
    left.toState === right.toState
  );
}

export function auditBookPlanCompletion(input: {
  targetChapters: number;
  roadmap?: BookRoadmap;
  volumes: VolumePlan[];
  cards: ChapterOutlineCard[];
  keyEventPolicies?: NarrativeKeyEventPolicy[];
  volumeReconciliations?: VolumeReconciliationReport[];
  activeEntities?: EntityRecord[];
  getFactsAtChapter?: (chapter: number) => TemporalFactRecord[];
}): BookPlanAuditReport {
  const issues: BookPlanAuditIssue[] = [];
  const chapterNumbers = new Set(input.cards.map((card) => card.chapterNumber));
  const missingChapters: number[] = [];
  for (let chapter = 1; chapter <= input.targetChapters; chapter++) {
    if (!chapterNumbers.has(chapter)) missingChapters.push(chapter);
  }
  if (missingChapters.length > 0) {
    issues.push({
      ruleId: "BOOK_CHAPTER_COVERAGE",
      severity: "blocker",
      message: `全书缺少 ${missingChapters.length} 张章卡，示例=${missingChapters.slice(0, 12).join(",")}`,
    });
  }

  const milestones = [
    ...(input.roadmap?.phases ?? []).flatMap((phase) => phase.milestoneDeltas ?? []),
    ...input.volumes.flatMap((volume) => volume.milestoneDeltas ?? []),
  ];
  const uniqueMilestones = new Map(milestones.map((milestone) => [milestone.id, milestone]));
  const fulfilledMilestoneIds: string[] = [];
  const missedMilestoneIds: string[] = [];
  for (const milestone of uniqueMilestones.values()) {
    const fulfilled = input.cards.some((card) =>
      (card.plannedDeltas ?? []).some(
        (delta) =>
          delta.fulfillsMilestoneIds?.includes(milestone.id) &&
          sameDeltaTarget(delta, milestone),
      ),
    );
    if (fulfilled) {
      fulfilledMilestoneIds.push(milestone.id);
    } else {
      missedMilestoneIds.push(milestone.id);
      issues.push({
        ruleId: "BOOK_MILESTONE_NOT_PLANNED",
        severity: "blocker",
        milestoneId: milestone.id,
        message: `里程碑 "${milestone.id}" 没有目标状态完全一致且带血缘的章卡 Delta：${milestone.subjectId} -> ${milestone.toState}`,
      });
    }
  }

  const entitiesById = new Map(
    (input.activeEntities ?? []).map((entity) => [entity.id, entity]),
  );
  for (const phase of input.roadmap?.phases ?? []) {
    if (phase.estimatedChapterSpan[1] > input.targetChapters) continue;
    for (const assertion of phase.exitPredicates ?? []) {
      const facts = input.getFactsAtChapter?.(phase.estimatedChapterSpan[1]);
      const result = facts
        ? evaluateSinglePredicate(assertion, entitiesById, facts)
        : { passed: false, actualSummary: "missing historical facts" };
      if (!result.passed) {
        issues.push({
          ruleId: "BOOK_PHASE_EXIT_PREDICATE_FAILED",
          severity: "blocker",
          message: `Roadmap Phase ${phase.phaseIndex} 退出谓词 "${assertion.label}" 未通过：${result.actualSummary}`,
        });
      }
    }
  }

  for (const policy of input.keyEventPolicies ?? []) {
    const occurrences = input.cards.filter(
      (card) => card.keyEventKey === policy.eventKey,
    );
    if (occurrences.length > policy.maxOccurrences) {
      issues.push({
        ruleId: "BOOK_KEY_EVENT_OVERFLOW",
        severity: "blocker",
        message: `关键事件 "${policy.eventKey}" 共 ${occurrences.length} 次，超过上限 ${policy.maxOccurrences}`,
      });
    }
    if (policy.requiredMilestoneId && occurrences.length === 0) {
      issues.push({
        ruleId: "BOOK_REQUIRED_KEY_EVENT_MISSING",
        severity: "blocker",
        milestoneId: policy.requiredMilestoneId,
        message: `关键事件 "${policy.eventKey}" 未出现，无法兑现里程碑 "${policy.requiredMilestoneId}"`,
      });
    }
  }

  for (const volume of input.volumes) {
    if (volume.chapterRange[1] > input.targetChapters) continue;
    const report = input.volumeReconciliations?.find(
      (candidate) => candidate.volumeNumber === volume.volumeNumber,
    );
    if (report?.status !== "reconciled") {
      issues.push({
        ruleId: "BOOK_VOLUME_NOT_RECONCILED",
        severity: "blocker",
        message: `第 ${volume.volumeNumber} 卷对账状态为 ${report?.status ?? "missing"}，全书不得判定完成`,
      });
    }
  }

  return {
    passed: issues.every((issue) => issue.severity !== "blocker"),
    targetChapters: input.targetChapters,
    plannedCardsCount: input.cards.length,
    missingChapters,
    fulfilledMilestoneIds,
    missedMilestoneIds,
    issues,
  };
}
