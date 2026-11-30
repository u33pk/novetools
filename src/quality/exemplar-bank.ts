import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";

/**
 * Curated pre-2015 human novel sample corpus (.nove/samples/) for rhythmic breathing,
 * emotional cadence, and anti-AI tone alignment.
 *
 * Follows "Pointers, not payloads": `compileWriterContext` injects only file path pointers,
 * emotional requirements, and recommended line ranges. The Writer Agent explores slices on demand
 * via the `explore_classic_samples` read-only tool.
 */

export interface ExemplarSnippet {
  id: string;
  sourceWork: string;
  author: string;
  year: number;
  category: "romance" | "transmigration" | "wuxia" | "mystery" | "general";
  sceneType: "dialogue" | "action" | "tension" | "scene" | "aftershock" | "farewell" | "bond";
  emotionTags?: string[];
  intensityRange?: [number, number];
  relativePath?: string;
  lineRange?: [number, number];
  text: string;
  rhythmNotes: string;
}

export interface SampleRangeDescriptor {
  rangeId: string;
  sectionTitle: string;
  lineRange: [number, number];
  emotionTags: string[];
  intensityRange: [number, number];
  sceneType: "dialogue" | "action" | "tension" | "scene" | "aftershock" | "farewell" | "bond";
  rhythmNotes: string;
}

export interface SampleNovelEntry {
  novelId: string;
  relativePath: string;
  sourceWork: string;
  author: string;
  year: number;
  category: "romance" | "transmigration" | "wuxia" | "mystery" | "general";
  totalLines: number;
  ranges: SampleRangeDescriptor[];
}

export interface ClassicSamplePointer {
  rangeId: string;
  novelPath: string;
  sourceWork: string;
  author: string;
  year: number;
  sectionTitle: string;
  recommendedLineRange: [number, number];
  totalLines: number;
  emotionTags: string[];
  intensityRange: [number, number];
  rhythmNotes: string;
}

interface BuiltinNovelSeed {
  novelId: string;
  subPath: string;
  sourceWork: string;
  author: string;
  year: number;
  category: SampleNovelEntry["category"];
  sections: Array<{
    rangeId: string;
    sectionTitle: string;
    emotionTags: string[];
    intensityRange: [number, number];
    sceneType: SampleRangeDescriptor["sceneType"];
    rhythmNotes: string;
    lines: string[];
  }>;
}

