# 04. 代码模块边界与依赖方向

为防止后续开发过程中将数据库逻辑、Prompt 拼装逻辑、模型调用和写作工具耦合在一起，预设 `src/` 目录严格按**单向依赖分层**组织。

---

## 1. 目标目录结构与依赖图

```text
src/
├── domain/        # 纯类型契约：五层记忆结构、StateDelta、三轨契约、AuthorProfile/Roadmap、FacetRegistry、GenreSkill 契约、ChapterBrief、配置与 IPC 契约（零外部依赖）
├── outline/       # 纯确定性大纲与立项门禁引擎：题材节拍包（romance_v1 / solo_progression_v1 / general_ensemble_v1 / dialectic_arena_v1）、冲突引擎轮换（conflict-engine）、System One 工作流结果融合、GenesisSlotGate、ArcSizer、TimeBudget/Drift、pi-schema 运行时硬校验（outline-schemas）、宿主状态机与世界快照（planning-state）、白名单字段级 Patch（card-patch）、宿主注册表与 Lookahead 空间门禁共享上下文（registry/gate-context）、幕/卷/全书对账（reconciler/book-plan-audit）、DryRunChecker（含成长间隔/关键事件/地图跨幕发现与旅程/隔离域/外键硬检）
├── skills/        # 按需题材工艺 Skill 加载器（GenreSkillRegistry）：零外部依赖解析 `skills/genres/<id>/SKILL.md` 及 `.nove/skills/genres/` 覆盖，按 genesis/planning/writing/audit 四阶段切片编译并强制 Token 与组合上限
├── storage/       # SQLite WAL 持久化（sqlite-store，含 entities.gender/scope_volume 迁移）、纯函数规范化（entity-normalizer）、跨表 ACID 提交协调器（commit-coordinator，含同名去重与 chapter_run.memoryProposal 持久化）、Outbox 文件投影
├── embedding/     # EmbeddingProvider 抽象（本地/云端）、Tier A/B 向量检索与异步增量重建器
├── decision/      # 可插拔 System One 非自回归决策层（标准 /v1/systemone 协议，兼容 OpenCode Go jev-1.14 / 自托管 laya）
├── memory/        # 时序事实查询/窗口开关、两级伏笔账本（LongArcVault + ActiveArc）、硬冲突校验器（Verifier，含确定性时辰换算与余波豁免）、受控回滚、ActiveIndex（三轨快照）生成
├── quality/       # 2015 前经典样文库（exemplar-bank）、词表（lexicon）、纯代码扫描器（style-metrics）、安全局部修文阀（safe-style-patch）与三层客观评测引擎（book-evaluator）
├── context/       # ContextCompiler（数据组装）+ memo-renderer（零 DB 依赖纯渲染层）+ RepetitionGuard（含招牌口癖自动冷却）
├── tools/         # 受控只读工具集（lookup_entity / search_memory / read_chapter_excerpt / explore_classic_samples）及截断护栏
├── agents/        # AgentRuntimeInvoker 隔离内核（含 ScopedAgentSession 单阶段有界多轮与失败回滚、onSchemaFailure 诊断钩子）+ roles/ 按职责拆分的 6 大角色家族模块（11 大角色，含 outlinePlanner 的 ArcPlanner/OutlineDryRunner/OutlineCardPatcher 与 evaluation-roles 异构盲审/规划五靶点语义复核）+ IsolatedRoleAgentRunner 薄门面
├── rendering/     # 混合文风渲染流水线（HybridStyleRenderer）：白描分段器（segmenter）、本地 OpenAI 兼容 14B 多路采样客户端（local-seed-client）、纯代码 L0 确定性门禁（l0-segment-gate）与 L0/JEV/只读原子事实三级闭环
├── pipeline/      # Blueprint 状态机（含分形跨卷立项）、单章状态机（chapter-machine 含可选 RENDERING_STYLE + chapter-helpers 辅助职责 + chapter-recovery 候选恢复/修复分级 + director-brief-gate 分镜动作链验收 + director-challenge 高风险双候选协调/独立复核/整份择优）、Dreaming 调度器、EvaluationStateMachine（内置异构全书测评流水线）、AbortSignal 断点续跑
├── app/           # 核心宿主门面（NovelEngineHost）、多书工作空间管理器（BookWorkspaceManager）、配置加载
└── gui/           # Electron 主进程、Preload 安全桥、本地 Web 调试服务、统一 JSON-RPC 路由与“哑光暗色”前端工作台
```

