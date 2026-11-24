import { createHash } from "node:crypto";

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Deterministic, zero-dependency token estimate suitable for CJK + English mixed prose.
 * CJK characters average ~0.7-1.0 tokens; ASCII words/code average ~0.3 tokens per char.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount++;
    } else {
      otherCount++;
    }
  }
  return Math.ceil(cjkCount * 0.85 + otherCount * 0.32);
}

/**
 * Splits chapter prose into natural scene/paragraph beats (~400-600 chars) for Tier B indexing.
 */
export function splitProseIntoSceneBeats(
  content: string,
  targetChunkChars = 500,
): string[] {
  const paragraphs = content
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length === 0) return [];

  const chunks: string[] = [];
  let current = "";
  for (const para of paragraphs) {
    if (current.length > 0 && current.length + para.length + 2 > targetChunkChars) {
      chunks.push(current);
      current = para;
    } else {
      current = current.length > 0 ? `${current}\n\n${para}` : para;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}
