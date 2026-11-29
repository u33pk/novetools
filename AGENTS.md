# AGENTS.md — Novetools 开发铁律

本项目是一个**面向 1000 章+ 超长篇小说自动化创作的 Agent 系统**，核心竞争力在于**极致的上下文管理与长程记忆管理**，底座基于 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai`。

任何接手本仓库的 AI Agent 或开发者，必须严格遵守以下开发铁律。**违反任一条铁律的架构捷径或代码均视为不合格实现。**

---

## 一、技术栈与 SDK 选型红线

1. **包依赖边界**：
   - 仅使用 `@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`@earendil-works/pi-schema`（当前锁定 `1.6.0`）。
   - **严禁引入**已废弃的 `@mariozechner/pi-*` 包。
   - **严禁引入** `@earendil-works/pi-coding-agent`、`@earendil-works/pi-mcp` 或任何 MCP 协议栈。
2. **运行时环境与 GUI 分阶段策略**：
   - Node.js `>= 22.19.0`，TypeScript ESM（`"type": "module"`，`moduleResolution: "NodeNext"`，`strict: true`）。
   - 终端形态选定为 **Electron 一体化跨平台桌面端**（Node 主进程直连核心引擎 `NovelEngineHost` 与 `node:sqlite`，通过 `contextBridge` 暴露纯 JSON 可序列化 IPC 契约）。
   - **GUI 层级与视觉铁律（详见 `docs/07-gui-architecture.md`）**：
     - **层级铁律**：采用 `L0（全局脉搏顶栏）+ L1（一级导航轨）+ L2（四大工作区：创作车间 / 脑洞与变轨 / 记忆与设定集 / 跨卷休眠室）+ L3（人类裁决闸门与系统 Error 拦截）` 单窗口架构；无书时进空状态页，有书时直接进入上次打开的书并通过 `L0` 顶栏左侧原生 `<select>` 书籍切换器（配独立新建/关闭按钮）切换/新建书籍；【创作车间】坚持 **70% 稿纸主画布 + 30% 右侧流水线窄栏（点击可向左抽屉展开详情）**。
     - **视觉铁律（安静驾驶舱 / Matte Dark Cockpit）**：全界面采用哑光暗色灰阶（`#131416` ~ `#1B1C20`）与超低饱和度（<25%）灰调语义微标，严禁引入刺眼的纯黑纯白、高饱和霓虹渐变或喧宾夺主的主题色块；**唯一的高饱和颜色例外是系统级硬故障（API 失效、额度不足、网络连接失败、数据库异常），此时必须使用醒目的高饱和警示红（`#E5484D`）**。
   - 修改架构或模块边界时，必须同步更新 `docs/` 与本 `AGENTS.md`。

---

## 二、上下文管理铁律（对抗 Context Rot）

1. **遵循四条第一性原则**：
   - **指针而非载荷**：上下文只放活跃索引与指针，重内容按需检索。
   - **渐进式披露**：仅展开本章出场实体与当前所需细节，禁止倾倒全书设定集。
   - **少，但要相关**：无关人物、已离开地图背景、过时剧情不得进入写手窗口。
   - **新鲜度是特性**：必须注入当前生效状态，严禁把已失效的历史状态混入当前事实。
2. **跨章重编译，不保跨章缓存**：
   - 允许并主动牺牲跨章 Prompt Cache 命中率。
   - 每章、每个隔离阶段必须通过 `ContextCompiler` 从外部记忆库**全新编译**干净上下文，严禁把多章历史对话无限拼接（append-only）跨章保留。
   - 单章单阶段内部的多轮交互（如工具查询、局部修订）保持前缀只追加不改写。
   - **角色生态分级披露**：非群像剧场景区分核心人物（`protagonist`/`major`，展开完整档案与限长 Wiki）、常驻生活圈配角（`supporting`/`minor`，仅注入轻量定位、声线以及**参战/出场必需的完整 `custom_facet:*` 技能/物品/归属事实**）与场景临时群演（`ambientCast`，仅用于营造多人氛围，**严禁写入持久实体库**）。
   - **真相圣经隔离红线**：复杂立项编剧室产出的《机制与真相圣经（`TruthBibleRecord`）》仅作蓝图级只读资产喂给 `OutlineDryRun` 与单章 `Director`，**绝对禁止整份注入 `Writer` 窗口**，防止提前剧透与上下文腐烂。
