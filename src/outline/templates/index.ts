import type { GenreBeatTemplate } from "../../domain/index.js";
import { DIALECTIC_ARENA_V1_TEMPLATE } from "./dialectic-arena-v1.js";
import { GENERAL_ENSEMBLE_V1_TEMPLATE } from "./general-ensemble-v1.js";
import { ROMANCE_V1_TEMPLATE } from "./romance-v1.js";
import { SOLO_PROGRESSION_V1_TEMPLATE } from "./solo-progression-v1.js";

const TEMPLATE_REGISTRY = new Map<string, GenreBeatTemplate>([
  [ROMANCE_V1_TEMPLATE.templateId, ROMANCE_V1_TEMPLATE],
  [SOLO_PROGRESSION_V1_TEMPLATE.templateId, SOLO_PROGRESSION_V1_TEMPLATE],
  [GENERAL_ENSEMBLE_V1_TEMPLATE.templateId, GENERAL_ENSEMBLE_V1_TEMPLATE],
  [DIALECTIC_ARENA_V1_TEMPLATE.templateId, DIALECTIC_ARENA_V1_TEMPLATE],
]);

export function getGenreBeatTemplate(templateId?: string): GenreBeatTemplate {
  const key = templateId?.trim();
  if (!key) {
    throw new Error("缺少题材节拍包 ID：请由作者显式选择或通过 System One 分诊确认。");
  }
  const template = TEMPLATE_REGISTRY.get(key);
  if (!template) {
    throw new Error(`未知题材节拍包 "${key}"，禁止静默回退到其他模板。`);
  }
  return template;
}

export function listGenreBeatTemplates(): GenreBeatTemplate[] {
  return Array.from(TEMPLATE_REGISTRY.values());
}

export { SOLO_PROGRESSION_V1_TEMPLATE } from "./solo-progression-v1.js";
export {
  DIALECTIC_ARENA_V1_FACET_SEEDS,
  DIALECTIC_ARENA_V1_TEMPLATE,
} from "./dialectic-arena-v1.js";
export {
  GENERAL_ENSEMBLE_V1_FACET_SEEDS,
  GENERAL_ENSEMBLE_V1_TEMPLATE,
} from "./general-ensemble-v1.js";
export { ROMANCE_V1_FACET_SEEDS, ROMANCE_V1_TEMPLATE } from "./romance-v1.js";