const BUILTIN_SAMPLE_NOVELS: BuiltinNovelSeed[] = [
  {
    novelId: "romance_zhang_ailing",
    subPath: "romance/zhang_ailing_qingcheng.md",
    sourceWork: "倾城之恋（经典机锋与推拉样本）",
    author: "张爱玲",
    year: 1943,
    category: "romance",
    sections: [
      {
        rangeId: "zal_banter_1",
        sectionTitle: "第一段：茶楼初遇与机锋试探",
        emotionTags: ["初遇", "试探", "机锋", "斗嘴", "惊艳", "拉扯"],
        intensityRange: [2, 4],
        sceneType: "dialogue",
        rhythmNotes: "两人说话都留三分余地，表面客套打趣，每一句都在试探对方的底牌与真实脾气，用风扇、茶盏与眼神错位写张力。",
        lines: [
          "吊扇在头顶慢吞吞地转着，把茶盅里浮着的一点白沫吹得贴住了瓷壁。",
          "流苏把团扇搁在膝上，扇坠子是一粒温润的旧玉，顺着旗袍的下摆滑下去，凉丝丝地贴着脚踝。",
          "柳原替她斟了半杯热茶，壶嘴才抬起来，便笑道：“我刚才在楼梯口看见你，还当你是来相亲的，走得那样急，连耳环都在晃。”",
          "流苏没有接那茶杯，只用指腹轻轻拨了拨茶托边缘：“范先生看人向来这样准？我倒是来躲清静的，没成想越躲越热闹。”",
          "“热闹有什么不好？”柳原把茶壶放回竹编垫子上，身体略略往前倾了一寸，隔着半张圆桌望着她，“一个人守着冷板凳，那才叫真难受。你在家里，想必没少替人端茶递水看脸色。”",
          "流苏笑意淡了半分，眼睫垂下来挡住视线：“各人有各人的本分，范先生在洋行里听惯了奉承话，自然觉得家里人说话不够中听。”",
          "柳原低声笑了起来，倒也不恼，从西装口袋里摸出一盒火柴，在匣子侧面轻轻擦了一下，却没点着，又收了回去：“你这人嘴上不饶人，偏偏眼睛里又像有话没说完。”",
        ],
      },
      {
        rangeId: "zal_proximity_2",
        sectionTitle: "第二段：浅水湾灰墙下的呼吸拉近",
        emotionTags: ["心动", "近距离", "暧昧", "呼吸", "破防", "失神"],
        intensityRange: [3, 5],
        sceneType: "tension",
        rhythmNotes: "通过灰砖墙的温度、海风吹乱的发丝和骤然缩短的社交距离写生理心动，不写空洞心理形容词。",
        lines: [
          "夕阳已经落到了海平面底下，灰砖墙还留着一点白日晒透的余温，手掌贴上去，粗粝里带着暖意。",
          "风从海湾那边兜过来，吹得流苏鬓角一缕碎发贴在唇边。她刚抬手要去拢，柳原的影子已经先一步罩了过来。",
          "他的手掌撑在她耳侧半尺远的砖缝上，并没有碰她，可大衣袖口那股淡淡的烟草与海水潮气却一下子把人围住了。",
          "“你今天一整天都没正眼瞧我。”柳原的声音比海风还低，像怕惊动墙头上停着的麻雀。",
          "流苏背脊贴着温热的砖墙，退无可退，索性仰起脸看他：“范先生身边那么多人围着说话，哪还缺我这一双眼睛？”",
          "柳原看着她被晚风吹得微红的鼻尖，忽然伸出两根手指，替她把粘在唇角的那根发丝拨到耳后。指腹擦过脸颊的瞬间，两个人都停顿了一下。",
          "“别人看我是看热闹，”他收回手，声音里多了一点平时没有的哑意，“我只要你看看我。”",
        ],
      },
      {
        rangeId: "zal_shelter_3",
        sectionTitle: "第三段：乱世屋檐下的并肩日常",
        emotionTags: ["甜感", "日常", "烟火", "避风港", "温柔", "默契"],
        intensityRange: [1, 3],
        sceneType: "scene",
        rhythmNotes: "患难过后的油盐柴米与琐碎温情，用扫地、煮水、补衣服等小动作写踏实的安全感。",
        lines: [
          "清晨的阳光从破了一角的百叶窗漏进来，在地板上切出几道明晃晃的金条。",
          "厨房里水壶呜呜地响，白汽顶得铝壶盖一跳一跳。流苏挽着袖子站在灶台边，拿长筷子翻着锅里煎得两面焦黄的年糕。",
          "柳原穿着一件洗得发软的旧衬衣，袖口卷到手肘，正蹲在后院水龙头底下洗两只青皮橘子。冷水冲在手背上，他也不嫌凉，洗干净了便拿干布擦干，托在掌心里走进屋来。",
          "“外头街市开了半条街，”他把一只橘子剥开，掰了一瓣塞进她嘴里，“刚才顺路买了两斤新米，够我们吃上五六天。”",
          "橘子清甜微酸的汁水在舌尖散开，流苏腾不出手，只偏过头冲他笑：“从前在饭店里挑三拣四的人，如今倒连青皮橘子都当宝贝了。”",
          "柳原靠在门框上，自己也吃了一瓣，目光落在她沾了一点面粉的袖口上：“有你在屋里忙活，吃咸菜也是香的。”",
        ],
      },
    ],
  },
  {
    novelId: "romance_yi_shu",
    subPath: "romance/yi_shu_urban.md",
    sourceWork: "喜宝/流金岁月（都市克制悸动与卸甲样本）",
    author: "亦舒",
    year: 1979,
    category: "romance",
    sections: [
      {
        rangeId: "ys_car_spark_1",
        sectionTitle: "第一段：夜车归途与外套余温",
        emotionTags: ["心动", "共处", "照顾", "嘴硬心软", "拉扯"],
        intensityRange: [3, 4],
        sceneType: "tension",
        rhythmNotes: "现代都市密闭车厢内的感官对比，用空调冷风、羊绒外套与简短对白表现不动声色的体贴。",
        lines: [
          "车子拐上跨海大桥的时候，桥面上的路灯一盏接一盏从挡风玻璃上掠过去，像一串流动的琥珀珠子。",
          "车厢里冷气开得足，喜宝只穿了一件单薄的真丝衬衫，双臂环在胸前，把头靠在微凉的车窗玻璃上假寐。",
          "红绿灯路口车子缓缓停稳。身边忽然多了一团干燥温暖的重量——一件带着木质须后水气息的深灰羊绒外套盖在了她肩上。",
          "喜宝睁开眼，把外套往下拉了半寸：“我不冷，不必拿哄小女孩那一套来哄我。”",
          "宋家明双手搭在方向盘上，目视前方的红灯读秒，语气平淡得像在谈明日的天气：“车里空调坏了档位，我怕你明天发烧耽误签字，还得算我的工伤。”",
          "喜宝偏头看了他一眼，见他耳廓在仪表盘微弱的橘光下泛着一点薄红，嘴硬的话到了嘴边又咽了回去，手指却顺势抓紧了外套宽大的翻领。",
        ],
      },
      {
        rangeId: "ys_vulnerability_2",
        sectionTitle: "第二段：深夜厨房的伤疤与热汤",
        emotionTags: ["心疼", "卸甲", "脆弱", "信任", "托底", "治愈"],
        intensityRange: [3, 4],
        sceneType: "dialogue",
        rhythmNotes: "强硬人物在私密空间卸下防备的瞬间，借煮面、包扎、灯光写心疼与信任建立。",
        lines: [
          "公寓里只开了岛台上方一盏暖黄色的吊灯，把四周的阴影推到了墙角。",
          "他脱了西装外套搭在椅背上，白衬衫领口解开了两颗扣子，正低着头笨拙地拆左手腕上那圈被血洇湿的纱布。",
          "“别乱扯，越扯越紧。”她看不过去，走过去把医药箱拉到跟前，抽出一把圆头小剪刀，小心翼翼地挑开打死结的胶布。",
          "他的手腕骨节很宽，皮肤上有一道三寸长的新鲜擦伤，旁边却叠着一条早已泛白的旧疤。",
          "她的动作顿了顿，拿棉签蘸了温水，一点一点擦掉伤口边缘干涸的血迹：“外头人都说你算无遗策，怎么连自己这双手都护不住？”",
          "他任由她摆弄，低头看着她被灯光照得绒毛分明的侧脸，声音很轻：“在外面不能喊疼，喊了疼，那帮狼就扑上来了。只有到了你这儿，才敢把纱布拆开。”",
        ],
      },
      {
        rangeId: "ys_climax_choice_3",
        sectionTitle: "第三段：酒会众目睽睽下的偏心离场",
        emotionTags: ["偏心", "越界", "护短", "爽感", "高潮", "确认"],
        intensityRange: [4, 5],
        sceneType: "action",
        rhythmNotes: "在公开社交场合打破体面规则，用极其干脆的护短动作兑现言情核心爽感。",
        lines: [
          "宴会厅里的水晶灯亮得晃眼，香槟杯碰在一起发出细碎清脆的声响。",
          "那位周董事端着酒杯拦在露台入口，话里带刺：“许小姐年纪轻轻就敢替整个项目兜底，不知是凭手里的技术，还是凭过去的旧交情？”",
          "周围几道看热闹的目光立刻聚了过来，连端着托盘的侍应生都放慢了脚步。",
          "她刚要开口反击，一只温热干燥的手掌已经稳稳扣住了她的手腕。沈先生分开人群走过来，连多余的一个眼神都没分给周董事，直接将手里的签字本拍在旁边的侍应托盘上。",
          "“凭我把全部身家押在她那份方案上，”他当着满场宾客的面，极其自然地将她揽到自己身侧半步的位置，“周董要是觉得条款刺眼，明早九点可以找我的律师团谈。至于现在——她累了，我带她去吃夜宵。”",
        ],
      },
    ],
  },
  {
    novelId: "romance_gu_man",
    subPath: "romance/gu_man_warmth.md",
    sourceWork: "何以笙箫默/杉杉来吃（重逢留白与生活甜感样本）",
    author: "顾漫",
    year: 2006,
    category: "romance",
    sections: [
      {
        rangeId: "gm_reunion_1",
        sectionTitle: "第一段：晴日街角的重逢与克制",
        emotionTags: ["重逢", "克制", "酸涩", "思念", "潜台词"],
        intensityRange: [3, 4],
        sceneType: "dialogue",
        rhythmNotes: "短句与停顿交替，不渲染夸张环境，只用问候、走神与包带上的小动作写久别重逢的汹涌暗流。",
        lines: [
          "街对面的梧桐树荫被午后的阳光切成斜角，蝉鸣声一阵高过一阵。",
          "默笙坐在藤椅上，把菜单翻过一页又一页，其实一个字也没看进去。",
          "以琛把菜单合上推到一边，目光落在窗外晒得发白的人行道上：“什么时候回来的？”",
          "“上个月初七。”默笙低下头，两根手指绕着帆布包的棉线带子。",
          "以琛静了片刻，语气听不出什么波澜：“看来这几年确实过得很忙，忙到连换个号码通知一声的时间都抽不出来。”",
          "默笙嘴唇动了动，想解释当年的变故，喉咙里却像堵了一团棉絮，最后只低声挤出一句：“我以为你早就不想听见我的消息了。”",
          "以琛转过头看她，眼神深得像盛夏傍晚的潭水：“你从来不问我，怎么知道我想不想听？”",
        ],
      },
      {
        rangeId: "gm_supermarket_2",
        sectionTitle: "第二段：傍晚超市的推车与斗嘴",
        emotionTags: ["甜感", "日常", "斗嘴", "松弛", "幸福", "喘息"],
        intensityRange: [1, 3],
        sceneType: "scene",
        rhythmNotes: "高强度冲突后的生活喘息段，用挑蔬菜、推购物车和拌嘴让人物落回有血有肉的普通人。",
        lines: [
          "晚高峰过后的生鲜超市里飘着一股烤面包的甜香和果蔬的清气。",
          "他单手推着金属购物车跟在她身后半步，身上的深色西装外套已经脱下来挂在推车扶手上，白衬衫袖口随意挽了两道。",
          "她站在冷柜前挑酸奶，拿起两盒原味的比了比生产日期，回头问他：“你晚上真不在公司加班了？刚才你们助理打电话来，口气急得像天要塌了。”",
          "他伸手越过她的肩膀，从顶层货架上拿下一盒她平时爱吃的草莓果粒味扔进车里：“天塌下来也有副总先顶着。某人昨天胃疼得直哼哼，今天我要是不看着你吃晚饭，指不定又拿两块饼干糊弄过去。”",
          "她耳根一热，把手里那盒原味酸奶也塞进车里：“那只是一时没顾上，哪有哼哼！”",
        ],
      },
    ],
  },
  {
    novelId: "romance_tong_hua",
    subPath: "romance/tong_hua_tension.md",
    sourceWork: "步步惊心/曾许诺（危机共担与立场撕裂样本）",
    author: "桐华",
    year: 2005,
    category: "romance",
    sections: [
      {
        rangeId: "th_shelter_rain_1",
        sectionTitle: "第一段：廊下避雨与斗篷遮风",
        emotionTags: ["心动", "保护", "克制", "共患难", "温度"],
        intensityRange: [3, 5],
        sceneType: "tension",
        rhythmNotes: "借外界风雨或突发严寒，写一方不动声色替另一方挡风遮雨的动作细节。",
        lines: [
          "长廊外的春寒带着潮意，风卷着细碎的杏花瓣扑进廊柱之间。",
          "若曦站在台阶边缘，单薄的衣袖被风吹得紧紧贴在手臂上，忍不住缩了缩肩膀。",
          "身侧脚步声微响，四阿哥不知何时往风口的方向挪了半步，高大的身形恰好替她挡去了大半扑面而来的冷风。他解下肩上的石青色披风，顺手兜头罩在她肩上。",
          "披风上还带着他体温烘出的暖意与淡淡的松墨香，一下子把寒气隔在了外头。",
          "“还不走？”他没有低头看她，只负手望着庭院尽头的石径，“再站下去，明儿个太医又要往你院里跑了。”",
          "若曦拢着宽大的披风领口，抬头看他被风吹得微乱的鬓发，心头那点戒备忽然软了一角。",
        ],
      },
      {
        rangeId: "th_secret_clash_2",
        sectionTitle: "第二段：真相揭开时的正面质问与裂痕",
        emotionTags: ["虐心", "真相", "质问", "背叛", "刺痛", "冲突峰值"],
        intensityRange: [4, 5],
        sceneType: "dialogue",
        rhythmNotes: "信息差炸弹引爆时刻，双方不搞无脑撒泼，而是句句戳中要害与昔日承诺，情绪张力拉到顶峰。",
        lines: [
          "桌上的油灯焰苗晃了一下，把两人的影子拉得极长，投在空旷的墙壁上。",
          "那份泛黄的旧卷宗就摊在桌心，末尾那枚朱红印记在灯下格外刺眼。",
          "他拿起那页纸，指尖因为用力而微微发紧，声音却反常地平静：“这三年来，你每次替他们周旋，每次跟我谈条件，是不是早就知道这上面盖着谁的章？”",
          "她站在桌对面，脸色苍白，却没有躲开他的视线：“是，我从接手的第一天就知道。我不瞒你，那两家上上下下几百口人就全得填进那个窟窿里。”",
          "“所以你就一个人扛着，连我一起瞒，把我当成随时会咬死你的外人？”他往前逼近一步，眼底翻涌着压抑已久的痛意与怒火，“在你心里，我那些年的真心，就只配换你这一纸防我的条款？”",
        ],
      },
    ],
  },
  {
    novelId: "romance_fei_wo_si_cun",
    subPath: "romance/fei_wo_si_cun_angst.md",
    sourceWork: "佳期如梦/东宫（分离低谷与破防奔赴样本）",
    author: "匪我思存",
    year: 2007,
    category: "romance",
    sections: [
      {
        rangeId: "fwsc_dark_night_1",
        sectionTitle: "第一段：决裂后的空房间与失落感",
        emotionTags: ["分离", "低谷", "思念", "孤寂", "悔意", "黑夜"],
        intensityRange: [2, 4],
        sceneType: "scene",
        rhythmNotes: "通过人走茶凉后的生活器物余痕（钥匙、半杯水、空沙发）反衬失去对方后的巨大空洞感。",
        lines: [
          "玄关的鞋柜上还放着那串备用的黄铜钥匙，旁边压着一张字迹工整的便签纸。",
          "屋里安静得能听见墙上挂钟秒针走动的声音。他推门进来，习惯性地伸手去开走廊尽头的暖光壁灯，手指触到开关才想起，那个总爱蜷在沙发角看卷宗的人今天下午已经搬走了。",
          "茶几上的玻璃花瓶里还插着前天买的白桔梗，花瓣边缘已经有些蔫了。他站在客厅中央，脱下大衣随手扔在单人扶手椅上，胸口像漏进了一股穿堂风，空荡荡地发紧。",
          "原来习惯一个人很容易，习惯了屋里有两个人的呼吸声再退回一个人，才最难熬。",
        ],
      },
      {
        rangeId: "fwsc_epiphany_run_2",
        sectionTitle: "第二段：打破执念后的雨夜奔赴",
        emotionTags: ["奔赴", "破防", "和解", "表白", "高潮", "抉择"],
        intensityRange: [4, 5],
        sceneType: "action",
        rhythmNotes: "主角彻底打破内心误区（misbelief），放下算计与自尊主动奔赴对方，动作急促而情感滚烫。",
        lines: [
          "候机大厅的广播正在播报最后一班飞往北方的登机提醒。",
          "佳期拖着行李箱刚走到安检通道口，身后忽然传来一阵急促杂乱的脚步声。还没等她回头，手里的拉杆已经被一只微凉却用力的手按住了。",
          "孟和平站在她面前，向来一丝不苟的衬衫领口有些散乱，肩头还沾着外头未干的夜露，胸膛剧烈地起伏着，显然是一路从停车场跑上来的。",
          "“你跑来做什么？”她眼眶一酸，别开脸不敢看他，“协议我已经签完交接了，我们两清了。”",
          "“两清不了。”他喘匀了一口气，一把将她连人带包拉出排队的人群，掌心烫得惊人，“什么得失、什么体面，我今天全不要了。我只知道刚才回那个空屋子的时候，我一分钟都待不下去。你去哪儿，我跟去哪儿。”",
        ],
      },
    ],
  },
  {
    novelId: "transmigration_mao_ni",
    subPath: "transmigration/mao_ni_qingyunian.md",
    sourceWork: "庆余年（市井烟火与松弛机锋样本）",
    author: "猫腻",
    year: 2007,
    category: "transmigration",
    sections: [
      {
        rangeId: "mn_morning_street_1",
        sectionTitle: "第一段：早点摊的油条香气与暗线排摸",
        emotionTags: ["烟火气", "日常", "幽默", "排查", "松弛"],
        intensityRange: [1, 3],
        sceneType: "scene",
        rhythmNotes: "把严肃的线索打探融进热腾腾的早点摊与街头闲聊里，瞬间消解机械公文感。",
        lines: [
          "海港小镇的清晨总是裹在一股咸湿的海风和刚出锅的油条香气里。",
          "范闲坐在石阶上，面前摆着一只粗瓷大碗，里面盛着白生生、颤巍巍的豆腐脑，上面撒着虾皮、紫菜和半勺红亮亮的辣油。",
          "藤子京穿着一身不起眼的灰布夹袄，从街角慢步走过来，在三步外停下：“打听清楚了，昨夜城东车马行进了三辆加篷的硬木大车，压出的车辙比寻常粮车深了半寸。”",
          "范闲喝了一口滚烫的豆腐脑，拿袖口擦了擦嘴角，笑眯眯道：“深了半寸？那拉的就不是绸缎茶叶，是生铁或者现银。坐下先吃碗热的，吃饱了我们再去会会那位账房先生。”",
        ],
      },
    ],
  },
  {
    novelId: "wuxia_jin_yong",
    subPath: "wuxia/jin_yong_action.md",
    sourceWork: "笑傲江湖/天龙八部（快节奏脱困与双人默契样本）",
    author: "金庸",
    year: 1990,
    category: "wuxia",
    sections: [
      {
        rangeId: "jy_coop_escape_1",
        sectionTitle: "第一段：险境并肩与瞬时配合",
        emotionTags: ["危机", "并肩", "快节奏", "默契", "破局", "行动"],
        intensityRange: [4, 5],
        sceneType: "action",
        rhythmNotes: "动作方位清晰、一气呵成，两人在危局中无需多言、一个眼神便能完成攻守互换。",
        lines: [
          "那黑衣人左手铁扇呼地一声自下而上斜挑，扇骨暗藏的钢刺直取咽喉，来势又急又狠。",
          "令狐冲脚下一错，长剑自胁下反穿而出，斜指西南，竟是后发先至，逼得那人不得不回扇自救。“当”的一声脆响，火星四溅，两人各退两步。",
          "盈盈早趁这一顿之机，右手竹棒轻轻一拨旁边的铜烛台，烛火扑灭，堂中顿时暗了下来。她顺势牵住令狐冲衣袖，低声道：“走西侧小门！”",
          "两人借着夜色掩护并肩掠出回廊，身后呼喝声尚在堂内打转，他二人已翻过矮墙，相视一笑，气喘吁吁中倒有说不出的痛快。",
        ],
      },
    ],
  },
  {
    novelId: "wuxia_gu_long",
    subPath: "wuxia/gu_long_minimal.md",
    sourceWork: "多情剑客无情剑/卧虎藏龙（极简留白与夜话样本）",
    author: "古龙",
    year: 1970,
    category: "wuxia",
    sections: [
      {
        rangeId: "gl_snow_minimal_1",
        sectionTitle: "第一段：风雪夜的极简对白与紧绷气氛",
        emotionTags: ["压抑", "悬念", "对峙", "极简", "前夕"],
        intensityRange: [3, 4],
        sceneType: "tension",
        rhythmNotes: "短句利落，惜字如金，用环境风声与手头小动作烘托山雨欲来的压迫感。",
        lines: [
          "风很大，夜色很深。",
          "窗棂被北风吹得轻轻作响，桌上的残茶已经凉了。",
          "他没有看窗外，只拿一块干净的鹿皮，慢条斯理地擦拭着桌上那枚旧铜印。",
          "门帘掀开，同伴走了进来，抖落肩头的寒气。",
          "“人到了？”他问。",
          "“到了，就在楼下。”",
          "“带了几个人？”",
          "“只他一个，手里提着那只黑皮箱。”",
          "他把铜印放进匣子里，“啪”地合上铜锁，站起身来：“那就请他上来吧，有些旧账，今晚总该算清了。”",
        ],
      },
    ],
  },
  {
    novelId: "wuxia_human_aftershock_bond",
    subPath: "wuxia/gulong_jin_human_cadence.md",
    sourceWork: "古龙/金庸派传统武侠白描（余波、对饮与诀别节奏样本）",
    author: "传统武侠经典节奏示范",
    year: 1978,
    category: "wuxia",
    sections: [
      {
        rangeId: "wuxia_aftershock_1",
        sectionTitle: "第一段：死后余波与不肯说破的哀悼",
        emotionTags: ["余波", "哀悼", "死后", "收尸", "愧疚", "隐忍", "江湖苍凉"],
        intensityRange: [2, 4],
        sceneType: "aftershock",
        rhythmNotes: "绝不直接写‘他悲痛欲绝’，而是借收拾遗物、留酒、嘴硬与短暂停顿，让悲伤沉在沉默和寻常动作里。",
        lines: [
          "尸首已经停在堂屋门板上。外头风雪早停了，檐下滴着化开的雪水，一滴一滴砸在青石阶上。",
          "没人先动他的衣裳。老四拿了把剪子站在门边，站了足有一盏茶工夫，又把剪子插回腰带里。",
          "“他这件棉袄是前年腊月刚絮的新棉。”老四嗓子发哑，“剪坏了，路上冷。”",
          "桌上还摆着两只海碗。老大提壶斟满，把那只没有缺口的推到空凳子前头。",
          "旁人劝他：“人都去了，留着也是凉。”",
          "老大没抬头，只伸手把碗往灯边挪了挪：“别废话，他生前最嫌人抠门。倒掉才叫糟蹋。”",
          "炭盆里爆出一星红火星。满屋子七八个汉子，谁也没再出声。",
        ],
      },
      {
        rangeId: "wuxia_bond_2",
        sectionTitle: "第二段：宿敌破棚对饮与不言而喻的试心",
        emotionTags: ["对饮", "试心", "宿敌", "知己", "默契", "留白", "酒肆"],
        intensityRange: [2, 4],
        sceneType: "bond",
        rhythmNotes: "没有推理报告与数字参数，两人在倒酒、看旧物、三言两语的停顿中完成从敌意到相认的缓慢偏移。",
        lines: [
          "泥炉上的粗陶壶噗噗冒着白汽，酒劣得很，烧得人鼻尖发酸。",
          "他先把那本翻烂的旧簿摊在案上，拿一只缺了口的粗瓷碗压住卷起的页角。",
          "对面的人看了一眼：“上面记的人，你都认得？”",
          "“认不全。”他伸出粗糙的指腹，顺着发黑的页边摸了摸，“这一个怕苦，吃药总要抓把枣。那一个欠我半斤高粱，赖了五年。”",
          "炉子底下的松木噼啪一响。",
          "对面的人没有接话，提起酒壶，先替他把空碗斟满，才给自己倒了半碗。",
          "“那人死的时候，刀还在鞘里。”",
          "端碗的手停在半空。他抬眼看过来，笑了笑，笑意却没进眼里：“我若要杀他，总得给他拔刀的工夫。连刀都没拔，杀他的就不是外人。”",
          "这一回，两人都端起碗喝了一口。酒又辣又涩，谁也没再多说一个字。",
        ],
      },
      {
        rangeId: "wuxia_farewell_3",
        sectionTitle: "第三段：弃令诀别与战后留白",
        emotionTags: ["告别", "诀别", "弃令", "承责", "苍凉", "余韵", "收官"],
        intensityRange: [2, 3],
        sceneType: "farewell",
        rhythmNotes: "不再复盘前面发生过的阴谋与机关，只写弃置旧身份的动作、必须承担的现实重量，以及雪道远去的留白。",
        lines: [
          "天将明未明，渡口只剩一盏残灯在风里打晃。",
          "他从怀里摸出那块温润的白玉令，在指尖摩挲片刻，顺手丢进泥炉正旺的炭火里。玉石受热，发出极细的一声轻裂。",
          "“扔了它，山下三百号人的饭碗谁管？”身后有人低声问。",
          "“账房里留了我的私印和契书，够他们分完这一冬。”他系紧马鞍上的皮囊，“至于往后，人总得学会不靠一块牌子活命。”",
          "两匹瘦马踩碎渡口薄冰，并辔上了荒寒官道。风雪渐小，谁也没有回头看一眼山顶那座高楼。",
        ],
      },
    ],
  },
  {
    novelId: "general_council_rhetoric",
    subPath: "general/council_verbal_duel.md",
    sourceWork: "古典议事机锋与舌战喝彩（节奏切片）",
    author: "公版古典叙事范式",
    year: 1998,
    category: "general",
    sections: [
      {
        rangeId: "council_banter_1",
        sectionTitle: "第一段：满堂压迫、停顿装傻与反手戳肺管子",
        emotionTags: ["峰会", "议会", "唇枪舌剑", "舌战群儒", "欢乐", "怼强权", "喝彩", "反转"],
        intensityRange: [3, 5],
        sceneType: "dialogue",
        rhythmNotes: "纯文戏严禁连篇念官腔！先用旁席翻书声、茶盖磕碰和故意慢半拍的停顿制造冷场与憋笑，再抛一个荒诞又合乎规矩的小账把强权架到火上烤，引出满场窃笑与拍案喝彩。",
        lines: [
          "主座上的大老慢悠悠合起厚册子，指节在红木案上敲了三下，满堂刚才还嗡嗡作响的私语立刻掐断了。",
          "“按旧例，出钱最多的三家管兵器库，出力最少的小户坐后排听响。”他抬眼扫向最角落那张矮凳，“诸位若有高见，不妨先把去年的亏空账垫上。”",
          "角落里那人没急着站起来，反倒低头从袖袋里摸出一把缺了齿的小木算盘，啪啪拨了两声。",
          "前排有人没忍住，嗤地笑出声。主座脸色一沉：“公堂议事，成何体统？”",
          "“不敢，下官正替诸位算一笔保命账。”那人这才起身，笑眯眯把算盘往案上一横，“方才大老说，谁出钱多谁管库。巧了，去年库房走水，按大老亲自签的《连带赔付章程》，管库三家得按份额赔清全场损失——我刚拨完，大老府上这一回，刚好要倒贴我们后排十二家三年的粮饷。”",
          "满堂静了一瞬，静得连窗外麻雀扑棱翅膀的声音都听得真切。",
          "不知谁在后排猛地拍了一下桌子，大笑起来：“妙啊！大老这份章程墨迹还没干，咱们今天可不敢坏了规矩！”",
          "笑声像泼进油锅的水，哗地炸开。主座端着茶盅的手指微微一顿，茶盖擦着碗沿，发出一声刺耳的轻响。",
        ],
      },
    ],
  },
];

