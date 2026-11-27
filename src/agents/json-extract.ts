/**
 * Deterministically cleans common LLM JSON slips (trailing commas before `}`/`]`,
 * and unescaped raw control characters inside string literals).
 */
function sanitizeJsonSlice(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        out += "\\r";
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) {
        out += " ";
        continue;
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j]!)) {
        j++;
      }
      if (j < input.length && (input[j] === "}" || input[j] === "]")) {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

/**
 * Repairs unquoted or half-quoted JSON object keys (e.g. `,cooldownChapters":5` or `{key: 1}`)
 * strictly outside string literals when standard sanitization still fails to parse.
 */
function repairUnquotedPropertyKeys(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    // Outside string: detect `{` or `,` followed by whitespace and an identifier ending in `":` or `:`
    if (ch === "{" || ch === ",") {
      out += ch;
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j]!)) {
        out += input[j]!;
        j++;
      }
      const rest = input.slice(j);
      const match = /^([A-Za-z_$][A-Za-z0-9_$]*)("?)\s*:/.exec(rest);
      if (match) {
        const keyName = match[1]!;
        const trailingQuote = match[2] ?? "";
        out += `"${keyName}"`;
        i = j + keyName.length + trailingQuote.length - 1;
        continue;
      }
      i = j - 1;
      continue;
    }

    out += ch;
  }

  return out;
}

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
      try {
        return JSON.parse(slice) as T;
      } catch {
        const sanitized = sanitizeJsonSlice(slice);
        try {
          return JSON.parse(sanitized) as T;
        } catch (err) {
          const repaired = repairUnquotedPropertyKeys(sanitized);
          try {
            return JSON.parse(repaired) as T;
          } catch {
            // Throw diagnostic anchored on sanitized failure
          }
          const msg = err instanceof Error ? err.message : String(err);
          const posMatch = /position\s+(\d+)/i.exec(msg);
          const pos = posMatch ? Number(posMatch[1]) : -1;
          const contextSnippet =
            pos >= 0
              ? sanitized.slice(Math.max(0, pos - 120), pos + 120)
              : sanitized.slice(-240);
          throw new Error(
            `[${label}] JSON parse failed (${msg}; len=${sanitized.length}; tail=${JSON.stringify(sanitized.slice(-80))}; near=${JSON.stringify(contextSnippet)})`,
          );
        }
      }
    }
    throw new Error(
      `[${label}] Failed to parse structured JSON from assistant output: ${trimmed.slice(0, 240)}`,
    );
  }
}
