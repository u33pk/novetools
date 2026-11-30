# v7 演进规划：流水线并行提速、System One 进阶扩展与 1000 章分形规模底座

> **整体状态：已实施（Implemented · v7.0 + v7.5）**  
> 本文档沉淀基于 v6.5 实测日志与 24k 行源码体检确立的演进规划（覆盖单章并行提速 `P-1~P-4`、System One 决策层扩展 `S-1~S-5`、以及面向 1000 章+ 超长篇的 4 大分形底座治理）。上述核心模块已全量落盘至 `src/` 并通过编译与集成测试（代码文件解耦拆包将在下一轮前置重构中持续推进）。

---

## 一、实测耗时瓶颈与单章并行提速规划（状态：已实施）

### 1.1 v6.5 实测阶段耗时基线

基于 v6.5 12 小时副本实测日志统计（角色思考分档：`low / medium / high`）：

| 流水线阶段 | 平均耗时 | 最大耗时 | 备注 |
|---|---:|---:|---|
| `PLANNING_BEAT` | 51.9s | 88.4s | 串行包含滚动排片 + P2 角色预演 + 导演 |
| `COMPILING_CONTEXT` | <0.1s | <0.1s | 本地确定性编译 |
| `DRAFTING` | 47.0s | 78.7s | Writer（`low` 档）生成 2500~3500 字 |
| `STYLE_SCANNING` | 1.0s | 3.7s | 本地确定性扫描 + `jev-1.14` 并发段落检测 |
| `STYLE_EDITING` | 10.8s | 25.1s | 常触发 2 轮串行（合计 ~21.6s） |
| `AUDITING` | 51.0s | 153.5s | `high` 档深度审校，当前最大单点耗时 |
| `EXTRACTING_DELTA` | 34.1s | 59.8s | `medium` 档结构化抽取 |
| `VERIFYING_DELTA` | <0.1s | <0.1s | 本地确定性校验 |
| `REVISING` | 28.7s | 111.3s | 一旦触发需重跑扫描→修文→审校→抽取 |

单章无返工总耗时约 `~206s`（3.4 分钟），触发 1 次 `REVISING` 即飙升至 `~360s`（6 分钟）。

### 1.2 绝对不可并行的串行边界

以下因果依赖严禁破坏：
- `COMMITTING (Ch.N)` → `PLANNING_BEAT (Ch.N+1)`：下一章的 `ActiveIndex`、余波债务、伏笔状态、实体生死与 `ExitAnchor` 严格依赖上一章 ACID 落库结果。
- `DRAFTING` → `STYLE_SCANNING`：必须先有完整草稿才能执行段落级病灶扫描与一致性检查。

### 1.3 四项可并行与提速改造（目标单章提速 40%~55%）

| 编号 | 改造项 | 状态 | 方案设计 | 预期收益 |
|---|---|---|---|---|
| **P-1** | **`AUDITING` 与 `EXTRACTING_DELTA` 推测性并行** | **已实施** | `STYLE_SCANNING` 结束后，以 `Promise.all` 同时发起 `runAuditor` 与 `runExtractor`。若 `AUDITING` 返回 `PASS`（实测占比 70%~80%），抽取结果已就绪，直接零等待进入 `VERIFYING_DELTA -> COMMITTING`；若 `AUDITING` 驳回，丢弃本次推测抽取并转入 `REVISING`（仅付出廉价 `medium` 档抽取成本换取大幅吞吐）。 | 单章直省 **~34s** |
| **P-2** | **后台异步预排下一幕章卡（Lookahead Rolling Outline）** | **已实施** | 当写到当前幕倒数第 2 章（`chapterNumber === currentArc.chapterRange[1] - 1`）的 `COMMITTING` 落库后，在后台非阻塞异步预跑下一幕的 `ensureRollingOutlineCard`（写入 staging/预排缓存）；进入新幕第 1 章时若期间无重大设定变更/角色意外死亡，直接命中免等。 | 消除换幕首章 **40~60s** 阻塞 |
| **P-3** | **`STYLE_EDITING` 按互不重叠段落并行微调** | **已实施** | 废除“整章 3000 字反复送入 `StyleEditor` 串行跑 2 轮”的模式：对 `STYLE_SCANNING` 筛出的 3~5 个互不重叠病灶段落，各自附带前后 1 段上下文（仅 ~300~500 字窗口）并发调用 `low` 档模型产出局部替换对，最后统一经 `applySafeStyleReplacements` 合并落稿。 | 修文阶段从 **~22s 降至 ~4s**，且显著降低误伤上下文风险 |
| **P-4** | **基于 `jev` 信号的两级审校思考档位路由** | **已实施** | 在 `AUDITING` 前 1 秒并发跑完 `jev-1.14` 全面快检（文风自然度 + 存活/复活/阻隔 + 信息差泄露 + 重播检测）。若确定性指标全绿、`jev` 全维度无黄/红牌警报且本章非幕末高潮/主线伏笔回收章，将 `Auditor` 动态路由至 **`medium` 档**；仅当 `jev` 举牌或命中关键折点章时才动用 **`high` 档**精审。 | 干净章节审校从 **51s 降至 ~18s** |

