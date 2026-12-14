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
2. **`src/agents/roles/chapter-roles.ts`（`runStyleEditor`）**：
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

---

## 8. v6.5 补丁设计规范（已实施：一致性堵漏 + 媒介命名文化 + 戏内自然外号）

> **状态标注**：本节基于 v6 30 章实测（`book-1795849358789-5aa17d`，三路全书通读盲审 `5.98 / 10` vs 20 年老读者实打 `6.0 / 10`）确立的 **v6.5 工程补丁**，现已全量落盘至 Domain / Storage / ActiveIndex / ContextCompiler / RoleRunner / SystemOne / Verifier / DryRunChecker / BookEvaluator，并覆盖确定性校验与集成测试。

### 8.1 堵漏一：防越权提前写死/抢演高潮 + 强锁死亡/出局生命周期
- **实测根因（Ch.16~24 赵惊雷“三死两撕旗”、白行舟“双重爆矿”）**：
  1. 大纲原排片层次清晰（Ch.17 仅断信标、Ch.21 断令旗、Ch.24 赵惊雷才淘汰出局），但 `Writer` 在 Ch.16/17/18 越权提前把反派写成了“血条见底沉入漩涡”并提前抢演撕令旗；
  2. `Extractor` 未将正文已写死/出局的角色写入规范枚举 `exists_status: "dead" | "eliminated"` 与 `lifecycle: "deceased"`（直到卷末 Dreaming 才写成自由中文长句并标 `dormant`），导致 `Director` 与 `Verifier` 后续继续派已死反派上场。
- **v6.5 闭环方案**：
  1. **排片与写手侧《存活与未到高潮红线》**：`ContextCompiler` 从后续未开写章卡中自动推导出场核心角色的未来关键戏份（如 `char_zhao` 在 Ch.24 才有最终退场戏），向 `Director` 与 `Writer` 注入显式约束——**未到预定退场章的角色，本章严禁写死、严禁写“血条归零/系统回收/出局”，也严禁提前抢演后续章卡的核心标志事件（如提前撕毁令旗）**。
  2. **`Extractor` 死亡/出局状态强制枚举化**：规定 `exists_status` 的标准值域严格收口为 `"alive" | "injured" | "incapacitated" | "dead" | "eliminated"`（详情写进 `evidenceQuote` 或 `wikiNotes`，**严禁用自由长句充当 `exists_status` 值**）；凡正文出现角色死亡、血条见底淘汰或强制出本，`Extractor` 必须同步提交 `lifecycleUpdates: [{ entityId, lifecycle: "deceased" }]`（或不可重返退场态 `resolved`）。
  3. **`Auditor` + System One 死亡/抢演双保险**：在 `AUDITING` 阶段结合 `TypedDecisionProvider`（`jev-1.14`）增加 `killed_protected_character` / `resurrected_eliminated_character` 快速检测——若正文违规把受保护角色提前写死，或让已 `dead/eliminated` 角色重新参战，直接 `blocker` 驳回至 `REVISING`；若在合理剧情下确实发生不可逆死亡，`VERIFYING_DELTA` 与 `ActiveIndex` 立即锁死该实体，并自动提示后续章卡失效重排，绝不允许原地复活。

### 8.2 堵漏二：空间物理阻隔与分队失联状态持久化
- **实测根因（Ch.5→Ch.9 断龙石隔绝悬念蒸发）**：Ch.5 坠落万斤断龙石把林晚晚、墨痕封死在石门另一端，但物理阻隔未作为持久化状态入库，Ch.9 `Director` 按旧章卡直接将全员拉入同一配药室。
- **v6.5 闭环方案**：
  1. 在通用 `temporal_facts` 中规范使用分组/阻隔状态（例如 `predicate: "isolated_group"` 记录队伍分区标识与物理阻隔原因，如 `{ groupId: "rear_sealed", barrier: "断龙石封死千机回廊" }`），在 `ActiveIndex` 中显式列出当前处于物理隔离中的角色分组。
  2. **合流硬校验**：只要 `isolated_group` 尚未关闭（`validToChapter === null`），`Director`、`Auditor` 与 `Verifier` 严禁将不同隔离组的角色直接排入同一物理场景，除非本章 `SceneBeat` 与正文明确写出了物理破壁、绕行暗道、机关重开或系统传送合流过程并关闭该隔离事实。

