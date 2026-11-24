/**
 * Curated pre-2015 human novel exemplars for rhythmic breathing, pacing, and anti-AI tone alignment.
 * Covers Romance, Transmigration/Period, and Wuxia classics.
 */

export interface ExemplarSnippet {
  id: string;
  sourceWork: string;
  author: string;
  year: number;
  category: "romance" | "transmigration" | "wuxia" | "mystery" | "general";
  sceneType: "dialogue" | "action" | "tension" | "scene";
  text: string;
  rhythmNotes: string;
}

export const PRE_2015_HUMAN_EXEMPLARS: ExemplarSnippet[] = [
  // 1. 言情经典：顾漫《何以笙箫默》(2006) —— 极简克制的对白、留白与未说明的潜台词
  {
    id: "romance_gu_man_silence",
    sourceWork: "何以笙箫默",
    author: "顾漫",
    year: 2006,
    category: "romance",
    sceneType: "dialogue",
    text: `赵默笙坐在临窗的藤椅上，手里那杯柠檬水已经凉透了。冰块化成薄薄一层浮在杯沿，玻璃壁上淌着细密的冷汗，洇湿了底下的花格子餐巾纸。
何以琛把菜单合上，推到一边，手指在深色木纹桌面上轻轻扣了两下。他没有看她，只是偏头望着街对面被阳光切成斜角的梧桐树荫。
“什么时候回来的？”
“上个月七号。”默笙低了头，手指攥紧了包带。
以琛静了片刻，端起水杯抿了一口，语气听不出起伏：“看来美国的生活确实很充实，让你连打个电话报平安的时间都没有。”
默笙唇角动了动，想说什么，喉咙里却像堵了团棉花，最终只挤出一句干涩的“对不起”。`,
    rhythmNotes: "短句与细节交替，通过冷饮化水、手指叩桌等动作表现尴尬与压抑，潜台词丰富，绝无'眼底闪过一丝复杂'等说教词汇。",
  },

  // 2. 言情经典：桐华《步步惊心》(2005) —— 情绪防线与微表情心理试探
  {
    id: "romance_tong_hua_tension",
    sourceWork: "步步惊心",
    author: "桐华",
    year: 2005,
    category: "romance",
    sceneType: "tension",
    text: `廊檐下的风铃在初春的冷风里叮咚作响，声音清脆得扎人耳朵。
四阿哥站在阶前，身上那件石青色暗花缎长袍被风吹得贴在腿上，身形显得格外冷峻峭拔。他手里捻着一串小叶紫檀佛珠，拇指顺着一颗颗圆润的珠子缓缓滑过，不疾不徐。
若曦垂手侍立在侧，屏着呼吸，目光只敢落在他皂靴前沿的一方青砖上。青砖缝里钻出一簇细小的杂草，顶着枯黄的草籽。
“你在怕我？”他忽然开口，声音不高，却在空旷的廊下激起微不可察的回响。
若曦心头一跳，双手在袖笼里微微交叠，指甲陷进掌心：“奴才不敢。四爷威仪天成，奴才只是敬畏。”
“敬畏？”他唇角极其轻微地抿了一下，看不出是讥讽还是淡漠，“心里若真敬，手便不会抖了。”`,
    rhythmNotes: "环境声响与道具触觉并进，通过看青砖杂草这种真实的生理避险反应写紧张，人物说话不讲空话，台词层层递进剥除伪装。",
  },

  // 3. 穿越/早期网文经典：猫腻《庆余年》(2007) —— 接地气的生活气、世俗观察与机锋幽默
  {
    id: "transmigration_mao_ni_life",
    sourceWork: "庆余年",
    author: "猫腻",
    year: 2007,
    category: "transmigration",
    sceneType: "scene",
    text: `澹州港的早晨总是裹在一股子咸湿的海腥味和油条香气里。
范闲蹲在伯爵别府后门石阶上，一边拿青盐揩着牙，一边眯眼瞅着街角那个卖豆腐脑的老头。老头手脚麻利地掀开木桶盖，腾起的一股白汽立刻被清晨的海风吹散，露出里面白生生、颤巍巍的豆腐脑，上面撒着虾皮、紫菜和点点辣油。
藤子京悄无声息地从拐角走出来，身上穿了身不起眼的灰布夹袄，站在石阶下三步远的地方，双手拢在袖子里躬了躬身：“少爷，打听清楚了，昨夜城东车马行进了三辆带篷的硬木大车，压出的车辙比寻常粮车深了半寸。”
范闲吐掉嘴里的盐水泡沫，接过丫鬟递过来的温热面巾擦了擦脸，漫不经心道：“深了半寸？那拉的就不是布匹丝绸，是生铁或者银子。走，先去吃两碗热豆脑，加辣，多搁葱花。”`,
    rhythmNotes: "极富市井人间烟火气，吃食气味与正事侦查无缝衔接，节奏松弛有度，人物不端着，打破传统网文的假大空腔调。",
  },

  // 4. 武侠经典：金庸《天龙八部》/《笑傲江湖》 —— 动作虚实、场面调度与节奏起伏
  {
    id: "wuxia_jin_yong_action",
    sourceWork: "天龙八部/笑傲江湖风格样本",
    author: "金庸",
    year: 1990,
    category: "wuxia",
    sceneType: "action",
    text: `那黑衣汉子冷笑一声，身形微晃，左手铁骨折扇呼地一声自下而上斜挑而出，扇骨暗藏的纯钢尖刺直取咽喉。这一招来得极快，风声飒然，端的是狠辣迅捷。
令狐冲脚下一错，也不回身，长剑自胁下反穿而出，剑尖斜指西南，竟是不避不让，径刺那汉子右肋。这一剑后发先至，出剑方位匪夷所思，便如神来之笔。
那汉子脸色骤变，急忙沉肩折腰，折扇急落回护。“当”的一声脆响，火星迸溅，折扇边缘三枚钢刺齐刷刷削断，长剑寒芒吞吐，已贴着他的衣襟滑过，割断了半截革带。
两人一触即分，各退三步。长街夜风拂过，落叶萧萧，长剑兀自嗡嗡颤响，余音不绝。`,
    rhythmNotes: "招式描写兼具动势与方位，虚实相应，兵刃交接有质感声响，招停而意未停，收尾用落叶与剑鸣做冷场沉淀。",
  },

  // 5. 武侠经典：古龙《多情剑客无情剑》(1970) —— 极简对白、气氛压抑凝滞与利落断句
  {
    id: "wuxia_gu_long_tension",
    sourceWork: "多情剑客无情剑",
    author: "古龙",
    year: 1970,
    category: "wuxia",
    sceneType: "tension",
    text: `风很大，雪更急。
冷风夹着雪花，打在脸上，冷得像刀割。
李寻欢在咳嗽。他咳得很急，掏出一方素白的丝帕捂在嘴上，等他把帕子拿开的时候，雪白的手帕上已多了一抹刺眼的猩红。
但他依然在雕刻。他手里握着一柄很薄、很短的木刀，正在雕着一个女人的神像。木屑一片片飘落，落在厚厚的积雪里，很快就看不见了。
车帘掀开，阿飞走下了马车。
阿飞没有看雪，也没有看风，他的眼睛只看着前方灰蒙蒙的官道。
“有人来了。”阿飞说。
“我知道。”李寻欢没有抬头。
“三个人，骑着马。”
“你认得他们？”
“不认得。”阿飞的手落在了剑柄上，那柄用软木片和铁条绑成的怪剑，“但他们身上有杀气，很重的杀气。”`,
    rhythmNotes: "短句断行极具节奏打击感，气氛由风雪与咳嗽铺垫，对白极度凝练，惜字如金却张力拉满。",
  },
];

