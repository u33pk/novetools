# 03. 单章状态机、交接结构、工具边界与跨卷 Dreaming

## 1. 隔离的多角色执行拓扑

单章创作与跨卷整理拆分为职责单一、上下文完全隔离的 Agent 角色（各自独立使用 `@earendil-works/pi-agent-core` 的 `Agent`）：

| 角色 | 运行方式 | 输入视角 | 核心产出 |
| :--- | :--- | :--- | :--- |
| **IdeationAgent（立项/修订引导师）** | 隔离 `Agent` | 作者模糊灵感 / 编辑要求 +（若中途）当前 `ActiveIndex` | 多轮精准追问并收敛为 `AuthorIntentDelta` |
| **CrystallizerAgent（灵感结晶器）** | 隔离 `Agent` | `AuthorIntentDelta` + 现有 `constitution` / `facet_registry` | 结构化铁律、动态 Facet、`AuthorProfile`、远粗近细大纲与种子实体草案 |
| **CanonReAuditor（前文冲突重审器）** | 隔离 `Agent` + 代码校验 | 结晶草案 + L1/L2 全量有效状态 + 检索出的相关历史原文 | `CanonConflictReport`（冲突章节定位与影响半径） |
| **Director（导演/编剧）** | 隔离 `Agent` | `constitution` + `author_profile` + `ActiveIndex` + `Arc` 大纲 + 伏笔账本 + 近章梗概 + 冷却雷达 | `ChapterBrief`（含节拍、衔接锚点、伏笔指令、信息差） |
| **ContextCompiler（上下文编译器）** | **确定性宿主代码** | `ChapterBrief` + SQLite L0–L4 + Tier A/B 检索 | 为写手精确裁剪并注入的干净上下文包 |
| **Writer（写手）** | 隔离 `Agent` | 编译后的干净上下文 + 极简 3 个只读工具 | 本章正文草稿 + 章末 ExitAnchor |
| **Auditor（审校）** | 隔离 `Agent` | `constitution` + 出场实体快照 + 信息差矩阵 + 本章草稿 + `ChapterBrief` | `AuditReport`（`PASS` / `MINOR_REVISION` / `REJECT_STRUCTURAL`） |
| **Extractor（记忆抽取）** | 隔离 `Agent` | 本章终稿 + 出场实体 ID 映射 + 当前时序事实快照 | `ChapterMemoryProposal`（含 `evidenceQuote`） |
| **Verifier（硬校验器）** | **确定性宿主代码** | `ChapterMemoryProposal` + `FacetRegistry` + 当前 `canon_state` | 硬冲突与尺度突变检测（生死/互斥物品/地图可达性/时间单调性/`scaleGovernance` 上限与跳变拦截） |
| **Dreamer（跨卷整理）** | 隔离 `Agent`（离线） | 区间原文 `chapters` + 全量活跃伏笔 + `story_wiki` + `timeline_events` | 跨卷快照合并包（伏笔巡检、人物演化、地图迁徙、Wiki 压缩、卷摘要） |

---

## 2. 核心传递结构（Handoff Contracts）

### 2.1 `ChapterBrief`（导演 → 编译器 & 写手 & 审校）
必须在代码类型层面显式约束以下 7 项，缺一不可：
1. `chapterTarget`: `{ chapterNumber, volumeNumber, arcId, targetWordRange, pacingGoal }`
2. `continuityAnchor`（**前后文无缝衔接关键**）：
   - `prevExitState`：上一章最后一刻的精确位置、在场人物、动作进行态、情绪温度、最后一句台词/事件、时间指针。
   - `timeGap`：本章开头与上一章结尾的时间跨度与过渡方式。
   - `targetExitHook`：本章结尾须留下的悬念/钩子类型与落点。
3. `beats`: 本章要解决的问题/冲突，以及 `SceneBeat[]`（场景序号、地点 ID、出场角色 ID、场景目的与篇幅权重）。
4. `foreshadowingDirectives`：
   - `mustPlant[]`：新埋伏笔说明与预期回收窗口
   - `mustHint[]`：需暗线推进的老伏笔（附带原埋设摘要）
   - `mustPayOff[]`：本章必须回收的伏笔（附完整前置因果链）
5. `epistemicBoundaries`（**信息差矩阵**）：
   - 明确声明“上帝视角/反派已知，但本章在场指定角色**未知**”的秘密清单，防止写手写出全知视角的剧透对话。
6. `activeStageMap`：当前舞台地图节点、可达性约束、当地核心规则。
7. `repetitionGuard`（**反套路冷却雷达**）：近 5~10 章高频桥段、句式、冲突模式禁用清单。

