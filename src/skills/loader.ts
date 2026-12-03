import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CompiledSkillGuidance,
  GenreSkillDefinition,
  GenreSkillMetadata,
  GenreSkillPhase,
  GenreSkillScope,
} from "../domain/index.js";

const VALID_PHASES: readonly GenreSkillPhase[] = [
  "genesis",
  "planning",
  "writing",
  "audit",
];

const DEFAULT_MAX_SLICE_TOKENS = 480;
const DEFAULT_MAX_TOTAL_TOKENS = 700;
const MAX_STRUCTURE_SKILLS = 1;
const MAX_FLAVOR_SKILLS = 2;

function estimateSkillTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return Math.ceil(cjkCount * 0.72 + otherCount * 0.28);
}

function truncateToTokenBudget(text: string, maxTokens: number): string {
  const trimmed = text.trim();
  if (!trimmed || maxTokens <= 0) return "";
  if (estimateSkillTokens(trimmed) <= maxTokens) return trimmed;
  // Line-aware truncation to avoid cutting mid-sentence where possible
  const lines = trimmed.split(/\r?\n/);
  const kept: string[] = [];
  let running = 0;
  for (const line of lines) {
    const lineTokens = estimateSkillTokens(line) + 1;
    if (running + lineTokens > maxTokens) {
      if (kept.length === 0) {
        // Single long line fallback
        const charCap = Math.max(40, Math.floor(maxTokens * 1.2));
        return `${line.slice(0, charCap).trim()}…`;
      }
      break;
    }
    kept.push(line);
    running += lineTokens;
  }
  return kept.join("\n").trim();
}

function splitListValue(raw: string): string[] {
  const cleaned = raw.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (!cleaned) return [];
  return cleaned
    .split(/[,，、|]/)
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter((item) => item.length > 0);
}

export function parseGenreSkillMarkdown(
  rawMarkdown: string,
  sourcePath: string,
): GenreSkillDefinition | null {
  const normalized = rawMarkdown.replace(/^\uFEFF/, "");
  const fmMatch = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!fmMatch) {
    return null;
  }
  const frontmatterRaw = fmMatch[1] ?? "";
  const bodyRaw = fmMatch[2] ?? "";

  const meta: Record<string, string> = {};
  for (const line of frontmatterRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const value = trimmed
      .slice(colonIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    meta[key] = value;
  }

  const id = (meta.id ?? "").trim().toLowerCase();
  const name = (meta.name ?? "").trim();
  const summary = (meta.summary ?? "").trim();
  if (!id || !name || !summary) {
    return null;
  }

  const scopeRaw = (meta.scope ?? "flavor").trim().toLowerCase();
  const scope: GenreSkillScope =
    scopeRaw === "structure" ? "structure" : "flavor";

  const parsedMaxTokens = Number(meta.maxSliceTokens ?? DEFAULT_MAX_SLICE_TOKENS);
  const maxSliceTokens = Number.isFinite(parsedMaxTokens)
    ? Math.max(150, Math.min(600, Math.round(parsedMaxTokens)))
    : DEFAULT_MAX_SLICE_TOKENS;

  const slices: Record<GenreSkillPhase, string> = {
    genesis: "",
    planning: "",
    writing: "",
    audit: "",
  };

  // Parse H2 phase sections: `## genesis`, `## planning`, `## writing`, `## audit`
  const sectionRegex = /^##\s+([a-zA-Z_-]+)\s*$/gm;
  const matches: Array<{ phase: string; start: number; headerEnd: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = sectionRegex.exec(bodyRaw)) !== null) {
    matches.push({
      phase: (m[1] ?? "").trim().toLowerCase(),
      start: m.index,
      headerEnd: m.index + m[0].length,
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]!;
    const nextStart = matches[i + 1]?.start ?? bodyRaw.length;
    const content = bodyRaw.slice(cur.headerEnd, nextStart).trim();
    if ((VALID_PHASES as readonly string[]).includes(cur.phase)) {
      slices[cur.phase as GenreSkillPhase] = truncateToTokenBudget(
        content,
        maxSliceTokens,
      );
    }
  }

  return {
    id,
    name,
    scope,
    summary,
    triggers: splitListValue(meta.triggers ?? ""),
    compatibleTemplates: splitListValue(meta.compatibleTemplates ?? ""),
    maxSliceTokens,
    sourcePath,
    slices,
  };
}