### 8.3 堵漏三：小时级时钟口径铁律与 `elapsedMinutes` 强制落盘
- **实测根因**：书名与 Ch.1/10/27/30 将“12 小时”古风误写为“十二个时辰（实为 24 小时）”；Ch.3~7 停滞在同一时辰；`Extractor` 未落盘数值型 `elapsedMinutes`。
- **v6.5 闭环方案**：
  1. 当 `timeHorizon.unit === "hours"` 时，`ContextCompiler` 在 `<pinned_constitution>` 自动钉入时间换算铁律（明确 `1 个时辰 = 2 小时`，`12 小时 = 6 个时辰`，严禁将 12 小时写成十二个时辰）。
  2. `Extractor` 的 `exitAnchor.storyTime` 强制要求落盘数值型 `elapsedMinutes`（与 `ChapterBrief.continuityAnchor.targetStoryTime.elapsedMinutes` 对账），并在 `Verifier` 中拦截小时级副本出现单位矛盾或连续多章零推进。

### 8.4 堵漏四：全员阵容排片覆盖门禁（`CAST_COVERAGE`）与身份/性别复核
- **实测根因**：20 名建档角色中有 3 人（`楚狂客 / 钱八斗 / 燕无痕`）在 30 章正文中未轮换登场；Ch.7 出现万花书生墨痕被口误为“刺客”、Ch.14 男主顾青霜出现 1 处“她”代词漂移。
- **v6.5 闭环方案**：
  1. **全员排片覆盖门禁**：在 `checkOutlineDryRun` 与滚动排片阶段跟踪全书已登场角色集合；当作品指定了最低阵容规模（如 `>= 20` 人）且推进至全卷后半程仍有未出场建档角色时，自动向滚动 `OutlineDryRunner` 与 `Director` 注入待登场名单提醒，确保 100% 有效覆盖。
  2. **性别代词与门派身份复核**：在 `ContextCompiler` 中把出场角色的 `[男]/[女]` 性别与所属流派/门派置顶标明，并在 `Auditor` 中强制逐段核对主角与焦点角色的代词与职业称谓一致性。

### 8.5 体验升级一：贴合世界观媒介的鲜活命名文化（题材无关通用规范）
- **实测痛点**：即便设定是现代人头盔登入的 VR 网游，LLM 默认仍习惯给 20 名玩家起整齐划一的古言三字文雅名（“顾青霜 / 白行舟 / 苏怜雪 / 林晚晚”），缺乏真实网游里五花八门、甚至与古风世界格格不入的玩家 ID 质感。
- **v6.5 通用落地规范（绝不写死网游逻辑到内核）**：
  1. 在 `ReaderContract` 中新增可选字段 **`namingCulture?: string`**（与 `worldMediumAnchor` 协同，立项阶段由 `BlueprintLayerExpander` 按题材自动生成并钉入静态层）。
  2. **按世界媒介分化命名**：
     - **VR 网游 / 游戏类**：强制绝大多数角色采用真实、五花八门、带现代梗/直白功能/恶趣味或反差感的网游 ID（如“不烧不专业”“轻狂书生”“池袋第一深情”“别碰我披风”“今晚打老虎”等），日常交流自然使用简称（“不烧”“深情”“老周”）；**仅允许极少数老派或讲究排面的高手起文雅字号**。
     - **其他题材（都市/悬疑/武侠/科幻/西幻）**：各自贴合真实社会阶层与时代命名习惯，全局禁止“全员音节字形雷同的网文流水线假名”（如一水儿的“青霜/青衣/怜雪/晚晚”）。

