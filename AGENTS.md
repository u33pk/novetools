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
   - 俯瞰排片（大纲与滚动 Dry-Run）、三轨分镜编排（Director）、正文写作（Writer）、混合文风渲染（HybridStyleRenderer，可选 `RENDERING_STYLE`）、风格手术刀（StyleEditor）、一致性审校（Auditor）、状态抽取（Extractor）、跨卷整理（Dreamer）以及无人值守模拟作者（SimulatedAuthor）必须运行在**彼此隔离的 `Agent` 实例 / 循环上下文**中，接缝处只传递结构化交接物，严禁共享推理噪声上下文。
   - **三轨叙事、角色预演与前台/后台分离（详见 `docs/10-three-track-narrative-engine.md`）**：`TruthBible`、`StateDelta`、伏笔台账与技能/物品面板是**后台不得违背的事实约束**，禁止当作正文逐项点卯的 KPI；在关键抉择章（高强度转折、余波到期或不可逆信念/关系跃迁），先对 `1~2` 名核心角色执行盲区隔离的单轮 `CharacterChoiceSimulation` 推演，再由 `Director` 同时读取**世界轨（含小时/跨天过期时钟与跨线回切锚点）、人物轨（核心人物三层内核与抉择预演）与读者轨（全书 `confirmedReveals` 防重播、`AftershockDebt` 余波债务、`ReaderLoadBudget` 认知负荷预算）**，并在遇到逾期余波或揭示冲突时行使三轨覆盖权，每场戏只设 1 个唯一 `primaryExperienceGoal`。
   - **世界媒介防同质化、命名文化与角色性别锚定**：混合题材（如 VR 网游武侠、封闭限时副本等）必须在 `ReaderContract.worldMediumAnchor` 仅钉死客观媒介、真实失败/死亡后果与**群像生态分化原则**，**严禁把特定性格、报秒算 CD 或死战不退写成全员统一模板**；所有角色实体须锚定 `gender`（唯一归一化 `[男]`/`[女]`）防代词跨章漂移；角色命名须贴合世界观媒介（`namingCulture`，如网游玩家多用五花八门带梗/直白 ID 与简称而非整齐古风假名），高光角色的外号必须通过他人台词自然喊出或经具体事件现场催生（`DiegeticNicknamePlan`），严禁在出场旁白里简历式硬塞（v6.5 规范，详见 `docs/10-three-track-narrative-engine.md` 第 8 节）。
   - **三层规则判定（禁止用题材正则猜语义）**：上游能结构化标注的（`elapsedMinutes / calendarMonth / shockType / setpieceKey / revealTopicKey`）一律走 Schema 确定性字段，禁止在底层存储或冷却器中硬编码特定题材词表正则；真正需要语义判断的立项分诊、抉择触发与段落级拆帧腔/解说腔/媒介失真闸门，通过可插拔 System One 决策层（`src/decision/`，兼容 `/v1/systemone` 的 `jev-1.14` / `laya` 等）按校准概率级联处理。
   - **权威叙事语义零正则、防串味引擎轮换与规划提交前验收**：正则只允许处理 ID/路径/JSON/标点/引文/客观文本统计，禁止推断题材、生死、揭示阶段、关系、动作类型或道具状态；未知模板禁止静默回退。大纲章卡保持轻量化（承载时间、舞台、出场/POV、摘要、目标状态增量与关键事件/揭示标记），由**宿主状态机**自动接续前态 `fromState/fromStateKey`、强制 `relationship` 分轨（`objectId + facetKey`，相遇历史与动态信任分轨）、并以 `knowledge` Delta 为人物认知唯一权威源派生人物揭示进度（`revealUpdates` 仅管读者轨），禁止大纲期把 `Director` / `CharacterChoiceSimulation` 的微观事件图或决策树硬塞进章卡；卷/幕规划同时受纯代码 **9 类 × 3 宏观族冲突引擎轮换冷却（`src/outline/conflict-engine.ts`）** 与世界内生语法 **`DiegeticGrammar`** 约束。开书、跨卷、滚幕与 Lookahead 统一经 `outline-candidate-gate` 完成语义归一、宿主状态机逐章投影、7 大确定性硬校验（专享轻量 Patch 预算清零 blocker 与不可驳回 warning）和**幕末独立五靶点语义复核**（专攻反派/关键抉择合理性、发现依据与文本自洽、关键事件功能防空心化、主角主导性与防重播、以及 `world_medium_drift` 反跨界串味与引擎贴标空心化，专享独立字段级 Patch 预算），任何未解决 blocker/warning 或候选 hash 变化均禁止提交；开书/跨卷预建前两幕但首幕先验收，第二幕在正文执行前独立滚幕。人工 override 仅针对当前 warning fingerprint 留痕，T-07 严格模式禁止 override。
   - **规划投影不是正文观察**：纯大纲压测使用带 runId 的 `OutlineProjectionState` 和 `projectedDeltas`，严禁把 `plannedDeltas` 复制为 `observedDeltas` 或写入正式 `chapters/chapter_runs/temporal_facts` 冒充正文兑现；正式 Canon 只接受 Writer/Extractor 提供的正文证据，报告必须区分 `observed | projected`。
   - **角色存活红线、退场强锁与物理阻隔持久化（v6.5 规范，详见 `docs/10` 第 8 节）**：未到预定退场章的核心角色严禁越权提前写死或抢演后章高潮；正文一旦发生不可逆死亡/淘汰出局，`Extractor` 必须写入规范枚举 `exists_status = "dead" | "eliminated"` + `lifecycle = "deceased"`（严禁用自由长句漏锁状态）；剧情中产生的物理封门/分队隔离须作为持久事实入库，未写出物理合流前严禁同台；小时级副本须落盘数值 `elapsedMinutes` 并严禁混用小时与时辰单位。
   - **Scene–Sequel 余波豁免**：重大死亡/出局、背叛或误判后必须登记 `AftershockDebt` 并在 1~2 章内消化反应与两难；当本章主导目标为 `process_aftershock / slice_of_life / farewell / deepen_bond` 且产出余波消化或人物信念迁移时，`Verifier` 合法豁免世界轨 `DELTA_MISSED`，禁止用机械状态变化指标扼杀人物留白与人情余波。
   - **线索 6 阶防重播与排片层前移**：伏笔追踪 `seeded -> noticed -> interpreted -> confirmed -> acted_upon -> metabolized`，已进入 `confirmed` 的揭示禁止换批角色退回重演公审；`OutlineDryRun` 门禁前置拦截连续 `>=3` 章高强度疲劳与重复公审。

