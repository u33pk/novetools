# 05. 可重入的引导结晶、设定变更与前文冲突重审状态机

## 1. 设计目标与定位

超长篇小说创作的真实工作流不是“开书填一次表，然后闭眼写 1000 章”，而是贯穿全书生命周期的**可重入闭环**：
1. **开书前立项（`mode = "genesis"`）**：把作者脑中零散的灵感、偏爱的桥段和模糊偏好，引导并结晶为系统可执行的确定性数据（`valid_from_chapter = 0` 基线）。
2. **中途随时重入（`mode = "amendment"`）**：作者写到第 `N` 章时突发新脑洞、收到编辑整改意见、或单章 `NEEDS_HUMAN` 触发底层设定重塑，系统可随时切入本子状态机，**强制重审与第 `1..N` 章已提交事实（Canon）的兼容性**，经显式决策并原子提交后再恢复创作。

---

## 2. 如何发掘“为了这盘醋包的饺子”

直接让写手填写复杂世界观表单会导致敷衍或流于套路。`IdeationAgent` 采用**以醋推饺（Core-First Probing）**的引导策略：

1. **每次只问 1~2 个高信号问题，尽量给 A/B/C 对比选项**：降低空白页心理阻力，通过“二选一 / 挑刺修正”快速逼近写手真实品味。
2. **四个必挖维度**：
   - **找“醋”（Core Payoff & Hook）**：最想写出的 1~3 个高光名场面、核心情绪反差、读者追更到第 300 章仍欲罢不能的核心驱动力。
   - **找“雷”（Negative Constraints & Taboos）**：写手最反感的同题材桥段、主角降智/圣母/套路行为——反向锁定 `constitution` 的刚性禁区。
   - **倒推“包饺子的皮和馅”（Load-Bearing Rules）**：由 `IdeationAgent` 反向推理出保住该“醋点”必须存在的底层代价或力量/社会限制（例如“为保住智斗信息差爽感，必须锁死主角硬战力上限与能力代价”）。
   - **画像抽取（`AuthorProfile`）**：叙事视角与人称、单章目标字数、节奏偏好（快节奏强钩子 / 慢热群像）、情感线倾向、预计卷数与单卷篇幅。

---

## 3. 模糊概念 → 确定性数据的结晶管线

模糊对话、语音备忘、编辑批注**严禁直接写入正式库**，必须由 `CrystallizerAgent` 编译为结构化草案，遵循 **“远粗近细”** 原则：

1. **口语偏好 → `author_profile` + `constitution`（`500~1200 tokens`）**
   - 压缩剥离修辞，只留可被 `Auditor` 逐条核对的硬法则、尺度标尺（`scale_anchors`）、主角底线与文风禁令。
2. **核心机制 → 动态 `facet_registry`（含尺度治理）**
   - 将写手描述的奇葩或独特题材机制自动抽象为类型化 Facet（例如“用谎言换力量且透支信任度”→ 自动注册 `lie_debt`、`public_credibility` 及其变更约束），并同时结晶 `scaleGovernance`（全书天花板、单幕最大跨度与卷级上限锁），使 1000 章后的校验器依然可确定性拦住数值/战力通胀。
3. **灵感构想 → “远粗近细”宏观路线图**
   - **`book_roadmap`（远粗）**：全书母题、终局意向与大阶段方向，**严禁在开书前写死几百章后的细纲**。
   - **`volume_plans` / `arc_plans`（近细）**：当前即将开写的卷（Vol）与幕（Arc 1..2）的阶段核心冲突与开篇/转折钩子。
4. **基线实体与种子伏笔**
   - `genesis` 模式下，开书已存在的角色、起始地图节点、初期持有物、信息差秘密写入 `valid_from_chapter = 0`；
   - `amendment` 模式下，新增设定与实体以 `effective_from_chapter = N + 1` 生效。

---

## 4. 硬性纳入状态机：`blueprint_runs` 与全局互锁

本阶段不是外置辅助脚本，而是**纳入系统核心状态机进行硬性管控**：

