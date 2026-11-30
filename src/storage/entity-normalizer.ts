import type {
  CanonicalVitalStatus,
  EntityType,
  FacetDefinition,
  FactPredicate,
  UniversalPredicate,
} from "../domain/index.js";


export const SINGLE_VALUE_UNIVERSAL_PREDICATES = new Set<UniversalPredicate>([
  "exists_status",
  "located_at",
  "isolated_group",
  "personality_phase",
]);

export const CANONICAL_VITAL_STATUSES = new Set<CanonicalVitalStatus>([
  "alive",
  "injured",
  "incapacitated",
  "dead",
  "eliminated",
]);

/**
 * Strictly maps exists_status values into the 5 canonical enum values.
 * Rejects freeform prose sentences (returns undefined) so Verifier can enforce enum hygiene.
 */
export function normalizeCanonicalVitalStatus(
  raw: unknown,
): CanonicalVitalStatus | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().toLowerCase();
  if (!s || s.length > 24) return undefined;
  if (CANONICAL_VITAL_STATUSES.has(s as CanonicalVitalStatus)) {
    return s as CanonicalVitalStatus;
  }
  if (s === "deceased" || s === "killed" || s === "死亡" || s === "阵亡" || s === "已死") {
    return "dead";
  }
  if (s === "out" || s === "ejected" || s === "淘汰" || s === "出局" || s === "已出局" || s === "已淘汰") {
    return "eliminated";
  }
  if (s === "healthy" || s === "active" || s === "存活" || s === "正常") {
    return "alive";
  }
  if (s === "wounded" || s === "hurt" || s === "受伤" || s === "重伤" || s === "轻伤") {
    return "injured";
  }
  if (s === "unconscious" || s === "captured" || s === "sealed" || s === "昏迷" || s === "失能" || s === "被困") {
    return "incapacitated";
  }
  return undefined;
}

const VALID_ENTITY_TYPES = new Set<EntityType>([
  "character",
  "faction",
  "location",
  "artifact",
  "concept",
]);

export function inferCanonicalEntityType(
  id: string,
  canonicalName: string,
  rawType?: string,
): EntityType {
  const lowerId = (id ?? "").trim().toLowerCase();
  const name = (canonicalName ?? "").trim();
  const rt = (rawType ?? "").trim().toLowerCase();

  if (lowerId.startsWith("loc_") || lowerId.startsWith("stage_")) {
    return "location";
  }
  if (lowerId.startsWith("org_") || lowerId.startsWith("fac_")) {
    return "faction";
  }
  if (
    lowerId.startsWith("doc_") ||
    lowerId.startsWith("item_") ||
    lowerId.startsWith("art_")
  ) {
    return "artifact";
  }
  if (lowerId.startsWith("char_")) {
    return "character";
  }

  // Strictly genre-agnostic type normalization (no hardcoded genre keyword regexes)
  if (rt === "organization" || rt === "faction" || rt === "group" || rt === "guild") {
    return "faction";
  }
  if (
    rt === "document" ||
    rt === "item" ||
    rt === "artifact" ||
    rt === "prop" ||
    rt === "weapon"
  ) {
    return "artifact";
  }
  if (rt === "location" || rt === "place" || rt === "stage" || rt === "region") {
    return "location";
  }
  if (rt === "concept" || rt === "rule" || rt === "system") {
    return "concept";
  }
  if (VALID_ENTITY_TYPES.has(rt as EntityType)) {
    return rt as EntityType;
  }
  return "character";
}

export function isDisposablePaperArtifactName(
  id: string,
  _name: string,
): boolean {
  const lowerId = (id ?? "").toLowerCase();
  return lowerId.startsWith("tmp_") || lowerId.startsWith("disposable_");
}

export function normalizeCanonicalPredicate(
  rawPredicate: string,
  facetsByKey: Map<string, FacetDefinition>,
): FactPredicate {
  const trimmed = (rawPredicate ?? "").trim();
  if (!trimmed) return "exists_status";

  if (trimmed.startsWith("custom_facet:")) {
    return trimmed as FactPredicate;
  }
  if (facetsByKey.has(trimmed)) {
    return `custom_facet:${trimmed}`;
  }

  const lower = trimmed.toLowerCase();
  if (facetsByKey.has(lower)) {
    return `custom_facet:${lower}`;
  }

  if (
    lower === "holds_item" ||
    lower === "possesses" ||
    lower === "held_by" ||
    lower === "possessed_by" ||
    lower === "custody_status" ||
    lower === "transferred_to" ||
    lower === "signed_by" ||
    lower === "controls_or_holds"
  ) {
    return "controls_or_holds";
  }
  if (
    lower === "status" ||
    lower === "status_is" ||
    lower === "execution_status" ||
    lower === "exists_status"
  ) {
    return "exists_status";
  }
  if (lower === "located_at" || lower === "location") {
    return "located_at";
  }
  if (
    lower === "isolated_group" ||
    lower === "physical_isolation" ||
    lower === "sealed_group" ||
    lower === "separated_group"
  ) {
    return "isolated_group";
  }
  if (
    lower === "belongs_to" ||
    lower === "member_of" ||
    lower === "assigned_task"
  ) {
    return "belongs_to";
  }
  if (
    lower === "part_of" ||
    lower === "sub_unit_of" ||
    lower === "subsidiary_of" ||
    lower === "satellite_of" ||
    lower === "subordinate_to" ||
    lower === "nested_in" ||
    lower === "affiliated_with"
  ) {
    return "part_of";
  }
  if (lower === "relation" || lower === "relationship") {
    return "relation";
  }
  if (lower === "knows" || lower === "secret_known") {
    return "knows";
  }
  if (lower === "belief" || lower === "believes" || lower === "misconception" || lower === "suspected") {
    return "belief";
  }
  if (lower === "personality_phase" || lower === "personality") {
    return "personality_phase";
  }

  return "exists_status";
}
