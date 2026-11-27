# 04. 代码模块边界与依赖方向

为防止后续开发过程中将数据库逻辑、Prompt 拼装逻辑、模型调用和写作工具耦合在一起，预设 `src/` 目录严格按**单向依赖分层**组织。

---

## 1. 目标目录结构与依赖图

```text
src/
├── domain/        # 纯类型契约：五层记忆结构、StateDelta、AuthorProfile/Roadmap、FacetRegistry、ChapterBrief、状态机枚举（零外部依赖）
├── outline/       # 纯确定性大纲与立项门禁引擎：题材节拍包（含 romance_v1）、GenesisSlotGate、ArcSizer、TimeBudget/Drift 校验、DryRunChecker（含时间流/视角/开合形态）、动作/舞台/意象冷却
├── storage/       # SQLite WAL 持久化、迁移、Staging 表（含 blueprint_runs/canon_snapshots）、ACID 单写者提交、Outbox 文件投影
├── embedding/     # EmbeddingProvider 抽象（本地/云端）、Tier A/B 向量检索与异步增量重建器
├── memory/        # 时序事实查询/窗口开关、伏笔账本查询、硬冲突校验器（Verifier，含 Planned vs Observed Delta 对账与平行视角时间交叠校验）、受控回滚计算、ActiveIndex 生成
├── context/       # ContextCompiler：跨章/跨阶段按 Token 预算编译干净上下文、角色分级披露、动作/意象冷却与作家分镜备忘录渲染
├── tools/         # 受控只读工具集（lookup_entity / search_memory / read_chapter_excerpt / explore_classic_samples）及截断护栏
├── agents/        # 基于 @earendil-works/pi-agent-core 与 pi-ai 封装的隔离角色（Ideation/SimulatedAuthor/Crystallizer/CanonReAuditor/Director/Writer/StyleEditor/Auditor/Extractor/Dreamer）
├── pipeline/      # 书级互锁调度、Blueprint（立项/中途修订）状态机、单章有限状态机、Dreaming 调度器、AbortSignal 断点续跑
└── app/           # 核心宿主门面（NovelEngineHost，预留 Electron IPC 对接契约）、CLI 入口、配置加载（前期不含任何 GUI 代码）
```

### 严格单向依赖规则
- `domain/`：不依赖任何其他业务模块或数据库/SDK（未来可直接被 Electron 渲染进程 `import type` 零成本共享）。
- `outline/`：仅依赖 `domain/`，**零数据库、零文件系统、零 LLM/SDK 依赖**；承载题材节拍模板、槽位硬门禁、幕长推算、大纲预演校验与冷却账本计算，供 `pipeline/`、`context/`、`memory/` 复用。
- `storage/`：仅依赖 `domain/` 与 Node 原生模块（`node:sqlite`、`node:fs`、`node:crypto`）。
- `embedding/`：依赖 `domain/`、`storage/`，**不依赖 `agents/` 或 `pi-agent-core`**。
- `memory/`：依赖 `domain/`、`outline/`、`storage/`、`embedding/`；封装所有时序查询、伏笔检索与硬冲突检验（含 Planned vs Observed `StateDelta` 对账）。
- `context/`：依赖 `domain/`、`outline/`、`memory/`（只读装配与冷却账本读取，不负责写库）。
- `tools/`：依赖 `domain/`、`memory/`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-schema`；**严禁向 `tools/` 注入写正式库能力**。
- `agents/`：依赖 `domain/`、`tools/`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`；各角色只负责按输入运行独立 `Agent` 并返回结构化输出，**不直接操作 SQLite**。
- `pipeline/`：编排 `outline/`、`context/`、`agents/`、`memory/`、`storage/`，掌控状态机流转、`staging` 检查点、`AbortSignal` 与单点 ACID Commit。
- `app/`：作为核心引擎对外唯一门面（`NovelEngineHost`），向上同时服务前期 CLI/测试与后期 Electron 主进程 / UtilityProcess IPC 桥接，不包含创作业务规则。

---

## 2. 跨模块禁止清单（Anti-Patterns）

1. **禁止 `agents/` 直接读写文件系统或数据库**：所有输入来自 `context/` 编译出的消息，所有持久化经由 `pipeline/` 校验后交给 `storage/` 统一事务提交。
2. **禁止 `tools/` 产生主库副作用**：工具仅执行受限只读查询或向当前 `run_id` 的 `staging` 区写入草稿。
3. **禁止 `context/` 硬编码某类小说题材**：题材相关字段必须从项目的 `FacetRegistry` 配置动态读取渲染。
4. **禁止在事务提交路径内同步等待远程 Embedding**：向量写入只能走提交后的异步队列或可恢复的 `pending` 补偿任务。
5. **禁止跨越隔离边界共享 `Agent` 对话历史**：`IdeationAgent`、`CrystallizerAgent`、`CanonReAuditor`、`Director`、`Writer`、`Auditor`、`Extractor`、`Dreamer` 各自使用独立的 `Agent` 生命周期。
6. **禁止在基座阶段引入 GUI 依赖或将核心逻辑耦合到界面层**：基座阶段不得安装 Electron 或前端框架，所有对外数据交换必须保持纯 JSON 可序列化。