### 严格单向依赖规则
- `domain/`：不依赖任何其他业务模块或数据库/SDK（可被 Electron 渲染进程 `import type` 零成本共享）。
- `outline/`：仅依赖 `domain/` 与 `@earendil-works/pi-schema`，**零数据库、零文件系统、零 LLM/Agent 依赖**；承载题材节拍模板、复杂度分诊、槽位硬门禁、幕长推算、运行时 Schema 校验、受控注册表、幕末对账、大纲预演校验与冷却账本计算。
- `skills/`：仅依赖 `domain/` 与 Node 原生文件模块（`node:fs`、`node:path`、`node:url`），**零数据库、零 LLM 依赖**；按阶段切片加载 `skills/genres/*/SKILL.md` 并执行组合上限与 Token 预算截断。
- `storage/`：仅依赖 `domain/` 与 Node 原生模块（`node:sqlite`、`node:fs`、`node:crypto`）。
- `embedding/`：依赖 `domain/`、`storage/`，**不依赖 `agents/` 或 `pi-agent-core`**。
- `decision/`：依赖 `domain/`、`embedding/`（复用 Key 解析），**不依赖 `agents/`、`storage/` 或 `pi-agent-core`**；提供纯 HTTP 标准 `/v1/systemone` 决策抽象与优雅降级。
- `memory/`：依赖 `domain/`、`outline/`、`storage/`、`embedding/`；封装所有时序查询、伏笔检索、ActiveIndex 三轨派生与硬冲突校验。
- `quality/`：依赖 `domain/`、`storage/`（仅 `book-evaluator.ts` 只读统计），**不依赖 `agents/` 或 `pipeline/`**。
- `context/`：依赖 `domain/`、`outline/`、`skills/`、`memory/`、`quality/`（仅样本指针推荐）、`storage/`（工具函数）；只读装配（含 O(1) 定长 `PlanningCanonSnapshot` 默认上限 `<= 7500 tokens` 且 `keyEventPolicies` 按卷/章窗裁剪，以及四阶段 Skill 切片编译），不负责写库。
- `tools/`：依赖 `domain/`、`memory/`、`quality/`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-schema`；**严禁向 `tools/` 注入写正式库能力**。
- `agents/`：依赖 `domain/`、`memory/`（时间推断工具）、`tools/`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`；各角色只负责运行独立 `Agent` 并返回结构化输出，**不直接操作 SQLite**。
- `rendering/`：依赖 `domain/`、`quality/`（`detectMetaLeaks`、`applySafeStyleReplacements`）、`embedding/`（仅复用 Key 解析）、`decision/`（`RenderedSegmentSemanticAuditResult` / `TypedDecisionProvider` 类型）与 `agents/`（`IsolatedRoleAgentRunner` 类型），**零数据库、零文件系统副作用**；内部 `l0-segment-gate.ts` 保持纯函数，整章产物由 `pipeline/` 统一落 staging 与提交。
- `pipeline/`：编排 `outline/`、`context/`、`agents/`、`rendering/`、`memory/`、`quality/`、`decision/`、`storage/`，掌控状态机流转、`staging` 检查点、`AbortSignal` 与单点 ACID Commit。`outline-candidate-gate.ts` 统一开书/跨卷/滚幕/Lookahead 的语义归一、宿主状态机投影与独立五靶点语义审计（含 `world_medium_drift`），`blueprint-machine.ts` 负责分离的 Stage 1 确定性字段级修复（同会话最多 3 轮，清零 blocker 与不可驳回 warning 后才进 Stage 2）与 Stage 2 独立语义复核 + 干净隔离字段级 Patcher（最多 4 轮复核 / 3 轮 Patch）及人工裁决，`commit-coordinator.ts` 最终校验候选 hash；不得绕过共享门禁直接落库。`chapter-recovery.ts` 仅依赖 `domain/`，专门负责候选稿排序/恢复与结构修复判定，不直接调用模型或数据库。`director-brief-gate.ts` 负责分镜动作链/Delta/伏笔/余波验收，确定性部分仅依赖 `domain/`，可选语义复核仅经 `decision/`，不得直接写数据库或调用 Writer。`director-challenge.ts` 负责高风险风险画像、双候选独立生成/修复、独立 reviewer 的字段验真和确定性整份 brief 择优；候选记录由单章状态机统一持久化，协调器不得直接写 Canon，Writer 只能读取最终胜出 brief。`ContextCompiler` 是唯一宿主冷却雷达装配点，向单章状态机与 Director 提供同一份人物名豁免后的 `RepetitionGuard`；门禁只消费权威结构化禁入事实，不从模型禁词反推人物禁入。
- `app/`：作为核心引擎对外唯一门面（`NovelEngineHost` 与 `BookWorkspaceManager`），不包含创作业务规则。
- `gui/`：仅依赖 `domain/`、`app/` 与 `quality/`（只读扫描辅助），通过纯 JSON-RPC / Electron IPC 通信，严禁绕过 `app/` 直接操纵数据库或 `agents/`。

