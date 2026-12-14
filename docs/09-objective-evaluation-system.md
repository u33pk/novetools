# 09. 三层客观评测体系与多 Agent 审计校准规范（Objective Evaluation System）

> 对应核心代码：`src/quality/book-evaluator.ts`、`src/quality/style-metrics.ts`、`src/quality/lexicon.ts`、`src/agents/roles/chapter-roles.ts`（`runAuditor`）、`src/pipeline/chapter-machine.ts`。

## 1. 设计背景：根治 LLM 评审的“光环效应”与两极分化

在 v3 30 章言情实测中，人工审读给出 **5.8 / 10**，但传统主观打分的 3 路外部评审却给出了 **9.1（言情主编）/ 5.95（去 AI 味）/ 4.36（连续性考据）**，跨度高达 **4.74 分**。根因如下：
1. **正向光环效应**：当评审员只关注剧情节拍是否齐全时，看到“暗恋-合奏-误会-求婚”齐全便给出 9 分，忽略了定语堆砌用力过猛、跨 114 天撞钩和潜台词变辩论赛。
2. **负向光环效应**：当考据审校抓到元话术泄露或道具来历冲突时，直接把所有维度都压到 3~4 分。
3. **流水线内审校枚举逃逸**：`Auditor` 输出非标 `severity: "high"` 时，若状态机仅识别 `blocker | major`，会导致明确判为 `MINOR_REVISION` 的元话术泄露被静默放行入库。

为此，系统建立**《确定性底座（40%）+ 证据锚定扣分制（60%）+ 木桶封顶律》**三层客观评估体系，统一覆盖流水线内单章 `Auditor` 与全书级多 Agent 盲评。

---

## 2. 第一层：纯代码确定性硬指标底座（占比 40%，禁止 LLM 改分）

由 `evaluateBookDeterministicMetrics(store)` 纯代码扫描全书已提交章节与大纲章卡，从 **10.0 分**起按客观测量项线性扣分：

| 检测维度 | 纯代码测量方式 | 健康基准线 | 扣分公式与单项上限 |
| :--- | :--- | :--- | :--- |
| **元话术泄露（Blocker）** | `detectMetaLeaks` 正则匹配“本卷终/全书完/任务完成/请继续指引/（注：正文…” | `0` 章 | 每章 `-0.9`，上限 `-1.5` |
| **跨章大跳步撞钩** | 非平行视角 `dayGap >= 7`，且前章以未收口即时动作收尾、下章直接跨月或开篇继续承接前晚动作 | `0` 处 | 每处 `-0.55`，上限 `-1.6` |
| **日历与天数断层** | 相邻章 `dayGap <= 5` 但 `calendarHint` 月份跨越 `2~10` 个月 | `0` 处 | 每处 `-0.5`，上限 `-1.0` |
| **多重定语堆砌（用力过猛）** | 叙述层单分句连用 `>=2` 个 `的` 修饰链 + 超长前置定语（>=14字）千字密度 | `<= 1.5 / 千字` | `(均值 - 1.5) * 0.55`，上限 `-1.5` |
| **程度副词与动作过载** | `极为/格外/无比/近乎` 千字密度 + 非高潮章 `骤然/猝然/猛地/死死/重重/狠狠` 密度 | 副词 `<= 1.6`，动作 `<= 3.2` | 超标加权，上限 `-1.2` |
| **对白占比偏低** | 全书引号内字符占比均值（`avgDialogueRatio`） | `>= 26%` | `((0.26 - 均值) / 0.1) * 0.7`，上限 `-1.0` |
| **字数超标注水** | 超过 `targetWordRange[1] * 1.2` 的章节比例 | `<= 15%` | `(超标比 - 0.15) * 1.1`，上限 `-0.8` |
| **开篇/收尾同质化** | 拟声词开篇比例与“窗外暮色/夜风+感悟总结”收尾比例 | 各自 `<= 30%` | 超标线性扣分，上限 `-1.0` |
| **野生道具跨章霸屏** | 重叠 3~4 字 n-gram 跨章高频出现率（排除角色名、阵营名与地名） | 最高频词 `< 45%` 章 | 每项高频词 `-0.25`，上限 `-0.8` |
| **装饰性工程数字过载** | `avgDecorativeNumberPer1k`（几何倾角、拆帧小数秒、尺丈寸分） | `<= 0.6 / 千字` | `(均值 - 0.6) * 0.5`，上限 `-0.7` |
| **显式解说腔段落偏多** | `totalExpositionDumps`（密集堆砌显式因果说教连接词） | `<= 35%` 章数 | 超标每段 `-0.08`，上限 `-0.6` |
| **AI 舒适区四件套回归** | `avgComfortZoneHitsPer1k`（变体生理套话骨架、否定排比、廉价机械明喻、单句大片腔/三词并列） | `<= 1.2 / 千字` | `(均值 - 1.2) * 0.45`，上限 `-1.4` |
| **连续高强度章节缺乏余波** | `maxConsecutiveHighIntensity`（全书最长连续 `intensity >= 4` 无 `aftermath/breather` 连击） | `<= 4` 章 | 超 4 章每多 1 章 `-0.2`，上限 `-0.6` |
| **已确认真相疑似重播** | `confirmedRevealReplayHits`（已 `confirmed`/`paid_off` 伏笔后续再被退回重审/复盘） | `< 2` 处 | 每处 `-0.25`，上限 `-0.8` |

