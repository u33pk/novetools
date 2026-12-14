# Novetools

面向 **1000 章+（200~400 万字级）超长篇小说**的自动化创作 Agent 引擎与一体化桌面工作台。

底座基于 [`@earendil-works/pi-agent-core`](https://www.npmjs.com/package/@earendil-works/pi-agent-core) 与 [`@earendil-works/pi-ai`](https://www.npmjs.com/package/@earendil-works/pi-ai) 构建，零 MCP 依赖，以 Node.js 原生 **SQLite（WAL 模式）** 为唯一权威事务源，专注于解决长程创作中的**上下文腐烂（Context Rot）**、**设定吃书与战力崩坏**以及 **LLM 生成文本的“AI 味”**。

---

## 核心特性与技术壁垒

### 1. 抗腐烂上下文编译（Anti-Context-Rot Compilation）
- **跨章全新重编译**：主动牺牲跨章 Prompt Cache 命中率，每一章、每一个隔离角色均由 `ContextCompiler` 从外部时序记忆库全新编译干净上下文，绝不跨章无限拼接历史对话。
- **恒定窗口体量**：严格执行“指针而非载荷、渐进式披露、少但相关、新鲜度优先”四原则。常驻索引（`ActiveIndex`）严格限长（≤ 2500 Tokens），仅展开本章出场实体与当前地图，写到第 1000 章与第 10 章时的上下文体量保持同一量级。
- **防压缩悬崖（Anti-Compaction Cliff）**：世界观底层铁律、尺度天花板与文风禁区（`Constitution`）逐字钉死在系统指令顶层，永不进入任何摘要或压缩流程。

### 2. 五层时序记忆与跨卷休眠（5-Layer Temporal Memory & Dreaming）
- **题材无关内核 + 动态 `FacetRegistry`**：核心 Schema 仅包含通用叙事原语（实体、时序谓词、信息差、伏笔、因果事件）；修仙境界、硬科幻参数、都市职级等题材专属属性与防膨胀上限通过每本书的 `FacetRegistry` 动态声明。
- **时序事实窗口（`[validFromChapter, validToChapter]`）**：人物性格、所在位置、人际关系、持有物品的每一次变迁均采用“关闭旧窗口 + 开启新窗口”并附带原文证据引用（`evidenceQuote`），彻底杜绝向量覆盖导致的记忆错乱。
- **跨卷 `Dreaming`（Sleep-Time Compute）**：定期在离线阶段重放近期章节、降级已退场/死亡实体、重写限长 `Story Wiki`、巡检超期沉睡伏笔与战力/尺度通胀。

### 3. 三轨叙事、去 AI 味手术刀与 System One 语义决策层（Three-Track & De-AI Pipeline）
- **三轨叙事与角色抉择预演（P0~P2）**：将 `TruthBible`、`StateDelta`、伏笔台账与技能/物品面板降格为**后台不得违背的事实约束**，将人物三层内核（底线 / 惯性防御 / 可演化误区）与读者体验轨（全书 `confirmedReveals` 防重播、Scene–Sequel `AftershockDebt` 余波债务、`ReaderLoadBudget` 认知负荷预算）升格为前台目标；关键抉择章先执行盲区隔离的单轮 `CharacterChoiceSimulation` 角色推演再由 `Director` 分镜。
- **自然语言作家备忘录 + 2015 前经典样文按需探索**：`ContextCompiler` 将场记单转译为人类作家的《场景叙事备忘录》；内置 2015 年前经典文学切片库（张爱玲、亦舒、顾漫、桐华、匪我思存、猫腻、金庸、古龙，落地于 `.nove/samples/`），仅注入路径指针由写手按需通过 `explore_classic_samples` 工具查阅；连续章上章原文严格截断至末尾 600~800 字（大跳步章完全隔离）。
- **双轨文风与语义闸门 + 安全局部手术刀（`StyleEditor`）**：纯代码 `ProseStyleScanner` 扫描元话术泄露、AI 套话、多重定语堆砌、装饰性工程数字、对白占比与字数溢出；同时叠加可插拔 **System One 非自回归决策层（`src/decision/`，默认支持 OpenCode Go `jev-1.14`，兼容 `gemini-decision-1` / `gpt-6-luna-decision` / 自托管 `laya`）** 并发筛查段落级冰冷拆帧/面板播报腔（`jargon_overload`）、科普解说腔（`exposition_dump`）与世界媒介失真（`medium_drift`）。局部修改通过 `applySafeStyleReplacements` 严禁 `replaceAll`，严格保护角色姓名与标点边界。
- **混合文风渲染生产流水线（`RENDERING_STYLE` / `src/rendering/`，可选）**：在 `DRAFTING` 与 `STYLE_SCANNING` 之间接入可切换渲染引擎（支持 `off` / `seed_integrated` / `select_first_with_fallback` / `local_only` 四模式），将白描初稿按目标字数拆分为带 `dialogueAnchors` 与 `mustAvoid` 的滑窗事件段，由本地微调 14B LoRA（如 `style_zhanghui` / `style_intimate`）并发采样多路语感种子，经遵循“四不准”契约的受限整合器与 **纯代码 L0 门禁 + `JEV-1.14` 常识/跨段矛盾闸门 + 只读原子事实裁判** 三级验真后机械拼接，并受下游 `STYLE_EDITING` 防砍字保护，打破前沿大模型的工整闭环节拍（详见 [`docs/19-hybrid-style-renderer-pipeline.md`](docs/19-hybrid-style-renderer-pipeline.md)）。
- **三层客观评测体系（`src/quality/book-evaluator.ts`）**：确定性硬指标底座（40%）+ 基准 7.0 证据锚定扣分制 Rubric（60%）+ 木桶硬封顶律，根治 LLM 主观光环极化。

### 4. 全提案制立项、对抗编剧室与中途变轨冲突排雷（Genesis v2 & Writers' Room）
- **立项孵化、分形大纲与复杂度自适应（Genesis & v8.4~v8.5 Outline）**：支持 `proposal_first`（全提案制 + 一键确认）、`autopilot_test`（隔离 `SimulatedAuthorAgent` 真实协商模拟）与 `guided` 模式，经 `GenesisSlotGate`、`SAMPLING_PROSE` 样章试笔与 `outline-candidate-gate` 统一验收。复杂立项按工作流分诊进入最多 2 轮封闭对抗编剧室（`WRITERS_ROOM`）产出严格隔离的《机制与真相圣经（`TruthBibleRecord`）》；大纲章卡采用**宿主状态机 + 轻量章卡 + 分离门禁 + 字段级 Patch**（宿主自动回填 `fromState/fromStateKey` 并从 `knowledge` Delta 单源派生人物揭示进度，确定性结构修复与独立幕末五靶点语义复核分预算隔离），并配套 **9 类 × 3 宏观族冲突引擎轮换冷却（`src/outline/conflict-engine.ts`）** 与世界内生语法 **`DiegeticGrammar`**，在 Stage 2 新增 `world_medium_drift` 靶点防跨界串味与引擎贴标空心化。
- **按需题材工艺 Skill（`src/skills/`）**：特定题材结构与反套路知识外置为 `skills/genres/<id>/SKILL.md`，按 `genesis / planning / writing / audit` 四阶段切片按需加载，守住核心引擎题材无关红线。
- **中途变轨（Amendment）与时间偏离互锁**：创作中途可随时暂停并插入新脑洞、编辑修改要求，或由时间预算漂移自动锁定触发 `Amendment`，强制经 `CanonReAuditor` 对照 `1..N` 章扫描硬冲突并三选一裁决（**修改提案** / **剧情圆场桥段 Diegetic Bridge** / **带快照归档的受控回滚**）。

### 5. 哑光暗色极简桌面工作台（Matte Dark Cockpit GUI）
- **单窗口四层空间架构（`L0 ~ L3`）**：
  - `L0 全局脉搏顶栏`：左侧下拉菜单快速切换/新建书籍（无书时自动进入空状态引导页）、中部互锁状态机与单章/连续多章启停控制、右侧文风均值与向量队列监控。
  - `L1 一级导航轨`：`01 车间 (Studio)`、`02 变轨 (Blueprint)`、`03 记忆 (Codex)`、`04 休眠 (Dreaming)` 与底部 `05 引擎 (Settings)`。
  - `L2 创作车间 70/30 布局`：左侧千章目录树 + 中间 **70% 正文稿纸主画布**（支持“去 AI 味 X 光图层”、作家备忘录预览、衬线/无衬线切换与手改入库）+ 右侧 **30% 六阶流水线窄栏**（点击任一阶段卡片可平滑向左抽屉展开至 55% 查看完整场记单或手术刀 Before/After Diff）。
  - `L2 记忆设定集章节时光机`：顶部配备 `Ch.1 ~ Ch.N` **章节时光机滑块**，拖动滑块即可实时回溯任意历史章节切面的世界状态、实体属性与伏笔账本。
- **安静驾驶舱视觉原则**：全界面 95% 采用四级哑光暗灰阶（`#131416 ~ #1B1C20`）与低于 25% 饱和度的灰调语义微标，彻底消除视觉干扰；**唯独发生 API 认证失效、额度耗尽、网络断开等系统级 Error 时，才亮起唯一的高饱和警示红（`#E5484D`）**。

---

## 快速开始

### 1. 环境要求
- **Node.js**: `>= 22.19.0`（使用内置 `node:sqlite`）
- **包管理器**: `pnpm`

### 2. 安装与编译
```bash
pnpm install
pnpm run build
```

### 3. 配置模型与供应商（`.nove/config.json`）
首次运行会自动在项目根目录下生成 `.nove/config.json`（也可参考 [`.nove/config.example.json`](.nove/config.example.json)），或者启动 GUI 后直接在左下角 **【05 引擎】** 页面中可视化配置并热重载：
- 支持 `anthropic`、`openai`、`opencode-go`、`deepseek`、`openrouter`、`custom_openai` 等供应商；
- 支持配置自定义请求头（例如 `opencode-go` 的 `"x-opencode-session": "{{sessionId}}"` 动态会话占位符）；
- **11 大隔离 Agent 角色**（`ideation` / `simulatedAuthor` / `crystallizer` / `outlinePlanner` / `canonReAuditor` / `director` / `writer` / `styleEditor` / `auditor` / `extractor` / `dreamer`）可独立分配模型、思考等级（`thinkingLevel`）与采样参数；
- **System One 决策层（`decision`）**：支持标准 `/v1/systemone` 协议（如 OpenCode Go 托管的 `jev-1.14` / `gemini-decision-1` / `gpt-6-luna-decision` 或自托管开源 `laya`），断网或未启用时优雅降级；
- **混合文风渲染层（`styleRenderer`，可选）**：默认 `mode: "off"`，开启后可对接本地 OpenAI 兼容 vLLM / LoRA 服务（如 `style-zhanghui`、`style-intimate`），支持 `seed_integrated` / `select_first_with_fallback` / `local_only` 模式切换；
- **Embedding 衍生索引层**：支持任意 OpenAI 兼容向量端点（如 `qwen3-embedding-8b`、`bge-m3` 等），且异步执行绝不阻塞主事务落库。

### 4. 启动 GUI 工作台
```bash
# 方式一：启动 Electron 原生桌面端工作台
pnpm run gui

# 方式二：启动本地 Web 双栖工作台（默认监听 http://127.0.0.1:4173）
pnpm run gui:web
```

### 5. 类型检查与端到端验证脚本
```bash
# TypeScript 严格类型检查、编译与全量离线单元测试（32 项规划状态机 + 10 项混合渲染 = 42 项）
pnpm run typecheck && pnpm run build
node --test scripts/test-outline-state-machine.mjs scripts/test-hybrid-style-renderer.mjs

# 混合文风渲染 12 段真滑窗验收与多章连写实测（需配置本地 LoRA 端点）
node scripts/bench-hybrid-style-renderer.mjs
node scripts/bench-style-renderer-10ch.mjs --style=intimate --chapters=5 --reset

# T-07 单世界长程规划压测（30 / 60 / 300 章纯投影模式）
node scripts/bench-t07-300ch-outline.mjs --execute-chapters=30 --run-name=smoke30 --reset

# 多题材（scifi / romance / thriller / xianxia）去 AI 味端到端创作实测
node scripts/e2e-multigenre-prose.mjs scifi
node scripts/e2e-multigenre-prose.mjs romance
```

---

## 代码目录结构

`src/` 严格遵循单向依赖分层（详见 [`docs/04-module-boundaries.md`](docs/04-module-boundaries.md)）：

```text
src/
├── domain/        # 纯类型契约：五层记忆结构、StateDelta、三轨契约、状态机枚举、配置与 IPC 契约（零外部依赖）
├── outline/       # 纯确定性大纲引擎：题材节拍包（romance_v1 / solo_progression_v1 / general_ensemble_v1 / dialectic_arena_v1）、冲突引擎轮换（conflict-engine）、宿主状态机（planning-state）、字段级 Patch（card-patch）、pi-schema 硬契约（outline-schemas）、受控注册表（registry）、SlotGate、ArcSizer、TimeBudget、幕卷对账（reconciler）与 DryRunChecker
├── skills/        # 按需题材工艺 Skill 加载器（GenreSkillRegistry）：四阶段切片加载 skills/genres/<id>/SKILL.md 与项目覆盖
├── storage/       # SQLite WAL 持久化、Staging 检查点、单写者 ACID 提交、Outbox Markdown 投影
├── embedding/     # 独立 EmbeddingProvider、Tier A/B 分层向量与 FTS5 混合检索
├── decision/      # 可插拔 System One 非自回归决策层（标准 /v1/systemone 协议，兼容 jev-1.14 / laya）
├── memory/        # 时序事实查询、伏笔 6 阶账本、确定性硬冲突校验器（Verifier）、ActiveIndex（含余波/过期时钟）构建
├── quality/       # 2015 前经典真人小说样文库、ProseStyleScanner 纯代码度量器、安全局部修文阀（SafeStylePatch）与三层客观评测引擎
├── context/       # ContextCompiler：跨章干净上下文编译、O(1) PlanningCanonSnapshot、三轨导演输入、角色分级披露与自然语言作家备忘录
├── tools/         # 写手受控只读语义工具集（lookup_entity / search_memory / read_chapter_excerpt / explore_classic_samples）
├── agents/        # 基于 pi-agent-core 与 pi-ai 封装的 11 大隔离角色运行器（含 ScopedAgentSession 单阶段有界多轮、对抗编剧室与角色抉择预演）
├── rendering/     # 混合文风渲染流水线（HybridStyleRenderer）：白描分段（segmenter）、本地 14B 多路采样（local-seed-client）、纯代码 L0 门禁（l0-segment-gate）与三闸门闭环
├── pipeline/      # 书级互锁状态机：Blueprint（立项/编剧室/滚幕/跨卷/变轨）、outline-candidate-gate（统一候选验收）、Chapter（单章完整流水线，含可选 RENDERING_STYLE）、Dreaming（跨卷休眠）、Evaluation（异构盲审）
├── app/           # 核心宿主门面（NovelEngineHost）、多书工作空间管理器（BookWorkspaceManager）、配置加载
└── gui/           # Electron 主进程、Preload 安全桥、统一 JSON-RPC 路由与哑光暗色极简前端工作台
```

---

## 架构设计文档与开发铁律

- [`AGENTS.md`](AGENTS.md) — **Novetools 开发铁律（八大红线，所有贡献者与 AI Agent 必读）**
- [`docs/01-architecture.md`](docs/01-architecture.md) — 总体架构、双平面与 Pi Agent SDK 映射设计
- [`docs/02-memory-schema.md`](docs/02-memory-schema.md) — 五层时序记忆数据模型、SQLite Schema 与分层 Embedding 规范
- [`docs/03-pipeline-and-tools.md`](docs/03-pipeline-and-tools.md) — 单章状态机、交接契约、受控工具集、尺度治理与跨卷 Dreaming
- [`docs/04-module-boundaries.md`](docs/04-module-boundaries.md) — 代码模块边界、单向依赖规则与 Electron IPC 契约
- [`docs/05-genesis-and-amendment.md`](docs/05-genesis-and-amendment.md) — 开书立项孵化（Genesis）与中途改纲冲突重审（Amendment）
- [`docs/06-prose-quality.md`](docs/06-prose-quality.md) — 文风治理、2015 前真人小说样文对齐与局部手术刀去 AI 味工程方案
- [`docs/07-gui-architecture.md`](docs/07-gui-architecture.md) — Electron GUI 空间层级（`L0 ~ L3`）与“哑光暗色 · 安静驾驶舱”视觉规范
- [`docs/08-outline-and-genesis-v2.md`](docs/08-outline-and-genesis-v2.md) — 状态变化驱动大纲引擎（v2~v8.5）、时间跨度排片、对抗编剧室、500+ 章分形骨架、宿主状态机/字段级 Patch、冲突引擎轮换与幕/卷级投机流水线规范
- [`docs/09-objective-evaluation-system.md`](docs/09-objective-evaluation-system.md) — 三层客观评测体系与多 Agent 证据校准审计规范
- [`docs/10-three-track-narrative-engine.md`](docs/10-three-track-narrative-engine.md) — 三轨叙事引擎（P0~P2）、System One 语义决策层与 v6.5 补丁规范
- [`docs/11-v7-scale-parallelism-and-systemone-roadmap.md`](docs/11-v7-scale-parallelism-and-systemone-roadmap.md) — v7~v8.5 演进规划总览：流水线并行提速（`P-1~P-4`）、System One 进阶扩展（`S-1~S-5`）、1000 章分形底座与宿主状态机/混合渲染演进指针
- [`docs/12-benchmark-test-prompts.md`](docs/12-benchmark-test-prompts.md) — 全系十题多线复杂压测考题库（涵盖 `T-01 ~ T-10`，含科幻 28 星系峰会、APT 赛博朋克、搜打撤快穿、规则怪谈、论道修仙、洪荒封神同人、双时钟世代飞船与空气系轻小说）
- [`docs/13-director-brief-gate-validation.md`](docs/13-director-brief-gate-validation.md) — DirectorBriefGate 实测复核、误报修复、三模型两章对照与 Director 保留/换型依据
- [`docs/14-director-challenge.md`](docs/14-director-challenge.md) — 高风险章“主 Director + 挑战者”机制、字段验真、有限预算，以及六章 A/B 实测成本与默认关闭结论
- [`docs/15-showrunner-selection.md`](docs/15-showrunner-selection.md) — Showrunner / TruthBible 单变量选型协议、T-03 三模型实测与后续 ArcPlan 选型边界
- [`docs/16-style-renderer-finetuning-spec.md`](docs/16-style-renderer-finetuning-spec.md) — 专用文风渲染小模型（8B~14B）微调与多风格体系训练规范
- [`docs/17-experimental-small-model-divergence-and-jev-reranking.md`](docs/17-experimental-small-model-divergence-and-jev-reranking.md) — [实验性 · 暂未采纳] 小模型高熵发散与 System One (`jev`) 组合探索备忘
- [`docs/18-style-renderer-v2-5-delivery.md`](docs/18-style-renderer-v2-5-delivery.md) — `Qwen3-14B-Base` LoRA（`style_zhanghui v2.5`）微调交付报告与滑窗验收记录
- [`docs/19-hybrid-style-renderer-pipeline.md`](docs/19-hybrid-style-renderer-pipeline.md) — 混合文风渲染生产流水线（14B 多路种子 + 受限整合器 + L0/JEV/原子事实三闸门，已接入主干并完成双 LoRA 多章实测）
- [`docs/HANDOFF.md`](docs/HANDOFF.md) — 最新工程交接基线、v8.4~v8.5 与混合渲染验收记录及复现命令