### 2.2 `AuditReport`（审校 → 状态机 / 写手修订）
- `verdict`: `"PASS" | "MINOR_REVISION" | "REJECT_STRUCTURAL"`
- `violations[]`: `{ category: "continuity" | "ooc" | "epistemic_leak" | "hard_law" | "foreshadowing" | "pacing_or_cliche"; severity: "blocker" | "major" | "minor"; locationHint: string; description: string; fixInstruction: string }`

### 2.3 `ChapterMemoryProposal`（抽取 → 硬校验器 → ACID Commit）
- `chapterDigest`: 150~250 tokens 梗概
- `exitAnchor`: 本章结尾定格状态（自动供下一章 `ChapterBrief` 使用）
- `timelineEvents[]`: 新增客观事件及因果父 ID
- `factTransitions[]`: 关闭的旧 `TemporalFact` + 新增的 `TemporalFact`（**每条强制附带 `evidenceQuote`**）
- `foreshadowingUpdates[]`: 新埋 / 推进 / 回收的伏笔变动
- `wikiNotes[]`: 对相关角色/势力叙事百科的增量观察笔记

---

## 3. 书级互锁与单章有限状态机（含审/写/驳回/重入/中断）

### 3.1 书级主控互锁（硬性门禁）
- **未立项锁**：不存在已提交的 `genesis` 基线前，禁止创建或推进第 1 章 `chapter_runs`。
- **蓝图变更锁 (`BLUEPRINT_LOCKED`)**：任何时候作者或编辑发起 `amendment`（创建活跃 `blueprint_run`），正在运行的单章状态机必须经 `AbortSignal` 安全停至 `PAUSED`，且禁止新开或继续任何单章创作，直至 `blueprint_run` 走完 `REAUDITING_CANON -> PREFLIGHT_REVIEW -> COMMITTED`（或被取消 `ABORTED`）。
- **陈旧草稿作废**：一旦 `amendment` 提交，所有未提交的旧 `chapter_runs` 自动置为 `SUPERSEDED_BY_AMENDMENT`，下一章强制基于新基线从 `PLANNING_BEAT` 重新开跑。

### 3.2 单章有限状态机

```text
[CREATED] (前置检查：无活跃 blueprint_run 且已完成 genesis)
   │
   ▼
[PLANNING_BEAT] ◄─────────────────────────────────────────┐ (REJECT_STRUCTURAL)
   │                                                      │
   ▼ (可选人工大纲确认门禁)                                 │
[COMPILING_CONTEXT] (确定性装配上下文包)                     │
   │                                                      │
   ▼                                                      │
[DRAFTING] (写手生成正文草稿)                               │
   │                                                      │
   ▼                                                      │
[AUDITING] (审校核对铁律/信息差/OOC/伏笔/连续性)             │
   ├── PASS ────────────────────────────────────► [EXTRACTING_DELTA]
   │                                                      │
   ├── MINOR_REVISION (revisionCount < maxRevisions=3)    ▼
   │        │                                    [VERIFYING_DELTA] (代码硬校验)
   │        ▼                                       ├── 硬冲突需改文 ──► [REVISING]
   │   [REVISING] (只传具体违规点做局部精修) ───────┘  └── 通过 ──────────► [COMMITTING]
   │        │                                                                 │
   │        └─► 若超出 maxRevisions，升级为 REJECT_STRUCTURAL ──────────────────┤
   │                                                                          ▼
   └── 若超出 maxReplans=2 或触发不可自动解决的硬设定矛盾                  [COMMITTED]
            │
            ▼
      [NEEDS_HUMAN] (挂起保留 Staging：人工修文 / 直接转入 blueprint_runs(amendment))

★ 任意活动状态收到 AbortSignal / 作者中途打断发起脑洞或编辑修改：
   ├── 保留已完成阶段检查点至 staging ──► [PAUSED]（或被后续 amendment 置为 [SUPERSEDED_BY_AMENDMENT]）
   └── 用户明确取消本次运行 ────────────► [ABORTED]（主库零变更）
```

**关键控制律**：
- `REVISING` 仅基于 `AuditReport.violations` 做局部修文，不盲目推翻重写，避免越改越偏。
- 若因 `VERIFYING_DELTA`（如写出已死之人出场、物品凭空多出一份）被拦截，必须回流修改正文或重规划，**严禁将存在硬冲突的状态强行写入主库**。

---

## 4. 写手与各 Agent 的工具边界

