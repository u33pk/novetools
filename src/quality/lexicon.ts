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

  // 现代职场/冷感装腔式 AI 拟态高频词（De-AI 2.0）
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
  "声线低沉",
  "波澜不惊",
  "无懈可击的弧度",
  "恰到好处的疏离",
];

export interface PatternRule {
  name: string;
  category:
    | "cliche"
    | "pathological_number"
    | "preachy_narrator"
    | "repetitive_syntax";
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
    regex: /(?:这注定|这无疑|这一刻，命运)[^\n。！？]{4,30}(?:。|！)/g,
    severity: "major",
    diagnostic: "句末突兀拔高或命运自白，带有典型的机器说明文腔调",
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
