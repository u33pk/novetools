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
2. **人物招牌道具/动作口癖自动冷却（`src/context/repetition-guard.ts`）**：自动扫描最近 6 章，将跨 `>= 4` 章高频打卡的非人名 3~4 字招牌短语（如“黄铜怀表”“怀表咔哒”）形成候选；后续由三层叙事指纹区分有效回扣与无新增效果的机械复读。Writer 只接收结构避重，具体词根扫描保留在后置审校，避免禁词表诱导换皮。
3. **高同构角色名防串名 + 阵营归属置顶**：立项与扩员强约束禁止高度同构句式/前缀命名（防同类 ID 串名）；`ContextCompiler` 从 `belongs_to` 读取所属阵营与门派一并置顶标明，并向 `Director` 申明独立阵营密谋场景禁止错派敌对角色。
4. **宿主机确定性古时辰与 `HH:MM` 换算（`formatElapsedMinutesToChineseShichen`）**：小时级副本在 `authorSceneMemo` 中直接给出宿主机精确计算的 `HH:MM`、剩余分钟数及严格对应的传统时辰刻度（如 `09:45 -> 巳初三刻`，`10:00 -> 巳正整`），彻底消除模型心算错位。

---

## 六、百章 / 千章级测评扩展：金字塔分层增量测评与跨幕自纠偏（Phase 1 已实施 · Phase 2 规划中）

> 详细架构与数据契约见 `docs/09-objective-evaluation-system.md` 第 7 节。

针对 100 章 ~ 1000 章长篇无法每次从头全书通读与人工逐章验收的问题，在现有 `EvaluationStateMachine` 基础上补齐四项能力：
1. **增量幕评（Arc Eval，已实施 ✅）+ 卷级合议（Volume Eval，Phase 2 ⏳）**：与 `Dreaming` 同频（每幕 8~12 章），三席位异构外脑仅通读本幕新章（成本恒定 $O(1)$），沉淀全书《质量心电图（Quality ECG）》并在幕末自动反哺下一幕。
2. **跨幕套路指纹账本（已实施 ✅）× 纵向实体/伏笔生命线切片审计（`Lifeline Audit`，Phase 2 ⏳）**：跨幕累加《套路指纹账本》自动传入后续增量盲审识别长程审疲；Phase 2 将进一步补齐 FTS5 单实体/单伏笔跨百章生命线切片抽检。
3. **10 分钟人类主编巡检包（`EditorInspectionPack`，Phase 2 ⏳）**：自动汇总质量心电图、2 处红灯切片 + 2 处高光切片 + 2 章随机首尾盲抽以及弧光/伏笔/红线里程碑对账单，供真人 10 分钟掌控百章成色。
4. **盲审反哺写作双闭环（Phase 1 已实施 ✅）**：
   - **向前纠偏（`NextArcSteeringPatch` + `CanonicalDetailLocks`）**：每幕增量盲审自动蒸馏高频原创口癖冷却词（受实体名免疫保护）、同构套路禁令、沉睡支线唤醒提醒，以及书级细粒度物理钉子 `CanonicalDetailLocks`（肢体左右、楼层、硬数字、伤位、失语/道具态），置顶注入后续所有章节的 `OutlineDryRunner / Director / Writer / StyleScanner / Auditor`；
   - **向后分级外科修复（`ArcSurgicalRepair`）**：A 级局部字面/物理硬伤（左右臂写反、楼层数字错、逐字复读）经隔离 `StyleEditor` + `applySafeStyleReplacements` 在单点 ACID 事务（`applySurgicalChapterPatchInTx` + `export_outbox`）内自动局部擦净（单幕上限 `<= 8` 处）；B 级结构性因果硬伤（吞悬念、时间线断裂）幕末自动写入 `pendingDiegeticBridges`，中段打包为 `StructuralRepairTicket` 整改工单，严禁硬字面糊弄或推翻整章重写。

---

