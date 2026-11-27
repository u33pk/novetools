# 03. 单章状态机、交接结构、工具边界与跨卷 Dreaming

## 1. 隔离的多角色执行拓扑

单章创作与跨卷整理拆分为职责单一、上下文完全隔离的 Agent 角色（各自独立使用 `@earendil-works/pi-agent-core` 的 `Agent`）：

| 角色 | 运行方式 | 输入视角 | 核心产出 |
| :--- | :--- | :--- | :--- |
| **IdeationAgent（立项/修订引导师）** | 隔离 `Agent` | 作者模糊灵感 / 编辑要求 / 时间偏差诊断 +（若中途）当前 `ActiveIndex` | 多轮精准追问并收敛为 `AuthorIntentDelta` / 3 组带时间跨度的提案 |
| **SimulatedAuthorAgent（无人值守模拟作者）** | 隔离 `Agent`（仅 `autopilot_test`） | 提案列表 / 样章试笔 / 冲突与时间偏离报告 / Pre-flight 白皮书 | 模拟人类作者与引导师多轮协商讨论，给出补充要求与三选一裁决 |
| **CrystallizerAgent（灵感结晶器）** | 隔离 `Agent` | `AuthorIntentDelta` + 现有 `constitution` / `facet_registry` | 结构化铁律、动态 Facet、`AuthorProfile`、含时间跨度的远粗近细大纲与三层人物种子 |
| **CanonReAuditor（前文冲突重审器）** | 隔离 `Agent` + 代码校验 | 结晶草案 + L1/L2 全量有效状态 + 检索出的相关历史原文 | `CanonConflictReport`（冲突章节定位与影响半径） |
| **Director（分镜导演）** | 隔离 `Agent` | `constitution` + `ActiveIndex` + `Arc` 大纲与**预演章卡（时间坐标/节奏/视角/开合形态）** + 伏笔账本 + 冷却雷达 | `ChapterBrief`（具体分镜列表、`focusCast` vs `ambientCast`、台词潜台词、信息差与误导标注） |
| **ContextCompiler（上下文编译器）** | **确定性宿主代码** | `ChapterBrief` + SQLite L0–L4 + 经典样本指针 | 按人物阶位分级裁剪、去 JSON 化的《作家分镜叙事备忘录》 |
| **Writer（写手）** | 隔离 `Agent` | 编译后的干净分镜备忘 + 极简只读工具（含 `explore_classic_samples`） | 对着分镜“看图说话”写出正文草稿 + 章末 ExitAnchor |
| **StyleEditor（文风手术刀）** | 隔离 `Agent` | 草稿原文 + `ProseStyleScanner` 定位的 `offendingSpans` | 仅针对病灶句的局部替换补丁（严禁整章重写） |
| **Auditor（审校）** | 隔离 `Agent` | `constitution` + `ActiveIndex` + 上章末尾 + `styleQualityReport` + 出场快照 + `ChapterBrief` + 草稿 | `AuditReport`（核查时间常识、开合形态、对白干瘪、误导泄底、跨章套路复刻与铁律硬伤） |
| **Extractor（记忆抽取）** | 隔离 `Agent` | 本章终稿 + `ChapterBrief`（含 `targetStoryTime` 与误导隔离说明）+ 出场映射 | `ChapterMemoryProposal`（客观事实入库，误导与烟雾弹转 `belief`/带标线索） |
| **Verifier（硬校验器）** | **确定性宿主代码** | `ChapterMemoryProposal` + `FacetRegistry` + 当前 `canon_state` | 硬冲突与尺度突变检测（生死/互斥物品/时间单调与平行视角交叠/Delta 对账/`scaleGovernance`） |
| **Dreamer（跨卷整理）** | 隔离 `Agent`（离线） | 区间原文 `chapters` + 全量活跃伏笔 + `story_wiki` + `timeline_events` | 跨卷快照合并包（伏笔巡检、人物演化、地图迁徙、Wiki 压缩、尺度告警、卷摘要） |

---

## 2. 核心传递结构（Handoff Contracts）