### 8.6 体验升级二：高光角色好记名字 + 戏内自然生长的外号（`DiegeticNicknamePlan`）
- **实测痛点**：AI 写外号习惯在人物登场旁白或 `briefCard` 里简历式硬塞（“铁浮屠，外号铁王八……”），极度出戏；且群像中真正要给高光的几个人名字不够好记、缺少读者一喊就记住的记忆锚点。
- **v6.5 通用落地规范（完全题材无关）**：
  1. **Schema 扩展**：在 `CharacterDeepCard`（及高光配角规划）中新增可选字段：
     ```ts
     export interface DiegeticNicknamePlan {
       nickname: string;
       /** called_by_peers: 他人对话吐槽/叫阵中自然喊出 | earned_in_scene: 经由具体高光或社死事件现场催生 */
       origin: "called_by_peers" | "earned_in_scene";
       /** 谁在什么情境或事件后喊出这个外号 */
       triggerOrCallerHint: string;
     }
     ```
  2. **高光角色辨识度铁律**：立项时显式标注全书 `4~6` 名重点高光角色（含主角与关键高光配角），强制其名字/ID 读音字形高度区隔、过目不忘，并为其规划自然外号或简称。
  3. **禁止简历式旁白硬给外号**：
     - `ContextCompiler` 向 `Director` 与 `Writer` 声明红线：**严禁在人物首次出场旁白里写“他外号叫XXX”**；
     - `called_by_peers` 类外号只能从对手挑衅、队友吐槽或背后议论的**真实台词**里自然喊出来；
     - `earned_in_scene` 类外号必须在某场具体高光或社死名场面（如怕脏踩塌机关、扛盾砸飞刺客顺手摸零件）发生后，**由在场人物起哄当场喊出来**；
     - `Extractor` 监测到正文中某角色在台词里获得了明确且被沿用的新外号后，自动将其追加写入该实体的 `aliases`，供后续章节其他角色自然称呼，形成真正的长程记忆点。

---

## 9. 叙事指纹冷却与分镜详略规划（代码已实施 · Ch.28 已恢复提交，完整六章验收仍未通过）

> 对应核心代码：`src/domain/pipeline.ts`（`SceneDescriptionPlan`）、`src/agents/roles/chapter-roles.ts`（Director / L2 单场景修复）、`src/context/memo-renderer.ts`、`src/decision/provider.ts`、`src/quality/style-metrics.ts`。

### 9.1 从口癖字符串升级为三层叙事指纹

T-04 v2 证明“完整短语禁用 + 局部近义替换”会诱发 `死死盯着 → 死死咬住`、`翻江倒海 → 喉结滚动 + 指节发白` 等换皮。现统一拆为：

1. **形态族候选**：如 `死死+动词`、`指节/骨节+发白`、`头/眼皮+没抬`，只由确定性扫描生成候选，不直接决定删除。
2. **语义功能**：由 System One 判断是否仍在“用通用生理反应替代独特人物反应”“用同一功能台词消解情绪”，并检查是否带来新信息、新代价、关系变化或不同结果。
3. **场景结构**：以“参与者 + 触发 + 应对 + 情绪功能”识别同构桥段；同一人物、道具或习惯允许作为有效 callback，禁止的是无新增效果的机械复读。

**Writer 不再接收全书原始禁词表**，只接收当前场景的结构避重与必须产生的新效果；词根族、逐句冷却和语义复核放在后置 `StyleScanner / Auditor`，防止禁词本身诱导换皮。

### 9.2 `SceneDescriptionPlan`：先决定不写什么，再决定怎么写

每个 `SceneBeat` 必须包含：

```ts
interface SceneDescriptionPlan {
  descriptionMode: "close_up" | "selective" | "skeletal" | "ellipsis";
  focalDetail?: string;                 // 本镜唯一允许放大的叙事焦点
  readerCanInfer: string[];             // 读者已知/可推断，禁止再解释
  mustRemainUnsaid: string[];           // 必须保留的情绪/关系空白
  offscreenEvents?: string[];           // 可省略的过程
  stopWhen: string;                     // 达到什么动作/信息立即收镜
  maxDetailClusters?: number;           // 软预算，非形容词硬指标
  maxFullDescriptionParagraphStreak?: number;
}
```

- `close_up`：只用于决定性动作、独特物件或不可逆人物转变，允许慢写；
- `selective`：常规戏只保留一个改变画面、行动或关系的细节；
- `skeletal`：过渡、已知舞台、重复动作只写动作骨架；
- `ellipsis`：读者可推断的过程、情绪或结果允许整段省略。