---

## 2. 跨模块禁止清单（Anti-Patterns）

1. **禁止 `agents/` 直接读写文件系统或数据库**：所有输入来自 `context/` 编译出的消息，所有持久化经由 `pipeline/` 校验后交给 `storage/` 统一事务提交。
2. **禁止 `tools/` 产生主库副作用**：工具仅执行受限只读查询或向当前 `run_id` 的 `staging` 区写入草稿。
3. **禁止 `context/` 硬编码某类小说题材**：题材相关字段必须从项目的 `FacetRegistry` 配置动态读取渲染。
4. **禁止在事务提交路径内同步等待远程 Embedding**：向量写入只能走提交后的异步队列或可恢复的 `pending` 补偿任务。
5. **禁止跨越隔离边界共享 `Agent` 对话历史**：`IdeationAgent`、`CrystallizerAgent`、`CanonReAuditor`、`Director`、`Writer`、`Auditor`、`Extractor`、`Dreamer` 各自使用独立的 `Agent` 生命周期。
6. **禁止将核心引擎逻辑耦合到界面层**：`src/gui/` 仅作展示与交互转发，所有跨 `app/` 边界的数据交换必须保持纯 JSON 可序列化。

---

## 3. Electron 一体化 GUI 对接规范（`src/app/` 门面契约）

`src/app/` 暴露的 `NovelEngineHost` 与 `BookWorkspaceManager` 同时服务 CLI 脚本、本地 Web 调试端与 Electron 桌面端（Main ↔ Renderer IPC），严格遵守以下契约：

### 3.1 IPC 序列化铁律
- 所有跨 `app/` 边界的请求参数、返回快照与事件推送载荷，必须是**纯 JSON 可序列化（Structured Clone 兼容）**的数据结构，统一定义于 `src/domain/`。
- 严禁跨 `app/` 边界暴露 SQLite 连接句柄、`Agent` 实例、类的私有方法或不可序列化的回调函数。

### 3.2 五大命令控制面（Command Facades）
1. **`blueprint`（立项与中途设定变更控制）**
   - 启动/恢复/取消 `genesis` 或 `amendment` 流程；
   - 输入写手引导回复或编辑整改要求，拉取当前 `AuthorIntentDelta` 与结晶草案；
   - 获取 `CanonConflictReport` 并提交冲突裁决（`revise_proposal` / `diegetic_bridge` / `controlled_rewind`）；
   - 执行 `PREFLIGHT_REVIEW` 人工签字并触发 ACID 落库；
   - 对 `NEEDS_HUMAN` 的规划语义问题调用 `resolveOutlineSemanticReview`，仅接受当前 warning 的 fingerprint、理由和裁决人；严格模式必须重修，不能豁免。
