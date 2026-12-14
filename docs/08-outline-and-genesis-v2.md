# 08. 立项输入重构与状态变化驱动的叙事大纲引擎（v2）

> 本文档在 `02`、`03`、`05`、`06` 的基础上，针对 30 章言情实测暴露出的**立项输入过薄草率结晶、大纲无变化量导致 25 章原地空转、言情主轴缺失、意象写入文风指令引发高频复读**四大结构性缺陷，重新定义立项输入模式、状态变化驱动的大纲 Schema 与验证闭环。

---

## 1. 问题诊断与核心范式转换

### 1.1 上一轮实测暴露的四个Schema级根因
1. **立项门禁由 LLM 自评**：`AuthorIntentDelta.readyToCrystallize` 由模型主观判定，导致用户仅输入一句话（缺核心人物、缺情感梯度、缺多场景舞台）就被放行结晶。
2. **大纲以“静态问题”而非“状态变化”组织**：`ArcPlan` 只有 `coreProblem` 与 `exitGoal`，没有“变化量”字段，于是“拿到首轮尽调清单”被合法分配给 20 章，写手只能在会议室里机械重复“推门—对峙—合上钢笔”。
3. **关系主轴被降格为一段描述**：`AuthorProfile.romancePolicy` 只是普通字符串，无法校验言情线是否在推进，导致男女主 25 章都在做冷酷法务、毫无心动起伏。
4. **“文风指南”与“具体意象”混写**：把“冰咖啡、玻璃幕墙、暴雨、克制冷色调”直接写进 `styleGuide`，等于通过系统提示词指令大模型每章必复读这几个意象。

### 1.2 核心设计转换
- **大纲基本单元升级**：从 `Event / Problem` 升级为 **`StateDelta`（一等公民状态变化）**——每一幕、每一章必须声明“谁在什么维度从状态 A 不可逆地变为状态 B”。
- **立项交互升级**：从“连续多轮拷问人类”升级为 **全提案制 + 一键确认（`proposal_first`）**——默认给足人类自由度，允许 LLM 主动补全并自由发挥细节，但必须通过确定性的 **槽位硬门禁 + 样章试笔 + 大纲预演（Dry-Run）** 才能落库。
- **文风与意象解耦**：`StyleDNA` 只描述句法、叙述距离、感官通道、对白密度；具体道具/环境意象进入 `MotifBudget`（配额与冷却账本），用完即封禁。

---

## 2. 真人创作流程的工程映射矩阵

并非真人作家的一切习惯都适合搬进自动化 Agent，必须区分“直接搬”、“改造搬”与“绝对搬不过来”：

| 真人创作环节 | 分类 | 工程化落地方案 |
| :--- | :--- | :--- |
| **读者契约先行**（先想清楚读者追更的爽点/心动点） | 直接搬 | L0 立项首产物必须是 `ReaderPromise`，明确情绪回报与核心关系张力，而非先堆世界观设定。 |
| **欲望—恐惧—误区—赌注人物卡** | 直接搬 | L1 角色卡强制要求 `want / fear / misbelief / stakes / voiceSample`，替代空洞性格标签。 |
| **题材节拍表**（言情相遇/试探/心动/误会/黑夜/抉择） | 直接搬 | 引入 `GenreBeatTemplate` 题材节拍包，首期内置 **`romance_v1`**；非通用三幕。 |
| **样章试笔**（写一段看手感对不对） | 直接搬 | 立项结晶前增加 `SAMPLING_PROSE` 阶段，先试写 1 个核心高光片段校准文风与化学反应。 |
| **滚动细化**（只写近 5~10 章细纲） | 直接搬 | L3 脊柱用百分比区间定位，L4/L5 只展开当前卷与近 1~2 幕（`6~12` 章）。 |
| **粗纲粒度**（人脑自带画面，“逃出地牢”一句话够用） | **改造搬** | LLM 没有隐性画面储备，近端 `ChapterBrief` 必须细化到**场景级 Delta、具体舞台、情绪目标与潜台词**。 |
| **防重复直觉**（人会厌倦“这招我写过了”） | **改造搬** | LLM 会模式坍缩，必须建立显式的 `ActionCooldown`、`StageRotation` 与 `MotifBudget` 账本。 |
| **生活阅历与细节库** | **改造搬** | 立项强制生成 `StageCatalog`（>=6 个带感官特征的物理舞台）与 `DomainDetailBank`（职业/生活质感词条）。 |
| **“写着写着人物活了”的涌现** | **搬不过来** | 严禁寄望长篇自动涌现，关系与角色弧线必须作为结构化轨迹写入大纲并按章核对。 |
| **人类自我审稿的审美判断** | **搬不过来** | 严禁依赖模型主观打分“好不好看”，质量守门必须靠结构指标（Delta 覆盖率、情绪峰谷、冷却合规）+ 独立批评视角。 |
| **批量推演试错**（LLM 独有红利） | **超人类能力** | 正文零生成成本下，先 Dry-Run 展开 1~2 幕章卡并跑确定性结构质检，不合格直接打回重排。 |

---

## 3. 一等公民：`StateDelta` 状态变化模型

### 3.1 通用核心 Schema（保持题材无关内核）
遵守《AGENTS.md》第三条，核心 Schema 不写死任何具体题材字段；题材专属变化维度（如言情的亲密度、信任度、暧昧张力）通过 `facet:<key>` 挂载。

```ts
export type StateDeltaDimension =
  | "relationship"   // 两人/两势力之间的绑定维度（可细分到 facet_key，如 intimacy/trust/tension）
  | "knowledge"      // 信息差变更（谁从不知道变为知道，或产生误解）
  | "belief"         // 角色内在认知/误区松动或转变
  | "location"       // 主体所在舞台/阵营的实质迁移
  | "possession"     // 关键信物、证据、资源或筹码易主
  | "standing"       // 社会地位、职业处境、权力关系变化
  | "vitality"       // 伤病、生死、危机层级变化
  | "facet";         // 绑定 Book FacetRegistry 的题材专属维度（如 facet:intimacy）

export type DeltaIrreversibility = "irreversible" | "elastic" | "info_shift";

export interface StateDeltaSpec {
  id: string;
  dimension: StateDeltaDimension;
  facetKey?: string;                  // 当 dimension 为 relationship/facet 时指向 FacetDefinition.key
  subjectId: string;                  // 发起或承受方实体 ID
  objectId?: string;                  // 关联客体实体 ID（关系另一方 / 道具 / 秘密 / 地点）
  fromState: string;                  // 变化前状态描述或有序枚举档位
  toState: string;                    // 变化后状态描述或有序枚举档位
  irreversibility: DeltaIrreversibility;
  costOrTrigger: string;              // 推动该变化发生的客观代价或关键触发事件
}
```

### 3.2 章节、幕、卷三级约束
1. **单章铁律（防空转）**：
   - 任何 `ChapterCard` / `ChapterBrief` 必须包含 `plannedDeltas: StateDeltaSpec[]`，且 **至少 1 条 `irreversibility !== "elastic"` 的不可逆变化或实质信息差推进**。
   - `Extractor` 产出的 `ChapterMemoryProposal` 必须包含对应的 `observedDeltas: ObservedStateDelta[]`（带 `evidenceQuote`）。
   - `Verifier` 执行 **Planned vs Observed 对账**：若导演计划的硬变化在正文中完全落空（例如计划“表白/决裂/拿回证据”，正文写成了“又拖到明天再说”），直接判定 `DELTA_MISSED`，禁止提交进 Canon，退回重写或重规划。
2. **幕级（`ArcPlan`）由变化量反推章数**：
   - `ArcPlan` 必须声明：
     - `entryStateSnapshot`（入幕状态快照）与 `exitStateSnapshot`（出幕目标快照）
     - `requiredDeltas: StateDeltaSpec[]`（本幕必须消化完成的变化量池）
     - `targetBeatIds: string[]`（引用的 `GenreBeatTemplate` 节拍 ID）
     - `emotionCurve: ChapterEmotionTarget[]`（逐章目标情绪与强度 `1..5`）
     - `stageRotation: { allowedStageIds: string[]; maxConsecutiveSameStage: number }`（默许上限 `2` 章）
   - **动态算幕长（`ArcSizer`）**：不再拍脑袋写 `1..20` 章。根据 `requiredDeltas.length` 与单章变化密度（默认每章消化 `1~2` 个实质 Delta），自动推算 `estimatedChapters`；**硬性上限 `maxChaptersPerArc = 12`**（可配置范围 `6..12`，超长强制拆幕，根治 20 章单幕水字数问题）。

---

## 4. 六层立项与大纲产物体系（L0~L5 + Style & Motif）

```text
L0  ReaderContract        核心卖点（Logline）、读者情绪承诺（ReaderPromise）、对标节奏样本、正向偏好的禁区配对
L1  Cast & Relationships  >=4 位具名关键角色（欲望/恐惧/误区/说话样本）+ 关系图谱（每对关系定义入局态与终局态）
L2  Stage & DetailBank    >=6 个带感官特征的物理舞台目录（StageCatalog）+ 职业/时代/行业质感词条库
L3  NarrativeSpine        基于 GenreBeatTemplate 生成的全书/卷级宏观脊柱（百分比进度，不绑死百章后章号）
L4  Volume & Arc Plans    Vol 1 完整结构 + Arc 1..2 的 Delta 池、舞台轮换表、情绪曲线、冷却基线
L5  Rolling ChapterCards  仅滚动生成未来 5~10 章的章卡（PlannedDeltas + EmotionTarget + Stage + HookType）
──
StyleDNA                  纯粹文风参数（叙述距离、对白比、句长节奏、禁止在文本中出现任何具体物件名词列表）
MotifBudget               道具与环境意象预算账本（全局上限、连续冷却、替代词池）
```

### 4.1 关键反模式纠正：`StyleDNA` vs `MotifBudget`
- **`StyleDNA` 允许写**：第三人称限制视角（贴近女主主观感知）、对白占比 40%~55%、情绪转折前多用环境动作留白少用心理旁白、短句推进冲突。
- **`StyleDNA` 严禁写**：任何具体意象名词（如“冰咖啡”“暴雨”“落地窗”“钢笔”“风衣纽扣”）。
- **`MotifBudget` 专管具体意象**：若开书提案引入“冰咖啡”作为初始记忆锚点，必须注册为一条 `MotifItem { label: "冰咖啡", maxAppearancesPer30Chapters: 3, cooldownChapters: 6 }`；超出配额后由 `RepetitionGuard` 自动封禁并切换至其它舞台生活细节。

---

## 5. 题材节拍包机制与 `romance_v1` 默认模板

### 5.1 题材无关的模板接口
```ts
export interface GenreBeatDefinition {
  beatId: string;
  orderIndex: number;
  name: string;
  relativeWindow: [number, number];   // 在单卷情感/主线周期中的相对区间 [0.0, 1.0]
  narrativePurpose: string;
  requiredDeltaPatterns: Array<{
    dimension: StateDeltaDimension;
    facetKey?: string;
    direction: "increase" | "decrease" | "shift" | "reveal";
    irreversibility: DeltaIrreversibility;
  }>;
  emotionTarget: {
    primaryEmotion: string;
    intensityRange: [number, number]; // 1..5
    readerPayoff: string;             // 本节拍要给读者兑现的情绪价值
  };
  stageHint: string;
  antiPatterns: string[];             // 该节拍明确禁止的拖延/水文写法
}

export interface GenreBeatTemplate {
  templateId: string;                 // 如 "romance_v1"
  genreLabel: string;
  requiredFacetSeeds: FacetDefinition[]; // 自动向本书 FacetRegistry 注入的题材核心状态轴
  beats: GenreBeatDefinition[];
  structuralRules: {
    maxChaptersWithoutPrimaryDelta: number;
    maxConsecutiveSameConflictType: number;
    minLeadInteractionRatio: number;  // 男女主/双主角共同在场或直接因果交互章占比
    emotionCurveMinPeakPerArc: number;
    maxConsecutiveFlatEmotionChapters: number;
  };
}
```

### 5.2 默认首包：`romance_v1`（现代/古言/跨题材通用言情节拍库）
针对“写不出心动与情绪拉扯”的痛点，`romance_v1` 自动向本书 `FacetRegistry` 注入四条核心关系 Facet（可被作者在预览时微调档位）：
1. `facet:intimacy`（关系亲密度有序枚举：`hostile_strangers` -> `wary_allies` -> `unspoken_awareness` -> `guarded_tenderness` -> `ambiguous_pull` -> `acknowledged_affection` -> `committed_bond`）
2. `facet:trust`（信任度 `0..100`，`maxDeltaPerArc = 30`）
3. `facet:romantic_tension`（暧昧/情感张力 `1..5`）
4. `facet:emotional_guard`（双方心理防线厚度 `1..5`，随剧情推进剥落或重建）

**14 个标准卷级核心节拍（每卷按顺序切片为 4~6 个 `ArcPlan`，每幕 `6~10` 章承担 `2~3` 个节拍）：**

| # | 节拍 ID | 区间 | 情绪/读者回报 | 必须完成的 StateDelta 模式 |
| :---: | :--- | :---: | :--- | :--- |
| 1 | `status_quo_imbalance` | `0.00–0.06` | 处境压力 + 人物魅力初现 | 主角面临现实危机或不对等开局（`standing`/`resource` 失衡） |
| 2 | `inciting_collision` | `0.06–0.14` | 惊艳/锋芒碰撞/好奇 | 初次交锋，确立双方身份反差与初步认知（`intimacy` -> `wary_allies`） |
| 3 | `forced_proximity` | `0.14–0.22` | 躲不开的近距离拉扯 | 外部约束迫使双方共享空间或利益捆绑（`location`/`standing` 绑定） |
| 4 | `banter_and_probe` | `0.22–0.30` | 嘴硬心软/势均力敌试探 | 互相试探底线与真实意图（`knowledge` 互探，`romantic_tension` 上升） |
| 5 | `first_spark` | `0.30–0.38` | **第一次明确心动（生理/细节瞬间）** | 意外卸下半分防线或非功利保护（`emotional_guard` 下降，`intimacy` -> `unspoken_awareness`） |
| 6 | `vulnerability_glimpse` | `0.38–0.46` | 心疼/看见对方伤疤 | 暴露对方不为人知的脆弱面或过去代价（`knowledge` + `trust` 上升） |
| 7 | `midpoint_crossing` | `0.46–0.55` | **中点越界：暧昧破窗/默契偏心** | 不可逆的偏袒或越界举动（`intimacy` -> `ambiguous_pull`，外人可见的站队） |
| 8 | `stolen_sweetness` | `0.55–0.63` | 甜感兑现/短暂避风港 | 共同度过脱轨的日常时刻，情感温度升至局部高位（`trust` 攀升） |
| 9 | `external_wedge` | `0.63–0.72` | 危机逼近/醋意与立场撕裂 | 第三方利益/竞争者/旧秘密介入，制造外部楔子（`standing`/`knowledge` 冲击） |
| 10 | `betrayal_or_secret` | `0.72–0.80` | **虐点爆发/被隐瞒的真相刺痛** | 信息差爆炸或被迫做出看似背叛的选择（`trust` 骤降，`romantic_tension` 极化） |
| 11 | `dark_night_separation` | `0.80–0.86` | 失去感/彻底清醒的痛感 | 物理或关系决裂，双方退回孤立（`location`/`intimacy` 断裂，高强度虐感） |
| 12 | `epiphany_and_sacrifice` | `0.86–0.92` | 破防/认知重构/主动奔赴 | 打破开篇的 `misbelief`（情感误区），愿付出实质代价表态（`belief` 不可逆转变） |
| 13 | `climax_mutual_choice` | `0.92–0.97` | **高潮爽感+甜虐总爆发** | 当众或生死/利益关头双向选择彼此（`intimacy` -> `committed_bond`，问题解决） |
| 14 | `new_equilibrium` | `0.97–1.00` | 余韵与下一卷钩子 | 关系落定新常态，埋入下一卷外部更大风暴的引线（`standing` 更新） |

