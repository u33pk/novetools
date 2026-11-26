import type { OffendingSpan, ProseQualityReport } from "../domain/index.js";
import {
  PATHOLOGICAL_PRECISION_RULES,
  SYNTACTIC_PATTERN_RULES,
  UNIVERSAL_AI_CLICHES,
} from "./lexicon.js";

export interface ScanOptions {
  customCliches?: string[];
  cooledMotifs?: string[];
  targetGenre?: string;
  isHardSciFiTechnicalExcerpt?: boolean;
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
        bannedPatternHits: 0,
        sentenceLengthStdDev: 0,
        singleSentenceParagraphRatio: 0,
        dialogueRatio: 0,
        offendingSpans: [],
        summary: "空文本，无风格问题",
      };
    }

    const offendingSpans: OffendingSpan[] = [];

    // 1. 词汇口癖扫描 (Universal + Custom + Cooled Motifs)
    const clichesToSearch = Array.from(
      new Set([
        ...UNIVERSAL_AI_CLICHES,
        ...(options.customCliches ?? []),
        ...(options.cooledMotifs ?? []),
      ]),
    );

    let clicheCount = 0;
    for (const phrase of clichesToSearch) {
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
          diagnostic: `包含典型AI网文高频套话口癖【${phrase}】`,
        });
        startIndex = idx + phrase.length;
      }
    }

    // 2. 句式模式正则扫描 (转折自嗨 / 叙述者说教 / 伴随套话)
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
    const singleSentenceParagraphs = paragraphs.filter((p) => {
      const sentenceCount = p
        .split(/[。！？]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0).length;
      return sentenceCount === 1;
    });
    const singleSentenceParagraphRatio =
      paragraphs.length > 0
        ? Math.round(
            (singleSentenceParagraphs.length / paragraphs.length) * 100,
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
    const thousandWords = Math.max(0.5, wordCount / 1000);
    const clichePerThousandWords =
      Math.round((clicheCount / thousandWords) * 10) / 10;

    // 口癖惩罚 (上限 40 分)
    const clicheScore = Math.min(40, (clichePerThousandWords / 3.0) * 40);

    // 病态数字惩罚 (上限 25 分)
    const numberScore = Math.min(25, pathologicalNumberCount * 8);

    // 句式与说教惩罚 (上限 25 分)
    const syntaxScore = Math.min(25, bannedPatternHits * 8);

    // 句长缺乏波动的方差惩罚 (上限 10 分：如果标准差 < 8.0 则加分)
    let variancePenalty = 0;
    if (sentenceLengthStdDev < 7.0 && sentences.length > 10) {
      variancePenalty = 10;
    } else if (sentenceLengthStdDev < 10.0 && sentences.length > 10) {
      variancePenalty = 5;
    }

    const rawAiScore =
      clicheScore + numberScore + syntaxScore + variancePenalty;
    const aiToneScore = Math.min(100, Math.round(rawAiScore));

    // 按起始偏移升序排序病灶片段
    offendingSpans.sort((a, b) => a.start - b.start);

    // 汇总诊断摘要
    const summaryParts: string[] = [
      `AI味评估得分：${aiToneScore}/100（${
        aiToneScore <= 25 ? "优秀，真人文学感强" : aiToneScore <= 45 ? "轻度AI痕迹" : "严重AI套路"
      }）`,
      `字数：${wordCount}字 | 口癖发生频次：每千字 ${clichePerThousandWords} 次（共 ${clicheCount} 处）`,
      `病态量化：${pathologicalNumberCount} 处 | 句式模式违规：${bannedPatternHits} 处`,
      `句长均值：${Math.round(meanLength)}，标准差：${sentenceLengthStdDev} | 对话占比：${Math.round(
        dialogueRatio * 100,
      )}% | 单句成段率：${Math.round(singleSentenceParagraphRatio * 100)}%`,
    ];

    return {
      aiToneScore,
      wordCount,
      clicheCount,
      clichePerThousandWords,
      pathologicalNumberCount,
      bannedPatternHits,
      sentenceLengthStdDev,
      singleSentenceParagraphRatio,
      dialogueRatio,
      offendingSpans,
      summary: summaryParts.join("\n"),
    };
  }
}
