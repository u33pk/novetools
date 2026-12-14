# 06. 文学性与去 AI 味工程规范（Prose Quality & Anti-AI Tone）

## 1. 核心问题定位：为什么大模型写网文“AI味”浓郁

在超长篇（1000 章+）自动化小说创作中，模型产出的“AI味”并非单纯由 Prompt 中的某一两句口癖引起，而是由底层对齐机制、训练数据统计分布与多步骤 Agent 输入结构共同导致的系统性失真：

1. **机械提纲汇报（Outline Reporting）**：
   - 传统架构直接把结构化机器 JSON（实体 ID、Facet 属性、伏笔指示 `mustPlant`）注入写手窗口。
   - 写手 Agent 潜意识将正文当成“验收测试用例”，每个场景平均用力，强行在正文中逐项点卯，造成行文僵硬、毫无详略。
2. **病态精确量化（Pathological Precision）**：
   - RLHF 对齐后的模型倾向于用过分精确的数字营造“细节感”（例如：“凌晨四点十七分”、“逆时针走四十二步”、“结距三厘米”、“距脚跟一百一十二厘米”）。
   - 真人作家极少使用此类非感知性量化，而是通过体感、光影、环境参照物来传递空间与时间。
3. **句式与词汇分布严重趋同（Low Syntactic & Lexical Entropy）**：
   - 词汇层：高频滥用“仿佛”、“一丝”、“不禁”、“深吸一口气”、“赫然”、“瞳孔骤缩”等低信息密度套话。
   - 句式层：频繁使用“不是……而是……”转折自嗨句、单句独立成段碎行、机械三连排比。
   - 视角层：严重缺乏潜台词，习惯通过“他知道……”、“她明白……”进行作者越位式的上帝视角说教。
4. **近期上下文自反馈强化（Self-Reinforcing Echo Chamber）**：
   - 若直接将前几章 AI 生成的原文作为“对齐文风”的上下文注入，写手会一章章复读并放大自身的口癖与句式，导致越往后写风格越单调。

---

## 2. 治理哲学：工程化治理的四条铁律

1. **不靠 Prompt 盲目说“减少AI味”**：
   - 在提示词中堆砌海量禁用词（如“严禁使用仿佛、严禁使用一丝”）会引发**注意力逆向激发**（“白熊效应”），反而导致模型注意力过度分散、行文僵化。
   - 负向规则越长，模型越倾向于写出平庸中立的合规废话。
2. **测量优先于干预（Telemetry-Driven Editing）**：
   - 必须通过**纯代码、零 LLM 成本的确定性统计与正则扫描**，精准计算词汇口癖率、句长离散度、单句成段率与数字密度。
   - 定位具体的病灶字符区间（`OffendingSpan`），让修改有据可循。
3. **局部手术刀修文（Surgical Span Editing），严禁整章重写**：
   - 整章重写不仅昂贵，而且会重新引入新的 AI 口癖，并极易改坏前文定稿的实体与事实。
   - 新增 `styleEditor` 角色，严格限定只对被度量器抓出的病灶句子输出局部替换补丁，由宿主纯代码原子替换。
4. **用 2015 年前真人名作样文提供节奏对齐，阻断 AI 自循环**：
   - 引入 2015 年前经典文学片段（言情、穿越、武侠）建立样文库，按场景特征动态检索注入，供写手体会“人类呼吸感”与“张力留白”。
   - 前章原文参考严格截短至 600~800 字尾部片段，阻断风格近亲繁殖。

---

## 3. 纯代码风格度量体系（`src/quality/`）

### 3.1 核心指标与打分函数

每章初稿必须通过 `ProseQualityReport` 评估，综合 `aiToneScore`（0 ~ 100，越低越好，目标 `<= 25`）：