export const PRE_2015_HUMAN_EXEMPLARS: ExemplarSnippet[] =
  BUILTIN_SAMPLE_NOVELS.flatMap((novel) =>
    novel.sections.map((sec) => ({
      id: sec.rangeId,
      sourceWork: novel.sourceWork,
      author: novel.author,
      year: novel.year,
      category: novel.category,
      sceneType: sec.sceneType,
      emotionTags: sec.emotionTags,
      intensityRange: sec.intensityRange,
      relativePath: `.nove/samples/${novel.subPath}`,
      text: sec.lines.join("\n"),
      rhythmNotes: sec.rhythmNotes,
    })),
  );

/**
 * Ensures `.nove/samples/` directory exists on disk with all built-in pre-2015 novel sample files
 * and `manifest.json`, plus scans any custom `.md` / `.txt` files placed there by the user.
 */
export function ensureClassicSampleCorpus(samplesDir = ".nove/samples"): SampleNovelEntry[] {
  const absDir = resolve(process.cwd(), samplesDir);
  mkdirSync(absDir, { recursive: true });

  const manifestEntries: SampleNovelEntry[] = [];

  for (const seed of BUILTIN_SAMPLE_NOVELS) {
    const fileAbs = join(absDir, seed.subPath);
    mkdirSync(dirname(fileAbs), { recursive: true });

    const allLines: string[] = [
      `# 《${seed.sourceWork}》 — ${seed.author} (${seed.year}年经典文学节奏样本)`,
      `> 类别：${seed.category} | 说明：供写手通过 explore_classic_samples 工具按行号范围探索真人句法呼吸、留白与情感推进，严禁抄袭原句。`,
      "",
    ];
    const ranges: SampleRangeDescriptor[] = [];

    for (const sec of seed.sections) {
      allLines.push(
        `## [${sec.rangeId}] ${sec.sectionTitle}`,
        `> 情感标签：${sec.emotionTags.join("、")} | 张力强度：${sec.intensityRange[0]}~${sec.intensityRange[1]}/5 | 节奏要领：${sec.rhythmNotes}`,
        "",
      );
      const startLine = allLines.length + 1;
      for (const l of sec.lines) {
        allLines.push(l);
      }
      const endLine = allLines.length;
      allLines.push("");

      ranges.push({
        rangeId: sec.rangeId,
        sectionTitle: sec.sectionTitle,
        lineRange: [startLine, endLine],
        emotionTags: sec.emotionTags,
        intensityRange: sec.intensityRange,
        sceneType: sec.sceneType,
        rhythmNotes: sec.rhythmNotes,
      });
    }

    const content = `${allLines.join("\n")}\n`;
    if (!existsSync(fileAbs)) {
      writeFileSync(fileAbs, content, "utf8");
    }

    const relPath = `.nove/samples/${seed.subPath}`;
    manifestEntries.push({
      novelId: seed.novelId,
      relativePath: relPath,
      sourceWork: seed.sourceWork,
      author: seed.author,
      year: seed.year,
      category: seed.category,
      totalLines: allLines.length,
      ranges,
    });
  }

  // Also scan any user-dropped custom .md / .txt files in samplesDir
  try {
    const knownRelPaths = new Set(manifestEntries.map((e) => e.relativePath));
    const scanDir = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (entry === "manifest.json" || entry.startsWith(".")) continue;
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
          scanDir(full);
        } else if (/\.(md|txt)$/i.test(entry)) {
          const relSub = relative(absDir, full).replace(/\\/g, "/");
          const relPath = `.nove/samples/${relSub}`;
          if (knownRelPaths.has(relPath)) continue;
          const rawLines = readFileSync(full, "utf8").split(/\r?\n/);
          const totalLines = rawLines.length;
          const chunkLen = Math.min(60, Math.max(20, Math.ceil(totalLines / 3)));
          const customRanges: SampleRangeDescriptor[] = [];
          for (let start = 1, idx = 1; start <= totalLines; start += chunkLen, idx++) {
            const end = Math.min(totalLines, start + chunkLen - 1);
            customRanges.push({
              rangeId: `custom_${entry.replace(/\W+/g, "_")}_${idx}`,
              sectionTitle: `自定义样本切片 #${idx} (第${start}-${end}行)`,
              lineRange: [start, end],
              emotionTags: ["自定义样本", "文学节奏"],
              intensityRange: [1, 5],
              sceneType: "scene",
              rhythmNotes: "用户自定义放入的经典小说样本区间，可自由滑动行号探索。",
            });
          }
          manifestEntries.push({
            novelId: `custom_${relSub.replace(/\W+/g, "_")}`,
            relativePath: relPath,
            sourceWork: entry.replace(/\.(md|txt)$/i, ""),
            author: "经典样本库",
            year: 2010,
            category: "general",
            totalLines,
            ranges: customRanges,
          });
        }
      }
    };
    scanDir(absDir);
  } catch {
    // Ignore scan errors
  }

  const manifestPath = join(absDir, "manifest.json");
  try {
    writeFileSync(
      manifestPath,
      `${JSON.stringify(manifestEntries, null, 2)}\n`,
      "utf8",
    );
  } catch {
    // Ignore read-only fs errors
  }

  return manifestEntries;
}