**`romance_v1` 五条硬性结构检验规则（由 `OutlineDryRunChecker` 执行）：**
1. **互动密度**：单幕内双主角直接同场或强情绪因果交互的章节占比 `>= 60%`。
2. **事业线防跑偏**：禁止连续 `> 2` 章纯走事业/法务/权谋线而 `facet:intimacy`、`facet:trust`、`facet:romantic_tension` 全部变动为 `0`。
3. **心动强制落点**：第 1 幕（前 `8~10` 章内）必须落位至少 1 次 `first_spark` 或等价微心动瞬间。
4. **情绪波浪校验**：禁止连续 `3` 章处于相同 `intensity`（如连续 3 章都是紧绷等级 3 的压抑谈判），每幕必须至少出现 `1` 个明确的高强度情绪峰值（`intensity >= 4`）与 `1` 个喘息/温度回落章（`intensity <= 2`）。
5. **长篇多卷扩展**：1000 章级超长篇中，第 1 卷走完一轮“破冰→确立/初阶绑定”；后续卷从 `romance_v1` 中抽取变体周期（如“外敌冲击下的信任重建”、“身份揭秘与共同对抗宿命”），保持主副关系张力永不平坦。

---

## 6. 全提案制立项引擎（Proposal-First Genesis）与测试默认模式

### 6.1 三种立项交互模式
在项目配置（`.nove/config.json` -> `genesis` 段）与 `blueprint.startGenesis` 入参中支持：

| 模式 | 适用场景 | 交互特点 | 门禁要求 |
| :--- | :--- | :--- | :--- |
| **`proposal_first`**（**默认模式**） | 日常主力创作、快速开书 | 用户只需给 1 句话或几个关键词，Agent 直接产出 **3 组差异化提案（Pitch）** + 自动补全 L0~L4 全套草案，用户可**一键确认**或只挑不满意的局部驳回修改。 | **必须全量通过** `GenesisSlotGate` + `SAMPLING_PROSE` + `DRY_RUN_OUTLINE` |
| **`autopilot_test`**（**默认自动化测试流**） | CI/回归验证/批量多题材压测 | 同 `proposal_first` 生成完整方案，但**严禁硬编码盲选 Option A**——全程由隔离的 **`SimulatedAuthorAgent`** 真实参与提案协商、样章审读、冲突/时间偏离裁决与 Pre-flight 签字（详见第 9.6 节），零人工阻塞跑通全链路。 | **必须全量通过**（门禁绝不放水，未过则自动触发内部重修，超限失败报错） |
| **`guided`** | 作者有强主导欲、精细共创 | 保留多轮 `IDEATING` 追问，逐块打磨人物与规则后再结晶。 | **必须全量通过** |

### 6.2 LLM 自由发挥与溯源标记规范（Creative Liberty & Provenance）
在 `proposal_first` 与 `autopilot_test` 模式下，**显式授权并鼓励 LLM 主动补全和自由发挥**，但受以下两条硬规则约束：

1. **溯源分层标记（`ProvenanceTag`）**：所有结晶草案与大纲条目必须附带 `source` 字段：
   - `"author_given"`：**不可侵犯区**——用户明确写出的前提、角色名、禁区或核心偏好（只读，LLM 不得擅自修改或删弱）。
   - `"agent_proposed"`：填补缺失必填槽位的主干设定（如补全的 3 个关键配角、6 个新舞台、节拍映射）。
   - `"agent_embellished"`：LLM 在完成必填槽位之外**额外自由发挥的亮点**（如角色反差小怪癖、人物间暗藏的过往渊源、跨幕潜在暗线伏笔、富有画面感的职业生活细节）。
   - `"template_default"`：来自 `GenreBeatTemplate` 的默认值。
2. **自由发挥尺度（`creativeLiberty`）**：
   - 支持 `"conservative" | "balanced" | "expansive"`，**在 `proposal_first` 与 `autopilot_test` 下默认为 `"expansive"`**：允许 LLM 主动创造出乎意料但自洽的人物关系网、第二/第三舞台与意外伏笔，只要不与 `author_given` 冲突。
   - **Pre-flight 透明展示**：白皮书必须明确分栏列出“作者原意锁定（`author_given`）”与“AI 提案/自由发挥部分（`agent_proposed` / `agent_embellished`）”，人工一键确认时可对单条发挥点击“采纳 / 换一版 / 删去”。

### 6.3 确定性槽位门禁（`GenesisSlotGate`）
**彻底废除 LLM 自评 `readyToCrystallize`**。结晶草案进入 `SAMPLING_PROSE` 与 `PREFLIGHT_REVIEW` 前，必须通过纯代码函数 `evaluateGenesisSlotGate(draft)` 的全项硬校验：

| # | 校验项 | 硬性达标条件 | 不通过处理 |
| :---: | :--- | :--- | :--- |
| 1 | **读者契约（L0）** | `logline` 非空；`readerPromise.coreEmotionalPayoff` 非空；至少 1 条正面偏好（不能全是禁止项） | 自动补全或打回补填 |
| 2 | **禁区正向配对** | 每条 `taboo` 必须配对一条正面替代指令 `positiveDirective`（防止全书被禁令憋死，例如“不写无脑误会”须配对“用立场或外部信息差制造真诚两难”） | 自动转写补全 |
| 3 | **人物丰满度（L1）** | 至少 `4` 名具名实体角色（含主角 + 情感/主线对手 + 至少 1 名利益冲突方/反派 + 至少 1 名日常/盟友型功能配角）；每名核心角色 `want / fear / misbelief / voiceSample` 全部非空 | 不足 4 人直接拦截，令补全Agent扩写配角 |
| 4 | **关系起点与轨迹** | 主线核心关系对已注册且有明确的 `entryState` 与 `volumeExitTarget` | 拦截补全 |
| 5 | **多舞台目录（L2）** | `StageCatalog` 至少包含 `6` 个物理空间显著不同的地点，每个地点带至少 `2` 个非重复感官特征 | 不足 6 个舞台直接拦截 |
| 6 | **节拍包绑定（L3）** | 已绑定有效 `templateId`（如 `romance_v1`），第 1 卷已完成 `beats` 到 `ArcPlan` 的覆盖映射 | 拦截重排 |
| 7 | **首两幕变化量预算（L4）** | `Arc 1` 与 `Arc 2` 各自拥有完整 `requiredDeltas`，**每幕预估章数在 `[6, 12]` 之间**，且 `delta / chapter >= 1.0` | 触发 `ArcSizer` 拆幕或补 Delta |
| 8 | **文风与意象隔离** | `StyleDNA` 中禁止出现具体道具/意象词清单；开篇自带意象已全部登记到 `MotifBudget`（带冷却上限） | 自动剥离并转入 `MotifBudget` |

### 6.4 样章试笔门禁（`SAMPLING_PROSE`）
在所有槽位通过后、正式写第 1 章前，由 `Writer` 基于 L0–L2 + `StyleDNA` 试写 **800~1200 字的核心互动场景切片**（不入 `chapters` 正式表，仅存于 `blueprint_runs.sample_prose_json`）：
- 自动运行 `ProseQualityScanner`（去 AI 味扫描）+ `StyleDNA` 检查；
- **在 `proposal_first` 下**：样章随提案白皮书一同呈给用户，“样章手感对不对”比看 2000 字设定表更直观；用户对样章提出一句话修改（如“女主太冷了，加点嘴硬心软的烟火气”）直接反向更新 `StyleDNA` 与人物 `voiceSample` 后再正式结晶。
- **在 `autopilot_test` 下**：自动校验 `aiToneScore`、对白比例与核心情绪张力达标后自动放行；若不达标则自动重写样章并调整 `StyleDNA`（最多 2 次）。

### 6.5 大纲预演引擎（`DRY_RUN_OUTLINE`）
正式落库前，在零正文写入的前提下，对 **第 1 卷前 2 幕（约 `12~20` 章）** 批量生成轻量 `ChapterCard[]` 并交由纯确定性校验器 **`OutlineDryRunChecker`** 扫描：
1. **无空转检查**：`100%` 章卡至少有 `1` 条非 `elastic` 的 `StateDeltaSpec`。
2. **动作冷却检查**：同一核心签名动作（如“签协议/对峙打断/逃离现场”）在冷却窗口内不重复出现。
3. **舞台迁徙检查**：不存在同一舞台连续停留超过 `maxConsecutiveSameStage`（默认 `2` 章）的情况；全 2 幕内使用过的不同舞台 `>= 4` 个。
4. **题材结构检查**：针对 `romance_v1`，校验双主角互动占比 `>= 60%`、无连续 3 章零情感增量、情绪强度呈波浪分布（有峰有谷）。
5. **不通过自愈**：若检测到违规，精确输出违规章号与原因并进入有界修复，直至预演与复核通过才允许进入 `PREFLIGHT_REVIEW` / `COMMITTING_BLUEPRINT`（v8.4 起演进为 Stage 1 确定性门禁与 Stage 2 独立语义复核双预算分离 + 白名单字段级 Patch，详见第 12.11 节）。

---

## 7. 运行时防重复引擎：动作冷却、舞台轮换与意象配额

为防止 1000 章创作后期再度滑向模式坍缩，除立项预演外，单章运行时同步强制接入三本账本（由 `src/outline/` 确定性计算，结果写入 `ChapterBrief` 与 `RepetitionGuard`）：

1. **签名动作冷却账本（`ActionCooldownTracker`）**：
   - 将剧情动作归类为规范动作标签（如 `SIGN_AGREEMENT`、`THIRD_PARTY_INTRUSION`、`INJURY_CARE`、`PUBLIC_CONFRONTATION`、`SECRET_OVERHEAR`、`CONFESSION_OR_KISS`）。
   - 每类动作带默认冷却章数（如签约/交易谈判类动作冷却 `>= 5` 章，反派推门搅局冷却 `>= 6` 章）。处于冷却期内的动作自动进入本轮 `Director` 的 `bannedActionTags`。
2. **舞台强制轮换账本（`StageRotationTracker`）**：
   - 追踪最近 `N` 章的主舞台 `stageId`。同一物理房间连续使用达 2 章时，第 3 章强制从 `StageCatalog` 中切换新舞台（或强制 `Writer` 在场景内完成物理位移）。
3. **意象与道具配额账本（`MotifBudgetTracker`）**：
   - 追踪高辨识度环境/物件意象（如暴雨、咖啡、钢笔、风衣、玻璃幕墙、冷白光、医院消毒水）。
   - 连续 `2` 章出现同一意象，第 `3..6` 章自动进入强制冷却黑名单，且在 `ProseQualityScanner` 中当作临时高危复读词拦截。

---

## 8. 与现有架构与状态机的完整衔接

### 8.1 `blueprint_runs` 状态机扩充
向后兼容现有状态机，细化 `IDEATING` 之前的提案入口与结晶后的试笔/预演门禁：

```text
[INIT] (mode: "genesis" | "amendment", interactionMode: "proposal_first" | "autopilot_test" | "guided")
   │
   ├── guided ──────────────────► [IDEATING] (多轮引导)
   │                                  │
   └── proposal_first / autopilot ──► [PROPOSING_PITCHES] (生成 3 组差异化提案 + 自动推荐)
                                          │ (用户一键选定/混合，或 autopilot 自动选定推荐项)
                                          ▼
                                      [EXPANDING_LAYERS] (生成 L0~L4 + StyleDNA + MotifBudget + 自由发挥亮点)
                                          │
                                          ▼
                                      [SLOT_GATING] (确定性 GenesisSlotGate 硬检验，缺项自动补全回流)
                                          │
                                          ▼
                                      [SAMPLING_PROSE] (生成 800~1200 字试笔样章 + 风格校准)
                                          │
                                          ▼
                                      [DRY_RUNNING_OUTLINE] (展开近端 2 幕章卡 + OutlineDryRunChecker 硬检，不通过打回重排)
                                          │
                                          ▼
                                      [CRYSTALLIZING] ──► [REAUDITING_CANON] ──► [PREFLIGHT_REVIEW] ──► [COMMITTING_BLUEPRINT]
```

### 8.2 单章状态机闭环（Planned vs Observed StateDelta）
- `PLANNING_BEAT`：`Director` 必须从当前 `ArcPlan.requiredDeltas` 中认领至少 1 条未完成的变化量，填入 `ChapterBrief.plannedDeltas`；同时注入 `emotionTarget`、`stageId`、`bannedActionTags`、`cooledMotifLabels`。
- `DRAFTING`：`ContextCompiler` 将上述要求转译为《作家场景备忘录》（不包含机器字段与禁用词表），让写手自然写出情绪与关系推进。
- `AUDITING`：`Auditor` 除检查连续性/OOC/去 AI 味外，新增核对 **“本章核心情绪与规划变化是否真实发生”**（防止写手把碰撞写成毫无波澜的流水账）。
- `EXTRACTING_DELTA` & `VERIFYING_DELTA`：`Extractor` 抽取出 `observedDeltas`，`Verifier` 与 `ChapterBrief.plannedDeltas` 对账；若计划的不可逆变化未兑现，触发修正或 `REJECT_STRUCTURAL`。
- **动态触发扩幕**：当当前幕剩余未消费的 `requiredDeltas` 耗尽，即使当前只写了 `7` 章，也立即提前结算本幕、触发幕末归纳，并基于 `VolumePlan` 滚动规划下一幕（彻底告别“为了凑够 20 章硬水 13 章”）。