3. **铁律层永不进压缩（防 Compaction Cliff）**：
   - 世界观底层法则、主角底线、文风禁忌（`constitution`）必须逐字钉死在系统指令区，**禁止进入任何摘要或自动压缩流程，禁止模型静默修改**。
4. **阶段真隔离与“三轨导演 → 前台聚焦拍戏”边界**：
   - 俯瞰排片（大纲与滚动 Dry-Run）、三轨分镜编排（Director）、正文写作（Writer）、风格手术刀（StyleEditor）、一致性审校（Auditor）、状态抽取（Extractor）、跨卷整理（Dreamer）以及无人值守模拟作者（SimulatedAuthor）必须运行在**彼此隔离的 `Agent` 实例 / 循环上下文**中，接缝处只传递结构化交接物，严禁共享推理噪声上下文。
   - **三轨叙事、角色预演与前台/后台分离（详见 `docs/10-three-track-narrative-engine.md`）**：`TruthBible`、`StateDelta`、伏笔台账与技能/物品面板是**后台不得违背的事实约束**，禁止当作正文逐项点卯的 KPI；在关键抉择章（高强度转折、余波到期或不可逆信念/关系跃迁），先对 `1~2` 名核心角色执行盲区隔离的单轮 `CharacterChoiceSimulation` 推演，再由 `Director` 同时读取**世界轨（含小时/跨天过期时钟与跨线回切锚点）、人物轨（核心人物三层内核与抉择预演）与读者轨（全书 `confirmedReveals` 防重播、`AftershockDebt` 余波债务、`ReaderLoadBudget` 认知负荷预算）**，并在遇到逾期余波或揭示冲突时行使三轨覆盖权，每场戏只设 1 个唯一 `primaryExperienceGoal`。
   - **世界媒介防同质化、命名文化与角色性别锚定**：混合题材（如 VR 网游武侠、封闭限时副本等）必须在 `ReaderContract.worldMediumAnchor` 仅钉死客观媒介、真实失败/死亡后果与**群像生态分化原则**，**严禁把特定性格、报秒算 CD 或死战不退写成全员统一模板**；所有角色实体须锚定 `gender`（唯一归一化 `[男]`/`[女]`）防代词跨章漂移；角色命名须贴合世界观媒介（`namingCulture`，如网游玩家多用五花八门带梗/直白 ID 与简称而非整齐古风假名），高光角色的外号必须通过他人台词自然喊出或经具体事件现场催生（`DiegeticNicknamePlan`），严禁在出场旁白里简历式硬塞（v6.5 规范，详见 `docs/10-three-track-narrative-engine.md` 第 8 节）。
   - **三层规则判定（禁止用题材正则猜语义）**：上游能结构化标注的（`elapsedMinutes / calendarMonth / shockType / setpieceKey / revealTopicKey`）一律走 Schema 确定性字段，禁止在底层存储或冷却器中硬编码特定题材词表正则；真正需要语义判断的立项分诊、抉择触发与段落级拆帧腔/解说腔/媒介失真闸门，通过可插拔 System One 决策层（`src/decision/`，兼容 `/v1/systemone` 的 `jev-1.14` / `laya` 等）按校准概率级联处理。
   - **角色存活红线、退场强锁与物理阻隔持久化（v6.5 规范，详见 `docs/10` 第 8 节）**：未到预定退场章的核心角色严禁越权提前写死或抢演后章高潮；正文一旦发生不可逆死亡/淘汰出局，`Extractor` 必须写入规范枚举 `exists_status = "dead" | "eliminated"` + `lifecycle = "deceased"`（严禁用自由长句漏锁状态）；剧情中产生的物理封门/分队隔离须作为持久事实入库，未写出物理合流前严禁同台；小时级副本须落盘数值 `elapsedMinutes` 并严禁混用小时与时辰单位。
   - **Scene–Sequel 余波豁免**：重大死亡/出局、背叛或误判后必须登记 `AftershockDebt` 并在 1~2 章内消化反应与两难；当本章主导目标为 `process_aftershock / slice_of_life / farewell / deepen_bond` 且产出余波消化或人物信念迁移时，`Verifier` 合法豁免世界轨 `DELTA_MISSED`，禁止用机械状态变化指标扼杀人物留白与人情余波。
   - **线索 6 阶防重播与排片层前移**：伏笔追踪 `seeded -> noticed -> interpreted -> confirmed -> acted_upon -> metabolized`，已进入 `confirmed` 的揭示禁止换批角色退回重演公审；`OutlineDryRun` 门禁前置拦截连续 `>=3` 章高强度疲劳与重复公审。

---

