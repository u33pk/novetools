# HANDOFF：T-07 长程规划压测与规划门禁加固

> 交接时间：2026-12-07
> 当前分支工作区基线：`50a3a1c feat(outline): harden rolling planning and add T-07 benchmark`
> 本文档记录本轮未提交整改的动机、实现、验证结果、结构性问题和复现方式。

---

## 1. 交接摘要

本轮目标是验证系统的**长程规划能力**，以 T-07（单主角传统修仙、300 章、严格等级体系、大地图扩张、明确反派）作为基础压测题。工作分两部分：

1. 把 T-07 从“短篇/群像题”改造成 300 章连续规划题，并建立只写规划投影、不写正文 Canon 的压测脚本。
2. 针对压测暴露的规划错误，加固开书/跨卷/滚幕/Lookahead 的统一候选验收、状态轨道、双轨揭示、决策依据与关键事件功能链。

**当前结论：代码改造已完成并可构建，但 30 章首幕尚未通过验收，60 章与 300 章未开始。**

| 项目 | 状态 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm build` | 通过 |
| `node --check scripts/bench-t07-300ch-outline.mjs` | 通过 |
| `git diff --check` | 通过 |
| T-07 30 章 smoke | **未通过**（最后一次完整运行 `v88-categories` 停在 `NEEDS_HUMAN`，6 条 warning） |
| 跨卷 60 章 | 未开始 |
| 完整 300 章 | 未开始 |
| 结构性方案 | **待用户决策**（见第 8 节） |

最后一次完整运行的问题不是 Schema 失败，而是语义审计仍有真实/疑似问题；之后的 Schema 归一化补丁只做了离线单测和调试回放，**没有完整跑通一轮 30 章**。

---

## 2. 目标与验收口径

### 2.1 T-07 题目

- 单男主角 + 两位女主 + 约 30 名重要配角 + 非持久群演。
- 严格修仙等级，主角从最低级逐级爬到顶级；“论道”意味着突破，必须控制次数。
- 地图从一个小镇逐步扩大到整片大陆，中间发现秘境与隐蔽世家所在地。
- 明确反派，反派不能降智。
- 不要求惊喜反转，要求**全程规划无错误**，中规中矩落地。
- 总章数 300，故事总跨度 350 年，第 1 卷约 45~50 章，后续卷滚动展开。

题目已写入 `docs/12-benchmark-test-prompts.md`（T-07 部分）。压测脚本为 `scripts/bench-t07-300ch-outline.mjs`。

### 2.2 验收层级

1. **结构层**：Schema 合法、章节全覆盖、Delta 绑定、舞台/时间/视角/POV 外键、DryRunChecker 无 blocker。
2. **语义层**：六类独立审计（关键事件功能、发现依据、叙事焦点、决策依据、知识/关系回退、揭示重播）无未解决 blocker/warning。
3. **投影层**：纯规划压测只写 `OutlineProjectionState` 与 `projectedDeltas`，不得写正式 `chapters` / `chapter_runs` / `temporal_facts`。
4. T-07 严格模式：`planningSemanticPolicy = { strict: true, allowHumanOverride: false }`，不允许人工 override 放行。

只有 30 章首幕硬审计 PASS、所有幕语义 blocker=0、warning=0，才允许跑跨卷 60 章；60 章通过后才跑完整 300 章。

---

## 3. 已完成的结构改造

### 3.1 规划状态与事件结构

新增/扩展的核心类型与模块：

- `src/domain/memory.ts`
  - `StateDeltaSpec` 增加 `trackKey / fromStateKey / toStateKey / causedByEventKeys`。
  - `PlanningEventSpec`：`eventKey / actorIds / summary / presentation / witnessOrReporterIds / sourceEventKeys / shockType`。
  - 双轨揭示：读者轨 `readerStageAfter` 与人物轨 `characterProgress`。
  - `actorDecisions`：目标、已知轨道、2~4 个选项、所选选项、约束、理由、结果事件。
  - `keyEventRealization`：功能键、参与者、输入/输出轨道、因果事件链、目标 Delta。
- `src/outline/planning-state.ts`（**新增**）
  - `projectPlanningState`：按历史章卡 + 当前候选逐章投影知识、关系、揭示、事件、决策、关键事件。
  - 知识阶段顺序：`unknown < aware < suspected < believed < confirmed`，`refuted` 独立分支。
  - 相遇历史 `unmet < acquainted < identified`。
  - 读者揭示六阶：`seeded < noticed < interpreted < confirmed < acted_upon < metabolized`。
  - 已确认揭示不得退回公审；不同人物后续知情合法。
  - `renderPlanningTrackLedger`：生成按章压缩的“状态轨道全史”，注入生成/修复提示。
- `src/outline/choice-requirements.ts`（**新增**）
  - 自动标记 `requiresCharacterSim`：高烈度不可逆、关键事件、重大 shock。
- `src/outline/key-event.ts`、`src/outline/book-plan-audit.ts`、`src/outline/gate-context.ts`、`src/outline/time-transition.ts`、`src/domain/legacy-time.ts`
  - 关键事件功能链、全书计划审计、候选门禁上下文、时间过渡与旧时间解析。

### 3.2 统一候选门禁

- `src/pipeline/outline-candidate-gate.ts`（**新增**）
  - 所有开书、跨卷、卷内滚幕、Lookahead 候选统一经过：
    `候选归一 → 历史+当前逐章投影 → DryRun 与结构外键 → System One 风险扫描 → 独立六类语义审计 → 有界修复 / NEEDS_HUMAN`
  - `semanticIssuesToDryRunViolations` 把语义问题转为可修复 violation，保留 `path` 与 `evidence`。
- `src/pipeline/blueprint-machine.ts`
  - 增加 `AUDITING_OUTLINE_SEMANTICS`、`NEEDS_HUMAN`、`revalidateCurrentCandidate()`。
  - 三轮总预算按同一 blueprint run 累计，不因重验/恢复重置。
  - 候选 cards hash 变化后旧审计失效。
  - 开书/跨卷只预建**首幕**；第二幕在正文执行前独立 `arc_planning` 生成，避免两幕互相污染。
  - 修复只重排违规章段，未违规章保留并重新投影后续状态。
- `src/storage/sqlite-store.ts`
  - `commitBlueprintRun` 提交前再次检查 semanticAudit 与 cards hash。

### 3.3 T-07 投影隔离

- 纯规划压测使用 `OutlineProjectionState`（SQLite singleton `accepted_outline_projection`）与 `projectedDeltas`。
- 报告断言：
  - 正式 `chapters` / `chapter_runs` 为 0；
  - projection 事实不得泄漏进正式 `temporal_facts`；
  - 报告区分 `observed | projected`。
- `docs/08-outline-and-genesis-v2.md` 第 12.11 节记录了该边界。

### 3.4 章卡生成与修复

- 章卡按最多 4 章小批生成，避免单次长 JSON 截断。
- 前批交接包含每条 Delta 的 `trackKey/fromStateKey/toStateKey`。
- 局部修复提示独立于完整生成提示，允许从原卡继承缺失字段。
- 关键章 `actorDecisions` 有完整 JSON 示例；`selectedOption` 对象拆出 `optionKey/id`；`actorDecisions` 包装对象拆包。
- 时间：旅行最低耗时、同日 `periodOrder`、时间回退、地图显式行程、跨章事件均已处理。
- 舞台：连续同舞台不超过 2 章，换场必须有非零耗时/连接/显式行程。

### 3.5 Schema 与审计归一（本轮后期补丁）

`src/outline/outline-schemas.ts`：

- `fromStateKey/toStateKey` 与 `fromState/toState` 双向补齐。
- `povMode` 别名：`single/solo/single_protagonist/protagonist → main_lead`；主角不在 POV 时 `single → co_lead`。
- `planningEvents.actorIds` 别名：`participantIds/actors/characterIds/entityIds/actorId`。
- `presentation` 别名与缺省推断：演员都在场 → `onscreen`；有报告者/来源 → `reported_offscreen`。
- `timeFlowMode` 别名：`linear/continuous → continuous_cluster` 等。
- `pacingRole` 别名：`turn/turning_point/twist/revelation/reveal → buildup` 等。
- `openingMode/endingMode/narrativeFraming/shockType` 常见同义词归一。
- 缺失的 `timeFlowMode/pacingRole/openingMode/endingMode` 取中性默认值。
- 缺失 `irreversibility` 按结构推导：`knowledge → info_shift`；`standing/vitality → irreversible`；`acquaintance → irreversible`；其余 `elastic`。
- 缺失 `costOrTrigger` 用因果事件摘要，再退到本章摘要（不使用新编内容）。
- 轨道身份归一：同一 `dimension + subjectId + trackKey` 的 Delta 共享唯一 `objectId/facetKey`；后续章漏写时确定性继承，避免同一知识轨道被拆成多条。
- `facetKey` 等于 dimension 时视为噪声并移除（如 `facetKey="knowledge"`）。

`src/agents/roles/evaluation-roles.ts`：

- 审计 `chapterNumber` 数字字符串、类别大小写、包装对象统一归一。
- 类别别名：`location_discovery/discovery_basis → discovery`；`state_regression/knowledge_regression/relationship_regression → state_continuity`；`reveal_structure/reader_or_character_reveal_repetition/... → reveal_replay`；`decision_basis/missed_opportunity/character_agency → actor_decision`；`key_event_function/key_event_realization → key_event`；`pov_focus/narrative_pov → narrative_focus`。
- 审计提示钉死六个合法 category；补充知识阶段顺序与“aware→suspected 是前进不是回退”的说明。

`src/agents/roles/genesis-roles.ts`：

- 生成与局部修复提示注入“状态轨道全史”。
- 关系 Delta 必须填 `objectId=关系另一方`。
- `requiresCharacterSim=true` 的章卡 `actorDecisions` 不得为空。
- 章卡骨架示例增加 relationship/trust Delta，显式展示 `facetKey/objectId/trackKey`。

`src/outline/planning-state.ts`：

- 新增结构 blocker `PLANNING_RELATIONSHIP_TARGET_MISSING`：relationship Delta 缺 `objectId` 时直接拦截，防止信任/关系轨道被拆开。

---

## 4. 当前验证结果

### 4.1 运行记录

数据目录均在 `.nove/bench-t07-300ch/`（未提交）。

| run | 章数 | 结果 | 关键问题 |
|---|---|---|---|
| `v83-*`（10 余个） | 30 | 多数 `NEEDS_HUMAN` | 决策空、揭示结构缺失、类别别名、知识回退等 |
| `v83-reveal-required` | 30 | Schema 硬失败 | `fromState/toState` 缺失、`povMode="single"`、`event.actorIds` 缺失 |
| `v84-normalize` | 30 | 外部中断 | 系统重启导致进程被杀，停在 `SAMPLING_PROSE` |
| `v85-normalize` | 30 | 手动停止 | 使用 `nohup`，用户要求改为标准后台任务 |
| `v86-normalize` | 30 | `NEEDS_HUMAN` | 8 章首幕 11 条 warning |
| `v87-ledger` | 30 | `NEEDS_HUMAN` | 8 章首幕 2 条问题，其中 1 条是类别未识别导致的假 blocker |
| `v88-categories` | 30 | `NEEDS_HUMAN` | 8 章首幕 6 条 warning |

### 4.2 v88 的 6 条 warning

1. Ch4 被自动标记 `requiresCharacterSim=true`，但 `actorDecisions` 为空。
2. Ch4 同一决策缺失，且 `costOrTrigger` 写“药铺后院”，与事件 `loc_town_road/山道` 场景不一致。
3. Ch4 叶青棠对 `rev_002_seal_resonance` 标记 `noticed`，但来源事件没有她观察到封印共鸣的表述。
4. Ch7 陆昭对苏晚晴的 `trust` 从 `cautious_trust→shop_entrusted`，绕过了 Ch6 已建立的 `trusted_ally`。
5. Ch8 `seal_anomaly` 从 `aware→suspected`，审计称“回落”。按规范阶段顺序这是**前进**，疑似审计误判；同时同章 reveal 标记 `interpreted`，与 `suspected` 的映射一致。
6. Ch8 叶青棠 `seal_anomaly` 从 `unknown→aware`，但 Ch4 揭示已把她标为 `noticed`，属跨轨不一致。

其中第 4 条的根因是 Ch5/Ch6 的 relationship Delta 漏写 `objectId`，导致同一条 `trust` 轨道被拆开，确定性链检查没有串起来；已补 `PLANNING_RELATIONSHIP_TARGET_MISSING` blocker。

### 4.3 调试回放

为节省完整开书时间，曾用 v88 数据库副本做“调试回放”：

- 脚本：`/tmp/replay-t07.mjs`（**不在仓库内**，临时调试用）。
- 做法：`sqlite3 .backup` 复制 DB → 把副本的 `stage` 设为 `DRY_RUNNING_OUTLINE`、`dryRunReport.attempts` 设为 0、移除 `semanticAudit` → 调 `resumeFromDryRun`。
- 注意：**这会重置预算，不是有效验收结果**，只能用来快速验证提示/归一化改动。

四次回放分别停在：

1. `costOrTrigger` 缺失、`timeFlowMode="linear"`、`presentation` 缺失。
2. `pacingRole="turn"/"revelation"`。
3. 整批缺 `irreversibility` 与 `costOrTrigger`。
4. 用户要求停止，未完成。

对应的归一化补丁已写入工作区，但尚未经过完整 30 章运行验证。

---

## 5. 结构性诊断（本轮最重要的结论）

当前失败不是单点 bug，而是**一条自由文本 JSON 调用同时承担了太多互相约束的结构**：

1. **一次生成 4~8 章完整嵌套 JSON**，包含事件、双轨揭示、知识/关系轨道、决策包、关键事件功能链、时间/舞台/节奏枚举。模型在输出压力下会整批漏字段或自造枚举；Schema 重试一次约 5~7 分钟。
2. **结构与语义串行消耗同一预算**。结构 blocker 清完后才进入语义审计；语义问题出现时，3 轮总预算往往已用完。
3. **修复是整章重生成，不是字段级 patch**。修 A 章的知识起点容易在 B 章引入新的不一致，轮次互相踩踏。
4. **归一化层越来越像“第二个规划器”**。字段别名、枚举别名、轨道身份继承、缺省 `irreversibility`、事件摘要兜底 `costOrTrigger`，能救活单次运行，但也会掩盖真实结构缺失。
5. **审计是自由文本判断**。类别、阶段顺序、证据引用都会漂移；已经加了别名和阶段顺序说明，但验收面仍不稳定。

结论：继续在当前架构上打补丁，边际收益会越来越低。需要用户在以下方向中决策（本文档不实现）：

- **A. 小步类型化生成**：事件、Delta、决策、揭示分别用小 Schema 生成，卡由代码组装；不让模型一次吐出整张卡。
- **B. 字段级 patch 修复**：模型只返回要改的字段和值，宿主结构化合并；禁止整章重写。
- **C. 结构/语义分层验收**：结构层零容忍、不允许归一化兜底；语义层允许 warning 预算与显式裁决，不再因 1~2 条 warning 直接判死整轮。

---

## 6. 代码与数据现场

### 6.1 新增文件

- `src/outline/planning-state.ts`
- `src/outline/choice-requirements.ts`
- `src/pipeline/outline-candidate-gate.ts`
- `src/domain/legacy-time.ts`
- `scripts/bench-t07-300ch-outline.mjs`（由旧脚本改造，git 中已跟踪）

### 6.2 主要修改文件

- `AGENTS.md`：新增“权威叙事语义零正则与规划提交前验收”“规划投影不是正文观察”两条铁律。
- `docs/02-memory-schema.md`
- `docs/04-module-boundaries.md`
- `docs/05-genesis-and-amendment.md`
- `docs/08-outline-and-genesis-v2.md`（第 12.11 节）
- `docs/11-v7-scale-parallelism-and-systemone-roadmap.md`
- `docs/12-benchmark-test-prompts.md`
- `src/agents/roles/evaluation-roles.ts`
- `src/agents/roles/genesis-roles.ts`
- `src/app/engine-host.ts`
- `src/context/memo-renderer.ts`
- `src/decision/provider.ts`
- `src/domain/evaluation.ts`
- `src/domain/host.ts`
- `src/domain/index.ts`
- `src/domain/memory.ts`
- `src/domain/pipeline.ts`
- `src/memory/active-index.ts`
- `src/memory/verifier.ts`
- `src/outline/complexity-triage.ts`
- `src/outline/cooldown-tracker.ts`
- `src/outline/dry-run-checker.ts`
- `src/outline/gate-context.ts`
- `src/outline/index.ts`
- `src/outline/outline-schemas.ts`
- `src/outline/reconciler.ts`
- `src/outline/registry.ts`
- `src/outline/slot-gate.ts`
- `src/outline/templates/index.ts`
- `src/outline/time-transition.ts`
- `src/pipeline/blueprint-machine.ts`
- `src/pipeline/chapter-machine.ts`
- `src/pipeline/director-brief-gate.ts`
- `src/quality/book-evaluator.ts`
- `src/storage/commit-coordinator.ts`
- `src/storage/sqlite-store.ts`

### 6.3 明确排除、不要提交的内容

- `.nove/`：所有压测数据目录、A/B 实验、临时脚本。体积大且是实验产物。
- `docs/16-style-renderer-finetuning-spec.md`：用户已有实验产物，本轮未纳入。
- `scripts/eval-style-renderer.mjs`、`scripts/fixtures/`：用户已有实验产物。
- `/tmp/replay-t07.mjs`：临时调试脚本，不在仓库。

### 6.4 重要代码完整性说明

本轮中途误覆盖过 `src/outline/planning-state.ts`，随后从 `dist/outline/planning-state.js` 的完整编译产物恢复。恢复后做了新旧实现对照：

- 使用 v86 的 8 张章卡分别跑旧 `dist` 与新实现；
- `tracks`、`revealTopics`、`violations` 的 JSON 完全一致；
- 之后才继续加入 `renderPlanningTrackLedger` 与关系 target blocker。

该文件是新增文件，git 中无历史版本可回滚；如需审计，请以当前工作区版本为准。

---

## 7. 复现与排查

### 7.1 构建

```bash
pnpm typecheck
pnpm build
node --check scripts/bench-t07-300ch-outline.mjs
git diff --check
```

### 7.2 30 章 smoke

```bash
node scripts/bench-t07-300ch-outline.mjs \
  --execute-chapters=30 \
  --run-name=<新名字> \
  --reset