- **绝对禁止**：`bash`、`pwsh`、任意 shell 执行、原生文件系统 `write` / `edit` / `grep` / `find`。
- **写手 Agent 仅允许挂载以下极简只读工具 + 受控提交**（均走 `beforeToolCall` / `afterToolCall` 做参数约束与最大字符截断）：
  1. `lookup_entity({ query })`：查当前生效实体快照（`validToChapter === null`）与压缩版 `Wiki`（自动屏蔽过期历史，防止读旧状态写穿帮）。
  2. `search_memory({ query, scope?, chapterRange? })`：融合 FTS5 与分层 Embedding 查过往事件、伏笔或场景切片，仅返回受限摘要与章节指针。
  3. `read_chapter_excerpt({ chapterNumber, queryOrRange? })`：按指针安全读取已定稿第 N 章的局部原文切片（硬性截断上限）。
  4. （可选）`submit_draft({ title, content, exitAnchor })`：仅写入当前 `run_id` 对应的 SQLite `staging` 缓冲区；或者直接解析写手最终回复入 `staging`。

---

## 5. 跨卷 `Dreaming` 离线整理工作流

### 5.1 触发条件（混合触发）
- **叙事边界触发**：每幕（Arc）结束或每卷（Volume）结束。
- **周期兜底触发**：每隔固定章数（如每 `15~25` 章）。
- **状态驱动触发（ACON）**：近期草稿驳回率异常升高、逾期未推进伏笔数超阈值、或 `ActiveIndex` 接近 Token 上限。

### 5.2 五项核心整理任务（隔离运行，最后单事务提交）
1. **超长伏笔巡检**：扫描全部 `open/hinted` 伏笔，对长期沉睡伏笔发出 `DormantAlert` 供下一卷导演编排；回看最近原文识别写手无意写出的呼应并升级关联；清理已彻底失去回收条件的废坑为 `abandoned`。
2. **人物性格演化定版**：结合最近高权重 `TimelineEvent` 与原文，判断角色是否发生实质性格跃迁；在 `story_wiki` 和 `temporal_facts` 中显式记录带因果章节锚点的 `personality_phase` 转换。
3. **地图迁徙与活跃名单大换血**：识别主角团当前大地图舞台，将脱离舞台的旧地图普通配角/小势力批量降级为 `lifecycle = 'dormant'`，把新地图原生势力/人物升格为 `active`，保持 `ActiveIndex` 清爽。
4. **关系网与物品账本核账**：拿最近 N 章第 0 层原文对账 `controls_or_holds` 与 `relation`，补齐单章抽取可能遗漏的消耗、转赠、隐藏秘密揭示或微妙关系转变。
5. **尺度与战力防通胀巡检（Scale Creep Audit）**：统计近 N 章新出场对手的平均位阶/资源量、关键数值增长斜率及描写破坏力尺度；若触发通胀告警，向下一卷 `Director` 注入 `ScaleInflationAlert`，强制改用横向张力（机制克制、信息差、地形环境、多方制衡）替代纵向数值翻倍。
6. **Wiki 压缩、不可变总结与索引重建**：将超标的 `story_wiki` 页面压回上限以内，生成本阶段 `ArcSummary` / `VolumeSummary`，重编下一阶段 `ActiveIndex`，并随同 `dreaming_runs` 状态在**单个 ACID 事务**中整体提交。

---

## 6. 分角色模型、推理深度与采样超参规范

鉴于现代 LLM 在“推理模型”与“常规生成模型”上控制机制已经分化，系统按角色职责实施差异化超参策略：

| 角色组别 | 代表角色 | `thinkingLevel` 策略 | `temperature` 与 `samplingParams` 策略 |
| :--- | :--- | :--- | :--- |
| **逻辑 / 校验 / 抽取组** | `Director`、`Auditor`、`Extractor`、`CanonReAuditor`、`CrystallizerAgent`、`Dreamer` | `medium` ~ `high`（优先保障多步因果、规则核对与结构化稳定） | 若模型支持采样控制，压低至 `0.1 ~ 0.3`；禁用高发散采样 |
| **创意 / 表达组** | `Writer`、`IdeationAgent` | `off` ~ `low`（避免过度内部推理导致正文说教腔、大纲感过重） | 在支持采样参数的模型上采用 `0.7 ~ 0.85`，按需叠加 `samplingParams.repetition_penalty` 抑制网文高频套话 |

**SDK 落地约束（基于 `@earendil-works/pi-agent-core@1.6.0` 与 `@earendil-works/pi-ai@1.6.0`）**：
1. `Agent` 原生接收 `thinkingLevel` 与 `thinkingBudgets`，但**不直接暴露 `temperature` / `samplingParams` 顶层配置项**；统一在 `agents/` 层通过包装 `streamFn`（或在 `onPayload`）按角色配置注入 `StreamOptions`。
2. 不得假设 `temperature` 对所有模型生效：`@earendil-works/pi-ai` 在开启思考模式、使用 `Claude Opus 4.7+` 或 OpenAI 推理模型时会自动过滤 `temperature`；因此对于强推理模型，节奏与严谨度控制优先依赖 `thinkingLevel` 与提示词约束，而非强依赖 `temperature`。