> 此外，Layer 1 还输出以下观测诊断指标供人工与 Layer 2 参考：`aftershockCoverage`（重大冲击事件 2 章内余波消化率与平均滞后）、`costlyChoiceChapterCount`、`characterChoiceSimChapterCount`、`genderPronounDriftWarnings`（显式性别角色代词漂移告警）。

---

## 3. 第二层：证据锚定扣分制 Rubric（占比 60%，基准分 7.0）

由 `buildCalibratedAuditRubricPrompt` 生成统一评审协议，再由 `combineObjectiveBookScore` 汇总计分，将 LLM 评审员从“主观给分员”改造为**“缺陷与亮点取证官”**：

1. **统一基准起算点**：所有语义与文学维度从 **`7.0 分`**（合格线，而非 10 分）起算。
2. **无原文证据不计分**：任何加分或扣分条目必须包含合法的 `chapterNumber >= 1` 与长度 `>= 4` 的原文逐字引用 `quote`，缺失证据的条目在 `combineObjectiveBookScore` 中自动丢弃。
3. **标准档位（不与 Layer 1 机械项重复扣分）**：
   - 多重定语语义冲突 / 明显用力过猛实例：`-0.3`
   - 潜台词变辩论赛 / 角色用排比分析腔替作者说教：`-0.5`
   - 世界观媒介严重失真（如 VR 玩家演成肉身真死的古装死士，或全员变成同质化拆帧机器人）：`-0.6`
   - 同一真相/伪证反复公审重播（已确认底牌换批人重新科普验证）：`-0.8`
   - 前后硬设定矛盾（道具来历互斥、角色死后复活、性别/门派漂移、时间单位错乱、同卷重复大场面、技能/物品与配置冲突）：`-1.0`
   - 跨章悬念蒸发 / 剧情因果断裂 / 大跳步撞钩：`-1.5`
   - 极具留白张力 / 生动对白 / 真实媒介烟火感 / 有真实代价的人物弧光抉择：`+0.2`（**单章正向加分硬封顶 `+0.2`**，防止光环刷分）
4. **防长篇线性崩盘与防重复扣分**：单维度（`prose | emotion | continuity | consistency | pacing`）在全书范围内的负向累计扣分硬封顶 **`-1.5`**，避免 30 章或 100 章长篇因逐章累扣导致分数无意义归零。

---

## 4. 第三层：木桶封顶律（Hard Ceiling Caps）

最终得分计算公式：
```text
blendedUncapped = Layer1_deterministicBaseScore * 0.4 + Layer2_rubricScore * 0.6
finalScore      = min(blendedUncapped, hardCeilingCap)
```

触发以下任一硬缺陷即生效对应木桶封顶：
- **存在任意元话术泄露（`metaLeakChapters.length > 0`）** → 全书总分硬封顶 **`<= 6.0`**；
- **存在跨章跳步撞钩断层（`timeJumpHookCollisions.length > 0`，含 `dayGap >= 1` 跨夜未收口破门险境被吞）** → 全书总分硬封顶 **`<= 6.0`**；
- **全书多重定语均值 `> 3.2/千字` 或程度副词均值 `> 3.0/千字`** → 硬封顶 **`<= 6.2`**；
- **全书 AI 舒适区四件套均值 `> 3.0/千字`** → 硬封顶 **`<= 6.5`**；
- **全书“窗外暮色/夜风+总结”模板收尾占比 `> 50%`** → 硬封顶 **`<= 6.2`**；
- **Layer 2.5 跨席位硬伤木桶封顶**：内置异构测评团中若 `logic_continuity` 检出实锤 Blocker（物种/阵营穿帮、死人/已毁道具复活、时间线硬崩）则总分硬封顶 **`<= 6.8`**（≥2 处严重 Blocker 封顶 **`<= 6.5`**）；若 `ai_forensic` 实锤全书 AI 文案泛滥（席位分 `< 6.0`）则总分硬封顶 **`<= 6.7`**。

