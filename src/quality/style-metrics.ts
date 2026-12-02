import type {
  ChapterEndingMode,
  ChapterOpeningMode,
  ChapterPacingRole,
  OffendingSpan,
  ProseQualityReport,
} from "../domain/index.js";
import {
  AI_COMFORT_ZONE_RULES,
  DECORATIVE_NUMBER_RULES,
  detectExpositionDumps,
  detectMetaLeaks,
  FREQUENCY_CAPPED_CLICHES,
  INTENSIFIER_WORDS,
  MELODRAMA_VERBS,
  PATHOLOGICAL_PRECISION_RULES,
  SYNTACTIC_PATTERN_RULES,
  UNIVERSAL_AI_CLICHES,
} from "./lexicon.js";

export interface ScanOptions {
  customCliches?: string[];
  cooledMotifs?: string[];
  cooledPatternRules?: Array<{ regex: RegExp; diagnostic: string }>;
  /** Entity canonical names, aliases, factions, and stage names immune from cliche/cooled-motif flagging. */
  protectedEntityNames?: string[];
  targetGenre?: string;
  isHardSciFiTechnicalExcerpt?: boolean;
  expectedOpeningMode?: ChapterOpeningMode;
  expectedEndingMode?: ChapterEndingMode;
  pacingRole?: ChapterPacingRole;
  targetWordRange?: [number, number];
  recentOpeningSnippets?: string[];
}

const ONOMATOPOEIA_OPENING_REGEX =
  /^.{0,28}[“"「](?:咔哒|咔嚓|砰|啪|叮|咚|嗡|刺啦|哗啦|吱呀|滴答|噼啪)[”"」]/;
const SCENERY_ENDING_REGEX =
  /(?:窗外|暮色|夜风|晚风|夕阳|余晖|月光|路灯|天边)[^\n]{0,45}(?:才刚刚开始|悄然|慢慢|终将|注定|新的开始|落在|温柔|漫长|远方)/;

