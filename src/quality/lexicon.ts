/**
 * Lexicon of known AI cliches, syntactic patterns, and pathological precision tells.
 * Used by the deterministic pure-code style scanner.
 */

export const UNIVERSAL_AI_CLICHES = [
  // 经典动作与情态套话
  "嘴角微扬",
  "嘴角勾起一抹",
  "嘴角浮起一丝",
  "倒吸一口凉气",
  "恐怖如斯",
  "眼中闪过一丝",
  "眼底闪过一丝",
  "空气仿佛凝固",
  "瞳孔骤缩",
  "瞳孔微缩",
  "冷笑一声",
  "不可思议",
  "深吸一口气",
  "缓缓吐出一口浊气",
  "赫然",
  "猛然间",
  "刹那间",
  "下一刻",
  "不由得",
  "情不自禁",
  "宛如实质",
  "仿佛要将",
  "整个人都不好了",
  "周遭的空气",
  "神色一凛",
  "眉宇间透露出",
  "不容置疑",
  "显露无疑",
  "无形的气场",
  "心中暗自思忖",
  "在这一刹那",
  "寒毛倒竖",
  "脊背发凉",
  "面面相觑",
  "如遭雷击",

  // 叙述拔高与作者说教式总结
  "在这一刻",
  "殊不知",
  "这注定是一场",
  "然而他并不知道",
  "然而她并不知道",
  "没有人知道",
  "没有人能想到",
  "不得不承认",
  "毫无疑问",
  "悄然拉开序幕",
  "悄然发生着改变",
  "拉开帷幕",
  "盛大开场",
  "大步启程",

  // 现代职场/冷感装腔式 & 言情高频 AI 拟态词（De-AI 2.1）
  "下意识",
  "仿佛",
  "微不可察",
  "微不可察地",
  "微不可见地",
  "居高临下地看",
  "没有一丝温度",
  "没有半分温度",
  "公事公办的口吻",
  "骨节分明的手指",
  "指节泛白",
  "下颌线紧绷",
  "下颌线微微收紧",
  "喉结微微滚动",
  "喉结剧烈地滚了滚",
  "喉结滚了滚",
  "声线低沉",
  "波澜不惊",
  "无懈可击的弧度",
  "恰到好处的疏离",

  // 次级 AI 代偿口癖（v4：替换旧词后高频冒出的变体）
  "骨节泛白",
  "骨节发白",
  "骨节泛青",
  "骨节惨白",
  "不由分说",
  "喉头微动",
  "指尖微颤",
  "眼尾泛红",
  "眸色深沉",
];

/**
 * Words that are acceptable once or twice per chapter, but become an AI tell when spammed.
 */
export const FREQUENCY_CAPPED_CLICHES: Array<{
  phrase: string;
  maxPerChapter: number;
}> = [
  { phrase: "整个人", maxPerChapter: 2 },
  { phrase: "一瞬间", maxPerChapter: 2 },
  { phrase: "下唇", maxPerChapter: 2 },
  { phrase: "硬生生", maxPerChapter: 1 },
  { phrase: "沉甸甸", maxPerChapter: 1 },
];

/**
 * Over-used intensifiers ("用力过猛" degree adverbs).
 */
export const INTENSIFIER_WORDS = [
  "极为",
  "极其",
  "格外",
  "无比",
  "分外",
  "近乎",
  "彻彻底底",
  "异常地",
];

/**
 * Melodramatic high-intensity verbs/adverbs that turn mundane scenes into thriller clichés.
 */
export const MELODRAMA_VERBS = [
  "骤然",
  "猝然",
  "猛地",
  "死死",
  "重重",
  "狠狠",
  "轰然",
  "蓦地",
  "猛然",
];

/**
 * Hard meta-text leak patterns that must NEVER enter committed canon prose.
 */