---

## 5. 流水线内 `Auditor` 零逃逸防线与回测校准基线

1. **流水线内闭环（`src/agents/roles/chapter-roles.ts` + `src/pipeline/chapter-machine.ts`）**：
   - `runAuditor` 强制归一化 `severity`（`critical/high/severe/error -> blocker`、`medium/moderate/warn -> major`、`low/info -> minor`），并执行**双向 Rule 6 裁决**（存在任意 `blocker/major` 或 `auditScore < 6.5` 严禁为 `PASS`，若 `verdict !== "PASS"` 但 `violations` 为空则自动补齐默认违规项；反之 `0 blocker + 0 major + auditScore >= 6.5` 归一为 `PASS`，避免纯 minor 误卡关）；同时在 `participatingEntitiesSummary` 中显式注入每位出场角色的 **`[物种/形态 · 所属阵营拓扑 · briefCard · 当前核心状态]` 铁表**，杜绝跨物种/跨阵营写串。
   - `ChapterStateMachine` 仅在 `verdict === "PASS" && !hasActionableHardViolations` 时放行至 `EXTRACTING_DELTA`；任何非 `PASS` 按 `repairScope` 进入局部 `REVISING`、结构重规划或 `NEEDS_HUMAN`，不得把 minor-only 升级为整章重排。
   - `COMMITTING` 入库前执行终极 `detectMetaLeaks` 纯代码检查，杜绝任何元话术写入 `chapters` 正式表。
2. **历史人工基线回测校准**：
   - **v3 30 章言情基线（`book-1795677043956-5cd58b`）**：人工体感 **5.8 / 10**；自动回测 Layer 1 底座分 **5.68 / 10**、木桶封顶 **6.0 / 10**，彻底消除了旧评测 9.1 vs 4.36 的失真极化。
   - **v6 30 章 12 小时帮派副本基线（`book-1795849358789-5aa17d`，三轨 P0~P2 + `jev-1.14`）**：20 年老网文读者人工盲读评分 **6.0 / 10**；三层客观系统合议总分 **5.98 / 10**（Layer 1 底座 `8.25` × 40% + 三路全书通读盲审均值 `4.47` × 60%，无硬封顶，误差仅 `0.02` 分），精准定位出中段 Ch.16~24 反派抢演提前写死复活与 Ch.5→9 断龙石隔绝蒸发两大工程硬伤。
   - **T-03 30 章星际峰会基线（`book-1795967735351-39b636`，`dialectic_arena_v1`）**：真人盲读评分 **6.5 ~ 6.7 / 10**（肯定“星际法案是厕纸却人人都得用它遮羞”的制度反讽），但同族模型盲审因科幻舒适区光环虚高至 `7.86 / 10`（差值 `+1.2` 分）。由此确立内置异构测评团与反舒适区法医席位改造。

---

## 6. 引擎内置异构盲审测评流水线（`EvaluationStateMachine` & `host.evaluation`）

为彻底破除“同族大模型自产自审”的审美偏置与舒适区光环，并消除在外部会话手动拉起评审的人工割裂，全书多路盲审测评正式内置为引擎的一等流水线：

### 6.1 异构模型配置（`.nove/config.json` -> `evaluation`）
- `evaluation.enabled`：是否启用内置测评；
- `evaluation.autoRunAfterBatch`：是否在批量写完指定章数（如 30 章压测）后自动串联触发全书测评；
- `evaluation.chunkSizeChapters`：Map 阶段每批次通读章数（默认 `10`，覆盖全书 100% 章节，严禁抽查）；
- `evaluation.judges[]`：可为每个盲审席位独立配置 `id / name / focus / provider / modelId / thinkingLevel / temperature / samplingParams / maxTokens / weight / enabled`。若未单独填写 `provider` 或 `modelId`，自动优雅回退至默认 `auditor` 模型配置。