```text
[INIT] (mode: "genesis" | "amendment", baseChapter: 0 | N, triggerSource: "author" | "editor" | "escalated_human")
   │
   ▼
[IDEATING] (多轮对话挖掘“醋点” / 拆解编辑要求 -> AuthorIntentDelta)
   │
   ▼
[CRYSTALLIZING] (编译为 constitution / facet_registry / author_profile / roadmap / seed_delta 草案)
   │
   ▼
[REAUDITING_CANON] ★ 强制必经门禁（amendment 核对 1..N 全量 Canon；genesis 核对内部自洽）
   │
   ├── COMPATIBLE / SOFT_NOTES ──────────────────────────► [PREFLIGHT_REVIEW]
   │                                                              ▲
   └── HARD_CONFLICT (列出精确冲突章节、冲突事实与影响半径)        │
            │                                                     │
            ▼                                                     │
      [RESOLVING_CONFLICT] (人工三选一裁决)                        │
            ├── 1. revise_proposal (修改新想法/编辑折中方案) ──────► 回流 [IDEATING] 或 [CRYSTALLIZING]
            ├── 2. diegetic_bridge (不改 1..N，在 N+1+ 编排合理圆谎桥段) ──┘
            └── 3. controlled_rewind_or_retcon (受控回滚至 K-1 章 / 显式重写队列)
                     │
                     ▼
             [PREFLIGHT_REVIEW] (生成可读变更白皮书 + 影响半径报告，强制人工拍板签字)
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

### 5.1 全局互锁：创作让位于蓝图变更
- 一旦存在未终结（非 `COMMITTED` / `ABORTED`）的 `blueprint_run`（`amendment` 模式）：
  - 若当前有正在跑的 `chapter_runs`，通过 `AbortSignal` 安全暂停在最近检查点；
  - 书级调度器进入 `BLUEPRINT_LOCKED`，**禁止启动或推进任何新章的 `DRAFTING` / `COMMITTING`**，直到本次设定变更完成或显式取消。

### 5.2 前文冲突重审（`REAUDITING_CANON`）
由 `CanonReAuditor` 联合确定性校验器对拟议变更做三层扫描：
1. **L1 铁律与 Facet 兼容性**：新规则/新题材机制是否与既有 `world_laws` / `protagonist_core` 冲突？
2. **L2 时序事实与伏笔冲突**：新要求涉及的角色是否已在第 `X` 章 `deceased`？关键道具是否已毁/已易主？是否破坏已埋设或已回收的 `foreshadowing_ledger`？是否造成地理/时间线跳变？
3. **L0 近期及强相关原文抽检**：通过 Tier A/B 检索调出强相关历史章节切片，防止语义层暗冲突（例如早期某章明确写死“主角绝不入朝为官”，编辑中途要求改走朝堂权谋线）。

输出 `CanonConflictReport`：每条硬冲突必须附带 `conflictingChapter`、`evidenceQuote` 与 `blastRadius`（受影响实体/伏笔/后续幕纲清单）。

### 5.3 陈旧草稿失效 & 受控时序回滚
1. **强制失效陈旧单章缓存（防“拿旧大纲写新设定”）**：
   - `COMMITTING_BLUEPRINT` 在同一 ACID 事务内，将所有未提交的历史 `chapter_runs`（`status IN ('PLANNING_BEAT', 'COMPILING_CONTEXT', 'DRAFTING', 'AUDITING', 'REVISING', 'PAUSED', 'NEEDS_HUMAN')`）强制标记为 `SUPERSEDED_BY_AMENDMENT`；下一章必须基于全新基线从 `PLANNING_BEAT` 重新开跑。
   - 若采用了 `diegetic_bridge`（剧情圆谎方案），必须把“圆谎指令”强制注入第 `N+1` 章的 `ChapterBrief` 必达节拍。
2. **受控回滚至第 `K-1` 章（仅当作者/编辑执意推翻已提交第 `K..N` 章时）**：
   - 利用 `TemporalFact` 的 `[validFromChapter, validToChapter]` 时序窗口特性，在单事务内先将 `K..N` 章归档至 `canon_snapshots`（防误操作可恢复），随后精确撤销 `valid_from_chapter >= K` 的事实并重开 `valid_to_chapter >= K` 的旧窗口，清理 `>= K` 的时间线/梗概/衍生向量，并标记触发一次轻量 `Dreaming` 重建 `story_wiki` 与 `ActiveIndex`。