---

## 二、System One（`jev-1.14` / `laya`）进阶扩展规划（状态：已实施）

当前 `src/decision/provider.ts` 已接入 5 处语义判断（立项分诊、P2 抉择触发、段落病灶扫描、防早死/防复活/防阻隔一致性检查）。结合 System One 非自回归决策模型“**单次 ~0.5~1s、极低费用、校准概率输出、天然抗长文漂移**”的特性，下一阶段规划新增以下 5 个高 ROI 语义闸门与路由：

| 编号 | 扩展能力 | 状态 | 介入环节 | 判定形态与落地逻辑 |
|---|---|---|---|---|
| **S-1** | **文戏 / 辩论节奏温度计** | 已实施 | `STYLE_SCANNING` / `AUDITING` | 按场景切片输出 `choice` 多分类：`stagnant_bickering`（干吵念稿）/ `witty_banter`（唇枪舌剑）/ `comic_relief`（欢乐松弛）/ `rising_tension`（剑拔弩张）/ `awe_payoff`（奇观喝彩）/ `aftershock`（余韵）。若连续 `>= 3` 段命中 `stagnant_bickering`（高置信），触发定向提示给 `Auditor` / `StyleEditor` 插入停顿、生活小动作、吐槽或意外打断。 |
| **S-2** | **语义级“车轱辘话 / 重播揭示”检测** | 已实施 | `AUDITING` 前置闸门 | 将本章草稿与 `ActiveIndex.confirmedReveals` 及最近 3 章 `resolvedProblems` 并列送入 `jev`，询问 `noul` 概率 `is_repeating_already_confirmed_reveal_or_argument`。即使正文换了完全不同的措辞与出场人物，只要语义上仍在复读已解决议题或重演公审，即以高置信告警拦截。 |
| **S-3** | **审校思考档位动态分流路由** | 已实施 | `AUDITING` 路由层 | 与 **P-4** 联动：综合文风自然度、一致性快检、车轱辘话检测与信息差快检概率，自动决策路由至 `auditor-medium` 或 `auditor-high`，并在升档时附带精确段落定位提示，提速同时减少漏检。 |
| **S-4** | **简历式旁白 & 金句/拍案瞬间裁判** | 已实施 | `STYLE_SCANNING` | 并发追加两题 `noul`：`is_bio_dump_exposition`（是否以旁白简历式硬塞设定或“他外号叫XXX”）与 `has_memorable_punchline_or_payoff`（高光章是否交付了有记忆点的反杀金句、情感钩子或概念奇观），前者高置信直接送修文，后者用于校准评分与高光章质量兜底。 |
| **S-5** | **跨卷 Dreaming 记忆重要度批量打分** | 已实施 | `DreamingStateMachine` | 面向 1000 章规模，在 `Dreaming` 离线阶段并发对候选历史实体、Wiki 观察条目与旧事件打 `score`（`long_term_salience` 1..5），自动区分“须晋升/保留在常驻索引的核心资产”与“应折叠归档至冷库的过气支线”，极大压缩 `Dreamer` 主推理窗口负担。 |

---

## 三、面向 1000 章+ 超长篇的 4 大瓶颈与分形架构规划（状态：已实施）

在 30 章尺度下尚不显眼、但推至 **300~1000 章** 必然引爆的 4 个结构性瓶颈及对应底座改造规划如下：

### 3.1 瓶颈一：一次性立项无法承载 1000 章 → 分形滚动立项（Fractal Rolling Genesis）

