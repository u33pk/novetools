import type { Usage } from "@earendil-works/pi-ai";
import type { IsolatedRoleAgentRunner } from "../agents/index.js";
import type { RoleExecutionOverrides, RoleStreamObserver } from "../agents/agent-invoker.js";
import type { ContextCompiler } from "../context/index.js";
import type { TypedDecisionProvider } from "../decision/index.js";
import type {
  AftershockDebt,
  BriefCandidateSnapshot,
  BriefGateReport,
  ChapterBrief,
  ChapterOutlineCard,
  ChapterRunRecord,
  DirectorCandidateRecord,
  DirectorCandidateReviewReport,
  DirectorCandidateUsage,
  DirectorChallengeRiskProfile,
  DirectorChallengeRunRecord,
  DirectorChallengeSelection,
  DirectorReviewViolation,
  NoveConfig,
  RoleModelProfile,
  StageLocationSpec,
} from "../domain/index.js";
import { sha256Hex } from "../storage/index.js";
import {
  evaluateDirectorBrief,
  formatBriefGateFeedback,
  recordBriefCandidate,
  requiresBriefStructuralRepair,
  restoreBestBriefCandidate,
  type DirectorBriefGateInput,
} from "./director-brief-gate.js";

export interface DirectorChallengeContext {
  directorInput: ReturnType<ContextCompiler["compileDirectorInput"]>;
  prePlannedCard?: ChapterOutlineCard;
  stageCatalog?: StageLocationSpec[];
  gateInput: Omit<DirectorBriefGateInput, "brief">;
  prepareBrief: (brief: ChapterBrief) => ChapterBrief;
  persist: () => void;
  signal?: AbortSignal;
  onMainStream?: RoleStreamObserver;
}

const EMPTY_USAGE: DirectorCandidateUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  costUsd: 0,
  costFromProvider: false,
};
const HARD_SEVERITIES = new Set(["blocker", "major"]);

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1800);
}

function executionOverrides(profile: RoleModelProfile): RoleExecutionOverrides {
  return {
    providerOverride: profile.provider,
    modelIdOverride: profile.modelId,
    thinkingLevel: profile.thinkingLevel,
    temperature: profile.temperature,
    samplingParams: profile.samplingParams,
    maxTokens: profile.maxTokens,
    headers: profile.headers,
  };
}

function accumulateUsage(candidate: DirectorCandidateRecord, usage: Usage, kind: "director" | "review"): void {
  for (const target of [candidate.usage, kind === "director" ? candidate.directorUsage : candidate.reviewUsage]) {
    target.inputTokens += usage.input;
    target.outputTokens += usage.output;
    target.cacheReadTokens += usage.cacheRead;
    target.cacheWriteTokens += usage.cacheWrite;
    target.totalTokens += usage.totalTokens;
    target.costUsd += usage.cost.total;
    target.costFromProvider ||= usage.cost.totalFromProvider === true;
  }
}

function hardViolations(report?: BriefGateReport | DirectorCandidateReviewReport) {
  return (report?.violations ?? []).filter((violation) => HARD_SEVERITIES.has(violation.severity));
}

function reportEvidence(candidate: DirectorCandidateRecord): string[] {
  return [
    ...hardViolations(candidate.gateReport).map((v) => `${v.code}@${v.path}: ${v.message}`),
    ...hardViolations(candidate.reviewReport).map((v) => `${v.code}@${v.path}: ${v.message}`),
  ];
}

function candidateUsable(candidate?: DirectorCandidateRecord): boolean {
  return candidate?.status === "passed" && candidate.reviewReport?.passed === true;
}

function createCandidate(
  run: ChapterRunRecord,
  role: "main" | "challenger",
  profile: RoleModelProfile,
): DirectorCandidateRecord {
  return {
    candidateId: `${run.runId}:${role}`,
    role,
    provider: profile.provider,
    modelId: profile.modelId,
    profile: structuredClone(profile),
    status: "pending",
    briefCandidateHistory: [],
    briefRepairCount: 0,
    replanCount: 0,
    modelCalls: 0,
    directorCalls: 0,
    reviewCalls: 0,
    latencyMs: 0,
    reviewLatencyMs: 0,
    usage: { ...EMPTY_USAGE },
    directorUsage: { ...EMPTY_USAGE },
    reviewUsage: { ...EMPTY_USAGE },
  };
}