export const META_LEAK_RULES: Array<{
  name: string;
  regex: RegExp;
  diagnostic: string;
}> = [
  {
    name: "volume_or_book_end_meta",
    regex: /(?:^|\n)\s*(?:第[零一二三四五六七八九十百千\d]+(?:卷|部|篇|幕)(?:完|终|结束)|本(?:卷|书|章)(?:完|终)|全书(?:完|终)|正文(?:完|终)|(?:卷|书|章)终|【(?:本卷终|全书完|本章完|未完待续)】|（(?:本卷终|全书完|完)）)[。！!.\s]*(?:\n|$)/g,
    diagnostic: "正文泄露AI章节/卷末元标记（本卷终/第一卷终/第X卷完），严禁出现在小说正文中",
  },
  {
    name: "assistant_task_prompt_meta",
    regex: /(?:本次闭环|任务完成|请继续指引|请指示|如需继续|需要我继续|以上为第\d+章|以下为自然落笔|（注：正文|【注：正文|字数统计[:：])/g,
    diagnostic: "正文泄露AI助手交互元话术或自我注释，必须彻底切除",
  },
];

export interface MetaLeakHit {
  start: number;
  end: number;
  text: string;
  ruleName: string;
  diagnostic: string;
}

export function detectMetaLeaks(prose: string): MetaLeakHit[] {
  const hits: MetaLeakHit[] = [];
  for (const rule of META_LEAK_RULES) {
    const regex = new RegExp(rule.regex.source, rule.regex.flags);
    let m: RegExpExecArray | null;
    while ((m = regex.exec(prose)) !== null) {
      hits.push({
        start: m.index,
        end: m.index + m[0].length,
        text: m[0].trim(),
        ruleName: rule.name,
        diagnostic: rule.diagnostic,
      });
    }
  }
  return hits;
}

export interface PatternRule {
  name: string;
  category:
    | "cliche"
    | "pathological_number"
    | "decorative_number"
    | "exposition_dump"
    | "preachy_narrator"
    | "repetitive_syntax"
    | "modifier_overload";
  regex: RegExp;
  severity: "blocker" | "major" | "minor";
  diagnostic: string;
}

export const SYNTACTIC_PATTERN_RULES: PatternRule[] = [
  {
    name: "not_a_but_b",
    category: "repetitive_syntax",
    regex: /不是[^\n，。！？]{2,25}，而是[^\n，。！？]{2,25}/g,
    severity: "major",
    diagnostic: "滥用'不是A，而是B'转折自嗨句式，显得说教且书卷气过重",
  },
  {
    name: "preachy_narrator_knows",
    category: "preachy_narrator",
    regex: /(?:他|她|众人)(?:深深地)?(?:明白|知道|清楚|意识到|深知)，[^\n。！？]{4,40}/g,
    severity: "major",
    diagnostic: "叙述者直接跳出交代心理结论，缺乏动作与潜台词展现（Tell 而非 Show）",
  },
  {
    name: "cliche_accompanying_adverbial",
    category: "cliche",
    regex: /(?:伴随着|随着)(?:一声|一阵|一股)[^\n，。！？]{2,15}，/g,
    severity: "minor",
    diagnostic: "使用模式化伴随状语（伴随着/随着一声...）",
  },
  {
    name: "elevated_sentence_ending",
    category: "preachy_narrator",
    regex: /(?:这注定|这无疑|这一刻，命运|在这一刻[^\n。！？]{0,20}(?:拉开|盛大|帷幕|启程))[^\n。！？]{0,35}(?:。|！)/g,
    severity: "major",
    diagnostic: "句末突兀拔高或命运自白，带有典型的机器说明文或强行升华腔调",
  },
  {
    name: "melodrama_body_tic",
    category: "cliche",
    regex: /(?:喉结[^\n。！？]{0,8}滚|下颌线[^\n。！？]{0,8}(?:紧绷|收紧)|指节[^\n。！？]{0,6}泛白|骨节[^\n。！？]{0,6}(?:泛白|发白|泛青|惨白))/g,
    severity: "major",
    diagnostic: "高频言情机械生理反应套话（喉结滚动/下颌线/指节或骨节泛白），请改用具体动作或语言交锋",
  },
  {
    name: "contradictory_modifier_stack",
    category: "modifier_overload",
    regex: /(?:隐约[^\n，。！？]{0,8}(?:极为显眼|格外醒目|十分清晰)|突兀而(?:极|格外)?自然地)/g,
    severity: "major",
    diagnostic: "多重修饰语堆叠导致语义打架（如'隐约...极为显眼'或'突兀而极自然'），请做减法只保留一个准确修饰",
  },
  {
    name: "symmetric_dash_wrapup",
    category: "repetitive_syntax",
    regex: /——[^\n。！？]{8,35}(?:。|！)\s*$/gm,
    severity: "minor",
    diagnostic: "段尾破折号总结式解说句，易产生 AI 腔对称感",
  },
];