- **状态**：已实施
- **问题根因**：1000 章的剧情脉络、新地图、新势力与中后期伏笔不可能在开书前几轮对话里全部拍板；当前 `blueprint-machine.ts` 仅有开书 `genesis` 与被动改错/加脑洞的 `amendment`，缺少主动的**跨卷换图开新卷**周期状态机。
- **规划设计**：
  1. **开书只锁三层骨架 + 第一卷**：
     - 全书宪法（世界底层铁律 + 全局尺度天花板）
     - 模糊终局灯塔（5~10 个大阶段 `RoadmapPhase` 占位，只写宏观主题与阶段尺度上限，不写细纲）
     - **仅第 1 卷（60~100 章）** 的完整六层蓝图（本卷人物、舞台、势力、8~10 幕与 `TruthBible`）。
  2. **卷末换图二次立项周期（`INTER_VOLUME_GENESIS`）**：
     - 第 `V` 卷终章落库 → 自动触发 **卷级 Dreaming**，产出《第 `V` 卷资产负债表》（存活人物与心理演化状态、待结算旧债、未收跨卷长线伏笔、被破坏的旧格局、本卷宏观桥段指纹）。
     - 自动启动第 `V+1` 卷的**迷你编剧室 + 蓝图展开器**：承接《资产负债表》，引入新地图/新阵营/新配角，显式选择要在本卷回收的旧卷长线伏笔，并支持真人作者在卷间随时介入拍板（无人值守模式则由模拟作者确认）。

### 3.2 瓶颈二：`Extractor` 与覆盖率检查存在全表实体线性膨胀 → 作用域隔离（Scoped Active Roster）

- **状态**：已实施
- **问题根因**：当前 `src/pipeline/chapter-machine.ts` 在 `EXTRACTING_DELTA` 阶段将 `this.store.listEntities()` **全量**序列化注入 Prompt；到第 500 章积累 300~500 个实体时，仅实体清单就会突破 15,000 tokens，引发严重 Context Rot。同时 `CAST_COVERAGE` 若扫全库，会误把第一卷已退场的旧配角强行拉回第 800 章。
- **规划设计**：
  1. `EntityRecord` 扩展作用域元数据：`scopeVolume?: number`、`activeRegionId?: string`、`retiredAtVolume?: number`。
  2. 卷末 Dreaming 自动将不再随主角跨图迁徙的旧卷配角转入 `lifecycle = "dormant"`（保留完整档案供按需召回，但不占常驻上下文）。
  3. **`Extractor` 实体清单定长化**：彻底废除全量 `listEntities()` 倾倒，改为固定预算拼装：
     - 本章 `brief` 涉及的全部实体（100% 必含）
     - 当前卷 `active` 核心实体（上限 25 个）
     - 基于本章正文通过 FTS5 + Embedding 语义召回的可能提及历史实体（Top-15）
     - 无论写到第 50 章还是第 1000 章，`Extractor` 输入体积严格恒定。
  4. `CAST_COVERAGE` 仅统计 `scopeVolume === currentVolume && lifecycle === "active"` 的本卷阵容。

### 3.3 瓶颈三：超长跨度伏笔（第 30 章埋、第 650 章收）被挤出窗口 → 两级伏笔台账

- **状态**：已实施
- **问题根因**：`ActiveIndexSnapshot.activeForeshadowing` 硬上限为 12 条。超长篇运行到中后期，同时存在 30~50 条未回收伏笔时，跨度数百章的主线长伏笔容易被当前卷的局部伏笔挤出视野，长期沉睡直至彻底遗忘。
- **规划设计**：
  1. 伏笔按跨度与状态拆为两级逻辑池：
     - **`LongArcVault`（跨卷主线冷账本）**：存放 `priority === "main_plot"` 且预计回收窗口在未来卷的伏笔；**不占用每章 `ActiveIndex` token**。
     - **`ActiveArcForeshadowing`（当前幕热账本）**：仅保留当前幕计划 `mustPlant / mustHint / mustPayOff` 的 5~8 条伏笔。
  2. **定期唤醒机制**：在每次**卷末换图立项（`INTER_VOLUME_GENESIS`）**与**每幕滚动排片（`OutlineDryRunner`）**启动时，由宿主动检索 `LongArcVault` 中“临近回收窗口或超过 50 章未呼应”的长线伏笔，强制挑选 1~2 条挂载到新卷/新幕的热账本中（埋暗线呼应或正式回收）。

### 3.4 瓶颈四：百章级宏观桥段结构同质化 → 卷级结构指纹防重演

- **状态**：已实施
- **问题根因**：当前 `RepetitionGuard` 只回看最近 6~8 章的开篇、收尾、道具与动作标签，防得住相邻章节撞车，防不住“第 1 卷用‘秘境大比 + 内鬼陷害’，第 3 卷换张地图又演一遍，第 6 卷再来一遍”。
- **规划设计**：
  1. 在 `VolumeSummaryRecord` 与 `ArcSummaryRecord` 中新增结构化指纹字段 **`archetypeSignature`**（记录本卷核心结构原型、主要冲突机制、反派手法标签、核心爽点兑现形态）。
  2. 在 `INTER_VOLUME_GENESIS`（新卷立项）与新幕排片时，自动向 `WritersRoom` / `BlueprintLayerExpander` 注入最近 2~3 卷的 `archetypeSignature` 黑名单，硬要求新卷切换不同的冲突模型与叙事爽感组合，保证 1000 章长程新鲜感。

