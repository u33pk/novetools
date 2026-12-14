# 19. 混合文风渲染生产流水线设计（14B 多路种子 + 受限整合器 + L0/JEV 硬闸门）

> **状态**：`IMPLEMENTED & VERIFIED（已接入主干 · 42/42 离线单测 + 12 段单章滑窗 & 双 LoRA 多章全链路实测验收）`
> **关联文档**：[16-style-renderer-finetuning-spec.md](file:///home/orz/project/novetools/docs/16-style-renderer-finetuning-spec.md) · [18-style-renderer-v2-5-delivery.md](file:///home/orz/project/novetools/docs/18-style-renderer-v2-5-delivery.md) · [06-prose-quality.md](file:///home/orz/project/novetools/docs/06-prose-quality.md)
> **定位说明**：本文档不覆盖 `docs/16` 的长期理想目标，而是基于 2026-12-10 **三稿整章真滑窗盲测**（12 段 ~2,300–2,500 字）的实证结论，确立现阶段在 14B 单次事实保真尚未达到 95% 红线前的**务实可上线工程架构**，同时保留未来无缝切回纯本地渲染的配置开关。

---

## 1. 实证结论与架构取舍

在 `Qwen3-14B-Base` LoRA（`style_zhanghui v2.5`）完成多轮微调验收后，针对同一 12 段连续滑窗章进行三稿匿名盲测，得到四项决定性的工程判断：

| 盲测组 | 方案 | 篇幅 / 定长 / 完整度 | 核心实证结论 |
| :--- | :--- | :---: | :--- |
| **稿件 1** | `MiMo v2.6 Pro` 无种子直出 | 2,203 字 / 6/12 / 11/12 | AI 味本质不是“不够古”，而是**过度工整的机器节拍**（动作→反应→结果→韵语闭合，12 段竟有 **7 段**用`“正是：……”`收尾，且出现跨段整句复读）。**实证本地 14B 种子具有不可替代的价值。** |
| **稿件 2** | 4 路 14B 择优直采（9 直采 + 3 兜底） | 2,520 字 / **11/12** / 12/12 | 语感最活、打破机器节拍，但出现典型**局部最优 ≠ 全局连贯**与**物理/常识荒谬**（`“灯笼照地的声音”“竹片编成的空木箱”“刚说雨停又被雨淋湿”“靠岸反写上得小舟、问别人秘钥是否在自己身上”`）。**实证仅查“事件召回”不足以放行直采段。** |
| **稿件 3** | 3 路 14B 种子 + 全量 `MiMo v2.6 Pro` 整合 | 2,336 字 / 7/12 / 12/12 | **整章质量明显优于稿 1 与稿 2**：保留了 14B 打破均值节拍的语感骨架，同时消除了绝大部分跨段逻辑崩坏；仅残留 4 类可纯工程化清零的病灶（`body` 段套语泄漏、跨段整句照抄、种子荒谬细节残留、整合压缩导致定长下降）。 |

**核心工程取舍**：
1. **停止高投入低回报的继续炼丹**：14B LoRA 已经完成其最核心使命——提供脱离前沿大模型 RLHF 均值节拍的高纯度语感种子；现阶段再强行靠微调把 14B 单次原子事实与物理常识拉到 99%，边际收益远低于工程化收口。
2. **明确分工（与大纲层对称）**：
   - 在大纲规划层：不让小模型做长程规划，只允许其未来按需提供灵感种子；
   - 在正文渲染层：用本地 14B 多路抽卡提供**非均值语感底稿与表达多样性**，用**严格受限的外部整合器 + 三级低成本后检硬闸门**解决事实完整度、物理常识、跨段接缝与定长控制，**禁止通用大模型自由重造整章**。

---

## 2. 混合文风渲染流水线总览（`RENDERING_STYLE`）

本流水线作为可配置阶段嵌入 `ChapterStateMachine`（位于 `DRAFTING` 白描初稿完成之后、`STYLE_SCANNING` / `AUDITING` 之前）：

```text
[上游 Brain：Director → Writer（通用大模型）]
  产出逻辑 100% 严密、吃满 StateDelta 与伏笔的干瘪白描稿
        │
        ▼  按完整动作 / 对白回合切分为 12~15 个事件段
           每段标定：segment_pos (chapter_open | body | chapter_close)
                     tone / entities[] / beats[] / targetLengthRange
        │
        ▼  逐段真滑窗循环（第 i 段 [前文] = 第 i-1 段最终过检正文的尾 80~120 字）
┌─────────────────────────────────────────────────────────────────────┐
│ Stage A：本地多路风格种子采样（4 × T10 并行四进程，~11.9s/段）         │
│   14B LoRA 以 3~4 个不同 seed 并发生成候选底稿                         │
│   目标：注入地道语域、真实白话呼吸感，打破前沿大模型的“工整闭环节拍”     │
└───────────────────────────────┬─────────────────────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Stage B：受限整合器（Constrained Integrator，默认 mimo-v2.6-pro ~3.2s）│
│   “选底稿 + 局部外科修正”四不准契约：                                   │
│   1. 必选 1 份最优 14B 候选为语感底稿，只修事实错误、物理荒谬与接缝；    │
│   2. 严禁自由概括压缩、严禁改写成现代说明文；                           │
│   3. body 段严禁章回套语，严禁段尾强行写总结句、表态句或“正是：”韵语；  │
│   4. 严禁照抄 [前文] 里的完整分句或台词，直接顺着下一拍起笔。           │
└───────────────────────────────┬─────────────────────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Stage C：三级低成本后检硬闸门（任一未过 → 带具体病因定向重整，<=2 次） │
│   C1. 纯代码 L0 闸门（<1ms）：                                        │
│       · 长度硬窗 [minChars, maxChars]（防整合压缩）                    │
│       · 引号配对、完句标点、零模板/标签泄漏                            │
│       · body 段禁用章回套语扫描（却说/话说/再说/且说/正是：/且看下文等）│
│       · 跨段滑窗复读拦截（与上段过检正文连续 >=10 字完全重合即打回）    │
│       · 白名单关键实体防错写                                           │
│   C2. JEV-1.14 毫秒级 noul 审错（<200ms，3 问并行）：                 │
│       · physical_absurdity（物理/常识错乱，如船放慢脚步、木箱竹片编）   │
│       · cross_segment_contradiction（与上段天气/物品/位置/动作矛盾）   │
│       · mechanical_closure_slop（非章尾段强行总结或套路韵语收尾）      │
│   C3. 只读原子事实核查（低成本模型，如 deepseek-v4.1-flash）：          │
│       · 核对 beats[] 主客体、否定、数字、不可逆结果 100% 覆盖          │
└───────────────────────────────┬─────────────────────────────────────┘
                                │
                                ▼  12~15 段全部过检，机械拼接成整章
┌─────────────────────────────────────────────────────────────────────┐
│ Stage D：整章终态轻量扫描（严禁通用大模型整章重写！）                  │
│   仅做全章高频短语/微复读扫描 + 复用 applySafeStyleReplacements        │
│   做极局部单句手术刀替换，随后进入既有 Auditor → Extractor → Verifier │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 3. 精准消除稿件 3 四类残留的工程设计细则

### 3.1 受限整合器“四不准”契约（解决压缩、套语与机器节拍回潮）

整合器不再作为“自由重写作家”，而是作为**受限底层语感融合编辑**：
1. **底稿锁定与去荒谬职责**：从 3~4 份本地候选中择优作为语感底稿，保留其自然口语与参差句长，但**必须切除**种子中继承的物理常识错乱（如“小船放慢了脚步”“水中小船像一乘轿子”）、无依据废话对白（如违背潜行逻辑的解释性寒暄）以及事实错位。
2. **分位置禁套语**：
   - `chapter_open`：仅允许 1 处自然开篇起兴（如`却说`），禁止章尾套语；
   - `body`：**严禁**出现`却说 / 话说 / 再说 / 且说 / 话分两头 / 正是： / 但见： / 且看下文 / 且听下回`等章回起承收尾套语；
   - `chapter_close`：允许最多 1 处自然收束或悬念留白。
3. **禁段尾强行闭合**：明确告知本段只是整章连续切片之一，动作与对话落定即可自然截出，**不得**每 200 字强行补一句“计议已定 / 心中稍安 / 决定前行 / 韵语偶句”。
4. **禁回吸前文尾句**：`[前文]` 仅用于衔接主语、空间与情绪惯性，**严禁**将 `[前文]` 中任何完整分句或人物台词再次写进本段。

### 3.2 纯代码 L0 确定性硬闸门（毫秒级拦截，0 额外 Token）

在 `src/rendering/l0-segment-gate.ts` 实现纯函数校验（单段运行 `< 1ms`）：

| 规则 ID | 检测内容 | 触发动作 |
| :--- | :--- | :--- |
| `LENGTH_OUT_OF_RANGE` | 有效字数（去除空白）超出 `[minChars, maxChars]`（生产默认 `150..320`，紧凑模式 `180..260`） | 打回并附实测字数与差额提示定向重整 |
| `BODY_CHAPTER_CLICHE` | `segment_pos === "body"` 时正文命中章首/章尾套语黑名单（含`却说 / 话说 / 再说 / 且说 / 正是： / 且看下文 / 且听下回 / 下回分解`） | 直接打回，强制删除套语重出 |
| `CROSS_SEGMENT_VERBATIM_REPEAT` | 与紧邻上一段过检正文存在 **`>= 10` 个连续汉字完全一致**（先去除标点与空白后做子串滑窗比对） | 直接打回，明示重合片段禁止照抄前文 |
| `FORMAT_OR_QUOTE_BROKEN` | 存在提示词标签泄漏（`[事件]`、`[正文]`、`<\|style:`）、未闭合中文/英文引号或无结尾标点截断 | 直接打回重整 |
| `WHITELIST_ENTITY_CORRUPTED` | 关键人物/道具在 `beats` 中明确作为行动主客体却完全缺失或出现明显错别字/训练库原著专名（排除白名单子串与通用称谓） | 打回补正主体名 |
| `SYSTEM_TIMESTAMP_LEAK` | 正文泄漏系统内部故事时间坐标（如 `第1天傍晚`、`第2日午后` 等非自然文学时间标签） | 直接打回，改写为戏内自然时间感描写 |

### 3.3 `JEV-1.14` 毫秒级常识与跨段矛盾闸门（补齐事件召回盲区）

在 `src/decision/provider.ts` 新增 `auditRenderedSegmentWithSystemOne`，利用现有 `/v1/systemone` 单次请求并行评估 3 个 `noul` 校准概率（单段 `< 200ms`）：

1. **`physical_absurdity`**（阈值 `>= 0.65` 打回）：是否存在明显违背物理/生活常识的语病或荒谬描写（如“灯笼照地的声音”“竹片编成的木箱”“船放慢了脚步”“船像一乘轿子”）。
2. **`cross_segment_contradiction`**（阈值 `>= 0.65` 打回）：是否与 `[前文]` 已确立的天气、光源、持物、伤势、位置或动作方向直接矛盾（如前段刚写“雨停了”本段又写“被雨水沾湿”，或前段灭灯未提重燃、靠岸时反写上船）。
3. **`mechanical_closure_slop`**（仅 `segment_pos === "body"`，阈值 `>= 0.72` 打回）：是否在普通过渡段尾强行做工整总结、情绪说教或模板化闭合收束。

> **降级策略**：若 `config.decision.enabled === false`（未开启 System One），该闸门自动跳过并由 Gate C3（只读事实裁判）附带检查严重常识与跨段矛盾，不阻塞离线/无 JEV 环境运行。

### 3.4 重整与降级兜底策略（严格有界，防止死循环）

- 单段若触发 L0 / JEV / 事实任一闸门，将具体违规清单 + 上一版整合稿喂回整合器执行**定向局部重整**（上限 **`maxRepairAttempts = 2`**）；
- 第 2 次重整仍未过时：
  - 若存在备用本地 14B 候选，切换主底稿执行 1 次兜底整合；
  - 若仍仅差软指标（如 `mechanical_closure_slop` 或轻微偏长 <= 15%），记录告警并保留事实 100% 正确且无 L0 硬错的版本进入整章拼接，严禁无限重试卡死流水线。

---

## 4. 可演进配置与模块接口契约

为兼容未来本地 14B LoRA 能力继续提升（例如扩数据到 3 万条后单次事实 + 常识达标率超过 92%），渲染引擎通过统一模式开关解耦：

```ts
export type StyleRendererMode =
  | "off"                         // 关闭专用文风渲染，沿用原 Writer + StyleEditor 链路
  | "seed_integrated"             // 当前推荐默认：3~4路本地 14B 种子 → 受限整合器 → L0/JEV/事实三闸门
  | "select_first_with_fallback"  // 进阶省费模式：本地 4 路先过 L0/JEV/事实，达标直采，仅全败难段进整合器
  | "local_only";                 // 远期理想模式（对齐 docs/16）：纯本地 14B 渲染 + 本地 repair，大模型零 Last-Writer
```

**建议新增模块边界（遵守 `docs/04-module-boundaries.md`）**：
- `src/domain/config.ts`：新增 `styleRenderer` 配置段（`mode`、`cluster`、`localSeedEndpoint`、`seedCount`、`integratorRoleOverride`、`targetCharsRange`、`maxRepairAttempts`、`enableSystemOneGuard`）；
- `src/rendering/l0-segment-gate.ts`：纯函数 L0 确定性门禁（字数、套语、跨段 `>=10` 字复读、引号与标签泄漏、系统时间戳泄漏 `SYSTEM_TIMESTAMP_LEAK`）；
- `src/rendering/segmenter.ts`：将白描初稿按 `brief.chapterTarget.targetWordRange[0]` 锚定合理段数切分为带 `segment_pos` 的事件段，同步保留 Writer 现场鲜活对白锚点（`dialogueAnchors`）、防剧透红线（`mustAvoid`，映射 `mustRemainUnsaid`）并清洗系统时间坐标（`sanitizeDiegeticTimeLabel`）；
- `src/rendering/local-seed-client.ts`：对接本地 4×T10 并发多路采样服务（返回多份带 `seed` 的原始候选，收敛 `stop <= 4` 条兼容 OpenAI Chat Completions）；
- `src/rendering/hybrid-renderer.ts`：编排 Stage A → B → C → D，输出机械拼接整章正文与逐段遥测（耗时、重试次数、各闸门拦截统计）；
- `src/decision/provider.ts`：新增 `auditRenderedSegmentWithSystemOne`；
- `src/pipeline/chapter-machine.ts`：在 `DRAFTING` 之后、当 `styleRenderer.mode !== "off"` 时执行 `RENDERING_STYLE` 阶段（原白描留存 `rawDraftBeforeStyleRender`，渲染遥测留存 `styleRenderReport`），并保护已通过渲染三闸门的成品稿在 `STYLE_SCANNING` 后仅在存在 `blocker` 或 `aiToneScore > 32` 时触发 `STYLE_EDITING`，随后无缝衔接 `AUDITING → EXTRACTING → VERIFYING → COMMITTING`（下游 `Extractor + Verifier` 保持不变，继续作为单一事实源把关）。

---

## 5. 成本延迟预算与上线验收红线

### 5.1 单章时间预算（12~15 段 / 约 2,500–3,200 字）
- 本地 4×T10 并发抽 3~4 路种子：`~11.9s/段` × 13 段 ≈ `155s`
- 受限整合器（`mimo-v2.6-pro`）：`~3.2s/段` × 13 段 ≈ `42s`
- L0 + JEV-1.14 + 事实裁判 + 预计 ~15% 段落定向重整 1 次：≈ `35~50s`
- **整章合计**：约 **`3.8 ~ 4.5 分钟/章`**。该耗时与 `docs/08` §14 的幕/卷级大纲投机流水线天然匹配（写 1 幕 8~10 章约 35~45 分钟，足以完全掩盖下一幕大纲规划时间）。

### 5.2 接入主干前的整章硬验收红线（12 段真滑窗连续整章）

在接入 `ChapterStateMachine` 生产默认开启前，须在同一 12 段连续滑窗章上跑通以下全部指标，且**人工整章盲读**明确胜过无种子直出（稿 1）与无闸门全量整合（稿 3）：

| 验收维度 | 上线红线 |
| :--- | :---: |
| **`body` 段章回套语泄漏**（`却说/话说/再说/正是：/且看下文`） | **0 次 / 12 段** |
| **跨段 `>=10` 字整句照抄复读** | **0 次 / 11 处接缝** |
| **定长区间合格率**（`180–260` 或 `150–320`） | **`>= 11 / 12`（>= 91%）** |
| **原子事件覆盖率**（含主客体、否定、数字、不可逆结果） | **100%** |
| **物理常识荒谬与跨段状态矛盾**（人工复核） | **0 处** |
| **下游 `Extractor + Verifier` 状态抽回率** | **100%**（核心 `StateDelta` 零丢失） |
| **整章人工盲读质感** | 打破机器节拍，保留 14B 语感，且无整章洗味 |

### 5.3 真机 12 段连续滑窗整章实测结果（2026-12-10）

在本地 4×T10 vLLM（`style-zhanghui`，`max_model_len=2048`，单次 `n=3` 批采样 ~13s）+ `opencode-go/mimo-v2.6-pro` 受限整合器 + `jev-1.14` System One + `opencode-go/deepseek-v4.1-flash` 只读事实裁判上，运行 `scripts/bench-hybrid-style-renderer.mjs`（`setB_chapter`《夜探盐仓与暗度渡口》，12 段真滑窗）：

| 指标 | 实测结果 | 上线红线 |
| :--- | :---: | :---: |
| 总字数 / 定长区间合格率（150–320字） | **2,447 字 / 12/12（100%）** | >= 11/12 |
| `body` 段章回套语泄漏 | **0 / 12** | 0 |
| 跨段 `>=10` 字整句照抄复读（相邻 & 全章任意两段） | **0 / 11 接缝（全章 0）** | 0 |
| 全章“正是：”公式出现次数 | **0** | <= 1 |
| 原子事件事实核查通过 | **12 / 12（100%）**（自动拦修 `B03` 烧酒位置偏差与 `B04` 实体漏写） | 12/12 |
| `JEV-1.14` 物理荒谬 / 跨段矛盾 / 机械收束终态告警 | **0 / 12** | 0 |
| `ProseStyleScanner` AI 味指数 | **15 / 100**（口癖 1 处，句长标准差 15.1） | — |

实跑同步暴露并已顺手修复两处生产细节：① OpenAI Chat Completions 限制 `stop` 数组 `<= 4` 条（`local-seed-client.ts` 已收束至 4 条）；② `mimo-v2.6-pro` 在 `maxTokens=1024` 时偶发被内部思考吃满返回空文本（默认 `maxTokens` 已提至 `4096`，且 L0 拦截空文本/格式崩溃后直接短路跳过冗余 JEV/FactJudge 调用）。

### 5.4 双 LoRA 完整状态机多章连写实测与集成加固（commit `9e74c15`）

通过 `scripts/bench-style-renderer-10ch.mjs` 将 `HybridStyleRenderer` 接入完整 `Genesis → Director → BriefGate → Writer → RENDERING_STYLE → STYLE_SCANNING → Auditor → Extractor → Verifier → ACID Commit` 生产闭环，实测两套本地 14B LoRA（`style-intimate` 与 `style-zhanghui`）：

| 实测项 | 题材与模型 | 实测落库结果 | 关键门禁与风格指标 |
| :--- | :--- | :--- | :--- |
| **`intimate-v1`（《深秋旧书街》）** | `style-intimate` 现代都市细腻日常 | **连续 5 章 `COMMITTED`**（总计 **11,741 字**，章均 **2,348 字**） | **58/58 段（100%）定长合格**、0 套语泄漏、0 跨段复读、**58/58（100%）原子事实通过**、0 JEV 终态告警、**5/5 Auditor PASS（均分 6.90）**、**章均 AI 味 14.0/100（Ch.2 低至 2/100）** |
| **`zhanghui-v1`（《白鹤渡暗镖》）** | `style-zhanghui` 古代漕运暗镖 | **第 1 章 `COMMITTED`**（**1,970 字**） | **11/11 段（100%）定长合格**、0 套语泄漏、0 跨段复读、**11/11（100%）原子事实通过**、0 JEV 终态告警、Auditor PASS（6.9）、AI 味 25/100 |

多章全链路联调同时暴露并一次性根治了 **6 处真实集成摩擦**（全部提交于 `9e74c15`，并补齐离线单测至 **42/42**）：
1. **分段器篇幅与信息保真强化（`src/rendering/segmenter.ts` + `l0-segment-gate.ts`）**：按 `brief.chapterTarget.targetWordRange[0]` 锚定最低分段数防止过度压缩；新增 `dialogueAnchors` 保留 Writer 现场精彩对白、`mustAvoid` 承接 `mustRemainUnsaid` 防剧透泄漏、`sanitizeDiegeticTimeLabel` 清洗 `第1天傍晚` 等系统坐标并新增 L0 `SYSTEM_TIMESTAMP_LEAK` 硬拦截；
2. **`STYLE_EDITING` 保护阀（`src/pipeline/chapter-machine.ts`）**：修复下游 `STYLE_EDITING` 在 `aiToneScore = 18` 时将 2,387 字 14B 成品误砍至 1,852 字的问题，现仅在 `blocker` 或 `aiToneScore > 32` 时介入；
3. **`Auditor` 双向 Rule 6 归一（`src/agents/roles/chapter-roles.ts`）**：`0 blocker + 0 major + auditScore >= 6.5` 自动归一为 `PASS`，放宽潜行/动作章低对白误判；
4. **`factJudge` 与 Stage D 思考预算防空返**：统一上调默认 `maxTokens` 至 `4096`，避免 `deepseek-v4.1-flash` 偶发思考耗尽返回空串；
5. **`director-brief-gate.ts` 两处物品位置误报根治**：允许在场持有人直接检查/使用随身物品，修正省略 `fromLocationId` 时的位置比对变量；
6. **`dry-run-checker.ts` `KEY_EVENT_DELTA_TARGET_MISMATCH` 误报根治**：兼容仅用 `trackKey` 或带 `custom_facet:` 前缀的目标声明。

> **遗留观察（待后续按需收口）**：`intimate-v1` 在第 6 章 Writer 前停于 `director-brief-gate.ts` 的 `SECRET_UNKNOWN`（将普通非机密事项误按秘密台账强制校验），属上游分镜门禁细化项，与 `HybridStyleRenderer` 本身无关。
