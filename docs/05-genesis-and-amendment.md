# 05. 可重入的引导结晶、设定变更与前文冲突重审状态机

> **v2 / v8 升级说明**：
> - 开书立项与大纲引擎的完整数据契约（`StateDelta` 一等公民、六层立项产物、`romance_v1` 题材节拍包、全提案制与确定性门禁 `GenesisSlotGate` / `SAMPLING_PROSE` / `DRY_RUNNING_OUTLINE`）详见 **`docs/08-outline-and-genesis-v2.md`**。
> - **v8 迭代方案（500+ 章分形骨架、卷内滚幕 `arc_planning`、跨卷 `inter_volume_genesis` 全接线、幕末对账、`amendment` 必经门禁与 `ConstitutionPatch` 铁律保护）** 详见 **`docs/08-outline-and-genesis-v2.md` 第 12 节**。
> - 本文档维护跨全书生命周期的 `blueprint_runs` 状态机框架、互锁与冲突重审规范。

## 1. 设计目标与定位

超长篇小说创作的真实工作流不是“开书填一次表，然后闭眼写 1000 章”，而是贯穿全书生命周期的**可重入闭环**：
1. **开书前立项（`mode = "genesis"`）**：支持 **`proposal_first`（全提案制 + 一键确认，默认）**、**`autopilot_test`（全自动测试基准）** 与 **`guided`（多轮精雕）** 三种交互模式，把作者脑中零散的灵感或一句话种子，扩展并经确定性门禁校验后结晶为系统可执行基线（`valid_from_chapter = 0`）。
2. **中途随时重入（`mode = "amendment"`）**：作者写到第 `N` 章时突发新脑洞、收到编辑整改意见、或单章 `NEEDS_HUMAN` 触发底层设定重塑，系统可随时切入本子状态机，**强制重审与第 `1..N` 章已提交事实（Canon）及已观测状态轨迹（`observedDeltas`）的兼容性**，经显式决策并原子提交后再恢复创作。

---

## 2. 如何发掘“为了这盘醋包的饺子”（全提案制与自由发挥规范）

直接让写手填写复杂世界观表单会导致敷衍或流于套路。v2 采用**全提案制优先（Proposal-First）+ 确定性槽位补全**，同时保留 `guided` 多轮追问模式：

1. **默认工作流（`proposal_first` / `autopilot_test`）**：
   - 作者只需提供任意粗细的种子（哪怕只有一句话或题材关键词），`IdeationAgent` 立即产出 **3 组差异化提案（Pitch A/B/C，附推荐项及各自确立的全书时间跨度总盘子 `TimeHorizonSpec`）**，选定后由 `CrystallizerAgent` 自动展开 L0~L4 全套设定与默认题材节拍（首包 `romance_v1`）。
   - **允许 LLM 自由发挥并显式溯源**：所有条目必须标注 `ProvenanceTag`（`author_given` | `agent_proposed` | `agent_embellished` | `template_default`）。`author_given` 为不可侵犯硬约束；`agent_embellished` 允许模型在 `creativeLiberty = "expansive"` 下主动丰富人物反差、过往渊源、生活圈配角生态与多场景细节，并在 Pre-flight 白皮书中分栏展示供一键采纳或局部替换。
   - **无人值守模式（`autopilot_test`）的模拟作者讨论铁律**：**严禁在无人值守模式下用硬编码直接跳过讨论或盲选默认项**！凡是需要作者参与讨论或拍板的节点，系统必须启动独立隔离的 **`SimulatedAuthorAgent`（模拟作者代理）**：
     - 在 `PROPOSING_PITCHES` / `IDEATING` 阶段，由 `SimulatedAuthorAgent` 审视 3 组提案、时间跨度是否符合常识、配角生态是否单薄，与 `IdeationAgent` 进行多轮模拟讨论并提出补充/调整指令后拍板选定提案；
     - 在 `SAMPLING_PROSE` 阶段，由 `SimulatedAuthorAgent` 以挑剔人类读者的视角审读试笔样章手感（是否太冷、是否满纸风景/心理说教），给出反馈直至达标；
     - 在 `RESOLVING_CONFLICT`（含时间预算偏离触发的 `amendment`）与 `PREFLIGHT_REVIEW` 阶段，同样由 `SimulatedAuthorAgent` 主持协商并作出三选一裁决与最终签字，完整留痕 `dialogueHistory`，以此真实检验无人值守模式的决策与自愈上限。
   - 无论哪种模式，**严禁跳过** `GenesisSlotGate`、`SAMPLING_PROSE` 与 `DRY_RUNNING_OUTLINE` 三道硬门禁。
