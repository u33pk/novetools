import type { GenreBeatTemplate } from "../../domain/index.js";
import { GENERAL_ENSEMBLE_V1_TEMPLATE } from "./general-ensemble-v1.js";
import { ROMANCE_V1_TEMPLATE } from "./romance-v1.js";

const TEMPLATE_REGISTRY = new Map<string, GenreBeatTemplate>([
  [ROMANCE_V1_TEMPLATE.templateId, ROMANCE_V1_TEMPLATE],
  [GENERAL_ENSEMBLE_V1_TEMPLATE.templateId, GENERAL_ENSEMBLE_V1_TEMPLATE],
]);

export function inferTemplateIdFromSeed(seedInput?: string): string {
  const text = (seedInput ?? "").trim().toLowerCase();
  if (!text) return "romance_v1";
  const ensembleSignals =
    /(?:武侠|江湖|门派|网游|虚拟现实|全息|阴谋|决战|高手|技能|群像|修仙|玄幻|悬疑|推理|权谋|科幻|机甲|末世|战斗|副本|宗门|杀手)/;
  const romanceSignals =
    /(?:言情|甜宠|恋爱|暗恋|求婚|先婚后爱|破镜重圆|校园甜|追妻|心动|热恋)/;
  if (ensembleSignals.test(text) && !romanceSignals.test(text)) {
    return GENERAL_ENSEMBLE_V1_TEMPLATE.templateId;
  }
  if (ensembleSignals.test(text) && text.includes("阴谋")) {
    return GENERAL_ENSEMBLE_V1_TEMPLATE.templateId;
  }
  return ROMANCE_V1_TEMPLATE.templateId;
}

export function getGenreBeatTemplate(templateId?: string): GenreBeatTemplate {
  const key = templateId?.trim() || "romance_v1";
  return TEMPLATE_REGISTRY.get(key) ?? ROMANCE_V1_TEMPLATE;
}

export function listGenreBeatTemplates(): GenreBeatTemplate[] {
  return Array.from(TEMPLATE_REGISTRY.values());
}

export {
  GENERAL_ENSEMBLE_V1_FACET_SEEDS,
  GENERAL_ENSEMBLE_V1_TEMPLATE,
} from "./general-ensemble-v1.js";
export { ROMANCE_V1_FACET_SEEDS, ROMANCE_V1_TEMPLATE } from "./romance-v1.js";
