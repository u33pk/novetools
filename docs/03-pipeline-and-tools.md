# 03. 单章状态机、交接结构、工具边界与跨卷 Dreaming

## 1. 隔离的多角色执行拓扑

单章创作与跨卷整理拆分为职责单一、上下文完全隔离的 Agent 角色（各自独立使用 `@earendil-works/pi-agent-core` 的 `Agent`）：

| 角色 | 运行方式 | 输入视角 | 核心产出 |
| :--- | :--- | :--- | :--- |
| **IdeationAgent（立项/修订引导师）** | 隔离 `Agent` | 作者模糊灵感 / 编辑要求 / 时间偏差诊断 +（若中途）当前 `ActiveIndex` | 多轮精准追问并收敛为 `AuthorIntentDelta` / 3 组带时间跨度的提案 |
| **SimulatedAuthorAgent（无人值守模拟作者）** | 隔离 `Agent`（仅 `autopilot_test`） | 提案列表 / 样章试笔 / 冲突与时间偏离报告 / Pre-flight 白皮书 | 模拟人类作者与引导师多轮协商讨论，给出补充要求与三选一裁决 |
| **CrystallizerAgent（灵感结晶器）** | 隔离 `Agent`（`LayerExpander` 采用 2 轮 `ScopedAgentSession`） | `AuthorIntentDelta` + 现有 `constitution` / `facet_registry` | Turn 1 产出铁律、动态 Facet、`AuthorProfile`、实体与种子事实；Turn 2 基于 Turn 1 真实 ID 产出远粗近细大纲与伏笔 |
| **OutlinePlanner（大纲滚幕与字段级修复）** | 隔离 `Agent`（单幕生成用 `ScopedAgentSession`，语义修复用干净隔离实例） | O(1) `PlanningCanonSnapshot`（默认 `<= 7500 tokens`）+ 宿主 `worldSnapshot` | 卷内滚幕 `ArcPlan`、轻量章卡（4 章/批）与白名单字段级 Patch |
| **CanonReAuditor（前文冲突重审器）** | 隔离 `Agent` + 代码校验 | 结晶草案 + L1/L2 全量有效状态 + 检索出的相关历史原文 | `CanonConflictReport`（冲突章节定位与影响半径） |
| **CharacterChoiceSim（关键抉择角色预演）** | 隔离 `Agent`（关键章按需触发） | 该角色三层心理内核 + `worldMediumAnchor` + **仅该角色已知事实与显式盲区**（严禁泄露对手底牌） | `CharacterChoiceSimResult`（1~2 名核心角色的有代价、不完美内驱抉择与潜台词质感） |
| **Director（三轨分镜导演）** | 隔离 `Agent` | `constitution` + `ActiveIndex`（含三轨体验轨与过期时钟）+ 核心人物三层内核 + 角色预演结果 + 预演章卡 + 冷却雷达 | `ChapterBrief`（单场唯一 `primaryExperienceGoal`、前台/后台分离、三轨冲突覆盖权、分镜与信息差红线） |
| **ContextCompiler（上下文编译器）** | **确定性宿主代码** | `ChapterBrief` + SQLite L0–L4 + 经典样本指针 | 按人物阶位分级裁剪、去 JSON 化的《作家分镜叙事备忘录》 |
| **Writer（写手）** | 隔离 `Agent` | 编译后的干净分镜备忘 + 极简只读工具（含 `explore_classic_samples`） | 对着分镜“看图拍戏”写出正文草稿 + 章末 ExitAnchor |
| **HybridStyleRenderer（混合文风渲染，可选）** | `src/rendering/`（14B 本地 LoRA + 受限整合器 + L0/JEV/Fact 闸门） | `DRAFTING` 产出的白描初稿 + `ChapterBrief`（含 `targetWordRange` 与防剧透红线） | 按目标字数拆分为带 `dialogueAnchors` / `mustAvoid` 的滑窗事件段，融合多路 14B 种子并经三级硬闸门验真输出渲染正文与 `StyleRenderReport`（默认 `mode="off"`，详见 `docs/19`） |
| **StyleScanner + System One 语义闸门** | **确定性代码 + 非自回归决策模型** | 草稿原文 + `worldMediumAnchor` + 冷却意象 | `ProseQualityReport`（纯代码机械度量 + `jev-1.14` 段落级 `jargon_overload`/`exposition_dump`/`medium_drift` 病灶与灰区提示） |
| **StyleEditor（安全文风手术刀）** | 隔离 `Agent` + `applySafeStyleReplacements` | 草稿原文 + 定位出的 `offendingSpans` | 仅针对病灶句的局部单次精确替换（严禁 `replaceAll`、严禁删改人名或截断标点） |
| **Auditor（客观校准审校）** | 隔离 `Agent` | `constitution` + `ActiveIndex` + 上章末尾 + `styleQualityReport`（含 System One 灰区提示）+ 出场快照 + `ChapterBrief` + 草稿 | `AuditReport`（基准 7.0 证据扣分制、性别/媒介/防重播/铁律硬伤核查） |
| **Extractor（记忆抽取）** | 隔离 `Agent` | 本章终稿 + `ChapterBrief`（含 `targetStoryTime` 与误导隔离说明）+ 出场映射 | `ChapterMemoryProposal`（客观事实、`observedDeltas`、`revealStageAfter`、`metabolizedAftershockIds`、`characterArcShifts`、误导转 `belief`） |
| **Verifier（硬校验器）** | **确定性宿主代码** | `ChapterMemoryProposal` + `FacetRegistry` + 当前 `canon_state` | 硬冲突与尺度突变检测（生死/互斥物品/小时与日历单调/Delta 对账含余波豁免/`scaleGovernance`） |
| **Dreamer（跨卷整理）** | 隔离 `Agent`（离线） | 区间原文 `chapters` + 全量活跃伏笔 + `story_wiki` + `timeline_events` | 跨卷快照合并包（伏笔巡检、人物演化、地图迁徙、Wiki 压缩、尺度告警、卷摘要） |