---

## 三、长程记忆与题材无关铁律

1. **题材无关内核**：
   - 核心 Schema 只能包含通用叙事原语（实体、时序谓词、信息差、伏笔、因果事件）。
   - **严禁把特定题材字段（如修仙境界、灵石、枪械、官职等）写死在底层数据库 Schema 或校验代码里**；题材专属属性必须通过每本书的 `FacetRegistry` 动态声明。
   - **题材工艺按需 Skill 外置（Genre Craft Skills）**：无法沉淀为通用引擎原语的特定题材结构与反套路知识（如多世界快穿搜打撤、可持续规则怪谈、硬核赛博、多方公平悬疑），严禁写死在核心 TS 代码中，必须沉淀为 `skills/genres/<skill-id>/SKILL.md`（支持项目 `.nove/skills/genres/` 覆盖），经由 `src/skills/` `GenreSkillRegistry` 按 `genesis / planning / writing / audit` 四阶段切片按需加载，严禁整包倾倒导致 Context Rot；书级最多组合 1 个 `structure` + 2 个 `flavor` Skill（`AuthorProfile.activeSkillIds`），并支持卷级临时挂载（`VolumePlan.volumeSkillIds`），冲突优先级严格遵循 `author_given 硬约束 > Constitution > 书级主 Skill > 卷级/辅 Skill`。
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
   - 写手仅可拥有受控的只读语义查询工具（`lookup_entity`、`search_memory`、`read_chapter_excerpt`、`explore_classic_samples`，且均带 Token 截断上限）及受控草稿提交能力；正文与状态落盘统一由宿主控制。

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
   - **按工作流需求自适应进入多 Agent 对抗编剧室（`WRITERS_ROOM`）**：提案生成后以作者显式结构化约束 + System One 工作流分诊决定所需能力（`narrativeFocus`、规则圣经、公平推理、逐角色配置、长程成长审计、多方势力红队），禁止再用人数、章数或题材关键词正则分数直接判定群像和复杂立项；只有公平推理/盲测或独立多方红队需求才进入完整编剧室，单主角长程成长使用 `solo_progression_v1 + light + 对应确定性门禁`。分诊结果持久化并允许人类作者或 `SimulatedAuthorAgent` 显式覆盖。重立项进入最多 2 轮封闭对抗（`Showrunner` 单写者写《真相圣经》→ 并行隔离的势力军师挑刺 + **绝不看底牌**的盲测侦探验证“误导生效 + 公平可推” → 单写者修订定稿 → 按槽位批量扩员完整 `character_loadout`），严禁无边界自由群聊。
   - 题材节拍模板（内置 `romance_v1`、通用单主角成长包 `solo_progression_v1`、通用群像/武侠/智斗包 `general_ensemble_v1`、议会/辩论竞技场包 `dialectic_arena_v1`，支持 System One 工作流路由）与动态 `Facet` 保持内核题材无关，具体道具/环境意象严禁写进 `StyleDNA` / `styleGuide`，必须纳入 `MotifBudget` 做冷却管理；大纲校验与冷却计算统一收口在纯函数模块 `src/outline/`（仅依赖 `src/domain/`）。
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
   - 负向规则堆砌会引发注意力逆向激发、模型平庸化与“只换近义词”的换皮。Writer 只接收当前场景的结构避重与必须产生的新效果；词根族只负责生成候选，语义功能与场景结构由后置 System One / Auditor 判断。同一人物、道具或习惯带来新信息、新代价、关系变化或不同结果时，应作为有效 callback，而非机械封禁。