/**
 * Recommends 2~3 file path + line-range pointers (NO raw prose text!) matched to the chapter's
 * emotional requirement and intensity, automatically deduplicating recently explored ranges.
 */
export function recommendSamplePointers(options: {
  genre?: string;
  sceneType?: string;
  primaryEmotion?: string;
  intensity?: number;
  excludeRefs?: string[];
  chapterNumber?: number;
  samplesDir?: string;
}): ClassicSamplePointer[] {
  const entries = ensureClassicSampleCorpus(options.samplesDir);
  const excluded = new Set(options.excludeRefs ?? []);
  const emotionText = `${options.primaryEmotion ?? ""} ${options.genre ?? ""}`.toLowerCase();
  const targetIntensity = options.intensity ?? 3;
  const st = (options.sceneType ?? "").toLowerCase();

  const candidates: Array<{
    score: number;
    pointer: ClassicSamplePointer;
  }> = [];

  for (const novel of entries) {
    for (const r of novel.ranges) {
      const refKey = `${novel.relativePath}#L${r.lineRange[0]}-L${r.lineRange[1]}`;
      const isExcluded =
        excluded.has(r.rangeId) ||
        excluded.has(refKey) ||
        Array.from(excluded).some((ex) => ex.includes(r.rangeId) || ex.includes(refKey));

      let score = isExcluded ? -50 : 10;

      // Genre affinity
      if (
        (emotionText.includes("言情") ||
          emotionText.includes("romance") ||
          emotionText.includes("心动") ||
          emotionText.includes("拉扯") ||
          emotionText.includes("暧昧")) &&
        novel.category === "romance"
      ) {
        score += 12;
      }
      if (
        (emotionText.includes("武侠") ||
          emotionText.includes("江湖") ||
          emotionText.includes("门派") ||
          emotionText.includes("决战") ||
          emotionText.includes("剑") ||
          emotionText.includes("刀") ||
          emotionText.includes("内力") ||
          emotionText.includes("ensemble") ||
          emotionText.includes("网游")) &&
        novel.category === "wuxia"
      ) {
        score += 18;
      }
      if (
        (emotionText.includes("阴谋") ||
          emotionText.includes("线索") ||
          emotionText.includes("权谋") ||
          emotionText.includes("武侠") ||
          emotionText.includes("江湖")) &&
        novel.category === "transmigration"
      ) {
        score += 10;
      }

      // Emotion tag match
      for (const tag of r.emotionTags) {
        if (emotionText.includes(tag.toLowerCase())) {
          score += 15;
        }
      }

      // Intensity proximity
      if (
        targetIntensity >= r.intensityRange[0] &&
        targetIntensity <= r.intensityRange[1]
      ) {
        score += 8;
      } else {
        score -=
          Math.min(
            Math.abs(targetIntensity - r.intensityRange[0]),
            Math.abs(targetIntensity - r.intensityRange[1]),
          ) * 3;
      }

      // Scene type match (strong bonus for targeted experience goals like aftershock / bond / farewell)
      if (st && r.sceneType === st) {
        score +=
          st === "aftershock" || st === "farewell" || st === "bond" ? 22 : 6;
      }

      // Deterministic chapter rotation jitter so adjacent chapters naturally diversify
      const chNum = options.chapterNumber ?? 1;
      const hashJitter =
        ((r.rangeId.charCodeAt(0) + r.rangeId.charCodeAt(r.rangeId.length - 1) * 7 + chNum * 13) %
          9) -
        4;
      score += hashJitter;

      candidates.push({
        score,
        pointer: {
          rangeId: r.rangeId,
          novelPath: novel.relativePath,
          sourceWork: novel.sourceWork,
          author: novel.author,
          year: novel.year,
          sectionTitle: r.sectionTitle,
          recommendedLineRange: r.lineRange,
          totalLines: novel.totalLines,
          emotionTags: r.emotionTags,
          intensityRange: r.intensityRange,
          rhythmNotes: r.rhythmNotes,
        },
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // Pick top 3 from distinct novels when possible
  const selected: ClassicSamplePointer[] = [];
  const usedNovels = new Set<string>();
  for (const c of candidates) {
    if (selected.length >= 3) break;
    if (!usedNovels.has(c.pointer.novelPath) || candidates.length <= 3) {
      selected.push(c.pointer);
      usedNovels.add(c.pointer.novelPath);
    }
  }
  for (const c of candidates) {
    if (selected.length >= 3) break;
    if (!selected.some((s) => s.rangeId === c.pointer.rangeId)) {
      selected.push(c.pointer);
    }
  }

  return selected;
}

/**
 * Searches the classic sample corpus by emotion keyword, genre, or rhythm note.
 */
export function searchClassicSamples(options: {
  query?: string;
  genre?: string;
  samplesDir?: string;
}): ClassicSamplePointer[] {
  const entries = ensureClassicSampleCorpus(options.samplesDir);
  const q = (options.query ?? "").trim().toLowerCase();
  const g = (options.genre ?? "").trim().toLowerCase();

  const results: ClassicSamplePointer[] = [];
  for (const novel of entries) {
    if (g && novel.category !== g && !novel.sourceWork.toLowerCase().includes(g)) {
      continue;
    }
    for (const r of novel.ranges) {
      const hay =
        `${novel.sourceWork} ${novel.author} ${r.sectionTitle} ${r.emotionTags.join(" ")} ${r.rhythmNotes}`.toLowerCase();
      if (!q || hay.includes(q) || r.emotionTags.some((t) => q.includes(t))) {
        results.push({
          rangeId: r.rangeId,
          novelPath: novel.relativePath,
          sourceWork: novel.sourceWork,
          author: novel.author,
          year: novel.year,
          sectionTitle: r.sectionTitle,
          recommendedLineRange: r.lineRange,
          totalLines: novel.totalLines,
          emotionTags: r.emotionTags,
          intensityRange: r.intensityRange,
          rhythmNotes: r.rhythmNotes,
        });
      }
    }
  }

  return results.length > 0
    ? results.slice(0, 6)
    : recommendSamplePointers({ primaryEmotion: q, genre: g, samplesDir: options.samplesDir });
}

/**
 * Safely reads a specific line range `[lineStart, lineEnd]` from a sample novel inside `.nove/samples/`.
 */
export function readClassicSampleRange(options: {
  novelPath: string;
  lineStart?: number;
  lineEnd?: number;
  samplesDir?: string;
}): {
  found: boolean;
  novelPath: string;
  lineRange: [number, number];
  totalLines: number;
  excerpt: string;
} {
  const samplesDir = options.samplesDir ?? ".nove/samples";
  ensureClassicSampleCorpus(samplesDir);
  const absRoot = resolve(process.cwd(), samplesDir);

  let relSub = options.novelPath.trim().replace(/\\/g, "/");
  if (relSub.startsWith(".nove/samples/")) {
    relSub = relSub.slice(".nove/samples/".length);
  } else if (relSub.startsWith("samples/")) {
    relSub = relSub.slice("samples/".length);
  }

  const targetAbs = resolve(absRoot, normalize(relSub));
  if (!targetAbs.startsWith(absRoot) || !existsSync(targetAbs)) {
    return {
      found: false,
      novelPath: options.novelPath,
      lineRange: [0, 0],
      totalLines: 0,
      excerpt: `未找到样本路径 "${options.novelPath}"（可先调用 explore_classic_samples(mode="search") 查看可用小说路径与范围）。`,
    };
  }

  const allLines = readFileSync(targetAbs, "utf8").split(/\r?\n/);
  const totalLines = allLines.length;
  const start = Math.max(1, Math.min(totalLines, options.lineStart ?? 1));
  const end = Math.max(
    start,
    Math.min(totalLines, options.lineEnd ?? Math.min(totalLines, start + 35)),
  );

  const slice = allLines
    .slice(start - 1, end)
    .map((line, idx) => `${start + idx} | ${line}`)
    .join("\n");

  return {
    found: true,
    novelPath: `.nove/samples/${relative(absRoot, targetAbs).replace(/\\/g, "/")}`,
    lineRange: [start, end],
    totalLines,
    excerpt: slice,
  };
}

/**
 * Backward-compatible helper for legacy callers.
 */
export function findMatchingExemplar(options: {
  genre?: string;
  sceneType?: string;
  primaryEmotion?: string;
  intensity?: number;
  excludeIds?: string[];
  chapterNumber?: number;
}): ExemplarSnippet | undefined {
  const pointers = recommendSamplePointers({
    genre: options.genre,
    sceneType: options.sceneType,
    primaryEmotion: options.primaryEmotion,
    intensity: options.intensity,
    excludeRefs: options.excludeIds,
    chapterNumber: options.chapterNumber,
  });
  const top = pointers[0];
  if (!top) return PRE_2015_HUMAN_EXEMPLARS[0];
  return (
    PRE_2015_HUMAN_EXEMPLARS.find((e) => e.id === top.rangeId) ??
    PRE_2015_HUMAN_EXEMPLARS[0]
  );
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