/**
 * Anti-comfort-zone AI prose skeleton rules (v7.6):
 * Catches deformed physiological cliches, negative parallelisms, cheap mechanical similes,
 * and cinematic single-line/triad staccato poses that resurface in sci-fi/wuxia comfort zones.
 */
export const AI_COMFORT_ZONE_RULES: PatternRule[] = [
  {
    name: "deformed_body_cliche_skeleton",
    category: "cliche",
    regex: /(?:倒吸.{0,5}凉气|瞳孔.{0,5}缩|下颌.{0,6}(?:紧绷|绷紧|绷得发紧|收紧)|指节.{0,8}(?:泛白|发白|惨白)|骨节.{0,8}(?:泛白|发白|惨白)|寒意.{0,8}(?:脊椎|脊背|后背)|空气.{0,6}(?:骤冷|凝固|死寂))/g,
    severity: "major",
    diagnostic: "变形 AI 生理/氛围套话骨架（即便加了修饰词依然是典型 AI 腔），请换为具体可感的动作或对白",
  },
  {
    name: "negative_parallelism_skeleton",
    category: "repetitive_syntax",
    regex: /(?:不是[^\n，。！？]{2,20}，也不是[^\n，。！？]{2,20}|既无[^\n，。！？]{2,16}，也无[^\n，。！？]{2,16}|既不是[^\n，。！？]{2,18}，也不是[^\n，。！？]{2,18}|没有[^\n，。！？]{2,14}，没有[^\n，。！？]{2,14}，只有[^\n，。！？]{2,18})/g,
    severity: "major",
    diagnostic: "高频 AI 否定排比句式（不是A也不是B / 既无A也无B），请改用直接具体的肯定白描",
  },
  {
    name: "cheap_mechanical_simile",
    category: "cliche",
    regex: /(?:犹如|宛如|仿佛|如同|像)(?:一门|一记|一把|一柄|一只|一根)?(?:重炮|重锤|手术刀|砂纸|铁锤|利刃|毒蛇|冰刃|巨锤|炸雷)/g,
    severity: "minor",
    diagnostic: "廉价高频机械明喻（如重炮/重锤/手术刀/砂纸），请删去比喻直接写动作后果与物理质感",
  },
  {
    name: "cinematic_triad_or_silence_pose",
    category: "repetitive_syntax",
    regex: /(?:(?:^|\n)\s*(?:全场死寂|死一般的寂静|空气彻底凝固|寂静如铁|万籁俱寂)[。！]?\s*(?=\n|$)|[\u4e00-\u9fa5]{2,4}、[\u4e00-\u9fa5]{2,4}、[\u4e00-\u9fa5]{2,4}[。！]\s*(?=\n|$))/g,
    severity: "major",
    diagnostic: "装腔大片单句死寂或三词并列顿号收尾（如‘纯黑、粘稠、冷寂。’/‘全场死寂。’），请改为具体细节动作",
  },
];

/**
 * Pathological numerical precision regexes
 * Flags instances where mundane physical actions use clinical measuring tape numbers
 * e.g. "四点十七分", "四十二步", "一百一十二厘米", "三厘米的距离"
 */
export const PATHOLOGICAL_PRECISION_RULES: PatternRule[] = [
  {
    name: "exact_centimeters",
    category: "pathological_number",
    regex: /(?:[\d]+|[一二三四五六七八九十百]+)(?:厘米|公分|毫米)/g,
    severity: "major",
    diagnostic: "叙事中出现毫米/厘米级机械精确测量，破坏小说体感与自然叙事沉浸感",
  },
  {
    name: "exact_step_counting",
    category: "pathological_number",
    regex: /(?:走|踱|退|跨)了?(?:[\d]+|[一二三四五六七八九十]+)步/g,
    severity: "minor",
    diagnostic: "机械性数步子叙事（如'走了四十二步'），属于AI刻意制造伪细节的典型痕迹",
  },
  {
    name: "exact_time_stamps",
    category: "pathological_number",
    regex: /(?:凌晨|下午|清晨|傍晚|深夜)?(?:[零一二三四五六七八九十\d]+点[零一二三四五六七八九十\d]+分)/g,
    severity: "minor",
    diagnostic: "非必要精准到分钟的钟点报时，带有公文或实验报告腔调",
  },
];