### 6.2 三大代码级盲审正交席位（`src/agents/roles/evaluation-roles.ts`）
所有席位通过代码级隔离，**只接收书名、题材标签与全书纯文本章节**，绝不注入大纲、`TruthBible` 或记忆库，保证 100% 读者盲读视角：
1. **`ai_forensic`（去滤镜 AI 文案法医）**：剥离“科幻/武侠/悬疑宏大感”滤镜，专查变体生理套话、否定排比、廉价机械明喻、单句大片腔/三词并列、角色感官癖好跨章机械打卡与说教腔。
2. **`logic_continuity`（硬核连续性与设定考据官）**：专查角色物种/形态/阵营/性别穿帮、已死人物或已毁道具复活、跨章/跨夜跳步吞悬念、物理阻隔瞬移与同一真相反复公审重播。
3. **`veteran_reader`（20 年毒舌老书虫总编）**：以严苛网文老读者视角评估追读欲、人物活人感与真实代价、情绪起伏呼吸感、节奏张弛及制度/人性洞察（亮点有原文证据单章封顶 `+0.2`）。

### 6.3 Map-Reduce 全书通读与持久化闭环
1. **Layer 1（纯代码底座）**：调用 `evaluateBookDeterministicMetrics(store)` 计算全书确定性硬指标与机械封顶。
2. **Layer 2（并行异构 Map-Reduce 盲审）**：各启用席位并行启动；每个席位按 `chunkSizeChapters` 将全书切分为连续批次，逐批产出带 `[chapterNumber, quote, severity, dimension, delta, reason]` 的结构化取证包（Map），再将所有批次证据与 Layer 1 客观摘要合并送入终裁聚合（Reduce），产出该席位去重后的 `EvidenceAdjustmentItem[]`、亮点摘要、硬伤清单与客观 Rubric 分。
3. **Layer 2.5（跨席位木桶封顶校准）**：综合 `Layer 1 (40%) + 加权异构 Layer 2 (60%)`，并叠加 Layer 1 机械封顶与 Layer 2 实锤 Blocker 跨席位封顶，输出最终校准分与可读报告。
4. **持久化与门面暴露**：结果写入 SQLite `evaluation_runs` 表，并自动导出 `exports/evaluation-report.json` 与 `exports/evaluation-report.md`；通过 `NovelEngineHost.evaluation`（`runBookEvaluation / getEvaluationRun / listEvaluationRuns / getLatestEvaluationRun`）及 GUI/CLI RPC 统一调用。

---

## 7. 百章 / 千章级演进：金字塔分层增量测评与跨幕自纠偏闭环（Phase 1 已实施 · Phase 2 规划中）

> **状态**：**Phase 1（增量幕评 `runArcEvaluation` + `NextArcSteeringPatch` 向前纠偏 + `CanonicalDetailLocks` 物理钉子表 + A 级 `ArcSurgicalRepair` ACID 外科修复 + B 级 `pendingDiegeticBridges` 桥接 + 质量心电图 `QualityEcg` + 累计《套路指纹账本》）已编码实施并接入幕末自动闭环**（对应核心代码：`src/domain/evaluation.ts`、`src/storage/sqlite-store.ts`、`src/agents/roles/evaluation-roles.ts`、`src/agents/roles/chapter-roles.ts`、`src/pipeline/evaluation-machine.ts`、`src/context/compiler.ts`、`src/context/memo-renderer.ts`、`src/pipeline/chapter-machine.ts`、`src/gui/rpc-router.ts`）；**Phase 2（`EntityLifelineSlice` 纵向生命线切片审计、`EditorInspectionPack` 10 分钟主编巡检包与 B 级自动触发 `amendment`）规划中待后续推进**。

### 7.1 为什么 30 章全书通读方案在 100 章 / 1000 章会撞墙
第 6 节的 Map-Reduce 全书盲审在 30 章规模下表现精准，但在 100 章（~30 万字）乃至 1000 章（~300 万字）场景下存在三类结构性瓶颈：
1. **耗时与成本线性爆炸**：每增写一幕就重读全书呈 $O(N^2)$ 增长，100 章全书通读耗时达 35~40 分钟，1000 章达数小时。
2. **跨批接力备忘发生“传话腐烂”**：`runningFactsCarryover` 串行传递超过 10~15 批后，早期卷的设定与已毁道具必然被截断挤压，重演“摘要的摘要”失真。
3. **均分掩盖局部崩盘与人类验收过载**：全书单一均分会稀释某 15 章的局部写崩；且真人主编不可能逐章通读 30 万 ~ 300 万字来验收成色。