### 2.1 `ChapterBrief`（分镜导演 → 编译器 & 写手 & 审校）
必须在代码类型层面显式约束以下核心结构，缺一不可：
1. `chapterTarget`: `{ chapterNumber, volumeNumber, arcId, workingTitle, targetWordRange, pacingGoal }`
2. `continuityAnchor`（**前后文无缝衔接与时间落实**）：
   - `prevExitState`：上一章最后一刻的精确位置、在场人物、动作进行态、情绪温度、最后一句台词/事件、时间指针。
   - `timeGap`：本章开头与上一章结尾的时间跨度说明。
   - `targetStoryTime`：由大纲章卡继承或算出的**结构化目标时间坐标**（`day`、`period`、`calendarHint`），由宿主校验并透传至 `Extractor` 防止时间吞回原地。
   - `openingMode` / `endingMode`：本章强制切入方式（`mid_action` / `dialogue_cut_in` / `aftermath_cut` / `slice_of_life_detail`）与收尾落点（`quiet_cut` / `dialogue_cutoff` / `unresolved_action` / `dramatic_hook`）。
   - `targetExitHook`：本章结尾落点说明（非强钩子章无需强行拉高悬念）。
3. `povConfig`（**视角调度**）：`{ povEntityId, povMode: "main_lead" | "co_lead" | "parallel_cutaway", reason? }`。
4. `beats`: 本章核心戏剧目标，以及逐镜 `SceneBeat[]`（场景序号、地点 ID、`focusCast` 焦点角色 ID、`ambientCast` 临时群演标签、镜头切入/切出点、潜台词动机、`narrativeFraming`: `"straight" | "half_revealed_clue" | "misdirection_framing"` 及隔离的 `surfacePresentation` / `underlyingTruth`）。
5. `foreshadowingDirectives`：
   - `mustPlant[]`：新埋伏笔说明与预期回收窗口（含可选 `isMisdirection` 标记）
   - `mustHint[]`：需暗线推进的老伏笔（附带原埋设摘要）
   - `mustPayOff[]`：本章必须回收的伏笔（附完整前置因果链）
6. `epistemicBoundaries`（**信息差矩阵**）：
   - 明确声明“上帝视角/反派已知，但本章在场指定角色**未知**”的秘密清单，防止写手写出全知视角的剧透对话。
7. `activeStageMap`：当前舞台地图节点、可达性约束、当地核心规则。
8. `repetitionGuard`（**反套路冷却雷达**）：近 5~10 章高频桥段、开场/结尾模式、冷却舞台、禁用意象清单（由宿主确定性透传）。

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
   │        ▼                                       ├── 抽取/记账级报错(<=2次) ─► [EXTRACTING_DELTA]
   │   [REVISING] (只传具体违规点做局部精修) ───────┼── 正文硬冲突需改文 ──────► [REVISING]
   │        │                                       └── 通过 ──────────────────► [COMMITTING]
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
- **审校驳回零逃逸**：`runAuditor` 必须归一化 `severity`（如 `high -> blocker`, `medium -> major`），状态机仅在 `verdict === "PASS" && !hasActionableHardViolations` 时放行；凡 `verdict !== "PASS"` 一律强制进入 `REVISING` 或重规划。
- **入库前元话术硬闸门**：`COMMITTING` 阶段写入 `chapters` 正式表前，必须再次执行纯代码 `detectMetaLeaks` 硬校验，检出任何“本卷终/任务完成/请继续指引”等非小说元话术立即退回 `REVISING`（修订耗尽时执行确定性清除）。
- 若因 `VERIFYING_DELTA`（如写出已死之人出场、物品凭空多出一份）被拦截，必须回流修改正文或重规划，**严禁将存在硬冲突的状态强行写入主库**。若在 `Auditor` 已判 `PASS` 的前提下仅出现抽取/记账级异常（如 `FACET_STEP_OVERFLOW`、`MISSING_EVIDENCE_QUOTE`、`UNKNOWN_ENTITY` 等），状态机优先回流 `EXTRACTING_DELTA`（最多 2 次附带当前库内有效状态反馈的重抽修正），避免无谓推翻已通过审校的正文；此外对 `faction`/`concept` 等集体/认知类有序维度，允许在已有同书实体确立更高水位时向已成立层级对齐。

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
2. 不得假设 `temperature` 对所有模型生效：`@earendil-works/pi-ai` 在开启思考模式、使用 `Claude Opus 4.7+` 或 OpenAI 推理模型时会自动过滤 `temperature`；同时 `ModelRuntime` 对已知忽略采样参数的模型家族（如 `gemini-3.8*`、`gemini-4*`）主动剥离 `temperature`、`top_p`、`top_k` 透传（防范未来 HTTP 400），节奏与字数控制优先依赖 `thinkingLevel`、分镜约束与后置句法扫描。
