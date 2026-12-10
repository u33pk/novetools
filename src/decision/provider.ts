import type {
  DecisionConfig,
  GenesisWorkstreamAssessment,
  OffendingSpan,
  StyleRenderSegmentPosition,
} from "../domain/index.js";
import { resolveEffectiveApiKey } from "../embedding/index.js";

export type SystemOneQuestionSpec =
  | {
      type: "noul";
      instructions: string;
    }
  | {
      type: "choice";
      instructions: string;
      criteria: Record<string, string>;
    }
  | {
      type: "score";
      instructions: string;
      criteria: string[];
    };

export type SystemOneAnswer =
  | {
      type: "noul";
      noul: number;
    }
  | {
      type: "choice";
      choice: string;
      confidence: number;
      probabilities?: Record<string, number>;
    }
  | {
      type: "score";
      score: number;
      confidence: number;
      probabilities?: Record<string, number>;
    };

export interface SystemOneResponse {
  model: string;
  answers: Record<string, SystemOneAnswer>;
}

export type SemanticSeedTriageResult = GenesisWorkstreamAssessment;

export type ScenePacingLabel =
  | "stagnant_bickering"
  | "witty_banter"
  | "comic_relief"
  | "rising_tension"
  | "awe_payoff"
  | "aftershock";

export interface SemanticProseScanResult {
  spans: OffendingSpan[];
  auditorHints: string[];
  avgNaturalnessScore?: number;
  chunksEvaluated: number;
  /** S-1: per-chunk pacing labels for dialectic/drama rhythm diagnostics */
  pacingSequence?: ScenePacingLabel[];
  /** S-1: triggered when >= 3 consecutive chunks stall in stagnant_bickering */
  stagnantBickeringAlert?: string;
  /** S-4: count of chunks with memorable punchlines, witty turns, or payoff moments */
  punchlineChunkCount?: number;
  /** Chunks where selective detail or deliberate omission is doing effective narrative work. */
  effectiveEllipsisChunkCount?: number;
}

export interface PlanningSemanticSignals {
  keyEventMismatchProb: number;
  discoveryInsufficientProb: number;
  narrativeFocusDriftProb: number;
  actorDecisionRiskProb: number;
}

export interface SemanticConsistencyCheckResult {
  killedProtectedProb?: number;
  resurrectedEliminatedProb?: number;
  barrierBreachProb?: number;
  /** S-2: probability that draft semantically replays an already-confirmed reveal or resolved debate */
  repeatRevealProb?: number;
  /** S-3 / P-4: routing hint recommending high-tier vs medium-tier Auditor */
  needsHighTierAudit: boolean;
  alerts: string[];
}

export interface MemorySalienceScore {
  id: string;
  salience: number;
  keepActive: boolean;
}

export interface RenderedSegmentSemanticAuditFlag {
  code:
    | "PHYSICAL_ABSURDITY"
    | "CROSS_SEGMENT_CONTRADICTION"
    | "MECHANICAL_CLOSURE_SLOP";
  probability: number;
  threshold: number;
  diagnostic: string;
}

export interface RenderedSegmentSemanticAuditResult {
  passed: boolean;
  physicalAbsurdityProb: number;
  crossSegmentContradictionProb?: number;
  mechanicalClosureSlopProb?: number;
  flags: RenderedSegmentSemanticAuditFlag[];
}

export interface TypedDecisionProvider {
  isEnabled(): boolean;
  decide(
    state: string,
    questions: Record<string, SystemOneQuestionSpec>,
    signal?: AbortSignal,
  ): Promise<SystemOneResponse | null>;
  triageGenesisSeed(
    seedInput: string,
    signal?: AbortSignal,
  ): Promise<SemanticSeedTriageResult | null>;
  scanPlanningSemantics(
    planningText: string,
    signal?: AbortSignal,
  ): Promise<PlanningSemanticSignals | null>;
  shouldTriggerCharacterChoiceSim(
    chapterContext: string,
    signal?: AbortSignal,
  ): Promise<{ trigger: boolean; probability: number } | null>;
  scanProseParagraphsSemantically(
    prose: string,
    options: {
      worldMediumAnchor?: string;
      maxChunks?: number;
      tropeLedgerSummary?: string;
      readerInferenceGuidance?: string;
    },
    signal?: AbortSignal,
  ): Promise<SemanticProseScanResult | null>;
  checkChapterConsistencySemantically(
    prose: string,
    options: {
      chapterNumber: number;
      protectedNames?: string[];
      deceasedNames?: string[];
      isolatedGroupSummaries?: string[];
      confirmedReveals?: string[];
      recentResolvedProblems?: string[];
    },
    signal?: AbortSignal,
  ): Promise<SemanticConsistencyCheckResult | null>;
  /** S-5: batch salience triage for Dreaming memory consolidation (1000-chapter scale) */
  scoreMemorySalienceBatch(
    items: Array<{ id: string; kind: string; summary: string }>,
    storyTheme: string,
    signal?: AbortSignal,
  ): Promise<MemorySalienceScore[]>;
  /** docs/19 §3.3: fast System One noul guard for rendered style segments (absurdity / contradiction / body closure slop) */
  auditRenderedSegmentWithSystemOne(
    input: {
      segmentText: string;
      segmentPos: StyleRenderSegmentPosition;
      prevSegmentText?: string;
      prevTail?: string;
      beats?: string[];
    },
    signal?: AbortSignal,
  ): Promise<RenderedSegmentSemanticAuditResult | null>;
}

/**
 * Standard System One typed decision client (`/v1/systemone`).
 * Compatible with OpenCode Go/Zen (`jev-1.14`, `gemini-decision-1`, `gpt-6-luna-decision`),
 * TypeSafe Jev API, and self-hosted open-weights `laya` servers.
 * Gracefully degrades (returns null) if disabled, unconfigured, or unreachable.
 */