### 8.3 中途重入（`amendment`）对大纲引擎的适配
当写到第 `N` 章作者突然提出新脑洞或编辑改方向时：
1. 新脑洞经由同一 `PROPOSING / EXPANDING` 引擎翻译为新增或修改的 `StateDeltaSpec`；
2. `REAUDITING_CANON` 不仅核对既有实体生死与铁律，还额外核对 **“第 `1..N` 章已观察到的 `observedDeltas` 轨迹是否与新大纲起止状态断裂”**；
3. 对尚未开写的后续 `ArcPlan` 重新执行 `ArcSizer` 与 `OutlineDryRunChecker`，保证改纲后依然满足波浪情绪曲线与舞台迁徙约束。

### 8.4 模块归属与依赖边界
新增纯确定性逻辑模块 **`src/outline/`**（只依赖 `src/domain/`，零数据库/LLM/SDK 依赖）：
- `src/outline/templates/`：题材节拍模板注册表及默认首包 `romance-v1.ts`
- `src/outline/slot-gate.ts`：`evaluateGenesisSlotGate` 硬校验
- `src/outline/arc-sizer.ts`：按 `requiredDeltas` 自动计算幕长与自动拆幕
- `src/outline/dry-run-checker.ts`：`OutlineDryRunChecker`（变化量、情绪曲线、舞台、冷却、题材规则）
- `src/outline/cooldown-tracker.ts`：动作冷却、舞台轮换与 `MotifBudget` 计算器

### 8.5 量化验收基线（30 章言情回归测试目标）
以此前失败的《谈判桌下的风平浪静》（30 章综合 `4.67/10`）与《盛夏栀子信》（30 章综合 `5.33/10`）作为对照基准，v2/v3 架构在 `autopilot_test`（含 `SimulatedAuthorAgent` 全流程模拟讨论）下的刚性验收指标为：
- 单幕平均章数：`6 ~ 10` 章（彻底消除 20 章单幕）；
- 时间跨度真实性：30 章校园言情不再出现“11天求婚”式塌缩，严格遵循立项确立的跨学期/半年~一年以上 `TimeHorizonSpec`，`targetStoryTime` 与正文叙述 100% 对齐；
- 角色生态与多人场景：开书具备 `3~4` 核心角色 + `>=4` 常驻生活圈配角，多人场景使用 `focusCast` + 非持久 `ambientCast`，实体库零群演污染；
- 章节形态与文风去 AI 味：告别“风景起手 + 大量心理 + 强迫式升华钩子”八股，对白占比稳定落在 `StyleDNA` 区间（`>= 28%`），`STYLE_EDITING` 有效介入，0 误导写入客观事实；
- 不可逆 `StateDelta` 覆盖率：`100%` 章节有实质推进（无连续 2 章关系零推进，无已完结 Delta 重演）；
- 独立 3 视角 Subagent 盲评加权总分目标：`>= 7.5 / 10`（心动度 `>= 7.0`、去循环/起伏度 `>= 7.5`）。

---

## 9. v3 架构升级：俯瞰定时间与节奏、分镜导演、三层配角、误导隔离与无人值守模拟讨论

针对 30 章实测复盘暴露出的**时间轴塌缩（11天求婚）、3人孤岛、每章风景+心理+升华钩子套路、14章后无预演裸奔、以及无人值守模式缺乏真实协商能力**，确立以下升级铁律：

### 9.1 全书时间总盘子与幕级时间预算（Time Horizon）
1. **立项期定盘（题材无关）**：
   - `AuthorProfile` 与 `BookRoadmap` 必须包含 `timeHorizon: { totalValue, unit: "hours" | "days" | "months" | "years" | "centuries" | "millennia", startCalendarLabel, rationale, source }`（支持 12 小时限时副本与跨年/跨万年长周期题材）。
   - 若用户未明确指定跨度（例如修真未写多少年、言情未写几年），由 `IdeationAgent` 在生成 3 组提案时按题材常理主动提案（如校园言情 10~18 个月、修真数千年），并经用户或 `SimulatedAuthorAgent` 讨论确认后写死。
2. **卷/幕分级预算与 `targetStoryTime` 透传**：
   - `VolumePlan` 与 `ArcPlan` 必须声明 `timeSpanBudget: { expectedStartDay, expectedEndDay, startCalendarLabel, endCalendarLabel }`。
   - 故事内时间坐标 `StoryTimeCoordinate` 扩展 `calendarHint?: string`，并在 `ChapterOutlineCard` 与 `ChapterBrief` 中直接携带结构化 `targetStoryTime`，由宿主层硬同步至 `Writer` 与 `Extractor`，杜绝“时间跨度写在文本里、数据库还停在当天”的撕裂。

### 9.2 俯瞰排片（Arc / Rolling Dry-Run）与分镜导演（Director）彻底分工
只有具备全局视角的**大纲/幕级排片层**才能决定全书时间流与节奏波形；单章 `Director` 必须退位为**分镜导演（Storyboarding）**：

| 决策项 | 唯一决策者 | 具体产出字段 |
| :--- | :--- | :--- |
| **连续事件簇 vs 跳时间节点** | 俯瞰大纲 / 滚动 `OutlineDryRun` | `timeFlowMode`: `"continuous_cluster"`（同日/次日连续事件群）\| `"routine_skip"`（+数天至两周日常留白）\| `"time_jump_montage"`（+数周/数月/数年大跨度跳步）+ 精确 `targetStoryTime` |
| **平缓 / 蓄势 / 高潮 / 余韵波形** | 俯瞰大纲 / 滚动 `OutlineDryRun` | `pacingRole`: `"daily_breather"` \| `"buildup"` \| `"climax_cluster"` \| `"aftermath"` |
| **开篇切入与收尾形态（破八股）** | 俯瞰大纲 + 冷却账本 | `openingMode`: `"mid_action"` \| `"dialogue_cut_in"` \| `"aftermath_cut"` \| `"slice_of_life_detail"`；`endingMode`: `"quiet_cut"` \| `"dialogue_cutoff"` \| `"unresolved_action"` \| `"dramatic_hook"`（强钩子仅限折点/幕末，禁止每章强上） |
| **剧情驱动的视角切换** | 俯瞰大纲（非机械每 N 章） | `povConfig`: `{ povEntityId, povMode: "main_lead" | "co_lead" | "parallel_cutaway", reason }`（在埋设阴谋、制造信息差或打破单视角审美疲劳时按剧情缝隙插入） |
| **单章拆场与拆分镜** | 单章 `Director` | 严格服从章卡的时间、视角与开合模式，将本章拆为 2~4 个具体分镜（起止画面、`focusCast` vs `ambientCast`、台词潜台词、信息差红线） |
| **对着分镜“看图说话”** | `Writer` | 照分镜把画面、动作与对话拍活，不再自编时间跨度、不再风景起手、不靠大段心理总结注水 |

### 9.3 非群像剧的三层人物生态与零污染群演
1. **L1 角色门禁升级**：开书至少包含 `3~4` 名核心人物（完整 `CharacterDeepCard` + 长篇 `Wiki`）与 **`>= 4` 名常驻生活圈配角**（`supporting` / `minor`，例如室友、队友、导师、对手跟班，仅建轻量定位卡与一句话声线）。
2. **写手上下文分级披露**：`ContextCompiler` 对 `supporting`/`minor` 配角仅渲染 1~2 行轻量信息，不展开心理档案与长篇 Wiki，保证多人同框时主角焦点不散、Token 不爆。
3. **非持久场景群演（`ambientCast`）**：分镜允许声明本场临时路人/群众（如“食堂打饭阿姨、起哄的体院替补、答辩评审组”），写手据此写出热闹环境氛围，但 **`Extractor` 严禁将临时群演注册进 `entities` 与 `wiki_pages`**。

### 9.4 他视角缝隙与“可误导、绝不把误导当事实”的记忆隔离
1. **分镜级 `narrativeFraming` 契约**：允许大纲/导演在阴谋线或缝隙插叙中标注 `"half_revealed_clue"`（反派半段对话、写一半留一半）或 `"misdirection_framing"`（表面带误导性的烟雾弹），并要求同时记录：
   - `surfacePresentation`：正文里真正演给读者看的半句话或误导表象；
   - `underlyingTruth`：后台真实的客观底牌。
2. **记忆抽取与编译防自骗**：
   - `Extractor` 严禁将反派谎言、未证实谣言或故意误导的半句话写入客观 `temporal_facts`；这类信息只允许记为特定角色的 `belief`（主观误判）或带 `isMisdirection: true` + `underlyingTruth` 的 `foreshadowing` 条目；
   - `ContextCompiler` 注入前文背景时，明确区隔客观事实与烟雾弹，防止后续写手把误导当成既定事实继续写作。
3. **平行视角时间校验放行**：`CanonVerifier` 在 `povMode === "parallel_cutaway"` 时，允许章节故事时间在受控窗口内与上一章重叠（同一天更早时段），不误判为 `STORY_TIME_REGRESSION`。

### 9.5 滚动 `OutlineDryRun` 与“时间预算偏离 → 自动进变轨讨论状态机”
1. **第 3 幕起滚动排片**：每当章节推进即将跨入尚未预演的新幕（如从第 2 幕进第 3 幕，或 1000 章长篇的任意后续幕）前，宿主自动结合最新 `ActiveIndex`、上幕 `ArcSummary` 与剩余卷时间预算，触发一次该幕的 **`OutlineDryRun`** 排片并校验，彻底消除第 14 章以后的无纲裸奔。
2. **偏离不静默顺延，强制触发 `amendment` 重审讨论**：
   - 当滚动排片前或单章提交后，系统检测到实际消耗 `storyTime` 或剧情节奏与原定 `VolumePlan.timeSpanBudget` 偏离超过阈值（如某事件拖成数月导致后续时间兜不住，或提前耗尽全卷时间预算）时，**严禁悄悄修改目标时间顺延**；
   - 立即将书级状态置为 `BLUEPRINT_LOCKED`，拉起 `blueprint_runs(mode: "amendment", triggerSource: "time_budget_drift")`，携带时间偏差诊断报告进入设定讨论与重审节点，显式裁决：**调整后续大纲时间跨度/节拍（`revise_proposal`）**、**插桥段过渡追平（`diegetic_bridge`）**，还是**受控回滚重写（`controlled_rewind_or_retcon`）**。

### 9.6 无人值守模式（`autopilot_test`）：`SimulatedAuthorAgent` 全真模拟讨论
为真实检验无人值守模式在复杂长篇中的决策质量与上限，**废除 `autopilot_test` 下的硬编码自动选第一项与自动盲签**：
- 新增隔离角色 **`SimulatedAuthorAgent`（模拟作者代理）**，专门在 `autopilot_test` 模式下扮演挑剔且有审美坚持的人类作者：
  1. **立项阶段**：审阅 3 组提案，质疑不合理的 `TimeHorizonSpec` 或单薄的配角圈，与 `IdeationAgent` 进行 1~2 轮真实协商后提出具体调整意见并选定提案；
  2. **样章试笔阶段**：从读者手感出发审读样章（挑出过度风景描写、心理说教或冷感工业糖精），给出具体返修意见；
  3. **中途变轨/时间偏离/冲突节点**：在 `IDEATING` / `RESOLVING_CONFLICT` 阶段接收前文事实、时间偏差或冲突报告，与系统协商后自主拍板“改大纲 / 圆谎过渡 / 回滚重写”；
  4. **Pre-flight 签字**：核验白皮书所有门禁与 `author_given` 保真度后再批准落库。
- 全程协商对话完整写入 `blueprint_runs.dialogueHistory`，用于客观评估无人值守模式的真实能力。

---

## 10. v4 跳步接缝防撕裂、日历连续性与全卷大场面去重

针对 30 章 v3 实测中暴露的跨跳步吞悬念（Ch.21→22、Ch.26→27）、跨幕日历断层（Day 450 十一月 → Day 451 次年三月）、同卷重复大场面（两次全校广播喊话）及 `ActiveIndex` 漏第二主角/超预算问题，补充以下硬约束：

1. **跳步前章强制收口（`TIME_JUMP_UNCLOSED_PREV_HOOK`）**：在 `checkOutlineDryRun` 中，只要第 `N+1` 章为 `routine_skip` / `time_jump_montage` 或跨越 `>= 7` 天（且非 `parallel_cutaway`），第 `N` 章的 `endingMode` 严禁为 `dramatic_hook` 或 `unresolved_action`，必须在当章内自然收口（`quiet_cut` / `dialogue_cutoff`）。
2. **大跳步上下文去尾段隔离**：当第 `N` 章与第 `N-1` 章跨越 `>= 7` 天（或 `time_jump_montage`）且非平行视角时，`ContextCompiler` 不再把上章末 700 字原文作为“开头接点”注入写手窗口，改为注入《时间跨越过渡说明》，彻底阻断写手把数月后的新场景错写成上一晚动作的续拍。
3. **日历与天数连续性门禁（`CALENDAR_DAY_DISCONTINUITY`）**：`evaluateGenesisSlotGate` 与 `checkOutlineDryRun` 同步核验相邻幕与相邻章的 `calendarHint` 月份跨度与 `day` 差值是否数量级自洽（拦截仅隔 1~5 天却跨 2 个月以上的断层）。
4. **全卷大场面台账与静态硬事实锁**：`computeRuntimeOutlineGuards` 回溯当前卷全部 `ChapterDigest` 识别标志性公共大场面并施加全卷冷却；立项阶段要求把核心人物基准周期锚点与关键信物唯一出处钉入 `seedFacts` / `briefCard`；`ActiveIndexBuilder` 汇总全部 `protagonist` 并在超 `2500 tokens` 时多级裁剪直至严格达标。

---

## 11. v4.5 复杂立项：确定性复杂度分诊与多 Agent 对抗编剧室（Adversarial Writers' Room）

针对多势力阴谋、公平误导推理、强世界规则博弈（如 1 小时尸体保护期）及 `>= 12~20+` 人带完整技能/物品/门派配置的复杂题材，单轮对话立项极易产出“降智阴谋、误导一眼穿帮或线索不公平可推、扩员人物与主线两张皮”的缺陷。系统引入**复杂度自适应分诊 + 4 岗隔离对抗编剧室**：

### 11.1 谁来判定“轻立项”还是“重立项”？（两级判定 + 可覆盖）
判定发生在 **`PROPOSING_PITCHES` 提案生成之后**（而非仅靠用户输入的第一句话）：
1. **第一级：作者结构化约束 + System One 工作流分诊（`src/decision/provider.ts` + `src/outline/complexity-triage.ts`）**
   - 正则不再决定模板或立项深度，人数、章数和“群像”字样（包括“不要群像”）不再直接换算复杂度分数。System One 分别输出 `narrativeFocus`、规则圣经、公平推理、逐角色配置、长程成长审计和多方势力红队概率；只有公平推理/盲测或独立多方红队需求进入完整 `writers_room`，严格单主角成长使用 `solo_progression_v1 + light + 对应确定性门禁`。
   - 分诊结果及输入 hash 持久化在 `BlueprintRunRecord`，选定 Pitch 后继续复用，禁止二次纯规则重算覆盖。System One 不可用或置信不足时由作者/模拟作者裁决，不得静默以关键词兜底。