```

输出目录：`.nove/bench-t07-300ch/smoke-30-<新名字>/`

### 7.3 跨卷 60 章（仅在 30 章 PASS 后）

```bash
node scripts/bench-t07-300ch-outline.mjs \
  --execute-chapters=60 \
  --run-name=<新名字> \
  --reset
```

输出目录：`.nove/bench-t07-300ch/smoke-60-<新名字>/`

### 7.4 完整 300 章（仅在 60 章 PASS 后）

```bash
node scripts/bench-t07-300ch-outline.mjs \
  --run-name=<新名字> \
  --reset
```

输出目录：`.nove/bench-t07-300ch/<新名字>/`

### 7.5 查看断点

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

查看语义问题：

```bash
sqlite3 -readonly .nove/bench-t07-300ch/<run-dir>/novel.sqlite \
"SELECT json_pretty(json_extract(record_json,'$.semanticAudit.issues'))
   FROM blueprint_runs ORDER BY created_at DESC LIMIT 1;"
```

### 7.6 仅重验当前候选（不消耗生成轮次）

如果确定只是引擎误报，可用：

```bash
node --input-type=module <<'NODE'
import { resolve } from 'node:path';
import { createNovelEngineHost, loadOrInitNoveConfig } from './dist/index.js';
const dir = resolve(process.cwd(), '.nove', 'bench-t07-300ch', '<run-dir>');
const { config } = loadOrInitNoveConfig({ projectRootDir: process.cwd() });
config.workspace.dataDir = dir;
config.workspace.sqlitePath = resolve(dir, 'novel.sqlite');
config.workspace.exportDir = resolve(dir, 'exports');
config.embedding.enabled = false;
const host = createNovelEngineHost({ config });
try {
  const run = await host.blueprint.revalidateCurrentCandidate('<RUN_ID>');
  console.log(JSON.stringify({ stage: run.stage, semantic: run.semanticAudit }, null, 2));
  if (run.stage !== 'COMMITTED') process.exitCode = 1;
} finally {
  host.store.db.close();
}
NODE
```

`revalidateCurrentCandidate` 会从原轮次重放，不会变成“第 4 轮空循环”，也不会绕过审计。

### 7.7 明确不要做的事

- 不要在 `NEEDS_HUMAN` 时重置 `attempts` 或无限 `retry_replan` 来伪装通过。
- 不要用 `/tmp/replay-t07.mjs` 的副本结果作为验收结论。
- 不要把 `.nove/` 数据提交到仓库。
- 不要在 T-07 严格模式下使用人工 override。

---

## 8. 已知风险与未验证项

1. **最新 Schema 归一化补丁未经完整 30 章验证**。包括关系 `objectId` blocker、审计阶段顺序提示、枚举别名与缺省值。
2. **审计仍可能误判**。Ch8 `aware→suspected` 被称“回落”就是一例；提示已补充阶段顺序，但未验证是否彻底消除。
3. **Crystallizer 可能多次重试**。v87 出现 3 次 crystallizer 调用（约 16 分钟），疑似输出接近模型上限导致截断；尚未处理。
4. **归一化层在变厚**。缺省 `irreversibility`、事件摘要兜底 `costOrTrigger` 等做法会降低 Schema 失败率，但也可能掩盖真实结构缺失；需要用户决定是否保留。
5. **`planning-state.ts` 是恢复文件**。虽然行为对照一致，但没有 git 历史，建议后续补充单元回放。
6. **T-07 报告断言尚未验证到 30 章 PASS**。投影隔离的断言在代码中存在，但最后一轮完整运行未通过首幕，未走到报告断言阶段。

---

## 9. 建议的下一步决策

请用户先在以下方向中选一个，再继续改代码：

### 方案 A：小步类型化生成（推荐优先评估）

- 把“事件 / Delta / 决策 / 揭示 / 章卡元数据”拆成独立的小 Schema 调用。
- 每次只生成少量结构，宿主按章组装、补 ID、做外键校验。
- 优点：单次输出小、契约容易满足；缺点：调用次数增加，需要新的编排层。

### 方案 B：字段级 patch 修复

- 修复只返回 `{ chapterNumber, path, value }` 之类的 patch，不重写整章。
- 宿主结构化合并后重新投影、重新审计。
- 优点：修复不会引入整章漂移；缺点：需要定义可 patch 的字段白名单与冲突规则。

### 方案 C：结构/语义分层验收

- 结构层：零容忍，不允许归一化兜底；缺字段直接失败，不消耗语义预算。
- 语义层：warning 预算 + 显式裁决（人工或 `SimulatedAuthorAgent`），不再因 1~2 条 warning 判死整轮。
- 优点：验收面清晰；缺点：需要重新定义“通过”的标准，可能与 T-07“绝对无错误”的目标冲突。

如果用户决定继续当前架构，建议至少先做三件事：

1. 为 Schema 失败保存最后一次原始 payload（便于定位模型到底漏了什么）。
2. 把 crystallizer 的大输出拆分或提高输出上限，消除 3 次重试。
3. 为“揭示人物轨 vs 知识 Delta”增加确定性一致性检查，减少审计误判。

---

## 10. 关键红线提醒

- T-07 严格模式不允许人工 override；不能用计数重置伪装通过。
- 纯规划压测只能写 projection，不得写正式 `chapters/chapter_runs/temporal_facts`。
- 不向写手提供 shell / 原生文件系统写工具。
- 记忆库单写者、单次 ACID 事务；未提交产物只能进 `run_id` 隔离的 staging。
- 语义正则不得推断题材、生死、揭示阶段、关系、动作类型或道具状态；只能处理 ID/路径/JSON/标点/引文/客观文本统计。
- `.nove/`、`docs/16`、`scripts/eval-style-renderer.mjs`、`scripts/fixtures/` 是实验产物，不随本次提交。
