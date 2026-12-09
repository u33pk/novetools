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
 * Walks string-aware brace depth from the first `{` and returns the exact slice
 * where root depth first returns to 0 — cleanly dropping stray trailing `}` or prose.
 */
function extractFirstBalancedJsonObject(input: string): string | null {
  const start = input.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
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
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return input.slice(start, i + 1);
      }
      if (depth < 0) {
        return null;
      }
    }
  }
  return null;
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

  const tryParseWithRepairs = (rawSlice: string): { ok: true; value: T } | { ok: false; err: unknown; sanitized: string } => {
    try {
      return { ok: true, value: JSON.parse(rawSlice) as T };
    } catch {
      const sanitized = sanitizeJsonSlice(rawSlice);
      try {
        return { ok: true, value: JSON.parse(sanitized) as T };
      } catch (err) {
        const repaired = repairUnquotedPropertyKeys(sanitized);
        try {
          return { ok: true, value: JSON.parse(repaired) as T };
        } catch {
          return { ok: false, err, sanitized };
        }
      }
    }
  };

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const balanced = extractFirstBalancedJsonObject(candidate);
    if (balanced) {
      const res = tryParseWithRepairs(balanced);
      if (res.ok) return res.value;
    }

    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const slice = candidate.slice(firstBrace, lastBrace + 1);
      const res = tryParseWithRepairs(slice);
      if (res.ok) return res.value;

      // Pure delimiter balance check: if strings & arrays are cleanly closed and only 1..2
      // trailing `}` braces were omitted at the end of a complete object, try closing them.
      let inStr = false;
      let esc = false;
      let braceDepth = 0;
      let bracketDepth = 0;
      for (const ch of res.sanitized) {
        if (esc) {
          esc = false;
          continue;
        }
        if (inStr) {
          if (ch === "\\") esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === "{") braceDepth += 1;
        else if (ch === "}") braceDepth -= 1;
        else if (ch === "[") bracketDepth += 1;
        else if (ch === "]") bracketDepth -= 1;
      }
      if (!inStr && bracketDepth === 0 && braceDepth >= 1 && braceDepth <= 2) {
        const closedRes = tryParseWithRepairs(res.sanitized + "}".repeat(braceDepth));
        if (closedRes.ok) return closedRes.value;
      }

      const msg = res.err instanceof Error ? res.err.message : String(res.err);
      const posMatch = /position\s+(\d+)/i.exec(msg);
      const pos = posMatch ? Number(posMatch[1]) : -1;
      const contextSnippet =
        pos >= 0
          ? res.sanitized.slice(Math.max(0, pos - 120), pos + 120)
          : res.sanitized.slice(-240);
      throw new Error(
        `[${label}] JSON parse failed (${msg}; len=${res.sanitized.length}; tail=${JSON.stringify(res.sanitized.slice(-80))}; near=${JSON.stringify(contextSnippet)})`,
      );
    }
    throw new Error(
      `[${label}] Failed to parse structured JSON from assistant output: ${trimmed.slice(0, 240)}`,
    );
  }
}
