# HANDOFF：v8.4~v8.5 大纲规划重构、混合文风渲染集成与长程压测基线

> 更新时间：2026-12-14
> 当前分支工作区基线：`9e74c15 fix(pipeline): harden HybridStyleRenderer chapter integration, brief gate & Auditor Rule 6`
> 本文档记录本轮 v8.4 ~ v8.5 架构重构、混合文风渲染生产流水线（`src/rendering/`）落地、全量 42 项离线单测、T-07 `v89 ~ v109` 实跑演进与双 LoRA 多章连写实测。

---

## 1. 交接摘要

针对 v8.3 期间 `v88-categories` 暴露的结构性瓶颈（大纲章卡过度臃肿、整章重生成互相踩踏、结构与语义共享同一预算、归一化兜底掩盖真实缺失、`4500 tokens` 规划快照切掉反派与核心舞台），本轮完成了 **v8.4 “宿主当状态机、模型做编剧”** 全链路重构：

1. **轻量章卡 + 宿主状态机**：移除大纲期微观 `planningEvents` / `actorDecisions` / `keyEventRealization`（回退给单章 `Director` / `CharacterChoiceSimulation`），由纯函数 `hydrateAndProjectPlanningState` 基于 `currentFacts + historicalCards` 自动接续前态 `fromState/fromStateKey`，以 `knowledge` Delta 单源派生人物揭示进度，`revealUpdates` 仅管理读者轨。
2. **单阶段有界多轮会话（`ScopedAgentSession`）**：开书 `LayerExpander` 拆为 2 轮（Turn 1 实体/铁律/Facet/种子事实 → Turn 2 锚定真实 ID 的大纲/伏笔），单幕 4 章/批生成与 Stage 1 确定性修复复用同会话吃满 Prompt Cache，错误重试自动回滚脏轮次，同时挂载 `onSchemaFailure` 诊断落盘。
3. **双阶段分离预算 + 白名单字段级 Patch**：Stage 1 确定性结构门禁先用同会话字段级 Patch（最多 3 轮）清零 blocker 与不可驳回 warning（含 `ACTION_COOLDOWN_VIOLATED`），清零后才进入 Stage 2 独立幕末五靶点语义复核（v8.5 起新增 `world_medium_drift`）+ 干净隔离 `OutlineCardPatcher`（最多 4 轮复核 / 3 轮 Patch，可见违规章及邻接章完整 JSON，严禁整章重写与浅合并复活旧字段）。
4. **O(1) 规划快照校准**：`PlanningCanonSnapshot` 将 `keyEventPolicies` 裁剪至当前卷/章窗，默认硬预算校准至 `7500 tokens`（`<3%` of 256K 窗口），压缩优先级先去冗余 `milestoneDeltas` 与散文、保底保留核心舞台与角色卡。
5. **混合文风渲染主干闭环（`src/rendering/`，`2e10aa4` + `9e74c15`）**：落地 `HybridStyleRenderer`（`RENDERING_STYLE` 阶段，默认 `mode="off"`，支持 `seed_integrated / select_first_with_fallback / local_only`），完成本地 14B 多路采样 + 受限整合器 + L0/JEV/原子事实三闸门全链路集成，并在 `style-intimate`（5 连章）与 `style-zhanghui`（12 段滑窗 + Ch.1 全链路）完成真机验证。

