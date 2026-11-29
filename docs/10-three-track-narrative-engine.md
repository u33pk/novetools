# 10. 三轨叙事引擎架构规范（P0 + P1 + P2：世界轨 / 人物轨 / 读者轨）

## 1. 背景与范式跃迁

在 v4.5 架构完成 30 章高复杂度武侠幻想网游压测（20 名具名玩家 + 完整技能/物品面板 + 双势力阴谋与公平误导 + 1 小时尸体保护期）后，系统证明了长程记忆、规则一致性和句法减负已经达到较高工程完成度（Layer 1 确定性底座 `8.55/10`、元话术 `0`、多重定语 `0.29/千字`、全员 20 人精准落地）。

但深度审读揭示了比“一致性不崩”更底层的文学短板：

> **旧引擎优化的是“每件事都能被解释、每个伏笔都能被核销”，而不是“每个人为什么值得读者在乎”。**

主要症状包括：
1. **同一揭示反复重播**：已公开证实的伪证、时差或机关在不同章节被换批人重新公审，叙事没有升级到“真相关闭旧选择、迫使人物付出新代价”。
2. **人情不能停留**：核心角色死亡、立誓或抉择瞬间被迅速兑换成法医勘验和线索核销，缺乏 Scene–Sequel 中的反应、两难与余波消化。
3. **人物弧光被蓝图提前锁死**：人物内核写成永不犯错的标签，且 `CharacterCard.misbelief` 仅在 `Writer` 展开阶段注入（`compiler.ts:802`），`Director` 排戏时根本看不到人物内在误区与弱点。
4. **只有世界状态，没有“读者体验状态”**：系统不知道读者已经听懂哪条线索、已经连续承受了多少章高强度信息轰炸、谁刚死需要哀悼、以及哪些数字是影响决策的 `operative_number`、哪些只是破坏沉浸的 `decorative_number`。
5. **底层时序接缝残留两处硬伤**：限时规则（如 1 小时尸体保护期）跨天后未自动标注过期导致反复读秒；多线切视角回切原线程时丢失该线程上一次挂起的 `exitAnchor`。

**核心升级原则**：
> **不废除 TruthBible、StateDelta、伏笔台账与技能/物品面板约束；将它们从“正文必须交付的 KPI”，降级为“后台不得违背的事实约束”。把“人物在此刻为何做出有代价、不够完美却终于像人的选择”升格为前台主导目标。**

---

## 2. 三轨叙事模型（Three-Track Narrative Model）

`Director` 的输入与分镜产出必须同时显式建模三条轨道，且全内核严格保持**题材无关**：

| 轨道 | 承载状态 | 决策权限与前台/后台定位 |
| :--- | :--- | :--- |
| **世界轨（World Track）** | 客观时序事实、势力阴谋、技能冷却、物品清单、绝对故事时钟、限时规则过期状态 | **后台硬约束**：不得违背，但严禁把后台清单当成正文逐项点卯的 KPI |
| **人物轨（Character Track）** | 三层人物内核（不可逾越底线 / 习惯性防御 / 可演化误区）、情感依恋、羞耻与代价、人物选择弧线 | **前台核心驱动**：`Director` 必须读取核心人物三层内核，让误区与防御模式驱动行动与犯错，而非只做文风润色 |
| **读者轨（Reader Experience Track）** | 已知与已确认揭示（防重播）、未消化余波债务（`AftershockDebt`）、连续高强度章数、认知负荷预算（`ReaderLoadBudget`） | **前台体验节奏闸门**：决定本章该“推进”还是“停留”、每场戏只允许一个主导目标 |

---

## 3. P0 核心机制设计（人物前置 + 线索生命周期 + 单一主导目标）

### 3.1 三层人物内核（`CharacterCard` 扩展，向后兼容）
在 `src/domain/memory.ts` 的 `CharacterCard` 中扩展三层可选内核（兼容老库仅有 `misbelief` 的结构）：
- `hardBoundary?: string`：极少数真正不可逾越的底线；
- `habitualDefense?: string`：在高压、羞耻或恐惧下极易触发的防御反应与犯错倾向（允许主角犯错、自欺或选错一次）；
- `evolvingMisbelief?: string`：随剧情不断被现实拷打、修正甚至粉碎的信念（缺省回退至 `misbelief`）。