2. **写手输入必须解耦结构化 JSON**：
   - 严禁将 `ChapterBrief` 机械序列化后直接注入写手窗口。必须由 `ContextCompiler` 转换为富有呼吸感的人类作家《场景叙事备忘录》，隐藏机器 ID，提供人物即时动机、认知盲区与潜台词。
3. **严禁整章重写式润色，必须执行安全手术刀替换、句法减负、装饰数字清洗、解说转潜台词与元话术硬闸门**：
   - 任何文风修正必须通过 `applySafeStyleReplacements` 以局部单次精确替换（`Surgical Span Editing`，严禁 `replaceAll`）执行，严格拦截过短片段（`< 6` 字）、角色姓名篡改/丢失与断句标点截断，仅精准治理具体病灶句子（含多重定语堆砌剥壳、程度副词与日常戏高烈度动词降噪、**装饰性工程数字清洗（保留影响人物选择的决策数字，切除三十度/零点一五秒前摇等机械参数）**、**解说腔转动作与潜台词（`exposition_to_subtext`）**、超长心理独白转短对白、字数溢出压缩及元话术彻底切除），严禁推翻全章，防止事实漂移与二次口癖污染。
   - 任何非正文元话术（如“本卷终/任务完成/请继续指引/注：”）在 `STYLE_SCANNING` 与 `COMMITTING` 阶段均受纯代码硬闸门拦截，**绝不允许进入正式表**；`Auditor` 必须执行严格枚举归一化与客观扣分制，遵循双向 Rule 6 裁决（存在任意 `blocker/major` 或 `auditScore < 6.5` 严禁放行；`0 blocker + 0 major + auditScore >= 6.5` 归一为 `PASS`，避免纯 minor 误阻断），凡 `verdict !== "PASS"` 一律禁止静默放行；经 `RENDERING_STYLE` 混合文风渲染通过三闸门的成品稿受下游 `STYLE_EDITING` 保护，仅存在 `blocker` 或 `aiToneScore > 32` 时才允许触发局部手术刀修文，严禁因轻度机械扫描误砍 14B 语感与字数。
4. **近期原文参考严格截断与大跳步隔离**：
   - 连续时间章节的前章原文参考窗口严控在上一章结尾 600~800 字以内，阻断 AI 口癖近亲繁殖。
   - 当本章与前章时间差 `>= 7` 天（或 `timeFlowMode === "time_jump_montage"`）且非平行视角时，**禁止向写手注入前章末 700 字原文**，改用《时间跨越过渡说明》，同时大纲预演门禁强制跳步前章必须收口（禁止挂未决即时动作钩子）。