为此，测评体系向与记忆架构同构的**四层金字塔增量模型（Rolling Pyramid Evaluation）**演进：

### 7.2 第一层：增量幕评（Arc Eval）+ 卷级合议（Volume Eval）
- **增量幕评（与 `Dreaming` 同频，每幕 10~12 章触发一次）**：
  - 3 个异构盲审席位**仅通读本幕新写的 10~12 章**（单次恒定 1 个 Chunk，耗时恒定 $O(1)$ 约 2~3 分钟，永不重读旧章）。
  - 产出 `ArcEvaluationRecord`（挂钩 `arc_id` 与 `chapterRange`），写入 SQLite 并更新全书**质量心电图（Quality ECG）**折线（Layer 1 / AI 法医 / 考据 / 老书虫四条分幕曲线）。
  - **早发现早止损**：任意一幕跌破阈值（如单幕校准分 `< 6.0` 或出现未解决 Blocker），自动触发警报或建议进入 `blueprint.startRun(mode: "amendment")` 变轨止损，不等到写完百章才发现早已跑偏。
- **卷级合议（每卷 30~50 章结束触发，不重读正文）**：
  - Reduce 席位仅消费本卷 3~5 份《增量幕评证据包》+ `VolumeSummaryRecord`，输出整卷宏观走势诊断与卷级总分。

### 7.3 第二层：横向局部通读 × 纵向实体/伏笔生命线切片审计（`Lifeline Audit`）
将长程考据从“让 LLM 从头读 300 万字”解耦为“横向 + 纵向”双维度协同：
1. **横向（每幕 10 章盲审）**：负责局部连贯性、破门悬念承接、当幕文风 AI 味与情绪节奏起伏。
2. **纵向（跨百章/千章生命线切片审计，卷末或每 3 幕触发）**：
   - **纯代码全量不变量扫描（秒级覆盖 1000 章）**：全库核查死人复现、已毁道具复现、时间线倒流/跳步、战力天花板曲线与全书高频词分布，零模型成本。
   - **单实体 / 单伏笔纵向生命线切片（`EntityLifelineSlice`）**：利用既有 FTS5、`temporal_facts` 与 `foreshadowing_ledger`，对核心角色、关键道具与超期未回收伏笔抽取其在全书（1..N 章）出现过的 **8~12 处原文前后各 150 字**，拼装成 ~2000 字的《单对象生命线档案》送交 `logic_continuity` 席位做 10 秒精准交叉考据。无需重读百万字，即可抓出跨 400 章的物种穿帮、道具复活、人物动机断裂与伏笔蒸发。
3. **跨幕《套路指纹账本（Trope & Cliche Fingerprint Ledger）》**：
   - 每幕增量盲审结束后，由 `ai_forensic` 与 `veteran_reader` 将实锤高频感官打卡、明喻家族与同构剧情公式（如 `主角装弱掏条款反杀: +3`、`反派放狠话吃瘪: +4`、`砂纸磨铁板明喻: +2`）增量累加写入轻量账本（限长 `< 500` 字）。
   - 下一幕盲审仅携带该累计指纹账本，即可跨百章精准识别长程审美疲劳。

### 7.4 第三层：面向人类主编的「10 分钟巡检包（`EditorInspectionPack`）」
为解决百章/千章无法逐章人工审读的问题，每次卷末或按需生成一份面向人类的结构化巡检产物（导出 `exports/editor-inspection-pack.md` 及 JSON，供未来 GUI【质量巡检台】直接渲染）：
1. **质量心电图（1 分钟）**：按幕展示四条得分折线、红灯幕标红与主要扣分归因。
2. **6 个自动抽取的靶向正文切片（6 分钟）**：
   - **最差 2 处红灯切片**：三席位实锤 Blocker 或 AI 味最高的原文段，验证问题真实性与严重度；
   - **最好 2 处高光切片**：`veteran_reader` 标出的 Merit 原文段，检验作品情感与脑洞上限；
   - **随机盲抽 2 章的“前 500 字 + 尾 300 字”**：防高光段掩盖平庸，用真人直觉检验普通日常过渡章的可读性与追读欲。