**注入位置前移**：`ContextCompiler.compileDirectorInput()` 必须直接向 `Director` 注入当前核心人物的三层内核与关系现状，使人物内在冲突参与分镜决策。

### 3.2 线索 6 阶生命周期（`RevealLifecycle`）与全书防重播
在 `ForeshadowingRecord` 与 `ForeshadowingUpdateProposal` 中新增 `revealStage`：

```text
seeded（已埋下）
  → noticed（角色察觉异常）
  → interpreted（角色形成初步推论或误判）
  → confirmed（真相在正文确立/公开）
  → acted_upon（人物已据此行动并承担新后果）
  → metabolized（情感与关系余波已消化）
```

**全书防重播协议**：
- `ActiveIndexBuilder` 从 `foreshadowing_ledger` 自动派生全书级 **`confirmedReveals`** 台账（兼容旧库：`status === "paid_off"` 或已确认条目自动映射为 `confirmed` 阶），不再受限于“仅近 5 章 `resolvedProblems`”。
- `RepetitionGuard` 新增已确认揭示的语义指纹比对。
- **硬规则**：一旦某条线索进入 `confirmed`，`Director` 与 `Writer` **严禁退回 `noticed / interpreted` 重新上演公审或科普式解说**；后续再提及，只能推进至 `acted_upon`（制造新两难）或 `metabolized`（呈现情感余波）。

### 3.3 单场戏唯一主导任务（`SceneExperiencePlan`）与前台/后台分离
为 `ChapterBrief` 与 `SceneBeat` 引入 `primaryExperienceGoal`（每场戏只设 1 个唯一前台任务）：
- `advance_plot`（推进外部局势/阴谋）
- `expose_character`（暴露人物弱点、私心或防御）
- `deepen_bond`（缓慢建立或试探人与人的连接）
- `moral_choice`（价值观两难与有代价抉择）
- `process_aftershock`（消化重大死亡、背叛或误判的余波）
- `slice_of_life`（有烟火气与闲笔的日常呼吸）
- `duel`（承载关系命题的对决）
- `farewell`（告别、承责与苍凉余韵）

`ContextCompiler.compileWriterContext()` 必须将《作家分镜备忘录》拆分为清晰两区：
1. **【本场戏唯一前台目标】**：只聚焦本场戏要让读者“感受到什么”；
2. **【后台红线约束（仅作不得违背的背景，严禁主动背诵或复盘）】**：技能、物品、冷却、势力底牌退居后台。

### 3.4 宏观慢、微观快 & 定时规则过期时钟 & 跨线回切锚点
1. **宏观慢、微观快**：通用群像/武侠模板（`general-ensemble-v1.ts`）引导宏观跨度默认 **18～21 天以上**（留出赶路、收尸、养伤、犹豫与关系发酵的空间），局部仍可保留“1 小时倒计时”等紧迫微观规则。
2. **定时规则过期时钟标注**：`ActiveIndexBuilder` 与 `ContextCompiler` 自动核对 `exists_status === "deceased" | "dead"` 实体的阵亡故事时间；一旦当前章故事日已跨天或明显超过保护期窗口，自动注入明确过期声明（`[已阵亡于第X天·Y，所有临时保护期/刚体力场均已彻底失效过期，严禁再写刚体读秒或封印归零]`）。
3. **多线回切挂起锚点（`threadPrevExitAnchor`）**：当上一章属于其他地点或平行视角（`parallel_cutaway`）时，`ContextCompiler` 按本章核心出场人物/舞台在近期已提交章节中自动检索该叙事线程最近一次的 `exitAnchor`，与上一章全局锚点并列提供给 `Director` 与 `Writer`，杜绝回切原战场时蒸发前序高潮动作悬念（如坠崖后突然无缝站回平地）。

---

## 4. P1 体验闭环设计（Scene–Sequel 余波债务 + 认知负荷预算）