5. **对齐基线以 2015 年前经典真人小说为准，评估坚持三层客观量化体系与增量幕评反哺双闭环**：
   - 系统内置与动态检索的语言节奏样本，必须选用 2015 年前公开发表的经典真人文学名作切片，严禁拿现代 LLM 生成的伪网文作为文风对齐参照。
   - 审核与评测必须采用**确定性硬指标底座（40%）+ 基准 7.0 证据扣分制 Rubric（60%）+ 木桶封顶律（Hard Ceiling Caps）**，消除 LLM 主观光环极化。
   - 幕末增量异构盲审（`host.evaluation.runArcEvaluation`）产出的向前纠偏令（`NextArcSteeringPatch`、`CanonicalDetailLocks`）与向后修复必须严守底线：严禁默认整章重写、严禁污染 `Constitution`；评论不得进入客观事实锁，事实锁必须有原文证据；L1 客观补丁与 L2 单场景修复均须通过 `applySafeStyleReplacements`、上下文/语义复查及 `Extractor + Verifier`，再复用 `CanonCommitCoordinator.commitChapterRun` 单事务同步正文、记忆与 `export_outbox`，严禁只改正文 hash。

6. **单章累计修复预算、候选保留与结构分级硬闸门**：
   - `revisionCount / replanCount` 是同一 `chapter_run` 的全章累计值，重规划、人工闸门与人工稿处理均不得清零重开预算；预算耗尽的 `retry_replan` 必须在任何模型调用前失败。
   - 每次审校必须经 `src/pipeline/chapter-recovery.ts` 保存 `candidateHistory`；进入 `NEEDS_HUMAN` 恢复问题最少的候选，严禁丢弃近通过稿后用退化学稿继续。相同正文经 Verifier 复查失败时必须替换旧 PASS 记录。
   - `AuditViolation.repairScope` 必须区分 `objective_patch / single_scene / structural_replan`。核心 Delta 未发生、标题动作链缺环、跨场景因果/空间断裂，或低于目标字数下限 20% 以上时直接走结构重排；只有 minor 问题时，局部预算耗尽后进入人工闸门，严禁自动重排整章。
   - 测试/无人值守脚本严禁在 `NEEDS_HUMAN` 硬编码无限 `retry_replan`；需要讨论或授权的节点必须真实裁决，不得用计数重置伪装无人值守闭环。

7. **DirectorBriefGate 先于 Writer 的动作链验收铁律**：
   - 任何单章 `ChapterBrief` 必须先通过 `src/pipeline/director-brief-gate.ts` 的 `VALIDATING_BRIEF`，严禁未验收直接进入 `COMPILING_CONTEXT` 或调用 Writer。核心 Delta 必须有 `realizedBySceneIndexes` 或场景/动作 `fulfillsDeltaIds` 映射，余波必须有 `fulfillsObligationIds` 或合法延期，不得只改元数据。
   - `SceneAction` 仅用于每镜 1~3 个承重不可逆动作，后台验证物品位置、销毁后复用、身体部位、秘密披露、伏笔窗口、禁入实体与场景目标；严禁把全场景细节表格化或把原始动作 JSON 倾倒给 Writer。合理三轨覆盖必须记录 `contractOverrideReason`，不得把创意差异误判为错误。
   - `briefRepairCount` 最多 2 次且不得重置，结构重排必须消费全章累计 `replanCount`。每次保存 `BriefCandidateSnapshot`，预算耗尽恢复最佳分镜候选并进入 `NEEDS_HUMAN`，严禁近似放行、继续生成正文或写入 Canon。
   - **人物名不是口癖，冷却不是禁演**：`RepetitionGuard` 只能由 `ContextCompiler` 统一计算并提供，必须传 `knownEntityNames`；Director 不得追加自造禁词。严禁从自然语言冷却词反推实体禁入，物理禁入只能来自权威结构化事实/ID。伤位必须检查 `injure.targetId`（受伤者），已知位置物品的 `transfer/conceal` 必须核对真实来源，不得绕过取回动作。
   - **延期不得逃债**：模型返回的 `id` 先归一化为 `obligationId`；只有真实台账 ID + 剧情理由 + 未来承接章可以豁免到期余波。非台账剧情桥只能作为 minor 承接意图，绝不能核销真实欠账。多人余波至少须有真实受影响人物在场，且仍需检查是否覆盖核心响应人。
   - `semanticReviewStatus` 与 `semanticSignals` 必须保留，System One 无告警不等于场景可执行。门禁通过是 Writer 的必要非充分条件；空间可行性、未来身体事实锁和多人余波核心响应人仍是显式后续约束。实测与选型证据见 `docs/13-director-brief-gate-validation.md`。