---

## 3. Electron 一体化 GUI 预留对接规范（`src/app/` 门面契约）

虽然前期不推进 GUI 开发，但 `src/app/` 暴露的 `NovelEngineHost` 必须从第一天起满足未来 Electron（Main / UtilityProcess ↔ Renderer IPC）的零重构对接要求：

### 3.1 IPC 序列化铁律
- 所有跨 `app/` 边界的请求参数、返回快照与事件推送载荷，必须是**纯 JSON 可序列化（Structured Clone 兼容）**的数据结构，统一定义于 `src/domain/`。
- 严禁跨 `app/` 边界暴露 SQLite 连接句柄、`Agent` 实例、类的私有方法或不可序列化的回调函数。

### 3.2 四大命令控制面（Command Facades）
1. **`blueprint`（立项与中途设定变更控制）**
   - 启动/恢复/取消 `genesis` 或 `amendment` 流程；
   - 输入写手引导回复或编辑整改要求，拉取当前 `AuthorIntentDelta` 与结晶草案；
   - 获取 `CanonConflictReport` 并提交冲突裁决（`revise_proposal` / `diegetic_bridge` / `controlled_rewind`）；
   - 执行 `PREFLIGHT_REVIEW` 人工签字并触发 ACID 落库。
2. **`pipeline`（单章创作与跨卷 Dreaming 控制）**
   - 查询书级全局运行态（`UNINITIALIZED` / `IDLE` / `BLUEPRINT_LOCKED` / `CHAPTER_RUNNING` / `DREAMING_RUNNING` / `PAUSED` / `NEEDS_HUMAN`）；
   - 启动单章或连续多章自动推进、随时触发 `pause()`（透传 `AbortSignal` 安全停在最近检查点）、从 `PAUSED` 断点续跑或丢弃重跑；
   - 处理单章 `NEEDS_HUMAN` 人工裁决（局部手改草稿、授权重规划、或一键转入 `blueprint.startAmendment()`）；
   - 手动或按策略触发跨卷 `Dreaming` 离线整理。
3. **`memory`（五层记忆与时序切面只读查询）**
   - 支持传入任意历史章节切面 `atChapter?: number`，查询当时生效的实体面板、`TemporalFact` 关系/物品/状态快照（供未来 GUI 时间轴滑块回溯任意章节的世界状态）；
   - 查询 `ActiveIndex`、伏笔账本（含沉睡告警与回收链路）、因果时间线、限长 `story_wiki`、章节正文及多级不可变梗概。
4. **`workspace`（文件投影与人工编辑同步）**
   - 触发或查询 `export_outbox` 投影状态；
   - 检测外部或未来 GUI 编辑器对 `chapters/*.md`、`wiki/*.md` 的人工改动（对比 `content_hash`）并执行受控入库同步；
   - 查询后台衍生 Embedding（Tier A / Tier B）的待补算队列与索引健康度。

### 3.3 统一事件推送流（Event Stream）
`NovelEngineHost` 提供单一订阅入口 `subscribe(listener: (event: EngineEvent) => void): () => void`（后期在 Electron 中直接一对一转发至 `ipcMain` / `MessagePortMain`）：
- `engine.status_changed`：书级互锁状态与活跃 `run_id` 变更；
- `run.stage_changed`：`blueprint_runs` / `chapter_runs` / `dreaming_runs` 状态机跃迁及 `staging` 检查点落盘通知；
- `agent.stream_delta`：当前活动隔离 Agent 的流式文本增量、思考状态及受控只读工具调用起止事件；
- `gate.human_required`：进入 `NEEDS_HUMAN`、`RESOLVING_CONFLICT` 或 `PREFLIGHT_REVIEW` 时主动推送待人工裁决的完整上下文包；
- `canon.committed`：单次 ACID 事务落库成功通知（附变更摘要与受影响实体/章节 ID 列表）；
- `embedding.progress`：后台异步衍生向量补算与重建进度。

### 3.4 优雅停机钩子（Graceful Shutdown）
- 暴露 `shutdown(options?: { timeoutMs?: number }): Promise<void>`：
  统一触发活动 Run 的 `AbortSignal` → 等待 `agent.waitForIdle()` 排空 → 确保 `staging` 检查点与 `export_outbox` 一致 → 正常关闭 SQLite WAL 连接。后期直接挂载到 Electron 的 `app.on("before-quit")`，确保用户在任意时刻关闭桌面窗口均不会产生半截脏数据或锁库。