2. **第二级：人类作者 / `SimulatedAuthorAgent` 显式覆盖权**
   - `startRun({ blueprintDepth: "auto" | "light" | "writers_room" })` 与 `selectPitch(..., depthOverride)` 允许人类或模拟作者随时手动升档或降档。

### 11.2 4 岗信息隔离编剧室流程（单写者 + 最多 2 轮硬收敛）
```text
选定 Pitch + 复杂度判定 == "writers_room"
  ▼
[WRITERS_ROOM] (Round 1..2, 硬上限 2 轮)
  1. 总架构师 Showrunner（唯一写者）产出/修订《机制与真相圣经 TruthBibleRecord》
     (coreRuleExploits + sides 双/多方阴谋链 + misdirectionPlan + fairClueLedger + castRoleSlots)
  2. 三路并行、信息隔离专项质询（只读挑刺，无改稿权）：
     - 势力军师 Agent（按 sides 分别独立代入各方立场，专挑己方/敌方降智硬伤与反制招）
     - 盲测侦探 Agent（两步真隔离：Step A 严禁看底牌，仅看公开规则/明面诉求/可见物证做盲推；
       Step B 对照真相圣经客观判定：① 误导生效 misdirectionWorked；② 排除第一印象后公平反推覆盖率 >= 60%）
  3. 收敛条件：盲测侦探双条件通过 (fairPlayPassed) 且 红蓝军师 0 个 blockerFlaws -> 提前收敛；
     否则由 Showrunner 单写者修订（最多 2 轮，防群聊发散）
  4. 作者 / SimulatedAuthor 审阅定版《真相圣经》拍板
  ▼
[EXPANDING_LAYERS + 按 castRoleSlots 批量扩员 20+ 人完整 loadout] ──► SlotGate ──► SampleProse ──► DryRun
```

### 11.3 严格隔离铁律（绝不污染写手窗口）
- 定稿的 `TruthBibleRecord` 随 `BookRoadmap` 落盘 SQLite，**仅向 `OutlineDryRun` 与单章 `Director` 开放**，用于统筹线索投放、误导镜头与势力博弈；
- **`ContextCompiler.compileWriterContext` 严禁将整份 `TruthBible` 注入 `Writer` 窗口**！写手只看当章分镜的 `surfacePresentation` / `underlyingTruth` 边界、多跳 `part_of / belongs_to` 拓扑面包屑与当章出场实体（含配角/势力/概念）的动态结构化 `custom_facet:*` 档案；
- 内置三套严格题材无关的通用节拍原型：**`romance_v1`**（双主角情感慢热与拉扯）、**`general_ensemble_v1`**（多势力群像、规则博弈与智斗对抗）与 **`dialectic_arena_v1`**（固定主舞台多方议会/峰会博弈、概念奇观展示与纯文戏节奏变奏），由 `inferTemplateIdFromSeed` 与 System One（`jev-1.14`）自动路由；
- **Schema-Driven 扩员与可变舞台策略**：`EntityDossierExpander` 根据蓝图注册的任意 `json_object` Facet 动态批量扩展 `faction / character / concept` 实体与 `part_of` 拓扑；`stagePolicy: "rotating_locations" | "anchored_arena"` 允许主会场/法庭等固定主舞台连续驻留并以 `dramaticFocusZone` 防止议程停滞。

---

## 12. v8 架构升级：500+ 章分形骨架、卷/幕滚动闭环与跨模型硬契约（方案 A）

> **状态：已实施并演进至 v8.4（见 12.9 ~ 12.11 节）**
> **问题背景**：此前 v2~v4.5 大纲引擎按 30 章实测打磨，推至 **500~1000+ 章** 时暴露四类结构性缺口：
> 1. **规划层级在 16~30 章后断裂**：立项仅产出前 2~4 幕 `ArcPlan`；全库无卷内滚幕生成器（`saveArcPlans` 无调用方），`startNextVolumeGenesis` 未接入 Host/GUI，`BookRoadmap.phases` 与 `VolumePlan` 在运行时无消费者；
> 2. **滚动排片上下文失明且缺对账闭环**：`ensureRollingOutlineCard` 未注入上幕 `ArcSummary`、近期 `ChapterDigest`、实时 `temporal_facts`、角色 `lifecycle` 及非编剧室伏笔；`ActiveIndex` 误把 `brief.plannedDeltas` 计作已完成；滚动预演失败 2 轮后仍静默落盘；
> 3. **变轨与确定性代码缺陷放大偏差**：`amendment` 跳过门禁且残留旧章卡/旧幕；`arc_plans` 按 `arc_id` 字符串排序（第 10 幕起错乱）；`ArcSizer` 拆幕复制情绪曲线且不拆 `timeSpanBudget`；
> 4. **跨模型一致性脆弱**：规划角色缺少 `pi-schema` 运行时校验与宿主受控词表/ID 注册表，归一化代码用编造默认值静默吞错；滚动排片与单章分镜共用 `director` 角色，且超时重试会静默降档换模型。
>
> **总体方案（方案 A：分形骨架 + 卷/幕滚动闭环 + 硬契约）**：坚持“远粗近细”，不在开书前一次性硬写 500 章细纲，而是补齐 **全书阶段灯塔 → 卷级分形立项 → 卷内滚幕生成 → 幕级章卡预演 → 幕末/卷末确定性对账** 的完整闭环，并以 `pi-schema` 硬校验 + 宿主受控注册表消除多模型方言漂移。

---

### 12.1 核心数据契约升级（`src/domain/`）

#### 1. 确定性可机检起止断言与里程碑（`src/domain/memory.ts`）
将自由文本 `entryStateSnapshot / exitStateSnapshot` 升级为**可由宿主确定性核验**的谓词断言（保持题材无关，全部基于 `TemporalFact` / `EntityLifecycle` / `FacetRegistry`）：

```ts
export interface StatePredicateAssertion {
  id: string;
  subjectId: string;
  predicate: FactPredicate | "lifecycle";
  objectEntityId?: string;
  op: "eq" | "neq" | "gte" | "lte" | "in" | "exists";
  expectedValue: DomainJsonValue;
  /** 人类可读说明，仅用于 Prompt 与 UI 展示，不参与校验 */
  label: string;
}

export interface ArcReconciliationReport {
  arcId: string;
  volumeNumber: number;
  chapterRange: [number, number];
  plannedDeltaCount: number;
  completedDeltaIds: string[];
  missedDeltaIds: string[];
  carryoverDeltas: StateDeltaSpec[];
  predicateResults: Array<{
    assertionId: string;
    passed: boolean;
    actualSummary: string;
  }>;
  timeBudgetDeltaDays: number;
  status: "reconciled" | "carryover_required" | "drift_escalated";
  reconciledAtChapter: number;
  createdAt: number;
}
```

对三层规划对象的增量扩展（全部向后兼容旧库 JSON）：
- **`RoadmapPhase`**：新增 `targetVolumeRange?: [number, number]`、`milestoneDeltas?: StateDeltaSpec[]`、`exitPredicates?: StatePredicateAssertion[]`、`requiredPayoffVaultIds?: string[]`、`timeBudgetDays?: number`。
- **`VolumePlan`**：新增 `phaseIndex?: number`、`milestoneDeltas?: StateDeltaSpec[]`、`entryPredicates?: StatePredicateAssertion[]`、`exitPredicates?: StatePredicateAssertion[]`、`targetArcCountRange?: [number, number]`、`status?: "planned" | "active" | "completed"`。
- **`ArcPlan`**：新增 `arcOrder?: number`（显式单调整数序号，取代字符串排序）、`carryoverDeltaIds?: string[]`、`entryPredicates?: StatePredicateAssertion[]`、`exitPredicates?: StatePredicateAssertion[]`、`reconciliationStatus?: "pending" | "reconciled" | "carryover" | "drifted"`。
- **`ActiveIndexSnapshot`**：新增边界调度信号：
  - `needsArcPlanning?: boolean`（当前卷未结束但 `targetCh` 超出所有已规划 `ArcPlan`）
  - `needsNextVolumeGenesis?: boolean`（`targetCh` 超出当前卷 `chapterRange[1]` 且未达全书 `targetTotalChapters`）
  - `carryoverDeltas?: StateDeltaSpec[]`（上幕未兑现须本幕结转的硬变化）
  - `activePhaseSummary?: string`（当前所属 `RoadmapPhase` 目标与剩余里程碑）

#### 2. 宿主受控 ID 与词表注册表（`OutlineRegistry`，存 `singleton_meta("outline_registry")`）
根治多模型临场发明键名导致跨幕冷却/去重/对账失效：

```ts
export interface OutlineRegistry {
  version: number;
  /** 单调递增 ID 签发游标，由宿主统一分配 */
  counters: {
    deltaSeq: number;
    arcOrderSeq: number;
    predicateSeq: number;
  };
  /** 书级受控重大揭示议题账本（跨幕/跨卷防重播公审） */
  revealTopics: Array<{
    topicKey: string;            // 宿主规范化 key，如 "rev_001"
    canonicalLabel: string;
    relatedForeshadowingIds: string[];
    status: "planned" | "confirmed" | "metabolized";
    confirmedChapter?: number;
  }>;
  /** 书级受控大型公共场面账本（跨幕防同构大场面） */
  setpieces: Array<{
    setpieceKey: string;         // 如 "sp_001"
    canonicalLabel: string;
    volumeNumber: number;
    chapterNumber?: number;
  }>;
  /** 受控签名动作标签集（从题材模板 + 宿主白名单初始化，禁止模型随意造词） */
  allowedActionTags: string[];
  /** 受控冲突形态词表（模板派生 + 显式注册） */
  allowedConflictTypes: string[];
  updatedAtChapter: number;
}
```

**宿主机签发铁律**：
- `arcId` 强制由宿主规范化为 `arc_v{volumeNumber}_{pad2(arcOrderInVolume)}`（如 `arc_v2_03`）；
- `StateDeltaSpec.id` 强制由宿主签发为 `d_v{V}_a{A}_{seq}`（阶段里程碑为 `m_p{P}_{seq}`）；模型在章卡里分配幕级变化时必须精确引用 `availableDeltaIds`，新增本地桥接变化时标 `id: "NEW_LOCAL"` 由宿主统一落号；
- `revealTopicKey` / `setpieceKey` / `signatureActionTags` 优先从 `OutlineRegistry` 选择；模型若声明新议题/新大场面，须通过 `newRevealTopic: { label }` / `newSetpiece: { label }` 显式注册，宿主先用字符串归一化 + 可选 `System One` 语义碰撞检测确认未与既有条目重复后再签发新 key。

#### 3. 铁律显式 Diff 保护（`ConstitutionPatch`）
废除 `amendment` / `inter_volume_genesis` 整对象覆盖 `constitution` 的隐患：

```ts
export interface ConstitutionPatch {
  addWorldLaws?: string[];
  addScaleAnchors?: string[];
  addProtagonistCore?: string[];
  addStyleGuide?: string[];
  addTaboos?: string[];
  addTimedRules?: TimedRuleSpec[];
  /** 删除或改写已有铁律必须显式声明并经人工/模拟作者批准 */
  explicitRemovals?: Array<{
    field: "worldLaws" | "scaleAnchors" | "protagonistCore" | "styleGuide" | "taboos";
    exactText: string;
    reason: string;
    approvedBy: "author" | "simulated_author";
  }>;
}
```

#### 4. 新增独立角色 `outlinePlanner` 与可观测降档控制（`src/domain/config.ts`）
- `AgentRoleName` 新增 `"outlinePlanner"`，专职承担 **卷内滚幕生成（`ArcPlanner`）** 与 **幕级章卡俯瞰排片（`OutlineDryRunner`）**；`director` 仅专注单章分镜。
- `RoleModelProfile` 新增可选字段 `allowFallbackDowngrade?: boolean`（规划类角色 `crystallizer` / `outlinePlanner` / `director` 默认 `false`），彻底废除 `AgentRuntimeInvoker` 超时最后一次静默将 `high -> medium` / `-high -> -medium` 换模型的行为；若显式允许降档，必须在 run 元数据记录 `effectiveModelId / effectiveThinkingLevel / downgraded: true`。

---

### 12.2 状态机完整改造设计（分形三层闭环）

#### 1. `BlueprintRunMode` 与 `BlueprintRunStage` 扩展（`src/domain/pipeline.ts`）
- `BlueprintRunMode` 扩展为：
  `"genesis" | "amendment" | "inter_volume_genesis" | "arc_planning"`
- `BlueprintRunStage` 新增 `"PLANNING_ARC"`（仅用于 `arc_planning` 轻量滚幕流）与 `"RECONCILING_ARC"`（可选显式对账阶段），复用全局 `BLUEPRINT_LOCKED` 互锁与 `staging` 检查点。

#### 2. 四种 `blueprint_runs` 模式的精确流转矩阵

