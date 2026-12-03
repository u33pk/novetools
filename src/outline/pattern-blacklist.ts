import type { ChapterOutlineCard } from "../domain/index.js";

const GENERIC_CJK_STOPWORDS = new Set([
  "主角", "人物", "角色", "世界", "章节", "时间", "计划", "发现", "确认",
  "完成", "决定", "开始", "无法", "必须", "利用", "通过", "发生", "进入",
  "离开", "自己", "对方", "他们", "我们", "一个", "没有", "之后", "之前",
  "现场", "当前", "已经", "成为", "因为", "但是", "所以", "如果", "同时",
  "继续", "准备", "最终", "导致", "迫使", "试图", "背后", "真相", "线索",
  "势力", "冲突", "反派", "合作", "交易", "关系", "秘密", "危机", "行动",
  "撤离", "入界", "出界", "回港", "港口", "码头", "世界观", "外层", "内层",
  "本土", "核心", "目标", "代价", "条件", "方式", "手段", "过程", "结果",
  "消息", "情报", "证据", "身份", "位置", "状态", "变化", "首次", "再次",
  "最后", "第一", "第二", "第三", "一次", "两次", "三次", "所有", "部分",
  "其中", "以及", "并且", "或者", "为了", "针对", "关于", "作为", "进行",
  "产生", "造成", "引发", "暴露", "揭露", "控制", "阻止", "保护", "拿到",
  "失去", "获得", "交出", "留下", "带着", "回到", "前往", "面对", "陷入",
  "被迫", "主动", "暗中", "公开", "彻底", "正式", "重新", "直接", "突然",
]);

/**
 * Pure data-driven extractor: finds recurring 2~4 char CJK mechanic/carrier terms
 * appearing across many chapters of a completed volume (zero hardcoded genre wordlists).
 */
export function extractVolumeMechanicTerms(
  cards: ChapterOutlineCard[],
  options?: {
    excludeNames?: Iterable<string>;
    maxTerms?: number;
    minChapterFrequency?: number;
  },
): string[] {
  if (!cards.length) return [];
  const maxTerms = options?.maxTerms ?? 5;
  const minFreq =
    options?.minChapterFrequency ?? Math.max(3, Math.floor(cards.length * 0.14));
  const excluded = new Set<string>(
    Array.from(options?.excludeNames ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length >= 2),
  );

  // Count how many distinct chapters each 2~3 CJK char gram appears in
  const docFreq = new Map<string, number>();
  for (const card of cards) {
    const text = [
      card.workingTitle,
      card.summary,
      ...(card.plannedDeltas ?? []).map(
        (d) => `${d.costOrTrigger ?? ""} ${d.toState ?? ""}`,
      ),
    ].join(" ");
    const seenInChapter = new Set<string>();
    const runs = text.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
    for (const run of runs) {
      for (const len of [2, 3]) {
        if (run.length < len) continue;
        for (let i = 0; i <= run.length - len; i++) {
          const gram = run.slice(i, i + len);
          if (GENERIC_CJK_STOPWORDS.has(gram)) continue;
          if (/^[的一是在不了有人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严]/.test(gram) && len === 2 && (gram.startsWith("的") || gram.endsWith("的") || gram.startsWith("了") || gram.endsWith("了") || gram.startsWith("在") || gram.endsWith("中") || gram.endsWith("上") || gram.endsWith("下") || gram.endsWith("后") || gram.endsWith("前") || gram.endsWith("里") || gram.startsWith("把") || gram.startsWith("被") || gram.startsWith("用") || gram.startsWith("与") || gram.startsWith("将") || gram.startsWith("对") || gram.startsWith("向") || gram.startsWith("从") || gram.startsWith("以") || gram.endsWith("着") || gram.endsWith("过"))) {
            continue;
          }
          if (
            Array.from(excluded).some(
              (name) => name.includes(gram) || gram.includes(name),
            )
          ) {
            continue;
          }
          seenInChapter.add(gram);
        }
      }
    }
    for (const g of seenInChapter) {
      docFreq.set(g, (docFreq.get(g) ?? 0) + 1);
    }
  }

  const ranked = Array.from(docFreq.entries())
    .filter(([, count]) => count >= minFreq)
    .sort((a, b) => {
      // Prefer slightly higher frequency, breaking ties in favor of 3-char specific terms
      const scoreA = a[1] * (a[0].length === 3 ? 1.15 : 1);
      const scoreB = b[1] * (b[0].length === 3 ? 1.15 : 1);
      return scoreB - scoreA;
    });

  const picked: string[] = [];
  for (const [term] of ranked) {
    // Skip redundant substrings/superstrings of already picked terms
    if (picked.some((p) => p.includes(term) || term.includes(p))) {
      continue;
    }
    picked.push(term);
    if (picked.length >= maxTerms) break;
  }
  return picked;
}

