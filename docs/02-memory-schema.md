# 02. 五层记忆数据模型、ACID 事务与分层 Embedding 规范

## 1. 设计目标

1. **体量恒定**：第 980 章编译进写手上下文的 Token 数与第 20 章基本处于同一量级（仅随当前场景复杂度波动）。
2. **题材通用**：核心表结构完全题材无关，通过项目级 `FacetRegistry` 适配玄幻、科幻、悬疑、历史、都市等任意题材。
3. **零脏数据**：SQLite（WAL 模式）作为唯一事务权威源；所有读写分离、Staging 隔离、原子落盘。

---

## 2. 五层记忆结构

### Layer 0：不可变原文层（`chapters`）
对应原始转录（Ground Truth），章节一旦 `committed` 即冻结，不作为直接上下文全量注入，仅保留近 `1~2` 章在写手窗口中用于文风和微观连续性对齐。
- 字段：`chapter_number`（PK）、`volume_number`、`arc_id`、`title`、`content`、`word_count`、`story_time_json`、`exit_anchor_json`、`content_hash`、`created_at`

### Layer 1：硬设定铁律与题材包（`constitution` + `facet_registry`）
永不进入摘要/压缩，固定注入系统指令分节（总预算建议 `500 ~ 1200 tokens`）：
- `world_laws`：不可违背的物理/力量/社会底层规则。
- `scale_anchors`：**全书尺度与破坏力/资源上限标尺**（用客观参照物钉死最高层级能力边界与社会/经济规模上限，防描写性战力通胀）。
- `protagonist_core`：主角底线、不可逆性格内核与视角规范。
- `style_guide`：文风要求与反 AI 套话清单。
- `facet_registry`（题材规则包）：每部作品立项（或中期修订）时声明的动态属性定义，例如：
  - `facetKey`（如 `realm`、`alibi`、`cyberware_load`、`official_rank`）
  - `targetEntityTypes`（`character | faction | location | item`）
  - `valueType`（`ordered_enum | number_range | string | json_object`）
  - `cardinality`（`single | multi`，单值属性可用于确定性冲突检查）
  - `transitionRule`（如禁止已 `deceased` 实体变更位置、有序枚举允许的步进限制等）
  - `scaleGovernance`（可选，防数值/战力膨胀护栏）：
    - `globalCeiling`：全书绝对硬顶（第 1000 章亦不可突破）
    - `maxDeltaPerArc` / `minChaptersPerStep`：单幕最大跨度与最少冷却章数
    - `volumeCaps`：绑定 `volume_plans` 的卷级上限锁（第 V 卷结束前最高允许档位）
    - `costSymmetry`：高阶收益对应的代价或前置事件要求