function resolveDefaultBuiltinSkillsDir(): string {
  // Resolve relative to compiled dist/skills/loader.js or src/skills/loader.ts -> <repo>/skills/genres
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidateFromModule = resolve(currentDir, "..", "..", "skills", "genres");
  if (existsSync(candidateFromModule)) {
    return candidateFromModule;
  }
  return resolve(process.cwd(), "skills", "genres");
}

export class GenreSkillRegistry {
  private readonly skills = new Map<string, GenreSkillDefinition>();
  private readonly loadedDirs: string[] = [];

  constructor(options?: {
    builtinDir?: string;
    extraDirs?: string[];
  }) {
    const dirsToScan: string[] = [];
    const builtin = options?.builtinDir ?? resolveDefaultBuiltinSkillsDir();
    dirsToScan.push(builtin);
    for (const extra of options?.extraDirs ?? []) {
      if (extra?.trim()) {
        dirsToScan.push(resolve(extra.trim()));
      }
    }

    for (const dir of dirsToScan) {
      this.loadDirectory(dir);
    }
  }

  private loadDirectory(dirPath: string): void {
    if (!existsSync(dirPath)) return;
    let stat;
    try {
      stat = statSync(dirPath);
    } catch {
      return;
    }
    if (!stat.isDirectory()) return;

    this.loadedDirs.push(dirPath);
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      let skillFile: string | undefined;
      if (entry.isDirectory()) {
        const candidate = join(dirPath, entry.name, "SKILL.md");
        if (existsSync(candidate)) {
          skillFile = candidate;
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        skillFile = join(dirPath, entry.name);
      }
      if (!skillFile) continue;

      try {
        const raw = readFileSync(skillFile, "utf8");
        const parsed = parseGenreSkillMarkdown(raw, skillFile);
        if (parsed) {
          // Later directories (e.g., workspace/project overrides) overwrite builtin skills with same id
          this.skills.set(parsed.id, parsed);
        }
      } catch {
        // Ignore unreadable skill files; never break engine startup
      }
    }
  }

  getLoadedDirectories(): string[] {
    return [...this.loadedDirs];
  }

  listSkills(): GenreSkillMetadata[] {
    return Array.from(this.skills.values())
      .map(({ slices: _slices, ...meta }) => meta)
      .sort((a, b) => {
        if (a.scope !== b.scope) {
          return a.scope === "structure" ? -1 : 1;
        }
        return a.id.localeCompare(b.id);
      });
  }

  getSkill(id: string): GenreSkillDefinition | undefined {
    return this.skills.get(id.trim().toLowerCase());
  }

  /**
   * Filters to registered IDs, orders structure before flavor, and enforces hard composition caps
   * (max 1 structure skill + up to 2 flavor skills) to prevent Context Rot and rule conflicts.
   */
  normalizeSkillIds(ids: string[] | undefined): string[] {
    if (!ids?.length) return [];
    const seen = new Set<string>();
    const structureIds: string[] = [];
    const flavorIds: string[] = [];
    for (const raw of ids) {
      const normalized = raw.trim().toLowerCase();
      if (!normalized || seen.has(normalized)) continue;
      const skill = this.skills.get(normalized);
      if (!skill) continue;
      seen.add(normalized);
      if (skill.scope === "structure") {
        if (structureIds.length < MAX_STRUCTURE_SKILLS) {
          structureIds.push(skill.id);
        }
      } else if (flavorIds.length < MAX_FLAVOR_SKILLS) {
        flavorIds.push(skill.id);
      }
    }
    return [...structureIds, ...flavorIds];
  }