/**
 * Decorative engineering numbers (P1 ReaderLoadBudget):
 * Distinguishes operative numbers (remaining knives, countdown before shield breaks)
 * from decorative precision (exact geometric angles, decimal-second skill windups, ruler fractions).
 */
export const DECORATIVE_NUMBER_RULES: PatternRule[] = [
  {
    name: "decorative_angle_precision",
    category: "decorative_number",
    regex: /(?:(?:下倾|倾斜|偏角|斜向|斜角|仰角|俯刺)[约莫整整]?(?:[一二三四五六七八九十\d]{1,3}度)|(?:[一二三四五六七八九十\d]{1,3}度)的?(?:倾角|斜角|下倾|偏角|仰角|俯刺|斜孔))/g,
    severity: "major",
    diagnostic: "装饰性几何角度数字（如'三十度倾角/下倾四十五度'），属于后台策划参数而非自然体感，请改用肉眼可见的方位/力道白描",
  },
  {
    name: "decorative_decimal_seconds",
    category: "decorative_number",
    regex: /(?:[零一二三四五六七八九\d]+点[零一二三四五六七八九\d]+秒|[\d]+\.[\d]+秒|两秒沉默判定|极短前摇|时间窗口|硬直判定)/g,
    severity: "major",
    diagnostic: "游戏拆帧/秒表量化腔（如'零点一五秒前摇/一点二秒'），破坏文学沉浸感，请改为呼吸、衣角、剑势微顿等体感表达",
  },
  {
    name: "decorative_ruler_fractions",
    category: "decorative_number",
    regex: /(?:[一二三四五六七八九十\d]+丈[一二三四五六七八九十\d]+尺|[一二三四五六七八九十\d]+尺[一二三四五六七八九十\d]+寸|[一二三四五六七八九十\d]+寸[一二三四五六七八九十\d]+分)/g,
    severity: "minor",
    diagnostic: "过度精细的尺丈寸分测量数字（如'两尺七寸/三寸七分'），请简化为大致体感距离",
  },
];

export interface ExpositionDumpHit {
  start: number;
  end: number;
  text: string;
  diagnostic: string;
}

// Strictly genre-agnostic explicit logic-lecture connectors (deep semantic exposition detection is handled by System One DecisionProvider)
const EXPOSITION_LOGIC_MARKERS_RE =
  /(?:因为|所以|因此|可见|由此可见|恰恰说明|足以证明|逻辑上|换言之|也就是说|本质上)/g;

/**
 * Pure-code deterministic baseline detector for paragraphs densely packed with explicit
 * lecture connectors. Complex semantic exposition / jargon / medium drift is handled by
 * `TypedDecisionProvider.scanProseParagraphsSemantically`.
 */
export function detectExpositionDumps(prose: string): ExpositionDumpHit[] {
  const hits: ExpositionDumpHit[] = [];
  const paragraphs = prose.split(/\n+/);
  let cursor = 0;

  for (const para of paragraphs) {
    const start = prose.indexOf(para, cursor);
    if (start === -1) continue;
    cursor = start + para.length;
    const trimmed = para.trim();
    if (trimmed.length < 70) continue;

    const matches = trimmed.match(EXPOSITION_LOGIC_MARKERS_RE);
    const markerCount = matches ? matches.length : 0;

    if (markerCount >= 3) {
      hits.push({
        start,
        end: start + para.length,
        text: trimmed,
        diagnostic:
          "段落密集堆砌因果解说连接词，存在替作者讲道理/复盘的倾向，请执行 exposition_to_subtext 手术：拆成短对白、停顿与具体动作留白",
      });
    }
  }
  return hits;
}