### Layer 1.5：写手偏好与“远粗近细”宏观蓝图（`author_profile` & `roadmap`）
承载立项引导（`genesis`）与中期变更（`amendment`）结晶出的创作方向：
- `author_profile`：核心醋点（`core_hooks`）、反套路雷区（`taboos`）、视角人称、目标单章字数、节奏型、情感线偏好、参考基调、`ReaderContract`（含防全员同质化的 **`worldMediumAnchor`** 世界观媒介与生态分化锚定，以及 v8.5 防跨界串味的 **`diegeticGrammar`** 世界内生冲突载体/串味黑名单/突破路径）、`CharacterDeepCard`（含 **`gender`**、三层心理内核 `hardBoundary / habitualDefense / evolvingMisbelief`）、`stageCatalog`（含可选通用空间隔离域 **`zoneGroup?: string`**）、按需题材工艺 Skill 列表 **`activeSkillIds?: string[]`**，以及**全书时间总跨度契约 `timeHorizon`**（题材无关：`value` + `unit: "hours"|"days"|"months"|"years"|"centuries"|"millennia"` + `startCalendarLabel`，支持小时级封闭限时副本与跨年长周期题材）。
- `book_roadmap`（远粗）：全书母题、终局意向、大阶段路线骨架（每个 `RoadmapPhase` 绑定 `estimatedTimeSpanDays`、`milestoneDeltas`、`exitPredicates`，并在跨卷立项时作为硬锚点与实测卷进度对齐），以及复杂立项编剧室产出的只读《机制与真相圣经（`truthBible?: TruthBibleRecord`）》（严格禁止整份注入写手窗口）。
- `volume_plans` / `arc_plans`（近细）：当前卷与近期幕的目标、核心冲突、**`timeSpanBudget`（入/出幕故事日历坐标与天数预算，卷末实测回写 `actualEndDay` 并保留原始 `plannedExpectedEndDay` 以便平滑重分配剩余卷天数）**、开放式反同构蓝图 **`archetypePlan`**（`coreResolutionPattern`、`climaxMechanism`、`differentiationNote`）、v8.5 冲突引擎轮换字段（`primaryConflictEngine`、`conflictEngine`、`protagonistOutcome`）、`requiredDeltas`、`entryPredicates / exitPredicates`、`carryoverDeltaIds`、卷级临时 Skill **`volumeSkillIds?: string[]`**、计划引入/回收的伏笔指针（带 `effective_from_chapter`、`arcOrder` 与 `revision_version`）。
- `keyEventPolicies` / `keyEventKey`（书级关键事件）：以稳定事件键、允许章窗、最大次数和可选 `requiredMilestoneId / requiredDeltaId / requiredDeltaTarget` 约束婚礼、审判、决斗、论道等任意低频事件；核心不识别具体事件题材。`stageCatalog.discoveryPredicates / connections` 以通用状态谓词、可达边和 `minTravelMinutes` 检查先解锁后使用及旅程时间，地图名称与解锁方式全部来自书级蓝图。
- `outline_registry`、`arc_reconciliations` 与 `volume_reconciliations`（宿主受控账本）：`outline_registry` 统一签发并去重全书 `deltaId`、`arcOrder`、`revealTopics`、`setpieces`、`keyEvents`；幕/卷 Delta 通过 `fulfillsMilestoneIds` 绑定 Roadmap/Volume 父里程碑，章卡继承同一血缘。幕末与卷末报告只接受主体、维度、Facet、目标对象和 `toState` 完整匹配的已验证 `observedDeltas`，并校验退出谓词与硬时间漂移。所有未兑现必需 Delta 持续进入 `carryoverDeltas` 持久 backlog，禁止一幕 TTL 或三条上限静默销债；规划快照可只展示高优先级子集并附 `carryoverTotalCount`。
- `outline_lookahead_candidates`（隔离候选区）：保存倒数第二章预排的下一幕章卡、源提交章和内容 hash。源章节变化后候选失效，禁止直接覆盖正式章卡；候选复用与义务调度必须经同一套空间、事件和地图门禁。
- `outline_chapter_cards`（滚动章卡排片表）：除前两幕外，跨入未排片新幕前滚动生成；每张章卡声明 `timeFlowMode`、`targetStoryTime`（含 `day` / `period` / `periodOrder` / 结构化数值 `elapsedMinutes` / `calendarMonth` / `calendarHint`）、`pacingRole`、`openingMode`、`endingMode`、`povConfig`（含平行视角插叙标记）、`focusCast` 与 `ambientCast`，以及防重播与角色预演结构化键 **`setpieceKey`**、**`revealTopicKey`**、**`requiresCharacterSim`**。

### Layer 2：时序规范状态库（`canon_state`）
防长篇设定穿帮的核心结构，所有事实均带章节有效期与证据溯源：