  /**
   * Compact catalog for Genesis Pitch/Triage selection (progressive disclosure: metadata only).
   */
  renderCatalogForSelection(): string {
    const items = this.listSkills();
    if (items.length === 0) return "";
    const lines = [
      "【可选题材工艺 Skill 目录（按需选 0~2 个；最多 1 个 structure 主结构 + 1~2 个 flavor 风味；都不匹配则返回空数组 []）】",
    ];
    for (const item of items) {
      const triggerText =
        item.triggers.length > 0 ? `｜常见信号：${item.triggers.join("、")}` : "";
      lines.push(
        `- \`${item.id}\` (${item.scope}) ${item.name}：${item.summary}${triggerText}`,
      );
    }
    return lines.join("\n");
  }

  /**
   * Compiles ONLY the requested phase slice from active book + volume skills under a strict token budget.
   */
  compilePhaseGuidance(options: {
    phase: GenreSkillPhase;
    bookSkillIds?: string[];
    volumeSkillIds?: string[];
    maxTotalTokens?: number;
  }): CompiledSkillGuidance {
    const maxTotalTokens = options.maxTotalTokens ?? DEFAULT_MAX_TOTAL_TOKENS;
    const orderedIds = this.normalizeSkillIds([
      ...(options.bookSkillIds ?? []),
      ...(options.volumeSkillIds ?? []),
    ]);
    if (orderedIds.length === 0) {
      return {
        phase: options.phase,
        appliedSkillIds: [],
        tokenEstimate: 0,
        text: "",
      };
    }

    const header = [
      `<genre_craft_skills phase="${options.phase}">`,
      `【题材工艺 Skill 按需切片（阶段=${options.phase}）｜硬优先级：author_given 硬约束 > Constitution > 书级主 Skill > 卷级/辅 Skill】`,
    ].join("\n");
    const footer = `</genre_craft_skills>`;
    const wrapperTokens = estimateSkillTokens(header) + estimateSkillTokens(footer) + 4;
    let remainingBudget = Math.max(0, maxTotalTokens - wrapperTokens);

    const blocks: string[] = [];
    const appliedSkillIds: string[] = [];

    for (const skillId of orderedIds) {
      if (remainingBudget < 40) break;
      const skill = this.skills.get(skillId);
      if (!skill) continue;
      const rawSlice = skill.slices[options.phase]?.trim();
      if (!rawSlice) continue;

      const isVolumeOnly =
        !(options.bookSkillIds ?? []).some(
          (id) => id.trim().toLowerCase() === skillId,
        ) &&
        (options.volumeSkillIds ?? []).some(
          (id) => id.trim().toLowerCase() === skillId,
        );
      const levelLabel = isVolumeOnly
        ? "卷级临时 Skill"
        : skill.scope === "structure"
          ? "书级主结构 Skill"
          : "书级风味 Skill";
      const blockHeader = `### [${skill.id}] ${skill.name}（${levelLabel}）`;
      const blockBudget = Math.min(skill.maxSliceTokens, remainingBudget);
      const headerTokens = estimateSkillTokens(blockHeader) + 2;
      const boundedSlice = truncateToTokenBudget(
        rawSlice,
        Math.max(20, blockBudget - headerTokens),
      );
      if (!boundedSlice) continue;

      const blockText = `${blockHeader}\n${boundedSlice}`;
      const blockTokens = estimateSkillTokens(blockText) + 2;
      blocks.push(blockText);
      appliedSkillIds.push(skill.id);
      remainingBudget = Math.max(0, remainingBudget - blockTokens);
    }

    if (blocks.length === 0) {
      return {
        phase: options.phase,
        appliedSkillIds: [],
        tokenEstimate: 0,
        text: "",
      };
    }

    const text = [header, ...blocks, footer].join("\n\n");
    return {
      phase: options.phase,
      appliedSkillIds,
      tokenEstimate: estimateSkillTokens(text),
      text,
    };
  }
}

export function createGenreSkillRegistry(options?: {
  projectRootDir?: string;
  customSkillsDir?: string;
}): GenreSkillRegistry {
  const extraDirs: string[] = [];
  if (options?.projectRootDir) {
    extraDirs.push(resolve(options.projectRootDir, ".nove", "skills", "genres"));
  }
  if (options?.customSkillsDir) {
    extraDirs.push(options.customSkillsDir);
  }
  return new GenreSkillRegistry({ extraDirs });
}