---

## 2. 核心传递结构（Handoff Contracts）

### 2.1 `ChapterBrief`（分镜导演 → 编译器 & 写手 & 审校）
必须在代码类型层面显式约束以下核心结构，缺一不可：
1. `chapterTarget`: `{ chapterNumber, volumeNumber, arcId, workingTitle, targetWordRange, pacingGoal, pacingRole?, primaryExperienceGoal? }`
2. `continuityAnchor`（**前后文无缝衔接、跨线回切与时间落实**）：
   - `prevExitState`：上一章最后一刻的精确位置、在场人物、动作进行态、情绪温度、最后一句台词/事件、时间指针。
   - `threadPrevExitState` / `threadPrevChapterNumber`：若上章切去了平行视角/他处舞台，自动回溯本叙事线程最近一次挂起的动作定格，防悬念蒸发。
   - `timeGap`、`timeFlowMode`、`targetStoryTime`（含 `day` / `period` / `elapsedMinutes` / `calendarMonth` / `calendarHint`）。
   - `openingMode` / `endingMode`、`targetExitHook`。
3. `povConfig`（**视角调度**）：`{ povEntityId, povMode: "main_lead" | "co_lead" | "parallel_cutaway", reason? }`。
4. `beats`: 本章核心戏剧目标，以及逐镜 `SceneBeat[]`（每场戏唯一 `primaryExperienceGoal`、地点 ID、`focusCastIds` vs `ambientCast`、`backgroundConstraints` 后台红线、镜头切入/切出点、潜台词动机、`narrativeFraming` 及隔离的 `surfacePresentation` / `underlyingTruth`）。
5. **三轨体验与角色推演字段**：`readerLoadBudget`（认知负荷预算）、`pendingAftershockDebts`（未消化余波债务）、`characterChoiceSims`（P2 角色预演结果）、`plannedDeltas`、`emotionTarget`。
6. `foreshadowingDirectives`：`mustPlant[]` / `mustHint[]` / `mustPayOff[]`（附 `isMisdirection` / `underlyingTruth`）。
7. `epistemicBoundaries`（**信息差矩阵**）：明确声明在场角色未知的秘密清单，防全知剧透。
8. `activeStageMap` & `repetitionGuard`（含全书 `confirmedRevealsDoNotReplay` 防重播名单与 `SETPIECE:*` 冷却）。