| 维度 | 指标项 | 理想真人区间 | AI典型异常值 | 权重 |
| :--- | :--- | :--- | :--- | :--- |
| **词汇口癖** | `clichePerThousandWords` (每千字AI套话数) | `< 1.5` | `> 4.0`（含“下意识/微不可察/喉结滚动/仿佛/在这一刻拉开帷幕”） | 30% |
| **病态精确与装饰数字** | `pathologicalNumberCount` + `decorativeNumberPerThousandWords` | 保留影响决策的数字（剩几把刀/倒计时）；装饰型角度、小数秒前摇 `<= 0.5/千字` | 频繁出现“三十度下倾 / 四十五度 / 零点一五秒前摇 / 零点八秒窗口” | 15% |
| **语法句式与解说腔** | `bannedPatternHits` + `expositionChainCount` | 转折自嗨/说教句 `0~1`，每场戏显式推理链 `<= 1` | 角色用大段“因为-所以-可见”或现代商战/物理分析腔替作者复盘 | 20% |
| **对白密度** | `dialogueRatio` (引号内对白字数占比) | `>= 25%`（言情/日常参考 `StyleDNA`） | `< 18%`（退化为旁白心理堆砌） | 15% |
| **句长与段式** | `sentenceLengthStdDev` + `singleSentenceParagraphRatio` | 标准差 `> 10.0`、单句段 `10% ~ 35%` | 标准差 `< 7.0` 或单句段 `> 48%`（严重碎行） | 20% |

> **开篇/结尾同质化硬拦截**：严禁写手备忘录每章在顶部垫付静态感官词条诱发“风景起手”，并禁止普通连续叙事章在章末使用升华感叹式伪钩子；`ContextCompiler` 严格按导演分镜的 `openingMode` 与 `endingMode` 渲染任务单。

### 3.2 病灶句子定位协议（`OffendingSpan`）
纯代码扫描器（`ProseStyleScanner`）与 System One 语义闸门（`SystemOneDecisionProvider.scanProseParagraphsSemantically`）统一产出标准 `OffendingSpan`（物理偏移 + 病灶类别 + 严重度 + 手术指令）：
- **实体名绝对免疫保护（`protectedEntityNames`）**：`ProseStyleScanner` 在执行 `customCliches` 与 `cooledMotifs` 扫描前，必须剔除任何与已知实体名、别名、阵营名、地点名重合的词条，彻底杜绝把角色名当套话导致 `StyleEditor` 空转的事故。
- **反 AI 舒适区四件套骨架检测**：除精确套话词表外，新增变体生理反应骨架正则（如 `倒吸.{0,4}凉气`、`瞳孔.{0,4}缩`、`下颌.{0,5}(?:绷|收紧)`、`指节.{0,8}发白`）、否定排比骨架（`不是……也不是……` / `既无……也无……`）、高密度廉价机械明喻（`如重炮/如重锤/像砂纸磨铁板`）以及单句独段装逼大片腔与三词并列（`纯黑、粘稠、冷寂。` / `全场死寂。`）。
- **`custom_facet` 感官标签冷却与损毁道具过滤**：`memo-renderer.ts` 渲染角色 `custom_facet:*` 时，对 `sensoryQuirks / speciesTraits / quirks / mannerisms` 等感官癖好键同样执行按章冷却（非冷却开放章隐藏具体癖好细节，避免发条咔哒/冰蓝散热贴片跨 20 章机械打卡）；同时对照当前 `temporal_facts` 中的损毁/失去状态过滤已毁道具，杜绝损毁物件在后续章节凭空复生。

```ts
export interface OffendingSpan {
  start: number;
  end: number;
  originalText: string;
  category:
    | "cliche"
    | "pathological_number"
    | "decorative_number"
    | "exposition_dump"
    | "jargon_overload"
    | "medium_drift"
    | "preachy_narrator"
    | "repetitive_syntax"
    | "low_dialogue"
    | "structural_pacing"
    | "modifier_overload"
    | "intensifier_overload"
    | "meta_leak"
    | "word_count_overflow";
  severity: "blocker" | "major" | "minor";
  diagnostic: string;
}
```

---

## 4. 写手输入解耦：从机器 JSON 到作家场景备忘

`ContextCompiler` 严禁将 `ChapterBrief` 以 `JSON.stringify` 呈现给写手，必须转换为《本章叙事场景备忘录》：

