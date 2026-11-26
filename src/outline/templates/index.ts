import type { GenreBeatTemplate } from "../../domain/index.js";
import { ROMANCE_V1_TEMPLATE } from "./romance-v1.js";

const TEMPLATE_REGISTRY = new Map<string, GenreBeatTemplate>([
  [ROMANCE_V1_TEMPLATE.templateId, ROMANCE_V1_TEMPLATE],
]);

export function getGenreBeatTemplate(templateId?: string): GenreBeatTemplate {
  const key = templateId?.trim() || "romance_v1";
  return TEMPLATE_REGISTRY.get(key) ?? ROMANCE_V1_TEMPLATE;
}

export function listGenreBeatTemplates(): GenreBeatTemplate[] {
  return Array.from(TEMPLATE_REGISTRY.values());
}

export { ROMANCE_V1_FACET_SEEDS, ROMANCE_V1_TEMPLATE } from "./romance-v1.js";
