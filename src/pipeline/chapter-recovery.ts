import type {
  AuditReport,
  ChapterCandidateSnapshot,
  ChapterRunRecord,
} from "../domain/index.js";

const MAX_CANDIDATE_HISTORY = 12;

function violationCounts(report: AuditReport): {
  blocker: number;
  major: number;
  minor: number;
} {
  return {
    blocker: report.violations.filter((v) => v.severity === "blocker").length,
    major: report.violations.filter((v) => v.severity === "major").length,
    minor: report.violations.filter((v) => v.severity === "minor").length,
  };
}

function compareCandidates(
  left: ChapterCandidateSnapshot,
  right: ChapterCandidateSnapshot,
): number {
  const leftPass = left.auditReport.verdict === "PASS" ? 1 : 0;
  const rightPass = right.auditReport.verdict === "PASS" ? 1 : 0;
  if (leftPass !== rightPass) return leftPass - rightPass;

  const leftCounts = violationCounts(left.auditReport);
  const rightCounts = violationCounts(right.auditReport);
  for (const severity of ["blocker", "major", "minor"] as const) {
    if (leftCounts[severity] !== rightCounts[severity]) {
      return rightCounts[severity] - leftCounts[severity];
    }
  }

  const scoreDifference =
    (left.auditReport.auditScore ?? 0) - (right.auditReport.auditScore ?? 0);
  if (scoreDifference !== 0) return scoreDifference;
  return left.capturedAt - right.capturedAt;
}

export function hasActionableAuditViolations(report: AuditReport): boolean {
  return report.violations.some(
    (violation) =>
      violation.severity === "blocker" || violation.severity === "major",
  );
}

export function requiresStructuralRepair(run: ChapterRunRecord): boolean {
  const report = run.auditReport;
  if (!report) return false;
  if (
    report.verdict === "REJECT_STRUCTURAL" ||
    report.violations.some(
      (violation) => violation.repairScope === "structural_replan",
    )
  ) {
    return true;
  }

  const minimumWords = run.brief?.chapterTarget.targetWordRange[0];
  if (!run.draft || !minimumWords || minimumWords <= 0) return false;
  return run.draft.wordCount < minimumWords * 0.8;
}

export function recordChapterCandidate(run: ChapterRunRecord): void {
  if (!run.brief || !run.draft || !run.auditReport) return;
  const snapshot: ChapterCandidateSnapshot = structuredClone({
    capturedAt: Date.now(),
    revisionCount: run.revisionCount,
    replanCount: run.replanCount,
    brief: run.brief,
    draft: run.draft,
    styleQualityReport: run.styleQualityReport,
    auditReport: run.auditReport,
  });
  const history = [...(run.candidateHistory ?? [])];
  const existingIndex = history.findIndex(
    (candidate) => candidate.draft.content === snapshot.draft.content,
  );
  if (existingIndex >= 0) {
    history[existingIndex] = snapshot;
  } else {
    history.push(snapshot);
  }
  run.candidateHistory = history.slice(-MAX_CANDIDATE_HISTORY);
}

export function getBestChapterCandidate(
  run: ChapterRunRecord,
): ChapterCandidateSnapshot | undefined {
  return [...(run.candidateHistory ?? [])].sort(compareCandidates).at(-1);
}

export function restoreBestChapterCandidate(run: ChapterRunRecord): boolean {
  const best = getBestChapterCandidate(run);
  if (!best) return false;

  run.brief = structuredClone(best.brief);
  run.draft = structuredClone(best.draft);
  run.styleQualityReport = best.styleQualityReport
    ? structuredClone(best.styleQualityReport)
    : undefined;
  run.auditReport = structuredClone(best.auditReport);
  run.compiledContext = undefined;
  run.memoryProposal = undefined;
  run.verificationResult = undefined;
  run.styleEditRound = 0;
  run.styleReplacements = [];
  return true;
}
