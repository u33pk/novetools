import type { StyleEditReplacement } from "../domain/index.js";

export interface SafeStylePatchResult {
  content: string;
  applied: StyleEditReplacement[];
  rejected: Array<{
    replacement: StyleEditReplacement;
    reason: string;
  }>;
}

const SENTENCE_END_RE = /[。！？…”」』】\n]$/;
const CJK_CHAR_RE = /[\u4e00-\u9fa5]/;

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

/**
 * Applies StyleEditor replacements safely:
 * - Never uses `replaceAll` (prevents catastrophic global renaming/corruption)
 * - Rejects overly short non-deletion patches (< 6 chars)
 * - Preserves known character canonical names (never lets StyleEditor erase or alias a character)
 * - Rejects ambiguous multi-occurrence short fragments and sentence-boundary truncations
 */
export function applySafeStyleReplacements(
  content: string,
  replacements: StyleEditReplacement[],
  protectedEntityNames: string[] = [],
): SafeStylePatchResult {
  let current = content;
  const applied: StyleEditReplacement[] = [];
  const rejected: SafeStylePatchResult["rejected"] = [];

  const cleanProtectedNames = Array.from(
    new Set(
      protectedEntityNames
        .map((n) => n.trim())
        .filter((n) => n.length >= 2),
    ),
  );

  for (const rep of replacements) {
    const original = typeof rep.original === "string" ? rep.original : "";
    const revised = typeof rep.revised === "string" ? rep.revised : "";
    const isMetaDeletion = revised === "";

    if (!original.trim()) {
      rejected.push({ replacement: rep, reason: "original 为空" });
      continue;
    }
    if (original === revised) {
      rejected.push({ replacement: rep, reason: "original 与 revised 完全相同" });
      continue;
    }

    // 1. Guard against replacing bare/short strings (e.g. a 3-char character name)
    if (!isMetaDeletion && original.trim().length < 6) {
      rejected.push({
        replacement: rep,
        reason: `original 过短 (${original.trim().length} 字 < 6)，禁止非元话术短串替换`,
      });
      continue;
    }

    // 2. Guard against exact-name match or silently erasing/renaming a known character
    const trimmedOrig = original.trim();
    if (cleanProtectedNames.includes(trimmedOrig)) {
      rejected.push({
        replacement: rep,
        reason: `original 等于受保护角色名「${trimmedOrig}」，禁止替换角色姓名`,
      });
      continue;
    }
    if (!isMetaDeletion) {
      const droppedName = cleanProtectedNames.find(
        (name) => original.includes(name) && !revised.includes(name),
      );
      if (droppedName) {
        rejected.push({
          replacement: rep,
          reason: `替换将导致已知角色名「${droppedName}」丢失或被改名，已拦截`,
        });
        continue;
      }
    }

    // 3. Occurrence & single-site exact replacement guard (never replaceAll)
    const occurrences = countOccurrences(current, original);
    if (occurrences === 0) {
      rejected.push({ replacement: rep, reason: "正文中未找到精确匹配原文" });
      continue;
    }
    if (occurrences > 1 && original.trim().length < 14 && !isMetaDeletion) {
      rejected.push({
        replacement: rep,
        reason: `短片段在正文中出现 ${occurrences} 次且长度不足 14 字，存在误伤风险`,
      });
      continue;
    }

    const matchIndex = current.indexOf(original);
    const charAfter = current[matchIndex + original.length] ?? "";

    // 4. Sentence-boundary truncation guard
    if (
      !isMetaDeletion &&
      SENTENCE_END_RE.test(original) &&
      !SENTENCE_END_RE.test(revised) &&
      CJK_CHAR_RE.test(charAfter)
    ) {
      rejected.push({
        replacement: rep,
        reason: "revised 吞掉了句末标点且后接汉字，会造成断句粘连，已拦截",
      });
      continue;
    }

    // 5. Length sanity guard against accidental huge deletion during local polish
    if (
      !isMetaDeletion &&
      original.length >= 40 &&
      revised.length < Math.floor(original.length * 0.25)
    ) {
      rejected.push({
        replacement: rep,
        reason: "局部修文压缩幅度超过 75%，疑似截断正文内容，已拦截",
      });
      continue;
    }

    current =
      current.slice(0, matchIndex) +
      revised +
      current.slice(matchIndex + original.length);
    applied.push(rep);
  }

  current = current.replace(/\n{3,}/g, "\n\n").trim();
  return { content: current, applied, rejected };
}