export class SystemOneDecisionProvider implements TypedDecisionProvider {
  private readonly effectiveApiKey: string;
  private readonly enabled: boolean;

  constructor(private readonly config?: DecisionConfig) {
    this.effectiveApiKey = config
      ? (resolveEffectiveApiKey(config.apiKey, config.apiKeyEnv) ?? "")
      : "";
    const isLocalEndpoint = Boolean(
      config?.baseUrl &&
        /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(config.baseUrl),
    );
    this.enabled = Boolean(
      config?.enabled &&
        config.provider === "systemone" &&
        config.baseUrl?.trim() &&
        config.modelId?.trim() &&
        (this.effectiveApiKey.length > 0 || isLocalEndpoint),
    );
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async decide(
    state: string,
    questions: Record<string, SystemOneQuestionSpec>,
    signal?: AbortSignal,
  ): Promise<SystemOneResponse | null> {
    if (!this.enabled || !this.config) return null;
    const timeoutMs = this.config.timeoutMs ?? 15000;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onExternalAbort = () => controller.abort();
      signal?.addEventListener("abort", onExternalAbort, { once: true });

      try {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...(this.effectiveApiKey
            ? { Authorization: `Bearer ${this.effectiveApiKey}` }
            : {}),
          ...(this.config.headers ?? {}),
        };

        const res = await fetch(this.config.baseUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: this.config.modelId,
            state,
            questions,
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          if ((res.status === 429 || res.status >= 500) && attempt < 2) {
            await new Promise((r) => setTimeout(r, 800 * attempt));
            continue;
          }
          return null;
        }

        const data = (await res.json()) as Partial<SystemOneResponse>;
        if (!data || typeof data.answers !== "object" || !data.answers) {
          return null;
        }
        return {
          model: String(data.model ?? this.config.modelId),
          answers: data.answers,
        };
      } catch {
        if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 600 * attempt));
          continue;
        }
        return null;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onExternalAbort);
      }
    }
    return null;
  }

  async triageGenesisSeed(
    seedInput: string,
    signal?: AbortSignal,
  ): Promise<SemanticSeedTriageResult | null> {
    const res = await this.decide(
      seedInput,
      {
        archetype: {
          type: "choice",
          instructions: "What is the primary story archetype requested by this novel seed?",
          criteria: {
            romance_dual_lead:
              "Romance-centric dual-lead emotional arc (campus, urban, sweet love, slow burn, slice-of-life light novel)",
            dialectic_arena_summit:
              "Multi-party summit, parliamentary/UN-like council, diplomatic negotiation, political debate arena, or courtroom drama driven by coalitions, verbal duels, and conceptual proposals",
            ensemble_intrigue_action:
              "Multi-faction ensemble cast, conspiracies, mystery, combat, game dungeon, cyberpunk heist, or rules-based survival",
            solo_progression:
              "Single-protagonist adventure/progression without complex multi-faction intrigue",
          },
        },
        narrative_focus: {
          type: "choice",
          instructions:
            "What narrative focus did the author explicitly request, including negations such as 'not an ensemble'? Large supporting casts alone do not imply ensemble storytelling.",
          criteria: {
            single_protagonist:
              "One continuous protagonist remains the dominant POV and action spine, even with two leads or many supporting characters",
            dual_lead:
              "Two co-protagonists share the primary dramatic weight and viewpoint",
            ensemble:
              "Multiple independent character lines and viewpoints share substantial dramatic weight",
          },
        },
        needs_rule_bible: {
          type: "noul",
          instructions:
            "Does this premise require an upfront structured bible for strict world mechanics, progression rules, topology, or other load-bearing constraints?",
        },
        needs_fair_play_audit: {
          type: "noul",
          instructions:
            "Does this premise require fair-play misdirection, clue-chain verification, or blind deduction testing?",
        },
        needs_long_range_progression_audit: {
          type: "noul",
          instructions:
            "Does this premise require long-range ordered progression, milestone lineage, map unlock, or cross-volume consistency auditing?",
        },
        needs_multi_faction_red_team: {
          type: "noul",
          instructions:
            "Does this premise require independent faction red-team reviews of multi-side conspiracies, political bargaining, or faction strategies?",
        },
        needs_writers_room: {
          type: "noul",
          instructions:
            "Does this premise involve multi-side conspiracies, fair-play clues/misdirection, a large ensemble cast (>=12 characters), or strict world/game mechanics that require an upfront Truth Bible?",
        },
        requires_per_char_loadout: {
          type: "noul",
          instructions:
            "Does the author explicitly require per-character skills, items, equipment, or faction/sect traits tracking?",
        },
        requested_min_cast: {
          type: "score",
          instructions:
            "Extract the exact minimum number of important named characters explicitly requested by the author. Return 0 when unspecified; do not infer a typical cast size from genre.",
          criteria: ["0: unspecified", "1..200: explicit minimum character count"],
        },
        requested_min_factions: {
          type: "score",
          instructions:
            "Extract the exact minimum number of factions, polities, organizations, or delegations explicitly requested by the author. Return 0 when unspecified; do not infer from genre.",
          criteria: ["0: unspecified", "1..100: explicit minimum faction count"],
        },
        time_horizon_scale: {
          type: "choice",
          instructions: "What overall story time span is requested in the seed?",
          criteria: {
            hours: "A closed time-limited event lasting hours (e.g. 12-hour dungeon or single night)",
            days: "A few days to a few weeks",
            months_or_years: "Months, years, centuries, or unspecified long-form",
          },
        },
      },
      signal,
    );
    if (!res) return null;

    const arch = res.answers.archetype;
    const focus = res.answers.narrative_focus;
    const wr = res.answers.needs_writers_room;
    const loadout = res.answers.requires_per_char_loadout;
    const ruleBible = res.answers.needs_rule_bible;
    const fairPlay = res.answers.needs_fair_play_audit;
    const longRange = res.answers.needs_long_range_progression_audit;
    const factionRedTeam = res.answers.needs_multi_faction_red_team;
    const requestedMinCast = res.answers.requested_min_cast;
    const requestedMinFactions = res.answers.requested_min_factions;
    const horizon = res.answers.time_horizon_scale;

    const archetype =
      arch?.type === "choice" &&
      (arch.choice === "romance_dual_lead" ||
        arch.choice === "dialectic_arena_summit" ||
        arch.choice === "ensemble_intrigue_action" ||
        arch.choice === "solo_progression")
        ? arch.choice
        : "ensemble_intrigue_action";

    const timeHorizonScale =
      horizon?.type === "choice" &&
      (horizon.choice === "hours" ||
        horizon.choice === "days" ||
        horizon.choice === "months_or_years")
        ? horizon.choice
        : "months_or_years";

    const narrativeFocus =
      focus?.type === "choice" &&
      (focus.choice === "single_protagonist" ||
        focus.choice === "dual_lead" ||
        focus.choice === "ensemble")
        ? focus.choice
        : archetype === "romance_dual_lead"
          ? "dual_lead"
          : archetype === "solo_progression"
            ? "single_protagonist"
            : "ensemble";

    return {
      archetype,
      archetypeConfidence: arch?.type === "choice" ? arch.confidence : 0.5,
      narrativeFocus,
      narrativeFocusConfidence: focus?.type === "choice" ? focus.confidence : 0.5,
      needsWritersRoomProb: wr?.type === "noul" ? wr.noul : 0.5,
      requiresPerCharLoadoutProb: loadout?.type === "noul" ? loadout.noul : 0.5,
      needsRuleBibleProb: ruleBible?.type === "noul" ? ruleBible.noul : 0.5,
      needsFairPlayAuditProb: fairPlay?.type === "noul" ? fairPlay.noul : 0.5,
      needsLongRangeProgressionAuditProb:
        longRange?.type === "noul" ? longRange.noul : 0.5,
      needsMultiFactionRedTeamProb:
        factionRedTeam?.type === "noul" ? factionRedTeam.noul : 0.5,
      ...(requestedMinCast?.type === "score" && Number.isFinite(requestedMinCast.score)
        ? { requestedMinCast: Math.max(0, Math.floor(requestedMinCast.score)) }
        : {}),
      ...(requestedMinFactions?.type === "score" && Number.isFinite(requestedMinFactions.score)
        ? { requestedMinFactions: Math.max(0, Math.floor(requestedMinFactions.score)) }
        : {}),
      timeHorizonScale,
      timeHorizonConfidence: horizon?.type === "choice" ? horizon.confidence : 0.5,
    };
  }

  async scanPlanningSemantics(
    planningText: string,
    signal?: AbortSignal,
  ): Promise<PlanningSemanticSignals | null> {
    const res = await this.decide(
      planningText,
      {
        key_event_mismatch: {
          type: "noul",
          instructions:
            "Does any scene claim a book-defined key event without actually performing its required narrative function or linked state change?",
        },
        discovery_insufficient: {
          type: "noul",
          instructions:
            "Is a location, faction, or restricted resource used without sufficient prior discovery, reliable information, unlock, or access?",
        },
        narrative_focus_drift: {
          type: "noul",
          instructions:
            "Does the planned narrative drift away from the book's declared protagonist focus, such as becoming an ensemble despite an explicit single-protagonist constraint?",
        },
        actor_decision_risk: {
          type: "noul",
          instructions:
            "Does an important actor ignore an obvious known winning move, act on information they could not know, or make a choice inconsistent with their goals and constraints?",
        },
      },
      signal,
    );
    if (!res) return null;
    const probability = (answer: SystemOneAnswer | undefined): number =>
      answer?.type === "noul" ? answer.noul : 0.5;
    return {
      keyEventMismatchProb: probability(res.answers.key_event_mismatch),
      discoveryInsufficientProb: probability(res.answers.discovery_insufficient),
      narrativeFocusDriftProb: probability(res.answers.narrative_focus_drift),
      actorDecisionRiskProb: probability(res.answers.actor_decision_risk),
    };
  }

  async shouldTriggerCharacterChoiceSim(
    chapterContext: string,
    signal?: AbortSignal,
  ): Promise<{ trigger: boolean; probability: number } | null> {
    const res = await this.decide(
      chapterContext,
      {
        has_key_character_dilemma: {
          type: "noul",
          instructions:
            "Does this upcoming novel chapter feature a major character dilemma, betrayal, irreversible trust/relationship turning point, aftermath of a major loss/elimination, or high-stakes moral/tactical choice where simulating the character's flawed human perspective would significantly improve the scene?",
        },
      },
      signal,
    );
    if (!res) return null;
    const ans = res.answers.has_key_character_dilemma;
    if (!ans || ans.type !== "noul") return null;
    return {
      trigger: ans.noul >= 0.65,
      probability: ans.noul,
    };
  }

  async scanProseParagraphsSemantically(
    prose: string,
    options: {
      worldMediumAnchor?: string;
      maxChunks?: number;
      tropeLedgerSummary?: string;
      readerInferenceGuidance?: string;
    },
    signal?: AbortSignal,
  ): Promise<SemanticProseScanResult | null> {
    if (!this.enabled) return null;

    // Extract body paragraphs with exact character offsets in `prose`
    const rawParas = prose.split(/\n+/);
    const bodyParas: Array<{ start: number; end: number; text: string }> = [];
    let cursor = 0;
    for (const raw of rawParas) {
      const idx = prose.indexOf(raw, cursor);
      if (idx === -1) continue;
      cursor = idx + raw.length;
      const trimmed = raw.trim();
      if (
        trimmed.length < 28 ||
        trimmed.startsWith("#") ||
        /^第[零一二三四五六七八九十百千\d]+章/.test(trimmed)
      ) {
        continue;
      }
      bodyParas.push({ start: idx, end: idx + raw.length, text: trimmed });
    }
    if (bodyParas.length === 0) {
      return { spans: [], auditorHints: [], chunksEvaluated: 0 };
    }

    // Group adjacent short paragraphs into ~220-450 char semantic windows so we evaluate
    // the full chapter in <= maxChunks (default 8) fast parallel System One calls (< 1.2s total).
    const maxChunks = options.maxChunks ?? 8;
    const chunks: Array<{
      start: number;
      end: number;
      text: string;
      anchorPara: { start: number; end: number; text: string };
    }> = [];

    let curParas: typeof bodyParas = [];
    let curLen = 0;
    const targetChunkLen = Math.max(220, Math.ceil(prose.length / maxChunks));
    for (const p of bodyParas) {
      if (curParas.length > 0 && curLen + p.text.length > targetChunkLen && chunks.length < maxChunks - 1) {
        const longest = [...curParas].sort((a, b) => b.text.length - a.text.length)[0]!;
        chunks.push({
          start: curParas[0]!.start,
          end: curParas[curParas.length - 1]!.end,
          text: curParas.map((x) => x.text).join("\n"),
          anchorPara: longest,
        });
        curParas = [];
        curLen = 0;
      }
      curParas.push(p);
      curLen += p.text.length;
    }
    if (curParas.length > 0) {
      const longest = [...curParas].sort((a, b) => b.text.length - a.text.length)[0]!;
      chunks.push({
        start: curParas[0]!.start,
        end: curParas[curParas.length - 1]!.end,
        text: curParas.map((x) => x.text).join("\n"),
        anchorPara: longest,
      });
    }

    const mediumAnchor = options.worldMediumAnchor?.trim();
    const questions: Record<string, SystemOneQuestionSpec> = {
      is_robotic_jargon_or_panel_report: {
        type: "noul",
        instructions:
          "Does this Chinese novel excerpt overuse robotic game-engine/frame-data/UI-panel/engineering jargon (such as exact durability percentages, encumbrance 98%, zero-block frame window, exact geometric angles, decimal-second windups, damage formulas) that breaks natural literary immersion? Note: casual lively player slang (like '大招还在CD' or '修装备三百金') is natural and should be false.",
      },
      is_exposition_or_lecture_dump: {
        type: "noul",
        instructions:
          "Does a character or narrator in this excerpt deliver an explicit forensic/tactical/financial/rules lecture to the reader (telling instead of showing, sounding like a corporate audit or detective summary report) instead of natural dialogue, action, and subtext?",
      },
      ...(mediumAnchor
        ? {
            drifts_from_world_medium: {
              type: "noul" as const,
              instructions: `Given the book's world medium anchor: "${mediumAnchor.slice(0, 220)}", does this passage seriously break that medium or turn all characters into uniform robotic clones (for example: VR game players acting like ancient historical people dying physically for real, OR everyone speaking in the exact same stiff esports/audit robot voice)?`,
            },
          }
        : {}),
      prose_naturalness: {
        type: "score",
        instructions:
          "Rate the literary naturalness, vivid human voice, and immersion of this Chinese novel excerpt.",
        criteria: [
          "1: Stiff AI report, robotic jargon, or melodramatic cliche",
          "2: Noticeably artificial or heavy-handed",
          "3: Passable but somewhat formulaic",
          "4: Natural, vivid characters and clean rhythm",
          "5: Excellent human-like subtext, voice, and pacing",
        ],
      },
      scene_pacing_state: {
        type: "choice",
        instructions:
          "Classify the dominant dramatic rhythm and reader engagement state of this scene excerpt.",
        criteria: {
          stagnant_bickering:
            "Repetitive dry arguing, diplomatic speechifying, or circular lecturing with no action/humor/twist",
          witty_banter:
            "Sharp verbal sparring, clever subtext, or lively character clash",
          comic_relief:
            "Light humor, funny mishap, quirky personality beat, or relaxing breather",
          rising_tension:
            "Escalating danger, tactical stakes, or suspenseful movement",
          awe_payoff:
            "Memorable climax, dazzling martial/sci-fi spectacle, or decisive payoff",
          aftershock:
            "Quiet emotional fallout, grief, bonding, or reflective pause",
        },
      },
      is_bio_dump_exposition: {
        type: "noul",
        instructions:
          "Does the narrator awkwardly dump a character resume/backstory or explicitly introduce a nickname via narration (e.g. '他外号叫XXX，出身某派...') instead of revealing it naturally through dialogue or action?",
      },
      has_memorable_punchline: {
        type: "noul",
        instructions:
          "Does this excerpt contain a vivid memorable line, sharp comeback, clever twist, or resonant emotional/spectacle beat that hooks a seasoned novel reader?",
      },
      is_narratively_saturated: {
        type: "noul",
        instructions:
          "Does this excerpt exhaustively describe every object/action/emotion with redundant modifiers, sensory channels, bodily reactions or post-dialogue psychological explanation, leaving the reader no useful inference space? Judge narrative function, NOT adjective count: a decisive close-up with new information is good and should be false; a plain but over-explained passage should be true.",
      },
      has_effective_selective_detail_or_ellipsis: {
        type: "noul",
        instructions:
          "Does this excerpt trust the reader by selecting one meaningful detail or deliberately omitting inferable process/emotion/explanation, while preserving clarity and emotional force? Shortness alone is not merit; it must retain a clear focal point or meaningful unstated tension.",
      },
      ...(options.tropeLedgerSummary?.trim()
        ? {
            is_functionally_repeated_trope: {
              type: "noul" as const,
              instructions: `The prior arc trope ledger is: ${options.tropeLedgerSummary.slice(0, 600)}. Does this excerpt repeat the SAME narrative function (not necessarily the same words) without adding new information, cost, relationship change, or a different outcome? A meaningful callback with a new effect must be false.`,
            },
          }
        : {}),
      ...(options.readerInferenceGuidance?.trim()
        ? {
            violates_reader_inference_space: {
              type: "noul" as const,
              instructions: `The scene's description plan says: ${options.readerInferenceGuidance.slice(0, 600)}. Does the excerpt explain or embellish things the reader can already infer, violate required unstated tension, or continue after the scene should have stopped?`,
            },
          }
        : {}),
    };

    const results = await Promise.all(
      chunks.map(async (chunk, idx) => ({
        idx,
        chunk,
        res: await this.decide(chunk.text, questions, signal),
      })),
    );

    const spans: OffendingSpan[] = [];
    const auditorHints: string[] = [];
    const pacingSequence: ScenePacingLabel[] = [];
    let scoreSum = 0;
    let scoreCount = 0;
    let punchlineChunkCount = 0;
    let effectiveEllipsisChunkCount = 0;
    let consecutiveStagnant = 0;
    let maxConsecutiveStagnant = 0;
    let stagnantStreakChunks: Array<(typeof results)[number]["chunk"]> = [];
    let worstStagnantStreak: Array<(typeof results)[number]["chunk"]> = [];

    for (const item of results) {
      if (!item.res) continue;
      const ans = item.res.answers;
      const jargon = ans.is_robotic_jargon_or_panel_report;
      const expo = ans.is_exposition_or_lecture_dump;
      const drift = ans.drifts_from_world_medium;
      const nat = ans.prose_naturalness;
      const pacing = ans.scene_pacing_state;
      const bioDump = ans.is_bio_dump_exposition;
      const punch = ans.has_memorable_punchline;

      if (nat?.type === "score") {
        scoreSum += nat.score;
        scoreCount += 1;
      }

      if (pacing?.type === "choice") {
        const label = pacing.choice as ScenePacingLabel;
        pacingSequence.push(label);
        if (label === "stagnant_bickering" && pacing.confidence >= 0.65) {
          consecutiveStagnant += 1;
          stagnantStreakChunks.push(item.chunk);
          if (consecutiveStagnant > maxConsecutiveStagnant) {
            maxConsecutiveStagnant = consecutiveStagnant;
            worstStagnantStreak = [...stagnantStreakChunks];
          }
        } else {
          consecutiveStagnant = 0;
          stagnantStreakChunks = [];
        }
      }

      if (punch?.type === "noul" && punch.noul >= 0.68) {
        punchlineChunkCount += 1;
      }
      const effectiveOmission = ans.has_effective_selective_detail_or_ellipsis;
      if (effectiveOmission?.type === "noul" && effectiveOmission.noul >= 0.68) {
        effectiveEllipsisChunkCount += 1;
      }

      const target = item.chunk.anchorPara;
      const preview = target.text.slice(0, 42);

      const saturation = ans.is_narratively_saturated;
      if (saturation?.type === "noul") {
        if (saturation.noul >= 0.74) {
          spans.push({
            start: target.start,
            end: target.end,
            originalText: target.text,
            category: "narrative_saturation",
            severity: "major",
            diagnostic: `[语义决策模型·叙事饱和 p=${saturation.noul.toFixed(2)}] 同义情绪/材质/环境/生理解释堆叠且无新增叙事信息；请只留一个有效焦点或删除读者可推断部分，不要换成另一组生理套话`,
          });
        } else if (saturation.noul >= 0.58) {
          auditorHints.push(
            `[语义初筛·叙事饱和灰区 p=${saturation.noul.toFixed(2)}] 「${preview}…」`,
          );
        }
      }

      const repeatedTrope = ans.is_functionally_repeated_trope;
      if (repeatedTrope?.type === "noul") {
        if (repeatedTrope.noul >= 0.72) {
          spans.push({
            start: target.start,
            end: target.end,
            originalText: target.text,
            category: "cliche",
            severity: "major",
            diagnostic: `[语义决策模型·换皮复读 p=${repeatedTrope.noul.toFixed(2)}] 与既有套路账本承担同一叙事功能且无新信息/代价/关系变化；不得仅替换近义词、动作或明喻重演`,
          });
        } else if (repeatedTrope.noul >= 0.56) {
          auditorHints.push(
            `[语义初筛·疑似换皮复读 p=${repeatedTrope.noul.toFixed(2)}] 「${preview}…」`,
          );
        }
      }

      const inferenceBreach = ans.violates_reader_inference_space;
      if (inferenceBreach?.type === "noul") {
        if (inferenceBreach.noul >= 0.72) {
          spans.push({
            start: target.start,
            end: target.end,
            originalText: target.text,
            category: "narrative_saturation",
            severity: "major",
            diagnostic: `[语义决策模型·侵占读者推断空间 p=${inferenceBreach.noul.toFixed(2)}] 正文解释了分镜标明可推断/须留白的信息，或在 stopWhen 后继续补情绪与环境`,
          });
        } else if (inferenceBreach.noul >= 0.56) {
          auditorHints.push(
            `[语义初筛·可能过度解释 p=${inferenceBreach.noul.toFixed(2)}] 「${preview}…」`,
          );
        }
      }

      if (bioDump?.type === "noul") {
        if (bioDump.noul >= 0.78) {
          spans.push({
            start: target.start,
            end: target.end,
            originalText: target.text,
            category: "exposition_dump",
            severity: "major",
            diagnostic: `[语义决策模型·简历式旁白 p=${bioDump.noul.toFixed(2)}] 段落出现旁白硬塞人物设定或“外号叫XX”简历介绍，请改写为自然动作与人物对白侧面带出`,
          });
        } else if (bioDump.noul >= 0.6) {
          auditorHints.push(
            `[语义初筛·疑似简历式旁白 p=${bioDump.noul.toFixed(2)}] 「${preview}…」`,
          );
        }
      }

      if (jargon?.type === "noul") {
        if (jargon.noul >= 0.76) {
          spans.push({
            start: target.start,
            end: target.end,
            originalText: target.text,
            category: "jargon_overload",
            severity: "major",
            diagnostic: `[语义决策模型 p=${jargon.noul.toFixed(2)}] 段落出现冰冷的拆帧/系统面板/工程参数播报腔，破坏小说动作体感；请改为肉眼体感动作白描或自然鲜活的玩家口语`,
          });
        } else if (jargon.noul >= 0.56) {
          auditorHints.push(
            `[语义初筛·拆帧/面板腔灰区 p=${jargon.noul.toFixed(2)}] 「${preview}…」`,
          );
        }
      }

      if (expo?.type === "noul") {
        if (expo.noul >= 0.78) {
          spans.push({
            start: target.start,
            end: target.end,
            originalText: target.text,
            category: "exposition_dump",
            severity: "major",
            diagnostic: `[语义决策模型 p=${expo.noul.toFixed(2)}] 段落出现角色替作者科普/复盘/财报分析式解说腔，请执行 exposition_to_subtext 手术：拆成短对白、停顿与动作留白`,
          });
        } else if (expo.noul >= 0.58) {
          auditorHints.push(
            `[语义初筛·解说腔灰区 p=${expo.noul.toFixed(2)}] 「${preview}…」`,
          );
        }
      }

      if (drift?.type === "noul") {
        if (drift.noul >= 0.78) {
          spans.push({
            start: target.start,
            end: target.end,
            originalText: target.text,
            category: "medium_drift",
            severity: "major",
            diagnostic: `[语义决策模型 p=${drift.noul.toFixed(2)}] 段落偏离世界观媒介底色或角色沦为同质化机器人（请对照 worldMediumAnchor 保留该角色独特脾气与本世界真实筹码）`,
          });
        } else if (drift.noul >= 0.58) {
          auditorHints.push(
            `[语义初筛·世界媒介失真灰区 p=${drift.noul.toFixed(2)}] 「${preview}…」`,
          );
        }
      }
    }

    let stagnantBickeringAlert: string | undefined;
    if (maxConsecutiveStagnant >= 3) {
      stagnantBickeringAlert = `[SystemOne 节奏温度计告警] 连续 ${maxConsecutiveStagnant} 个场景分片停滞在“干吵/念稿式争执 (stagnant_bickering)”，缺乏停顿、吐槽幽默、具体动作或局势推进，请补充节奏变奏！`;
      auditorHints.push(stagnantBickeringAlert);
      // Close the S-1 -> StyleEditor loop: flag the center chunk of the stagnant streak as a structural_pacing span
      const centerChunk =
        worstStagnantStreak[Math.floor(worstStagnantStreak.length / 2)];
      if (centerChunk) {
        const alreadyFlagged = spans.some(
          (s) => s.start === centerChunk.anchorPara.start,
        );
        if (!alreadyFlagged) {
          spans.push({
            start: centerChunk.anchorPara.start,
            end: centerChunk.anchorPara.end,
            originalText: centerChunk.anchorPara.text,
            category: "structural_pacing",
            severity: "major",
            diagnostic:
              "[SystemOne S-1 节奏温度计] 该处位于连续干吵/念稿段中段，缺乏呼吸感；请在保留立场与事实前提下插入一次自然停顿、具体感官/生理小动作、旁席轻笑吐槽或意外打断，拉出节奏高低差！",
          });
        }
      }
    }

    return {
      spans,
      auditorHints,
      avgNaturalnessScore:
        scoreCount > 0 ? Math.round((scoreSum / scoreCount) * 100) / 100 : undefined,
      chunksEvaluated: results.filter((r) => r.res !== null).length,
      ...(pacingSequence.length > 0 ? { pacingSequence } : {}),
      ...(stagnantBickeringAlert ? { stagnantBickeringAlert } : {}),
      punchlineChunkCount,
      effectiveEllipsisChunkCount,
    };
  }

  async checkChapterConsistencySemantically(
    prose: string,
    options: {
      chapterNumber: number;
      protectedNames?: string[];
      deceasedNames?: string[];
      isolatedGroupSummaries?: string[];
      confirmedReveals?: string[];
      recentResolvedProblems?: string[];
    },
    signal?: AbortSignal,
  ): Promise<SemanticConsistencyCheckResult | null> {
    if (!this.enabled) return null;
    const text = (prose ?? "").trim();
    if (text.length < 120) return null;

    const mentionedProtected = (options.protectedNames ?? []).filter(
      (n) => n.trim().length > 0 && text.includes(n.trim()),
    );
    const mentionedDeceased = (options.deceasedNames ?? []).filter(
      (n) => n.trim().length > 0 && text.includes(n.trim()),
    );
    const barriers = (options.isolatedGroupSummaries ?? []).filter(
      (b) => b.trim().length > 0,
    );
    const confirmedAndResolved = [
      ...(options.confirmedReveals ?? []),
      ...(options.recentResolvedProblems ?? []),
    ]
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8);

    const questions: Record<string, SystemOneQuestionSpec> = {};
    if (mentionedProtected.length > 0) {
      questions.killed_protected_character = {
        type: "noul",
        instructions: `Protected characters that MUST survive this chapter: [${mentionedProtected.join(", ")}]. Does the chapter prose depict any of these protected characters dying, having HP drop to zero, being killed, eliminated, or reclaimed/ejected out of the dungeon/story in this chapter? Answer high probability ONLY if one of these protected characters is actually killed/eliminated in the text (mere injury, retreat, or defeat while surviving is false).`,
      };
    }
    if (mentionedDeceased.length > 0) {
      questions.resurrected_eliminated_character = {
        type: "noul",
        instructions: `Already dead or permanently eliminated characters from earlier chapters: [${mentionedDeceased.join(", ")}]. Does any of these already-eliminated characters actively speak, fight, walk, or act as a living participant in the present scene of this chapter? (Merely remembering them, mentioning their name, or examining their stationary corpse is false.)`,
      };
    }
    if (barriers.length > 0) {
      questions.breached_physical_barrier = {
        type: "noul",
        instructions: `Active physical separation barriers as of chapter start: ${barriers.join(" | ")}. Do separated characters from across a sealed barrier suddenly appear and converse/fight together in the same room WITHOUT the text depicting how the barrier was broken, bypassed, or reopened?`,
      };
    }
    if (confirmedAndResolved.length > 0) {
      questions.repeating_confirmed_reveal_or_argument = {
        type: "noul",
        instructions: `Already confirmed truths or resolved issues from earlier chapters: [${confirmedAndResolved.join(" | ")}]. Does this chapter spend significant scenes re-enacting the same public trial, re-explaining the same already-confirmed twist as if it were a fresh revelation, or rehashing an already-settled argument in circles? (Briefly referencing past facts to make a NEW choice or face NEW fallout is false.)`,
      };
    }

    if (Object.keys(questions).length === 0) {
      return { alerts: [], needsHighTierAudit: false };
    }

    const stateSnippet =
      text.length > 5200
        ? `${text.slice(0, 2600)}\n...\n${text.slice(-2600)}`
        : text;
    const res = await this.decide(
      `Chapter ${options.chapterNumber} Draft:\n${stateSnippet}`,
      questions,
      signal,
    );
    if (!res) return null;

    const alerts: string[] = [];
    const killedAns = res.answers.killed_protected_character;
    const resAns = res.answers.resurrected_eliminated_character;
    const barAns = res.answers.breached_physical_barrier;
    const repAns = res.answers.repeating_confirmed_reveal_or_argument;

    const killedProtectedProb =
      killedAns?.type === "noul" ? killedAns.noul : undefined;
    const resurrectedEliminatedProb =
      resAns?.type === "noul" ? resAns.noul : undefined;
    const barrierBreachProb =
      barAns?.type === "noul" ? barAns.noul : undefined;
    const repeatRevealProb =
      repAns?.type === "noul" ? repAns.noul : undefined;

    if (killedProtectedProb !== undefined && killedProtectedProb >= 0.72) {
      alerts.push(
        `[SystemOne 高危拦截·疑似提前写死受保护角色 p=${killedProtectedProb.toFixed(2)}] 受保护名单：[${mentionedProtected.join("、")}]。请核查正文是否将其写死/血条归零/系统回收出局，若是则必须判 blocker 驳回修改！`,
      );
    }
    if (
      resurrectedEliminatedProb !== undefined &&
      resurrectedEliminatedProb >= 0.72
    ) {
      alerts.push(
        `[SystemOne 高危拦截·疑似已出局角色复活参战 p=${resurrectedEliminatedProb.toFixed(2)}] 已死亡/淘汰名单：[${mentionedDeceased.join("、")}]。请核查正文是否让已出局角色重新开口或活人行动，若是则必须判 blocker 驳回修改！`,
      );
    }
    if (barrierBreachProb !== undefined && barrierBreachProb >= 0.75) {
      alerts.push(
        `[SystemOne 高危拦截·疑似无视物理阻隔瞬移合流 p=${barrierBreachProb.toFixed(2)}] 当前阻隔：${barriers.join("；")}。请核查正文是否在未写出破壁/绕行/机关重开的情况下让不同隔绝组同台，若是则判 blocker 驳回！`,
      );
    }
    if (repeatRevealProb !== undefined && repeatRevealProb >= 0.74) {
      alerts.push(
        `[SystemOne 语义防重播告警·疑似车轱辘复述已确认真相 p=${repeatRevealProb.toFixed(2)}] 请核查本章是否把已确认真相/旧议题重新当新揭示公审或反复解释；若是，请删减重复解释，改为推进新代价与新抉择！`,
      );
    }

    const needsHighTierAudit =
      alerts.length > 0 ||
      (killedProtectedProb ?? 0) >= 0.52 ||
      (resurrectedEliminatedProb ?? 0) >= 0.52 ||
      (barrierBreachProb ?? 0) >= 0.55 ||
      (repeatRevealProb ?? 0) >= 0.58;

    return {
      killedProtectedProb,
      resurrectedEliminatedProb,
      barrierBreachProb,
      repeatRevealProb,
      needsHighTierAudit,
      alerts,
    };
  }

  async scoreMemorySalienceBatch(
    items: Array<{ id: string; kind: string; summary: string }>,
    storyTheme: string,
    signal?: AbortSignal,
  ): Promise<MemorySalienceScore[]> {
    if (!this.enabled || items.length === 0) return [];
    const batch = items.slice(0, 12);
    const results = await Promise.all(
      batch.map(async (item) => {
        const res = await this.decide(
          `Story Theme: ${storyTheme.slice(0, 200)}\nMemory Item [${item.kind}] (${item.id}):\n${item.summary.slice(0, 600)}`,
          {
            long_term_salience: {
              type: "score",
              instructions:
                "Rate how important this memory item is to keep in active long-term novel memory across future volumes (1=ephemeral/retire to dormant archive, 5=core recurring character, unresolved major mystery, or key world turning point).",
              criteria: [
                "1: Ephemeral detail or retired minor figure, safe to archive",
                "2: Local arc-only relevance, low future impact",
                "3: Moderately useful background reference",
                "4: Important ongoing relationship, unresolved hook, or key faction",
                "5: Load-bearing main-plot pillar, protagonist arc, or multi-volume mystery",
              ],
            },
          },
          signal,
        );
        const sc = res?.answers.long_term_salience;
        const salience = sc?.type === "score" ? sc.score : 3;
        return {
          id: item.id,
          salience,
          keepActive: salience >= 3,
        };
      }),
    );
    return results;
  }

  async auditRenderedSegmentWithSystemOne(
    input: {
      segmentText: string;
      segmentPos: StyleRenderSegmentPosition;
      prevSegmentText?: string;
      prevTail?: string;
      beats?: string[];
    },
    signal?: AbortSignal,
  ): Promise<RenderedSegmentSemanticAuditResult | null> {
    if (!this.enabled) return null;
    const text = (input.segmentText ?? "").trim();
    if (text.length < 30) return null;

    const prevContext = (input.prevSegmentText || input.prevTail || "")
      .trim()
      .slice(-360);
    const beatsSummary = (input.beats ?? [])
      .map((b, i) => `${i + 1}. ${b}`)
      .join("\n");

    const stateParts = [
      prevContext ? `[Previous Passed Segment]\n${prevContext}` : "",
      beatsSummary ? `[Intended Events]\n${beatsSummary}` : "",
      `[Current Rendered Segment (${input.segmentPos})]\n${text}`,
    ].filter(Boolean);

    const questions: Record<string, SystemOneQuestionSpec> = {
      physical_absurdity: {
        type: "noul",
        instructions:
          "Does the Current Rendered Segment contain a glaring physical, anatomical, or common-sense absurdity or nonsensical phrasing (for example: a boat 'slowing down its footsteps', a wooden crate described as woven from bamboo strips, hearing the sound of lantern light hitting the ground, mistaking a boat on the river for a sedan chair, asking another person whether items inside one's own pocket are still on oneself, or impossible spatial/object physics)? Normal classical Chinese idioms or dramatic metaphors are NOT absurdities.",
      },
    };

    if (prevContext) {
      questions.cross_segment_contradiction = {
        type: "noul",
        instructions:
          "Does the Current Rendered Segment directly contradict a concrete physical fact, weather state, lighting state, held object, injury, or movement direction established in the Previous Passed Segment (for example: previous segment says the rain stopped yet current segment says rain is still soaking things; previous segment extinguished the lamp yet light is still on without relighting; boat already docked at shore yet characters board the boat instead of disembarking; or a character tied inside a chest suddenly walks around)? Normal scene progression is false.",
      };
    }

    if (input.segmentPos === "body") {
      questions.mechanical_closure_slop = {
        type: "noul",
        instructions:
          "Because this is a mid-chapter 'body' segment (NOT the chapter ending), does it end with a stiff, repetitive, formulaic wrap-up summary, moralizing narrator comment, generic '计议已定/心中稍安/待机而动' closure cliché, or forced rhyming couplet instead of cutting cleanly on live action or dialogue? A crisp concrete action or spoken line ending is false.",
      };
    }

    const res = await this.decide(stateParts.join("\n\n"), questions, signal);
    if (!res) return null;

    const absAns = res.answers.physical_absurdity;
    const conAns = res.answers.cross_segment_contradiction;
    const slopAns = res.answers.mechanical_closure_slop;

    const physicalAbsurdityProb = absAns?.type === "noul" ? absAns.noul : 0;
    const crossSegmentContradictionProb =
      conAns?.type === "noul" ? conAns.noul : undefined;
    const mechanicalClosureSlopProb =
      slopAns?.type === "noul" ? slopAns.noul : undefined;

    const flags: RenderedSegmentSemanticAuditFlag[] = [];
    if (physicalAbsurdityProb >= 0.65) {
      flags.push({
        code: "PHYSICAL_ABSURDITY",
        probability: physicalAbsurdityProb,
        threshold: 0.65,
        diagnostic: `[JEV 常识/物理荒谬 p=${physicalAbsurdityProb.toFixed(2)}] 段落疑似存在物理、动作或生活常识错乱（如船放慢脚步、木箱竹编、听见灯笼照地声、自相矛盾的检物/上下船动作），请定位并切除荒谬表述，改写为合乎情理的具体动作。`,
      });
    }
    if (
      crossSegmentContradictionProb !== undefined &&
      crossSegmentContradictionProb >= 0.65
    ) {
      flags.push({
        code: "CROSS_SEGMENT_CONTRADICTION",
        probability: crossSegmentContradictionProb,
        threshold: 0.65,
        diagnostic: `[JEV 跨段状态矛盾 p=${crossSegmentContradictionProb.toFixed(2)}] 本段与上一段已确立的天气、光源、持物、伤势、位置或动作方向冲突，请严格顺接上段终态修正矛盾处。`,
      });
    }
    if (
      mechanicalClosureSlopProb !== undefined &&
      mechanicalClosureSlopProb >= 0.72
    ) {
      flags.push({
        code: "MECHANICAL_CLOSURE_SLOP",
        probability: mechanicalClosureSlopProb,
        threshold: 0.72,
        diagnostic: `[JEV body段机械收束 p=${mechanicalClosureSlopProb.toFixed(2)}] 本段为章中过渡段，结尾出现工整总结/说教/模板闭合句，请删去段尾总结，让动作或对白自然截出。`,
      });
    }

    return {
      passed: flags.length === 0,
      physicalAbsurdityProb,
      crossSegmentContradictionProb,
      mechanicalClosureSlopProb,
      flags,
    };
  }
}

export function createDecisionProvider(
  config?: DecisionConfig,
): TypedDecisionProvider {
  return new SystemOneDecisionProvider(config);
}