## 三、长程记忆与题材无关铁律

1. **题材无关内核**：
   - 核心 Schema 只能包含通用叙事原语（实体、时序谓词、信息差、伏笔、因果事件）。
   - **严禁把特定题材字段（如修仙境界、灵石、枪械、官职等）写死在底层数据库 Schema 或校验代码里**；题材专属属性必须通过每本书的 `FacetRegistry` 动态声明。
   - **防数值/战力膨胀必须题材无关落地**：通过 `constitution.scale_anchors`、`FacetRegistry.scaleGovernance`（全书天花板、单幕跨度与卷级锁）、`Verifier` 突变拦截与跨卷 `Dreaming` 尺度通胀巡检实现，严禁硬编码特定题材数值规则。
2. **时序有效期、溯源与“事实 vs 误导”隔离**：
   - 所有可变事实（位置、生死、关系、持有物、信息知晓、题材自定义状态）必须记录 `[validFromChapter, validToChapter]` 及 `provenance`（`sourceChapter` + `evidenceQuote`）。
   - 状态变更采用**关闭旧窗口 + 开启新窗口**，严禁靠无时间戳的向量覆盖或“摘要的摘要”维护事实状态。
   - **误导信息严禁入客观事实**：剧情中由他视角缝隙、反派半句对话或悬疑留白制造的“表面误导/烟雾弹”，只能记录为特定角色的 `belief` 或带 `isMisdirection` 标记的线索（附真实 `underlyingTruth`），**绝不允许写入客观 `temporal_facts` 导致后续章节把误导当事实续写**。
3. **主动遗忘即生命周期降级**：
   - 已死亡、已退场、已完结支线/伏笔必须从 `ActiveIndex` 降级移出至冷库，确保写到第 1000 章时常驻索引体量与第 10 章处于同一量级。
4. **五层边界与单页上限**：
   - `chapters`（原文）只增不改；`story_wiki` 单页必须有严格 Token 上限并由 `Dreaming` 定期重写压缩，防止 Wiki 膨胀超过原文。

---

## 四、工具安全与交互铁律

1. **严禁为小说 Agent 提供通用系统执行工具**：
   - **绝对禁止**为任何创作链路 Agent 提供 `bash`、`pwsh`、任意 shell 执行或原生无边界文件系统写入工具（`write`/`edit`）。
2. **写手 Agent 极简工具原则**：
   - 不向写手提供原生 `grep` / `find` / `read` 文件系统工具（避免搜索出过期事实及污染注意力的编码式循环）。
   - 写手仅可拥有受控的只读语义查询工具（`lookup_entity`、`search_memory`、`read_chapter_excerpt`，且均带 Token 截断上限）及受控草稿提交能力；正文与状态落盘统一由宿主控制。

---

## 五、防脏数据、可中断与并发安全铁律

1. **单一事实源与单次 ACID 事务**：
   - SQLite（WAL 模式）是唯一权威事务源，Markdown 文件仅为可重放的导出投影视图（通过 `export_outbox` + 原子写重命名同步）。
   - 任何流式生成过程、工具调用中间态、审校未通过的草稿**一律不得污染正式表（Canon）**；未提交产物只能存放在以 `run_id` 隔离的 `staging` 区。
   - 单章提交与 `Dreaming` 提交均必须在**单个 ACID 事务**内全有或全无地完成。
2. **任意时刻可中断、可续跑**：
   - 所有长耗时操作必须透传 `AbortSignal` 并正确处理 `agent.abort()` / `waitForIdle()`。
   - 章节流转与 `Dreaming` 必须由显式有限状态机驱动，保存阶段性检查点；中断后进入 `PAUSED` 或 `ABORTED`，恢复时无脏数据且可无缝继续或丢弃重跑。
3. **单写者原则（防并发写丢失）**：
   - 即使审校/检查阶段并行运行多个只读分析任务，**正式记忆库永远只允许单点串行事务写入（Single-Writer Commit）**。

---

## 六、立项引导、状态变化大纲、设定变更与前文冲突重审铁律

1. **模糊灵感禁止直接入库，废除 LLM 主观放行**：
   - 开书前的核心构想、写手偏好（`AuthorProfile`）以及中途作者脑洞/编辑修改要求，**必须经过 `blueprint_runs` 状态机**，并强制通过纯代码确定性 **`GenesisSlotGate`**（至少 3~4 名核心立体角色 + `>= 4` 名常驻生活圈生态配角、>=6 个多维物理舞台、读者契约、禁区正向配对、全书时间总跨度 `TimeHorizonSpec`、`Arc 1..2` 变化量与时间跨度预算）、**`SAMPLING_PROSE` 样章试笔** 与 **`DRY_RUNNING_OUTLINE` 近端章卡预演**。
   - **严禁依赖 LLM 自评 `readyToCrystallize` 作为立项放行门禁**。