### 2.2 `AuditReport`（审校 → 状态机 / 写手修订）
- `verdict`: `"PASS" | "MINOR_REVISION" | "REJECT_STRUCTURAL"`
- `auditScore?: number`（基准 7.0 证据扣分制得分）、`ceilingCapApplied?: string`
- `violations[]`: `{ category: "continuity" | "ooc" | "epistemic_leak" | "hard_law" | "foreshadowing" | "pacing_or_cliche" | "scale_inflation"; severity: "blocker" | "major" | "minor"; locationHint: string; description: string; fixInstruction: string }`

### 2.3 `ChapterMemoryProposal`（抽取 → 硬校验器 → ACID Commit）
- `chapterDigest`: 150~250 tokens 梗概（含可选 `setpieceKey`）
- `exitAnchor`: 本章结尾定格状态（自动供下一章 `ChapterBrief` 使用）
- `timelineEvents[]`: 新增客观事件及因果父 ID（含 `shockType` 结构化冲击标记）
- `factTransitions[]`: 关闭的旧 `TemporalFact` + 新增的 `TemporalFact`（**每条强制附带 `evidenceQuote`**）
- `foreshadowingUpdates[]`: 新埋 / 推进 / 回收的伏笔变动（含 6 阶 `revealStageAfter`）
- `observedDeltas[]`、`metabolizedAftershockIds[]`、`characterArcShifts[]`、`wikiNotes[]`

---

## 3. 书级互锁与单章有限状态机（含审/写/驳回/重入/中断）

### 3.1 书级主控互锁（硬性门禁）
- **未立项锁**：不存在已提交的 `genesis` 基线前，禁止创建或推进第 1 章 `chapter_runs`。
- **蓝图变更锁 (`BLUEPRINT_LOCKED`)**：任何时候作者或编辑发起 `amendment`（创建活跃 `blueprint_run`），正在运行的单章状态机必须经 `AbortSignal` 安全停至 `PAUSED`，且禁止新开或继续任何单章创作，直至 `blueprint_run` 走完 `REAUDITING_CANON -> PREFLIGHT_REVIEW -> COMMITTED`（或被取消 `ABORTED`）。
- **陈旧草稿作废**：一旦 `amendment` 提交，所有未提交的旧 `chapter_runs` 自动置为 `SUPERSEDED_BY_AMENDMENT`，下一章强制基于新基线从 `PLANNING_BEAT` 重新开跑。

### 3.2 单章有限状态机

```text
[CREATED] → [PLANNING_BEAT] → [VALIDATING_BRIEF] ───────────────→ [COMPILING_CONTEXT] → [DRAFTING]
                                   │                                                        │
                                   └─ 高风险双候选 → [SELECTING_BRIEF] ─→ 胜出 brief 才进写作 │
                                                                                            ▼
                                                                     [RENDERING_STYLE]（可选，styleRenderer.mode !== "off"）
                                                                                            │
                    ┌─────────────────────── [STYLE_SCANNING] ◄─────────────────────────────┘
                    │                                │
                    └─ [STYLE_EDITING]（每轮正文最多2次安全局部修文；已过 RENDERING_STYLE 仅 blocker 或 aiTone>32 才介入）
                                                     ▼
[AUDITING]（客观 7.0 扣分审校 + 双向 Rule 6 + repairScope 修复分级）
   ├── PASS → [EXTRACTING_DELTA] → [VERIFYING_DELTA] → [COMMITTING] → [COMMITTED]
   │                                  ├── 抽取/记账级报错（<=2次）→ [EXTRACTING_DELTA]
   │                                  └── 正文硬冲突 → [REVISING] 或结构重排
   │
   ├── structural_replan / 低于目标字数下限20%以上
   │        └── 尚有累计重排预算 → [PLANNING_BEAT]
   │
   ├── objective_patch / single_scene，且累计修订 < 3 → [REVISING]
   │        ├── 补丁成功 → [STYLE_SCANNING]
   │        ├── hard/structural 且补丁无法安全应用 → [PLANNING_BEAT]
   │        └── minor-only 补丁无法安全应用 → [NEEDS_HUMAN]
   │
   ├── hard 问题且局部累计修订已耗尽 → [PLANNING_BEAT]（最多累计2次）
   └── minor-only 局部预算耗尽 / 重排预算耗尽 → [NEEDS_HUMAN]

[NEEDS_HUMAN]：恢复 candidateHistory 中问题最少的候选稿，保留全部计数与审校历史；
              人工修文 / 在剩余累计预算内显式授权重排 / 转入 blueprint_runs(amendment)。

任意活动状态收到 AbortSignal：保留 staging 检查点 → [PAUSED]；
用户明确取消：→ [ABORTED]；蓝图变轨：→ [SUPERSEDED_BY_AMENDMENT]。主库零变更。
```

