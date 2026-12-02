# 14. 高风险章双 Director：主导演 + 挑战者

状态：**机制与离线回归已实施；六章 A/B 已完成；未获推广证据，默认关闭。**

## 1. 定位

普通章节继续使用单 GLM Director。双 Director 不是千章默认配置，也不是两个模型互相投票后取平均分，而是高风险章的补盲机制：

- 主 Director 与挑战者使用相同 `DirectorInput / Canon` 快照和独立上下文；
- 两份完整 `ChapterBrief` 分别通过门禁和有限修复，互不可见；
- 独立 reviewer 只报告可验真的缺陷，不打分、不推荐胜者；
- 选择器确定性决定保留、替换、有限修复或停止；
- Writer 只看到最终胜出的一份 brief，绝不同时读取两份方案。

## 2. 风险触发与默认关闭

`NoveConfig.directorChallenge.enabled` 默认是 `false`。启用后，以下任一条件命中才在规划开始时创建双候选：

- 至少两笔到期余波；
- 至少两个不可逆 Delta；
- 平行 POV、多线/物理阻隔并行；
- 半揭示线索与复杂信息差；
- 关键高潮或人物退场。

主 Director 已有一次定向修复仍失败，或当前报告需要结构重排时，也可从已有主候选升级到双候选。风险由宿主结构化输入计算，不由 Director 自评。

启用必须提供：

- `challenger`：挑战者模型配置；
- `reviewer`：不复用主 Director 或挑战者模型的独立复核配置；
- 可选 `candidateTimeoutMs`（默认 20 分钟/次编排调用）；
- 可选 `maxModelCalls`（默认 10，包含 Director 与 reviewer 的编排层调用）。

## 3. 状态机

```text
普通章：
PLANNING_BEAT → VALIDATING_BRIEF → COMPILING_CONTEXT → DRAFTING

高风险章：
PLANNING_BEAT
  ├─ 主 Director ───────┐
  └─ 挑战者 Director ───┤  并行、独立、互不可见
                        ▼
               VALIDATING_BRIEF
               （各自门禁与有限修复）
                        ▼
                SELECTING_BRIEF
               （独立复核 + 确定性择优）
                        ▼
               COMPILING_CONTEXT
                        ▼
                    DRAFTING
```

`SELECTING_BRIEF` 保存检查点并支持暂停/恢复。主候选失败后升级挑战时，同样进入独立验收，不得把挑战者当作绕过预算的新 ChapterRun。

## 4. 候选与恢复契约

`DirectorChallengeRunRecord` 保存：

- `inputHash`：DirectorInput、章卡和门禁事实快照的 hash；
- `risk`：触发原因与结构化计数；
- `candidates`：主/挑战者独立记录；
- `selection / selectionRepairCount / status`。

每份 `DirectorCandidateRecord` 保存：

- `candidateId / role / provider / modelId` 以及冻结的模型/思考/采样配置；
- `brief / gateReport / reviewReport / briefCandidateHistory`；
- `briefRepairCount / replanCount / modelCalls`；
- Director 与 reviewer 各自的调用次数、耗时和 token；
- 错误、复核不可用状态和被丢弃的未验真断言。

恢复原则：

1. 输入 hash 改变时禁止混用旧候选；蓝图变更仍走原有作废互锁。
2. 已通过候选不得重新生成，只重试失败候选；硬中断留下的 `pending / repairing` 也视为未完成请求，必须使用保存的 `pendingRequest.fresh / feedback` 精确恢复，不得跳过或改成另一种规划方式。重试产生 `generated / gate_failed` 后必须先回退到 `VALIDATING_BRIEF`，不得直接进入 `SELECTING_BRIEF`。
3. Director 与 reviewer 的调用分别计数；token 按每次实际 AssistantMessage usage 聚合，包含 Writer 多轮只读工具调用，不能只统计最后一条响应。
4. 美元费用若 `cost.totalFromProvider !== true`，只能标为目录估算，不得冒充供应商账单。
5. 正式 Canon 仍由单写者串行提交，候选并发只发生在 staging 和模型调用阶段。

## 5. 有限预算

- 每章最多两份完整候选、一名挑战者；
- 每份候选最多两次分镜定向修复；
- `replanCount` 仍是全章共享预算，切换候选不得清零；
- 双候选合计最多一次选择后定向修复；
- `maxModelCalls` 同时约束 Director 和 reviewer，复核预算不足不得静默放行；
- 进入后续整章重排后，已用挑战者退役，不得借重排再生成一名新挑战者；
- 任何 `NEEDS_HUMAN` 都禁止通过重置计数或无限重试伪装无人值守闭环。