2. **全提案制与无人值守“模拟作者讨论”机制**：
   - 默认立项模式为 **`proposal_first`**（全提案制 + 一键确认）；自动化无人值守模式为 **`autopilot_test`**，**严禁在无人值守模式下用硬编码直接跳过讨论或盲选第一项**——所有需要人类讨论或裁决的节点（立项提案推敲与时间跨度确认、样章试笔反馈、中途时间偏离或前文冲突重审讨论、Pre-flight 白皮书签字），在 `autopilot_test` 下必须调度隔离的 **`SimulatedAuthorAgent`（模拟作者代理）** 与系统真实协商决策，借此完整验证无人值守闭环能力。
   - 允许在 `creativeLiberty = "expansive"` 下由 LLM 主动补全和自由发挥情节/人物/暗线细节，但所有设定必须标注 `ProvenanceTag`（`author_given` | `agent_proposed` | `agent_embellished` | `template_default`），**严禁修改或覆盖 `author_given` 硬约束**。
3. **俯瞰时间跨度、节奏波形、`StateDelta` 与滚动预演**：
   - **全书时间跨度与节奏在大纲俯瞰层确立**：开书即定下全书与各卷时间跨度（用户未指定时按题材常理提案确认）；幕级规划与 `OutlineDryRun` 必须显式排布**连续事件簇 vs 跳时间节点**（直接产出结构化 `targetStoryTime`）、**平缓/蓄势/高潮/余韵波形**、**开篇切入与收尾方式**，以及由**剧情/阴谋/信息差驱动的视角切换（含平行时间缝隙插叙）**。单章 `Director` 仅负责拆分镜并落实既定坐标与时间，禁止无序压缩或擅自漂移时间线。
   - 状态变化（`StateDeltaSpec`）为大纲引擎一等公民。每一幕 `ArcPlan` 必须声明起止状态、核心 `requiredDeltas`、时间跨度预算、情绪波浪曲线与舞台轮换约束；幕长由变化量自动反推且硬封顶（`<= 12` 章）。
   - **每章必须至少推进 1 条不可逆状态变化或实质信息差**；`Verifier` 必须执行 `plannedDeltas` vs `observedDeltas` 对账，并对平行视角插叙做受控时间交叠放行。
   - **复杂题材自适应进入多 Agent 对抗编剧室（`WRITERS_ROOM`）**：提案生成后由纯代码 `evaluateBlueprintComplexity` 做复杂度分诊（群像 >=12 人、多方阴谋+公平误导、硬规则/全员技能物品配置等），并允许人类作者或 `SimulatedAuthorAgent` 显式覆盖。重立项进入最多 2 轮封闭对抗（`Showrunner` 单写者写《真相圣经》→ 并行隔离的势力军师挑刺 + **绝不看底牌**的盲测侦探验证“误导生效 + 公平可推” → 单写者修订定稿 → 按槽位批量扩员完整 `character_loadout`），严禁无边界自由群聊。
   - 题材节拍模板（内置 `romance_v1` 与通用群像/武侠/智斗包 `general_ensemble_v1`，支持按种子自动路由）与动态 `Facet` 保持内核题材无关，具体道具/环境意象严禁写进 `StyleDNA` / `styleGuide`，必须纳入 `MotifBudget` 做冷却管理；大纲校验与冷却计算统一收口在纯函数模块 `src/outline/`（仅依赖 `src/domain/`）。
4. **宏观大纲坚持“远粗近细”与滚动预演**：
   - `book_roadmap` 仅定母题、全书时间盘子与远期阶段方向（百分比脊柱 + 时间预算），`volume_plans` / `arc_plans` 只细化当前及近期幕，严禁在开书前写死数百章后的细纲。
   - 跨入尚未预演的新幕前，自动执行**滚动 `OutlineDryRun`（Rolling Dry-Run）**排好该幕的节拍、时间跳步与视角分布；一旦检测到实际耗时或剧情节奏偏离原定时间/卷预算，**立即锁定创作（`BLUEPRINT_LOCKED`）并拉起 `blueprint_runs(mode: "amendment")` 进入设定讨论/变轨重审节点**（在无人值守模式下同样由 `SimulatedAuthorAgent` 参与讨论并裁决改大纲、圆谎过渡或受控回滚）。