## 七、口癖换皮、补丁味与叙事饱和整改（代码已实施 · Ch.28 已恢复提交，完整六章验收仍未通过）

T-04 v2 实测确认：字面冷却会被换皮绕过，局部自由润色会制造“林小满把林小满”式补丁事故，且 Dreaming 回看窗口曾被误用为增量幕评区间。现完成以下通用底座修正：

1. **三层叙事指纹**：形态族只产候选，System One 判断语义功能与场景结构是否重复且无新增效果；Writer 仅接收结构避重，不再背全书禁词表。
2. **`SceneDescriptionPlan`**：每镜明确 `close_up / selective / skeletal / ellipsis`、唯一焦点、读者可推断项、必须留白项与 `stopWhen`，从上游控制叙事饱和度，不再靠加强定语正则。
3. **分级修复**：L1 客观局部补丁、L2 单场景文学修复、L3 结构重规划；`MINOR_REVISION` 不再默认整章重写。
4. **事实锁验真与分层**：评论只能进套路账本，客观锁必须有原文证据；同主体冲突事实用时间窗口 supersede。
5. **幕评按新章续接**：彻底解耦 Dreaming 回看窗口，禁止重叠重读污染心电图与套路账本。
6. **欠账生命周期**：`NarrativeObligation = open → scheduled → addressed → resolved / intentionally_abandoned`，排片、提交与幕评各负其责。
7. **修复与 Canon 同步**：任何补丁/场景修复必须重新通过风格/语义检查、`Extractor + Verifier` 后复用单事务章节提交，严禁只改正文与 hash。
8. **返工预算与候选恢复（Ch.28 故障补丁）**：修订/重排计数全章累计，人工闸门不得清零；`candidateHistory` 保留各轮正文与审校证据，闸门恢复最佳候选；结构问题直接重排，minor-only 禁止自动整章重生。测试脚本不得通过硬编码 `retry_replan` 无限重开预算。
9. **DirectorBriefGate（代码已实施，多模型复测与首轮校准已完成）**：新增 `VALIDATING_BRIEF`、核心 `SceneAction`、Delta/欠账场景映射、物品位置与身体部位检查、伏笔窗口与禁入实体检查。`briefRepairCount <= 2`，失败恢复最佳 brief 且不得进入 Writer；现有 12 份故障 brief 已回测，动作夹具与状态机测试通过。

首轮 OpenCode Go 六章 A/B 已因 Ch.28 返工失控主动停止，不能计为验收。故障复现测试已通过；真实 Ch.28 独立副本随后以 3 次规划、2 次结构重排、0 次局部修订在约 22 分钟后安全停在 `NEEDS_HUMAN`，恢复 2077 字较优候选且未提交新 Canon，证明有界停止生效但不代表文学质量通过。后续双 Director 六章实验已执行，Ch.28 已恢复提交，但 Ch.14 仍未通过，完整六章验收未达标，不启动第三轮 30 章全量压测。

---

## 八、DirectorBriefGate 首轮实测校准与选型（已实施 · 保留 GLM）

- 三模型两章真实状态机测试已完成，均在 Writer 前停止且未写 Canon；测试脚本的预期停止信号已正确回收，原 `execution_error` 不是模型失败。
- 首轮暴露并修复了人名误禁、延期字段漂移、伤位主体误查和物品移交绕过位置检查。同一原始响应在修正规则下回放通过，未重复调用 Director。
- System One 已保存 `semanticReviewStatus / semanticSignals`，但实测对公寓地点错标的置信度不足，不得将无告警视为无矛盾。
- GLM/Grok/Kimi 没有候选在两章都稳定胜出；Ch.28 一席评审流中断，且评审指控必须与最终 JSON/数据库交叉核对。因此 **Director 继续保留 GLM 5.3，Writer 继续保留 DeepSeek V4.1 Flash**，不凭单章均分换型。
- 舞台/权限可行性、多人余波核心响应人、未来身体事实锁仍未补齐；双 Director 六章实验已完成但未获推广证据，完整六章正文验收仍未通过。完整证据和后续边界见 `docs/13-director-brief-gate-validation.md`。