**关键控制律**：
- **分镜先于正文验收**：`VALIDATING_BRIEF` 未通过时严禁编译 Writer 上下文。核心 Delta 必须有场景映射，承重动作用少量 `SceneAction` 验证物品位置、身体部位、知识边界与伏笔窗口；`briefRepairCount <= 2` 且不得重置，结构重排继续消费累计 `replanCount`，失败恢复 `briefCandidateHistory` 中最佳分镜并停在 `NEEDS_HUMAN`。高风险章可在门禁后进入 `SELECTING_BRIEF`，由独立 reviewer 验真字段并整份择优；双方不可用、复核预算不足或快照失效时禁止进入 Writer，具体见 `docs/14-director-challenge.md`。
- **冷却词不等于人物禁入**：权威冷却雷达仅由 `ContextCompiler` 计算并传入 Director，必须豁免人物名/别名；Director 自造的禁词不得进入正式 brief。伤位按受伤目标核对，物品移交必须匹配已知来源位置。延期先归一化为 `obligationId`，只有真实台账 ID 能豁免到期欠账，未来剧情桥承接意图不能用来逃债。System One 的 `semanticReviewStatus / semanticSignals` 仅作辅助证据，无告警不等于动作可执行。实测与边界见 `docs/13-director-brief-gate-validation.md`。
- `REVISING` 仅承接 `objective_patch / single_scene`；核心 Delta 未发生、标题动作链缺环、跨场景因果/空间断裂及大幅缺字必须走结构重排。只有 minor 问题时，禁止在局部预算耗尽后自动重排整章。
- **累计预算不可重置**：`revisionCount / replanCount` 是同一 `chapter_run` 的累计值，重规划、人工闸门与人工稿处理均不得清零。`retry_replan` 只能消费剩余预算；预算耗尽必须失败，不得通过重置计数重新调用 Director/Writer。
- **最佳候选不可丢失**：每次审校由 `chapter-recovery.ts` 保存 `candidateHistory`（分镜、正文、风格报告与审校结果）；同一正文后续被 Verifier 判失败时必须替换旧 PASS 记录。进入 `NEEDS_HUMAN` 时恢复问题最少版本，禁止让后续退化学稿覆盖近通过稿。
- **Director 反馈可恢复**：`directorFeedback` 随 `chapter_run` 持久化，重排成功生成新 brief 后才清除；暂停/恢复不得丢失上一轮具体驳回原因。
- **混合文风渲染与 `STYLE_EDITING` 防洗味保护**：当 `styleRenderer.mode !== "off"` 时，`DRAFTING` 后自动进入 `RENDERING_STYLE` 并将原白描稿留存在 `rawDraftBeforeStyleRender`、渲染遥测留存在 `styleRenderReport`。经三闸门验真的 14B 渲染成品在下游 `STYLE_SCANNING` 中受保护，仅存在 `blocker` 或 `aiToneScore > 32` 时才触发 `STYLE_EDITING`，严禁因普通机械指标误砍 14B 语感与篇幅（详见 `docs/19-hybrid-style-renderer-pipeline.md`）。
- **审校驳回零逃逸与双向 Rule 6 归一**：`runAuditor` 必须归一化 `severity`（如 `high -> blocker`, `medium -> major`），并执行双向 Rule 6 裁决（存在任意 `blocker/major` 或 `auditScore < 6.5` 强制不得为 `PASS`；`0 blocker + 0 major + auditScore >= 6.5` 归一为 `PASS`，防止纯 minor 误卡关）。状态机仅在 `verdict === "PASS" && !hasActionableHardViolations` 时放行；凡 `verdict !== "PASS"` 一律按修复范围进入 `REVISING`、结构重规划或人工闸门。
- **入库前元话术硬闸门**：`COMMITTING` 阶段写入 `chapters` 正式表前，必须再次执行纯代码 `detectMetaLeaks` 硬校验，检出任何“本卷终/任务完成/请继续指引”等非小说元话术立即退回 `REVISING`（修订耗尽时执行确定性清除）。
- 若因 `VERIFYING_DELTA`（如写出已死之人出场、物品凭空多出一份）被拦截，必须回流修改正文或重规划，**严禁将存在硬冲突的状态强行写入主库**。若在 `Auditor` 已判 `PASS` 的前提下仅出现抽取/记账级异常（如 `FACET_STEP_OVERFLOW`、`MISSING_EVIDENCE_QUOTE`、`UNKNOWN_ENTITY` 等），状态机优先回流 `EXTRACTING_DELTA`（最多 2 次附带当前库内有效状态反馈的重抽修正），避免无谓推翻已通过审校的正文；此外对 `faction`/`concept` 等集体/认知类有序维度，允许在已有同书实体确立更高水位时向已成立层级对齐。

