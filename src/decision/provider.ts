import type { DecisionConfig, OffendingSpan } from "../domain/index.js";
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

export interface SemanticSeedTriageResult {
  archetype: "romance_dual_lead" | "ensemble_intrigue_action" | "solo_progression";
  archetypeConfidence: number;
  needsWritersRoomProb: number;
  requiresPerCharLoadoutProb: number;
  timeHorizonScale: "hours" | "days" | "months_or_years";
  timeHorizonConfidence: number;
}

export interface SemanticProseScanResult {
  spans: OffendingSpan[];
  auditorHints: string[];
  avgNaturalnessScore?: number;
  chunksEvaluated: number;
}

export interface SemanticConsistencyCheckResult {
  killedProtectedProb?: number;
  resurrectedEliminatedProb?: number;
  barrierBreachProb?: number;
  alerts: string[];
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
  shouldTriggerCharacterChoiceSim(
    chapterContext: string,
    signal?: AbortSignal,
  ): Promise<{ trigger: boolean; probability: number } | null>;
  scanProseParagraphsSemantically(
    prose: string,
    options: {
      worldMediumAnchor?: string;
      maxChunks?: number;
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
    },
    signal?: AbortSignal,
  ): Promise<SemanticConsistencyCheckResult | null>;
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
              "Romance-centric dual-lead emotional arc (campus, urban, sweet love, slow burn)",
            ensemble_intrigue_action:
              "Multi-faction ensemble cast, conspiracies, mystery, combat, game dungeon, or rules-based survival",
            solo_progression:
              "Single-protagonist adventure/progression without complex multi-faction intrigue",
          },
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
    const wr = res.answers.needs_writers_room;
    const loadout = res.answers.requires_per_char_loadout;
    const horizon = res.answers.time_horizon_scale;

    const archetype =
      arch?.type === "choice" &&
      (arch.choice === "romance_dual_lead" ||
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

    return {
      archetype,
      archetypeConfidence: arch?.type === "choice" ? arch.confidence : 0.5,
      needsWritersRoomProb: wr?.type === "noul" ? wr.noul : 0.5,
      requiresPerCharLoadoutProb: loadout?.type === "noul" ? loadout.noul : 0.5,
      timeHorizonScale,
      timeHorizonConfidence: horizon?.type === "choice" ? horizon.confidence : 0.5,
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
    let scoreSum = 0;
    let scoreCount = 0;

    for (const item of results) {
      if (!item.res) continue;
      const ans = item.res.answers;
      const jargon = ans.is_robotic_jargon_or_panel_report;
      const expo = ans.is_exposition_or_lecture_dump;
      const drift = ans.drifts_from_world_medium;
      const nat = ans.prose_naturalness;

      if (nat?.type === "score") {
        scoreSum += nat.score;
        scoreCount += 1;
      }

      const target = item.chunk.anchorPara;
      const preview = target.text.slice(0, 42);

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

    return {
      spans,
      auditorHints,
      avgNaturalnessScore:
        scoreCount > 0 ? Math.round((scoreSum / scoreCount) * 100) / 100 : undefined,
      chunksEvaluated: results.filter((r) => r.res !== null).length,
    };
  }

  async checkChapterConsistencySemantically(
    prose: string,
    options: {
      chapterNumber: number;
      protectedNames?: string[];
      deceasedNames?: string[];
      isolatedGroupSummaries?: string[];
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

    if (Object.keys(questions).length === 0) {
      return { alerts: [] };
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

    const killedProtectedProb =
      killedAns?.type === "noul" ? killedAns.noul : undefined;
    const resurrectedEliminatedProb =
      resAns?.type === "noul" ? resAns.noul : undefined;
    const barrierBreachProb =
      barAns?.type === "noul" ? barAns.noul : undefined;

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

    return {
      killedProtectedProb,
      resurrectedEliminatedProb,
      barrierBreachProb,
      alerts,
    };
  }
}

export function createDecisionProvider(
  config?: DecisionConfig,
): TypedDecisionProvider {
  return new SystemOneDecisionProvider(config);
}