1. **去机器标签化**：将 `char_shenye` 替换为“沈夜”，剥离所有 uuid 与数据表键名。
2. **场景详略字数锚定**：
   - 本章设定 2500 字（标准区间 2200 ~ 2800 字）。
   - 明确标注场景篇幅分配：“【第一幕：码头验尸（核心戏，预计 1300 字，重点展现言语试探与肢体微反应）】”、“【第二幕：当铺后堂（过渡戏，预计 700 字）】”、“【第三幕：深夜来客（收尾悬念，预计 500 字）】”。
3. **注入人物动机三要素（Subtext & Epistemic Tension）**：
   - **即时意图（Immediate Goal）**：角色此刻在场上表面想达到什么。
   - **认知盲区/误判（Blindspot）**：角色误以为对方不知道什么，或者误判了什么环境信息。
   - **未说出口的潜台词（Unspoken Subtext）**：对话背后隐藏的真正试探，避免“有话直说”式的信息汇报。
4. **经典样文按需指针探索（Pointers, Not Payloads）**：
   - 不再整段硬灌样文进写手提示词，而是由 `exemplar-bank.ts` 根据本章 `primaryExperienceGoal`（含 `aftershock / farewell / bond / action / dialogue`）与情绪强度推荐 1~2 条**样文文件路径与行号范围指针**，由写手按需调用 `explore_classic_samples` 工具阅读体会节奏，严禁抄袭。

---

## 5. 混合文风渲染与局部修文状态机（`RENDERING_STYLE`、`STYLE_SCANNING` & `STYLE_EDITING`）

在单章有限状态机中无缝接入，保持单写者与 ACID 事务铁律（关于本地 14B LoRA 多路种子 + 受限整合器 + L0/JEV/原子事实三闸门的完整设计见 [`docs/19-hybrid-style-renderer-pipeline.md`](19-hybrid-style-renderer-pipeline.md)）：

```text
[DRAFTING] (写手对着分镜备忘“看图拍戏”生成初稿)
   │
   ├── (若 styleRenderer.mode !== "off") ──► [RENDERING_STYLE]
   │        (白描分段 → 14B 多路语感种子 → 受限整合器 → L0 / JEV / 原子事实三闸门 → 机械拼接)
   │                                              │
   ▼◄─────────────────────────────────────────────┘
[STYLE_SCANNING] (纯代码 ProseStyleScanner + System One `jev-1.14` 段落语义闸门)
   ├── 普通稿无 blocker/major && aiToneScore <= 15 ───────────────────────┐
   ├── 已过 RENDERING_STYLE 成品：无 blocker && aiToneScore <= 32（防误砍字）┤ (合格)
   │                                                                      │
   ├── 命中修文阈值 && offendingSpans.length > 0 && rounds < 2            │
   │        │                                                             │
   │        ▼                                                             │
   │  [STYLE_EDITING] (styleEditor 输出完整子句局部替换补丁 JSON)            │
   │        │                                                             │
   │        ├── `applySafeStyleReplacements` 安全替换阀（严禁 replaceAll，  │
   │        │    拦截 <6 字短串、保护已知角色名不被删改、防断句标点截断）     │
   │        └── 重新进入 [STYLE_SCANNING]                                  │
   │                                                                      ▼
   └── 达上限或通过 ────────────────────────────────────────────────► [AUDITING] (携带 System One 灰区提示与语义自然度复审)
```

**局部替换补丁契约**：
```json
{
  "replacements": [
    {
      "original": "沈夜逆时针走了四十二步，距离脚跟一百一十二厘米处停下。",
      "revised": "沈夜绕着尸身缓缓踱了一圈，在鞋跟外侧两尺的水渍边缘收住脚步。",
      "reason": "去除病态精确数字，改用体感与目测经验"
    }
  ]
}
```

---

## 6. 经典真人样文语料库矩阵（2015 年前）

本项目由 `src/quality/exemplar-bank.ts` 内置并自动投影至 `.nove/samples/`（同时支持用户自放自定义 `.md/.txt` 样本文件）：

1. **言情与推拉（Romance）**：
   - 张爱玲《倾城之恋》(1943) —— 茶楼机锋试探、近距离呼吸拉近、乱世烟火日常；
   - 亦舒《喜宝 / 流金岁月》(1979) —— 都市克制悸动与卸甲留白；
   - 顾漫《何以笙箫默 / 杉杉来吃》(2006) —— 重逢留白与生活甜感；
   - 桐华《步步惊心 / 曾许诺》(2005) —— 危机共担与立场撕裂；
   - 匪我思存《佳期如梦 / 东宫》(2007) —— 分离低谷与破防奔赴。