### 4.1 情绪余波债务（`AftershockDebt`）与 `Verifier` 豁免
借鉴 Dwight Swain 的 **Scene（目标→冲突→结果）– Sequel（反应→两难→决定）** 结构：
- **派生零侵入**：暂不修改 SQLite 主表 Schema，由 `ActiveIndexBuilder` 从已提交的 `timeline_events`（`weight >= 3` 且涉及死亡、背叛、重大误判或公开崩塌）及 `chapter_digests` 实时派生未消化的 `pendingAftershockDebts`（记录触发章、事件摘要、受影响人物、最晚消化章 `dueByChapter = triggerChapter + 2`）。
- **Director 节奏强制**：只要存在未消化 `AftershockDebt`，`Director` 必须在接下来 `1～2` 章内安排至少一场 `process_aftershock` 戏份（通过具体小动作、对话停顿或现实责任呈现反应与两难，而非大段纯心理独白），且未消化前原则上禁止再投放同级大揭示。
- **`Verifier` 豁免机制（解除对闲笔/余波的结构性绞杀）**：在 `src/memory/verifier.ts` 中，当本章 `primaryExperienceGoal` 为 `process_aftershock | slice_of_life | farewell | deepen_bond`，且 `ChapterMemoryProposal` 记录了 `metabolizedAftershockIds` 或 `characterArcShifts`（人物信念/关系/情绪代价迁移）时，**合法豁免世界轨 `DELTA_MISSED` 拦截**。

### 4.2 叙事认知负荷预算（`ReaderLoadBudget`）
遵循 `AGENTS.md` 第八条“**不在 Writer 窗口堆砌负向禁令，减法在 Director 做、纠偏在后置扫描与局部手术做**”：
- **Director 侧预算**（作为结构化对象注入 `compileDirectorInput`）：
  - `maxNewCoreClues`: 默认 `1`（单章最多重点投放 1 条新核心线索）
  - `maxExplicitDeductionsPerScene`: 默认 `1`（每场戏最多 1 条显式“因为-所以-因此”推导链）
  - `maxDecorativeNumbers`: `0`（精确几何角度、小数秒前摇留作后台参考，不写进正文）
  - `consecutiveHighIntensityChapters`: 当前已连续的高强度章数（`intensity >= 4`）；一旦 `>= 2`，设置 `mustInsertSequel = true`，强制下一章转入余波或呼吸节奏。

### 4.3 区分“决策数字 vs 装饰数字”与“解说转潜台词”手术
1. **`src/quality/lexicon.ts` & `src/quality/style-metrics.ts`**：
   - 放行 **操作型决策数字（`operative_number`）**：会直接改变人物生死与选择的计数（如“还剩五把飞刀”、“保护期剩一刻钟”、“再挨一箭盾必裂”）；
   - 拦截 **装饰型工程参数（`decorative_number`）**：单纯显得作者算得很细却不改变人物选择的量化参数（如“下倾三十度”、“四十五度斜角”、“零点一五秒前摇”、“零点八秒窗口”、“三寸七分”）；
   - 新增 **`exposition_dump`** 扫描：捕获单段密集堆砌因果解说连接词或金融/物理复盘术语的段落。
2. **`src/agents/role-runner.ts`（`runStyleEditor`）**：
   - 针对 `decorative_number`：改为符合题材语境的肉眼/体感白描；
   - 针对 `exposition_dump`：执行 **`exposition_to_subtext`（解说转潜台词）** 局部手术——删掉人物替作者复盘案情或原理的长句，改写为停顿、顾左右而言他、具体动作与半句留白。
3. **`src/quality/exemplar-bank.ts`**：
   - 新增 `aftershock`（死后余波与压抑哀悼）、`farewell`（诀别承责留白）、`bond`（宿敌/知己对饮试心）三类 2015 年前传统武侠白描切片，按 `primaryExperienceGoal` 精准检索。
4. **`src/quality/book-evaluator.ts`**：
   - 扩展确定性体验诊断指标：`decorativeNumberPer1k`、`expositionDumpCount`、`maxConsecutiveHighIntensity`、`confirmedRevealReplayHits`。

---

## 5. 阶段一验证策略：6 章同底座 A/B 对照