---

## 四、实施前置依赖与建议排期（状态：已实施）

1. **前置依赖**：待当前 v6.5 30 章实测验收闭环，并先完成核心耦合模块解耦（拆分 `role-runner.ts`、`sqlite-store.ts` 与 `compiler.ts`），避免继续在巨型单文件里叠加复杂度。
2. **建议推进顺序**：
   - **Phase v7.0（提速与 System One 扩展）**：先落地 **P-1（审校/抽取并行）+ P-3（段落并行修文）+ P-4/S-3（jev 审校分流路由）+ S-1/S-2（文戏节奏与车轱辘话检测）**，把单章耗时从 ~3.5 分钟压到 ~1.5~2 分钟，大幅加速后续压测迭代。
   - **Phase v7.5（1000 章分形底座）**：落地 **3.1 分形换卷立项 + 3.2 实体作用域与 Extractor 定长召回 + 3.3 两级伏笔冷热账本 + 3.4 卷级桥段指纹防重演**，并通过跨卷（如 2~3 卷模拟）压力测试验证 1000 章恒定上下文体量与零遗忘闭环。

---

## 五、基于 v6.5 三路盲审补充的工程加固（状态：已实施）

1. **`Dreamer` 不可逆死亡单调锁 + 分镜级生死硬断言**：`commitDreamingRun` 严禁将已 `deceased` 实体降级改回 `dormant/active`，且强制 `exists_status` 5 值枚举；`PLANNING_BEAT` 确定性剥离被误排进 `participantIds/focusCastIds/povEntityId` 的 `deceased` 角色；顺带修复 `volume_summaries` 插入语句参数列数 Bug。
2. **人物招牌道具/动作口癖自动冷却（`src/context/repetition-guard.ts`）**：自动扫描最近 6 章，将跨 `>= 4` 章高频打卡的非人名 3~4 字招牌短语（如“黄铜怀表”“怀表咔哒”）自动写入禁用清单并注入 `authorSceneMemo`，消除 30 章内十余次机械打卡感。
3. **高同构角色名防串名 + 阵营归属置顶**：立项与扩员强约束禁止高度同构句式/前缀命名（防同类 ID 串名）；`ContextCompiler` 从 `belongs_to` 读取所属阵营与门派一并置顶标明，并向 `Director` 申明独立阵营密谋场景禁止错派敌对角色。
4. **宿主机确定性古时辰与 `HH:MM` 换算（`formatElapsedMinutesToChineseShichen`）**：小时级副本在 `authorSceneMemo` 中直接给出宿主机精确计算的 `HH:MM`、剩余分钟数及严格对应的传统时辰刻度（如 `09:45 -> 巳初三刻`，`10:00 -> 巳正整`），彻底消除模型心算错位。

---

## 六、百章 / 千章级测评扩展规划：金字塔分层增量测评与跨幕自纠偏（状态：规划中 · 未实施）

> 详细架构与数据契约见 `docs/09-objective-evaluation-system.md` 第 7 节。

针对 100 章 ~ 1000 章长篇无法每次从头全书通读与人工逐章验收的问题，规划下一阶段在现有 `EvaluationStateMachine` 基础上补齐四项能力：
1. **增量幕评（Arc Eval）+ 卷级合议（Volume Eval）**：与 `Dreaming` 同频（每 10~12 章），三席位异构外脑仅通读本幕新章（成本恒定 $O(1)$），沉淀全书《质量心电图》并在单幕崩盘时提前报警止损。
2. **横向局部 × 纵向实体/伏笔生命线切片审计（`Lifeline Audit`）+ 跨幕套路指纹账本**：用纯代码全库扫描 + 抽检核心实体/道具/超期伏笔的全书关键出场切片（~2000 字/对象）替代百万字重读，兼顾跨 400 章防穿帮与跨百章防套路疲劳。
3. **10 分钟人类主编巡检包（`EditorInspectionPack`）**：自动汇总质量心电图、2 处红灯切片 + 2 处高光切片 + 2 章随机首尾盲抽以及弧光/伏笔/红线里程碑对账单，供真人 10 分钟掌控百章成色。
4. **跨幕动态纠偏令（`NextArcSteeringPatch`）**：将增量幕评实锤的打卡词、同构剧情公式与沉睡伏笔蒸馏为下一幕的 `Director` 避重与 `StyleScanner` 冷却补丁（不污染 `Constitution`），实现每 10 章由异构外脑自动拉回航向的长程防腐烂闭环。