function stripDialogueForNarrationCheck(text: string): string {
  return text.replace(/[“"「][^”"」]*[”"」]/g, (m) => " ".repeat(m.length));
}

export class ProseStyleScanner {
  scan(prose: string, options: ScanOptions = {}): ProseQualityReport {
    const text = prose ?? "";
    const wordCount = text.length;

    if (wordCount === 0) {
      return {
        aiToneScore: 0,
        wordCount: 0,
        clicheCount: 0,
        clichePerThousandWords: 0,
        pathologicalNumberCount: 0,
        decorativeNumberCount: 0,
        decorativeNumberPerThousandWords: 0,
        expositionDumpCount: 0,
        bannedPatternHits: 0,
        sentenceLengthStdDev: 0,
        singleSentenceParagraphRatio: 0,
        dialogueRatio: 0,
        modifierStackCount: 0,
        modifierStackPerThousandWords: 0,
        intensifierPerThousandWords: 0,
        melodramaVerbPerThousandWords: 0,
        metaLeakHits: 0,
        wordCountOverflowRatio: 1,
        offendingSpans: [],
        summary: "空文本，无风格问题",
      };
    }

    const offendingSpans: OffendingSpan[] = [];
    const thousandWords = Math.max(0.5, wordCount / 1000);

    // 0. 元话术硬拦截 (Blocker)
    const metaHits = detectMetaLeaks(text);
    for (const hit of metaHits) {
      offendingSpans.push({
        start: hit.start,
        end: hit.end,
        originalText: hit.text,
        category: "meta_leak",
        severity: "blocker",
        diagnostic: hit.diagnostic,
      });
    }

    // 1. 词汇口癖扫描 (Universal + Custom + Cooled Motifs, strictly excluding protected entity/faction/stage names & long rule sentences)
    const protectedNames = (options.protectedEntityNames ?? [])
      .map((n) => n.trim())
      .filter((n) => n.length >= 2);
    const isProtectedOrRuleSentence = (phrase: string): boolean => {
      const clean = phrase.trim();
      if (!clean || clean.length < 2) return true;
      // Constitution taboos are often full rule sentences (> 10 chars with punctuation), never literal short cliches
      if (clean.length > 10 && /[，。！？；：、]/.test(clean)) return true;
      for (const pname of protectedNames) {
        if (clean === pname || clean.includes(pname) || pname.includes(clean)) {
          return true;
        }
      }
      return false;
    };

    const filteredCustomAndCooled = [
      ...(options.customCliches ?? []),
      ...(options.cooledMotifs ?? []),
    ].filter((p) => !isProtectedOrRuleSentence(p));

    const clichesToSearch = Array.from(
      new Set([...UNIVERSAL_AI_CLICHES, ...filteredCustomAndCooled]),
    );

    let clicheCount = 0;
    for (const phrase of clichesToSearch) {
      if (!phrase || phrase.trim().length === 0) continue;
      let startIndex = 0;
      while (startIndex < text.length) {
        const idx = text.indexOf(phrase, startIndex);
        if (idx === -1) break;

        clicheCount++;
        offendingSpans.push({
          start: idx,
          end: idx + phrase.length,
          originalText: phrase,
          category: "cliche",
          severity: "major",
          diagnostic: `包含高频套话或冷却期内意象【${phrase}】`,
        });
        startIndex = idx + phrase.length;
      }
    }

    // 1.25 Morphological trope families produce candidates only; semantic review decides
    // whether the occurrence is a meaningful callback or a mechanical replacement-skin tic.
    for (const rule of options.cooledPatternRules ?? []) {
      const regex = new RegExp(rule.regex.source, rule.regex.flags);
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        if (match[0].length === 0) break;
        if (offendingSpans.some((s) => s.start === match!.index)) continue;
        clicheCount++;
        offendingSpans.push({
          start: match.index,
          end: match.index + match[0].length,
          originalText: match[0],
          category: "cliche",
          severity: "major",
          diagnostic: rule.diagnostic,
        });
      }
    }

    // 1.5 次级代偿词超频拦截（单章偶发允许，超上限标红）
    for (const capped of FREQUENCY_CAPPED_CLICHES) {
      const positions: number[] = [];
      let idx = 0;
      while ((idx = text.indexOf(capped.phrase, idx)) !== -1) {
        positions.push(idx);
        idx += capped.phrase.length;
      }
      if (positions.length > capped.maxPerChapter) {
        for (const pos of positions.slice(capped.maxPerChapter)) {
          clicheCount++;
          offendingSpans.push({
            start: pos,
            end: pos + capped.phrase.length,
            originalText: capped.phrase,
            category: "cliche",
            severity: "minor",
            diagnostic: `次级代偿词【${capped.phrase}】本章已出现 ${positions.length} 次（上限 ${capped.maxPerChapter} 次），请替换为自然表达或直接删去`,
          });
        }
      }
    }

    // 2. 句式模式正则扫描 (转折自嗨 / 叙述者说教 / 伴随套话 / 修饰语语义冲突)
    let bannedPatternHits = 0;
    for (const rule of SYNTACTIC_PATTERN_RULES) {
      const regex = new RegExp(rule.regex.source, rule.regex.flags);
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        bannedPatternHits++;
        offendingSpans.push({
          start: match.index,
          end: match.index + match[0].length,
          originalText: match[0],
          category: rule.category,
          severity: rule.severity,
          diagnostic: rule.diagnostic,
        });
      }
    }

    // 2.5 反 AI 舒适区四件套骨架扫描（变体生理套话、否定排比、廉价明喻、装逼单句/三词并列）
    let comfortZoneHitCount = 0;
    const seenComfortStarts = new Set<number>(offendingSpans.map((s) => s.start));
    for (const rule of AI_COMFORT_ZONE_RULES) {
      const regex = new RegExp(rule.regex.source, rule.regex.flags);
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        comfortZoneHitCount++;
        if (!seenComfortStarts.has(match.index)) {
          seenComfortStarts.add(match.index);
          offendingSpans.push({
            start: match.index,
            end: match.index + match[0].length,
            originalText: match[0].trim(),
            category: rule.category,
            severity: rule.severity,
            diagnostic: rule.diagnostic,
          });
        }
      }
    }
    const comfortZonePerThousandWords =
      Math.round((comfortZoneHitCount / thousandWords) * 10) / 10;

    // 3. 病态精确数字扫描 (非硬科幻技术报告场景下)
    let pathologicalNumberCount = 0;
    if (!options.isHardSciFiTechnicalExcerpt) {
      for (const rule of PATHOLOGICAL_PRECISION_RULES) {
        const regex = new RegExp(rule.regex.source, rule.regex.flags);
        let match: RegExpExecArray | null;
        while ((match = regex.exec(text)) !== null) {
          pathologicalNumberCount++;
          offendingSpans.push({
            start: match.index,
            end: match.index + match[0].length,
            originalText: match[0],
            category: rule.category,
            severity: rule.severity,
            diagnostic: rule.diagnostic,
          });
        }
      }
    }

    // 3.2 装饰性工程数字扫描（区分决策数字 vs 装饰性角度/拆帧/尺分参数）
    let decorativeNumberCount = 0;
    if (!options.isHardSciFiTechnicalExcerpt) {
      for (const rule of DECORATIVE_NUMBER_RULES) {
        const regex = new RegExp(rule.regex.source, rule.regex.flags);
        let match: RegExpExecArray | null;
        while ((match = regex.exec(text)) !== null) {
          decorativeNumberCount++;
          if (decorativeNumberCount <= 6) {
            const lineStart = Math.max(0, text.lastIndexOf("\n", match.index) + 1);
            const sentStart = Math.max(
              lineStart,
              text.lastIndexOf("。", match.index) + 1,
            );
            const sentEnd = Math.min(
              text.length,
              Math.max(match.index + match[0].length + 12, text.indexOf("。", match.index) + 1 || text.length),
            );
            const snippet = text
              .slice(sentStart, Math.min(sentEnd, sentStart + 90))
              .trim();
            offendingSpans.push({
              start: match.index,
              end: match.index + match[0].length,
              originalText: snippet || match[0],
              category: "decorative_number",
              severity: rule.severity,
              diagnostic: rule.diagnostic,
            });
          }
        }
      }
    }
    const decorativeNumberPerThousandWords =
      Math.round((decorativeNumberCount / thousandWords) * 10) / 10;

    // 3.3 显式解说腔/复盘报告段落检测（供 StyleEditor 执行 exposition_to_subtext）
    const expositionHits = detectExpositionDumps(text);
    const expositionDumpCount = expositionHits.length;
    for (const hit of expositionHits.slice(0, 4)) {
      offendingSpans.push({
        start: hit.start,
        end: hit.end,
        originalText: hit.text.slice(0, 220),
        category: "exposition_dump",
        severity: expositionDumpCount >= 2 ? "major" : "minor",
        diagnostic: hit.diagnostic,
      });
    }

    // 3.5 句法减负：多重定语堆砌检测 (只在叙述层检查，不误伤角色口语对白)
    const narrationMask = stripDialogueForNarrationCheck(text);
    const modifierHits: Array<{ start: number; end: number; text: string; reason: string }> = [];

    // Pattern A: 同一分句内连用 >= 2 个 "的" 修饰链
    const doubleDeRegex =
      /[^\s，。！？；：\n“”"「」]{2,14}的[^\s，。！？；：\n“”"「」]{1,10}的[^\s，。！？；：\n“”"「」]{1,8}/g;
    let mDe: RegExpExecArray | null;
    while ((mDe = doubleDeRegex.exec(narrationMask)) !== null) {
      const raw = text.slice(mDe.index, mDe.index + mDe[0].length);
      if (raw.length >= 10) {
        modifierHits.push({
          start: mDe.index,
          end: mDe.index + mDe[0].length,
          text: raw,
          reason: "单分句连串多重'的'字定语堆叠（用力过猛），请做减法剥壳，允许裸名词或拆成短句",
        });
      }
    }

    // Pattern B: 超长前置定语（单个定语从句 >= 15 字修饰一个名词）
    const longPreModifierRegex =
      /(?:一[个只阵股丝层抹道片件双把支条]|那[个只阵股丝层抹道份])[^\s，。！？；：\n“”"「」]{13,30}的[^\s，。！？；：\n“”"「」]{1,6}/g;
    let mLong: RegExpExecArray | null;
    while ((mLong = longPreModifierRegex.exec(narrationMask)) !== null) {
      const alreadyCovered = modifierHits.some(
        (h) => mLong!.index >= h.start && mLong!.index <= h.end,
      );
      if (!alreadyCovered) {
        modifierHits.push({
          start: mLong.index,
          end: mLong.index + mLong[0].length,
          text: text.slice(mLong.index, mLong.index + mLong[0].length),
          reason: "超长前置定语压弯句子（译制腔/用力过猛），请保留最多1个核心特征并把多余修饰删去或拆句",
        });
      }
    }

    const modifierStackCount = modifierHits.length;
    const modifierStackPerThousandWords =
      Math.round((modifierStackCount / thousandWords) * 10) / 10;

    if (modifierStackCount >= 3 || modifierStackPerThousandWords >= 2.0) {
      for (const hit of modifierHits.slice(0, 6)) {
        offendingSpans.push({
          start: hit.start,
          end: hit.end,
          originalText: hit.text,
          category: "modifier_overload",
          severity: modifierStackPerThousandWords >= 3.5 ? "major" : "minor",
          diagnostic: hit.reason,
        });
      }
    }

    // 3.6 程度副词过载 & 非高潮章高烈度动词过载检测
    const intensifierMatches: Array<{ start: number; end: number; word: string }> = [];
    for (const w of INTENSIFIER_WORDS) {
      let idx = 0;
      while ((idx = narrationMask.indexOf(w, idx)) !== -1) {
        intensifierMatches.push({ start: idx, end: idx + w.length, word: w });
        idx += w.length;
      }
    }
    const intensifierPerThousandWords =
      Math.round((intensifierMatches.length / thousandWords) * 10) / 10;

    if (intensifierPerThousandWords > 2.0 && intensifierMatches.length >= 3) {
      for (const hit of intensifierMatches.slice(0, 5)) {
        const lineStart = Math.max(0, text.lastIndexOf("，", hit.start) + 1);
        const sentStart = Math.max(lineStart, text.lastIndexOf("\n", hit.start) + 1);
        const sentEnd = Math.min(text.length, hit.end + 14);
        offendingSpans.push({
          start: sentStart,
          end: sentEnd,
          originalText: text.slice(sentStart, sentEnd).trim(),
          category: "intensifier_overload",
          severity: intensifierPerThousandWords >= 3.5 ? "major" : "minor",
          diagnostic: `强程度副词【${hit.word}】全章密度达 ${intensifierPerThousandWords}/千字（上限 2.0），显得用力过猛，请直接删去程度副词或换平实表达`,
        });
      }
    }

    const melodramaMatches: Array<{ start: number; end: number; word: string }> = [];
    for (const w of MELODRAMA_VERBS) {
      let idx = 0;
      while ((idx = narrationMask.indexOf(w, idx)) !== -1) {
        melodramaMatches.push({ start: idx, end: idx + w.length, word: w });
        idx += w.length;
      }
    }
    const melodramaVerbPerThousandWords =
      Math.round((melodramaMatches.length / thousandWords) * 10) / 10;
    const isClimax = options.pacingRole === "climax_cluster";

    if (!isClimax && melodramaVerbPerThousandWords > 3.5 && melodramaMatches.length >= 5) {
      for (const hit of melodramaMatches.slice(0, 4)) {
        const sentStart = Math.max(0, text.lastIndexOf("\n", hit.start) + 1);
        const sentEnd = Math.min(text.length, hit.end + 14);
        offendingSpans.push({
          start: sentStart,
          end: sentEnd,
          originalText: text.slice(sentStart, sentEnd).trim(),
          category: "intensifier_overload",
          severity: melodramaVerbPerThousandWords >= 5.5 ? "major" : "minor",
          diagnostic: `非高潮章高烈度动作修饰词【${hit.word}】密度偏高（${melodramaVerbPerThousandWords}/千字），日常戏动作过度用力，请降级为自然平实动词`,
        });
      }
    }

    // 4. 统计学分布指标 (句长分布、单句成段率、对话比例)
    const sentences = text
      .split(/[。！？\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const sentenceLengths = sentences.map((s) => s.length);
    const meanLength =
      sentenceLengths.length > 0
        ? sentenceLengths.reduce((a, b) => a + b, 0) / sentenceLengths.length
        : 0;

    const variance =
      sentenceLengths.length > 0
        ? sentenceLengths.reduce(
            (sum, len) => sum + Math.pow(len - meanLength, 2),
            0,
          ) / sentenceLengths.length
        : 0;
    const sentenceLengthStdDev = Math.round(Math.sqrt(variance) * 10) / 10;

    // 单句独立成段比率
    const paragraphs = text
      .split(/\n+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    const bodyParagraphs = paragraphs.filter(
      (p) => !p.startsWith("#") && !/^第[零一二三四五六七八九十百千\d]+章/.test(p),
    );
    const singleSentenceParagraphs = bodyParagraphs.filter((p) => {
      const sentenceCount = p
        .split(/[。！？]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0).length;
      return sentenceCount === 1;
    });
    const singleSentenceParagraphRatio =
      bodyParagraphs.length > 0
        ? Math.round(
            (singleSentenceParagraphs.length / bodyParagraphs.length) * 100,
          ) / 100
        : 0;

    // 对话占比统计 (匹配双引号或中文引号内的字符比例)
    let dialogueChars = 0;
    const dialogueRegex = /[“"「]([^”"」]+)[”"」]/g;
    let dMatch: RegExpExecArray | null;
    while ((dMatch = dialogueRegex.exec(text)) !== null) {
      dialogueChars += dMatch[1]!.length;
    }
    const dialogueRatio =
      wordCount > 0 ? Math.round((dialogueChars / wordCount) * 100) / 100 : 0;

    // 5. 综合计算 AI 味指数 (0 ~ 100)
    const clichePerThousandWords =
      Math.round((clicheCount / thousandWords) * 10) / 10;

    const metaPenalty = metaHits.length * 40;
    const clicheScore = Math.min(35, (clichePerThousandWords / 3.0) * 35);
    const numberScore = Math.min(20, pathologicalNumberCount * 7);
    const syntaxScore = Math.min(20, bannedPatternHits * 7);

    // 修饰过载与程度副词惩罚 (上限 24 分)
    const modifierPenalty =
      modifierStackPerThousandWords >= 3.5
        ? 14
        : modifierStackPerThousandWords >= 2.0
          ? 8
          : 0;
    const intensifierPenalty =
      (intensifierPerThousandWords >= 3.5 ? 10 : intensifierPerThousandWords > 2.0 ? 5 : 0) +
      (!isClimax && melodramaVerbPerThousandWords >= 5.5
        ? 8
        : !isClimax && melodramaVerbPerThousandWords > 3.5
          ? 4
          : 0);

    // 句长缺乏波动的方差惩罚
    let variancePenalty = 0;
    if (sentenceLengthStdDev < 7.0 && sentences.length > 10) {
      variancePenalty = 10;
    } else if (sentenceLengthStdDev < 10.0 && sentences.length > 10) {
      variancePenalty = 5;
    }

    // 对话占比过低惩罚与多段病灶标注（最多标 3 段最长纯旁白，便于 StyleEditor 实质提升对白率）
    let dialoguePenalty = 0;
    if (wordCount >= 800 && !options.isHardSciFiTechnicalExcerpt) {
      if (dialogueRatio < 0.16) {
        dialoguePenalty = 18;
      } else if (dialogueRatio < 0.24) {
        dialoguePenalty = 10;
      }
      if (dialogueRatio < 0.24) {
        const longProseParas = bodyParagraphs
          .filter((p) => !/[“"「]/.test(p) && p.length >= 65)
          .sort((a, b) => b.length - a.length)
          .slice(0, dialogueRatio < 0.16 ? 3 : 2);
        for (const para of longProseParas) {
          const idx = text.indexOf(para);
          if (idx !== -1) {
            offendingSpans.push({
              start: idx,
              end: idx + para.length,
              originalText: para,
              category: "low_dialogue",
              severity: dialogueRatio < 0.16 ? "blocker" : "major",
              diagnostic: `全章对白占比仅 ${Math.round(dialogueRatio * 100)}%（目标 >= 26%），大段纯旁白/心理剖析压抑了人物张力，请将本段精简并改写为带潜台词的短对白与具体动作交锋`,
            });
          }
        }
      }
    }

    // 单句成段碎行惩罚
    let singleParaPenalty = 0;
    if (bodyParagraphs.length >= 10) {
      if (singleSentenceParagraphRatio > 0.55) {
        singleParaPenalty = 12;
      } else if (singleSentenceParagraphRatio > 0.45) {
        singleParaPenalty = 7;
      }
    }

    // 开篇/收尾形态核查
    let structuralPenalty = 0;
    const firstBodyPara = bodyParagraphs[0];
    const lastBodyPara = bodyParagraphs[bodyParagraphs.length - 1];

    if (
      options.expectedOpeningMode === "dialogue_cut_in" &&
      firstBodyPara &&
      !/[“"「]/.test(firstBodyPara)
    ) {
      structuralPenalty += 10;
      const idx = text.indexOf(firstBodyPara);
      if (idx !== -1) {
        offendingSpans.push({
          start: idx,
          end: idx + firstBodyPara.length,
          originalText: firstBodyPara,
          category: "structural_pacing",
          severity: "major",
          diagnostic:
            "本章指定开篇模式为 dialogue_cut_in（对话直接切入），但首段无人物台词，请改为直接以对话和当下动作入戏",
        });
      }
    }

    // 连续拟声词开篇拦截
    if (
      firstBodyPara &&
      ONOMATOPOEIA_OPENING_REGEX.test(firstBodyPara) &&
      (options.recentOpeningSnippets ?? []).some((s) =>
        ONOMATOPOEIA_OPENING_REGEX.test(s.trim()),
      )
    ) {
      structuralPenalty += 7;
      const idx = text.indexOf(firstBodyPara);
      if (idx !== -1) {
        offendingSpans.push({
          start: idx,
          end: idx + firstBodyPara.length,
          originalText: firstBodyPara,
          category: "structural_pacing",
          severity: "minor",
          diagnostic:
            "近期章节已使用过“拟声词+道具动作”开篇，本章再次撞车，请改用平实动作或人物说话直接切入",
        });
      }
    }

    // 窗外暮色/夜风 + 总结升华套路收尾拦截
    if (
      lastBodyPara &&
      SCENERY_ENDING_REGEX.test(lastBodyPara) &&
      (options.expectedEndingMode === "quiet_cut" ||
        options.expectedEndingMode === "dialogue_cutoff" ||
        !options.expectedEndingMode)
    ) {
      structuralPenalty += 8;
      const idx = text.lastIndexOf(lastBodyPara);
      if (idx !== -1) {
        offendingSpans.push({
          start: idx,
          end: idx + lastBodyPara.length,
          originalText: lastBodyPara,
          category: "structural_pacing",
          severity: "major",
          diagnostic:
            "章末再次落入“窗外夜风/暮色+抒情总结”模板收尾，请直接停在最后一个实景动作或一句干脆的对白上",
        });
      }
    }

    // 字数上限溢出检查（抑制 high 思考注水）
    let wordCountOverflowRatio = 1;
    let overflowPenalty = 0;
    if (options.targetWordRange && options.targetWordRange[1] > 0) {
      const upper = options.targetWordRange[1];
      wordCountOverflowRatio = Math.round((wordCount / upper) * 100) / 100;
      if (wordCountOverflowRatio > 1.2) {
        overflowPenalty = wordCountOverflowRatio > 1.38 ? 12 : 6;
        const paddedPara = bodyParagraphs
          .filter((p) => !/[“"「]/.test(p) && p.length >= 110)
          .sort((a, b) => b.length - a.length)[0];
        if (paddedPara) {
          const idx = text.indexOf(paddedPara);
          if (idx !== -1) {
            offendingSpans.push({
              start: idx,
              end: idx + paddedPara.length,
              originalText: paddedPara,
              category: "word_count_overflow",
              severity: wordCountOverflowRatio > 1.38 ? "major" : "minor",
              diagnostic: `本章字数 ${wordCount} 字，超过上限 ${upper} 字达 ${Math.round((wordCountOverflowRatio - 1) * 100)}%（注水偏严重），请将这段冗长描写大幅压缩瘦身 40% 以上`,
            });
          }
        }
      }
    }

    const decorativeNumPenalty = Math.min(14, decorativeNumberCount * 3.5);
    const expositionPenalty = Math.min(12, expositionDumpCount * 4);
    const comfortZonePenalty = Math.min(18, Math.round(comfortZonePerThousandWords * 5));

    const rawAiScore =
      metaPenalty +
      clicheScore +
      numberScore +
      decorativeNumPenalty +
      expositionPenalty +
      comfortZonePenalty +
      syntaxScore +
      modifierPenalty +
      intensifierPenalty +
      variancePenalty +
      dialoguePenalty +
      singleParaPenalty +
      structuralPenalty +
      overflowPenalty;
    const aiToneScore = Math.min(100, Math.round(rawAiScore));

    let redundantEmotionCueClusters = 0;
    let denseDescriptionParagraphCount = 0;
    let maxDenseDescriptionParagraphStreak = 0;
    let currentDenseStreak = 0;
    let paragraphCursor = 0;
    for (const rawParagraph of text.split(/\n+/)) {
      const paragraph = rawParagraph.trim();
      const start = text.indexOf(rawParagraph, paragraphCursor);
      paragraphCursor = start >= 0 ? start + rawParagraph.length : paragraphCursor;
      if (!paragraph) continue;
      const bodyCues = paragraph.match(
        /冷汗|指节|骨节|瞳孔|喉结|喉头|呼吸|心跳|后背|青筋|颤抖|发抖|一滞|一紧|汗毛|鸡皮疙瘩/g,
      )?.length ?? 0;
      const hasPsychExplanation =
        /心里|心中|内心|暗道|意识到|感觉到|感到|明白|知道/.test(paragraph);
      const hasDialogue = /[“「"]/.test(paragraph);
      if ((bodyCues >= 2 && hasPsychExplanation) || (bodyCues >= 3 && hasDialogue)) {
        redundantEmotionCueClusters++;
      }
      if (bodyCues >= 3) {
        offendingSpans.push({
          start: Math.max(0, start),
          end: Math.max(0, start) + rawParagraph.length,
          originalText: paragraph,
          category: "narrative_saturation",
          severity: "minor",
          diagnostic:
            "同段叠加多组生理反应/情绪提示候选：请确认是否可用一个人物独特动作或一句对白替代，不要继续换皮堆叠",
        });
      }

      const channels = new Set<string>();
      if (/光|灯|影|颜色|黑|白|红|灰|昏黄|刺眼/.test(paragraph)) channels.add("visual");
      if (/声|响|嗡|轰|吱|啪|刮|呜咽|安静|寂静/.test(paragraph)) channels.add("sound");
      if (/味|气味|腥|香|臭|油烟/.test(paragraph)) channels.add("smell");
      if (/冷|热|凉|烫|风|湿|汗|冰凉|滚烫/.test(paragraph)) channels.add("touch");
      if (/指|手|眼|喉|胸|背|脸|嘴|膝|皮肤|身体/.test(paragraph)) channels.add("body");
      if (hasPsychExplanation) channels.add("psych");
      if (paragraph.length >= 70 && channels.size >= 3) {
        denseDescriptionParagraphCount++;
        currentDenseStreak++;
        maxDenseDescriptionParagraphStreak = Math.max(
          maxDenseDescriptionParagraphStreak,
          currentDenseStreak,
        );
      } else {
        currentDenseStreak = 0;
      }
    }

    offendingSpans.sort((a, b) => a.start - b.start);

    const summaryParts: string[] = [
      `AI味与用力过猛指数：${aiToneScore}/100（${
        aiToneScore <= 22 ? "优秀，克制自然" : aiToneScore <= 42 ? "轻度AI/修饰过载" : "严重AI套路或用力过猛"
      }）`,
      `字数：${wordCount}字${options.targetWordRange ? `（目标 ${options.targetWordRange[0]}~${options.targetWordRange[1]}）` : ""} | 口癖：${clichePerThousandWords}/千字（${clicheCount}处）| 舒适区四件套：${comfortZonePerThousandWords}/千字（${comfortZoneHitCount}处）| 装饰数字：${decorativeNumberPerThousandWords}/千字（${decorativeNumberCount}处）| 解说腔：${expositionDumpCount}段 | 元话术泄露：${metaHits.length}处`,
      `句法减负：多重定语 ${modifierStackPerThousandWords}/千字（${modifierStackCount}处）| 程度副词 ${intensifierPerThousandWords}/千字 | 高烈度动词 ${melodramaVerbPerThousandWords}/千字`,
      `节奏分布：句长均值 ${Math.round(meanLength)}，标准差 ${sentenceLengthStdDev} | 对白占比 ${Math.round(
        dialogueRatio * 100,
      )}% | 单句成段率 ${Math.round(singleSentenceParagraphRatio * 100)}%`,
      `详略候选：重复情绪线索 ${redundantEmotionCueClusters} 处 | 高密度描述段 ${denseDescriptionParagraphCount} 段（最长连续 ${maxDenseDescriptionParagraphStreak} 段，仅供语义复核，不直接等同于缺陷）`,
    ];

    return {
      aiToneScore,
      wordCount,
      clicheCount,
      clichePerThousandWords,
      pathologicalNumberCount,
      decorativeNumberCount,
      decorativeNumberPerThousandWords,
      expositionDumpCount,
      comfortZoneHitCount,
      comfortZonePerThousandWords,
      bannedPatternHits,
      sentenceLengthStdDev,
      singleSentenceParagraphRatio,
      dialogueRatio,
      modifierStackCount,
      modifierStackPerThousandWords,
      intensifierPerThousandWords,
      melodramaVerbPerThousandWords,
      metaLeakHits: metaHits.length,
      wordCountOverflowRatio,
      redundantEmotionCueClusters,
      denseDescriptionParagraphCount,
      maxDenseDescriptionParagraphStreak,
      offendingSpans,
      summary: summaryParts.join("\n"),
    };
  }
}