2. **穿越与市井烟火（Transmigration）**：
   - 猫腻《庆余年》(2007) —— 人情世故、反差幽默与松弛机锋。
3. **武侠与人情余波（Wuxia）**：
   - 金庸《笑傲江湖 / 天龙八部》(1990) —— 快节奏脱困与双人默契；
   - 古龙《多情剑客无情剑 / 卧虎藏龙》(1970) —— 极简留白与夜话张力；
   - 传统武侠白描节奏示范（`wuxia_human_aftershock_bond`）—— 专供 `aftershock`（死后余波）、`bond`（宿敌对饮试心）、`farewell`（诀别承责）场景路由。

---

## 7. 长期演进与卷级 Dreaming 增量学习

1. **从用户人工对账中学习**：
   - 用户在导出的 `.nove/exports/chapters/*.md` 中手动润色删改时，系统在重导时比对 diff。
   - 被用户反复删除的词汇与句型，自动加入本书特定的 `bookCustomCliches` 词库。
2. **卷级 Dreaming 巡检与野生道具自动冷却（v4）**：
   - 跨章运行时冷却器（`src/outline/cooldown-tracker.ts`）对近 5 章正文执行题材无关 n-gram 统计，凡未登记在 `MotifBudget` 却连续 3 章或近 5 章出现 ≥4 章的具体名词短语（排除角色名与地名），自动加入 `cooledMotifLabels` 强制冷却，根治野生道具跨卷霸屏。
   - 跨卷离线整理时，进一步汇总高频口癖与句法偏航，向作者提出《文风禁忌扩充提案》。

---

## 8. v4 句法减负（治“用力过猛”）与三层客观审核体系

针对禁用基础套话后 LLM 容易转入“多重定语堆砌、程度副词过载、日常动作核爆化、高思考字数注水”的次级 AI 味，以及外部多路盲评出现主观光环极化（9.1 vs 4.36）的问题，新增以下工程防线：

1. **纯代码句法减负扫描（`src/quality/style-metrics.ts` & `lexicon.ts`）**：
   - `meta_leak`（`blocker`）：零容忍拦截“本卷终/任务完成/请继续指引/注：”等非正文元话术。
   - `modifier_overload`：拦截叙述层单分句连用 `>= 2` 个 `的` 的多重定语链、超过 14 字的超长前置定语及语义冲突修饰（如“隐约……极为显眼”）。
   - `intensifier_overload`：卡控 `极为/格外/无比/近乎` 千字密度（上限 2.0/千字），并在非高潮章卡控 `骤然/猝然/猛地/死死/重重/狠狠` 密度（上限 3.5/千字）。
   - `low_dialogue` & `word_count_overflow`：对白占比 < 24% 时标红最多 3 段最长纯心理旁白；字数超 `targetWordRange[1] * 1.2` 时标红注水段交由 `StyleEditor` 定向瘦身。
   - 潜台词防辩论赛：`ContextCompiler` 明确将 `unspokenSubtext` 标注为“角色绝不可说出口的心底念头”，禁止角色用排比分析腔当面念出动机。
2. **三层客观评分引擎（`src/quality/book-evaluator.ts`）**：
   - **Layer 1 确定性硬指标底座（40%）**：纯代码统计定语/副词密度、对白率、字数溢出率、开合雷同率、野生道具霸屏、跳步撞钩、日历断层与元话术泄露。
   - **Layer 2 证据锚定扣分制 Rubric（60%）**：流水线 `Auditor` 与外部多路评审统一从基准 **7.0 分**起算，无 `[章号 + 原文引用]` 不得加减分，单章正向加分封顶 `+0.2`。
   - **Layer 3 木桶封顶律（Hard Ceiling Caps）**：存在元话术泄露或大跳步撞钩断层总分硬封顶 `<= 6.0`；全书定语/程度副词过载或暮色总结收尾 > 50% 硬封顶 `<= 6.2`。