#### 2.1 `entities`（实体主表）与三层人物披露边界
- `id`: 稳定业务 ID（如 `char_lin_dong`，避免重名与绰号分裂）
- `type`: `"character" | "faction" | "location" | "artifact" | "concept"`（严禁在底层存储写死任何特定题材关键词正则推断类型）
- `canonical_name`: 主称谓
- `aliases_json`: 别名/尊称/代号数组
- `gender`: SQLite 持久列 `gender TEXT`，可选 `"male" | "female" | "other" | "unspecified"`（立项、滚幕与跨卷落库时由 `characterCards` 或 `[男]`/`[女]` 标签自动回填持久化，防人称与姓名跨百章漂移）
- `tier`: `"protagonist" | "major" | "supporting" | "minor"`
  - **上下文分层注入规范**：`protagonist` / `major` 展开完整档案、三层心理内核与限长 `story_wiki`；`supporting` / `minor`（常驻生活圈配角）在写手窗口以轻量定位卡 + 参战/出场必需的完整 `custom_facet:*`（如 `character_loadout` 技能/物品）注入；临时群演/路人（`ambientCast`）**严禁注册进 `entities` 与 `wiki_pages`**，避免污染 `ActiveIndex`。
- `lifecycle`: `"active" | "dormant" | "resolved" | "deceased"`（控制是否进入 `ActiveIndex`）
- `home_region_id`: 关联所属地图区域（随主角地图迁徙批量降级/激活）
- `scope_volume`: SQLite 持久列 `scope_volume INTEGER`（卷级作用域标签：非 `hub/outer_hub` 舞台及非枢纽绑定的本卷限定 `location / faction / artifact / supporting / minor` 自动标注所属卷号，卷末结算按 `scope_volume` 统一归档休眠 `dormant` 防跨卷/跨世界串味；提交时同步执行**全生命周期（`active + dormant + deceased`）`canonical_name` 同名去重拦截**——命中 `dormant` 复用原 ID 激活，命中 `deceased` 严禁复活）
- `first_seen_chapter` / `last_seen_chapter`
- `brief_card`: 严格 `<= 60 tokens` 的一句话定位卡

#### 2.2 `temporal_facts`（时序事实表）与“客观事实 vs 误导”隔离
- `id`: UUID / ULID
- `subject_id`: 关联 `entities.id`
- `predicate`: 通用叙事谓词或已注册的 `custom_facet:<key>`
  - 通用谓词：`exists_status`、`located_at`、`belongs_to`、`controls_or_holds`、`relation`、`knows`、`belief`（角色主观认知/误判/假情报）、`personality_phase`
- `object_entity_id` / `value_json`: 客体实体 ID 或结构化值
- `valid_from_chapter`: 起始生效章（`0` 代表开书前立项基线；中途变更自 `N + 1` 起生效）
- `valid_to_chapter`: 结束生效章（`NULL` 表示**截至最新已提交章仍然为真**）
- `source_chapter` + `evidence_quote`: 事实溯源（Provenance）
- **更新语义**：状态发生改变时，在同一事务内将旧记录 `valid_to_chapter` 设为当前章并插入新记录（关闭旧窗口 + 开启新窗口），严禁无历史记录的就地覆盖。
- **反误导铁律**：反派半句留白、角色谎言或悬疑误导镜头（`misdirection_framing`）**严禁写入客观事实**；未证实的误导表象只能作为特定角色的 `belief` 或带 `isMisdirection = true` + `underlyingTruth` 的伏笔条目保存，后续编译必须以 `underlyingTruth` 为客观基线，防止系统被自己的烟雾弹骗倒。

#### 2.3 `foreshadowing_ledger`（超长伏笔账本与 6 阶生命周期）
- `id`、`title`、`type`: `"mystery" | "chekhov_gun" | "promise" | "prophecy" | "grudge_or_debt"`
- `planted_chapter`、`planted_summary`（`<= 80 tokens`）
- `is_misdirection` / `underlying_truth`（可选）：标记该线索是否故意向读者展示误导表象（写一半留一半），并锁死后台真实底牌
- `involved_entity_ids_json`
- `expected_payoff_min_chapter` / `expected_payoff_max_chapter` / `expected_arc_hint`
- `status`: `"open" | "hinted" | "paid_off" | "abandoned"`
- `reveal_stage`（6 阶防重播生命周期）：`"seeded" | "noticed" | "interpreted" | "confirmed" | "acted_upon" | "metabolized"`（已进入 `confirmed` 严禁退回重演公审）
- `priority`: `"main_plot" | "arc" | "flavor"`
- `updates_json`: 历次暗示/推进/回收记录数组（含 `chapter`、`note`、`evidence_quote`、`statusAfter`、`revealStageAfter`）