3. **里程碑对账单（3 分钟）**：汇总《核心人物弧光变迁表》《超期未回收/疑似蒸发伏笔清单》《铁律与绝对红线遵从体检》。

### 7.5 第四层：盲审反哺写作双闭环（Feed-Forward 向前纠偏 + Backward Surgical Repair 向后分级修复）

将增量幕评从“事后打分器”升级为**“边写边纠偏的异构外脑”**，通过向前预防与向后外科修复双闭环消除 T-03 / T-04 中暴露的跨章口癖泛滥与细粒度物理穿帮。

#### 工程安全底线（严禁好心办坏事）
- **严禁推翻整章重写**：整章重写会引入新口癖并破坏已落库的 `StateDelta` 因果链；
- **严禁污染 `Constitution` 铁律层**：动态纠偏令只作用于幕级上下文与扫描冷却池；
- **单写者 ACID 事务铁律**：任何向后正文修正必须在单个 SQLite 事务内同步更新 `chapters.content`、`word_count`、`content_hash` 并经 `export_outbox` 原子投影，绝不允许正文与记忆库割裂。

#### 闭环 A：向前纠偏（`NextArcSteeringPatch` + `CanonicalDetailLocks`）
每幕增量盲审完成并经宿主机原文验真后，自动蒸馏出一份结构化 **`NextArcSteeringPatch`**（落盘持久化，自动注入下一幕的 `OutlineDryRunner`、`Director`、`Writer` 与 `StyleScanner`）：

```ts
export interface CanonicalDetailLock {
  lockId: string;
  subjectName: string; // 实体/角色/地点/关键规则名
  category: "body_side" | "location_floor" | "numeric_rule" | "physiological" | "prop_state";
  detailFact: string;  // e.g. "赵铁柱机械臂在右手；哑巴不可开口说话" / "SOC位于天穹大厦32层" / "苏茜死人开关时限72小时"
  sourceChapter: number;
  updatedAt: number;
}

export interface NextArcSteeringPatch {
  patchId: string;
  sourceEvaluationRunId: string;
  generatedAfterChapter: number;
  targetArcRange?: [number, number];
  /** 来自 ai_forensic：本幕实锤泛滥的本书原创口癖/感官打卡短词根（自动过 protectedEntityNames 免疫保护） */
  extraCooledPhrases: string[];
  /** 来自 veteran_reader：本幕实锤重复的同构剧情/劝降/救场套路，下一幕强制换招或升级反派策略 */
  bannedFormulaLoops: string[];
  /** 来自 veteran_reader & Lifeline Audit：沉睡过久或未兑现支线/伏笔唤醒提醒 */
  staleThreadReminders: string[];
  /** 来自 logic_continuity：本幕新确立的细粒度不可变物理事实钉子，永久并入书级 detailLocks 置顶提示 Writer 与 Auditor */
  newDetailLocks: CanonicalDetailLock[];
}
```

- **精准打击效果**：
  - `extraCooledPhrases` 直接并入下一幕 `StyleScanner.cooledMotifs` 与 `authorSceneMemo`，写完第 1 幕即刻按停“一度电四毛二 / 头也不抬 / 嚼胃药 / 五星好评”等本书原创高频打卡词；
  - `bannedFormulaLoops` 与 `staleThreadReminders` 喂给下一幕 `OutlineDryRunner` 与 `Director`，阻止“连续 4 章门外劝降”与配角支线挂空；
  - `canonicalDetailLocks` 持久写入书级物理钉子表并置顶注入后续所有章节的 `Writer` 与 `Auditor`，根治跨 20 章机械臂左右横跳、伤位左右写反、楼层/规则时限互斥。

#### 闭环 B：向后分级外科修复（`ArcSurgicalRepair`）
对刚写完的本幕内已落盘硬伤，按是否改变剧情因果链自动划分为 **A 级 / B 级**，绝不“一刀切”：

