export type GenreSkillScope = "structure" | "flavor";

export type GenreSkillPhase = "genesis" | "planning" | "writing" | "audit";

export interface GenreSkillMetadata {
  id: string;
  name: string;
  scope: GenreSkillScope;
  summary: string;
  triggers: string[];
  compatibleTemplates: string[];
  maxSliceTokens: number;
  sourcePath: string;
}

export interface GenreSkillDefinition extends GenreSkillMetadata {
  slices: Record<GenreSkillPhase, string>;
}

export interface CompiledSkillGuidance {
  phase: GenreSkillPhase;
  appliedSkillIds: string[];
  tokenEstimate: number;
  text: string;
}