| 项目 | 状态 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm build` | 通过 |
| `node --test scripts/test-outline-state-machine.mjs scripts/test-hybrid-style-renderer.mjs` | **42/42 离线回归全部通过（32 大纲状态机 + 10 混合渲染）** |
| `node --check scripts/bench-t07-300ch-outline.mjs` | 通过 |
| `git diff --check` | 通过 |
| T-07 30 章 smoke (`v101-lean-7500`) | **PASS（严格模式：全书硬审计 PASS / 语义 blocker=0 / 语义 warning=0 / 0 override / 0 Schema 失败 / 正式表零污染，耗时 49m11s，704,747 tokens）** |
| T-07 60 章跨卷 smoke (`v107-crossvol-60`) | **PASS（2 卷 7 幕、64 章完整规划 / 60 章投影执行，Vol 1 `47/47` Delta + `6/6` 里程碑 `reconciled` → `inter_volume_genesis` Vol 2 落库并推进至 Ch.64；全书硬审计 PASS / 语义 blocker=0 / warning=0 / override=0 / 正式表零污染；O(1) 快照 Ch.57=`7060 tokens`）** |
| T-07 300 章探针 (`full-300-v108`) | **推至第 182 章（3 整卷 + 第 4 卷前 4 幕共 20 幕全绿，O(1) 快照 Ch.183=`7172 tokens`）**，全量挖出并根治 8 处超长程跨卷/尺度/对账隐性 Bug（覆盖单测 #22~#26） |
| T-07 30 章引擎轮转质感 smoke (`v109-engine-texture-30`) | **PASS（38/300 章，1 卷 4 幕，0 Schema 失败 / 0 时间倒退 / 0 亡者复活 / 0 override，O(1) 快照 `7469→7468→7240`）**；验证修为单步推进、8 年卷跨度、4 幕 4 引擎 × 3 族轮换与清除现代金融词，同时实证纯约束仍无法阻止 DeepSeek 回落古装账簿/配给先验（确认 Step 2 外部种子库必要性） |
| 混合文风渲染 12 段滑窗 & 双 LoRA 多章实测 (`9e74c15`) | **PASS**：12 段单章滑窗（`style-zhanghui`，2,447 字，12/12 定长，0 套语/0 复读，12/12 事实，0 JEV，AI 味 15/100）；全状态机连写 **`style-intimate` 连续 5 章 `COMMITTED`**（11,741 字，58/58 定长与事实，0 复读/0 JEV，5/5 PASS 均分 6.90，均 AI 味 14.0/100，Ch.2=2/100）+ **`style-zhanghui` Ch.1 `COMMITTED`**（1,970 字，11/11 定长与事实，PASS 6.9，AI 味 25/100） |

---

## 2. 验收口径（严格模式）

1. **结构层（Stage 1）**：Schema 合法、章节 100% 覆盖、Delta 绑定、实体/舞台/时间/POV 外键、`DryRunChecker` 与宿主状态机 0 blocker、0 不可驳回 warning。
2. **语义层（Stage 2）**：独立幕末五靶点语义复核（反派/关键抉择合理性、发现依据与文本/舞台自洽、关键事件防空心化、主角主导性与防重播、以及 `world_medium_drift` 反跨界串味与引擎贴标空心化）0 blocker、0 warning，且严守大纲粒度边界。
3. **投影隔离**：纯规划压测只写 `OutlineProjectionState`（SQLite `singleton_meta.accepted_outline_projection`）与 `projectedDeltas`，正式 `chapters` / `chapter_runs` 必须为 `0`，不得污染 `temporal_facts`。
4. **T-07 严格策略**：`planningSemanticPolicy = { strict: true, allowHumanOverride: false }`，禁止人工 override、禁止重置尝试预算或用临时副本回放冒充验收。

---

## 3. v8.4 核心改造清单

### 3.1 宿主状态机、字段级 Patch 与轻量 Schema
- [src/domain/memory.ts](file:///home/orz/project/novetools/src/domain/memory.ts)：`ChapterOutlineCard` 新增 `keyEventBeatNote?: string`；历史微观字段 `planningEvents / actorDecisions / keyEventRealization` 仅作旧库兼容保留可选。
- [src/domain/pipeline.ts](file:///home/orz/project/novetools/src/domain/pipeline.ts)：将 `ACTION_COOLDOWN_VIOLATED` 移出 `DISMISSIBLE_OUTLINE_WARNING_RULES`，交由 Stage 1 确定性清零。
- [src/outline/planning-state.ts](file:///home/orz/project/novetools/src/outline/planning-state.ts)：重写纯函数 `hydrateAndProjectPlanningState`（绝不修改入参）、从 `currentFacts + historicalCards` 自动回填 `fromState/fromStateKey`（轨道首次建立时保留初始描述性 `fromState`）、强制 `relationship` 填 `objectId + facetKey`、单源从 `knowledge` Delta 派生 `revealTopics[].characterStages`、`renderPlanningWorldSnapshot` 生成供审计与 Patcher 消费的世界快照。
- [src/outline/card-patch.ts](file:///home/orz/project/novetools/src/outline/card-patch.ts)（**新增**）：白名单字段级 Patch Schema（`setFields / clearFields / upsertDeltas / removeDeltaIds / upsertRevealUpdates / removeRevealTopicKeys`）、`validateOutlineCardPatchOutput` 与纯函数 `applyChapterCardPatches`（支持真正删除字段，未点名章逐字节不变）。
- [src/outline/outline-schemas.ts](file:///home/orz/project/novetools/src/outline/outline-schemas.ts)：精简 `stateDeltaSchema`（`fromState/fromStateKey/trackKey/toStateKey` 均可选），支持 `readerRevealUpdates` 别名，废除静默语义编造兜底与跨轮浅合并。
- [src/outline/registry.ts](file:///home/orz/project/novetools/src/outline/registry.ts)：移除未带 `historicalCards` 的过早投影调用，不再用占位符替代缺省 `fromState`，跨修复轮次保留宿主签发的 `d_ch\d+_\d+` ID。
- [src/outline/dry-run-checker.ts](file:///home/orz/project/novetools/src/outline/dry-run-checker.ts)：接入 `precomputedProjection`，从 `currentFacts`（兼容 `objectValue` 且跳过 `undefined/null`）与 `historicalCards` 共同初始化跨幕 `lastFacetStateByKey` 及受限舞台 `initiallyUnlocked / processedDeltas`。

### 3.2 有界多轮会话、角色运行器与门禁编排
- [src/agents/agent-invoker.ts](file:///home/orz/project/novetools/src/agents/agent-invoker.ts)：新增 `ScopedAgentSession`（复用 `sessionId`、失败时回滚 `agent.state.messages` 至轮前检查点）与 `onSchemaFailure` / `notifySchemaFailure` 钩子。
- [src/agents/roles/genesis-roles.ts](file:///home/orz/project/novetools/src/agents/roles/genesis-roles.ts) & [src/agents/role-runner.ts](file:///home/orz/project/novetools/src/agents/role-runner.ts)：
  - `runBlueprintLayerExpander`：2 轮 `ScopedAgentSession` 拆解，兼容 `seedFacts.value ?? objectValue`。
  - `runOutlineDryRunnerWithSession`：单幕 4 章/批轻量章卡生成。
  - `runOutlineCardPatcher`：可见违规章及邻接章完整 JSON + `worldSnapshot`，要求同步更新 `summary / plannedDeltas[].toState / costOrTrigger / stageId`。
- [src/agents/roles/evaluation-roles.ts](file:///home/orz/project/novetools/src/agents/roles/evaluation-roles.ts)：`runPlanningSemanticAudit` 聚焦五靶点语义复核（含 `world_medium_drift`），注入 `worldSnapshot + antagonistProfiles + diegeticGrammar` 行动契约，明示大纲粒度边界与禁止越权误报宿主已验枚举。
- [src/pipeline/outline-candidate-gate.ts](file:///home/orz/project/novetools/src/pipeline/outline-candidate-gate.ts)：`normalizeCandidateSemantics` 冷启动空池跳过 System One、按 `dimension` 分池去重并附 `toState/summary`、`new_topic` 告警阈值校准为 `< 0.55`；修复 `candidateIssues` 重复拼接。
- [src/pipeline/blueprint-machine.ts](file:///home/orz/project/novetools/src/pipeline/blueprint-machine.ts) & [src/pipeline/chapter-machine.ts](file:///home/orz/project/novetools/src/pipeline/chapter-machine.ts)：分离 Stage 1（确定性字段级 Patch ≤3 轮）与 Stage 2（独立语义复核 ≤4 轮 / 隔离 Patcher ≤3 轮）；`selectPitch` 在 Pre-flight 重展时清空陈旧 `dryRunCards / dryRunReport / semanticAudit`，且仅在章号集合精确匹配 `targetArcs` 时复用已有章卡；单章状态机新增 `RENDERING_STYLE` 阶段并保护已渲染成品免遭 `STYLE_EDITING` 非 blocker 误砍字。
- [src/context/compiler.ts](file:///home/orz/project/novetools/src/context/compiler.ts)：`PlanningCanonSnapshot.keyEventPolicies` 按当前卷/章窗裁剪，默认硬上限校准至 `7500 tokens`，优化压缩优先级保底保留核心舞台与角色卡。
- [src/rendering/](file:///home/orz/project/novetools/src/rendering/hybrid-renderer.ts)（**新增**）：实现 `HybridStyleRenderer`（`l0-segment-gate.ts` / `local-seed-client.ts` / `segmenter.ts` / `hybrid-renderer.ts`），并在 `9e74c15` 补齐 `targetWordRange` 分段锚定、`dialogueAnchors` / `mustAvoid`、`sanitizeDiegeticTimeLabel` + L0 `SYSTEM_TIMESTAMP_LEAK`、`factJudge` 4096 预算防空返、`director-brief-gate.ts` 两处物品位置误报修复与 `Auditor` 双向 Rule 6 归一。
- [scripts/test-outline-state-machine.mjs](file:///home/orz/project/novetools/scripts/test-outline-state-machine.mjs)（**32 项离线单测**）与 [scripts/test-hybrid-style-renderer.mjs](file:///home/orz/project/novetools/scripts/test-hybrid-style-renderer.mjs)（**10 项离线单测**）：合共 **42 项离线回归测试**，覆盖宿主状态机、字段级 Patch、冲突引擎轮换、`KEY_EVENT_DELTA_TARGET_MISMATCH` 兼容、以及 L0 门禁/滑窗分段/三闸门/时间戳防泄漏等全链路不变量。
- [scripts/bench-t07-300ch-outline.mjs](file:///home/orz/project/novetools/scripts/bench-t07-300ch-outline.mjs)：订阅 `onSchemaFailure` 自动落盘失败原始 payload 至 `<BENCH_DIR>/schema-failures/`；另增 [scripts/bench-hybrid-style-renderer.mjs](file:///home/orz/project/novetools/scripts/bench-hybrid-style-renderer.mjs) 与 [scripts/bench-style-renderer-10ch.mjs](file:///home/orz/project/novetools/scripts/bench-style-renderer-10ch.mjs) 作为混合文风渲染单章与多章验收入口。

---

## 4. `v89 ~ v108` 实跑演进与根因闭环

所有压测数据均位于 `.nove/bench-t07-300ch/`（未提交）：

| Run | 进展 | 暴露的真实缺陷 | 对应修复 |
|---|---|---|---|
| `v89-lean-outline` | **Arc 1 一次通过并 COMMIT**；Ch.9 触发快照超限；续跑 Arc 2 停在 `NEEDS_HUMAN`（4 warning） | ① 全书 8 条 `keyEventPolicies` 挤爆 `4500` 预算；② `4500` 压掉反派 Pei Ji 卡；③ `ACTION_COOLDOWN_VIOLATED` 未在 Stage 1 清零 | 裁剪 `keyEventPolicies` + 预算校准 `7500` + `ACTION_COOLDOWN_VIOLATED` 纳入 Stage 1 + Stage 2 复核上限提至 4 轮 |
| `v90-lean-7500` | Stage 1 报错 `状态 "undefined -> 练气初期" 越界` | `crystallizer` 对 `seedFacts` 输出 `objectValue` 而非 `value`，被 `String(undefined)` 写入轨道 | 三处统一兼容 `value ?? objectValue` 并跳过 `undefined/null` + 单测 #8 |
| `v91-lean-7500` | 0 Schema 失败，收敛至 1 条 warning | 轨道首建时 `planning-state.ts` 覆盖了 Patcher 修正后的初始描述性 `fromState` | 无前驱时保留初始描述性 `fromState` + 单测 #9 |
| `v92-lean-7500` | Arc 1 一次通过；Pre-flight 重展 8 章新稿时报错 `缺失章号 [8]` | `selectPitch` 二次重展未清空旧 7 章 `dryRunCards` | `selectPitch` 清空旧 dryRun 状态 + 复用前严格校验章号集合一致 |
| `v93-lean-7500` | Genesis + Arc 1 COMMIT；Arc 2 `ArcPlanner` 一次过（`snapshot=7362`）；Ch.13 报 `STAGE_USED_BEFORE_DISCOVERY` | `dry-run-checker.ts` 计算受限舞台 `initiallyUnlocked` 时未计入跨幕 `historicalCards.plannedDeltas` | 将 `historicalCards` 纳入 `initiallyUnlocked / processedDeltas` + 单测 #10 |
| `v94-lean-7500` | 10 分钟快速运行，0 Schema 失败；Stage 1 报 `new_topic` 置信度 `0.72` | `normalizeCandidateSemantics` 将 `belief` 混入 `knowledge` 池且缺 `toState` 语义、`new_topic` 阈值 `0.75` 过严 | 按 `dimension` 分池 + 附 `toState/summary` + `new_topic` 告警阈值降为 `< 0.55` |
| `v95-lean-7500` | Genesis + Arc 1 COMMIT；Arc 2 `ArcPlanner` 一次过（`snapshot=6859`），0 Schema 失败，Stage 1 32 秒清空，Stage 2 收敛至 2 条微小措辞/粒度 warning | ① Ch.12 Patcher 改了 `summary/costOrTrigger` 漏改 `toState` 中两字；② Ch.17 审计对“比对纸茬 vs 纸茬拓样”抠微观动作 | Patcher 强制同步四字段 + Auditor 明确大纲粒度边界 |
| `v96-lean-7500` | **Arc 1 & Arc 2 首次连续零警告 PASS 并 COMMIT**；Arc 3 停在 Stage 1 `NEEDS_HUMAN`（`identified → identified` 死锁 + softmax `0.35`） | ① `reconciler.ts` 仅比对自由中文 `toState` 未对齐 `toStateKey`，误将 Arc 1 已完成的 7/8 Delta 结转至 Arc 2/3；② 多候选 softmax 稀释误报 `new_topic` | `ObservedStateDelta` 与投影透传 `toStateKey`，`reconciler` 支持 `toStateKey` 与单调超越匹配 + softmax 按竞争旧主题 `>=0.30` 判定 + 单测 #11/#12 |
| `v97-lean-7500` | Arc 1 一次过且对账恢复 `8/8 (carryover=[])`；Arc 2 Ch.10 停在 Stage 1 `confirmed → aware` | `normalizeCandidateSemantics` 将同章已用 `trackKey` 放进候选池，把 Patcher 拆开的同章 Delta 强行合回制造自激死循环 | 禁止同角色同章内自激归并 + 同章重复提示具体 `removeDeltaIds` + 单测 #13 |
| `v98-lean-7500` | 15 分钟 0 Schema 失败、0 结构错，卡在 Stage 1 `SEMANTIC_NORMALIZATION_LOW_CONFIDENCE` 灰区（`0.28 vs 0.48`） | System One 灰区提示留在 Stage 1 强迫 Patcher 改词压概率 | 将 `SEMANTIC_NORMALIZATION_LOW_CONFIDENCE` 纳入 `DISMISSIBLE_OUTLINE_WARNING_RULES` 交由 Stage 2 独立 LLM 语义审计实质裁决 |
| `v99-lean-7500` | 21 分钟停在 Stage 1：`acquaintance:char_lu_zhao:char_su_wanqing:acquainted` 非法枚举 | `crystallizer` 对 `requiredDeltas.toStateKey` 带冒号前缀，绑定时覆回章卡 | `planning-state.ts` 纯冒号分隔拆包 `prefix:<exact_enum>` + 单测 #14 |
| `v100-lean-7500` | 16 分钟一次通过 Genesis + Arc 1（审计 23.4s），随后 `ActiveIndexBuilder` 读 `volumePlans[0].chapterRange` 报空 | Turn 2 `validate` 与 `SlotGate` 漏检 `volumePlans[].chapterRange` | Turn 2 与 `SlotGate` 双重硬校验 `volumePlans/arcPlans.chapterRange` |
| **`v101-lean-7500`** | **30 章严格 smoke 全程 PASS（49m11s，31 次调用，704,747 tokens，0 Schema 失败）** | **3/3 幕全绿 COMMIT**：Arc 1 `[1..10]` (1-shot, 13.5s 审计)、Arc 2 `[11..20]` (1-shot, `snapshot=7227`)、Arc 3 `[21..30]` (`attempts=3`, `snapshot=7252`)；语义 blocker=0 / warning=0 / override=0；正式 `chapters=0` / `chapter_runs=0` / `temporal_facts(source>0)=0` | 随后补齐跨卷前置对账（`evaluateSinglePredicate` 别名 + `facetRegistry` 有序超越 + 卷级对账）进入 60 章跨卷验证 |
| `v102 ~ v106`（60 章跨卷排雷） | 依次打通前 3 幕（`v102~v105`，`v103` 三幕全 1 轮过）→ 前 4 幕（`v106` `[1..37]`），暴露并根治 5 个长程跨卷隐性 Bug | ① `reconciler.ts` 对非 `facet/relationship` 维度比较冗余 `facetKey`（如 `knowledge_phase`）与下划线前缀 `toStateKey`；② `LayerExpander` 未归一化 `facetRegistry` 的 `values`/`stepRules` 别名导致 36 阶境界校验被静默跳过；③ `runOutlineCardPatcher` 未包含报错引用的跨章冲突章号；④ `runNextVolumeLayerExpander` 漏传 `archetypePlan` 与偶发漏闭合 `volumePlan` 的 `}`；⑤ `planning-state.ts` 的 `facet` 轨道主键与 `seedTracksFromCanonFacts` 漏带 `objectId` 导致多角色 `trust` 撞轨 | 全部确定性根治并固化至单测 #15~#21（21/21 全绿）；`blueprint-machine.ts` Stage 2 上限调至 5 轮（保持零 override 严格模式） |
| **`v107-crossvol-60`** | **60 章跨卷严格 smoke 全程 PASS（2 卷 7 幕、64 章规划 / 60 章投影执行；全书硬审计 PASS / 语义 blocker=0 / warning=0 / override=0）** | **Vol 1 (`[1..46]`，5/5 幕零 Schema 失败全绿) → Vol 1 对账 `reconciled`（`47/47` Delta、`6/6` 里程碑）→ `inter_volume_genesis` Vol 2《县域丹心：丹房火账》`[47..92]` 落库（唤醒 5 条长线伏笔，`canonReAuditor` + `simulatedAuthor` 通过）→ Vol 2 前两幕 `[47..56]` / `[57..64]` 全部 `COMMITTED`**；正式 `chapters=0` / `chapter_runs=0` / `temporal_facts(source>0)=0`；O(1) 快照曲线：Ch.9 `7303` → Ch.17 `7407` → Ch.27 `7423` → Ch.37 `7368` → Ch.57 `7060 tokens` | Vol 1→Vol 2 跨卷断点经修复上述 3 处确定性引擎 Bug 后无损续跑（零预算重置、零 override），完整验证了 60 章跨卷闭环与 O(1) 上下文恒定性 |
| `full-300-v108`（300 章探针，推进至 **Ch.182 / 4 卷 20 幕**） | **Vol 1–3 全卷 `reconciled`（`missedDeltas=0, missedMilestones=0`）+ Vol 4 前 4 幕落库**；O(1) 快照 Ch.183=`7172 tokens`；挖出并一次性根治 8 处超长程隐性 Bug | ① Ch.17 语义修复误删结转硬性 Delta 且无章节定位；② Ch.48 `compilePlanningCanonSnapshot` 仅读正文表漏扣纯规划已完成里程碑；③ Ch.96 滚第 2 幕误用全局 `arcOrder` 遗留幽灵 `arc_v2_02` 草图 + 已审章卡维度精炼未同步回 `arc.requiredDeltas`；④ Ch.145 `volumePlan` 内嵌 `newStageCatalog/newEntities` 及 `reversible`/`antagonist` 枚举同义词；⑤ Ch.183 `possession/standing` 跨维度 `fromState` 遭宿主回滚致 Patcher 与 Auditor 死循环；⑥ `crystallizer` 顶层 `maxStepJump/minChaptersPerStep` 未生效导致 Ch.105/155 跳 4 阶；⑦ 350 年总跨度在 155 章塌缩至不足 3 年（模板示例写死 `+120/+15` 天且跨卷 `SLOT_GATING` 无尺度下限） | 全部确定性根治并固化至单测 #22~#26（**26/26 全绿**）；同步在 `docs/08` 补充第 13 节（低成本去单调）与第 14 节（幕/卷级投机流水线与 Rebase Gate）下阶段设计文档 |
| **`v109-engine-texture-30`**（30 章引擎轮转质感 smoke） | **PASS（38/300 章，1 卷 4 幕，5397.4s，1,301,992 tokens，0 Schema 失败 / 0 override）**；4 幕轮换 `investigation → trial_competition → survival_escape → negotiation_politics`（覆盖 3 大宏观族）；修为逐级推进（练气初期→筑基中期），卷时间推进至 Day 2240 / 2920 | 现代金融/商法黑话消除，且 `survival_escape`（Ch.19–22）与 `trial_competition`（Ch.16/18）打出真实夜袭突围与斗药戏；但大模型在 Turn 1 自写 `diegeticGrammar` 时仍把 5/6 载体写为药簿/公议/配给，导致 65%~70% 章节回落“古装食药监对账”（`world_medium_drift` 0 命中） | 实证纯负向约束/引擎轮换能破壳但无法重写模型先验采样分布，明确下一步推进 Step 2（去名化经典真人冲突核种子库注入 + 强语义反账簿审计） |

---

## 5. 复现、校验与排查命令

### 5.1 构建与离线单测
```bash
pnpm typecheck
pnpm build
node --test scripts/test-outline-state-machine.mjs scripts/test-hybrid-style-renderer.mjs
node --check scripts/bench-t07-300ch-outline.mjs
git diff --check
```

### 5.2 T-07 分级压测与混合文风渲染入口
```bash
# 30 章 smoke（必须严格 PASS 后才进 60 章）
node scripts/bench-t07-300ch-outline.mjs --execute-chapters=30 --run-name=<name> --reset

