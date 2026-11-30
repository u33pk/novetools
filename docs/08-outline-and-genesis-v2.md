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
5. **不通过自愈**：若检测到违规，精确输出违规章号与原因，打回 `Director/OutlineGenerator` **局部重排该幕章卡**（最多 3 轮），直至预演全绿才允许进入 `PREFLIGHT_REVIEW` / `COMMITTING_BLUEPRINT`。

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
1. **第一级：确定性分诊 + System One 语义分诊融合（`src/outline/complexity-triage.ts` + `src/decision/provider.ts`）**
   - 当 `TypedDecisionProvider`（如 `jev-1.14`）启用时，优先执行 `triageGenesisSeed(seedInput)` 对用户任意口语化灵感做语义识别（题材原型、编剧室复杂度概率、全员 loadout 概率、时间尺度），再与 `evaluateBlueprintComplexity` 规则分诊融合；未启用时优雅回退纯代码规则分诊：
     - **任一硬触发**（或 System One `needsWritersRoomProb >= 0.75`）或**任意两项软信号**即自动推荐 `writers_room`，否则走现有 `light` 快路径：
       - 硬触发：显式要求群像规模 `>= 12` 人；存在多方阴谋叠加公平误导/推理/凶杀需求；存在强规则博弈机制或全员完整技能/物品/门派配置需求；
       - 软信号：目标体量 `>= 100` 章；`>= 2` 方显式势力对抗；多视角/群像/平行暗线结构。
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