2. **四个必挖与必检维度**：
   - **找“醋”与读者契约（`ReaderPromise`）**：核心情绪回报、1~3 个高光名场面、读者追更的核心驱动力。
   - **找“雷”并正向配对（`Taboo + PositiveDirective`）**：每条负向禁区必须配对一条正面替代写法，防止大模型因禁令过多而僵死不敢推动剧情。
   - **倒推“包饺子的皮和馅”（`Load-Bearing Rules` + `StateDelta` 预算）**：反向锁定保住核心爽感/心动感必须存在的人物欲望/恐惧/误区、题材核心 Facet 轴及各幕 `requiredDeltas`。
   - **文风与意象分离（`StyleDNA` vs `MotifBudget`）**：`StyleDNA` 只定义叙述距离、句法与对白比；具体环境/道具意象严禁写死在指南中，统一进入 `MotifBudget` 冷却管理。

---

## 3. 模糊概念 → 确定性数据的结晶管线

模糊对话、一句话种子、编辑批注**严禁直接写入正式库**，必须通过 **`GenesisSlotGate`（废除 LLM 自评 `readyToCrystallize`）**、`SAMPLING_PROSE` 样章校准与 `DRY_RUNNING_OUTLINE` 预演检查后，遵循 **“远粗近细 + 状态变化驱动”** 原则编译：

1. **口语偏好 → `author_profile` + `constitution`（`500~1200 tokens`）**
   - 压缩剥离修辞与具体意象，只留可被 `Auditor` 逐条核对的硬法则、尺度标尺（`scale_anchors`）、主角底线与纯语法层 `StyleDNA`。
2. **核心机制 → 动态 `facet_registry`（含尺度治理与题材节拍）**
   - 自动注册题材节拍模板所需的 `requiredFacetSeeds`（如 `romance_v1` 的 `intimacy` / `trust` / `romantic_tension` / `emotional_guard`）以及自定义题材机制 Facet，并同时结晶 `scaleGovernance`。
3. **灵感构想 → “远粗近细”宏观路线图（`TimeHorizon` + `StateDelta` 驱动）**
   - **`book_roadmap` & `NarrativeSpine`（远粗）**：全书母题、终局意向、**全书故事时间总盘子（`TimeHorizonSpec`，由作者指定或按题材常理提案确认）** 与基于 `GenreBeatTemplate` 百分比区间的阶段骨架，**严禁在开书前写死几百章后的细纲**。
   - **`volume_plans` / `arc_plans`（近细）**：当前即将开写的卷（Vol 1）与幕（Arc 1..2）必须声明入/出幕状态快照、**`timeSpanBudget`（时间跨度与起止日历坐标）**、`requiredDeltas`、`emotionCurve` 与 `stageRotation`（>=6 舞台目录）；幕长由变化量反推且上限 `<= 12` 章。
4. **基线实体、三层角色生态与种子伏笔**
   - `genesis` 模式下，核心角色（3~4 人深度卡）+ **常驻生活圈生态配角（`>= 4` 名轻量 `supporting`/`minor` 角色）**、>=6 个物理舞台、`MotifBudget` 与种子伏笔写入 `valid_from_chapter = 0`；
   - `amendment` 模式下，新增设定与实体以 `effective_from_chapter = N + 1` 生效。

---

## 4. 硬性纳入状态机：`blueprint_runs` 与全局互锁

本阶段不是外置辅助脚本，而是**纳入系统核心状态机进行硬性管控**：