#### 2.4 `timeline_events`（因果事件线）
- `id`、`chapter`、`story_time_json`
- `summary`（1~2 句客观陈述，定稿后不可变）
- `participant_ids_json`、`location_id`
- `causal_parent_ids_json`: 指向前置因果事件（支持跨百章因果回溯）
- `weight`: `1`（日常过渡）| `2`（幕内关键转折）| `3`（全书里程碑）
- `shock_type`（结构化冲击标记，取代词表正则）：`"none" | "loss_or_exit" | "betrayal" | "rupture" | "major_reversal"`，用于确定性派生 Scene–Sequel `AftershockDebt`。

### Layer 3：叙事百科（`story_wiki`）
专门承载结构化字段无法表达的软叙事（性格心理底色、说话神态、人物关系张力、舞台风貌）：
- 存储于 SQLite `wiki_pages` 表并投影至 `wiki/*.md` 便于人类审阅。
- 字段：`entity_id`（PK）、`page_type`、`content_markdown`、`token_estimate`、`updated_at_chapter`、`content_hash`
- **硬性防膨胀上限**：主要角色 `<= 800 tokens`、次要角色/地点 `<= 300 tokens`，由跨卷 `Dreaming` 定期重写压实。
- **性格演化版本化**：人物性格变动必须记录阶段演进（如 `Phase 1 -> 转折事件(Ch.X) -> Phase 2`），禁止静默漂移。

### Layer 4：多级不可变梗概 + 常驻活跃索引（`summaries` & `active_index`）
- **多级梗概**（绝不做“摘要的摘要”）：
  - `chapter_digests`（每章 `150~250 tokens`）：场景节拍、解决的问题、新埋/推进伏笔、章末钩子。
  - `arc_summaries`（每幕 `400~600 tokens`）：由该幕 `chapter_digests` + `weight >= 2` 事件生成。
  - `volume_summaries`（每卷 `500~800 tokens`）：由各 `arc_summaries` + 里程碑事件生成。
- **常驻活跃索引 `ActiveIndex`**（严格封顶 `~1500 ~ 2500 tokens`，严格按 `asOfChapter` 历史切面构建）：
  - 当前全书坐标（卷 / 幕 / 章 / 故事时间与时间预算 / 主角位置与当前关键状态）
  - 当前幕目标 + 剩余未完成 `remainingDeltas` + 最近 `3~5` 章 `chapter_digests` + 近期已销账黑名单
  - 活跃角色/势力目录（仅 `lifecycle = 'active'` 且处于当前地图/相关线，上限 `15~25` 条，仅放带性别标签的 `brief_card`）
  - 活跃伏笔指针（高优先级或接近/逾期回收窗口的 `8~12` 条 `open/hinted` 伏笔，附 `revealStage`）
  - **三轨体验派生视图**：全书 `confirmedReveals`（防重播台账）、`pendingAftershockDebts`（未消化余波债务）、`consecutiveHighIntensityCount`（连打高强度计数）、`hierarchyDigest`（由通用谓词 `part_of` 派生的多层级组织/政权拓扑摘要，无 `part_of` 边时不占 token）与 `expiredTimedRuleAlerts`（由 `ConstitutionRecord.timedRules: TimedRuleSpec[]` 数据驱动的过期定时规则拦截告警，彻底消除硬编码题材规则）

---

## 3. 防脏数据事务模型（SQLite WAL + Staging + Outbox）