```text
[1] 开书立项 (mode = "genesis")：
    INIT ─► PROPOSING_PITCHES / IDEATING ─► [WRITERS_ROOM] ─► EXPANDING_LAYERS
         ─► SLOT_GATING (校验全书 phases 里程碑 + Vol 1 + Arc 1..2 + OutlineRegistry 初始化)
         ─► SAMPLING_PROSE ─► DRY_RUNNING_OUTLINE (强结构 DryRunChecker v2)
         ─► CRYSTALLIZING ─► REAUDITING_CANON ─► PREFLIGHT_REVIEW ─► COMMITTING_BLUEPRINT ─► COMMITTED

[2] 卷内滚幕 (mode = "arc_planning"，由幕边界自动触发或手动触发)：
    INIT (装配真实 PlanningCanonSnapshot + ArcReconciliationReport)
         ─► PLANNING_ARC (outlinePlanner 基于卷剩余里程碑/结转 Delta/真实 Canon 产出下 1 幕 ArcPlan)
         ─► SLOT_GATING (增量幕门禁：幕长 6..12、时间连续、外键存活、承接 carryoverDeltas)
         ─► DRY_RUNNING_OUTLINE (仅展开新幕章卡 + DryRunChecker v2，失败≤2次局部重修，仍失败进 NEEDS_HUMAN 绝不带病落盘)
         ─► COMMITTING_BLUEPRINT (仅追加新幕与新章卡，0 改动历史幕/铁律，直接 COMMITTED；autopilot/正常连写无需打断人工)

[3] 分形跨卷立项 (mode = "inter_volume_genesis"，由第 V 卷终章完成后自动触发)：
    Volume V 终章 COMMITTED ─► 自动跑卷级 Dreaming(triggerReason: "volume_end")
         ─► 产出 VolumeBalanceSheet (存活核心角色 / 亡者黑名单 / 休眠旧配角 / LongArcVault 待唤醒伏笔 / 近 3 卷 archetypeSignature 黑名单 / 所属下一 RoadmapPhase 里程碑)
         ─► 启动 blueprint_runs(mode = "inter_volume_genesis")：
            INIT ─► PROPOSING_PITCHES (仅针对第 V+1 卷方向与新舞台提案；guided/proposal_first 可由作者拍板，autopilot_test 由 SimulatedAuthor 协商)
                 ─► [可选 WRITERS_ROOM (仅针对 V+1 卷局部阴谋/规则)]
                 ─► EXPANDING_LAYERS (专用 runNextVolumeLayerExpander：严禁重写 Vol 1..V，仅生成 Vol V+1 + 新幕 arc_v{V+1}_01..02 + scopeVolume=V+1 新实体)
                 ─► SLOT_GATING (跨卷增量门禁：校验不复用亡者、唤醒>=1条 LongArcVault、避开近 3 卷原型黑名单、承接上卷末尾故事时间)
                 ─► DRY_RUNNING_OUTLINE (展开新卷前 2 幕章卡 + DryRunChecker v2)
                 ─► CRYSTALLIZING ─► REAUDITING_CANON (强制核对 1..N 全量 Canon)
                 ─► [RESOLVING_CONFLICT] ─► PREFLIGHT_REVIEW ─► COMMITTING_BLUEPRINT (增量合并，严禁覆盖历史卷与 constitution) ─► COMMITTED

[4] 中途设定变更 / 时间漂移变轨 (mode = "amendment")：
    INIT ─► IDEATING ─► CRYSTALLIZING
         ─► SLOT_GATING (增量兼容门禁，仅校验受影响未来卷/幕与 ConstitutionPatch，绝不跑全历史重排)
         ─► REAUDITING_CANON ─► [RESOLVING_CONFLICT (revise_proposal / diegetic_bridge / controlled_rewind_or_retcon)]
         ─► DRY_RUNNING_OUTLINE (强制对 effectiveFromChapter 之后的近期未写幕重新预演章卡)
         ─► PREFLIGHT_REVIEW (展示 ConstitutionPatch diff 与受影响范围)
         ─► COMMITTING_BLUEPRINT (单事务清理 >= effCh 的旧章卡与旧未来幕、应用 ConstitutionPatch、作废陈旧 chapter_runs) ─► COMMITTED
```