不推倒重跑全书，也不改动已验证的 SQLite 主库：
- 基于 `book-1795691930070-c7903b` 的只读历史快照，使用同一模型，按新版 P0+P1 规划管线重跑 **6 章关键样本**：
  - **Ch.1**（开局信息预算与立人：告别枯燥查账汇报感）
  - **Ch.11 & Ch.12**（青雀殉局 + 死后 `AftershockDebt` 哀悼与余波停留）
  - **Ch.18**（已于 Ch.13 确认假飞刀后的防重播：不再重复公审，转向新两难与代价）
  - **Ch.23**（酒棚双雄对饮与三刀三剑：删去四十五度机械复盘，突出人情试心与克制白描）
  - **Ch.30**（焚玉令告别：砍掉楚清弦谜底复述，写出身份诀别的重量与现实余波）
- 对比指标：定量对比 `decorativeNumberPer1k`、`expositionDumpCount`、对白比、字数、AI 味，以及人工并排盲读原文质感。

---

## 6. P2 升级与 A/B 暴露缺陷闭环（角色抉择预演 + 媒介锚定 + 排片层前移 + 客观评估升级）

在 6 章 A/B 实测（`ab-experiment-v5`）验证了装饰数字归零（`10 -> 0`）、解说腔归零（`1 -> 0`）与 Ch.23/Ch.30 余韵显著提升后，针对实测暴露的 4 项工程缺陷与“混合题材易滑向纯古风”短板，落地 P2 完整闭环：

### 6.1 世界观媒介与行为常态锚定（`worldMediumAnchor`）与角色性别锁
1. **媒介锚定（题材无关通用字段）**：在 `ReaderContract` 中新增 `worldMediumAnchor`，钉死在 `<pinned_constitution>` 静态层，全链路透传给 `WritersRoom / BlueprintExpander / CastRosterExpander / CharacterChoiceSim / Director / Writer / Auditor`。用于混合题材（如 VR 网游武侠、封闭限时副本、无限流、机甲等）锁定角色真实身份底色与失败/死亡筹码（例如：VR 副本玩家出局丢首杀/装备/公会利益，绝不允许滑向“肉身真死/古装死士”）。
2. **角色性别锚定（`gender`）**：`CharacterDeepCard` 与 `EntityRecord` 新增可选 `gender`，并在立项与扩员阶段自动在 `briefCard` 首部标注 `[男]` / `[女]`，在 `ContextCompiler` 中向写手显式展示，并纳入 `Auditor` 与 `BookEvaluator` 性别代词漂移检查。

### 6.2 小时/分钟级封闭时钟支持（`TimeHorizonUnit: "hours"`）
- 扩展 `TimeHorizonUnit` 支持 `"hours"`（如 12 小时大型限时副本）。
- `src/memory/verifier.ts` 新增 `extractStoryMinutes()` 解析 `HH:MM`、`第X小时Y分` 等正向时钟（自动排除“倒计时/剩余”避免逆序误判），支持同日分钟级单调推进；
- `src/memory/active-index.ts` 的 `expiredTimedRuleAlerts` 支持同日 `>= 60 分钟` 精确过期判定（适用于 1 小时尸体保护期后系统回收出本等规则）。

### 6.3 排片层三轨门禁前移 + `Director` 冲突覆盖权 + `StyleEditor` 安全替换阀
1. **大纲排片层前移（`src/outline/dry-run-checker.ts` & `runOutlineDryRunner`）**：新增 `CONSECUTIVE_HIGH_INTENSITY_OVERLOAD`（禁止连续 `>= 3` 章高强度无缓冲）、`DEATH_WITHOUT_AFTERSHOCK_WINDOW`（重大折损后 1~2 章须留余波窗）与 `DUPLICATE_MAJOR_REVEAL_CARD`（防排片层重演公审）；同时赋予单章 `Director` 在遇到 `mustInsertSequel=true` 或与 `confirmedReveals` 冲突时的**三轨优先覆盖权**。
2. **安全局部修文阀（`src/quality/safe-style-patch.ts`）**：彻底废除 `STYLE_EDITING` 中的 `replaceAll`——禁止非元话术短串（`< 6` 字）替换、禁止删改或替换已知角色 `canonicalName`、禁止多处出现短片段误伤、禁止吞掉句末标点造成断句粘连。
3. **元泄漏补漏（`src/quality/lexicon.ts`）**：`META_LEAK_RULES` 扩展覆盖 `第X卷终 / 第X部终 / 第X篇完 / 卷终` 等变体。