## 6. 独立复核与字段验真

reviewer 分别查看单份候选，不知道模型身份，也看不到另一份候选。输入只保留世界铁律、ActiveIndex、章卡、舞台目录、到期欠账与候选 brief，不重复倾倒完整 Director 长 Prompt，避免复核器在噪声中漏掉动作链。它只检查：

- 地点标签与实际演出是否冲突；
- 人物是否有权限、视线、物品来源和物理路径完成动作；
- 核心受影响人物是否真正完成余波，而非由边缘人物或旁白替代；
- 是否删除必要人物、推迟所有难题或降低高潮逃避责任；
- 秘密、身体事实与核心 Delta 是否冲突。

每条缺陷必须包含 `path + evidence`。宿主通过路径取值，并要求 `evidence` 是该字段内容的逐字片段；无法验真的断言进入 `discardedClaims`，不得用于淘汰候选。没有高分项，也没有主观总分。

**字段验真不等于推理必然合理**，因此 reviewer 同时受到防误报约束：章卡阵容不等于强制同场，平行视角合法；注册大舞台允许子区域；受影响人物不等于全员出镜；文风偏好、无精确证据的通勤估算和 reviewer 自行设想的更优方案不得升级为硬伤。`major/blocker` 只用于直接物理冲突、明确 Canon 违背或核心责任缺失。

## 7. 整份 brief 择优

选择器按以下顺序决策：

1. `KEEP_MAIN`：主候选通过，挑战者有硬缺陷或没有实质优势；双方均可用时默认保留主候选。
2. `ADOPT_CHALLENGER`：主候选存在可验真的硬缺陷，挑战者通过全部检查且未引入新硬伤。
3. `REPAIR_SELECTED`：双方均有问题，选一份在剩余预算内做一次定向修复，重新跑完整门禁和复核。
4. `NEEDS_HUMAN`：双方都不能满足要求，禁止挑“缺点较少的一份”进入 Writer。

不允许自由拼接 A/B 场景。后续确需吸收另一份候选时，只能对胜出 brief 做定向补丁，再完整验收。

故障边界：

- 主候选完整通过而挑战者失败时，可以保留主候选并记录 `degraded`；
- 主候选 reviewer 不可用而挑战者通过时，不得把服务故障误当作挑战者优势；
- reviewer 故障不得触发无意义的正文式修复；
- 双方不可用则停止，不得生成新候选绕过失败。

## 8. 六章 A/B 方法

章节：T-04 的第 `1、8、14、22、28、30` 章。

- **A 组**：共享 GLM 主候选 + DeepSeek V4.1 Flash Writer；
- **B 组**：同一主候选，风险命中时加入 Grok 4.7，由 DeepSeek V4.1 Flash（`medium` 档）独立复核后整份择优；
- 两组均使用独立 SQLite 副本，不修改原书 Canon；
- 规划阶段先落 checkpoint，正文阶段复用相同主候选，避免两次 GLM 随机波动污染对照；
- 最终 brief 与全章重排预算相同时，复用同一 Writer 结果并明确标记，不重复生成；
- 只有候选不同或预算不同的 B 组才额外生成正文；
- `NEEDS_HUMAN` 按失败记录，不自动清零重试。

比较指标：

1. 漏到 Writer 的空间、权限和核心余波问题；
2. 正文审校驳回、修订与结构重排；
3. 挑战者实际采用章节及可验真理由；
4. 规划、正文与端到端耗时；
5. 按角色聚合的真实 token 和成本标记；
6. 正文中人物戏被主线核销的问题是否减少。

六章只能验证机制是否值得保留，不能证明普遍提升或给模型永久分工。挑战者采用率不是目标；若只增加成本而未稳定减少缺陷，应撤掉该能力。

## 9. 已完成的离线验证

`.nove/test-director-challenge.mjs` 覆盖：

- 风险触发；
- 双候选独立生成与保留主候选；
- 字段证据支持下的挑战者替换；
- 有限选择后修复；
- 伪证据丢弃；
- 只恢复失败候选与输入快照校验；
- reviewer 故障不得促成挑战者替换；
- `SELECTING_BRIEF` 到 Writer 编译前的状态机边界。

启动前 `npm run typecheck`、`npm run build` 与 `git diff --check` 均通过。测试驱动为一次性实验夹具，结果落盘后已清理，不作为常驻测试入口。真实六章结果和保留/撤除结论见第 11 节。