#### 3. 单章状态机 `ChapterStateMachine` 与边界自动触发闭环
在 [src/pipeline/chapter-machine.ts](file:///home/orz/project/novetools/src/pipeline/chapter-machine.ts) 中严格收口以下边界流转（严禁继续无纲裸奔）：

1. **`PLANNING_BEAT` 入口前置检查（防断层）**：
   - 读取 `ActiveIndex(chapterNumber - 1)`。
   - 若 `activeIndex.needsNextVolumeGenesis === true`：停止单章推进，抛出或返回显式指引/自动拉起 `volume_end Dreaming -> inter_volume_genesis`（在 `BLUEPRINT_LOCKED` 保护下完成新卷立项后再开新章）。
   - 若 `activeIndex.needsArcPlanning === true`：自动调用 `blueprintMachine.planNextArcInVolume(...)` 生成下一幕 `ArcPlan` 与对应章卡；若 `arc_planning` 经过门禁重修仍失败，将当前 `chapter_run` 转入 **`NEEDS_HUMAN`**，严禁空卡进入 `Director`。
   - 若 `outline_chapter_cards` 缺失当前章卡但目标 `ArcPlan` 已存在：调用 `ensureRollingOutlineCard`；**仅当 `DryRunOutlineReport.passed === true` 时才写入 `outline_chapter_cards`**，连续 2 次不通过直接保存最佳候选进入 `NEEDS_HUMAN`。
2. **`COMMITTING` 落库后置闭环**：
   - **幕末对账（Arc End）**：当 `chapterNumber === currentArc.chapterRange[1]` 时，运行纯确定性 `reconcileArcOutcome(store, currentArc)`：
     - 统计本幕所有 `COMMITTED` 章的 `memoryProposal.observedDeltas`（**绝不计入未核实的 `brief.plannedDeltas`**）；
     - 逐条校验 `currentArc.exitPredicates` 对比当前 `temporal_facts` 与 `entities.lifecycle`；
     - 未达成的 `requiredDeltas` 全量封装为持久 `carryoverDeltas` backlog，禁止一幕 TTL 或条数上限静默销债；`reconciled` 仅允许零未豁免漏项、退出谓词通过且无硬时间漂移。卷末另生成 `VolumeReconciliationReport`，上卷未通过时锁定换卷并进入卷内收束或 amendment。
   - **后台预滚（Lookahead）**：仅在 `chapterNumber === currentArc.chapterRange[1] - 1` 且非卷末时，预检是否已有下一幕；有下一幕则异步预排其章卡（仍遵守 `passed === true` 才落盘）。
   - **卷末闭环（Volume End）**：当 `chapterNumber === currentVolume.chapterRange[1]` 且 `chapterNumber < targetTotalChapters` 时，在提交事件后自动标记/调度 `Dreaming(volume_end)` + `inter_volume_genesis`（可由 `config.genesis.autoAdvanceVolume` 控制自动拉起或挂起待作者点击开新卷）。
   - **时间漂移持久化去重**：`triggeredDriftForArcs` 改写至 `singleton_meta("time_drift_triggered_arcs")`；`diegetic_bridge` 策略落库时必须按实际桥接天数同步重算后续未写幕的 `timeSpanBudget`，禁止留存过期的旧预算继续循环报警。

---

### 12.3 真实 Canon 规划上下文包（`PlanningCanonSnapshot`）

废除 `ensureRollingOutlineCard` 仅传“立项静态快照”的做法。新增确定性装配函数 `ContextCompiler.compilePlanningCanonSnapshot(asOfChapter, targetVolumeNumber)`，专供 `ArcPlanner`、`OutlineDryRunner` 与 `inter_volume_genesis` 消费（默认硬上限 `<= 7500 tokens`，仍属严格 $O(1)$ 常数预算，且按当前卷/章窗裁剪 `keyEventPolicies` 并优先剥离冗余 `milestoneDeltas` 与冗长散文、保底保留核心舞台与角色卡；最终仍超限则明确阻断，禁止返回超预算快照）：

1. **宏观灯塔区**：当前 `RoadmapPhase`（主题、阶段里程碑 Delta 完成状态、终局愿景）+ 当前 `VolumePlan`（卷核心矛盾、高潮目标、剩余未完成 `milestoneDeltas`、卷剩余章数与剩余时间预算）。
2. **近期实况区**：最近 2 幕 `ArcSummaryRecord` + 最近 3~5 章 `ChapterDigestRecord` + 上幕 `ArcReconciliationReport`（重点突出 `carryoverDeltas` 与未通过的 `exitPredicates`）。
3. **当前世界切片**：`ActiveIndex` 核心快照（当前故事日历与精确天数/月份、主角及关键阵营实时位置与核心 `TemporalFact`、`pendingAftershockDebts`、`isolatedGroups`）。
4. **存活且按卷过滤的实体与动态弧线**：
   - 仅包含 `lifecycle === "active"` 且 `(scopeVolume === undefined || scopeVolume === targetVolumeNumber || tier === "protagonist" || tier === "major")` 的角色与舞台；**显式附带 `deceasedEntityIds` 禁用名单**；
   - 核心角色卡附带最新 `WikiPage.personalityPhases` 末条演化注记，不再停留在第 0 章初始态。
5. **全通路伏笔池（解除 `truthBible` 绑定限制！）**：
   - 无论是否启用编剧室，始终按主线优先级、回收窗口和最近触达注入有界热伏笔（`open / hinted`）+ 由 `memory.getLongArcVaultCandidates()` 唤醒的跨卷长线伏笔（含 `expectedPayoffMinChapter..MaxChapter`）；完整集合仍由宿主持久化并用于硬校验。
6. **纠偏与受控词表区**：`NextArcSteeringPatch`、`CanonicalDetailLocks`（Top-20）、未完结 `NarrativeObligation[]`、以及 `OutlineRegistry` 中的可用 `allowedActionTags`、`allowedConflictTypes`、已确认 `revealTopics`、已用 `setpieces` 与近 3 卷 `archetypeSignature` 黑名单。

---

### 12.4 硬契约层：`pi-schema` 校验与 `DryRunChecker v2`

#### 1. 运行时 Schema 强校验（新增 `src/outline/outline-schemas.ts`）
- 使用项目已有依赖 `@earendil-works/pi-schema`（`obj / arr / str / int / num / bool / opt / lit / union`）为所有规划输出定义严格 Schema：
  - `GenesisPitchBatchSchema`
  - `BlueprintLayerDraftSchema`
  - `NextVolumeDraftSchema`
  - `ArcPlanDraftSchema`
  - `OutlineChapterCardsSchema`
- 扩展 `AgentRuntimeInvoker.runIsolatedStructuredJson<T>` 支持可选参数 `validate?: (parsed: unknown) => { ok: true; value: T } | { ok: false; errors: string[] }`：
  - 解析 JSON 后立即运行 `validate`；若缺少必填字段、类型错误或枚举非法，**绝不用默认值静默编造**，而是将具体路径级错误（例如 `cards[3].openingMode 必须是 mid_action|dialogue_cut_in|aftermath_cut|slice_of_life_detail 之一`）拼入纠错 Prompt 自动重试（最多 `maxJsonAttempts = 3` 次）。
- **彻底清理 `genesis-roles.ts` 归一化中的伪造兜底**：
  - 删除 `day = defaultStartDay + idx * 3`、`idx % 4` 轮转 `openingMode / endingMode`、`conflictType ?? "日常情感互动"`、`plannedDeltas: []` 等静默填假值逻辑；
  - 提示词示例改为**中性占位 + 动态注入当前书真实 `FacetRegistry` 有序枚举与真实 `entityId / stageId`**，删除 `"strangers" -> "curious_spark"` 等非法硬编码示例。

#### 2. `checkOutlineDryRun v2` 新增 6 项硬结构校验（`src/outline/dry-run-checker.ts`）
在保留原有 25 条节奏/冷却规则的基础上，新增 6 条 `severity: "blocker"` 级结构一致性硬检查：

| 规则 ID | 校验内容 | 根治的问题 |
| :--- | :--- | :--- |
| **`CARD_CHAPTER_COVERAGE`** | 章卡必须 100% 连续覆盖 `targetArcs` 每个 `chapterRange[0]..chapterRange[1]`，禁止缺章、重章或越界 | 防模型输出截断少卡或章号错乱 |
| **`ENTITY_AND_STAGE_FOREIGN_KEY`** | `stageId` 须存在于 `stageCatalog / location entities`；`participantIds / focusCastIds / povEntityId / delta.subjectId` 须存在于实体库且 **`lifecycle !== "deceased"`** | 防幻觉编造 ID 或把死人排进新幕 |
| **`DELTA_STATE_CHAIN_AND_FACET_ENUM`** | 当 `delta.dimension === "facet"` 时，`facetKey` 须在 `FacetRegistry` 中注册，且 `fromState / toState` 必须属于其 `orderedValues`（或合法数值步长内）；同实体同维度跨章 `fromState` 须与前章 `toState`（或入幕真实 Canon 状态）连续 | 防跨模型自造非法档位与状态断链 |
| **`ARC_REQUIRED_DELTA_ALLOCATION`** | 本幕 `requiredDeltas` + 上幕 `carryoverDeltas` 必须被分配进章卡；按 ID 或主体、维度、Facet、目标对象、`toState` 完整签名匹配，禁止只凭同主体同维度放行 | 打通幕级 Delta、章卡与真实目标状态映射 |
| **`NARRATIVE_FOCUS_BREACH` / `DELTA_SUBJECT_NOT_PRESENT`** | `single_protagonist` 必须使用主角主视角；关键 Delta 的人物主体必须列入 `participantIds / focusCastIds`，禁止由背景群演代替执行 | 将单主角契约和行动者在场性变成确定性门禁 |
| **`CONTROLLED_KEY_CROSS_ARC_DEDUP`** | `revealTopicKey` 不得命中 `OutlineRegistry.revealTopics` 中已 `confirmed / metabolized` 的议题；`setpieceKey` 不得命中本卷已用大场面 | 跨幕防重播公审与大场面复读 |
| **`VOLUME_HORIZON_AND_MILESTONE_BOUND`** | 末章 `targetStoryTime.day` 不得越界当前卷 `timeSpanBudget` 硬上限；到期 `NarrativeObligation` 与近窗 `LongArcVault` 伏笔必须被排入或显式登记延期理由 | 防止局部排片拖垮全卷时间与主线节奏 |
| **`DUPLICATE_WORKING_TITLE`** | 校验本批与前文已提交/已预演所有章卡的 `workingTitle` 唯一性 | 杜绝跨幕/跨卷章节重名 |
| **`PARALLEL_CUTAWAY_PROTAGONIST_LEAK` & `ISOLATED_ZONE_TELEPORT` & `MISSING_STAGE_ZONE_GROUP`** | 当本书声明了 `>=2` 个可选通用 `zoneGroup`（如 `hub` vs `world_vN`）时，任何活跃/新增舞台缺失 `zoneGroup` 直接硬拦截；跨隔离域的 `parallel_cutaway` 严禁塞入主角；非平行视角跨区切换必须在前一章（出发章）或本章（到达章）存在主角 `location` 迁移 Delta（单域题材零误伤） | 根治漏标隔离域绕过防线及封闭副本/孤岛双向空间瞬移穿帮 |
| **`CONTINUOUS_CLUSTER_DAY_GAP` / `SAME_DAY_PERIOD_REGRESSION` / `ROUTINE_SKIP_SCALE_ANOMALY`** | **尺度自适应时间语义校验（无硬编码天数上限）**：`time_jump_montage` 永不封顶（全面兼容修仙/跨世代数十年大跳步）；`continuous_cluster` 跨天上限 `<= 2` 天且同日 `periodOrder` 单调不倒退；`routine_skip` 仅相对**本幕自身平均日步速**（`arcBudgetDays / arcSpan`）拦截伪装成日常过渡的异常时间黑洞 | 杜绝连续动作硬跨半月、同日夜→晨倒流与卷末非蒙太奇跳步拉爆预算，同时绝不误伤长跨度题材 |

---

### 12.5 确定性历史 Bug 清零清单（P0 优先落地）

| 文件 | 现存缺陷 | 确定性修复方案 |
| :--- | :--- | :--- |
| [src/storage/sqlite-store.ts](file:///home/orz/project/novetools/src/storage/sqlite-store.ts) | `getArcPlans` 按 `arc_id ASC` 字符串排序，`arc_1_10` 排在 `arc_1_2` 前 | 按 `volume_number ASC` 读取后按 `arc.arcOrder ?? arc.chapterRange[0]` 数值排序；同时提供 `deleteFutureArcPlans(fromChapter)`、`deleteFutureOutlineCards(fromChapter)` |
| [src/outline/arc-sizer.ts](file:///home/orz/project/novetools/src/outline/arc-sizer.ts) | 拆幕时 `emotionCurve.slice(0, len)` 复制第一段；不拆 `timeSpanBudget`；缩幕导致卷尾空白 | 按 `curveOffset` 顺序切片 `emotionCurve`；按各分片章数比例线性拆分 `timeSpanBudget`（严格连续）；缩幕时绝不修改历史幕，剩余卷空间交由 `ArcPlanner` 后续滚幕填补 |
| [src/memory/active-index.ts](file:///home/orz/project/novetools/src/memory/active-index.ts) | 把 `chRun.brief.plannedDeltas` 计入已完成；无匹配幕时退回最后一幕 | 仅认 `chRun.memoryProposal.observedDeltas`（带 `plannedDeltaId`）为已完成；无匹配幕/卷时输出 `needsArcPlanning` / `needsNextVolumeGenesis` 信号而非伪造剩余 0 章 |
| [src/pipeline/chapter-machine.ts](file:///home/orz/project/novetools/src/pipeline/chapter-machine.ts) | `ensureRollingOutlineCard` 失败 2 次仍落盘并静默继续；`triggeredDriftForArcs` 仅存内存 | 仅 `report.passed === true` 时落盘章卡，否则保存最佳候选并转入 `NEEDS_HUMAN`；`triggeredDriftForArcs` 持久化到 `singleton_meta` |
| [src/storage/commit-coordinator.ts](file:///home/orz/project/novetools/src/storage/commit-coordinator.ts) | `amendment` 不清理旧章卡和旧未来幕、整对象覆盖 `constitution`；`inter_volume_genesis` 覆盖旧卷 | `amendment` 事务内删除 `>= effCh` 旧章卡与旧未来幕，对 `constitution` 仅应用显式 `ConstitutionPatch`；`inter_volume_genesis` 严格只增不改历史卷/幕与 `constitution` |
| [src/pipeline/blueprint-machine.ts](file:///home/orz/project/novetools/src/pipeline/blueprint-machine.ts) | `amendment` 跳过 `SLOT_GATING` / `DRY_RUNNING_OUTLINE` 且把历史幕送进 `ArcSizer`；`startNextVolumeGenesis` 未暴露到 Host/RPC | `amendment` 强制走增量 `SLOT_GATING` + 受影响未来幕 `DRY_RUNNING_OUTLINE`（历史幕只读保护）；在 `BlueprintControllerFacade`、`engine-host.ts`、`rpc-router.ts` 正式暴露 `startNextVolumeGenesis` 与 `planNextArcInVolume` |

---

### 12.6 模型分层与两阶段测试配置策略

本项目最终面向**多模型组合生产**（不同环节发挥各家模型所长），但架构改造与高频长程压测阶段必须严格控制 API 成本。基于项目现有 `.nove/config.json` 中已配置好的 `opencode-go` 通道，执行**两阶段模型策略**：

#### 阶段 A：开发调试与 500 章骨架压测期（全链路低成本基准：`opencode-go/deepseek-v4.1-flash`）
在开发与回归验证阶段，将全部生成与规划角色统一切换至 `opencode-go` 的 `deepseek-v4.1-flash`，配合已有的 `qwen3-embedding-8b` 与 `jev-1.14`（极低延迟与极低成本），快速暴露并打磨 `pi-schema` 硬校验、受控注册表、跨幕/跨卷状态机流转：

```json
{
  "roles": {
    "ideation":        { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "low",    "temperature": 0.7,  "allowFallbackDowngrade": false, "cacheRetention": "short" },
    "simulatedAuthor": { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "medium", "temperature": 0.5,  "allowFallbackDowngrade": false, "cacheRetention": "none"  },
    "crystallizer":    { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "high",   "temperature": 0.15, "allowFallbackDowngrade": false, "cacheRetention": "none"  },
    "outlinePlanner":  { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "high",   "temperature": 0.2,  "allowFallbackDowngrade": false, "cacheRetention": "none"  },
    "canonReAuditor":  { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "high",   "temperature": 0.1,  "allowFallbackDowngrade": false, "cacheRetention": "none"  },
    "director":        { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "medium", "temperature": 0.25, "allowFallbackDowngrade": false, "cacheRetention": "none"  },
    "writer":          { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "low",    "temperature": 0.8,  "maxTokens": 16384, "cacheRetention": "none" },
    "styleEditor":     { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "low",    "temperature": 0.25, "maxTokens": 32768, "cacheRetention": "none" },
    "auditor":         { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "medium", "temperature": 0.1,  "cacheRetention": "none" },
    "extractor":       { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "low",    "temperature": 0.1,  "cacheRetention": "none" },
    "dreamer":         { "provider": "opencode-go", "modelId": "deepseek-v4.1-flash", "thinkingLevel": "medium", "temperature": 0.2,  "cacheRetention": "none" }
  }
}
```

> **使用方式**：`.nove/config.json` 中已存在 `providers["opencode-go"]`（含 `baseUrl`、`apiKey` 与 `x-opencode-session` 请求头），开发联调时直接将上述 `roles` 段覆盖或通过测试配置副本加载即可；`embedding` 与 `decision`（`jev-1.14`）保持不变。

#### 阶段 B：多模型组合验收与跨模型等价性回归矩阵
当阶段 A 确认 500 章分形骨架与硬契约 100% 稳定后，切换回多模型组合生产配置并跑**同输入跨模型一致性压测**：

| 职责分层 | 多模型组合测试配置 | 硬契约保障的一致性底线 |
| :--- | :--- | :--- |
| **顶层规划与架构组**（`crystallizer` / `outlinePlanner` / `canonReAuditor` / `dreamer`） | 对比组 1：`glm-5.3` (`high`)；对比组 2：`deepseek-v4.1-flash` (`high`)；对比组 3：异构强推理模型 | 同一 `PlanningCanonSnapshot` 输入下：Schema 校验通过率 `100%`、外键存活率 `100%`、Facet 枚举越界 `0`、幕级 Delta 分配覆盖率 `100%`、宿主签发 ID 一致 |
| **单章分镜与审校组**（`director` / `auditor` / `extractor`） | `glm-5.3`（分镜/精审）+ `deepseek-v4.1-flash`（快抽/中审）组合测试 | 下游 `Director` / `Extractor` 仅消费宿主受控 ID 与枚举，解耦上游规划模型方言 |
| **正文创作与修文组**（`writer` / `styleEditor`） | `writer: deepseek-v4.1-flash`（或其他文风向模型）+ `styleEditor: hy4-flash` | 严格服从通过 `DirectorBriefGate` 的分镜备忘与安全局部替换阀 |
| **异构三席盲审团**（`evaluation.judges`） | 保持现有三席异构：`glm-5.3-flash`（法医）+ `deepseek-v4.1-flash`（考据）+ `mimo-v2.6-flash`（老书虫） | 客观三层量化 + 木桶封顶律 |

---

### 12.7 分阶段可执行实施路线与验收清单

建议拆分为 **4 个独立可验证的工程批次**，每批均须通过 `pnpm typecheck`、`pnpm build` 与对应自动化测试后再进下一批：

| 批次 | 目标 | 涉及核心文件 | 验收标准 |
| :---: | :--- | :--- | :--- |
| **Batch 1 (P0)** | **确定性缺陷清零与持久化安全** | `src/storage/sqlite-store.ts`、`src/storage/commit-coordinator.ts`、`src/outline/arc-sizer.ts`、`src/memory/active-index.ts`、`src/pipeline/chapter-machine.ts`、`src/pipeline/blueprint-machine.ts` | ① `arc_1_1`..`arc_1_15` 排序严格按章号递增；② `ArcSizer` 拆幕后情绪曲线与时间预算连续无复制/无断层；③ 仅 `observedDeltas` 计入已完成；④ 滚动预演失败严格进 `NEEDS_HUMAN` 不脏写章卡；⑤ `amendment` 清理 `>= effCh` 旧卡旧幕且不静默覆盖 `constitution` |
| **Batch 2 (P0)** | **`pi-schema` 硬契约 + `OutlineRegistry` + `outlinePlanner` 独立角色** | `src/domain/config.ts`、`src/domain/memory.ts`、`src/outline/outline-schemas.ts`（新）、`src/outline/registry.ts`（新）、`src/agents/agent-invoker.ts`、`src/agents/roles/genesis-roles.ts`、`src/app/config-loader.ts` | ① 规划输出 100% 过运行时 Schema 校验；② 废除归一化编造默认值；③ `deltaId / arcId / revealTopicKey / setpieceKey` 由宿主统一签发管理；④ 禁止静默降档；⑤ `opencode-go/deepseek-v4.1-flash` 单模型跑通开书立项全链路 |
| **Batch 3 (P1)** | **方案 A 分形闭环（`ArcPlanner` + 幕末对账 + `inter_volume_genesis` 全接线 + `DryRunChecker v2`）** | `src/context/compiler.ts`、`src/outline/dry-run-checker.ts`、`src/outline/reconciler.ts`（新）、`src/pipeline/blueprint-machine.ts`、`src/pipeline/chapter-machine.ts`、`src/domain/host.ts`、`src/app/engine-host.ts`、`src/gui/rpc-router.ts` | ① 新增 `arc_planning` 滚幕流与 `PlanningCanonSnapshot`（恒定 O(1) 硬上限，v8.4 校准为默认 `<= 7500 tokens`）；② 幕末自动产出 `ArcReconciliationReport` 并结转 `carryoverDeltas`；③ 卷末自动/可触发 `Dreaming(volume_end) -> inter_volume_genesis`；④ `DryRunChecker v2` 全部 6 项硬结构校验生效 |
| **Batch 4 (P2)** | **500 章零正文高速骨架压测 + 多模型组合等价性验收** | `scripts/` 压测脚本（使用 `opencode-go/deepseek-v4.1-flash` 跑 500 章骨架模拟 + 抽样多模型组合连写） | ① **500 章离线骨架推演（~6 卷 × ~50 幕，跳过 Writer 正文生成、用确定性桩模拟章提交与状态演化）**：零断层、零亡者复活、零非法枚举、零跨卷时间塌缩、卷间 `LongArcVault` 唤醒率 `100%`、无同构原型连续撞车、`PlanningCanonSnapshot` Token 体量在第 10 章与第 480 章维持同一量级；② **多模型组合回归**：同一输入在 `deepseek-v4.1-flash` 与 `glm-5.3` 规划模型下均达到 100% 硬契约合规与对账一致 |

---

### 12.8 题材工艺按需 Skill 体系（Genre Craft Skills · Phase 1）

为守住核心引擎“题材无关”红线，同时补足特定题材（如多世界快穿搜打撤、可持续规则怪谈、硬核赛博、多方公平悬疑）的深度排片与写作工艺，v8 新增 **`src/skills/`** 模块与声明式 Skill 目录 **`skills/genres/<skill-id>/SKILL.md`**（支持 `.nove/skills/genres/` 项目级覆盖）：

1. **四阶段精准切片（防 Context Rot）**：每个 `SKILL.md` 由轻量 frontmatter（`id` / `name` / `scope: structure | flavor` / `summary` / `triggers` / `maxSliceTokens`）和 `## genesis`、`## planning`、`## writing`、`## audit` 四个 H2 切片构成。`GenreSkillRegistry.compilePhaseGuidance` 仅向当前阶段角色注入对应切片并强制总 Token 上限（默认 `<= 550~700 tokens`），绝不整包倾倒。
2. **组合上限与冲突优先级**：每本书最多激活 `1 个 structure 主结构 Skill + 2 个 flavor 风味 Skill`（持久化在 `AuthorProfile.activeSkillIds`），并支持卷级临时风味挂载（`VolumePlan.volumeSkillIds`，切卷自动卸载防串味）；冲突优先级固定为 `author_given 硬约束 > Constitution > 书级主 Skill > 卷级/辅 Skill`。
3. **立项目录选型与全链路接线**：
   - `GenesisPitchGenerator` 仅接收精简 Skill 目录（`renderCatalogForSelection()`）并在提案中产出 `recommendedSkillIds`，支持作者/调用方通过 `startRun({ skillIds })` 或 `startNextVolumeGenesis({ volumeSkillIds })` 显式锁定。
   - `BlueprintLayerExpander` 注入 `genesis` 切片；`PlanningCanonSnapshot` / `ArcPlanner` / `OutlineDryRunner` / `NextVolumeLayerExpander` 注入 `planning` 切片；`ContextCompiler.compileWriterContext` 注入 `writing` 切片；`Auditor` 注入 `audit` 切片。
4. **首批内置 Skill**：`multiverse-extraction`（多世界快穿搜打撤）、`rule-horror`（可持续规则怪谈）、`cyber-noir`（硬核赛博黑色现实）、`ensemble-mystery`（多方智斗公平悬疑）。

---

### 12.9 v8 落地验收实测基线（T-05 300 章零正文全链路实跑）

在完成 Batch 1–3 与 Genre Craft Skills Phase 1 后，使用 `opencode-go/deepseek-v4.1-flash`（规划角色 `high` 思考）对新版 T-05（300 章分形跨卷版，激活 `["multiverse-extraction", "ensemble-mystery"]`）完成全量 300 章零正文骨架实跑，并在实跑中顺手清零了 7 处超长篇边界缺陷（`commitChapterRun` 回写 `memoryProposal`、`carryoverDeltas` 全量持久 backlog、`startNextVolumeGenesis` 强绑定 `BookRoadmap.phases` 与实时天数对齐、`entities` 表持久化 `gender`/`scope_volume` 与同名去重、`runOutlineDryRunner` 合并新卷增量实体并过滤休眠旧舞台、`zoneGroup` 出发/到达双章迁移放行、`ENUM_HINTS` 伏笔类型纠错）：

- **覆盖与结构**：`300 / 300` 章（缺章 `0`、重名 `0`）、`7 卷 34 幕`（6 个 45 章异质小世界 + 第 7 卷 30 章残响港总清算，幕序错乱 `0`）、故事时间 `Day 1 -> Day 900`（时间倒退 `0`）。
- **抗腐烂 O(1) 曲线**：`PlanningCanonSnapshot` 从 Ch.37 `9476 tokens` → Ch.153 `9334 tokens` → Ch.199 `9313 tokens` → Ch.289 `9362 tokens` → Ch.295 `9746 tokens` 保持水平恒定；全书 152 实体中 119 个历史小世界实体已归档 `dormant`，末章常驻活跃仅 33 个；受控注册表签发 Delta `453`、受控揭示 `61`、受控大场面 `60`。
- **实测耗时与成本基线（`deepseek-v4.1-flash` `high`）**：有效落库耗时约 `5.93 小时`（21,364s，约 `71.2s/章`），估算有效消耗约 `4.0M ~ 4.56M tokens`（最后完整连续段 Ch.181..300 共 120 章精确落盘：`9735.7s`、`73` 次调用、`2,078,620 tokens`，约 `17.3k tokens/章`）。

---

### 12.10 三路交叉审计后的 P0 + P1 工业级加固（v8.1）

针对 300 章 T-05 实跑后的三路独立交叉审计（硬逻辑、叙事质量、红队证伪），在保持核心引擎严格题材无关的前提下落地五项结构性加固：

1. **多隔离域完备性门禁（P0-1）**：一旦某书激活多区域隔离（`stageCatalog` 含 `>=2` 个不同 `zoneGroup`），在 `inter_volume_genesis`、`arc_planning` 的 `SLOT_GATING` 以及 `DryRunChecker v2`（`MISSING_STAGE_ZONE_GROUP`）三级联防拦截缺失 `zoneGroup` 的新增/出场舞台，彻底堵死跨卷漏标绕过瞬移防线的漏洞（单域作品零影响）。
2. **全生命周期实体治理与枢纽安全归档（P0-2）**：
   - `commitBlueprintRun` 与 `planNextArcInVolume` 升级为覆盖 `active + dormant + deceased` 全生命周期的 `canonicalName` 同名去重（命中 `dormant` 复用既有 ID 激活，命中 `deceased` 直接拦截复活）；
   - `SLOT_GATING` 强制校验新增 `character` 的 `gender` 非空（同时修复 `arcPlanOutputSchema` 中 `artifact` 枚举与角色模板示例）；
   - `scopeVolume` 改为**枢纽安全策略**：`hub/outer_hub` 舞台及锚定枢纽的实体保持全局跨卷常驻，非枢纽 `location / faction / artifact / supporting / minor` 统一打上当前卷 `scopeVolume` 并在卷末完整归档休眠。
3. **尺度自适应时间语义与实测天数回写（P0-3）**：
   - 严禁对单章写死固定天数上限——`time_jump_montage` 永不封顶以原生支持修仙/跨世代数十年跨越；
   - `continuous_cluster` 强约束 `<= 2` 天且同日 `periodOrder` 单调不倒退；`routine_skip` 仅相对当前幕自身预算步速（`arcBudgetDays / arcSpan`）拦截异常跳步；
   - 新增 `syncVolumeActualEndDay(volumeNumber, actualEndDay)`，在卷末回写 `actualEndDay`（保留原始 `plannedExpectedEndDay`），并在 `buildVolumeBalanceSheet` 中按剩余总天数对剩余卷做平滑重分配（`recommendedTimeSpanDays`），杜绝单卷尾爆表后把尾卷压成畸形长跨度。
4. **开放式数据驱动跨卷反同构黑名单（P1-1，无固定枚举）**：
   - 废除封闭枚举限制，改为纯代码模块 `src/outline/pattern-blacklist.ts`：每卷结束后自动从该卷全部章卡中提取高频机制/战术词（`highFreqMechanicTerms`，过滤停用词与实体专名），与本卷开放描述的 `coreResolutionPattern` / `climaxMechanism` 合并写入 `VolumeSummary.archetypeSignature`；
   - 下一卷立项时将前 3 卷“已写黑名单”注入 `NextVolumeLayerExpander`，并由 `SLOT_GATING`（`evaluateVolumePatternOverlap`）校验新卷必须声明实质 `differentiationNote` 且不得与上一卷高频机制词重叠 `>= 2` 项。
5. **`LongArcVault` 公平轮转与 `llm_usage_ledger` 持久账本（P1-2）**：
   - `getLongArcVaultCandidates` 结合近期卷已唤醒伏笔集合（`recentlyAwakenedIds`）、回收窗逼近度与最久未推进时间做公平轮转，杜绝跨卷反复抽中同一批早年伏笔；
   - SQLite 新增 `llm_usage_ledger` 表（经 `engine-host.ts` 监听 `AgentRuntimeInvoker.onUsage` 自动落盘单次 `role / provider / model_id / duration_ms / input / output / total_tokens`），支持跨断点/重启精确统计全书规划与创作总成本。





---

### 12.11 语义正则退场、宿主状态机与提交前验收（v8.4）

本轮不再让自由长句或词表正则承担叙事事实判断。保留 ID/JSON/引文/标点与客观文本统计正则，但题材路由、揭示、生死、关系、动作和道具状态必须来自结构字段或 System One 候选归一；未知模板禁止回退 `romance_v1`，旧自由时间解析仅用于迁移。

规划层级严格守住“全书 Roadmap → 当前卷 → 幕 → 轻章卡 → Director 分镜”的职责边界，采用**宿主当状态机、模型做编剧**原则：

1. **宿主状态机接管前态与轨道主键**：大纲章卡只要求模型声明目标状态增量（`toState / toStateKey`、`costOrTrigger` 与 `trackKey`），前态 `fromState / fromStateKey` 由宿主状态机基于历史章卡与既有 Canon 逐章自动回填并做单调性与合法性校验（严禁模型手工默写前态制造自激链断裂）。`relationship` 强制填写 `objectId + facetKey`（相遇历史 `acquaintance` 与动态信任 `trust` 等严格分轨）；`knowledge/belief` 主键固定为 `(dimension, subjectId, trackKey)`；`facet` 主键固定为 `(subjectId, facetKey)`。
2. **人物认知单源化 + 读者轨独立防重播**：人物对任何主题的认知进度统一以 `plannedDeltas(dimension="knowledge")` 为唯一权威源，宿主按 `aware→noticed / suspected|believed→interpreted / confirmed→confirmed` 自动派生 `revealTopics[].characterStages`；`revealUpdates` 只管理**读者轨**（`topicKey + readerStageAfter`），彻底消除双写失同步。同一主题可继续在不同人物身上知情，但读者已确认的真相严禁退回公审。
3. **微观执行留给 Director，大纲期靠独立幕末复核 + 字段级 Patch 兜底**：大纲章卡不再内嵌 `planningEvents` DAG、`actorDecisions` 四选项决策树或 `keyEventRealization` 6 字段外键链，仅保留轻量 `requiresCharacterSim`、`shockType`、`keyEventKey` 与 `keyEventBeatNote`。单幕内生成采用**有界多轮会话（`ScopedAgentSession`）**吃满 Prompt Cache（含开书 `LayerExpander` 2 轮拆解与单幕 4 章/批生成，失败重试自动回滚脏轮次）。

所有 genesis / inter_volume_genesis / arc_planning 候选统一经过 `src/pipeline/outline-candidate-gate.ts`，Lookahead 也复用同一验收，且**确定性结构预算与独立语义预算分离**：

`候选归一（空池跳过 System One、按 dimension 分池并携带 toState/summary、同幕顺序去重、new_topic 仅在 <0.55 告警） → 宿主状态机回填与纯函数投影（含跨幕 historicalCards 解锁受限舞台与种子事实回填） → 7 大确定性硬校验（专享 ≤3 轮同会话字段级 Patch 清零 blocker 与不可驳回 warning；滚动单章链路 ≤2 轮） → 独立幕末五靶点语义复核（注入宿主编译的世界与知情快照、反派档案与 diegeticGrammar 行动契约，含 world_medium_drift，严守大纲粒度边界） → 独立干净 Patcher 字段级修复（Blueprint 专享 ≤4 轮复核 / 3 轮 Patch，可见违规章及邻接章完整 JSON 并同步修改 summary/toState/costOrTrigger/stageId，禁止盲修、整章重写或浅合并复活旧字段） / NEEDS_HUMAN`

候选 cards hash 变化必须重审，storage 提交层最后校验。人工 override 只针对当前 warning fingerprint 留痕，blocker 不可豁免；T-07 严格模式不允许 override，审计不可用也不放行。

纯规划压测使用 `OutlineProjectionState` 而非正式章节提交：`plannedDeltas` 只能形成 `projectedDeltas`，不得冒充 `observedDeltas` 或写入 `chapters/chapter_runs/temporal_facts`。projection 同样保存在 SQLite 并带每章 runId，供后续滚幕和对账只读使用；最终报告同时查询正式表，验证 projection 未污染正文 Canon。

开书与跨卷仍预建前两幕，但只让首幕先提交；第二幕在正文执行前通过独立 `arc_planning` 生成，不再把两幕合并成一次门禁。Schema 前仅做纯形态容错（大小写、空白、单值转数组与明确包装拆包），禁止编造语义兜底（如拿章摘要强填 `costOrTrigger` 或跨轮浅合并复活已删字段），Schema 校验失败时保留诊断 payload 片段便于定位。

---

## 13. 大纲低成本去单调、世界内生语法防串味与适度释放（v8.5）

> **状态声明**：本节中 **13.2（Step 1：9 引擎 / 3 宏观族冲突轮换 + `diegeticGrammar` 世界内生语法 + Stage 2 `world_medium_drift` 反串味与非调查幕松绑审计）已代码落地**（大纲状态机离线单测 **32/32** 通过）；**13.3（适度释放 A/B）、13.4（外部种子注入 Step 2/3）与 13.5（P2 按需重反转）仍为规划待实现项**。

### 13.1 问题定位：单调同构 + 现代金融/赛博先验串味

在 v8.4 解决长程事实一致性与 O(1) 规划扩展后，跨卷实测（T-07 前 4 卷 162 章）暴露出两项相互叠加的内容体验瓶颈：

1. **换词不换骨的“冲突引擎单调”**：v8.1 已落地的 `pattern-blacklist.ts` 负责拦截相邻卷高频表层机制词重叠，但模型仅靠替换表层名词（例如卷 1“票根 / 旧账” → 卷 2“三驿 / 回执” → 卷 3“留样柜 / 批号” → 卷 4“转签簿 / 活印槽”）即可绕过词面去重，连续 16+ 幕停留在同一套查账取证流程。
2. **大模型先验串味与规划层质感断线**：推理大模型在开放规划下自带强烈的现代金融/供应链合规/软件工程先验（如在传统修真世界自动冒出“三方联保赔付、寒髓配额合同、批号留样、远程登簿、转签节点套利”）；而此前 `ReaderContract.worldMediumAnchor` 仅传给了正文层（`Director` / 正文 `Auditor`），规划层缺失世界观质地约束。
3. **阶段优先级取舍**：
   - **P0（主战场 · 已接入主干）**：14B 专用文风混合渲染闭环（见 `docs/16`、`docs/18` 与已落地的 `docs/19-hybrid-style-renderer-pipeline.md`）。
   - **P1 Step 1（已落地，零额外 LLM 调用）**：用纯代码确定性冲突引擎与宏观族轮换冷却 + 每书开书锚定的世界内生语法 `diegeticGrammar` + 复用 Stage 2 独立语义复核的反串味/松绑审计，从底座根治单调与串味。
   - **P1 Step 2/3（待实验）**：在 Step 1 地基之上，先用经典真人“去专名化冲突核种子库”做免训练上下文抽卡 A/B，确有必要时再验证 14B 情节种子 LoRA（只吐原生局势种子、绝不参与结构规划）。
   - **P2（按需选配，不做默认全书必跑）**：重型惊喜反转套件（`TwistPlan` + 盲测读者预测器 + 对手独立回合）。

### 13.2 P1 Step 1（已实现，零额外 Token）：冲突引擎双层轮换 + `diegeticGrammar` 反串味闭环

落地于 `src/outline/conflict-engine.ts`、`src/domain/memory.ts`、`src/outline/outline-schemas.ts`、`src/outline/slot-gate.ts`、`src/context/compiler.ts`、`src/pipeline/blueprint-machine.ts`、`src/agents/roles/genesis-roles.ts` 与 `src/agents/roles/evaluation-roles.ts`：

1. **9 类通用冲突引擎 × 3 大宏观族 + 结局极性（100% 题材无关）**：
   - **智谋文斗族（`cerebral`）**：`investigation`（调查取证）、`negotiation_politics`（博弈谈判）
   - **行动奇观族（`kinetic`）**：`survival_escape`（绝境求生）、`infiltration_heist`（潜入夺物）、`defense_escort`（据守护送）、`expedition_discovery`（未知探索/奇观）、`direct_confrontation`（正面交锋/强敌破局）
   - **竞逐情感族（`character_arena`）**：`trial_competition`（试炼大比/技艺竞逐）、`relational_dilemma`（关系抉择/信念升温或撕裂）
   - 配套 `ArcPlan.protagonistOutcome`（`decisive_win | costly_advance | partial_setback | strategic_retreat`），避免整卷清一色“憋屈惨胜”或“无脑平推”。
2. **三道纯代码确定性冷却门禁（开书 / 跨卷 / 卷内 `SLOT_GATING`）**：
   - **幕间硬冷却**：默认相邻两幕不得复用同 `conflictEngine`（`romance_v1` 放宽 `relational_dilemma` 至连用 2 幕）；开书与跨卷前两幕严禁相同，新卷首幕不得复用上卷尾幕引擎；
   - **宏观族连发封顶（`maxConsecutiveSameFamily = 2`，`dialectic_arena_v1` 为 `3`）**：根治 `investigation ↔ negotiation_politics` 二人转，连写 2 幕智谋文斗后第 3 幕数学上强制跳入行动奇观族或竞逐情感族；
   - **卷内多样性与跨卷主引擎轮换**：单卷 `>= 4` 幕至少覆盖 `>= 3` 种引擎、`>= 2` 个宏观族、且卷末幕校验 `protagonistOutcome` 不得全卷单一；新卷 `primaryConflictEngine` 不得复用上卷主引擎，且不得连三卷同属一宏观族。
3. **世界内生语法 `diegeticGrammar` 与 `worldMediumAnchor` 规划层全程透传**：
   - `ReaderContract.diegeticGrammar` 在开书立项时由每本书按自身题材钉死三项结构化锚点（经 `evaluateGenesisSlotGate` 强校验）：`nativeConflictVehicles`（`>=2` 类本世界正统冲突与博弈载体）、`anachronismBlacklist`（`>=1` 类严禁乱入的跨界/现代串味语域如现代金融联保套利/工商批号留样/赛博工程节点）、`nativeBreakthroughPath`（本世界正统突破路径）；
   - `PlanningCanonSnapshot` 永久携带 `worldMediumAnchor`、`diegeticGrammar` 与 `conflictEngineGuard`（不被预算压缩裁剪），同步喂给 `ArcPlanner`、`NextVolumeLayerExpander`、`OutlineDryRunner` 与 `OutlineCardPatcher`，并清理内部提示词里的金融/企业诱导词（如将 `《资产负债表》` 改为 `《前卷因果与状态交接单》`）。
4. **复用 Stage 2 独立语义复核做“反串味 + 反贴标 + 非调查幕松绑”（零额外 LLM 调用）**：
   - `PlanningSemanticIssue.category` 新增 `world_medium_drift`，将本幕行动契约（`renderArcTextureAndEngineContract`）注入 `runPlanningSemanticAudit`：
     - 拦截违背 `anachronismBlacklist` 的金融/赛博/工商串味，以及标了探索/斗法/求生却把高潮写回查账核印的“挂羊头卖狗肉”；
     - 同时反向给非调查幕松绑：严禁审计员用“缺少书面凭证/签字手续”挑刺探索奇遇、斗法与情感幕，拆除迫使模型退回查账安全区的激励陷阱。

### 13.3 P1-2（300 章基线后 A/B 验证，待实现）：“事实从严、叙事从宽”的适度释放

一致性只依赖于宿主状态机的**事实不变量**，而不依赖于“模型必须边构思边手写重 JSON 记账”。在 300 章结构化基线定型并经作者确认修订对应铁律条款的前提下，分三层重构约束梯度并做单卷 A/B 对照：

| 规则层级 | 涵盖项 | 定位 |
| :--- | :--- | :--- |
| **第一层：事实不变量（永不放松）** | 时间单调、亡者不复活、空间连接与发现前置、认知边界、境界/尺度步长、`author_given` 硬约束、铁律层、误导信息不入客观事实、投影与正文 Canon 隔离 | 宿主状态机 + 确定性门禁**一票否决** |
| **第二层：方向与过程契约（松弛度控制）** | 卷级里程碑、卷出口谓词、幕级非里程碑过程 Delta | 卷末里程碑与出口继续硬校验；非里程碑过程变化按卷内剩余章数计算**松弛度**，余量充足时允许顺延至下幕，松弛度归零或抵卷末再升级硬阻断 |
| **第三层：节奏与格式经验（窗口化指标）** | 逐章不可逆变化密度、情绪波形、舞台切换频次 | 探索由“逐章一票否决”转为“滑动窗口统计”（如连续 3 章 `>= 2` 条实质变化）+ 每幕允许 `0~1` 个只受第一层不变量约束的自由涌现章（新冒出要素自动入伏笔台账追踪） |

**两步大纲 A/B 实验路径**：
- 将单幕生成拆为两步对照实验：① **自由叙事大纲（无重 Schema）**专注写清人物欲求、博弈碰撞、意外转折与留白；② **隔离结构化抽取**转成轻量章卡喂入既有宿主状态机与确定性门禁（并与原叙事稿双向对账防漏抽）。
- 验收对照指标：事实不变量违规数（必须维持 `0`）、Stage 1/2 修补轮次、单幕 Token 成本、冲突引擎多样性与人工盲读趣味度。

### 13.4 P1 Step 2/3（待实验）：外部“非强制冲突核种子”上下文注入路线

为进一步打破单一前沿大模型的构思均值化，同时避免小模型破坏 300 章长程约束，坚持**“只吐局势种子、不参与结构规划、种子仅作非强制灵感”**原则，分两步零浪费验证：
- **Step 2（免训练经典真人冲突核抽卡库 A/B）**：从 2015 年前经典名作抽取去专名化的冲突核/困境原型，按题材与 `conflictEngine` 分类；`ArcPlanner` 规划前随机抽 3 条注入上下文供大模型借鉴或拒用，先测对内容鲜活度与审计通过率的真实影响；
- **Step 3（仅当 Step 2 静态库触顶时再训 14B 情节种子 LoRA）**：复用 Step 2 同批语料微调局部局面种子生成器，输入 `[diegeticGrammar + 目标 conflictEngine + 当前 3~5 条旧锚点]` 只输出纯白话局势种子（绝不输出 JSON/Delta），对照 Step 2 静态库与无种子基线做单卷盲测后再决定是否采纳（遵循 `docs/17` M5 实验红线）。

### 13.5 P2（按需挂载，非默认必跑）：重型惊喜反转与公平悬疑扩展

待 P0 正文闭环与 P1 低成本去单调验证稳固后，仅面向强悬疑、规则怪谈、多方智斗书目提供可选模块：
- **结构化 `TwistPlan` 资产**：声明读者错误预期、真实底层真相（隔离进 `TruthBible`，禁入写手窗口）、`>=2~3` 条公平线索及埋设窗、误导点（仅入角色 `belief`）、揭示窗与旧事件重解清单；配合修复白名单亮点锁，防止审计与 Patcher 把精心埋设的反转修平。
- **隔离盲测读者预测器与对手独立回合**：复用编剧室盲测侦探思路，仅凭读者已见信息预测下幕最可能走向，以 JEV 判定关键转折是否落于预测之外（量化“意料之外”与“事后可推”）；每幕前由反派在自身认知盲区内独立出招，让意外源于多主体意图碰撞而非单一作者硬编。

---

## 14. 下阶段并发架构：幕/卷级投机流水线（Speculative Pipelining）与 Rebase Gate（待实现 / 规划中）

> **状态声明**：本节为 **v8.5+ 并发流水线设计规范，当前代码尚未实现**（现有 `chapter-machine.ts` 仅含早期不完整的 P-2 Lookahead 雏形）。本设计旨在消除长篇连续创作中的幕间与卷间同步等待，同时 100% 守住 `AGENTS.md` 单写者 ACID、投影隔离与可中断铁律。

### 14.1 问题诊断：等待耗时在哪里，现有 Lookahead 为何未生效

正常写书采用“远粗近细 + 滚动滚幕”，开书只需完成首幕（8~10 章章卡）即可开始写第 1 章，并非等全书 300 章大纲建完才动笔。真正造成体验卡顿的是两个同步空窗期：
- **幕间同步停顿**：每写完 1 幕（8~10 章，正文全链路耗时约 20~40 分钟），进入下一幕首章 `PLANNING_BEAT` 时同步阻塞 `ArcPlanner + 干跑 + 语义复核`（约 10~20 分钟）；
- **卷间同步停顿**：每写完 1 卷（约 45 章），同步阻塞 `inter_volume_genesis + 冲突重审`（约 20~30 分钟）。

从时间量级看，**下一幕规划耗时完全小于当前幕写作耗时**，具备天然的流水线重叠条件。但检查现有 `src/pipeline/chapter-machine.ts`（`maybeScheduleNextArcLookahead` / `ensureRollingOutlineCard`）发现 3 处结构性卡点导致其实际未生效：
1. **触发过晚且校验永假**：仅在当前幕倒数第 2 章（`chapterRange[1] - 1`）触发，只剩 1 章缓冲；且消费端校验 `candidate.sourceCommitChapter === chapterNumber - 1`——倒数第 2 章起跑写入 `N-1`，进入下幕首章时 `chapterNumber - 1` 已变为 `N`，导致预演产物每次都被判过期直接丢弃；
2. **未接入滚动 `ArcPlanner` 与跨卷 `inter_volume_genesis`**：仅对已提前写入 `arc_plans` 的下一幕有效，而 v8 滚动架构下后续幕与后续卷均动态生成；
3. **`BLUEPRINT_LOCKED` 未分级**：任何活跃 `blueprint_run` 都会全局锁死正文写作，未区分“修改已有设定的 `amendment`”与“仅面向未来区间的只读投机预规划”。

### 14.2 架构总览：写第 `N` 幕 ∥ 投机预规划第 `N+1` 幕 / 下一卷

核心范式借鉴 CPU 投机执行与 Git Rebase：**正文主线继续保持单写者串行写作；后台隔离协程基于“已落盘真实 Canon + 当前幕未写尾章的确定性投影”提前在隔离暂存区跑完下一幕（或下一卷）的全部规划与双阶段审计；等当前幕真实写完后，通过确定性 Rebase Gate 比对实测终态与假设终态再原子转正。**

```text
正文写作主线（单写者串行提交正式 Canon）：
  Ch.9 ─▶ Ch.10 ─▶ Ch.11 ─▶ Ch.12 ─▶ ... ─▶ Ch.16（Arc 2 完结 & 幕末对账）
                       │                            │
                       │ 进度达 ~40%，后台异步派发   ▼
                       ▼                    【幕末合入闸门 Rebase Gate】
后台投机预规划线（隔离 Agent，只写 staging）：  比对 实测 Ch.16 状态 vs 假设投影 Ch.16 状态
  基线 = 真实 Canon(1..11)                   ├─ Path A 零硬漂移 (~80%) ─▶ 0 秒单事务转正 Arc 3
       + 内存投影尾段(12..16)                ├─ Path B 轻微漂移 (~15%) ─▶ 1 轮增量 Patch + 复核 (~1~2m)
  跑 ArcPlanner → Stage1 → Stage2 ──▶ 存 staging  └─ Path C 硬偏离 (<5%) ──▶ 丢弃 staging，同步重滚
```

**并行粒度与冷启动边界**：
- **开书冷启动（Ch.1 前）保持串行**：首幕 8~10 章章卡仍须过审后再写第 1 章，避免写废开篇；
- **严禁单章级并行写正文**：同幕内第 `i+1` 章强依赖第 `i` 章抽出的真实状态、尾句滑窗与余波债务，写作主线内部永远串行；并发严格限定在**幕级/卷级“写当前 ∥ 规未来”**。

### 14.3 触发时机、投机基线与三路 Rebase Gate

1. **触发策略**：
   - **卷内下一幕投机（`lookahead_arc`）**：当前幕提交至约 **`35% ~ 40%`**（如 8~10 章幕提交第 3~4 章）且尚无下幕候选时后台启动，预留 5~6 章（20~30 分钟）完整掩盖规划耗时；
   - **跨卷投机（`lookahead_volume`）**：当前卷进入**最后一幕**并完成该幕第 1~2 章提交时后台启动，利用尾幕剩余 5~8 章预建下一卷的 `VolumePlan`、首两幕骨架与首幕章卡。
2. **投机基线快照与边界锚点（`assumedBoundaryState`）**：
   - 后台规划器复用 `compilePlanningCanonSnapshot` 与纯函数 `hydrateAndProjectPlanningState`，在内存中以 `Real Canon (1..k)` 接续 `Projected Tail (k+1..M)` 推演出幕末/卷末状态，**绝不写入正式 `chapters / chapter_runs / temporal_facts`**；
   - 候选产出连同确定性边界指纹 `assumedBoundaryState`（预期终态 `storyTime.day`、本幕/本卷 `requiredDeltas` 与 `milestoneDeltas` 终态、全实体 `lifecycle` 尤其是亡者集合、受限舞台解锁集合）一并写入隔离暂存区 `outline_lookahead_candidates`；
   - 投机候选**必须完整通过 `outline-candidate-gate`**（Stage 1 确定性门禁 + Stage 2 独立幕末五靶点语义复核），严禁跳过审校。
3. **幕末/卷末确定性 Rebase Gate（以真实正文为唯一权威）**：
   当写手真实提交 `Ch.M` 并完成幕末/卷末对账（及卷末 Dreaming）后，进入 `Ch.M+1` 前执行纯代码比对 `diffBoundaryState(actual, assumed)`：
   - **Path A — 零硬漂移（Exact / Compatible Match）**：核心 Delta 与里程碑按预期兑现、无计划外实体死亡/退场、无时间 `hard_drift`、无受限舞台失步、且候选 `cardsHash` 与 `semanticAudit.passed === true` 均有效 → **直接零等待转正**，在单个 ACID 事务中写入 `arc_plans / volume_plans / outline_chapter_cards / outline_registry`（跨卷路径补跑一次轻量增量 `REAUDITING_CANON`）并清理 staging；
   - **Path B — 轻微漂移（Minor Drift）**：存在少量结转 `carryoverDeltas`（`<= 2` 条且非核心里程碑缺失）、软阈值内时间偏差（未跨硬预算）或非关键配角微调 → **保留候选骨架**，基于真实 `actual` 重跑宿主状态机投影 + `1` 轮 `OutlineCardPatcher` 增量变基 + Stage 2 语义复核后转正；若 1 轮未清零，自动降级至 Path C；
   - **Path C — 硬偏离（Hard Drift）**：发生计划外主要角色死亡/退场、核心里程碑或卷级对账未过、时间 `hard_drift`、或中途发生过设定 `amendment` → **直接删除失效 staging 候选**，无缝回退至现有同步 `planNextArcInVolume` / `startNextVolumeGenesis`。

### 14.4 与 `AGENTS.md` 铁律的强约束核对

| 铁律维度 | 约束落地方式 |
| :--- | :--- |
| **单写者 ACID（铁律五.1/五.3）** | 后台投机线只写隔离 `outline_lookahead_candidates`，绝不触碰正式表；所有转正写入与单章提交共享单写者串行提交协调器。 |
| **分级 `BLUEPRINT_LOCKED`（铁律六.5）** | `genesis` 与中途改设定的 `amendment` **继续强制 `BLUEPRINT_LOCKED`** 挂起写手；仅 `lookahead_arc / lookahead_volume` 不阻塞当前幕写作。 |
| **抢占与可中断（铁律五.2）** | 投机任务持有独立 `AbortController`；一旦作者发起 `amendment`、手动暂停或关闭书籍，立即 `abort()` 并清空在途/已存 staging，杜绝脏数据与僵尸任务。 |
| **投影隔离与严格门禁（铁律二.4）** | 尾章投影仅限内存/staging，严禁污染正式表；`planningSemanticPolicy.strict` 对投机与 Rebase 路径同等生效，禁止任何绕过 Stage 2 复核或 `cardsHash` 校验的转正。 |

### 14.5 预期代码落点与验收指标

- **模块改造范围**：
  - `src/domain/memory.ts`：扩展 `OutlineLookaheadCandidateRecord`，承载 `kind ("arc" | "volume")`、`assumedBoundaryState`、`candidateArcPlan`、`candidateVolumeDraft`、增量 `newEntities / newStages / newForeshadowing` 及 `semanticAudit`；
  - `src/pipeline/blueprint-machine.ts`：新增只写 staging 的 `planNextArcLookahead` / `planNextVolumeLookahead` 与单事务转正方法 `promoteLookaheadCandidate`（含 Path B 增量 Rebase）；
  - `src/pipeline/chapter-machine.ts`：修复原 L1659/L1699 触发与校验缺陷，接入 40% 幕进度 / 尾幕触发调度与幕末 Rebase Gate；
  - `src/app/engine-host.ts`：实现分级 `BLUEPRINT_LOCKED` 状态上报与 `amendment` 对在途投机任务的抢占中止。
- **上线验收红线**：
  - 开书首幕之后，幕间平均同步等待耗时下降 **`>= 80%`**；
  - Path A 零等待直接转正命中率 **`>= 75%`**，Path C 作废造成的额外规划 Token 损耗 **`<= 12%`**；
  - 并发压测下正式 SQLite 表 **0 脏写、0 锁冲突、0 投影泄漏、0 事实漂移**。