---

## 4. 写手与各 Agent 的工具边界

- **绝对禁止**：`bash`、`pwsh`、任意 shell 执行、原生文件系统 `write` / `edit` / `grep` / `find`。
- **写手 Agent 仅允许挂载以下极简只读工具 + 受控提交**（均走 `beforeToolCall` / `afterToolCall` 做参数约束与最大字符截断）：
  1. `lookup_entity({ query })`：查当前生效实体快照（`validToChapter === null`）与压缩版 `Wiki`（自动屏蔽过期历史，防止读旧状态写穿帮）。
  2. `search_memory({ query, scope?, chapterRange? })`：融合 FTS5 与分层 Embedding 查过往事件、伏笔或场景切片，仅返回受限摘要与章节指针。
  3. `read_chapter_excerpt({ chapterNumber, queryOrRange? })`：按指针安全读取已定稿第 N 章的局部原文切片（硬性截断上限）。
  4. `explore_classic_samples({ mode, novelPath?, lineRange?, query? })`：按需查阅 `.nove/samples/` 中的 2015 年前经典真人小说节奏切片（仅限只读，防整段灌入污染窗口）。
  5. `submit_draft({ title, content, exitAnchor })`：仅写入当前 `run_id` 对应的 SQLite `staging` 缓冲区；或者直接解析写手最终回复入 `staging`。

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
| **逻辑 / 校验 / 抽取组** | `OutlinePlanner`、`Director`、`Auditor`、`Extractor`、`CanonReAuditor`、`CrystallizerAgent`、`Dreamer` | `medium` ~ `high`（优先保障多步因果、规则核对与结构化稳定） | 若模型支持采样控制，压低至 `0.1 ~ 0.3`；禁用高发散采样 |
| **创意 / 表达组** | `Writer`、`IdeationAgent` | `off` ~ `low`（避免过度内部推理导致正文说教腔、大纲感过重） | 在支持采样参数的模型上采用 `0.7 ~ 0.85`，按需叠加 `samplingParams.repetition_penalty` 抑制网文高频套话 |

**SDK 落地约束（基于 `@earendil-works/pi-agent-core@1.6.0` 与 `@earendil-works/pi-ai@1.6.0`）**：
1. `Agent` 原生接收 `thinkingLevel` 与 `thinkingBudgets`，但**不直接暴露 `temperature` / `samplingParams` 顶层配置项**；统一在 `agents/` 层通过包装 `streamFn`（或在 `onPayload`）按角色配置注入 `StreamOptions`。
2. 不得假设 `temperature` 对所有模型生效：`@earendil-works/pi-ai` 在开启思考模式、使用 `Claude Opus 4.7+` 或 OpenAI 推理模型时会自动过滤 `temperature`；同时 `ModelRuntime` 对已知忽略采样参数的模型家族（如 `gemini-3.8*`、`gemini-4*`，以及实测拒绝 `temperature` 的 `gpt-6-luna`）主动剥离 `temperature`、`top_p`、`top_k` 透传（防范未来 HTTP 400），节奏与字数控制优先依赖 `thinkingLevel`、分镜约束与后置句法扫描。