```text
[INIT] (mode: "genesis" | "amendment" | "inter_volume_genesis" | "arc_planning", triggerSource: "author" | "editor" | "escalated_human" | "time_budget_drift" | "arc_reconciliation_drift", interactionMode: "proposal_first" | "autopilot_test" | "guided", baseChapter: 0 | N)
   │
   ├── arc_planning (卷内滚幕) ──► [PLANNING_ARC] ──► [SLOT_GATING] ──► [DRY_RUNNING_OUTLINE] ──► [AUDITING_OUTLINE_SEMANTICS] ──► [COMMITTING_BLUEPRINT] ──► [COMMITTED]
   │                                      └─ Stage 1 确定性门禁（同会话字段级 Patch <=3 轮，清零 blocker 与不可驳回 warning 后才进 Stage 2）+ Stage 2 独立五靶点语义复核（含 `world_medium_drift`）与隔离 Patcher（<=4 轮复核 / 3 轮 Patch），未解决则 [NEEDS_HUMAN]，禁止带病落库
   │
   ├── guided / amendment ───────► [IDEATING] (多轮深度追问 -> AuthorIntentDelta)
   │                                  │
   └── proposal_first / autopilot ──► [PROPOSING_PITCHES] (System One 语义分诊 + 产出 3 组差异化提案与时间跨度 -> 选定/SimulatedAuthor 协商调整)
                                          │
                                          ├── (重立项 complexityTriage == "writers_room") ──► [WRITERS_ROOM] (<=2轮对抗编剧室：Showrunner + 势力军师 + 盲测侦探 -> TruthBible)
                                          │                                                       │
                                          ▼◄──────────────────────────────────────────────────────┘
                                      [EXPANDING_LAYERS] (2 轮 ScopedAgentSession：Turn 1 铁律/Facet/实体/种子事实 -> Turn 2 基于真实 ID 展开 Roadmap/卷幕/伏笔，含 worldMediumAnchor + TimeHorizon + 三层人物生态 + 批量角色 loadout + StyleDNA + MotifBudget)
                                          │
                                          ▼
                                      [SLOT_GATING] ★ 确定性 GenesisSlotGate 硬检验（不足自动补全回流）
                                          │
                                          ▼
                                      [SAMPLING_PROSE] ★ 试写 800~1200 字高光样章 + 风格/SimulatedAuthor 审读校准
                                          │
                                          ▼
                                      [DRY_RUNNING_OUTLINE] ★ 单幕 ScopedAgentSession（4 章/批）生成轻量章卡 + 宿主状态机自动回填前态与单源派生人物揭示 + Stage 1 确定性门禁（<=3 轮同会话字段级 Patch 清零 blocker 与不可驳回 warning）
                                          │
                                          ▼
                                      [AUDITING_OUTLINE_SEMANTICS] ★ 独立幕末五靶点语义复核（注入宿主编译的世界与知情快照及 `diegeticGrammar` 行动契约）+ 干净隔离字段级 Patcher（<=4 轮复核 / 3 轮 Patch）；未解决 blocker/warning 进 NEEDS_HUMAN，override 仅留痕处理当前 warning fingerprint（严禁 T-07 严格模式 override）
                                          │
                                          ▼
                                      [CRYSTALLIZING] (编译正式结构化草案)
                                          │
                                          ▼
[REAUDITING_CANON] ★ 强制必经门禁（amendment 核对 1..N Canon、时间预算偏差与 observedDeltas；genesis 核对内部自洽）
   │
   ├── COMPATIBLE / SOFT_NOTES ──────────────────────────► [PREFLIGHT_REVIEW]
   │                                                              ▲
   └── HARD_CONFLICT (列出精确冲突章节、时间偏差、冲突事实与影响半径) │
            │                                                     │
            ▼                                                     │
      [RESOLVING_CONFLICT] (人类或 SimulatedAuthor 三选一协商裁决)   │
            ├── 1. revise_proposal (调整大纲跨度/重排后续节拍) ─────► 回流 [IDEATING]/[EXPANDING_LAYERS]
            ├── 2. diegetic_bridge (不改 1..N，在 N+1+ 编排圆谎/过渡桥段) ──┘
            └── 3. controlled_rewind_or_retcon (受控回滚至 K-1 章 / 显式重写队列)
                     │
                     ▼
             [PREFLIGHT_REVIEW] (分栏白皮书：author_given vs agent_embellished + 影响半径；autopilot_test 由 SimulatedAuthor 核验签字)
                     │
                     ▼
             [COMMITTING_BLUEPRINT] (单个 ACID 事务落库 + 失效旧 chapter_runs + Outbox 投影)
                     │
                     ▼
                  [COMMITTED]

★ 任意活动状态收到 AbortSignal：
   ├── 保留当前对话与结晶进度至 blueprint_runs staging ──► [PAUSED]
   └── 用户放弃本次修改 ─────────────────────────────────► [ABORTED]（主库与原创作进度零污染）
```

---

## 5. 中途重入的三大硬性保护机制

### 5.1 全局互锁：创作让位于蓝图变更（含时间跨度/节奏偏离自动触发）
- 一旦存在未终结（非 `COMMITTED` / `ABORTED`）的 `blueprint_run`（`amendment` 模式）：
  - 若当前有正在跑的 `chapter_runs`，通过 `AbortSignal` 安全暂停在最近检查点；
  - 书级调度器进入 `BLUEPRINT_LOCKED`，**禁止启动或推进任何新章的 `DRAFTING` / `COMMITTING`**，直到本次设定变更完成或显式取消。
- **时间预算/滚动排片偏离自动拉起重入**：
  - 当进入新幕前的滚动排片（Rolling `OutlineDryRun`）或单章落库后，系统检测到**实际故事时间消耗与 `VolumePlan.timeSpanBudget` 严重偏离**（例如剩余章数已兜不住剩余时间跨度、或某事件耗时远超预设导致后续幕前提失效），**严禁静默顺延**，必须自动置为 `BLUEPRINT_LOCKED` 并拉起 `blueprint_runs(mode: "amendment", triggerSource: "time_budget_drift")`，进入讨论设定/变轨重审节点（`IDEATING` / `RESOLVING_CONFLICT`），决定重写、圆谎还是修改后续大纲。