export function computeDirectorChallengeRisk(input: {
  prePlannedCard?: ChapterOutlineCard;
  pendingAftershockDebts: AftershockDebt[];
  isolatedGroupCount?: number;
}): DirectorChallengeRiskProfile {
  const card = input.prePlannedCard;
  const dueAftershockCount = input.pendingAftershockDebts.filter(
    (debt) => debt.status === "pending" && card !== undefined && debt.dueByChapter <= card.chapterNumber,
  ).length;
  const irreversibleDeltaCount = (card?.plannedDeltas ?? []).filter(
    (delta) => delta.irreversibility === "irreversible",
  ).length;
  const parallelPov = card?.povConfig?.povMode === "parallel_cutaway" || (input.isolatedGroupCount ?? 0) >= 2;
  const complexSecrets = card?.narrativeFraming === "half_revealed_clue" && Boolean(card.underlyingTruth?.trim());
  const climaxOrExit = (card?.emotionTarget?.intensity ?? 0) >= 5 ||
    (card?.plannedDeltas ?? []).some((delta) => delta.dimension === "vitality");
  const reasons = [
    ...(dueAftershockCount >= 2 ? [`${dueAftershockCount} 笔到期余波`] : []),
    ...(irreversibleDeltaCount >= 2 ? [`${irreversibleDeltaCount} 个不可逆 Delta`] : []),
    ...(parallelPov ? ["多视角/多线或物理阻隔并行"] : []),
    ...(complexSecrets ? ["半揭示线索与信息差边界"] : []),
    ...(climaxOrExit ? ["关键高潮或人物退场"] : []),
  ];
  return {
    triggered: reasons.length > 0,
    reasons,
    dueAftershockCount,
    irreversibleDeltaCount,
    parallelPov,
    complexSecrets,
    climaxOrExit,
  };
}

export function shouldEscalateDirectorChallenge(
  report: BriefGateReport,
  currentRepairCount: number,
): boolean {
  return currentRepairCount >= 1 || requiresBriefStructuralRepair(report);
}

export function selectDirectorChallengeCandidate(
  state: DirectorChallengeRunRecord,
): DirectorChallengeSelection {
  const main = state.candidates.find((candidate) => candidate.role === "main");
  const challenger = state.candidates.find((candidate) => candidate.role === "challenger");
  const mainUsable = candidateUsable(main);
  const challengerUsable = candidateUsable(challenger);
  const degraded = state.candidates.some((candidate) => candidate.status === "error" || Boolean(candidate.reviewError));
  if (mainUsable && !challengerUsable) {
    return {
      decision: "KEEP_MAIN",
      winnerCandidateId: main!.candidateId,
      reason: "主候选通过硬约束和独立复核；挑战者存在硬缺陷或未完成复核，不替换。",
      evidence: challenger ? reportEvidence(challenger) : [],
      degraded,
    };
  }
  if (challengerUsable && !mainUsable) {
    if (main?.status === "passed" && !main.reviewReport && !main.reviewError) {
      return { decision: "NEEDS_HUMAN", reason: "主候选尚未完成独立复核，不能仅凭挑战者可用就换型。", evidence: [], degraded };
    }
    if (main?.status === "passed" && main.reviewError) {
      return { decision: "NEEDS_HUMAN", reason: "主候选复核不可用，不能把服务故障误当作挑战者的实质优势。", evidence: [], degraded };
    }
    return {
      decision: "ADOPT_CHALLENGER",
      winnerCandidateId: challenger!.candidateId,
      reason: "主候选存在已验真的硬缺陷，挑战者通过全部检查且未引入新的硬缺陷。",
      evidence: main ? reportEvidence(main) : [],
      degraded,
    };
  }
  if (mainUsable && challengerUsable) {
    return {
      decision: "KEEP_MAIN",
      winnerCandidateId: main!.candidateId,
      reason: "两份候选均可用；没有可验真的关键责任缺口证明挑战者具有实质优势，保留主候选避免漂移。",
      evidence: [],
      degraded,
    };
  }
  return {
    decision: "NEEDS_HUMAN",
    reason: "两份候选均未同时通过硬约束与独立复核，禁止选择缺点较少的一份直接写正文。",
    evidence: state.candidates.flatMap(reportEvidence),
    degraded,
  };
}