1. **A 级：局部字面 / 物理细节硬伤（不改变剧情走向与 `StateDelta`）**
   - **适用范围**：肢体/伤位左右写反（机械右臂错写左臂）、楼层/票数/倒计时数字互斥（32 层错写地下 3 层、28 席算成 29 票）、三章逐字复制的同一句口头禅台词、已毁道具误写。
   - **执行机制（`ArcSurgicalRepair`）**：
     - 由宿主机提取对应章节正文 + 盲审验真 `quote` + `CanonicalDetailLock`，调度隔离的 `StyleEditor` 仅输出局部最小替换补丁（禁止改写其余剧情与对白）；
     - 严格经 `applySafeStyleReplacements` 安全替换阀校验（保护人名与标点边界，单幕最多修复 `<= 8` 处防过度改动）；
     - 在单个 ACID 事务内原子更新 `chapters.content`、`content_hash` 并入队 `export_outbox`，同时把每处 diff 记入 `evaluation_runs.repairLog` 可追溯。
2. **B 级：结构性因果硬伤（涉及时间线断裂、跨章吞悬念、重复大型高潮）**
   - **适用范围**：前章末生死破门/无人机压顶悬念被下章跳过、一张“明早高铁票”顺延 26 天、同一围困战写出两次破门高潮。
   - **执行机制（绝不做硬字面替换）**：自动生成结构化 `StructuralRepairTicket`：
     - 若属**本幕末章悬念未收口** → 自动写入 `pendingDiegeticBridges`，强制下一幕第 1 章开篇正面交代脱险经过或合理时间圆谎（并由 `Verifier` 强校验）；
     - 若属**本幕内部严重时间线/剧情矛盾** → 生成可一键触发的 `blueprint_runs(mode: "amendment")` 整改提案（交互模式交人类拍板，无人值守模式按策略选择自动 `diegetic_bridge` 补桥或由 `SimulatedAuthorAgent` 裁决 `controlled_rewind` 定向重拍受损 1~2 章）。

### 7.6 百章长程自治理完整闭环与建议落地分期

```text
写完 1 幕 (8~12 章)
   │
   ▼
[Dreaming 记忆蒸馏] ──► 压缩 Wiki / 老化退场 / 产幕级梗概
   │
   ▼
[三家异构外脑 · 增量幕评] (2~3 分钟，仅读本幕 + 纵向实体切片 + 累计套路指纹)
   ├── 1. 写入质量心电图 (Quality ECG) & 更新套路指纹账本
   ├── 2. 向后修复 A 级硬伤 ──► ArcSurgicalRepair 安全局部擦净 (ACID + Outbox)
   ├── 3. 向后处置 B 级硬伤 ──► 挂强制过渡桥 pendingDiegeticBridges 或触发 amendment
   └── 4. 向前蒸馏 NextArcSteeringPatch + CanonicalDetailLocks ──► 注入下一幕规划与扫描
   │
   ▼
带着“已擦净硬伤 + 已冷却口癖 + 已钉死物理锁”的状态写下一幕 ……
   │
   ▼ (卷末 30~50 章)
[卷级合议 + 纵向实体/伏笔生命线切片审计] ──► 导出《10 分钟人类主编巡检包》
```

- **实施分期与当前状态**：
  - **Phase 1（已实施 ✅）**：落地 `ArcEvaluation` 增量幕评（`host.evaluation.runArcEvaluation` 与 `runBatchChapters` 幕末 Dreaming 后自动串联）、`NextArcSteeringPatch`（自动注入 `OutlineDryRunner`、`Director`、`Writer`、`StyleScanner`）、`CanonicalDetailLocks` 书级细粒度物理钉子（置顶注入 `Director / Writer / Auditor`）、累计《套路指纹账本》、全书《质量心电图（Quality ECG）》、A 级 `ArcSurgicalRepair`（隔离 `StyleEditor` + `applySafeStyleReplacements` + 单点 ACID `applySurgicalChapterPatchInTx` + `export_outbox`）与 B 级幕末悬念自动写入 `pendingDiegeticBridges`；
  - **Phase 2（规划中 ⏳）**：落地 `EntityLifelineSlice` 纵向生命线切片审计、`EditorInspectionPack`（10 分钟主编巡检包）与 B 级内部因果硬伤自动桥接 `blueprint_runs(mode: "amendment")`。

---

## 8. T-04 v2 反哺回退整改：事实分层、非重叠幕评与叙事欠账闭环（代码已实施 · Ch.28 已恢复提交，完整六章验收仍未通过）

T-04 v2（`book-1796035052709-f1dbc3`）全书校准分 **6.28**，低于 v1 的 **6.40**。复盘确认：机制虽然跑通，但原始口癖冷却、自由外科润色与事实锁污染共同造成了“换皮”和“补丁味”。本轮整改取代第 7.5 节中“原始短语直接注入 Writer”和“仅更新正文 hash 即完成外科修复”的旧实现。