1. **Staging 隔离表 (`blueprint_runs` / `chapter_runs` / `dreaming_runs`)**：
   - 立项对话、灵感结晶、前文冲突重审报告，以及单章运行期间产生的 `ChapterBrief`、正文草稿（含可选 `RENDERING_STYLE` 产出的 `rawDraftBeforeStyleRender` 与 `styleRenderReport`）、`AuditReport`、抽取的 `ChapterMemoryProposal` 全部保存在 `staging` 字段/表中，**对正式层完全不可见**。
   - 一旦 `blueprint_runs` 提交变更，同一 ACID 事务内自动将尚未提交的旧 `chapter_runs` 标记为 `SUPERSEDED_BY_AMENDMENT`。
2. **单个 ACID 事务落库与受控回滚归档 (`canon_snapshots`)**：
   - 仅当 `VERIFYING_DELTA`（或蓝图 `PREFLIGHT_REVIEW`）通过后，在同一个 SQLite 事务内原子写入对应正式表 + `export_outbox` + 更新 run 状态为 `committed`。
   - 若作者/编辑在中途冲突裁决中执意回滚重写已提交的第 `K..N` 章，先将 `K..N` 章及相关记录完整归档进 `canon_snapshots`，再在单事务内利用 `valid_from_chapter` / `valid_to_chapter` 精确恢复第 `K-1` 章时序状态，保证**零脏数据且可追溯**。
3. **Outbox 原子文件投影与人工改动识别**：
   - 事务提交后，投影器读取 `export_outbox`，通过 `写 .tmp -> fsync -> rename` 原子生成可读的 `chapters/*.md` 与 `wiki/*.md`。
   - 每次投影记录 `content_hash`；若用户在暂停期间手改过 `.md`，恢复启动时先检测 hash 差异并走受控同步或提示人工确认，防止静默覆盖用户修改。
4. **跨重启成本账本（`llm_usage_ledger`）**：
   - 宿主通过 `AgentRuntimeInvoker.onUsage` 监听每一次模型调用，自动将 `role`、`provider`、`model_id`、`duration_ms`、`input_tokens`、`output_tokens`、`total_tokens` 持久化写入 SQLite `llm_usage_ledger` 表（附索引 `idx_llm_usage_created`），确保断点续跑或多进程重启后仍可精确汇总全书真实耗时与 Token 消耗。

---

## 4. 分层可重建 Embedding 设计

1. **双层索引分离（严禁混池）**：
   - **Tier A（轻量语义层，必开）**：仅索引 `chapter_digests`、`timeline_events.summary`、`foreshadowing_ledger`、`wiki_pages` 核心段落。1000 章规模约 `4,000 ~ 6,000` 条短文本，信噪比极高。
   - **Tier B（场景原文切片层，按需/可开关）**：仅在需要跨越几百章精确召回“某段意象/氛围/原话描写”时启用，按**自然场景节拍（约 400–600 字）**切块，独立存储在 `prose_chunks_vec`。
2. **模型无关抽象 (`EmbeddingProvider`)**：
   - 统一抽象 `{ modelSignature, dimensions, embed(texts) }`，支持本地轻量模型（如 Ollama / ONNX `bge-m3`）与云端全量 API 切换。
   - 向量以 BLOB（或 SQLite 扩展）随表存储，万级向量内存余弦检索毫秒级完成，不引入外部向量数据库守护进程。
3. **异步可重建（Derived Index）**：
   - 每条源文本绑定 `content_hash` 与 `embedding_status ('pending' | 'ready')` 及 `model_signature`。
   - **主提交事务绝不等待 Embedding API**；中断或切换模型后，下次启动自动补算所有 `pending` 或签名不匹配的记录，随时可全量安全重建。


---

## 5. 规划语义轨道、宿主状态机与 Projection 隔离（v8.4）

### 5.1 宿主状态机与轻量章卡表示

大纲期坚持**“宿主当状态机、模型做编剧”**，仅在章卡保留轻量结构，把微观事件图与决策树留给单章 `Director` / `CharacterChoiceSimulation`：