留白**不是**“再补旧物、停顿和生理动作”，而是可以不写。达到 `stopWhen` 后立即收镜，不补环境余韵、意义总结或同义心理说明。字数区间不得迫使 Writer 给每个动作补声音、给每个物件补材质、给每种情绪补生理反应。

### 9.3 详略候选指标与语义复核

纯代码只输出 `redundantEmotionCueClusters`、`denseDescriptionParagraphCount`、`maxDenseDescriptionParagraphStreak` 等**候选信号**，不把短文本或低形容词数直接判为优秀。System One 进一步判断：细节是否改变画面/行动/关系、是否侵占读者推断空间、是否有效省略。盲审 Rubric 同时奖励有效留白和决定性特写，惩罚叙事饱和与换皮复读，禁止设置可被刷分的“留白率”。

### 9.4 L1 / L2 / L3 分级修复

- **L1 客观字面修复**：左右、数字、颜色、明确物理事实，走窄补丁 + 上下文/语义复查；
- **L2 单场景文学修复**：换皮口癖、叙事饱和、人物反应扁平，只替换对应 `sceneIndex` 的连续原文区间，保留其余场景；
- **L3 结构重规划**：跨章吞悬念、时间线断裂、核心因果错误，走 `PLANNING_BEAT` 或受控回滚。

`MINOR_REVISION` 不再默认整章重吐。`AuditViolation.repairScope` 显式区分 `objective_patch / single_scene / structural_replan`；核心 Delta 未发生、标题动作链缺环、跨场景因果/空间断裂，或正文低于目标下限 20% 以上时，直接走 L3，禁止先浪费三轮局部补丁。只有 minor 问题时，局部预算耗尽后进入 `NEEDS_HUMAN`，不得升级为整章重排。

`revisionCount / replanCount` 为全章累计预算，重规划和人工闸门均不得清零。每轮审校保存 `candidateHistory`，进入人工闸门恢复最佳候选；预算耗尽的自动重试必须失败，不得以“再生成一版”覆盖近通过稿。

### 9.5 DirectorBriefGate：分镜动作链先于正文验收

在 `PLANNING_BEAT` 与 `COMPILING_CONTEXT` 之间加入 `VALIDATING_BRIEF`。Director 必须为每个 `plannedDelta` 指定 `realizedBySceneIndexes`，并仅用 1~3 个 `SceneAction` 描述每镜承重不可逆动作：`conceal / destroy / injure / transfer / inspect / send / disclose`。动作与 `fulfillsDeltaIds`、`fulfillsObligationIds` 建立双向映射；这些结构只用于后台验证，Writer 仍接收自然语言备忘录。

门禁分三层：Schema/Delta 完整性、Canon/身体部位/物品位置/知识边界/伏笔窗口/到期余波的确定性检查，以及少量 System One 语义复核。严禁只用题材正则猜语义，也禁止把“与参考分镜不同”直接判为失败；合理三轨覆盖通过 `contractOverrideReason` 放行。

宿主冷却雷达只由 `ContextCompiler` 统一计算并必须豁免人物名，Director 不能追加自造禁词或把高频人物变成禁入实体。`injure` 按受伤 `targetId` 校验身体锁，物品的移交/藏匿必须匹配已知来源位置。`deferredObligations` 先归一化为 `obligationId`，真实到期欠账只能由受影响人物的场景或同 ID 合法延期处理；非台账剧情桥承接意图只记 minor，不能抵销到期欠账。

System One 结果必须保存 `semanticReviewStatus / semanticSignals`。`completed` 且无高置信告警不代表空间、权限、多人余波或未来身体事实已被充分验证；这些剩余边界和两章三模型实测见 `docs/13-director-brief-gate-validation.md`。

`briefRepairCount` 最多 2 次，结构重排继续消费全章累计 `replanCount`，均不得重置。每次保存 `BriefCandidateSnapshot`，预算耗尽恢复最佳分镜候选并进入 `NEEDS_HUMAN`，**禁止近似放行给 Writer 或生成 Canon**。

所有修复在落库前必须重新执行风格/语义检查、`Extractor + Verifier`，并复用 `CanonCommitCoordinator.commitChapterRun` 在单事务内同步正文、时序事实、摘要与 Outbox；校验失败即放弃，严禁只改 `content_hash` 造成正文与记忆脱节。