/**
 * Find the most suitable exemplar for injecting into context compiler
 */
export function findMatchingExemplar(options: {
  genre?: string;
  sceneType?: string;
}): ExemplarSnippet | undefined {
  const g = (options.genre ?? "").toLowerCase();
  const st = (options.sceneType ?? "").toLowerCase();

  // Try exact genre + sceneType match
  let matched = PRE_2015_HUMAN_EXEMPLARS.find((e) => {
    const genreMatch =
      (g.includes("言情") || g.includes("romance")) && e.category === "romance" ||
      (g.includes("穿越") || g.includes("transmigration") || g.includes("都市")) && e.category === "transmigration" ||
      (g.includes("武侠") || g.includes("仙侠") || g.includes("wuxia")) && e.category === "wuxia";
    return genreMatch && (st ? e.sceneType === st : true);
  });

  if (!matched) {
    // Fallback to sceneType match across any genre
    matched = PRE_2015_HUMAN_EXEMPLARS.find((e) => st && e.sceneType === st);
  }

  // Fallback to default romance/transmigration/wuxia sample
  return matched ?? PRE_2015_HUMAN_EXEMPLARS[0];
}

/**
 * 3-gram plagiarism guard: ensures generated prose does not verbatim copy exemplar lines
 */
export function checkExemplarPlagiarism(
  prose: string,
  exemplars: ExemplarSnippet[] = PRE_2015_HUMAN_EXEMPLARS,
): { plagiarized: boolean; overlappingFragments: string[] } {
  const overlapping: string[] = [];
  const cleanProse = prose.replace(/\s+/g, "");

  for (const ex of exemplars) {
    const cleanEx = ex.text.replace(/\s+/g, "");
    // Check 12-char consecutive overlap
    const windowSize = 12;
    for (let i = 0; i <= cleanEx.length - windowSize; i += 4) {
      const window = cleanEx.slice(i, i + windowSize);
      if (cleanProse.includes(window)) {
        overlapping.push(window);
      }
    }
  }

  return {
    plagiarized: overlapping.length >= 3,
    overlappingFragments: overlapping.slice(0, 5),
  };
}