function valueAtPath(value: unknown, path: string): unknown {
  const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let current = value;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function normalizeReviewReport(
  candidate: DirectorCandidateRecord,
  reviewer: RoleModelProfile,
  parsed: { violations?: Array<Partial<DirectorReviewViolation>> },
): DirectorCandidateReviewReport {
  const violations: DirectorReviewViolation[] = [];
  const discardedClaims: string[] = [];
  for (const [index, item] of (parsed.violations ?? []).entries()) {
    const path = typeof item.path === "string" ? item.path : "";
    const evidence = typeof item.evidence === "string" ? item.evidence : "";
    const target = valueAtPath(candidate.brief, path);
    const serialized = typeof target === "string" ? target : JSON.stringify(target);
    if (!path || !evidence || target === undefined || !serialized?.includes(evidence)) {
      discardedClaims.push(`violations[${index}] 字段或证据验真失败：${path || "(missing path)"}`);
      continue;
    }
    const severity = ["blocker", "major", "minor"].includes(item.severity ?? "")
      ? item.severity!
      : "major";
    const repairScope = ["objective_patch", "single_scene", "structural_replan"].includes(item.repairScope ?? "")
      ? item.repairScope!
      : "structural_replan";
    violations.push({
      code: typeof item.code === "string" && item.code.trim() ? item.code : "REVIEW_ISSUE",
      severity,
      repairScope,
      path,
      evidence,
      message: typeof item.message === "string" ? item.message : "独立复核发现分镜问题",
      suggestion: typeof item.suggestion === "string" ? item.suggestion : "仅修复对应场景并重新验收完整 brief",
    });
  }
  return {
    passed: !violations.some((violation) => HARD_SEVERITIES.has(violation.severity)),
    violations,
    discardedClaims,
    reviewerProvider: reviewer.provider,
    reviewerModelId: reviewer.modelId,
    checkedAt: Date.now(),
  };
}

export class DirectorChallengeCoordinator {
  constructor(
    private readonly roleRunner: IsolatedRoleAgentRunner,
    private readonly config: NoveConfig,
    private readonly decisionProvider?: TypedDecisionProvider,
  ) {}

  private challengeConfig() {
    const config = this.config.directorChallenge;
    if (!config?.enabled) throw new Error("Director 挑战机制未启用。");
    if (!config.challenger || !config.reviewer) {
      throw new Error("高风险章启用双 Director 前必须配置 challenger 与独立 reviewer。");
    }
    const candidateModels = [this.config.roles.director.modelId, config.challenger.modelId];
    if (candidateModels.includes(config.reviewer.modelId)) {
      throw new Error("独立 reviewer 不得复用主 Director 或挑战者模型。");
    }
    if ((config.maxModelCalls ?? 10) < 2) {
      throw new Error("双 Director 的 maxModelCalls 至少为 2。");
    }
    return { ...config, challenger: config.challenger, reviewer: config.reviewer };
  }

  private inputHash(context: DirectorChallengeContext): string {
    const gate = context.gateInput;
    return sha256Hex(JSON.stringify({
      directorInput: context.directorInput,
      prePlannedCard: context.prePlannedCard,
      gate: {
        ...gate,
        entityIds: [...(gate.entityIds ?? [])].sort(),
        stageIds: [...(gate.stageIds ?? [])].sort(),
        suppressedEntityIds: [...(gate.suppressedEntityIds ?? [])].sort(),
      },
    }));
  }

  assertInputHash(run: ChapterRunRecord, context: DirectorChallengeContext): void {
    const expected = run.directorChallenge?.inputHash;
    if (expected && expected !== this.inputHash(context)) {
      throw new Error("Director 候选的输入快照 hash 已变化，禁止混用旧候选。");
    }
  }

  async initializePair(
    run: ChapterRunRecord,
    risk: DirectorChallengeRiskProfile,
    context: DirectorChallengeContext,
  ): Promise<void> {
    const config = this.challengeConfig();
    const now = Date.now();
    run.directorChallenge = {
      inputHash: this.inputHash(context),
      reviewerProfile: structuredClone(config.reviewer),
      risk,
      status: "active",
      candidates: [
        createCandidate(run, "main", this.config.roles.director),
        createCandidate(run, "challenger", config.challenger),
      ],
      selectionRepairCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await Promise.all(run.directorChallenge.candidates.map((candidate) =>
      this.generateCandidate(run, candidate, context, { fresh: true }),
    ));
    this.syncMainPreview(run);
  }

  async initializeFromMain(
    run: ChapterRunRecord,
    risk: DirectorChallengeRiskProfile,
    context: DirectorChallengeContext,
  ): Promise<void> {
    const config = this.challengeConfig();
    const main = createCandidate(run, "main", this.config.roles.director);
    main.brief = run.brief;
    main.gateReport = run.briefGateReport;
    main.status = run.briefGateReport?.passed ? "passed" : run.brief ? "gate_failed" : "pending";
    main.briefCandidateHistory = structuredClone(run.briefCandidateHistory ?? []);
    main.briefRepairCount = run.briefRepairCount ?? 0;
    main.modelCalls = Math.max(1, main.briefCandidateHistory.length);
    main.directorCalls = main.modelCalls;
    const now = Date.now();
    run.directorChallenge = {
      inputHash: this.inputHash(context),
      reviewerProfile: structuredClone(config.reviewer),
      risk: { ...risk, triggered: true, reasons: [...risk.reasons, "主 Director 连续修复失败或需要结构重排"] },
      status: "active",
      candidates: [main],
      selectionRepairCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    const challenger = createCandidate(run, "challenger", config.challenger);
    run.directorChallenge.candidates.push(challenger);
    await this.generateCandidate(run, challenger, context, { fresh: true });
    this.syncMainPreview(run);
  }

  private syncMainPreview(run: ChapterRunRecord): void {
    const main = run.directorChallenge?.candidates.find((candidate) => candidate.role === "main");
    run.brief = main?.brief;
    run.briefGateReport = main?.gateReport;
    run.briefCandidateHistory = main?.briefCandidateHistory ?? [];
    run.briefRepairCount = main?.briefRepairCount ?? 0;
    if (run.directorChallenge) run.directorChallenge.updatedAt = Date.now();
  }

  private candidateSignal(context: DirectorChallengeContext): AbortSignal {
    const timeout = AbortSignal.timeout(this.config.directorChallenge?.candidateTimeoutMs ?? 20 * 60 * 1000);
    return context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
  }

  private async generateCandidate(
    run: ChapterRunRecord,
    candidate: DirectorCandidateRecord,
    context: DirectorChallengeContext,
    options: { fresh: boolean; feedback?: string },
  ): Promise<void> {
    const startedAt = Date.now();
    const profile = candidate.profile ?? (candidate.role === "main"
      ? this.config.roles.director
      : this.challengeConfig().challenger);
    candidate.status = "repairing";
    candidate.lastError = undefined;
    candidate.reviewError = undefined;
    candidate.pendingRequest = { fresh: options.fresh, feedback: options.feedback };
    candidate.modelCalls += 1;
    candidate.directorCalls += 1;
    context.persist();
    try {
      const brief = await this.roleRunner.runDirector({
        targetChapterNumber: run.chapterNumber,
        ...context.directorInput,
        hostRepetitionGuard: context.directorInput.repetitionGuard,
        prePlannedCard: context.prePlannedCard,
        previousBrief: options.fresh ? undefined : candidate.brief,
        rejectionFeedback: options.feedback,
        executionOverrides: executionOverrides(profile),
        onUsage: (usage) => accumulateUsage(candidate, usage, "director"),
        signal: this.candidateSignal(context),
        onStream: candidate.role === "main" ? context.onMainStream : undefined,
      });
      candidate.brief = context.prepareBrief(brief);
      candidate.pendingRequest = undefined;
      candidate.gateReport = undefined;
      candidate.reviewReport = undefined;
      candidate.status = "generated";
    } catch (error) {
      candidate.status = "error";
      candidate.lastError = errorText(error);
    } finally {
      candidate.latencyMs += Date.now() - startedAt;
      if (run.directorChallenge) run.directorChallenge.updatedAt = Date.now();
      context.persist();
    }
  }

  private async ensureChallenger(run: ChapterRunRecord, context: DirectorChallengeContext): Promise<void> {
    const state = run.directorChallenge!;
    if (state.candidates.some((candidate) => candidate.role === "challenger")) return;
    const challenger = createCandidate(run, "challenger", this.challengeConfig().challenger);
    state.candidates.push(challenger);
    await this.generateCandidate(run, challenger, context, { fresh: true });
  }

  private totalModelCalls(run: ChapterRunRecord): number {
    return (run.directorChallenge?.candidates ?? []).reduce((sum, candidate) => sum + candidate.modelCalls, 0);
  }

  async validateCandidates(run: ChapterRunRecord, context: DirectorChallengeContext): Promise<void> {
    this.assertInputHash(run, context);
    await this.ensureChallenger(run, context);
    const state = run.directorChallenge!;
    const maxModelCalls = this.challengeConfig().maxModelCalls ?? 10;

    for (let round = 0; round <= maxModelCalls; round++) {
      const toValidate = state.candidates.filter((candidate) => candidate.status === "generated" && candidate.brief);
      await Promise.all(toValidate.map(async (candidate) => {
        try {
          const aftershockDebts = Array.from(new Map([
            ...context.gateInput.aftershockDebts,
            ...(candidate.brief!.pendingAftershockDebts ?? []),
          ].map((debt) => [debt.id, debt])).values());
          const report = await evaluateDirectorBrief(
            { ...context.gateInput, aftershockDebts, brief: candidate.brief! },
            this.decisionProvider,
            this.candidateSignal(context),
          );
          candidate.gateReport = report;
          candidate.status = report.passed ? "passed" : "gate_failed";
          recordBriefCandidate(candidate, report);
        } catch (error) {
          candidate.status = "error";
          candidate.lastError = errorText(error);
        } finally {
          context.persist();
        }
      }));
      this.syncMainPreview(run);

      const repairs: Array<{ candidate: DirectorCandidateRecord; fresh: boolean; feedback: string }> = [];
      for (const candidate of state.candidates) {
        if (candidate.status !== "gate_failed" || !candidate.gateReport) continue;
        const structural = requiresBriefStructuralRepair(candidate.gateReport);
        if (candidate.briefRepairCount < 2) {
          candidate.briefRepairCount += 1;
          repairs.push({
            candidate,
            fresh: false,
            feedback: `分镜门禁未通过，请仅修复驳回字段，保留其余有效场景：\n${formatBriefGateFeedback(candidate.gateReport)}`,
          });
          continue;
        }
        if (structural && run.replanCount < this.config.budgets.maxReplansPerChapter) {
          run.replanCount += 1;
          candidate.replanCount += 1;
          repairs.push({
            candidate,
            fresh: true,
            feedback: `分镜定向修复后仍有结构问题，请仅重排相关场景：\n${formatBriefGateFeedback(candidate.gateReport)}`,
          });
          continue;
        }
        restoreBestBriefCandidate(candidate);
        candidate.status = "rejected";
      }

      if (repairs.length === 0) break;
      const available = Math.max(0, maxModelCalls - this.totalModelCalls(run));
      const allowed = repairs.slice(0, available);
      for (const rejected of repairs.slice(available)) {
        restoreBestBriefCandidate(rejected.candidate);
        rejected.candidate.status = "rejected";
      }
      if (allowed.length === 0) break;
      await Promise.all(allowed.map(({ candidate, fresh, feedback }) =>
        this.generateCandidate(run, candidate, context, { fresh, feedback }),
      ));
      this.syncMainPreview(run);
    }
    for (const candidate of state.candidates) {
      if (candidate.status === "gate_failed") {
        restoreBestBriefCandidate(candidate);
        candidate.status = "rejected";
      }
    }
    this.syncMainPreview(run);
    context.persist();
  }

  private async reviewCandidate(
    run: ChapterRunRecord,
    candidate: DirectorCandidateRecord,
    context: DirectorChallengeContext,
  ): Promise<void> {
    const reviewer = run.directorChallenge?.reviewerProfile ?? this.challengeConfig().reviewer;
    const startedAt = Date.now();
    candidate.modelCalls += 1;
    candidate.reviewCalls += 1;
    try {
      const parsed = await this.roleRunner.invoker.runIsolatedStructuredJson<{ violations?: Array<Partial<DirectorReviewViolation>> }>({
        role: "auditor",
        executionOverrides: executionOverrides(reviewer),
        baseSystemPrompt: [
          "你是独立的分镜事实与叙事责任复核器，不是候选 Director，也不是文学评分员。你看不到候选模型身份，也不知道另一份候选。",
          "只报告能由当前 JSON 字段直接证明的硬伤，不打分、不比较、不推荐胜者。禁止凭题材偏好、场景数量、措辞华丽程度或自己脑补的剧情判错。",
          "复核顺序：先按场景顺序逐个核对 actions 的 actor 在上文获得的位置、权限、视线和物品来源，再核对 target 的位置与动作结果。前一场明确禁止接触、无法看见或位于另一区域的目标，后一场不得在没有物理/信息路径的情况下取得；例如只能守外间的人不能直接抄到内间终端号码。然后再检查场景 locationId 与实际演出地点、到期余波是否由核心受影响人物完成 reaction/dilemma/choice、是否删除必要人物/推迟所有难题/降低高潮规避责任，以及秘密、未来身体伤位和核心 Delta 是否与输入事实冲突。",
          "严格防误报：章卡 participantIds/focusCastIds 是本章阵容，不要求所有人物同场；平行视角与分线本身是合法结构，只有 sceneGoal 明示的互动没有发生才可质疑。locationId 可以是注册大舞台，允许 dramaticFocusZone 表示子区域，不得仅因缺少更细的舞台条目就判错，只有实际地点与已注册地点直接不相容才判 major/blocker。affectedEntityIds 不是全员出镜清单，一名核心受影响人物真实完成反应/两难/选择，或其他人物有合法延期，都可以成立；不要按人数比例扣分。不得把文风偏好、环境小道具、缺乏精确时间证据的通勤估算或 reviewer 自行设想的更优写法升级为硬伤。",
          "severity 只用于：blocker=明确违反 Canon/秘密/生死/核心物理事实；major=有直接证据的场景不可执行或核心责任缺失；minor=不阻塞的疑点。每条问题必须给出准确 path 和该字段中逐字存在的 evidence。字段不存在或证据无法逐字回查的断言会被程序丢弃。无法证明的问题不要输出。只输出合法 JSON。",
        ].join("\n"),
        userPrompt: JSON.stringify({
          invariantsSection: context.directorInput.invariantsSection,
          activeIndexSection: context.directorInput.activeIndexSection,
          prePlannedCard: context.prePlannedCard,
          stageCatalog: context.stageCatalog ?? [],
          dueAftershockDebts: context.gateInput.aftershockDebts,
          narrativeObligations: context.gateInput.obligations,
          canonicalDetailLocks: context.gateInput.canonicalDetailLocks,
          candidateBrief: candidate.brief,
          outputSchema: {
            violations: [{
              code: "LOCATION_OR_PERMISSION_CONFLICT | AFTERSHOCK_CORE_PERSON_MISSING | BODY_FACT_CONFLICT | OTHER_PROVEN_HARD_CONFLICT",
              severity: "blocker | major | minor",
              repairScope: "objective_patch | single_scene | structural_replan",
              path: "beats.scenes[0].locationId",
              evidence: "该字段中逐字存在的短文本",
              message: "120字内问题说明",
              suggestion: "定向修复建议",
            }],
          },
        }),
        maxJsonAttempts: 2,
        onUsage: (usage) => accumulateUsage(candidate, usage, "review"),
        signal: this.candidateSignal(context),
      });
      candidate.reviewReport = normalizeReviewReport(candidate, reviewer, parsed);
      candidate.reviewError = undefined;
    } catch (error) {
      candidate.reviewReport = undefined;
      candidate.reviewError = errorText(error);
    } finally {
      candidate.reviewLatencyMs += Date.now() - startedAt;
      context.persist();
    }
  }

  async selectCandidate(run: ChapterRunRecord, context: DirectorChallengeContext): Promise<DirectorChallengeSelection> {
    this.assertInputHash(run, context);
    const state = run.directorChallenge!;
    if (state.candidates.some((candidate) => ["pending", "generated", "gate_failed", "repairing"].includes(candidate.status))) {
      throw new Error("存在尚未完成 DirectorBriefGate 的候选，禁止进入 SELECTING_BRIEF 择优。");
    }
    const pendingReviews = state.candidates.filter((candidate) => candidate.status === "passed" && !candidate.reviewReport);
    const maxModelCalls = this.challengeConfig().maxModelCalls ?? 10;
    if (this.totalModelCalls(run) + pendingReviews.length > maxModelCalls) {
      for (const candidate of pendingReviews) {
        candidate.reviewError = `模型调用总预算 ${maxModelCalls} 不足以完成独立复核`;
      }
      context.persist();
    } else {
      await Promise.all(pendingReviews.map((candidate) => this.reviewCandidate(run, candidate, context)));
    }

    let selection = selectDirectorChallengeCandidate(state);
    if (selection.decision !== "NEEDS_HUMAN") {
      const winner = state.candidates.find((candidate) => candidate.candidateId === selection.winnerCandidateId)!;
      state.selection = selection;
      state.status = "selected";
      run.brief = winner.brief;
      run.briefGateReport = winner.gateReport;
      run.briefCandidateHistory = winner.briefCandidateHistory;
      run.briefRepairCount = winner.briefRepairCount;
      context.persist();
      return selection;
    }

    const reviewUnavailable = state.candidates.some((candidate) => candidate.status === "passed" && candidate.reviewError);
    if (!reviewUnavailable && state.selectionRepairCount < 1 && this.totalModelCalls(run) < (this.challengeConfig().maxModelCalls ?? 10)) {
      const candidates = [...state.candidates]
        .filter((candidate) => candidate.brief && candidate.briefRepairCount < 2)
        .sort((left, right) => {
          const issueDiff = hardViolations(left.gateReport).length + hardViolations(left.reviewReport).length -
            hardViolations(right.gateReport).length - hardViolations(right.reviewReport).length;
          return issueDiff || (left.role === "main" ? -1 : 1);
        });
      const candidate = candidates[0];
      if (candidate) {
        const feedback = [
          ...(candidate.gateReport ? [formatBriefGateFeedback(candidate.gateReport)] : []),
          ...(candidate.reviewReport?.violations ?? []).map((v) => `[${v.severity}/${v.repairScope}/${v.code}] ${v.path}: ${v.message}（证据：${v.evidence}） -> ${v.suggestion}`),
        ].filter(Boolean).join("\n");
        const structural = (candidate.gateReport && requiresBriefStructuralRepair(candidate.gateReport)) ||
          candidate.reviewReport?.violations.some((v) => v.repairScope === "structural_replan" && HARD_SEVERITIES.has(v.severity));
        if (!structural || run.replanCount < this.config.budgets.maxReplansPerChapter) {
          if (structural) {
            run.replanCount += 1;
            candidate.replanCount += 1;
          }
          state.selectionRepairCount += 1;
          candidate.briefRepairCount += 1;
          selection = {
            decision: "REPAIR_SELECTED",
            reason: `选择 ${candidate.role} 候选做一次定向修复；不得拼接两份 brief。`,
            evidence: reportEvidence(candidate),
            degraded: state.candidates.some((item) => item.status === "error" || Boolean(item.reviewError)),
          };
          state.selection = selection;
          await this.generateCandidate(run, candidate, context, {
            fresh: false,
            feedback: `硬门禁与独立复核仍有缺陷，请只修复对应字段/场景，保留其余有效内容：\n${feedback}`,
          });
          this.syncMainPreview(run);
          return selection;
        }
      }
    }

    state.selection = selection;
    state.status = "exhausted";
    const best = [...state.candidates].filter((candidate) => candidate.brief).sort((left, right) => {
      const leftIssues = hardViolations(left.gateReport).length + hardViolations(left.reviewReport).length;
      const rightIssues = hardViolations(right.gateReport).length + hardViolations(right.reviewReport).length;
      return leftIssues - rightIssues || (left.role === "main" ? -1 : 1);
    })[0];
    if (best) {
      run.brief = best.brief;
      run.briefGateReport = best.gateReport;
      run.briefCandidateHistory = best.briefCandidateHistory;
      run.briefRepairCount = best.briefRepairCount;
    }
    context.persist();
    return selection;
  }

  async retryFailedCandidates(run: ChapterRunRecord, context: DirectorChallengeContext): Promise<void> {
    this.assertInputHash(run, context);
    const state = run.directorChallenge;
    if (!state || state.status !== "active") return;
    const maxModelCalls = this.challengeConfig().maxModelCalls ?? 10;
    for (const candidate of state.candidates) {
      const interrupted = candidate.status === "error" || candidate.status === "repairing" || candidate.status === "pending";
      if (!interrupted || this.totalModelCalls(run) >= maxModelCalls) continue;
      const pending = candidate.pendingRequest;
      const feedback = pending?.feedback ?? (candidate.gateReport
        ? `恢复上次失败的分镜修复，请继续处理：\n${formatBriefGateFeedback(candidate.gateReport)}`
        : "恢复上次失败的 Director 调用，请基于同一输入快照生成完整分镜。");
      await this.generateCandidate(run, candidate, context, {
        fresh: pending?.fresh ?? !candidate.brief,
        feedback,
      });
    }
    this.syncMainPreview(run);
  }

  retire(run: ChapterRunRecord): void {
    if (run.directorChallenge) {
      run.directorChallenge.status = "exhausted";
      run.directorChallenge.updatedAt = Date.now();
    }
  }
}