### 5.2 前文冲突重审（`REAUDITING_CANON`）
由 `CanonReAuditor` 联合确定性校验器对拟议变更做三层扫描：
1. **L1 铁律与 Facet 兼容性**：新规则/新题材机制是否与既有 `world_laws` / `protagonist_core` 冲突？
2. **L2 时序事实与伏笔冲突**：新要求涉及的角色是否已在第 `X` 章 `deceased`？关键道具是否已毁/已易主？是否破坏已埋设或已回收的 `foreshadowing_ledger`？是否造成地理/时间线跳变？
3. **L0 近期及强相关原文抽检**：通过 Tier A/B 检索调出强相关历史章节切片，防止语义层暗冲突（例如早期某章明确写死“主角绝不入朝为官”，编辑中途要求改走朝堂权谋线）。

输出 `CanonConflictReport`：每条硬冲突必须附带 `conflictingChapter`、`evidenceQuote` 与 `blastRadius`（受影响实体/伏笔/后续幕纲清单）。

### 5.3 陈旧草稿失效、未来大纲清理、铁律保护 & 受控时序回滚
1. **强制失效陈旧单章缓存、跨卷宏观锚定与断点直续**：
   - `amendment` 必须走增量 `SLOT_GATING` 与受影响未来幕的 `DRY_RUNNING_OUTLINE`，禁止跳过门禁直接落库。
   - `inter_volume_genesis` 启动时强制读取并注入 `BookRoadmap.phases` 对应阶段的标题、目标、尺度上限与后续远期卷预留禁区（防跨卷偏题或提前撞车远期卷），展开时实时对齐当前阶段章数/天数预算；若在 `REAUDITING_CANON` 触发 `revise_proposal`，`autopilot_test` 闭环重展并带防死锁兜底；编剧室第 2 轮盲测未收敛时强制补跑终稿盲测复验。
   - `BlueprintStateMachine.resumeFromDryRun(runId)` 统一支持 `genesis`、`inter_volume_genesis`、`arc_planning` 三类流程从检查点续跑 `DRY_RUNNING_OUTLINE`：先规范化旧字段别名并重验槽位，且仅当已有 `dryRunCards` 与当前 `targetArcs` 章节范围精确一致时复用（`selectPitch` 在 Pre-flight 重展新草案时主动清空陈旧 `dryRunCards / dryRunReport / semanticAudit`），避免旧草案或截断章卡绕过门禁；调用方显式指定 `blueprintDepth: "light" | "writers_room"` 时严格锁定档位不被静默覆盖。
   - `inter_volume_genesis` 必须先取得上卷 `VolumeReconciliationReport(status="reconciled")`，确认全卷 Delta、里程碑、退出谓词和时间预算通过；缺报告、carryover 或 drift 均禁止换卷。Roadmap Phase 优先按新卷起始章范围匹配，不默认 Phase 序号等于卷号。
   - `COMMITTING_BLUEPRINT` 在同一 ACID 事务内，将所有未提交的历史 `chapter_runs`（`status IN ('PLANNING_BEAT', 'COMPILING_CONTEXT', 'DRAFTING', 'AUDITING', 'REVISING', 'PAUSED', 'NEEDS_HUMAN')`）强制标记为 `SUPERSEDED_BY_AMENDMENT`；**同时删除 `chapterNumber >= effectiveFromChapter` 的旧 `outline_chapter_cards` 与 `chapterRange[0] >= effectiveFromChapter` 的旧未来 `arc_plans`**（历史已写完幕只读保护，绝不篡改）。
   - **铁律显式 Diff 保护**：`amendment` 与 `inter_volume_genesis` 严禁整对象静默覆写 `constitution`，仅允许通过经作者/模拟作者批准的 `ConstitutionPatch` 增量合入。
   - 若采用了 `diegetic_bridge`（剧情圆谎方案），必须把“圆谎指令”强制注入第 `N+1` 章的 `ChapterBrief` 必达节拍，并同步重算后续未写幕的 `timeSpanBudget`。
2. **受控回滚至第 `K-1` 章（仅当作者/编辑执意推翻已提交第 `K..N` 章时）**：
   - 利用 `TemporalFact` 的 `[validFromChapter, validToChapter]` 时序窗口特性，在单事务内先将 `K..N` 章归档至 `canon_snapshots`（防误操作可恢复），随后精确撤销 `valid_from_chapter >= K` 的事实并重开 `valid_to_chapter >= K` 的旧窗口，清理 `>= K` 的时间线/梗概/衍生向量，并标记触发一次轻量 `Dreaming` 重建 `story_wiki` 与 `ActiveIndex`。