2. **`pipeline`（单章创作与跨卷 Dreaming 控制）**
   - 查询书级全局运行态（`UNINITIALIZED` / `IDLE` / `BLUEPRINT_LOCKED` / `CHAPTER_RUNNING` / `DREAMING_RUNNING` / `PAUSED` / `NEEDS_HUMAN`）；
   - 启动单章或连续多章自动推进、随时触发 `pause()`（透传 `AbortSignal` 安全停在最近检查点）、从 `PAUSED` 断点续跑或丢弃重跑；
   - 处理单章 `NEEDS_HUMAN` 人工裁决（基于恢复的最佳候选局部手改、在剩余累计预算内授权重规划、或一键转入 `blueprint.startAmendment()`）；
   - 手动或按策略触发跨卷 `Dreaming` 离线整理。
3. **`memory`（五层记忆与时序切面只读查询）**
   - 支持传入任意历史章节切面 `atChapter?: number`，查询当时生效的实体面板、`TemporalFact` 关系/物品/状态快照（供未来 GUI 时间轴滑块回溯任意章节的世界状态）；
   - 查询 `ActiveIndex`、伏笔账本（含沉睡告警与回收链路）、因果时间线、限长 `story_wiki`、章节正文及多级不可变梗概。
4. **`workspace`（文件投影与人工编辑同步）**
   - 触发或查询 `export_outbox` 投影状态；
   - 检测外部或未来 GUI 编辑器对 `chapters/*.md`、`wiki/*.md` 的人工改动（对比 `content_hash`）并执行受控入库同步；
   - 查询后台衍生 Embedding（Tier A / Tier B）的待补算队列与索引健康度。
5. **`evaluation`（内置异构多路盲审测评控制）**
   - 触发全书（或指定章节区间）三层客观评测（Layer 1 纯代码底座 + 并行异构 Layer 2 Map-Reduce 盲审团 + Layer 2.5 跨席位木桶封顶校准）；
   - 支持配置自定义 `judges` 覆盖模型/供应商/温度/思考等级；
   - 查询历史 `evaluation_runs` 与最新测评报告，自动导出 `exports/evaluation-report.json` 与 `.md`。

### 3.3 统一事件推送流（Event Stream）
`NovelEngineHost` 提供单一订阅入口 `subscribe(listener: (event: EngineEvent) => void): () => void`（后期在 Electron 中直接一对一转发至 `ipcMain` / `MessagePortMain`）：
- `engine.status_changed`：书级互锁状态与活跃 `run_id` 变更；
- `run.stage_changed`：`blueprint_runs` / `chapter_runs` / `dreaming_runs` / `evaluation_runs` 状态机跃迁及 `staging` 检查点落盘通知；
- `agent.stream_delta`：当前活动隔离 Agent 的流式文本增量、思考状态及受控只读工具调用起止事件；
- `gate.human_required`：进入 `NEEDS_HUMAN`、`RESOLVING_CONFLICT` 或 `PREFLIGHT_REVIEW` 时主动推送待人工裁决的完整上下文包；
- `canon.committed`：单次 ACID 事务落库成功通知（附变更摘要与受影响实体/章节 ID 列表）；
- `embedding.progress`：后台异步衍生向量补算与重建进度。

### 3.4 优雅停机钩子（Graceful Shutdown）
- 暴露 `shutdown(options?: { timeoutMs?: number }): Promise<void>`：
  统一触发活动 Run 的 `AbortSignal` → 等待 `agent.waitForIdle()` 排空 → 确保 `staging` 检查点与 `export_outbox` 一致 → 正常关闭 SQLite WAL 连接。后期直接挂载到 Electron 的 `app.on("before-quit")`，确保用户在任意时刻关闭桌面窗口均不会产生半截脏数据或锁库。
