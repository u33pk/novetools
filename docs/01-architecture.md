# 01. 系统总览与架构设计

## 1. 项目定位与非目标

### 1.1 核心定位
打造一个面向 **1000 章以上（200万–400万字级）超长篇小说** 的自动化创作 Agent 系统。其核心壁垒不在于堆砌工具或外部集成，而在于**对抗长程上下文腐烂（Context Rot）**与**维持千万字级虚构世界的状态一致性**。

### 1.2 明确的非目标（Non-Goals）
- **不使用 MCP，不做大而全的工具集**：写小说不需要几十个工具，工具越多越分散模型叙事注意力。
- **不引入编码 Agent 套件**：不使用 `@earendil-works/pi-coding-agent` 中的 TUI、沙箱代码执行、文件补丁工具与编码导向压缩提示词。
- **不盲从跨章 Prompt Cache**：明确允许牺牲跨章前缀缓存命中率，以换取每一章、每一阶段都从零编译出最干净、最新鲜、无历史漂移的上下文窗口。
- **核心引擎与 GUI 严格解耦**：桌面端技术栈为 **Electron 一体化方案（兼本地 Web 调试服务 `src/gui/`）**，核心业务引擎全部收口在 `src/app/`（`NovelEngineHost`）及下层模块，GUI 仅通过纯 JSON 可序列化的 IPC / JSON-RPC 契约调用，严禁把创作逻辑耦合进前端界面层。

---

## 2. 核心设计原则（评判一切实现的标尺）

### 2.1 上下文管理四原则
1. **指针，而非载荷**：常驻上下文里只放目录索引与实体 ID 指针，具体档案与前文按当前场景需求加载。
2. **渐进式披露**：遵循 `索引层 -> 事件/状态时间线 -> 局部原文片段` 三层展开，不一次性倾倒全书设定。
3. **少，但要相关**：窗口装得下不代表用得好；与本场景无关的旧角色、旧地图规则必须排除在外。
4. **新鲜度是特性**：过时状态不会静默失效，它会直接误导模型写出前后矛盾的剧情。

### 2.2 记忆与防漂移原则
1. **防压缩悬崖（Compaction Cliff）**：世界观铁律、主角底线与文风红线逐字钉死在系统区，绝不进入滚动摘要。
2. **不做“摘要的摘要”**：1000 章级小说若靠多轮文本摘要滚动压缩，必然导致严重的信息失真；事实状态改由时序结构化状态机维护，梗概采用“单章→幕→卷”不可变分层汇总。
3. **防模型自我投毒（Anti-Self-Poisoning）**：模型自身产生的幻觉是最危险的记忆污染源。所有抽取状态必须经过 `Staging -> 硬校验/语义审校 -> 事务 Commit` 闸门，且附带原文溯源（Provenance）。
4. **真隔离，不做伪隔离**：规划、正文写作、审校纠错、状态抽取、跨卷整理各自拥有独立上下文窗口，接缝处只传紧凑的结构化交接物。

---

## 3. 双平面总体架构

系统在逻辑上划分为**记忆存储平面（Memory Plane）**与**运行时上下文平面（Runtime Plane）**，并由**书级调度器**统一协调三条主回路：**立项/中途修订回路（`blueprint_runs`）**、**单章创作回路（`chapter_runs`）**与**跨卷整理回路（`dreaming_runs`）**：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                运行时平面（pi-agent-core + System One 决策层）             │
│                                                                         │
│  [Genesis / Amendment Loop] (语义分诊 -> 提案 -> [WRITERS_ROOM] -> 门禁) │
│         │ (ACID Commit / 锁定与失效旧草稿)                              │
│         ▼                                                               │
│  [CharacterChoiceSim (关键抉择章)] ─► [三轨 Director] ─► [ContextCompiler]│
│      ▲                                                       │          │
│      │ (REJECT_STRUCTURAL)                                   ▼          │
│  [Auditor] ◄─ [STYLE_SCANNING ⇄ STYLE_EDITING] ◄─ [RENDERING_STYLE(可选)] ◄─ [Writer]
│      │ (PASS)                                     (14B种子+受限整合+L0/JEV/事实) │
│      ▼                                                                  │
│  [Extractor Agent] ──► [Deterministic Verifier] ──► [ACID Committer]    │
└──────────────────────────────────────────────────────────┬──────────────┘
                                                           │ 事务提交 / 检索