## 10. Reviewer 校准记录

使用前两轮已确认缺陷的 GLM/Kimi 分镜做定向复核：

1. 初版能发现地点与余波问题，但把章卡阵容误读为强制同场，说明“有引文”不等于“推理合理”。
2. 加入平行视角、子舞台、部分余波与严重度防误报约束后，GLM 样本只保留真实的公寓地点 major，未再出现强制同场误判；Kimi 样本一次返回空响应，按 `reviewError` 记录而非通过。
3. 将 reviewer 的 Director 侧输入由约 40,296 字符精简到 7,258 字符（减少约 82%），改为 `medium` 档后，GLM 仍准确保留同一 major；Kimi 能指出“外间抄内间号码”的权限/视线路径问题，当前评为 minor，是否需要在正文阶段进一步拦截由 A/B 证据判断。
4. 校准只证明 reviewer 可以补充部分盲区，不证明其严重度永远准确，也不证明双 Director 必然改善正文。复核失败、伪证据和不确定评级均须保留在实验报告中。

## 11. 六章真实 A/B 结果与保留决策

实验产物：`.nove/ab-director-challenge-1796142901745/ab-report.md` 与同目录 `ab-summary.json`。

### 11.1 实际结果

- 六章均触发挑战：Ch.14、Ch.28 由预先风险命中，Ch.1、Ch.8、Ch.22、Ch.30 由主 Director 修复失败/结构问题触发。
- **挑战者采用数为 0**。第一章纠正重验后，两份候选都通过门禁与独立复核，仍按规则保留 GLM。
- A/B 各有 5/6 章 `COMMITTED`；其余 Ch.14 两组均为 `NEEDS_HUMAN`，没有清零预算强行完成。
- 五章最终 brief 与预算一致，复用同一 DeepSeek Writer 正文。
- **完成版可比 A/B 正文对为 0**，因此没有进行有意义的完成版文学盲评，也不能声称正文质量提高。

### 11.2 成本

- 单 GLM Director 生成总耗时约 **13.0 分钟**；双候选完整规划墙钟约 **85.5 分钟**，约 **6.55 倍**。A 的本地门禁耗时未单列，故按约数理解。
- 规划 token：单 GLM **299,463**，双候选 **1,072,331**，约 **3.58 倍**。
- 全流程角色 token：A **1,119,919**，B **1,724,845**。五章复用正文，B 只有 Ch.14 实际执行 Writer，总量不能直接视为常规生产倍率。
- 费用字段是目录估算而非供应商实报；System One 独立 HTTP 调用不含在角色 AssistantMessage token 汇总中。

### 11.3 发现并已修正的问题

1. 中断恢复后，重试产生的 `generated` 候选曾直接回到 `SELECTING_BRIEF`，导致第一章挑战者未过门禁就被跳过。现恢复时强制回退 `VALIDATING_BRIEF`，并在选择器入口再次拒绝未验收候选。重验只跑门禁与 reviewer，未重新生成 Director。
2. 失败章节的展示文本曾误用 baseline 旧章，现改为 `chapter_runs` 恢复的最佳候选。第 14 章真实候选为 A=2773 字、B=2413 字，原误读文件已备份。
3. reviewer 初版有强制同场、子地点过度判错倾向；加入防误报约束、动作链检查和精简输入后，已知地点问题仍能识别，Kimi 权限路径问题目前按 minor 保留，严重度仍需持续抽样。
4. token 统计改为聚合所有 AssistantMessage，避免漏掉 Writer 多轮工具调用；Director 与 reviewer 分账。

### 11.4 不能误读的结果

- 第 14 章 A/B 最终 brief hash 相同，B 的额外返工不能归因于双 Director；Writer 随机路径与预算消耗是混杂因素。
- 两组均未提交，不能拿失败草稿的剩余审校项多少证明哪个 Director 更好。
- reviewer 能发现部分问题不等于严重度永远正确，字段验真也不等于其推理必然合理。
- 六章、单一题材、单次采样不能证明双 Director 在所有场景下无效，也不能给模型永久分工。

### 11.5 决策

**不启用全局双 Director，`directorChallenge.enabled` 继续默认关闭。**

本轮只证明它显著增加规划成本，未产生被采用的挑战者或不同的完成版正文，尚不足以证明收益。实现保留为实验能力，普通章继续单 GLM；除非后续出现可重复、可验真的补盲收益，否则不进入默认生产路径，也不启动 30/1000 章规模的双 Director 压测。