# 60 章跨卷 smoke（必须严格 PASS 后才进 300 章）
node scripts/bench-t07-300ch-outline.mjs --execute-chapters=60 --run-name=<name> --reset

# 完整 300 章
node scripts/bench-t07-300ch-outline.mjs --run-name=<name> --reset

# 混合文风渲染 12 段滑窗 & 双 LoRA 多章连写（需配置本地 LoRA 端点）
node scripts/bench-hybrid-style-renderer.mjs
node scripts/bench-style-renderer-10ch.mjs --style=intimate --chapters=5 --reset
node scripts/bench-style-renderer-10ch.mjs --style=zhanghui --chapters=5 --reset
```

### 5.3 查看断点与语义审计明细
```bash
sqlite3 -readonly -header -column \
  .nove/bench-t07-300ch/<run-dir>/novel.sqlite \
"SELECT run_id, mode, stage,
        json_extract(record_json,'$.dryRunReport.attempts') AS attempts,
        json_array_length(json_extract(record_json,'$.dryRunCards')) AS cards,
        json_extract(record_json,'$.semanticAudit.passed') AS semantic,
        json_array_length(json_extract(record_json,'$.semanticAudit.issues')) AS issues,
        substr(json_extract(record_json,'$.lastError'),1,240) AS error
   FROM blueprint_runs ORDER BY created_at;"