---

## 九、高风险双 Director 实验（已实施 · 六章实测不支持默认启用）

新增默认关闭的“主 Director + 挑战者”机制：高风险章双候选并行、独立门禁、字段验真复核与 `SELECTING_BRIEF` 整份择优。双方可用默认保留 GLM，双方不可用禁止进入 Writer；候选有独立预算和 checkpoint，恢复只重试失败候选。普通章节继续单 GLM，不追求挑战者采用率。实验复用同一 GLM 主候选和 DeepSeek Writer，最终 brief 与预算相同则复用正文并标记，避免随机波动和重复成本。规范见 `docs/14-director-challenge.md`。

六章实测中挑战者采用数为 0，五章复用正文，第 14 章两组均未提交，完成版可比正文对为 0。双候选规划约 85.5 分钟、107.2 万 token，单 GLM 约 13.0 分钟、29.9 万 token，未证明收益足以覆盖成本。因此默认继续关闭，不进入规模生产；第一章恢复漏验与失败草稿展示问题均已修正并重验。

---

## 十、v8 演进规划入口：500+ 章分形大纲闭环与跨模型硬契约（已实施 · 详见 docs/08 第 12 节）

针对 500+ 章长程大纲暴露的规划断层（16~30 章后无幕生成器与未接线的跨卷立项）、滚动排片上下文失明、缺少计划↔实际幕末对账、`amendment` 跳过门禁残留旧卡/旧幕，以及跨模型软契约导致的语义漂移问题，已定稿 **方案 A（分形骨架 + 卷/幕滚动闭环 + `pi-schema` 硬契约 + 宿主受控 `OutlineRegistry` + 独立 `outlinePlanner` 角色）**。

- **完整可执行架构、状态机流转、Schema 契约、开发期低成本模型配置（`opencode-go/deepseek-v4.1-flash`）与 4 批次实施路线**：详见 **`docs/08-outline-and-genesis-v2.md` 第 12 节**。
- **`blueprint_runs` 生命周期与互锁同步说明**：详见 **`docs/05-genesis-and-amendment.md`**。

---

## 十一、长程规划可信闭环整改（v8.2）

- Delta 通过 `fulfillsMilestoneIds` 绑定父里程碑；幕/卷对账要求完整目标状态匹配，全部未决债务持久保存，卷级验收未通过不得换卷。
- `PlanningCanonSnapshot` 按当前相关性和新鲜度编译，所有数组有界，最终 Token 超预算直接阻断；Lookahead 仅写隔离候选，源章节 hash 变化即失效。
- 复杂度正则评分退役，改为 System One 工作流分诊与通用 `solo_progression_v1`；完整对抗编剧室只服务公平推理和多方红队需求。
- 通用有序成长、关键事件、地图发现/通行、全书里程碑审计与独立语义审计已接入。T-07 仅作为书级数据验证这些能力，不使用专属代码分支或 Skill。


---

## 十二、规划语义结构化与 System One 边界（v8.3）

System One 在规划链中只承担两类工作：把换词的新旧主题映射到候选 ID，以及输出风险信号供独立 auditor 分流。概率本身不是事实，也不是 PASS；无法归一或低置信时进入复核。

代码负责状态外键、知识/相遇历史、读者/人物揭示生命周期、结构时间、候选 hash 与提交策略。独立 auditor 负责关键事件功能、人物决策依据、状态连续和揭示重播，并必须给出章号、字段路径与证据；格式非法或路径越界的问题按 blocker 处理，不能静默丢弃。

正则继续服务 JSON/ID/引文/标点/客观文本统计，但不再决定题材、生死、揭示、关系、动作和道具事实。旧时间文本只在 `legacy-time.ts` 迁移边界解析。

