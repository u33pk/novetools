/**
 * Extracts and parses a JSON object from an assistant response text (supports raw JSON or ```json fenced blocks).
 */
export function extractStructuredJson<T>(rawText: string, label: string): T {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error(`[${label}] Assistant returned empty response text.`);
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenceMatch ? fenceMatch[1]!.trim() : trimmed;

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const slice = candidate.slice(firstBrace, lastBrace + 1);
      return JSON.parse(slice) as T;
    }
    throw new Error(
      `[${label}] Failed to parse structured JSON from assistant output: ${trimmed.slice(0, 240)}`,
    );
  }
}