### 6.4 关键抉择点单轮角色推演（`CharacterChoiceSimulation`）
- 仅在关键抉择章（高强度转折、`aftermath`/`climax_cluster`、存在到期 `AftershockDebt`、或涉及不可逆 `belief/relationship/vitality` 跃迁）由 `ChapterStateMachine.PLANNING_BEAT` 触发，最多挑选 `1~2` 名出场核心角色并行执行隔离推演（`roleRunner.runCharacterChoiceSimulation`）。
- 严格遵循信息差隔离：仅提供该角色的三层内核（`hardBoundary / habitualDefense / evolvingMisbelief`）、自身已知事实与 `explicitBlindspots`（明确禁止使用对手底牌）。
- 产出 `CharacterChoiceSimResult`（`trueDesireNow / fearOfLosing / mostTemptingMove / selfJustification / likelyFlawedOrCostlyAction / unspokenLine`），回灌给 `Director` 作为本集分镜脊柱，允许人物做出有私心、嘴硬、甚至选错一次但合情合理的真实决定。

### 6.5 三层客观评测体系升级（`src/quality/book-evaluator.ts`）
- Layer 1 新增确定性三轨体验指标：`maxConsecutiveHighIntensity`（最长高强度连击）、`aftershockCoverage`（重大事件 2 章内余波消化率与平均滞后）、`confirmedRevealReplayHits`（已确认真相疑似重播次数）、`costlyChoiceChapterCount`、`characterChoiceSimChapterCount`、`genderPronounDriftWarnings`。
- Layer 2 校准评审协议新增：同一真相反复公审重播（`-0.8`）、世界观媒介严重失真（`-0.6`）、有真实代价的人物弧光抉择（`+0.2`）。

---

## 7. System One 语义决策层与脆弱正则清理（`src/decision/`）

针对传统正则在语义规则判断上“漏判 + 误杀 + 违背题材无关”的结构性局限，系统引入**三层规则判定分工**：

1. **结构化 Schema 取代“下游文本猜语义”（零额外调用）**：
   - `StoryTimeCoordinate` 增加 `elapsedMinutes`（限时副本/同日分钟数）与 `calendarMonth`（1..12）；
   - `TimelineEventRecord` 增加 `shockType`（`"none" | "loss_or_exit" | "betrayal" | "rupture" | "major_reversal"`）；
   - `ChapterOutlineCard` 增加 `setpieceKey`、`revealTopicKey`、`requiresCharacterSim`；
   - 彻底清除 `src/storage/sqlite-store.ts` 残留的商战词表正则与 `src/outline/cooldown-tracker.ts` 写死的校园言情正则。
2. **可插拔 System One 非自回归决策层（`src/decision/provider.ts`）**：
   - 实现标准 `/v1/systemone` 协议客户端（支持 `noul` / `choice` / `score` 校准概率输出），默认通过 OpenCode Go 接入 `jev-1.14`（同时兼容 `gemini-decision-1`、`gpt-6-luna-decision` 与自托管 `laya`），断网或关闭时优雅降级。
   - **接入三大语义闸门**：
     - 立项种子语义分诊（`triageGenesisSeed`）：替代关键词正则识别题材原型、编剧室复杂度与时间尺度；
     - P2 角色抉择预演语义触发（`shouldTriggerCharacterChoiceSim`）：识别含人物两难/背叛/余波的关键章；
     - 段落级语义病灶闸门（`scanProseParagraphsSemantically`）：并发扫描全章，以校准概率区分自然玩家口语 vs 冰冷拆帧/面板播报腔（`jargon_overload`）、科普解说腔（`exposition_dump`）与世界媒介失真（`medium_drift`）；高置信（`>= 0.76~0.78`）直交 `StyleEditor` 局部手术，灰区（`0.56~0.76`）透传给 `Auditor` 重点复核。
3. **`worldMediumAnchor` 防全员同质化铁律**：
   - `worldMediumAnchor` 仅锚定客观世界媒介、失败/死亡后果与**生态分化原则**，**严禁把任何说话风格、报秒算 CD 或死战不退写成全员统一性格模板**；`Showrunner` 引导阴谋扎根于世界内部恩怨与筹码，禁止偷懒套用“场外金融做空对赌”模板。