开书、跨卷、滚幕与 Lookahead 共享 `outline-candidate-gate`。所有已知 blocker/warning 默认阻断；人工 override 仅处理当前 warning fingerprint 并留痕。T-07 严格模式禁止 override，使用带 runId 的 `OutlineProjectionState`，最终 PASS 仅表示规划投影通过，不表示正文质量通过。

---

## 十三、宿主状态机、轻量章卡与分离门禁（v8.4 · 已实施）

针对 v8.3 单次巨型嵌套章卡导致的自激结构错误、整章重写踩踏与单预算耗尽问题，v8.4 落实**“宿主当状态机、模型做编剧”**架构重构（详见 `docs/08-outline-and-genesis-v2.md` 第 12.11 节）：

1. **轻量章卡 + 宿主状态机（`src/outline/planning-state.ts`）**：大纲章卡退出微观 `planningEvents` / `actorDecisions` / `keyEventRealization`（留给单章 `Director` / `CharacterChoiceSimulation`），仅保留目标增量、`requiresCharacterSim`、`shockType`、`keyEventKey` 与 `keyEventBeatNote`；前态 `fromState / fromStateKey` 由纯函数 `hydrateAndProjectPlanningState` 基于 `currentFacts + historicalCards` 自动接续（保留轨道首建的描述性 `fromState`），`knowledge` Delta 成为人物认知唯一权威源并自动派生 `revealTopics[].characterStages`，`revealUpdates` 只管读者轨。
2. **单阶段有界多轮会话（`ScopedAgentSession`）**：在 `src/agents/agent-invoker.ts` 引入带检查点回滚的单阶段多轮会话（开书 `LayerExpander` 2 轮拆解、单幕 4 章/批 `OutlineDryRunner` + Stage 1 修复）吃满 Prompt Cache，同时保留跨章/跨阶段真隔离，并挂载 `onSchemaFailure` 诊断落盘。
3. **双阶段预算分离 + 白名单字段级 Patch（`src/outline/card-patch.ts`）**：Stage 1 确定性结构门禁先用同会话字段级 Patch（最多 3 轮）清零全部 blocker 与不可驳回 warning（含 `ACTION_COOLDOWN_VIOLATED`），清零后才进入 Stage 2 独立幕末五靶点语义复核（v8.5 起含 `world_medium_drift`）+ 干净隔离 `OutlineCardPatcher`（最多 4 轮复核 / 3 轮 Patch，可见违规章与邻接章完整 JSON，严禁整章重写与浅合并复活旧字段）。
4. **O(1) 规划快照校准**：`PlanningCanonSnapshot` 将 `keyEventPolicies` 裁剪至当前卷/章窗，默认常数硬预算从 `4500` 校准至 `7500 tokens`，确保反派与核心舞台不被过度压缩截断。

---

## 十四、v8.5 冲突引擎轮换与混合文风渲染生产流水线（已实施 · 指针）

1. **大纲层去单调与防串味（v8.5 Step 1，已落地）**：`src/outline/conflict-engine.ts` 实现 9 类 × 3 宏观族冲突引擎冷却轮换与结局极性均衡，`ReaderContract.diegeticGrammar` 全程透传至 `PlanningCanonSnapshot`，Stage 2 新增 `world_medium_drift` 靶点防跨界串味与非调查幕误伤；后续 Step 2 外部冲突核种子库与幕/卷级投机流水线（Rebase Gate）规划详见 `docs/08-outline-and-genesis-v2.md` 第 13–14 节。
2. **正文层混合文风渲染生产流水线（`RENDERING_STYLE` / `src/rendering/`，已落地）**：采用“本地 14B LoRA 多路语感种子 + 受限整合器（四不准契约）+ 纯代码 L0 / `JEV-1.14` / 只读原子事实三闸门”架构（默认 `mode="off"`，支持 `seed_integrated / select_first_with_fallback / local_only`），已在 `style_zhanghui` 与 `style_intimate` 双 LoRA 多章连写中完成端到端集成验证，详见 `docs/19-hybrid-style-renderer-pipeline.md`。