```

---

## 6. 明确排除、不要提交的内容与红线

- **不要提交**：`.nove/config.json`、`.nove/` 本地运行与实验产物、`scripts/eval-style-renderer.mjs`、`scripts/fixtures/`（注：纯占位符的 `.nove/config.example.json` 受 Git 跟踪；`docs/16` 与 `docs/18` 已正式入仓）。
- **核心红线**：
  - T-07 严格模式严禁人工 override、严禁重置计数或用临时副本回放冒充验收；
  - 纯规划压测只写 `OutlineProjectionState`，严禁写入正式 `chapters / chapter_runs / temporal_facts`；
  - 权威叙事语义零正则；单写者 ACID 事务；写手零 shell / 原生写文件工具。

---

## 7. 下阶段演进优先级（正文闭环 + 大纲低成本去单调）

- **P0（当前主线 · 混合渲染集成已验收）**：[docs/19-hybrid-style-renderer-pipeline.md](file:///home/orz/project/novetools/docs/19-hybrid-style-renderer-pipeline.md) **混合文风渲染生产流水线已落地并接入 `ChapterStateMachine`（`RENDERING_STYLE`，默认 `mode="off"`，支持 `seed_integrated / select_first_with_fallback / local_only` 四模式）**，全量离线回归 **42/42** 通过（32 大纲 + 10 混合渲染），并在本地 4×T10 vLLM 双 LoRA 上完成 12 段单章滑窗（2,447 字，12/12 定长与事实，AI 味 15/100）及全状态机多章连写验收（`style-intimate` 连续 5 章 `COMMITTED`，58/58 定长与事实，均分 6.90，均 AI 味 14.0/100；`style-zhanghui` Ch.1 `COMMITTED`，11/11 定长与事实，PASS 6.9）。若需续跑 `intimate-v1` 第 6 章，优先收口 `director-brief-gate.ts` 对非机密普通信息的 `SECRET_UNKNOWN` 误判。
- **P1（大纲层低成本去单调与防串味）**：详见 [docs/08-outline-and-genesis-v2.md](file:///home/orz/project/novetools/docs/08-outline-and-genesis-v2.md) 第 13 节——
  1. **Step 1（已落地，零额外 Token，32/32 单测 + `v109` 30 章 smoke PASS）**：`src/outline/conflict-engine.ts` 实现 9 类通用冲突引擎 × 3 大宏观族（`cerebral / kinetic / character_arena`）轮换冷却与 `protagonistOutcome` 极性均衡；`ReaderContract.diegeticGrammar` 与 `worldMediumAnchor` 全程钉入 `PlanningCanonSnapshot`；复用 Stage 2 独立语义复核（新增 `world_medium_drift` 靶点）拦截跨界金融/赛博/工商串味与引擎贴标空心化，同时给非调查幕松绑，消除迫使模型退回查账套路的激励；
  2. **Step 2/3 & 适度释放 A/B（已由 `v109` 实证为高优下一步）**：基于经典真人冲突核抽卡库（Step 2，免训练，打破 DeepSeek 回落古装药簿/配给先验）→ 按需 14B 情节种子 LoRA（Step 3）的渐进验证，以及探索过程契约松弛度检查与两步大纲对照实验。
- **P1（并发提速，待实现）**：详见 [docs/08-outline-and-genesis-v2.md](file:///home/orz/project/novetools/docs/08-outline-and-genesis-v2.md) 第 14 节——**幕/卷级投机流水线（Speculative Pipelining）与确定性 Rebase Gate**：写第 `N` 幕走过 ~40% 时（或进入本卷尾幕时），后台隔离协程基于“真实 Canon + 内存投影尾段”预建第 `N+1` 幕/下一卷并走完双阶段审计存入 staging（不触发 `BLUEPRINT_LOCKED`），幕末按实测终态做三路 Rebase（零漂移 0 秒转正 / 轻漂移 1 轮增量 Patch / 硬偏离丢弃重滚），顺带修复现有 `chapter-machine.ts` Lookahead 校验永假 Bug，把开书后 90%+ 的大纲等待藏进正文写作耗时中。
- **P2（按需选配，不做默认重管线）**：`TwistPlan` + 盲测读者预测器 + 对手独立回合等重型反转能力延后，并定位于仅在悬疑/智斗/规则怪谈等题材按需挂载。