5. **中途重入强制互锁与冲突重审**：
   - 存在未终结的 `blueprint_run` 时，章节创作必须挂起（`BLUEPRINT_LOCKED`）。
   - 任何中途设定/大纲变更必须强制执行 `REAUDITING_CANON`，对照已提交的 `1..N` 章原文、L1 铁律、L2 时序事实及 `observedDeltas` 轨迹产出冲突报告；存在硬冲突时必须显式抉择（改新提案 / 写后续剧情圆谎 / 带快照归档的受控回滚），**严禁静默覆盖历史事实或留下前后矛盾的设定**。
   - 蓝图变更一旦提交，同一事务内必须将所有未提交的陈旧 `chapter_runs` 置为 `SUPERSEDED_BY_AMENDMENT`，禁止拿变更前的旧大纲或旧草稿继续续跑。

---

## 七、Embedding 衍生层铁律

1. `@earendil-works/pi-ai` 不提供 Embedding 接口，必须通过独立的 `EmbeddingProvider` 接口抽象，同时兼容本地轻量模型与云端全量模型。
2. 向量索引严格拆分为**轻量语义层（Tier A，默认必开）**与**场景原文切片层（Tier B，按需开启）**，禁止将全书碎文本与结构化摘要混池检索。
3. Embedding 永远是**可异步重建的衍生索引**，**严禁在 ACID 提交事务内同步阻塞等待外部 Embedding API**，确保断网或中断时核心记忆库绝对安全。

---

## 八、文风治理与反 AI 味铁律（Prose Quality & Anti-AI Tone）

1. **严禁在写手 Prompt 中罗列海量负向禁用词**：
   - 负向规则堆砌会引发注意力逆向激发与模型平庸化。词汇口癖的拦截与清洗必须由后置的纯代码扫描与局部补丁完成。
2. **写手输入必须解耦结构化 JSON**：
   - 严禁将 `ChapterBrief` 机械序列化后直接注入写手窗口。必须由 `ContextCompiler` 转换为富有呼吸感的人类作家《场景叙事备忘录》，隐藏机器 ID，提供人物即时动机、认知盲区与潜台词。
3. **严禁整章重写式润色，必须执行安全手术刀替换、句法减负、装饰数字清洗、解说转潜台词与元话术硬闸门**：
   - 任何文风修正必须通过 `applySafeStyleReplacements` 以局部单次精确替换（`Surgical Span Editing`，严禁 `replaceAll`）执行，严格拦截过短片段（`< 6` 字）、角色姓名篡改/丢失与断句标点截断，仅精准治理具体病灶句子（含多重定语堆砌剥壳、程度副词与日常戏高烈度动词降噪、**装饰性工程数字清洗（保留影响人物选择的决策数字，切除三十度/零点一五秒前摇等机械参数）**、**解说腔转动作与潜台词（`exposition_to_subtext`）**、超长心理独白转短对白、字数溢出压缩及元话术彻底切除），严禁推翻全章，防止事实漂移与二次口癖污染。
   - 任何非正文元话术（如“本卷终/任务完成/请继续指引/注：”）在 `STYLE_SCANNING` 与 `COMMITTING` 阶段均受纯代码硬闸门拦截，**绝不允许进入正式表**；`Auditor` 必须执行严格枚举归一化与客观扣分制，凡 `verdict !== "PASS"` 一律禁止静默放行。
4. **近期原文参考严格截断与大跳步隔离**：
   - 连续时间章节的前章原文参考窗口严控在上一章结尾 600~800 字以内，阻断 AI 口癖近亲繁殖。
   - 当本章与前章时间差 `>= 7` 天（或 `timeFlowMode === "time_jump_montage"`）且非平行视角时，**禁止向写手注入前章末 700 字原文**，改用《时间跨越过渡说明》，同时大纲预演门禁强制跳步前章必须收口（禁止挂未决即时动作钩子）。
5. **对齐基线以 2015 年前经典真人小说为准，评估坚持三层客观量化体系**：
   - 系统内置与动态检索的语言节奏样本，必须选用 2015 年前公开发表的经典真人文学名作切片，严禁拿现代 LLM 生成的伪网文作为文风对齐参照。
   - 审核与评测必须采用**确定性硬指标底座（40%）+ 基准 7.0 证据扣分制 Rubric（60%）+ 木桶封顶律（Hard Ceiling Caps）**，消除 LLM 主观光环极化。