8. **高风险章双 Director 只作按需补盲，严禁全量双写与模型投票**：
   - `directorChallenge.enabled` 默认关闭；仅多笔到期余波、多不可逆 Delta、多线并行、复杂信息差、关键高潮/退场或主 Director 连续修复失败时，允许生成一名挑战者。普通章节继续单 GLM，不得为了“更保险”让 1000 章全部双 Director。
   - 主/挑战者必须冻结同一输入 hash、使用独立上下文并分别验收。`SELECTING_BRIEF` 的独立 reviewer 不得复用任一候选模型；其缺陷必须带 `path + evidence` 并经字段验真，严禁按均分或模型喜好选型。双方可用默认保留主候选，双方不可用禁止进入 Writer；初期只选完整 brief，禁止自由拼盘。
   - 每章最多一名挑战者，每份候选最多两次分镜修复，重排共享全章预算，选择后修复与 Director/reviewer 总调用均有硬顶。恢复只重试失败候选，已通过候选不得重生；任何失败不得靠新增候选或清零计数绕过。
   - Director 与 reviewer 的 token/耗时分别记录，供应商未回报的费用只能标目录估算。双 Director 必须经过共享同一 GLM 主候选的 A/B 验证，最终 brief 和预算相同可复用 Writer 结果并明确标记；未证明稳定减少正文缺陷前不得改为全局默认。六章实测挑战者采用数为 0、完成版可比正文对为 0，双候选规划约 6.55 倍时间、3.58 倍 token，本轮不支持启用；除非后续有新的可重复补盲证据，不得借实验名义开启规模生产。详见 `docs/14-director-challenge.md`。

9. **局部最优 ≠ 全局最优红线（防局部选优破坏整章呼吸与长程架构）**：
   - **正文分段渲染与多候选边界**：无论引入专用微调小模型分段渲染还是 System One 质检，严禁以“每段独立追求最高单段审美分/文采分（Best-of-N 主观选优）”拼接整章——单段局部最优化会系统性破坏整章的蓄势、留白、情绪起伏、对白张力与人味棱角（Goodhart 风格回潮）。局部重采与定向重整仅允许作为**客观硬错兜底（Reject-on-Failure）**，只针对漏动作、串人名、接缝断层、跨段复读、物理荒谬或硬性元话术等可证伪缺陷触发；**严禁通用大模型对已渲染正文做自由整章重写或洗味**。在当前务实生产架构下，允许在 `styleRenderer.mode = "seed_integrated"` 模式下使用受限整合器遵循“选底稿 + 局部外科修正”四不准契约融合多路本地 14B 种子，并强制经纯代码 L0 / `JEV-1.14` / 只读原子事实三闸门硬验真（下游 `STYLE_EDITING` 亦不得做非 blocker 砍字）；同时保留 `select_first_with_fallback` 与纯本地零云端 Last-Writer 的 `local_only` 模式配置开关。
   - **大纲/剧情发散与叙事重连（如 M5 `AssociationMove`）边界**：禁止为了单幕/单章的局部“神反转”或单点意外性而破坏整卷情绪波形、人物三层内核连贯性、既有 Canon 因果链或 `BookRoadmap` 宏观节奏；任何局部创意/重连提案必须通过**跨章因果产能与整幕/整卷全局一致性检验**（不得新增机械降神、不得让人物突然全知、不得只制造“当下巧妙却无后续作用”的炫技断层），且只能进入隔离候选区经正常蓝图/审校流验收，严禁按章设定反转配额或自动直写 Canon。详见 `docs/16-style-renderer-finetuning-spec.md`、`docs/17-experimental-small-model-divergence-and-jev-reranking.md` 与 `docs/19-hybrid-style-renderer-pipeline.md`。