export interface VolumePatternOverlapResult {
  passed: boolean;
  overlappedTerms: string[];
  overlappedWithVolume?: number;
  detail: string;
}

/**
 * Evaluates a newly proposed volume against open-ended previous volume blacklists
 * (no fixed genre enums; purely checks whether the new volume recycles the previous
 * volume's high-frequency core mechanic terms or lacks an explicit differentiationNote).
 */
export function evaluateVolumePatternOverlap(input: {
  proposedText: string;
  differentiationNote?: string;
  previousVolumes: Array<{
    volumeNumber: number;
    coreResolutionPattern?: string;
    highFreqMechanicTerms?: string[];
    climaxMechanism?: string;
    conflictEngine?: string;
  }>;
  allowedBookwideTerms?: Iterable<string>;
}): VolumePatternOverlapResult {
  const prevList = input.previousVolumes.filter(
    (v) => (v.highFreqMechanicTerms?.length ?? 0) > 0,
  );
  if (prevList.length === 0) {
    return { passed: true, overlappedTerms: [], detail: "无历史卷手段黑名单约束" };
  }

  const allowed = new Set(
    Array.from(input.allowedBookwideTerms ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length >= 2),
  );
  const text = input.proposedText ?? "";

  // Check immediately preceding volume strictly (>= 2 overlapped terms = reskin alert)
  const latestPrev = prevList[prevList.length - 1]!;
  const latestTerms = (latestPrev.highFreqMechanicTerms ?? []).filter(
    (t) => t.length >= 2 && !allowed.has(t),
  );
  const hitsLatest = latestTerms.filter((t) => text.includes(t));

  if (hitsLatest.length >= 2) {
    return {
      passed: false,
      overlappedTerms: hitsLatest,
      overlappedWithVolume: latestPrev.volumeNumber,
      detail: `新卷主矛盾与第 ${latestPrev.volumeNumber} 卷高频核心手段词高度重合（命中 ${hitsLatest.length} 项：[${hitsLatest.join("、")}]，上卷破局模式：“${latestPrev.coreResolutionPattern ?? latestPrev.conflictEngine ?? ""}”），请彻底更换破局维度与核心手段，严禁换地图复读同一套路！`,
    };
  }

  // Also require non-empty differentiationNote when previous volumes exist
  if (!input.differentiationNote?.trim()) {
    return {
      passed: false,
      overlappedTerms: hitsLatest,
      overlappedWithVolume: latestPrev.volumeNumber,
      detail: `跨卷立项缺少 archetypePlan.differentiationNote：必须明确说明本卷如何避开第 ${latestPrev.volumeNumber} 卷已用破局手段并引入全新博弈维度`,
    };
  }

  return {
    passed: true,
    overlappedTerms: hitsLatest,
    detail: `与第 ${latestPrev.volumeNumber} 卷核心手段区分度校验通过（命中 ${hitsLatest.length} 项）`,
  };
}