### 8.1 幕评区间与事实锁硬约束

1. **Dreaming 回看窗口不再等于 Arc Eval 区间**：自动增量幕评从“最近一次已完成增量幕评结束章 + 1”开始，仅覆盖新章；空区间跳过，人工显式复评保留独立入口。
2. **`CanonicalDetailLock` 必须带 `evidenceQuote` 并由宿主机验真**：只保存客观物理事实，禁止“复读/台词扁平/明喻泛滥/应修改”等评论或编辑指令入库；同主体事实冲突通过有效期与 supersession 关闭旧窗口，不再用 `；` 无限拼接。
3. **按当前场景披露锁**：Writer / Director / Auditor 仅接收与出场实体和本分镜相关的事实锁，不整表倾倒。

### 8.2 补丁安全与 Canon 一致性

- `applySafeStyleReplacements` 新增同句实体叠写、主语重复、标点粘连、解释性扩写、换皮词族检查；角色姓名保护与阵营/地点限定语分离。
- L1 客观补丁与 L2 单场景修复在写入前必须重新跑风格/语义检查、`Extractor + Verifier`，通过 `CanonCommitCoordinator.commitChapterRun` 原子同步正文、记忆与 `export_outbox`。验证失败整组放弃，不再只更新 `chapters.content + content_hash`。

### 8.3 `NarrativeObligation` 生命周期

`staleThreadReminders` 升级为：

```text
open → scheduled → addressed → resolved | intentionally_abandoned
```

- 滚动 `OutlineDryRunner` 必须在章卡 `obligationIds` 中安排正面兑现，或给出剧情内放弃理由；
- 单章 Director 通过 `addressedObligationIds` 登记实际落实，提交后进入 `addressed`；
- 增量幕评只能依据正文逐字证据将其结项为 `resolved` 或 `intentionally_abandoned`，否则保持开放；
- 禁止用路人的一句二手转述蒸发核心人物情感欠账，禁止欠账无限滚动为提醒。

### 8.4 验收门禁

先对 Ch.1 / 8 / 14 / 22 / 28 / 30 做同底座六章 A/B：零补丁句法事故、零新增 Canon 矛盾、零评论事实锁、零重复幕评区间，至少 4/6 组真人盲读偏好新版且高光章不退化后，才允许重跑同题 30 章。

### 8.5 Ch.28 返工失控复盘与硬停止（代码已实施，真实 A/B 待重跑）

首轮 OpenCode Go 六章 A/B 在 Ch.28 主动停止，不计为验收通过。故障记录出现 9 次 Director 规划、15 次 `REVISING` 和 2 次人工闸门：测试脚本每次自动 `retry_replan`，而旧实现同时清零 `revisionCount / replanCount` 并删除当前草稿，导致“局部预算”被反复重开。前一版 3023 字且仅剩 minor 的候选被丢弃后，后续出现 1358 字、核心燎伤动作链缺环的退化学稿。

现实施以下硬约束：

1. `revisionCount / replanCount` 全章累计，重排、人工闸门、人工稿均不得清零；预算耗尽的 `retry_replan` 必须在调用模型前失败。
2. `candidateHistory` 保存每次审校候选，进入人工闸门恢复最佳版本；同一正文的 Verifier 失败必须覆盖旧 PASS，防止陈旧评价复活。
3. `repairScope` 显式分级；大幅缺字和结构缺环直接重排，minor-only 禁止自动整章重排。
4. A/B 脚本遇 `NEEDS_HUMAN` 直接终止该章，不再模拟人工无限授权。

无 API 回归已验证：3023 字近通过稿优先于 1358 字退化学稿、1358/2600 严重缺字直接走结构路径、minor-only 在预算内停在人工闸门、预算耗尽重试零模型调用。

随后真实 Ch.28 独立副本冒烟在约 22 分钟后按预期 `NEEDS_HUMAN`：共 3 次 Director 规划、2 次结构重排、0 次局部修订，未再发生计数重置或闸门后继续生成；系统从 3 个候选中恢复 2077 字、2 major + 1 minor 的较优版本，未提交新 Canon。这证明**有界停止与候选恢复已在真实链路生效**，但该章文学质量仍未通过，六章验收依旧待重跑。