- **轻量 `ChapterOutlineCard`**：保留时间坐标、舞台、出场/POV、剧情摘要、目标 `plannedDeltas`、`revealUpdates`（仅读者轨）、`requiresCharacterSim`、`shockType`、`keyEventKey` 与一句话 `keyEventBeatNote`。历史可选字段 `planningEvents` / `actorDecisions` / `keyEventRealization` 已退出大纲生成契约（类型层面保留可选仅作旧库兼容）。
- **宿主自动接续前态与轨道主键（`src/outline/planning-state.ts`）**：`hydrateAndProjectPlanningState` 为纯函数（绝不就地改写输入卡片或注册表）。模型只需声明目标增量（`toState / toStateKey`、`costOrTrigger`、`trackKey`），宿主基于 `currentFacts + historicalCards` 逐章回填 `fromState / fromStateKey`（轨道首次建立时保留模型写的初始描述性 `fromState`），并按规范主键追踪：`facet` 为 `(subjectId, facetKey)`，`knowledge/belief` 为 `(dimension, subjectId, trackKey)`，`relationship` 强制填写 `objectId + facetKey`（通用相遇历史 `acquaintance`：`unmet/acquainted/identified` 与书级动态关系如 `trust` 严格分轨）。
- **人物认知单源化 + 读者轨独立防重播**：`knowledge` 轨道按 `unknown < aware < suspected < believed < confirmed`（`refuted` 独立分支）单调推进，且作为**人物认知唯一权威源**，由宿主按 `aware→noticed / suspected|believed→interpreted / confirmed→confirmed` 自动派生 `OutlineRegistry.revealTopics[].characterStages`；`revealUpdates` 只管理**读者六阶**（`seeded < noticed < interpreted < confirmed < acted_upon < metabolized`）。读者已确认不可退回公审，其他人物后续知情只推进人物轨。
- **字段级补丁与世界快照（`src/outline/card-patch.ts`）**：修复阶段严禁整章重生成或浅合并复活已删字段，统一使用白名单字段级 Patch（`setFields / clearFields / upsertDeltas / removeDeltaIds / upsertRevealUpdates / removeRevealTopicKeys`），未点名章节逐字节保持原样；同时由 `renderPlanningWorldSnapshot` 编译当前幕逐章世界与知情快照供独立语义复核与 Patcher 消费。

`src/pipeline/outline-candidate-gate.ts` 统一开书/跨卷/滚幕/Lookahead 的候选归一（空池跳过 System One、按 `dimension` 分池去重、`new_topic` 仅在 `< 0.55` 时告警）、宿主状态机投影、确定性门禁与独立五靶点语义审计（含 `world_medium_drift`）。候选 cards hash 变化后旧审计立即失效。

### 5.2 `OutlineProjectionState`

纯规划 benchmark 不写正文 Canon，而在 SQLite `singleton_meta.accepted_outline_projection` 保存：

- 每章独立 `runId`、projection 章记录与 digest；
- `projectedDeltas`（`basis = "outline_projection"`）与投影事实有效期；
- 投影伏笔、timeline events 与实体 lifecycle 覆盖。

只有存在该记录时，章节游标、故事时间、事实和 ActiveIndex 才从 projection 读取；普通书籍仍读取 Canon。`ArcReconciliationReport` 与 `VolumeReconciliationReport` 以 `evidenceBasis = observed | projected` 区分证据来源。projection PASS 仅表示规划自洽，不代表正文已兑现。

### 5.3 正则与旧数据边界

ID、路径、JSON、标点、引文定位和客观文本统计可使用正则；题材、生死、揭示、关系、动作、道具状态不得由正则或词表推断。自由月份/时钟解析集中在 `src/domain/legacy-time.ts`，仅供迁移；新链只读 `calendarMonth/elapsedMinutes/periodOrder`，旧文本不得在运行时升级为新事实。
