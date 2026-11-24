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

### 3. 工程化“去 AI 味”手术刀流水线（De-AI Prose Pipeline）
- **自然语言作家备忘录**：禁止向写手 Agent 倾倒机械 JSON 结构，`ContextCompiler` 自动将场记单转化为人类作家的《场景叙事备忘录》，注入角色即时目标、认知盲区与潜台词。
- **2015 前经典真人名作节奏对齐**：内置 2015 年前经典真人文学切片库（言情/穿越/武侠/悬疑等），按题材与场景动态检索注入句法节奏锚点，并配备 3-gram 查重防抄袭护栏。
- **700 字前文截断防近亲繁殖**：上章原文参考严格截断至末尾 600~800 字，阻断 AI 语言习惯在长程接力中自我强化。
- **纯代码度量 + 局部手术刀修文（`StyleEditor`）**：`ProseStyleScanner` 以纯代码确定性扫描 50+ 高频 AI 口癖、病态精确量化数字（毫米/百分比/钟点报时）、说教式心理总结与句长标准差；发现病灶后由独立的 `StyleEditor` 仅对病灶原句执行局部手术刀替换（`Surgical Span Editing`），严禁整章重写。

### 4. 苏格拉底立项引导与中途改纲排雷（Blueprint & Canon Re-Audit）
- **立项孵化（Genesis）**：通过启发式对话引导作者发掘“为了这盘醋包的饺子”，自动结晶出世界铁律、防膨胀标尺与“远粗近细”的卷幕蓝图。
- **中途变轨（Amendment）与冲突雷达**：创作中途可随时暂停并插入新脑洞或编辑修改要求，强制触发 `CanonReAuditor` 对照已落库的 `1..N` 章扫描硬冲突，并提供三种排雷裁决：**修改提案**、**生成后续剧情圆场桥段（Diegetic Bridge）** 或 **带快照归档的受控回滚（Controlled Rewind）**。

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
- 9 大隔离 Agent 角色（`ideation` / `crystallizer` / `canonReAuditor` / `director` / `writer` / `styleEditor` / `auditor` / `extractor` / `dreamer`）可独立分配模型与采样温度；
- Embedding 衍生索引层支持任意 OpenAI 兼容向量端点（如 `qwen3-embedding-8b`、`bge-m3` 等），且异步执行绝不阻塞主事务落库。

### 4. 启动 GUI 工作台
```bash
# 方式一：启动 Electron 原生桌面端工作台
pnpm run gui

# 方式二：启动本地 Web 双栖工作台（默认监听 http://127.0.0.1:4173）
pnpm run gui:web
```

### 5. 运行端到端验证脚本
```bash
# 核心记忆库、状态机与断电恢复全链路自检
node scripts/smoke-test.mjs

# 多题材（scifi / romance / thriller / xianxia）2500字去 AI 味端到端创作实测
node scripts/e2e-multigenre-prose.mjs scifi
node scripts/e2e-multigenre-prose.mjs romance
```

---

## 代码目录结构

`src/` 严格遵循单向依赖分层（详见 [`docs/04-module-boundaries.md`](docs/04-module-boundaries.md)）：

```text
src/
├── domain/        # 纯类型契约：五层记忆结构、状态机枚举、文风报告与 IPC 契约（零外部依赖）
├── storage/       # SQLite WAL 持久化、Staging 检查点、单写者 ACID 提交、Outbox Markdown 投影
├── embedding/     # 独立 EmbeddingProvider、Tier A/B 分层向量与 FTS5 混合检索
├── memory/        # 时序事实查询、伏笔账本、确定性硬冲突校验器（Verifier）、ActiveIndex 构建
├── context/       # ContextCompiler：跨章干净上下文编译、自然语言作家备忘录、反套路冷却统计
├── quality/       # 2015 前经典真人小说样文库、高频 AI 口癖词表与 ProseStyleScanner 纯代码度量器
├── tools/         # 写手受控只读语义工具集（lookup_entity / search_memory / read_chapter_excerpt）
├── agents/        # 基于 pi-agent-core 与 pi-ai 封装的 9 大隔离角色运行器
├── pipeline/      # 书级互锁状态机：Blueprint（立项/变轨）、Chapter（单章6阶）、Dreaming（跨卷休眠）
├── app/           # 核心宿主门面（NovelEngineHost）、多书工作空间管理器（BookWorkspaceManager）、配置加载
└── gui/           # Electron 主进程、Preload 安全桥、统一 JSON-RPC 路由与哑光暗色极简前端工作台
```

---

## 架构设计文档与开发铁律

- [`AGENTS.md`](AGENTS.md) — **Novetools 开发铁律（八大红线，所有贡献者与 AI Agent 必读）**
- [`docs/01-architecture.md`](docs/01-architecture.md) — 总体架构与抗腐烂上下文编译设计
- [`docs/02-memory-schema.md`](docs/02-memory-schema.md) — 五层时序记忆数据模型与 SQLite Schema 规范
- [`docs/03-pipeline-and-tools.md`](docs/03-pipeline-and-tools.md) — 单章状态机、受控工具集、尺度治理与跨卷 Dreaming
- [`docs/04-module-boundaries.md`](docs/04-module-boundaries.md) — 代码模块边界、单向依赖规则与宿主契约
- [`docs/05-genesis-and-amendment.md`](docs/05-genesis-and-amendment.md) — 开书立项孵化（Genesis）与中途改纲冲突重审（Amendment）
- [`docs/06-prose-quality.md`](docs/06-prose-quality.md) — 文风治理、2015 前真人小说样文对齐与局部手术刀去 AI 味工程方案
- [`docs/07-gui-architecture.md`](docs/07-gui-architecture.md) — Electron GUI 空间层级（`L0 ~ L3`）与“哑光暗色 · 安静驾驶舱”视觉规范