┌──────────────────────────────────────────────────────────▼──────────────┐
│                     记忆存储平面（SQLite WAL + 投影）                     │
│                                                                         │
│  L0: chapters（不可变原文）      L1: constitution（铁律 + 媒介锚定 + Facet）│
│      + author_profile / book_roadmap (+ TruthBible) / volume / arc / cards│
│  L2: canon_state（实体/时序事实/6阶伏笔账本/因果时间线）                  │
│  L3: story_wiki（限长叙事百科）  L4: summaries + ActiveIndex（三轨快照）  │
│  Derived: FTS5 + 分层 Embedding（Tier A 结构语义 / Tier B 场景原文）     │
│  Offline: Dreaming 跨卷整理引擎（快照事务原子提交）                      │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 4. 与 Pi Agent SDK (`1.6.0`) 的架构映射

本项目直接基于 `@earendil-works/pi-agent-core`、`@earendil-works/pi-ai` 与 `@earendil-works/pi-schema`：

| SDK 能力 | 在本系统中的精确用法 |
| :--- | :--- |
| `Agent` / `agentLoop` / `ScopedAgentSession` | 每个创作阶段（规划/写作/审校/抽取/Dreaming）各自实例化独立 `Agent`，实现严格跨阶段上下文隔离；单阶段内部需要有序拆步时（如 2 轮 `LayerExpander`、单幕 4 章/批 `OutlineDryRunner` + Stage 1 轻量修复）复用单阶段 `ScopedAgentSession` 吃满局部 Prompt Cache，且每次失败重试前自动回滚 `agent.state.messages` 至轮前检查点，严禁跨章/跨阶段共享历史。 |
| `SystemMessage.sections` | 利用 `pi-ai` 原生分区补丁能力，清晰隔离 `invariants`（钉死铁律）、`active_index`（活跃目录）、`stage_rules`（当前阶段行为约束）。 |
| `prepareRequest` | 每次跨章/跨阶段前由 `ContextCompiler` 注入新鲜编译的规范上下文；单阶段多轮内（如 1~2 次查库或局部修订）保持前缀不变以保留局域缓存。 |
| `transformContext` | 在 `AgentMessage[]` 层对超长工具返回或临时轮次做兜底裁剪与安全保护。 |
| `finishTurn` | 控制单阶段内的闭环终止或继续（如限制单阶段最大工具轮次、审校结构化输出兜底）。 |
| `beforeToolCall` / `afterToolCall` | 强制拦截越权参数、强制对工具输出做 Token 截断与 `[Truncated]` 标记。 |
| `AbortSignal` (`agent.abort()` / `waitForIdle()`) | 全链路透传中断信号，配合 `staging_runs` 实现任意时刻安全停机与零脏数据续跑。 |
| `createModels` (`pi-ai`) | 按阶段配置不同模型与 `thinkingLevel`（如规划/审校/Dreaming 用强推理模型，正文写作选文风优异模型）。 |
| `streamFn` 包装层 | 注入分角色 `temperature`、`samplingParams`（如 `repetition_penalty`）、`cacheRetention`、自定义 HTTP `headers`（支持 `{{sessionId}}`/`{{role}}`/`{{uuid}}`/`{{env:...}}` 模板变量及 `x-opencode-session` 自动注入），并由 `pi-ai` 按模型能力自动过滤不兼容的 `temperature`（如思考模型与 `Claude Opus 4.7+`）。 |
| Embedding 独立抽象 | `@earendil-works/pi-ai` 不提供 Embedding API，由项目内的 `EmbeddingProvider` 接口独立承载。 |
| System One 决策独立抽象 | `@earendil-works/pi-ai` 不提供非自回归类型化决策原语，由项目内 `src/decision/` 的 `TypedDecisionProvider`（标准 `/v1/systemone` 协议，兼容 `jev-1.14` / `gemini-decision-1` / 自托管 `laya`）独立承载，用于立项语义分诊、抉择触发、段落级语义病灶闸门与混合渲染常识/跨段矛盾审错。 |
| 混合文风渲染层（可选） | `src/rendering/` 的 `HybridStyleRenderer` 对接本地 OpenAI 兼容小模型 LoRA 采样端点（如 4×T10 vLLM `style-zhanghui` / `style-intimate`）与受限整合器，经纯代码 L0 / `JEV-1.14` / 只读原子事实三闸门验真后输出章节正文，默认 `mode: "off"`，详见 `docs/19-hybrid-style-renderer-pipeline.md`。 |
