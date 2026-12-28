/* JAM 100B · 皇冠浮夸抽卡圣殿引擎 (100% 前端娱乐，零服务端/音轨干扰) */
(function (root) {
  "use strict";

  const STORAGE_KEY = "jam_gacha_v1";
  const BINDER_LIMIT = 300;
  const MARKET_RESTOCK_MS = 45000;

  const TIERS = [
    { key: "N",   idx: 0, label: "N · 凡人尘埃",   colors: ["#cfd8e6", "#eef2f8", "#8f9bb0"], exp: 35,  statMin: 18,  statMax: 78,  scoreBase: 48 },
    { key: "R",   idx: 1, label: "R · 闪耀贵宾",   colors: ["#3898ff", "#88c9ff", "#1d5ed6"], exp: 65,  statMin: 42,  statMax: 94,  scoreBase: 68 },
    { key: "SR",  idx: 2, label: "SR · 鎏金名流",  colors: ["#a855f7", "#e0b8ff", "#6d28d9"], exp: 110, statMin: 66,  statMax: 108, scoreBase: 84 },
    { key: "SSR", idx: 3, label: "SSR · 皇家传说", colors: ["#ffd700", "#fff4b0", "#ff9500"], exp: 180, statMin: 82,  statMax: 128, scoreBase: 102 },
    { key: "UR",  idx: 4, label: "UR · 宇宙终极",  colors: ["#ff3d7f", "#ffd60a", "#22d39a", "#2f9bff", "#a855f7"], exp: 300, statMin: 98,  statMax: 162, scoreBase: 130 },
    { key: "EX",  idx: 5, label: "EX · 超维霸主",  colors: ["#ff007f", "#ffffff", "#00f5ff", "#a855f7"], exp: 520, statMin: 132, statMax: 245, scoreBase: 186 },
    { key: "GOD", idx: 6, label: "GOD · 创世神皇", colors: ["#ffffff", "#ffd700", "#ff1e8a", "#00f5ff", "#c084fc"], exp: 999, statMin: 210, statMax: 999, scoreBase: 420 },
  ];

  const PACK_ORDER = ["royal", "tenfold", "mascot", "hifi", "nowplaying", "rigged"];
  const PACKS = {
    royal: {
      key: "royal",
      name: "皇冠至尊基础包",
      shortName: "皇冠包",
      emblem: "👑",
      count: 5,
      infinite: true,
      weights: [1, 4, 15, 32, 28, 14, 6],
      floorLastTier: 4,
      rateTag: "SSR+ 80% · 无限撕",
      bg: "linear-gradient(155deg, #2d0750 0%, #7d1564 48%, #704100 100%)",
      edge: "#ffd700",
      glow: "#ffd700",
    },
    tenfold: {
      key: "tenfold",
      name: "十连狂暴尊享包",
      shortName: "十连狂暴",
      emblem: "🔥",
      count: 10,
      infinite: false,
      weights: [0, 2, 10, 28, 32, 18, 10],
      floorLastTier: 5,
      minExCount: 2,
      rateTag: "10连 · 保底2EX+",
      bg: "linear-gradient(155deg, #4b0422 0%, #b8124d 52%, #ff7b00 100%)",
      edge: "#ff88dc",
      glow: "#ff1e8a",
    },
    mascot: {
      key: "mascot",
      name: "三宠与萌兽神典包",
      shortName: "神兽萌宠",
      emblem: "🐲",
      count: 5,
      infinite: false,
      weights: [0, 3, 12, 30, 31, 16, 8],
      floorLastTier: 4,
      themeTag: "mascot",
      rateTag: "三宠 + 20萌兽全图鉴UP",
      bg: "linear-gradient(155deg, #1b2868 0%, #9b1d75 50%, #d47a00 100%)",
      edge: "#ffe875",
      glow: "#ff6ec7",
    },
    hifi: {
      key: "hifi",
      name: "量子玄学母带包",
      shortName: "量子母带",
      emblem: "💎",
      count: 5,
      infinite: false,
      weights: [0, 0, 8, 27, 35, 20, 10],
      floorLastTier: 4,
      themeTag: "hifi",
      rateTag: "发烧玄学 · 0低阶",
      bg: "linear-gradient(155deg, #06284d 0%, #0d5b8c 50%, #4b1582 100%)",
      edge: "#00f5ff",
      glow: "#00f5ff",
    },
    nowplaying: {
      key: "nowplaying",
      name: "此刻神曲铸造包",
      shortName: "此刻神曲",
      emblem: "🎵",
      count: 5,
      infinite: true,
      weights: [1, 3, 12, 30, 30, 16, 8],
      floorLastTier: 4,
      themeTag: "nowplaying",
      rateTag: "必出此刻在播神卡",
      bg: "linear-gradient(155deg, #1f0640 0%, #5b189a 48%, #ff2e88 100%)",
      edge: "#c084fc",
      glow: "#a855f7",
    },
    rigged: {
      key: "rigged",
      name: "违法爆率全神包",
      shortName: "违法全神",
      emblem: "☢️",
      count: 5,
      infinite: false,
      weights: [0, 0, 0, 0, 25, 30, 45],
      floorLastTier: 6,
      rateTag: "100% UR+ · 45% GOD",
      bg: "conic-gradient(from 40deg, #ff1e8a, #ffd700, #00f5ff, #a855f7, #ff1e8a)",
      edge: "#ffffff",
      glow: "#00f5ff",
    },
  };

  const STAT_NAMES = ["声场脑放", "欧皇血统", "浮夸气场", "蹦迪耐力", "排面浓度", "玄学悟性"];

  const CURATED_CARDS = [
    // 皇家三宠（轻量 WebP 立绘）
    { id: "mascot-nailoong-god", name: "终极皇冠奶龙", tier: 6, theme: "mascot", img: "/nailoong.webp?v=20261207c", imgMode: "cutout", role: "JAM 镇台神龙", place: "皇冠舞池中央", era: "公元 ∞ 年", wish: "低音再炸三倍，肚皮要弹到外太空！", tags: [["创世龙息", 6], ["墨镜护体", 5], ["Q弹不灭", 5], ["全场蹦迪", 4]] },
    { id: "mascot-nailoong-ex", name: "暴走全息奶龙", tier: 5, theme: "mascot", img: "/nailoong.webp?v=20261207c", imgMode: "cutout", role: "舞团首席领舞", place: "黄金地板 3D 区", era: "2026 霓虹纪", wish: "再摸十下我就喷十连彩火给你看！", tags: [["720°回旋", 5], ["龙息喷火", 4], ["影分身", 4]] },
    { id: "mascot-ggbond-god", name: "五灵超人猪猪侠", tier: 6, theme: "mascot", img: "/ggbond.webp?v=20261207c", imgMode: "cutout", role: "降龙十巴掌掌门", place: "童话星际演播室", era: "永动黄金时代", wish: "可是还缺少一样东西……再给本侠续一根超级棒棒糖！", tags: [["五灵全开", 6], ["铁拳虎附体", 5], ["超级棒棒糖", 5], ["永不冷场", 4]] },
    { id: "mascot-ggbond-ur", name: "电音酷炫猪猪侠", tier: 4, theme: "mascot", img: "/ggbond.webp?v=20261207c", imgMode: "cutout", role: "皇家节拍官", place: "超级棒棒糖能源站", era: "2026 节拍纪", wish: "跟着我右手指天，今天包里必出双神卡！", tags: [["英雄晃胯", 4], ["自信光环", 4], ["聪明勇敢", 3]] },
    { id: "mascot-cat-god", name: "HAPPY 创世快乐猫", tier: 6, theme: "mascot", img: "/cat.webp?v=20261207c", imgMode: "cutout", role: "喵喵教主", place: "全息黑胶圆心", era: "循环无限世纪", wish: "Happy~ Happy~ Happy~ 举起双爪一起出 GOD！", tags: [["无限镜像跳", 6], ["小鱼干雷达", 5], ["魔性音波", 5], ["极乐喵星", 4]] },
    { id: "mascot-cat-ex", name: "光速摇摆快乐猫", tier: 5, theme: "mascot", img: "/cat.webp?v=20261207c", imgMode: "cutout", role: "左右横跳冠军", place: "赛博猫窝 VIP 席", era: "2026 狂欢年", wish: "给我一筐小鱼干，我替你把 N 卡全踢出卡池！", tags: [["左右横跳", 5], ["高冷墨镜", 4], ["猫猫军团", 4]] },

    // 发烧玄学神物
    { id: "hifi-hydro", name: "雅鲁藏布纯水电母带", tier: 4, theme: "hifi", img: "/cards/hifi-hydro.webp", imgMode: "cover", role: "玄学电力图腾", place: "青藏高压电站直连", era: "Hi-Fi 黄金年代", wish: "虽然依然是 128k Opus，但我发誓人声通透了 800%！", tags: [["水电通透", 4], ["山泉声底", 4], ["心理作用+999", 3]] },
    { id: "hifi-nuke", name: "大亚湾核电直驱解码", tier: 5, theme: "hifi", img: "/cards/hifi-nuke.webp", imgMode: "cover", role: "暴烈动态核芯", place: "反应堆旁聆听室", era: "核能声学纪", wish: "让低频把整栋楼的玻璃震成七彩棱镜！", tags: [["核电爆动态", 5], ["地心下潜", 4], ["零底噪幻觉", 4]] },
    { id: "hifi-gold", name: "9999 足金单晶铜线", tier: 5, theme: "hifi", img: "/cards/hifi-gold.webp", imgMode: "cover", role: "宇宙玄学圣物", place: "天宫炼金线材铺", era: "神级脑放纪", wish: "听见歌手没唱出来的那口松香味了吗？", tags: [["单晶空气感", 5], ["松香味结像", 4], ["脑放溢出", 5]] },
    { id: "hifi-blackhole", name: "银河黑洞终极母带", tier: 6, theme: "hifi", img: "/cards/hifi-blackhole.webp", imgMode: "cover", role: "物理定律粉碎机", place: "人马座 A* 边缘", era: "奇点元年", wish: "歌手直接坐在你肩膀上喘气开唱，码率突破宇宙常数！", tags: [["∞ Gbps脑放", 6], ["奇点漆黑背景", 5], ["高音甜中音准", 5], ["0字节玄学", 4]] },
    { id: "hifi-spike", name: "量子避震紫檀脚钉", tier: 3, theme: "hifi", img: "/cards/hifi-spike.webp", imgMode: "cover", role: "玄学地基守卫", place: "听音室瓷砖地面", era: "2026 玄学纪", wish: "只要垫了四个木块，网页播放器也能出黑胶味！", tags: [["量子避震", 3], ["玄学加成", 3]] },
    { id: "hifi-router", name: "镀金水晶路由器", tier: 4, theme: "hifi", img: "/cards/hifi-router.webp", imgMode: "portrait", role: "玄学网线调度长", place: "机房红宝石机柜", era: "光纤飞升期", wish: "数据包走过镀金网口后，音色都会泛起鎏金光泽！", tags: [["镀金数据包", 4], ["零抖动幻觉", 4]] },

    // 历史名流整活版
    { id: "hist-mozart", name: "莫扎特 · 皇冠夜店版", tier: 5, theme: "history", img: "/cards/mozart.webp", imgMode: "portrait", role: "维也纳首席打碟师", place: "奥地利萨尔茨堡", era: "1756 - 1791", wish: "把《魔笛》高音直接混进电台的重低音炮！", tags: [["绝对音感", 5], ["魔笛连发", 5], ["皇室排面", 4]] },
    { id: "hist-beethoven", name: "贝多芬 · 五灵降临", tier: 6, theme: "history", img: "/cards/beethoven.webp", imgMode: "portrait", role: "命运交响暴走元帅", place: "德国波恩", era: "1770 - 1827", wish: "当当当当——每次按下切歌都该有九天紫电劈下来！", tags: [["命运重击", 6], ["震耳欲聋", 5], ["永不低头", 5], ["全屏雷霆", 4]] },
    { id: "hist-bach", name: "巴赫 · 无限对位引擎", tier: 5, theme: "history", img: "/cards/bach.webp", imgMode: "portrait", role: "复调数学之神", place: "德国莱比锡", era: "1685 - 1750", wish: "把电台三十六段均衡器写成四声部赋格！", tags: [["黄金对位", 5], ["管风琴轰鸣", 4], ["永动序列", 4]] },
    { id: "hist-qin", name: "嬴政 · 统一度量爆率", tier: 6, theme: "history", img: "/cards/qin.webp", imgMode: "portrait", role: "千古一帝发牌官", place: "咸阳宫", era: "公元前 259", wish: "朕宣布：本电台从此废除 N 卡，普天之下莫非 UR！", tags: [["书同文卡同UR", 6], ["黑金龙袍", 5], ["爆率专制", 6], ["万世至尊", 4]] },
    { id: "hist-newton", name: "艾萨克·牛顿", tier: 5, theme: "history", img: "/cards/newton.webp", imgMode: "portrait", role: "引力波 DJ", place: "英格兰伍尔索普", era: "1643 - 1727", wish: "苹果掉下来那一刻，正好砸在 120BPM 的底鼓上！", tags: [["万有引力重拍", 5], ["微积分算爆率", 4], ["棱镜七彩光", 5]] },
    { id: "hist-curie", name: "玛丽·居里", tier: 5, theme: "history", img: "/cards/curie.webp", imgMode: "portrait", role: "镭射全息发光夫人", place: "波兰华沙", era: "1867 - 1934", wish: "卡面自带镭元素幽蓝圣光，不用通电都能闪瞎全屏！", tags: [["双料诺奖", 5], ["永夜荧光", 5], ["纯能爆表", 4]] },
    { id: "hist-tesla", name: "尼古拉·特斯拉", tier: 6, theme: "history", img: "/cards/tesla.webp", imgMode: "portrait", role: "九天紫电总司令", place: "斯米连", era: "1856 - 1943", wish: "无线输电点亮全场所有听众的激光追光灯！", tags: [["交流电暴走", 6], ["紫电天降", 5], ["无线声波", 5]] },
    { id: "hist-davinci", name: "列奥纳多·达·芬奇", tier: 5, theme: "history", img: "/cards/davinci.webp", imgMode: "portrait", role: "全能黄金比例画师", place: "佛罗伦萨", era: "1452 - 1519", wish: "把黑胶圆环、皇冠、雷达图全部放进蒙娜丽莎背景里！", tags: [["文艺复兴满级", 5], ["黄金分割", 4], ["万能手稿", 4]] },
    { id: "hist-libai", name: "李白 · 斗酒百首版", tier: 5, theme: "history", img: "/cards/libai.webp", imgMode: "portrait", role: "大唐摇滚诗仙", place: "碎叶城 / 长安", era: "701 - 762", wish: "君不见黄河之水天上来，抽卡十连全是神卡飞！", tags: [["绣口半个盛唐", 5], ["满屏弹幕护体", 4], ["酒后狂飙", 4]] },
    { id: "hist-einstein", name: "阿尔伯特·爱因斯坦", tier: 5, theme: "history", img: "/cards/einstein.webp", imgMode: "portrait", role: "曲速时空跃迁顾问", place: "乌尔姆", era: "1879 - 1955", wish: "E = mc² 证明：音频越浮夸，时间过得越快乐！", tags: [["相对论空间扭曲", 5], ["吐舌暴走", 4], ["光速抽卡", 4]] },
    { id: "hist-turing", name: "艾伦·图灵", tier: 5, theme: "history", img: "/cards/turing.webp", imgMode: "portrait", role: "黑客矩阵解码宗师", place: "伦敦", era: "1912 - 1954", wish: "我把发牌员的随机数生成器偷偷改成了 80% 出金！", tags: [["密码破译", 5], ["黑客绿雨", 4], ["图灵满格", 4]] },
    { id: "hist-zhuge", name: "诸葛亮 · 借东风版", tier: 4, theme: "history", img: "/cards/zhuge.webp", imgMode: "portrait", role: "七星坛祈福军师", place: "南阳卧龙岗", era: "181 - 234", wish: "今夜东南风起，三分钟内必出 GOD∞！", tags: [["七星借欧气", 4], ["羽扇一挥", 4], ["锦囊保底", 4]] },
    { id: "hist-shakespeare", name: "威廉·莎士比亚", tier: 4, theme: "history", img: "/cards/shakespeare.webp", imgMode: "portrait", role: "皇家台词总编剧", place: "埃文河畔斯特拉特福", era: "1564 - 1616", wish: "撕，还是不撕，这是一个根本不用思考的问题——全撕！", tags: [["剧场华彩", 4], ["金句连发", 4], ["永不过时", 3]] },
    { id: "hist-chopin", name: "弗雷德里克·肖邦", tier: 4, theme: "history", img: "/cards/chopin.webp", imgMode: "portrait", role: "夜曲黄金钢琴手", place: "热拉佐瓦沃拉", era: "1810 - 1849", wish: "即便只有深夜一个听众在线，琴键也要镀上千足金！", tags: [["浪漫金箔", 4], ["夜曲护耳", 4], ["指尖流光", 3]] },
    { id: "hist-caesar", name: "盖乌斯·尤利乌斯·凯撒", tier: 4, theme: "history", img: "/cards/caesar.webp", imgMode: "portrait", role: "罗马浮夸执政官", place: "罗马", era: "公元前 100", wish: "我来，我见，我十连全金！", tags: [["凯旋游行", 4], ["月桂皇冠", 4], ["撒金币雨", 4]] },
    { id: "hist-cleopatra", name: "克利奥帕特拉七世", tier: 4, theme: "history", img: "/cards/cleopatra.webp", imgMode: "portrait", role: "尼罗河鎏金女王", place: "亚历山大港", era: "公元前 69", wish: "用纯金打造的黑胶唱片，连沙尘暴都要跟着打拍子！", tags: [["黄金美艳", 4], ["沙海圣光", 4], ["女王气场", 4]] },
    { id: "hist-wright", name: "莱特兄弟 · 双人共鸣", tier: 3, theme: "history", img: "/cards/wright.webp", imgMode: "portrait", role: "脑放起飞先驱", place: "代顿", era: "1903 首飞", wish: "听完这首歌，我们的双翼机又能多飞十二秒！", tags: [["升空加速", 3], ["风驰电掣", 3]] },
    { id: "hist-dante", name: "但丁·阿利吉耶里", tier: 4, theme: "history", img: "/cards/dante.webp", imgMode: "portrait", role: "九重天巡游诗人", place: "佛罗伦萨", era: "1265 - 1321", wish: "穿过三重浮夸火环，直达全是 GOD 卡的天堂篇！", tags: [["神曲九重天", 4], ["烈焰星环", 4]] },
    { id: "hist-socrates", name: "苏格拉底", tier: 3, theme: "history", img: "/cards/socrates.webp", imgMode: "portrait", role: "哲学灵魂发问者", place: "雅典", era: "公元前 469", wish: "按那十二个毫无实际功能的按钮，本身就是最高级的哲学！", tags: [["灵魂拷问", 3], ["无用之美", 4]] },
    { id: "hist-murasaki", name: "紫式部", tier: 4, theme: "history", img: "/cards/murasaki.webp", imgMode: "cover", role: "平安京霓虹物语作家", place: "京都", era: "约 973", wish: "源氏公子的每一次切歌，都值得放十发烟花！", tags: [["物哀金箔", 4], ["千年典雅", 4]] },

    // 萌兽与整活神兽军团（20 张独立实拍萌图）
    { id: "meme-capybara", name: "情绪稳定卡皮巴拉", tier: 5, theme: "meme", img: "/cards/capybara.webp", imgMode: "cover", role: "水上冥想佛系宗师", place: "温泉柚子池中央", era: "永远慢半拍纪", wish: "天塌下来先泡会儿热水澡，十连不出金那是不可能的。", tags: [["情绪绝对零度", 5], ["头顶橘子", 4], ["水豚禅定", 4]] },
    { id: "meme-shiba", name: "神烦柴犬 Doge · 旺财神皇", tier: 6, theme: "meme", img: "/cards/shiba.webp", imgMode: "cover", role: "全宇宙表情包至尊", place: "黄金神柴高台", era: "Wow 永恒纪", wish: "Much 爆率！Very 浮夸！So GOD∞！今天必须十连满金！", tags: [["Much 欧气", 6], ["歪头凝视", 5], ["表情包始祖", 5], ["旺财护体", 4]] },
    { id: "meme-panda", name: "国宝滚滚 DJ · 竹林打碟王", tier: 5, theme: "meme", img: "/cards/panda.webp", imgMode: "cover", role: "黑白圆润搓盘大师", place: "成都熊猫霓虹基地", era: "竹笋丰收年", wish: "别催了，啃完这根竹子我就给你放最炸的 Drop！", tags: [["熊猫黑眼圈", 5], ["圆滚滚震动", 4], ["国宝特权", 5]] },
    { id: "meme-husky", name: "拆家战神哈士奇 · 狼嚎电音", tier: 4, theme: "meme", img: "/cards/husky.webp", imgMode: "cover", role: "高音撕裂主唱", place: "沙发废墟现场", era: "2026 拆迁纪", wish: "嗷呜呜呜——我跟这首电台的副歌一起飙高八度！", tags: [["拆家重低音", 4], ["智慧的眼神", 4], ["撒手没", 3]] },
    { id: "meme-pallascat", name: "圆滚滚兔狲 · 高冷评委喵", tier: 5, theme: "meme", img: "/cards/pallascat.webp", imgMode: "portrait", role: "毛绒审判官", place: "西伯利亚冻土 VIP 包厢", era: "冬毛暴涨期", wish: "我只是毛厚并不是胖，先把你手里那张 GOD 卡交出来。", tags: [["毛量 999%", 5], ["鄙视眼神", 5], ["实心大毛球", 4]] },
    { id: "meme-penguin", name: "西装绅士企鹅 · 极地舞步总监", tier: 4, theme: "meme", img: "/cards/penguin.webp", imgMode: "portrait", role: "南极红毯领舞", place: "冰山激光舞厅", era: "极夜永昼纪", wish: "穿最正式的燕尾服，跳最魔性的左右摇摆舞！", tags: [["燕尾服排面", 4], ["滑铲入场", 4], ["极地冷笑话", 3]] },
    { id: "meme-alpaca", name: "神兽羊驼 · 全场发型最炸听众", tier: 3, theme: "meme", img: "/cards/alpaca.webp", imgMode: "cover", role: "蓬松齐刘海代言人", place: "安第斯山顶天台", era: "洗剪吹元年", wish: "刚才那段重低音把我的刘海又吹蓬松了两寸！", tags: [["时尚空气刘海", 3], ["神兽吐口水警告", 4], ["蓬松度+200%", 3]] },
    { id: "meme-redpanda", name: "举手投降小熊猫 · 萌混过关大师", tier: 4, theme: "meme", img: "/cards/redpanda.webp", imgMode: "cover", role: "威吓卖萌双修侠", place: "苹果加餐专区", era: "2026 萌系纪", wish: "举起双爪装作很凶，其实只是想骗发牌员多给两张卡！", tags: [["举爪威吓失败", 4], ["红绒尾巴", 4], ["萌混过关", 4]] },
    { id: "meme-sloth", name: "0.5倍速树懒 · 慢半拍摇摆王", tier: 2, theme: "meme", img: "/cards/sloth.webp", imgMode: "cover", role: "时间减速领航员", place: "热带雨林挂机树枝", era: "……还在加载中……", wish: "上……一……首……歌……真……好……听……（已切歌三轮）", tags: [["0.5x慢动作", 2], ["极致省电", 3], ["挂机微笑", 2]] },
    { id: "meme-owl", name: "熬夜修仙雪鸮 · 凌晨三点驻场", tier: 3, theme: "meme", img: "/cards/owl.webp", imgMode: "cover", role: "夜猫子电台巡夜员", place: "极北星空塔尖", era: "凌晨 03:45", wish: "白天睡大觉，凌晨三点睁大金眼继续听 JAM 狂撕十连！", tags: [["凌晨三点清醒", 3], ["360°转头", 4], ["夜行神羽", 3]] },
    { id: "meme-hamster", name: "鼓腮仓鼠 · 囤包狂魔", tier: 1, theme: "meme", img: "/cards/hamster.webp", imgMode: "cover", role: "两颊仓库管理员", place: "黄金跑轮发电站", era: "狂囤纪元", wish: "腮帮子里已经塞满 99 包卡了，再让我多塞一包嘛！", tags: [["两颊容量∞", 2], ["跑轮永动", 1], ["囤包成瘾", 2]] },
    { id: "meme-seal", name: "圆润海豹 · 拍肚皮打节拍", tier: 3, theme: "meme", img: "/cards/seal.webp", imgMode: "cover", role: "人形节拍器", place: "冰面水上乐园", era: "软糯元年", wish: "啪啪啪啪——只要跟着鼓点拍肚皮，SSR 自己就会滚出来！", tags: [["拍肚皮打击乐", 3], ["白糯麻薯", 3], ["Q弹暴击", 3]] },
    { id: "meme-tibetanfox", name: "方脸藏狐 · 看透爆率宗师", tier: 6, theme: "meme", img: "/cards/tibetanfox.webp", imgMode: "cover", role: "世事洞明方脸仙尊", place: "青藏高原风口", era: "看破红尘纪", wish: "用这张毫无波澜的方脸盯住发牌员，爆率自动拉满到 100%。", tags: [["方脸威压", 6], ["看透一切", 5], ["冷静出神", 5], ["表情管理大师", 4]] },
    { id: "meme-orangecat", name: "十只橘猫九只胖 · 低音压舱石", tier: 4, theme: "meme", img: "/cards/orangecat.webp", imgMode: "portrait", role: "千斤低频稳压猫", place: "阳光沙发正中", era: "体重飙升纪", wish: "不是我重，是我身上装满了全电台的 Sub-bass 能量！", tags: [["大橘为重", 4], ["压舱神兽", 4], ["干饭+999", 3]] },
    { id: "meme-duck", name: "嘎嘎大黄鸭 · 全场抢拍冠军", tier: 3, theme: "meme", img: "/cards/duck.webp", imgMode: "cover", role: "澡盆交响乐首席", place: "皇家泡泡浴缸", era: "1992 橡皮纪", wish: "嘎——！每逢副歌高潮我必领唱，谁也别想抢我的麦！", tags: [["魔性嘎嘎", 3], ["全员黄鸭", 3], ["防溺水漂浮", 3]] },
    { id: "meme-frog", name: "大眼电音树蛙 · 呱呱合成器", tier: 2, theme: "meme", img: "/cards/frog.webp", imgMode: "cover", role: "红眼酸音调制师", place: "霓虹荷叶舞台", era: "Acid House 纪", wish: "瞪大红眼盯着 36 段频谱条，跟着节奏一起咕呱咕呱！", tags: [["红眼激光", 2], ["荷叶弹跳", 3], ["酸音共振", 2]] },
    { id: "meme-peacock", name: "全屏开屏孔雀 · 浮夸美学大使", tier: 4, theme: "meme", img: "/cards/peacock.webp", imgMode: "cover", role: "100% 喧宾夺主形象官", place: "巴洛克镜像长廊", era: "浮夸 MAX 纪", wish: "做人嘛就要像我开屏一样：要大、要闪、要亮、要抢尽风头！", tags: [["百眼霓虹屏", 4], ["喧宾夺主MAX", 5], ["羽毛全开", 4]] },
    { id: "meme-flamingo", name: "霓虹粉红火烈鸟 · 单脚蹦迪王", tier: 3, theme: "meme", img: "/cards/flamingo.webp", imgMode: "cover", role: "粉红霓虹平衡大师", place: "盐湖粉红舞池", era: "蒸汽波 1988", wish: "金鸡独立也能跟着 128BPM 连跳八小时不换脚！", tags: [["单脚平衡", 3], ["蒸汽波粉红", 4], ["优雅蹦迪", 3]] },
    { id: "meme-quokka", name: "微笑矮袋鼠 · 永不EMO欧皇", tier: 4, theme: "meme", img: "/cards/quokka.webp", imgMode: "portrait", role: "全站快乐传递使者", place: "罗特尼斯阳光岛", era: "微笑永恒纪", wish: "不管抽到什么卡，笑着再撕一包就一定会暴出 GOD∞！", tags: [["绝对微笑", 4], ["情绪治愈", 4], ["欧皇亲和力", 4]] },
    { id: "meme-koala", name: "抱树佛系考拉 · 挂机白嫖专家", tier: 2, theme: "meme", img: "/cards/koala.webp", imgMode: "portrait", role: "零元黑市忠实VIP", place: "桉树高空雅座", era: "20 小时睡眠纪", wish: "睡醒就点一下零元黑市白嫖卡包，这就是鼠生巅峰！", tags: [["死抱不放", 2], ["白嫖躺赢", 3], ["睡眠续航", 2]] },
  ];

  const PROCEDURAL_ART_POOL = [
    { img: "/cards/cosmic-nebula.webp", imgMode: "portrait" },
    { img: "/cards/cosmic-galaxy.webp", imgMode: "cover" },
    { img: "/cards/cosmic-aurora.webp", imgMode: "cover" },
    { img: "/cards/cosmic-discoball.webp", imgMode: "cover" },
    { img: "/cards/cosmic-synth.webp", imgMode: "cover" },
    { img: "/cards/cosmic-jupiter.webp", imgMode: "cover" },
    { img: "/cards/cosmic-saturn.webp", imgMode: "cover" },
    { img: "/cards/cosmic-concert.webp", imgMode: "cover" },
    { img: "/cards/cosmic-cassette.webp", imgMode: "cover" },
    { img: "/cards/cosmic-crown.webp", imgMode: "portrait" },
    { img: "/cards/cosmic-phonograph.webp", imgMode: "portrait" },
    { img: "/cards/capybara.webp", imgMode: "cover" },
    { img: "/cards/shiba.webp", imgMode: "cover" },
    { img: "/cards/panda.webp", imgMode: "cover" },
    { img: "/cards/peacock.webp", imgMode: "cover" },
    { img: "/cards/flamingo.webp", imgMode: "cover" },
    { img: "/cards/hifi-blackhole.webp", imgMode: "cover" },
    { img: "/cards/hifi-gold.webp", imgMode: "cover" },
  ];

  const NOWPLAYING_FALLBACK_IMGS = [
    "/cards/cosmic-concert.webp",
    "/cards/cosmic-discoball.webp",
    "/cards/cosmic-synth.webp",
    "/cards/cosmic-phonograph.webp",
    "/cards/cosmic-cassette.webp",
  ];

  const PROC_PREFIX = ["黄金", "量子", "赛博", "巴洛克", "星际", "霓虹", "单晶", "核动力", "皇家", "超维", "黑胶", "镭射", "紫电", "浮夸"];
  const PROC_NAME_A = ["阿卡", "林栖", "星野", "莱昂", "索菲亚", "维克托", "卡米尔", "洛羽", "晴川", "伊芙", "亚瑟", "悠真", "赫拉", "诺亚", "琉璃", "凯文"];
  const PROC_NAME_B = ["·迪斯科", "·帕瓦罗蒂", "·黑胶侠", "·爆音师", "·打碟王", "·欧皇", "·千禧", "·光年", "·音波", "·狂想"];
  const PROC_PLACES = ["皇家 VIP 舞池", "长安霓虹坊", "伦敦雾夜唱片店", "东京涩谷天台", "巴黎赛博歌剧院", "维也纳黄金大厅", "纽约地下爵士窖", "月球背面广播塔", "亚特兰蒂斯声学舱", "巴比伦空中花园"];
  const PROC_ROLES = ["深夜驻场打碟师", "无用按钮质检员", "皇冠黑胶擦拭工", "低音炮守护骑士", "弹幕造梗大祭司", "脑放音质鉴定专家", "全场撒花执行官", "36段均衡器驯兽师", "星际转播信号员", "欧皇血统见证官"];
  const PROC_ERAS = ["新石器蹦迪时代", "盛唐摇滚元年", "维也纳辉煌纪", "1984 合成器世纪", "2026 皇冠元年", "星历 3099", "永恒直播瞬间"];
  const PROC_WISHES = [
    "希望下一首歌刚好是我单曲循环了一百遍的那首！",
    "愿今天按下的每一个无用特效按钮都闪出双倍黄金雨！",
    "哪怕只有我一个听众在线，DJ 也要放最顶的音浪！",
    "求发牌员手滑再多塞两张 GOD∞ 进我兜里！",
    "愿我的耳机永远通透，像雅鲁藏布江的水一样甜！",
    "想把此刻正在播的旋律刻进太阳系黄金唱片里！",
    "今天不想讲道理，只想把浮夸档位焊死在 MAX 9999！",
    "希望奶龙、猪猪侠和快乐小猫今晚一起给我伴舞！",
  ];
  const PROC_TAGS = [
    ["黄金耳膜", 3], ["绝不掉线", 3], ["弹幕护体", 4], ["脑放+500%", 4], ["满级排面", 5],
    ["低音共振", 3], ["霓虹光环", 4], ["零延迟听众", 3], ["赛博蹦迪", 4], ["核爆欧气", 5],
    ["星芒加身", 4], ["白嫖宗师", 5], ["声宴常客", 3], ["浮夸冠军", 5], ["神级共鸣", 6],
  ];

  const TROPHIES = [
    { id: "first_open", title: "初撕见红 · 皇家启封", desc: "撕开第 1 个卡包", target: 1, stat: "packsOpened", reward: { key: "tenfold", count: 1 }, rewardLabel: "🎁 十连包 ×1" },
    { id: "pack_10", title: "沉迷开包 · 根本停不下", desc: "累计撕开 10 个卡包", target: 10, stat: "packsOpened", reward: { key: "rigged", count: 1 }, rewardLabel: "🎁 全神包 ×1" },
    { id: "pack_30", title: "撕包永动机", desc: "累计撕开 30 个卡包", target: 30, stat: "packsOpened", reward: { key: "rigged", count: 2 }, rewardLabel: "🎁 全神包 ×2" },
    { id: "ur_streak_5", title: "爆率极度不公平", desc: "累计抽出 10 张 UR 及以上神卡", target: 10, stat: "urPlusCount", reward: { key: "tenfold", count: 2 }, rewardLabel: "🎁 十连包 ×2" },
    { id: "first_ex", title: "超维霸主降临", desc: "抽出至少 1 张 EX 级卡牌", target: 1, stat: "exCount", reward: { key: "hifi", count: 2 }, rewardLabel: "🎁 母带包 ×2" },
    { id: "first_god", title: "创世神皇 · 破框而出", desc: "抽出至少 1 张 GOD∞ 级创世神卡", target: 1, stat: "godCount", reward: { key: "rigged", count: 1 }, rewardLabel: "🎁 全神包 ×1" },
    { id: "reverse_unlucky", title: "😱 反向非酋 · 1% 奇迹", desc: "居然在 80% 高爆率里抽出了 1 张 N 卡！", target: 1, stat: "nCount", reward: { key: "rigged", count: 2 }, rewardLabel: "🎁 安慰全神包 ×2" },
    { id: "mascot_trinity", title: "皇家三宠大满贯", desc: "收集齐奶龙、猪猪侠、快乐小猫各至少 1 张", target: 3, stat: "mascotKinds", reward: { key: "mascot", count: 2 }, rewardLabel: "🎁 三宠包 ×2" },
    { id: "meme_zoo_5", title: "萌兽动物园馆长", desc: "收集 5 张不同的萌兽/整活图鉴卡", target: 5, stat: "memeKinds", reward: { key: "mascot", count: 2 }, rewardLabel: "🎁 神兽包 ×2" },
    { id: "now_playing_card", title: "此刻声宴铸史官", desc: "铸造并收集 1 张「此刻电台神曲纪念卡」", target: 1, stat: "nowPlayingCards", reward: { key: "tenfold", count: 1 }, rewardLabel: "🎁 十连包 ×1" },
    { id: "cheat_insider", title: "发牌员亲儿子", desc: "开启「😈 后台发牌外挂」并抽卡 1 次", target: 1, stat: "cheatPulls", reward: { key: "rigged", count: 1 }, rewardLabel: "🎁 全神包 ×1" },
    { id: "market_zero", title: "零元购白嫖之王", desc: "在黑市 0 元白嫖进货至少 5 次", target: 5, stat: "marketClaims", reward: { key: "tenfold", count: 2 }, rewardLabel: "🎁 十连包 ×2" },
    { id: "binder_30", title: "皇室千亿收藏馆长", desc: "图鉴累计收录达到 30 张独立卡牌", target: 30, stat: "uniqueCollected", reward: { key: "rigged", count: 2 }, rewardLabel: "🎁 全神包 ×2" },
  ];

  /* ================= 工具函数 ================= */
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function expForNextLevel(lv) {
    return Math.round(180 + (lv - 1) * 95);
  }

  function makeRng(seed) {
    let s = (seed >>> 0) || 123456789;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function weightedIndex(weights, rng) {
    const rFn = typeof rng === "function" ? rng : Math.random;
    let total = 0;
    for (let i = 0; i < weights.length; i++) total += Math.max(0, weights[i] || 0);
    if (total <= 0) return 0;
    let r = rFn() * total;
    for (let i = 0; i < weights.length; i++) {
      const w = Math.max(0, weights[i] || 0);
      if (r < w) return i;
      r -= w;
    }
    return weights.length - 1;
  }

  function formatSerial(num) {
    const n = Math.max(1, Math.min(100000000000, Math.floor(num || 1)));
    return "#" + n.toLocaleString("en-US") + " / 100B";
  }

  /* ================= 「越抽越不公平」动态概率引擎 ================= */
  function computeEffectiveWeights(packKey, state, radioState) {
    const pack = PACKS[packKey] || PACKS.royal;
    const base = pack.weights.slice();
    const lv = Math.max(1, (state && state.level && state.level.lv) || 1);
    const lvBoost = 1 + Math.min(3.0, (lv - 1) * 0.08);
    const playingBoost = (radioState && radioState.isPlaying) ? 1.35 : 1.0;

    for (let t = 4; t <= 6; t++) {
      base[t] *= lvBoost * playingBoost;
    }

    if (state && state.insiderCheat) {
      base[0] = 0;
      base[1] = 0;
      base[2] = 0;
      base[3] *= 0.25;
      base[4] *= 1.25;
      base[5] *= 2.4;
      base[6] *= 6.5;
    }
    return base;
  }

  function normalizeOdds(weights) {
    let sum = 0;
    for (let i = 0; i < weights.length; i++) sum += Math.max(0, weights[i] || 0);
    if (sum <= 0) return weights.map(() => 0);
    return weights.map((w) => (Math.max(0, w || 0) / sum) * 100);
  }

  function buildAttributesForTier(tierIdx, rng) {
    const t = TIERS[tierIdx] || TIERS[0];
    const attrs = [];
    for (let i = 0; i < 6; i++) {
      const span = t.statMax - t.statMin;
      let val = Math.round(t.statMin + span * (0.28 + rng() * 0.72));
      if (tierIdx === 6 && i === (Math.floor(rng() * 6))) {
        val = Math.min(999, Math.max(val, 666 + Math.floor(rng() * 333)));
      }
      attrs.push({ name: STAT_NAMES[i], score: val, over: val > 100 });
    }
    const geo = Math.round(
      Math.pow(attrs.reduce((acc, a) => acc * Math.max(10, a.score), 1), 1 / 6) * (0.95 + tierIdx * 0.09)
    );
    const score = Math.max(t.scoreBase, geo);
    const pct = tierIdx >= 6
      ? "99.999999%"
      : tierIdx === 5
        ? "99.9994%"
        : tierIdx === 4
          ? "99.97%"
          : tierIdx === 3
            ? "98.8%"
            : tierIdx === 2
              ? "88.5%"
              : tierIdx === 1
                ? "62.0%"
                : "24.1%";
    return { attrs, score, pct };
  }

  function pickPoolArt(seed, rng, usedImgs) {
    let candidates = PROCEDURAL_ART_POOL;
    if (usedImgs && usedImgs.size) {
      const fresh = PROCEDURAL_ART_POOL.filter((item) => !usedImgs.has(item.img));
      if (fresh.length) candidates = fresh;
    }
    const idx = typeof rng === "function"
      ? Math.floor(rng() * candidates.length)
      : Math.abs(seed || 0) % candidates.length;
    return candidates[idx] || PROCEDURAL_ART_POOL[0];
  }

  function resolveCardArt(card) {
    if (!card) return { img: PROCEDURAL_ART_POOL[0].img, imgMode: PROCEDURAL_ART_POOL[0].imgMode };
    if (card.img) {
      const fallbackMode = card.imgIsCover ? "cover" : (card.mascotKind ? "cutout" : "portrait");
      return { img: card.img, imgMode: card.imgMode || fallbackMode };
    }
    const curated = card.id ? CURATED_CARDS.find((c) => c.id === card.id) : null;
    if (curated && curated.img) {
      return { img: curated.img, imgMode: curated.imgMode || (curated.theme === "mascot" ? "cutout" : "portrait") };
    }
    const fallback = pickPoolArt(card.seed || 0);
    return { img: fallback.img, imgMode: fallback.imgMode };
  }

  function buildNowPlayingCard(tierIdx, radioState, rng, usedImgs) {
    const rs = radioState || {};
    const track = (rs.trackText || "").trim();
    const src = (rs.srcText || "JAM IMPERIAL RADIO").trim();
    const listeners = rs.listeners || 0;
    const hifiLvl = rs.hifiLevel || 0;
    const { attrs, score, pct } = buildAttributesForTier(Math.max(4, tierIdx), rng);
    const seed = Math.floor(1 + rng() * 999999999);
    const fallbackPool = usedImgs && usedImgs.size
      ? NOWPLAYING_FALLBACK_IMGS.filter((img) => !usedImgs.has(img))
      : NOWPLAYING_FALLBACK_IMGS;
    const activeFallbackPool = fallbackPool.length ? fallbackPool : NOWPLAYING_FALLBACK_IMGS;
    const fallbackImg = activeFallbackPool[Math.floor(rng() * activeFallbackPool.length)];
    return {
      key: `np-${Date.now()}-${seed}`,
      id: `np-${seed}`,
      serialNum: 1 + Math.floor(rng() * 99999),
      name: track ? `《${track}》` : "JAM 皇冠电台神秘电波",
      tier: Math.max(4, tierIdx),
      theme: "nowplaying",
      isNowPlaying: true,
      img: rs.coverUrl || fallbackImg,
      imgMode: "cover",
      imgIsCover: true,
      role: `${src} · 此刻实时铸造纪念卡`,
      place: `JAM PALACE (${listeners || 1} 位贵宾同频)`,
      era: `脑放 Lv.${hifiLvl} · ${new Date().toLocaleDateString("zh-CN")}`,
      wish: track
        ? `在「${src}」响起《${track}》的这一秒，全宇宙 1000 亿灵魂为你一起打拍子！`
        : "电波正在穿越全宇宙，下一首响起的旋律注定满金！",
      attrs,
      score,
      pct,
      tags: [["此刻神曲", 6], ["实时铸造", 5], [src, 4], ["永不掉线", 4]],
      rigged: false,
      seed,
      ts: Date.now(),
    };
  }

  function instantiateCurated(tpl, tierOverride, rng, riggedFlag) {
    const tier = typeof tierOverride === "number" ? tierOverride : tpl.tier;
    const { attrs, score, pct } = buildAttributesForTier(tier, rng);
    const seed = Math.floor(1 + rng() * 999999999);
    const mascotsTag = tpl.id.includes("nailoong") ? "nailoong" : tpl.id.includes("ggbond") ? "ggbond" : tpl.id.includes("cat") && tpl.theme === "mascot" ? "cat" : "";
    const imgMode = tpl.imgMode || (tpl.theme === "mascot" ? "cutout" : "portrait");
    return {
      key: `${tpl.id}-${tier}-${seed}`,
      id: tpl.id,
      serialNum: 1 + Math.floor(rng() * 9999999),
      name: tpl.name,
      tier,
      theme: tpl.theme,
      mascotKind: mascotsTag,
      img: tpl.img || "",
      imgMode,
      imgIsCover: imgMode === "cover",
      role: tpl.role,
      place: tpl.place,
      era: tpl.era,
      wish: tpl.wish,
      attrs,
      score,
      pct,
      tags: tpl.tags.slice(),
      rigged: !!riggedFlag,
      seed,
      ts: Date.now(),
    };
  }

  function generateProceduralCard(tierIdx, rng, riggedFlag, usedImgs) {
    const seed = Math.floor(1 + rng() * 999999999);
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    const { attrs, score, pct } = buildAttributesForTier(tierIdx, rng);
    const name = (tierIdx >= 4 ? pick(PROC_PREFIX) + " " : "") + pick(PROC_NAME_A) + (tierIdx >= 3 ? pick(PROC_NAME_B) : "");
    const tagCount = Math.min(4, 2 + Math.floor(tierIdx / 2));
    const tags = [];
    for (let i = 0; i < tagCount; i++) {
      const t = pick(PROC_TAGS);
      if (!tags.some((x) => x[0] === t[0])) tags.push([t[0], Math.min(6, Math.max(t[1], tierIdx))]);
    }
    const art = pickPoolArt(seed, rng, usedImgs);
    return {
      key: `proc-${tierIdx}-${seed}`,
      id: `proc-${seed}`,
      serialNum: Math.floor(1 + rng() * 99999999999),
      name,
      tier: tierIdx,
      theme: "cosmic",
      img: art.img,
      imgMode: art.imgMode,
      imgIsCover: art.imgMode === "cover",
      role: pick(PROC_ROLES),
      place: pick(PROC_PLACES),
      era: pick(PROC_ERAS),
      wish: pick(PROC_WISHES),
      attrs,
      score,
      pct,
      tags,
      rigged: !!riggedFlag,
      seed,
      ts: Date.now(),
    };
  }

  function drawSingleCard(packKey, state, radioState, rng, forceMinTier, usedImgs) {
    const weights = computeEffectiveWeights(packKey, state, radioState);
    let tier = weightedIndex(weights, rng);
    let riggedFlag = !!(state && state.insiderCheat);

    // 反非黑幕硬保底：连续 2 张低于 UR 时，第 3 张强制升格为 UR/EX/GOD
    if (state && typeof state.nonUrStreak === "number" && state.nonUrStreak >= 2 && tier < 4) {
      tier = weightedIndex([0, 0, 0, 0, 50, 32, 18], rng);
      riggedFlag = true;
    }
    if (typeof forceMinTier === "number" && tier < forceMinTier) {
      tier = forceMinTier;
      riggedFlag = true;
    }

    if (state) {
      state.nonUrStreak = tier < 4 ? (state.nonUrStreak || 0) + 1 : 0;
    }

    const pack = PACKS[packKey] || PACKS.royal;
    let pool = CURATED_CARDS;
    if (pack.themeTag === "mascot") {
      const mPool = CURATED_CARDS.filter((c) => c.theme === "mascot" || c.theme === "meme");
      if (mPool.length && rng() < 0.85) pool = mPool;
    } else if (pack.themeTag === "hifi") {
      const hPool = CURATED_CARDS.filter((c) => c.theme === "hifi");
      if (hPool.length && rng() < 0.72) pool = hPool;
    }

    const freshPool = usedImgs && usedImgs.size ? pool.filter((c) => !usedImgs.has(c.img)) : pool;
    const activePool = freshPool.length ? freshPool : pool;

    const curatedChance = tier >= 5 ? 0.84 : (tier >= 3 ? 0.78 : 0.72);
    if (rng() < curatedChance) {
      const matched = activePool.filter((c) => Math.abs(c.tier - tier) <= 1);
      const chosen = matched.length ? matched[Math.floor(rng() * matched.length)] : activePool[Math.floor(rng() * activePool.length)];
      return instantiateCurated(chosen, tier, rng, riggedFlag);
    }
    return generateProceduralCard(tier, rng, riggedFlag, usedImgs);
  }

  function openPackCards(packKey, state, radioState, rng) {
    const rFn = typeof rng === "function" ? rng : Math.random;
    const pack = PACKS[packKey] || PACKS.royal;
    const cards = [];
    const usedImgs = new Set();

    for (let i = 0; i < pack.count; i++) {
      const isLast = i === pack.count - 1;
      let card;
      if (isLast && packKey === "nowplaying") {
        const rollTier = Math.max(pack.floorLastTier || 4, weightedIndex([0, 0, 0, 0, 45, 35, 20], rFn));
        card = buildNowPlayingCard(rollTier, radioState, rFn, usedImgs);
      } else {
        card = drawSingleCard(packKey, state, radioState, rFn, isLast ? pack.floorLastTier : undefined, usedImgs);
      }
      if (card && card.img) usedImgs.add(card.img);
      cards.push(card);
    }

    // 十连狂暴包保底至少 2 张 EX+（替换时避开已使用图片）
    if (pack.minExCount) {
      let exCnt = cards.filter((c) => c.tier >= 5).length;
      for (let i = 0; i < cards.length && exCnt < pack.minExCount; i++) {
        if (cards[i].tier < 5) {
          const bumpedTier = rFn() < 0.35 ? 6 : 5;
          const nextCard = drawSingleCard(packKey, state, radioState, rFn, bumpedTier, usedImgs);
          nextCard.rigged = true;
          if (nextCard.img) usedImgs.add(nextCard.img);
          cards[i] = nextCard;
          exCnt++;
        }
      }
    }

    // 三宠包压轴必出皇家三宠神卡，并保证排在最后压轴且不与前几张重复图片
    if (packKey === "mascot") {
      const mPool = CURATED_CARDS.filter((c) => c.theme === "mascot");
      const maxTier = Math.max(4, ...cards.map((c) => c.tier));
      const rest = cards.slice(0, -1).sort((a, b) => (a.tier - b.tier) || (a.score - b.score));
      const restImgs = new Set(rest.map((c) => c.img));
      const tierFresh = mPool.filter((c) => c.tier >= maxTier && !restImgs.has(c.img));
      const anyFresh = mPool.filter((c) => !restImgs.has(c.img));
      const poolChoices = tierFresh.length ? tierFresh : (anyFresh.length ? anyFresh : mPool);
      const chosen = poolChoices[Math.floor(rFn() * poolChoices.length)];
      const finale = instantiateCurated(chosen, maxTier, rFn, false);
      if (finale.score < rest[rest.length - 1].score) finale.score = rest[rest.length - 1].score + 18;
      return rest.concat([finale]);
    }

    // 把全场最高稀有/最高分的一张放压轴最后一位，前面的逐级递增拉满期待感
    cards.sort((a, b) => (a.tier - b.tier) || (a.score - b.score));
    return cards;
  }

  /* ================= Node 测试支持导出（浏览器外直接退出 DOM 初始化） ================= */
  const exportedApi = {
    TIERS,
    PACKS,
    PACK_ORDER,
    TROPHIES,
    CURATED_CARDS,
    PROCEDURAL_ART_POOL,
    NOWPLAYING_FALLBACK_IMGS,
    escHtml,
    formatSerial,
    expForNextLevel,
    computeEffectiveWeights,
    normalizeOdds,
    resolveCardArt,
    openPackCards,
    buildNowPlayingCard,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exportedApi;
  }
  if (typeof document === "undefined") {
    return;
  }

  /* ================= 本地持久化状态 ================= */
  function createDefaultSave() {
    return {
      v: 1,
      packs: { royal: 99, tenfold: 5, mascot: 3, hifi: 3, nowplaying: 99, rigged: 2 },
      currentPack: "royal",
      level: { lv: 1, exp: 0 },
      chests: 2,
      nonUrStreak: 0,
      insiderCheat: false,
      sound: true,
      fastMode: false,
      guideSeen: false,
      stats: {
        packsOpened: 0,
        cardsDrawn: 0,
        urPlusCount: 0,
        exCount: 0,
        godCount: 0,
        nCount: 0,
        nowPlayingCards: 0,
        cheatPulls: 0,
        marketClaims: 0,
        mascotKindsMap: {},
        memeKindsMap: {},
      },
      binder: [],
      favorites: {},
      trophiesSeen: {},
      market: { nextRestockAt: 0, offers: [] },
    };
  }

  function loadSave() {
    const def = createDefaultSave();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return def;
      const parsed = JSON.parse(raw);
      return {
        ...def,
        ...parsed,
        packs: { ...def.packs, ...(parsed.packs || {}) },
        level: { ...def.level, ...(parsed.level || {}) },
        stats: { ...def.stats, ...(parsed.stats || {}) },
        favorites: parsed.favorites || {},
        trophiesSeen: parsed.trophiesSeen || {},
        binder: Array.isArray(parsed.binder) ? parsed.binder.slice(0, BINDER_LIMIT) : [],
        market: { ...def.market, ...(parsed.market || {}) },
      };
    } catch {
      return def;
    }
  }

  let save = loadSave();
  function storeSave() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(save));
    } catch {}
  }

  function getBridge() {
    return root.JAM_PALACE_BRIDGE || {
      getState: () => ({ isPlaying: false, isLite: false, trackText: "", srcText: "JAM IMPERIAL RADIO", coverUrl: "", listeners: 0, hifiLevel: 0 }),
      togglePlay: () => {},
      ensureFxAudio: () => null,
      showToast: () => {},
      celebrateTier: () => {},
    };
  }

  /* ================= 独立 WebAudio 合成音效（绝不触碰直播流） ================= */
  let localAc = null;
  let noiseBuf = null;
  let tearNodes = null;

  function getAc() {
    if (!save.sound) return null;
    try {
      const bridgeAc = getBridge().ensureFxAudio && getBridge().ensureFxAudio();
      const ctx = bridgeAc || localAc || new (window.AudioContext || window.webkitAudioContext)();
      localAc = ctx;
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      if (!noiseBuf) {
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      return ctx;
    } catch {
      return null;
    }
  }

  function bell(freq, t, dur, vol) {
    const ctx = getAc();
    if (!ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.014);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.03);
  }

  function hiss(t, dur, vol, f0, f1) {
    const ctx = getAc();
    if (!ctx || !noiseBuf) return;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const flt = ctx.createBiquadFilter();
    flt.type = "bandpass";
    flt.frequency.setValueAtTime(f0 || 1800, t);
    if (f1) flt.frequency.exponentialRampToValueAtTime(f1, t + dur);
    flt.Q.value = 1.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(flt);
    flt.connect(g);
    g.connect(ctx.destination);
    src.start(t);
    src.stop(t + dur + 0.03);
  }

  function playSfx(kind, tier) {
    const ctx = getAc();
    if (!ctx) return;
    try {
      const t = ctx.currentTime + 0.01;
      if (kind === "pop") {
        hiss(t, 0.14, 0.12, 1600, 4800);
        bell(523.25, t, 0.22, 0.08);
        bell(783.99, t + 0.05, 0.28, 0.09);
      } else if (kind === "flip") {
        hiss(t, 0.09, 0.06, 900, 3200);
        bell(659.25, t + 0.02, 0.16, 0.05);
      } else if (kind === "reveal") {
        const chords = [
          [523.25],
          [523.25, 659.25],
          [587.33, 739.99, 880],
          [523.25, 659.25, 783.99, 1046.5],
          [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98],
          [440, 554.37, 659.25, 880, 1108.73, 1318.51, 1760],
          [261.63, 392.0, 523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98, 2093.0],
        ][clamp(tier || 0, 0, 6)];
        chords.forEach((f, idx) => bell(f, t + idx * 0.045, 0.45 + tier * 0.06, 0.055));
      } else if (kind === "build") {
        [330, 440, 554, 659, 880].forEach((f, i) => bell(f, t + i * 0.14, 0.35, 0.04));
      } else if (kind === "claim" || kind === "chest") {
        [587.33, 880, 1174.66, 1479.98].forEach((f, i) => bell(f, t + i * 0.055, 0.36, 0.07));
      } else if (kind === "level") {
        [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f, i) => bell(f, t + i * 0.07, 0.52, 0.08));
      } else if (kind === "trophy") {
        [783.99, 987.77, 1174.66, 1567.98].forEach((f, i) => bell(f, t + i * 0.05, 0.4, 0.065));
      }
    } catch {}
  }

  function tearStart() {
    const ctx = getAc();
    if (!ctx || !noiseBuf || tearNodes) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      src.loop = true;
      const flt = ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.value = 1800;
      flt.Q.value = 1.2;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(flt);
      flt.connect(g);
      g.connect(ctx.destination);
      src.start();
      tearNodes = { src, flt, g };
    } catch {}
  }

  function tearDrive(speed, p) {
    if (!tearNodes || !localAc) return;
    try {
      const t = localAc.currentTime;
      tearNodes.g.gain.cancelScheduledValues(t);
      tearNodes.g.gain.setTargetAtTime(Math.min(0.22, speed * 5.5), t, 0.02);
      tearNodes.g.gain.setTargetAtTime(0, t + 0.08, 0.05);
      tearNodes.flt.frequency.setTargetAtTime(1400 + p * 2600, t, 0.03);
    } catch {}
  }

  function tearStop() {
    if (!tearNodes) return;
    const { src, g } = tearNodes;
    tearNodes = null;
    try {
      if (localAc) {
        g.gain.cancelScheduledValues(localAc.currentTime);
        g.gain.setTargetAtTime(0, localAc.currentTime, 0.04);
        src.stop(localAc.currentTime + 0.25);
      } else {
        src.stop();
      }
    } catch {}
  }

  /* ================= DOM 构建（单次注入，全部挂载于 #jamGachaModal） ================= */
  const modal = document.createElement("div");
  modal.id = "jamGachaModal";
  modal.className = "gacha-modal";
  modal.hidden = true;
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "皇家 1000 亿浮夸抽卡圣殿");

  modal.innerHTML = `
    <div class="gc-dim" id="gcDim"></div>
    <div class="gc-rays" id="gcRays"><i></i></div>
    <div class="gc-beat" id="gcBeat"></div>
    <div class="gc-splash" id="gcSplash"><i></i><b>UR</b><small id="gcSplashSub">爆率极度不公平</small></div>
    <canvas class="gc-fx-canvas" id="gcFxCanvas"></canvas>
    <button type="button" class="gc-trophy-banner" id="gcTrophyBanner">
      <span class="gc-tb-ico">🏆</span>
      <span class="gc-tb-txt"><b id="gcTbTitle">成就解锁</b><span id="gcTbSub">奖励已塞入包囊</span></span>
    </button>

    <div class="gc-frame">
      <header class="gc-topbar">
        <button type="button" class="gc-radio-chip" id="gcRadioChip" title="点击切换播放/暂停直播流">
          <span class="gc-radio-dot"></span>
          <span id="gcRadioTitle">👑 JAM 声宴同频中</span>
        </button>
        <div class="gc-top-tools">
          <button type="button" class="gc-tool-btn" id="gcFastBtn" title="开启极速连撕模式">⚡ 极速</button>
          <button type="button" class="gc-tool-btn" id="gcSoundBtn" title="开关抽卡音效">🔊 音效</button>
          <button type="button" class="gc-close-btn" id="gcCloseBtn" aria-label="关闭抽卡圣殿">✕</button>
        </div>
      </header>

      <main class="gc-main" id="gcMain">
        <!-- 视图 1: 开包圣殿 -->
        <section class="gc-view gc-home" id="gcHomeView">
          <div class="gc-intro">
            <h1 class="gc-title">1 in 100 Billion · JAM</h1>
            <p class="gc-tagline">爆率极度不公平版 · 80% 出金 · 划开顶部金属封口直接开撕！</p>
          </div>

          <div class="gc-level-row">
            <b class="gc-lv-num" id="gcLvNum">Lv.1</b>
            <button type="button" class="gc-info-btn" id="gcOddsBtn" title="查看黑幕爆率与外挂开关">i</button>
            <div class="gc-lv-bar"><div class="gc-lv-fill" id="gcLvFill"></div></div>
            <button type="button" class="gc-chest-btn" id="gcChestBtn" title="打开升级发光宝箱">
              <svg viewBox="0 0 32 30" aria-hidden="true">
                <path d="M3.5 15h25v8.9A2.6 2.6 0 0 1 25.9 26.5H6.1a2.6 2.6 0 0 1-2.6-2.6z" fill="#3a2563" stroke="#ffd700" stroke-width="1.2"/>
                <path d="M3.5 15v-3.1C3.5 8.6 8.5 6.5 16 6.5s12.5 2.1 12.5 5.4V15z" fill="#6b44b0" stroke="#ffd700" stroke-width="1.2"/>
                <path d="M9 7.5v19M23 7.5v19M3.2 15h25.6" stroke="#ffd700" stroke-width="1.5"/>
                <circle cx="16" cy="16" r="3.4" fill="#ffd700"/>
              </svg>
              <i class="gc-chest-badge" id="gcChestBadge" hidden>0</i>
            </button>
          </div>

          <div class="gc-buff-strip" id="gcBuffStrip"></div>

          <div class="gc-stage" id="gcStage">
            <canvas class="gc-mouth-canvas" id="gcMouthCanvas"></canvas>
            <div class="gc-halo"></div>
            <div class="gc-orbit"></div>
            <div class="gc-orbit second"></div>
            <b class="gc-pile-count" id="gcPileCount">∞</b>
            <div class="gc-pack-wrap" id="gcPackWrap" role="button" tabindex="0" aria-label="向右滑动顶部封口或点击开撕卡包">
              <div class="gc-pack-top" id="gcPackTop">TEAR HERE →</div>
              <div class="gc-pack-mouth" id="gcPackMouth"></div>
              <div class="gc-pack-body" id="gcPackBody">
                <span class="gc-pack-rate" id="gcPackRate">SSR+ 80%</span>
                <span class="gc-pack-emblem" id="gcPackEmblem">👑</span>
                <span class="gc-pack-name" id="gcPackName">皇冠至尊基础包</span>
              </div>
              <span class="gc-tear-hint">👉 划开封口 或 点我狂撕</span>
            </div>
          </div>

          <div class="gc-pack-actions">
            <button type="button" class="gc-open-btn" id="gcBtnRipOne">⚡ 开撕这一包</button>
            <button type="button" class="gc-open-btn ten" id="gcBtnRipTen">🔥 十连狂暴直撕</button>
          </div>

          <div class="gc-tray" id="gcTray" role="list"></div>
        </section>

        <!-- 视图 2: 揭卡结果与 3D 卡片 -->
        <section class="gc-view gc-result" id="gcResultView" hidden>
          <div class="gc-result-bar">
            <button type="button" class="gc-back-btn" id="gcBackBtn">← 返回开包</button>
            <span class="gc-result-prog" id="gcResultProg">1 / 5</span>
            <div>
              <button type="button" class="gc-share-btn" id="gcCopyBoastBtn" title="复制浮夸战报">📋 炫耀</button>
              <button type="button" class="gc-fav-btn" id="gcFavBtn" title="收藏此卡">♡</button>
            </div>
          </div>

          <div class="gc-card-stage" id="gcCardStage">
            <div class="gc-card-aura" id="gcCardAura"></div>
            <div class="gc-card-stack" id="gcCardStack"></div>
            <article class="gc-card" id="gcPersonCard"></article>
          </div>

          <div class="gc-cta-row" id="gcCtaRow">
            <button type="button" class="gc-primary-btn" id="gcNextCardBtn">👉 下一张卡</button>
            <button type="button" class="gc-sec-btn" id="gcRevealAllBtn">⚡ 全部总览</button>
          </div>
        </section>

        <!-- 视图 3: 皇室图鉴 -->
        <section class="gc-view" id="gcBinderView" hidden>
          <div class="gc-sec-head">
            <h2>📖 皇室图鉴收藏册</h2>
            <span class="gc-sec-sub" id="gcBinderCount">已收录 0 张</span>
          </div>
          <div class="gc-tabs">
            <button type="button" class="gc-chip-btn active" data-btab="all">全部藏品</button>
            <button type="button" class="gc-chip-btn" data-btab="fav">❤️ 只看收藏</button>
          </div>
          <div class="gc-tier-filter" id="gcTierFilter"></div>
          <div class="gc-binder-grid" id="gcBinderList"></div>
        </section>

        <!-- 视图 4: 浮夸奖杯 -->
        <section class="gc-view" id="gcTrophyView" hidden>
          <div class="gc-sec-head">
            <h2>🏆 皇冠浮夸奖杯墙</h2>
            <span class="gc-sec-sub" id="gcTrophyCount">0 / 12</span>
          </div>
          <div class="gc-trophy-list" id="gcTrophyList"></div>
        </section>

        <!-- 视图 5: 零元黑市 -->
        <section class="gc-view" id="gcMarketView" hidden>
          <div class="gc-sec-head">
            <h2>🛍️ 皇家零元白嫖黑市</h2>
            <button type="button" class="gc-sec-btn" id="gcForceRestockBtn">🔄 强行进货 (免CD)</button>
          </div>
          <p class="gc-sec-sub" id="gcMarketTimer" style="margin-bottom:8px;">距下次自动空投：45s</p>
          <div class="gc-market-grid" id="gcMarketGrid"></div>
        </section>
      </main>

      <footer class="gc-dock">
        <nav class="gc-dock-nav" aria-label="抽卡殿堂导航">
          <button type="button" class="gc-tab-btn selected" data-gview="home"><span>🎴</span><span>开包</span></button>
          <button type="button" class="gc-tab-btn" data-gview="binder"><span>📖</span><span>图鉴</span></button>
          <button type="button" class="gc-tab-btn" data-gview="trophy"><span>🏆</span><span>奖杯</span></button>
          <button type="button" class="gc-tab-btn" data-gview="market"><span>🛍️</span><span>黑市</span></button>
        </nav>
        <div class="gc-dock-foot">
          <span id="gcFootStats">已撕 0 包 · 已抽 0 张</span>
          <span>100% 纯前端狂欢 · 不干扰电台音频</span>
        </div>
      </footer>
    </div>

    <div class="gc-dialog-backdrop" id="gcDialog" hidden>
      <div class="gc-dialog-panel">
        <div class="gc-dialog-head">
          <h3 id="gcDialogTitle">黑幕概率透明公示</h3>
          <button type="button" class="gc-close-btn" id="gcDialogClose">✕</button>
        </div>
        <div id="gcDialogBody"></div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  /* ================= 节点引用与运行状态 ================= */
  const elHudBtn = document.getElementById("gachaHudBtn");
  const elEntryBtn = document.getElementById("btnOpenGacha");
  const elEntryPill = document.getElementById("gachaEntryPill");
  const elEntrySub = document.getElementById("gachaEntrySub");
  const elFab = document.getElementById("gachaFab");
  const elFabBadge = document.getElementById("gachaFabBadge");
  const elHeroMidImg = document.getElementById("gachaHeroCardMid");

  const gcDim = document.getElementById("gcDim");
  const gcRays = document.getElementById("gcRays");
  const gcBeat = document.getElementById("gcBeat");
  const gcSplash = document.getElementById("gcSplash");
  const gcSplashSub = document.getElementById("gcSplashSub");
  const gcFxCanvas = document.getElementById("gcFxCanvas");
  const fxCtx = gcFxCanvas.getContext("2d");
  const gcMouthCanvas = document.getElementById("gcMouthCanvas");
  const mouthCtx = gcMouthCanvas.getContext("2d");
  const gcTrophyBanner = document.getElementById("gcTrophyBanner");
  const gcTbTitle = document.getElementById("gcTbTitle");
  const gcTbSub = document.getElementById("gcTbSub");

  const gcRadioChip = document.getElementById("gcRadioChip");
  const gcRadioTitle = document.getElementById("gcRadioTitle");
  const gcFastBtn = document.getElementById("gcFastBtn");
  const gcSoundBtn = document.getElementById("gcSoundBtn");
  const gcCloseBtn = document.getElementById("gcCloseBtn");

  const views = {
    home: document.getElementById("gcHomeView"),
    result: document.getElementById("gcResultView"),
    binder: document.getElementById("gcBinderView"),
    trophy: document.getElementById("gcTrophyView"),
    market: document.getElementById("gcMarketView"),
  };

  const gcLvNum = document.getElementById("gcLvNum");
  const gcLvFill = document.getElementById("gcLvFill");
  const gcChestBtn = document.getElementById("gcChestBtn");
  const gcChestBadge = document.getElementById("gcChestBadge");
  const gcBuffStrip = document.getElementById("gcBuffStrip");
  const gcPileCount = document.getElementById("gcPileCount");
  const gcPackWrap = document.getElementById("gcPackWrap");
  const gcPackTop = document.getElementById("gcPackTop");
  const gcPackBody = document.getElementById("gcPackBody");
  const gcPackEmblem = document.getElementById("gcPackEmblem");
  const gcPackName = document.getElementById("gcPackName");
  const gcPackRate = document.getElementById("gcPackRate");
  const gcTray = document.getElementById("gcTray");
  const gcBtnRipOne = document.getElementById("gcBtnRipOne");
  const gcBtnRipTen = document.getElementById("gcBtnRipTen");

  const gcBackBtn = document.getElementById("gcBackBtn");
  const gcResultProg = document.getElementById("gcResultProg");
  const gcFavBtn = document.getElementById("gcFavBtn");
  const gcCopyBoastBtn = document.getElementById("gcCopyBoastBtn");
  const gcCardStage = document.getElementById("gcCardStage");
  const gcCardAura = document.getElementById("gcCardAura");
  const gcCardStack = document.getElementById("gcCardStack");
  const gcPersonCard = document.getElementById("gcPersonCard");
  const gcCtaRow = document.getElementById("gcCtaRow");
  const gcNextCardBtn = document.getElementById("gcNextCardBtn");
  const gcRevealAllBtn = document.getElementById("gcRevealAllBtn");

  const gcBinderCount = document.getElementById("gcBinderCount");
  const gcTierFilter = document.getElementById("gcTierFilter");
  const gcBinderList = document.getElementById("gcBinderList");
  const gcTrophyCount = document.getElementById("gcTrophyCount");
  const gcTrophyList = document.getElementById("gcTrophyList");
  const gcMarketTimer = document.getElementById("gcMarketTimer");
  const gcMarketGrid = document.getElementById("gcMarketGrid");
  const gcForceRestockBtn = document.getElementById("gcForceRestockBtn");
  const gcFootStats = document.getElementById("gcFootStats");

  const gcDialog = document.getElementById("gcDialog");
  const gcDialogTitle = document.getElementById("gcDialogTitle");
  const gcDialogBody = document.getElementById("gcDialogBody");
  const gcDialogClose = document.getElementById("gcDialogClose");

  let isOpen = false;
  let currentView = "home";
  let currentPackResults = [];
  let resultIndex = 0;
  let resultSource = "home";
  let viewedCard = null;
  let revealTimers = [];
  let bannerTimer = null;
  let binderTab = "all";
  let binderTier = -1;

  let tearProgress = 0;
  let grip = null;
  let opening = false;

  /* ================= 粒子特效画布 ================= */
  const fxParticles = [];
  const mouthParticles = [];
  let fxRaf = 0;

  function resizeFxCanvases() {
    if (!isOpen) return;
    const dpr = getBridge().getState().isLite ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    gcFxCanvas.width = Math.floor(window.innerWidth * dpr);
    gcFxCanvas.height = Math.floor(window.innerHeight * dpr);
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const r = gcMouthCanvas.getBoundingClientRect();
    if (r.width > 0) {
      gcMouthCanvas.width = Math.floor(r.width * dpr);
      gcMouthCanvas.height = Math.floor(r.height * dpr);
      mouthCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function ensureFxLoop() {
    if (isOpen && !fxRaf) {
      lastFxT = performance.now();
      fxRaf = requestAnimationFrame(fxLoop);
    }
  }

  function emitFx(x, y, count, colors, speedRange) {
    const isLite = getBridge().getState().isLite;
    const cap = isLite ? Math.min(count, 16) : count;
    const cols = colors || TIERS[4].colors;
    for (let i = 0; i < cap; i++) {
      if (fxParticles.length > 320) fxParticles.shift();
      const ang = Math.random() * Math.PI * 2;
      const sp = (speedRange ? speedRange[0] : 90) + Math.random() * (speedRange ? speedRange[1] : 340);
      fxParticles.push({
        x, y,
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp - 70,
        size: 2.4 + Math.random() * 4.2,
        color: cols[i % cols.length],
        life: 0.7 + Math.random() * 0.9,
        maxLife: 1.6,
        rot: Math.random() * 6.28,
        vrot: (Math.random() - 0.5) * 12,
        ribbon: i % 3 === 0,
      });
    }
    ensureFxLoop();
  }

  function emitMouthSparks(p, count) {
    const r = gcMouthCanvas.getBoundingClientRect();
    if (!r.width) return;
    const sx = r.width * (0.28 + p * 0.44);
    const sy = r.height * 0.34;
    const cols = ["#ffffff", "#ffd700", "#ff2e88", "#00f5ff"];
    for (let i = 0; i < count; i++) {
      if (mouthParticles.length > 140) mouthParticles.shift();
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
      const sp = 55 + Math.random() * 190;
      mouthParticles.push({
        x: sx, y: sy,
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp,
        size: 1.6 + Math.random() * 2.6,
        color: cols[(Math.random() * cols.length) | 0],
        life: 0.35 + Math.random() * 0.45,
        maxLife: 0.8,
      });
    }
    ensureFxLoop();
  }

  let lastFxT = 0;
  let hadFxParticles = false;
  let hadMouthParticles = false;
  function fxLoop(now) {
    if (!isOpen || document.hidden) { fxRaf = 0; return; }
    const dt = Math.min(0.05, Math.max(0.001, (now - (lastFxT || now)) / 1000));
    lastFxT = now;

    if (fxParticles.length) {
      hadFxParticles = true;
      fxCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      for (let i = fxParticles.length - 1; i >= 0; i--) {
        const pt = fxParticles[i];
        pt.life -= dt;
        if (pt.life <= 0) { fxParticles.splice(i, 1); continue; }
        pt.vy += 320 * dt;
        pt.vx *= Math.exp(-1.4 * dt);
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.rot += pt.vrot * dt;
        fxCtx.save();
        fxCtx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
        fxCtx.fillStyle = pt.color;
        fxCtx.translate(pt.x, pt.y);
        fxCtx.rotate(pt.rot);
        if (pt.ribbon) fxCtx.fillRect(-pt.size, -pt.size * 0.42, pt.size * 2, pt.size * 0.84);
        else { fxCtx.beginPath(); fxCtx.arc(0, 0, pt.size * 0.65, 0, Math.PI * 2); fxCtx.fill(); }
        fxCtx.restore();
      }
    } else if (hadFxParticles) {
      hadFxParticles = false;
      fxCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    }

    if (mouthParticles.length) {
      hadMouthParticles = true;
      mouthCtx.clearRect(0, 0, gcMouthCanvas.width, gcMouthCanvas.height);
      for (let i = mouthParticles.length - 1; i >= 0; i--) {
        const mp = mouthParticles[i];
        mp.life -= dt;
        if (mp.life <= 0) { mouthParticles.splice(i, 1); continue; }
        mp.vy += 260 * dt;
        mp.x += mp.vx * dt;
        mp.y += mp.vy * dt;
        mouthCtx.globalAlpha = Math.max(0, mp.life / mp.maxLife);
        mouthCtx.fillStyle = mp.color;
        mouthCtx.beginPath();
        mouthCtx.arc(mp.x, mp.y, mp.size, 0, Math.PI * 2);
        mouthCtx.fill();
      }
      mouthCtx.globalAlpha = 1;
    } else if (hadMouthParticles) {
      hadMouthParticles = false;
      mouthCtx.clearRect(0, 0, gcMouthCanvas.width, gcMouthCanvas.height);
    }

    if (!fxParticles.length && !mouthParticles.length) {
      fxRaf = 0;
      return;
    }
    fxRaf = requestAnimationFrame(fxLoop);
  }

  /* ================= 演出控制 ================= */
  function clearCeremony() {
    while (revealTimers.length) clearTimeout(revealTimers.pop());
    gcDim.style.opacity = "0";
    gcRays.className = "gc-rays";
    gcBeat.classList.remove("go");
    gcSplash.className = "gc-splash";
  }

  function runCeremony(card) {
    clearCeremony();
    const fast = !!save.fastMode;
    const isLite = getBridge().getState().isLite;
    const tier = card.tier;
    const tInfo = TIERS[tier] || TIERS[0];
    const at = (ms, fn) => revealTimers.push(setTimeout(fn, fast ? Math.min(260, ms * 0.22) : ms));

    gcPersonCard.classList.add("hold");
    gcCtaRow.classList.add("waiting");

    const present = () => {
      gcPersonCard.classList.remove("hold");
      gcPersonCard.classList.add("reveal-pop");
      setTimeout(() => gcPersonCard.classList.remove("reveal-pop"), 480);
    };

    if (tier <= 1) {
      present();
      playSfx("reveal", tier);
      if (tier === 1) emitFx(window.innerWidth / 2, window.innerHeight * 0.42, 24, tInfo.colors);
      at(280, () => gcCtaRow.classList.remove("waiting"));
      return;
    }

    if (tier === 2) {
      gcDim.style.opacity = "0.45";
      playSfx("flip");
      at(220, () => {
        present();
        playSfx("reveal", 2);
        emitFx(window.innerWidth / 2, window.innerHeight * 0.42, 42, tInfo.colors);
      });
      at(1150, () => { gcDim.style.opacity = "0"; gcCtaRow.classList.remove("waiting"); });
      return;
    }

    // SSR / UR / EX / GOD 炫彩全屏演出
    gcDim.style.opacity = tier >= 5 ? "0.82" : "0.65";
    playSfx("build");
    gcRays.className = "gc-rays go" + (tier >= 6 ? " god" : "");
    gcBeat.classList.remove("go");
    void gcBeat.offsetWidth;
    gcBeat.classList.add("go");

    const splashMap = { 3: ["SSR", "ssr", "皇家传说降临！！"], 4: ["UR", "", "宇宙终极 · 核爆出金！！"], 5: ["EX", "ex", "超维霸主 · EX-9999！！"], 6: ["GOD∞", "god", "创世神皇 · 爆率已彻底违法！！"] };
    const sp = splashMap[tier] || splashMap[4];
    gcSplash.querySelector("b").textContent = sp[0];
    gcSplashSub.textContent = sp[2];
    gcSplash.className = "gc-splash " + sp[1];
    void gcSplash.offsetWidth;
    at(120, () => gcSplash.classList.add("go"));

    at(tier >= 5 ? 920 : 680, () => {
      present();
      playSfx("reveal", tier);
      emitFx(window.innerWidth / 2, window.innerHeight * 0.42, isLite ? 26 : (45 + tier * 14), tInfo.colors, [120, 460]);
      getBridge().celebrateTier(tier);
      gcCtaRow.classList.remove("waiting");
    });

    at(tier >= 5 ? 2400 : 1850, () => {
      gcDim.style.opacity = "0";
      gcRays.className = "gc-rays";
    });
  }

  /* ================= Canvas 独一无二卡面艺术画师 ================= */
  function drawCardPortraitArt(canvas, card, hasImg) {
    const c = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    const rng = makeRng(card.seed || 999);
    const cols = TIERS[card.tier]?.colors || TIERS[4].colors;

    const bg = c.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#120426");
    bg.addColorStop(0.5, cols[cols.length - 1] + "55");
    bg.addColorStop(1, "#070211");
    c.fillStyle = bg;
    c.fillRect(0, 0, w, h);

    // 放射圣光射线
    c.save();
    c.translate(w * 0.5, h * 0.52);
    const rays = 14 + card.tier * 4;
    for (let i = 0; i < rays; i++) {
      const ang = (i / rays) * Math.PI * 2 + rng() * 0.15;
      c.rotate(ang);
      c.fillStyle = cols[i % cols.length] + "24";
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(w, -12);
      c.lineTo(w, 12);
      c.closePath();
      c.fill();
      c.rotate(-ang);
    }
    c.restore();

    // 黑胶同心星轨
    for (let r = 34; r <= 150; r += 26) {
      c.strokeStyle = cols[r % cols.length] + "55";
      c.lineWidth = r === 86 ? 2.4 : 1.2;
      c.beginPath();
      c.arc(w * 0.5, h * 0.52, r, 0, Math.PI * 2);
      c.stroke();
    }

    // 漂浮星尘与棱镜菱形
    for (let i = 0; i < 36; i++) {
      const x = rng() * w;
      const y = rng() * h;
      const sz = 2 + rng() * 6;
      c.fillStyle = cols[i % cols.length];
      c.globalAlpha = 0.25 + rng() * 0.65;
      c.beginPath();
      c.moveTo(x, y - sz);
      c.lineTo(x + sz * 0.7, y);
      c.lineTo(x, y + sz);
      c.lineTo(x - sz * 0.7, y);
      c.closePath();
      c.fill();
    }
    c.globalAlpha = 1;

    // 无真实立绘时绘制中央奢华图腾徽章
    if (!hasImg) {
      c.fillStyle = "rgba(12, 4, 24, 0.78)";
      c.strokeStyle = cols[0];
      c.lineWidth = 3;
      c.beginPath();
      c.arc(w * 0.5, h * 0.52, 46, 0, Math.PI * 2);
      c.fill();
      c.stroke();

      c.fillStyle = "#fff8d6";
      c.font = "900 32px sans-serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      const glyph = card.theme === "hifi" ? "💎" : (card.theme === "history" ? "👑" : "✨");
      c.fillText(glyph, w * 0.5, h * 0.52);
    }
  }

  function buildRadarSvg(attrs) {
    const cx = 59, cy = 49, maxR = 36;
    const pt = (idx, val) => {
      const ang = (idx / 6) * Math.PI * 2 - Math.PI / 2;
      const norm = val <= 100 ? (val / 100) * 0.76 : 0.76 + Math.min(0.45, ((val - 100) / 140) * 0.45);
      const r = maxR * Math.max(0.12, norm);
      return [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r];
    };
    const ring = (v) => Array.from({ length: 6 }, (_, i) => pt(i, v).map((n) => n.toFixed(1)).join(",")).join(" ");
    const grids = [35, 70, 100].map((v) => `<polygon class="gc-radar-grid${v === 100 ? " gc-radar-limit" : ""}" points="${ring(v)}"/>`).join("");
    const axes = Array.from({ length: 6 }, (_, i) => {
      const [x, y] = pt(i, Math.max(100, attrs[i].score));
      return `<line class="gc-radar-axis" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    }).join("");
    const polyPts = attrs.map((a, i) => pt(i, a.score).map((n) => n.toFixed(1)).join(",")).join(" ");
    return `<svg class="gc-radar-svg" viewBox="0 0 118 98" aria-hidden="true">${grids}${axes}<polygon class="gc-radar-poly" points="${polyPts}"/></svg>`;
  }

  function renderCard(card, source, animate) {
    viewedCard = card;
    resultSource = source;
    const tInfo = TIERS[card.tier] || TIERS[0];
    gcPersonCard.className = `gc-card tier-${tInfo.key}`;
    gcCardAura.style.setProperty("--tier-glow", tInfo.colors[0] + "88");

    const rem = source === "home" ? Math.max(0, currentPackResults.length - 1 - resultIndex) : 0;
    const stackCount = Math.min(rem, 4);
    gcCardStack.innerHTML = Array.from({ length: stackCount }, (_, i) => `<i class="gc-stack-sheet" style="--st-idx:${i + 1}"></i>`).join("");

    gcResultProg.hidden = source !== "home" || currentPackResults.length <= 1;
    gcResultProg.textContent = `${resultIndex + 1} / ${currentPackResults.length}`;

    const isFav = !!save.favorites[card.key];
    gcFavBtn.classList.toggle("on", isFav);
    gcFavBtn.textContent = isFav ? "❤️ 已收藏" : "♡ 收藏";

    const statHtml = card.attrs.map((a) =>
      `<div class="gc-stat-item${a.over ? " over" : ""}"><span>${escHtml(a.name)}</span><b>${a.score}</b></div>`
    ).join("");
    const tagsHtml = card.tags.map((tg) =>
      `<span class="gc-tag t-${tg[1] || card.tier}">${escHtml(tg[0])}</span>`
    ).join("");
    const art = resolveCardArt(card);
    const imgMarkup = art.img
      ? `<img class="gc-portrait-img mode-${escHtml(art.imgMode)}${art.imgMode === "cover" ? " cover" : ""}" src="${escHtml(art.img)}" alt="" referrerpolicy="no-referrer" onerror="this.style.display='none'">`
      : "";

    gcPersonCard.innerHTML = `
      <div class="gc-card-inner">
        ${card.rigged ? '<span class="gc-rigged-ribbon">😈 黑幕硬保底直出</span>' : ""}
        <div class="gc-portrait mode-${escHtml(art.imgMode)}">
          <canvas width="640" height="380"></canvas>
          ${imgMarkup}
          <span class="gc-grade-badge">${escHtml(tInfo.key)}</span>
          <span class="gc-serial">${escHtml(formatSerial(card.serialNum))}</span>
        </div>
        <div class="gc-record">
          <div class="gc-name-row">
            <div class="gc-name-main">
              <span class="gc-chip">${escHtml(tInfo.key)}</span>
              <h2 class="gc-card-name">${escHtml(card.name)}</h2>
            </div>
            <span class="gc-score">${card.score} 分</span>
          </div>
          <p class="gc-origin">${escHtml(card.role)} · ${escHtml(card.place)} · ${escHtml(card.era)}（超越 ${escHtml(card.pct)} 人类）</p>
          <p class="gc-wish"><b>此刻愿望：</b>「${escHtml(card.wish)}」</p>
          <div class="gc-radar-wrap">
            ${buildRadarSvg(card.attrs)}
            <div class="gc-stat-list">${statHtml}</div>
          </div>
          <div class="gc-tags">${tagsHtml}</div>
        </div>
      </div>
    `;

    const artCanvas = gcPersonCard.querySelector(".gc-portrait canvas");
    if (artCanvas) drawCardPortraitArt(artCanvas, card, !!art.img);

    gcBackBtn.textContent = source === "binder" ? "← 返回图鉴" : "← 返回开包";
    if (source === "home" && resultIndex < currentPackResults.length - 1) {
      gcNextCardBtn.textContent = `👉 下一张 (${resultIndex + 2}/${currentPackResults.length})`;
    } else {
      gcNextCardBtn.textContent = "🔥 再撕一包！";
    }
    gcRevealAllBtn.hidden = source !== "home" || currentPackResults.length <= 1;

    if (animate) runCeremony(card);
    else clearCeremony();
  }

  /* ================= 经验、宝箱、图鉴、奖杯、黑市核心流 ================= */
  function grantCardRewards(card) {
    const tInfo = TIERS[card.tier] || TIERS[0];
    save.stats.cardsDrawn++;
    if (card.tier >= 4) save.stats.urPlusCount++;
    if (card.tier === 5) save.stats.exCount++;
    if (card.tier >= 6) save.stats.godCount++;
    if (card.tier === 0) save.stats.nCount++;
    if (card.isNowPlaying) save.stats.nowPlayingCards++;
    if (save.insiderCheat) save.stats.cheatPulls++;
    if (card.mascotKind) save.stats.mascotKindsMap[card.mascotKind] = 1;
    if (card.theme === "meme" && card.id) {
      save.stats.memeKindsMap = save.stats.memeKindsMap || {};
      save.stats.memeKindsMap[card.id] = 1;
    }

    // 收录图鉴（保留所有收藏 + 淘汰低阶旧卡）
    save.binder.unshift(card);
    if (save.binder.length > BINDER_LIMIT) {
      const favs = [];
      const rest = [];
      for (const item of save.binder) {
        if (save.favorites[item.key]) favs.push(item);
        else rest.push(item);
      }
      rest.sort((a, b) => (b.tier - a.tier) || (b.ts - a.ts));
      save.binder = favs.concat(rest).slice(0, BINDER_LIMIT);
    }

    // 经验升级与送宝箱
    save.level.exp += tInfo.exp;
    let leveled = false;
    while (save.level.exp >= expForNextLevel(save.level.lv)) {
      save.level.exp -= expForNextLevel(save.level.lv);
      save.level.lv++;
      save.chests += save.level.lv % 3 === 0 ? 2 : 1;
      leveled = true;
    }
    if (leveled) {
      playSfx("level");
      getBridge().showToast(`👑 抽卡等级升至 Lv.${save.level.lv}！免费掉落发光宝箱！`);
    }
  }

  function showTrophyBanner(tr) {
    gcTbTitle.textContent = `🏆 成就解锁：${tr.title}`;
    gcTbSub.textContent = `${tr.desc} · 已自动发放 ${tr.rewardLabel}`;
    gcTrophyBanner.classList.add("show");
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => gcTrophyBanner.classList.remove("show"), 3800);
  }

  function getTrophyMetric(stat) {
    if (stat === "mascotKinds") return Object.keys(save.stats.mascotKindsMap || {}).length;
    if (stat === "memeKinds") return Object.keys(save.stats.memeKindsMap || {}).length;
    if (stat === "uniqueCollected") return save.binder.length;
    return save.stats[stat] || 0;
  }

  function checkTrophies() {
    for (const tr of TROPHIES) {
      if (save.trophiesSeen[tr.id]) continue;
      if (getTrophyMetric(tr.stat) >= tr.target) {
        save.trophiesSeen[tr.id] = Date.now();
        if (tr.reward) {
          save.packs[tr.reward.key] = (save.packs[tr.reward.key] || 0) + tr.reward.count;
        }
        playSfx("trophy");
        showTrophyBanner(tr);
      }
    }
  }

  function restockMarket(force) {
    const now = Date.now();
    if (!force && save.market.offers.length && now < save.market.nextRestockAt) return;
    const offers = [
      { key: "tenfold", count: 2, origPrice: "¥9,980", claimed: false },
      { key: "rigged", count: 1, origPrice: "¥99,999", claimed: false },
      { key: "mascot", count: 2, origPrice: "¥6,480", claimed: false },
      { key: "hifi", count: 2, origPrice: "¥8,888", claimed: false },
      { key: "rigged", count: 2, origPrice: "¥199,999", claimed: false },
      { key: "tenfold", count: 3, origPrice: "¥16,800", claimed: false },
    ];
    save.market.offers = offers;
    save.market.nextRestockAt = now + MARKET_RESTOCK_MS;
    storeSave();
  }

  function openChestNow() {
    if (save.chests <= 0) {
      getBridge().showToast("🎁 宝箱已领空！随便撕两包升级马上又掉满箱！");
      return;
    }
    const count = save.chests;
    save.chests = 0;
    const pool = ["tenfold", "mascot", "hifi", "rigged", "rigged"];
    const gained = {};
    for (let i = 0; i < count * 2; i++) {
      const k = pool[Math.floor(Math.random() * pool.length)];
      save.packs[k] = (save.packs[k] || 0) + 1;
      gained[k] = (gained[k] || 0) + 1;
    }
    storeSave();
    playSfx("chest");
    emitFx(window.innerWidth / 2, window.innerHeight * 0.25, 48, TIERS[6].colors);
    const summary = Object.entries(gained).map(([k, v]) => `${PACKS[k].shortName}×${v}`).join(" + ");
    getBridge().showToast(`🎁 狂开 ${count} 个宝箱！爆出：${summary}`);
    renderAll();
  }

  /* ================= 视图与 UI 渲染 ================= */
  function showView(name) {
    currentView = name;
    Object.entries(views).forEach(([k, el]) => { el.hidden = k !== name; });
    modal.querySelectorAll(".gc-tab-btn").forEach((btn) => {
      const target = btn.dataset.gview;
      btn.classList.toggle("selected", target === name || (name === "result" && target === resultSource));
    });
    if (name === "binder") renderBinder();
    else if (name === "trophy") renderTrophies();
    else if (name === "market") renderMarket();
    else if (name === "home") renderHome();
  }

  function renderHudSynced() {
    const chestCnt = save.chests || 0;
    if (elHudBtn) {
      elHudBtn.textContent = chestCnt > 0 ? `🎴 抽卡 Lv.${save.level.lv} · 🎁${chestCnt}` : `🎴 抽卡 Lv.${save.level.lv}`;
      elHudBtn.classList.toggle("has-chest", chestCnt > 0);
    }
    if (elEntryPill) {
      elEntryPill.textContent = chestCnt > 0 ? `🎁 ${chestCnt} 宝箱待拆！` : `🔥 Lv.${save.level.lv} 立刻狂撕！`;
      elEntryPill.classList.toggle("hot", chestCnt > 0);
    }
    if (elEntrySub) {
      elEntrySub.textContent = `已收录 ${save.binder.length} 张全图神卡 (UR+ ${save.stats.urPlusCount} / GOD ${save.stats.godCount}) · 60+实拍图鉴 · 按 G 立刻狂撕！`;
    }
    if (elFabBadge) {
      elFabBadge.textContent = chestCnt > 0 ? `🎁${chestCnt}` : "UR+";
      elFabBadge.classList.toggle("chest", chestCnt > 0);
    }
    if (elFab) {
      elFab.classList.toggle("has-chest", chestCnt > 0);
    }
  }

  function renderHome() {
    const rs = getBridge().getState();
    gcRadioChip.classList.toggle("live", !!rs.isPlaying);
    gcRadioTitle.textContent = rs.trackText ? `🎵 ${rs.trackText}` : "👑 JAM 皇冠声宴待命中";
    gcFastBtn.classList.toggle("on", !!save.fastMode);
    gcSoundBtn.classList.toggle("on", !!save.sound);
    gcSoundBtn.textContent = save.sound ? "🔊 音效" : "🔇 静音";

    const need = expForNextLevel(save.level.lv);
    gcLvNum.textContent = `Lv.${save.level.lv}`;
    gcLvFill.style.width = `${Math.min(100, (save.level.exp / need) * 100).toFixed(1)}%`;

    gcChestBtn.classList.toggle("ready", save.chests > 0);
    gcChestBadge.hidden = save.chests <= 0;
    gcChestBadge.textContent = String(save.chests);

    const buffs = [
      `<span class="gc-buff-tag">🔥 爆率膨胀 +${Math.min(300, (save.level.lv - 1) * 8)}%</span>`,
      rs.isPlaying ? `<span class="gc-buff-tag">🎵 听歌血统 UR+ ×1.35</span>` : `<span class="gc-buff-tag">🎧 开播即享 UR+ ×1.35</span>`,
      `<span class="gc-buff-tag">🛡️ 反非连击 ${save.nonUrStreak}/2</span>`,
      `<button type="button" class="gc-buff-tag cheat" id="gcToggleCheatInline">${save.insiderCheat ? "😈 发牌员外挂：已开启" : "😇 点此开启发牌外挂"}</button>`,
    ];
    gcBuffStrip.innerHTML = buffs.join("");
    const inlineCheat = document.getElementById("gcToggleCheatInline");
    if (inlineCheat) {
      inlineCheat.addEventListener("click", () => {
        save.insiderCheat = !save.insiderCheat;
        storeSave();
        playSfx("claim");
        renderHome();
      });
    }

    const pk = PACKS[save.currentPack] || PACKS.royal;
    gcPackWrap.style.setProperty("--pk-bg", pk.bg);
    gcPackWrap.style.setProperty("--pk-edge", pk.edge);
    gcPackWrap.style.setProperty("--pk-glow", pk.glow);
    gcPackEmblem.textContent = pk.emblem;
    gcPackName.textContent = pk.name;
    gcPackRate.textContent = pk.rateTag;

    const held = pk.infinite ? "∞" : `×${save.packs[pk.key] || 0}`;
    gcPileCount.textContent = held;

    gcTray.innerHTML = PACK_ORDER.map((k) => {
      const item = PACKS[k];
      const cnt = item.infinite ? "∞" : (save.packs[k] || 0);
      const isEmpty = !item.infinite && cnt <= 0;
      return `
        <button type="button" class="gc-mini-pack${k === save.currentPack ? " active" : ""}${isEmpty ? " empty" : ""}" data-pk="${k}">
          <span class="gc-mini-ico">${item.emblem}</span>
          <span class="gc-mini-name">${escHtml(item.shortName)}</span>
          <span class="gc-mini-cnt">${cnt}</span>
        </button>
      `;
    }).join("");

    gcFootStats.textContent = `已撕 ${save.stats.packsOpened} 包 · 共抽 ${save.stats.cardsDrawn} 张 · 图鉴 ${save.binder.length}`;
  }

  function renderBinder() {
    gcBinderCount.textContent = `已收录 ${save.binder.length} / ${BINDER_LIMIT} 张 · 收藏 ${Object.keys(save.favorites).length} 张`;
    const filterHtml = [`<button type="button" class="gc-chip-btn${binderTier === -1 ? " active" : ""}" data-ft="-1">全稀有度</button>`]
      .concat(TIERS.slice().reverse().map((t) =>
        `<button type="button" class="gc-chip-btn${binderTier === t.idx ? " active" : ""}" data-ft="${t.idx}">${t.key}</button>`
      ));
    gcTierFilter.innerHTML = filterHtml.join("");

    const filtered = save.binder.filter((c) => {
      if (binderTab === "fav" && !save.favorites[c.key]) return false;
      if (binderTier !== -1 && c.tier !== binderTier) return false;
      return true;
    });

    if (!filtered.length) {
      gcBinderList.innerHTML = `<p class="gc-sec-sub" style="grid-column:1/-1;text-align:center;padding:24px 0;">暂无符合条件的藏品，快去「开包」狂撕几包吧！</p>`;
      return;
    }

    gcBinderList.innerHTML = filtered.map((c) => {
      const t = TIERS[c.tier] || TIERS[0];
      const favMark = save.favorites[c.key] ? "❤️" : "";
      const art = resolveCardArt(c);
      return `
        <button type="button" class="gc-binder-card" data-card-key="${escHtml(c.key)}">
          <div class="gc-binder-thumb">
            <img class="gc-binder-img mode-${escHtml(art.imgMode)}" src="${escHtml(art.img)}" loading="lazy" decoding="async" alt="" referrerpolicy="no-referrer" onerror="this.style.display='none'">
          </div>
          <div class="gc-binder-top">
            <span class="gc-chip" style="background:${t.colors[0]};color:#14031c">${t.key}</span>
            <span>${favMark}</span>
          </div>
          <div class="gc-binder-name">${escHtml(c.name)}</div>
          <div class="gc-binder-meta">${escHtml(c.role)}</div>
          <div class="gc-binder-foot"><span>${c.score} 分</span><span>${escHtml(c.era)}</span></div>
        </button>
      `;
    }).join("");
  }

  function renderTrophies() {
    let doneCount = 0;
    gcTrophyList.innerHTML = TROPHIES.map((tr) => {
      const done = !!save.trophiesSeen[tr.id];
      if (done) doneCount++;
      const cur = Math.min(tr.target, getTrophyMetric(tr.stat));
      const pct = Math.round((cur / tr.target) * 100);
      return `
        <div class="gc-trophy-item${done ? " done" : ""}">
          <div class="gc-trophy-info">
            <b>${done ? "✅" : "🔒"} ${escHtml(tr.title)}</b>
            <span>${escHtml(tr.desc)} (${cur}/${tr.target})</span>
            <div class="gc-trophy-prog"><i style="width:${pct}%"></i></div>
          </div>
          <span class="gc-trophy-reward">${done ? "已领" : escHtml(tr.rewardLabel)}</span>
        </div>
      `;
    }).join("");
    gcTrophyCount.textContent = `${doneCount} / ${TROPHIES.length}`;
  }

  function renderMarket() {
    restockMarket(false);
    const remSec = Math.max(0, Math.ceil((save.market.nextRestockAt - Date.now()) / 1000));
    gcMarketTimer.textContent = `距下次自动空投补货：${remSec} 秒（每包全部 ¥0 皇家白嫖！）`;
    gcMarketGrid.innerHTML = save.market.offers.map((of, idx) => {
      const pk = PACKS[of.key] || PACKS.royal;
      return `
        <div class="gc-market-item">
          <b>${pk.emblem} ${escHtml(pk.name)} ×${of.count}</b>
          <p>${escHtml(pk.rateTag)}</p>
          <div class="gc-market-price"><del>${escHtml(of.origPrice)}</del><strong>¥0 白嫖!</strong></div>
          <button type="button" class="gc-claim-btn" data-offer="${idx}" ${of.claimed ? "disabled" : ""}>${of.claimed ? "✓ 已装进包囊" : "🎁 零元狂领"}</button>
        </div>
      `;
    }).join("");
  }

  function renderAll() {
    renderHudSynced();
    renderHome();
    if (currentView === "binder") renderBinder();
    if (currentView === "trophy") renderTrophies();
    if (currentView === "market") renderMarket();
  }

  /* ================= 撕包物理 & 开包流水线 ================= */
  function setTear(v) {
    tearProgress = clamp(v, 0, 1);
    modal.style.setProperty("--gc-tear", tearProgress.toFixed(3));
  }

  function finishRipPack(packKeyOverride) {
    if (opening) return;
    const pkKey = packKeyOverride || save.currentPack || "royal";
    const pk = PACKS[pkKey] || PACKS.royal;
    if (!pk.infinite && (save.packs[pkKey] || 0) <= 0) {
      getBridge().showToast("🛍️ 此限定包暂缺，带你去零元黑市免费领！");
      setTear(0);
      showView("market");
      return;
    }

    opening = true;
    save.guideSeen = true;
    gcPackWrap.classList.add("has-interacted", "opening");
    playSfx("pop");

    const rect = gcPackWrap.getBoundingClientRect();
    emitFx(rect.left + rect.width / 2, rect.top + rect.height * 0.35, 38, [pk.glow, "#ffffff", "#ffd700"]);

    if (!pk.infinite) save.packs[pkKey] = Math.max(0, (save.packs[pkKey] || 0) - 1);
    save.stats.packsOpened++;

    const cards = openPackCards(pkKey, save, getBridge().getState(), Math.random);
    for (const c of cards) grantCardRewards(c);
    checkTrophies();
    storeSave();
    renderHudSynced();

    setTimeout(() => {
      gcPackWrap.classList.add("gone");
    }, save.fastMode ? 80 : 180);

    setTimeout(() => {
      opening = false;
      setTear(0);
      gcPackWrap.classList.remove("opening", "gone");
      currentPackResults = cards;
      resultIndex = 0;
      showView("result");
      renderCard(currentPackResults[0], "home", true);
    }, save.fastMode ? 220 : 420);
  }

  function animateAutoTear(packKeyOverride) {
    if (opening) return;
    const pkKey = packKeyOverride || save.currentPack || "royal";
    const pk = PACKS[pkKey] || PACKS.royal;
    if (!pk.infinite && (save.packs[pkKey] || 0) <= 0) {
      finishRipPack(pkKey);
      return;
    }
    const startP = tearProgress;
    const startT = performance.now();
    const dur = save.fastMode ? 120 : 280;
    const step = (now) => {
      const t = clamp((now - startT) / dur, 0, 1);
      const ease = 1 - Math.pow(1 - t, 3);
      const val = startP + (1 - startP) * ease;
      setTear(val);
      emitMouthSparks(val, 2);
      if (t < 1) requestAnimationFrame(step);
      else finishRipPack(pkKey);
    };
    requestAnimationFrame(step);
  }

  function springBackTear() {
    const startP = tearProgress;
    if (startP <= 0.005) { setTear(0); return; }
    const startT = performance.now();
    const step = (now) => {
      const t = clamp((now - startT) / 180, 0, 1);
      setTear(startP * (1 - t));
      if (t < 1 && !grip && !opening) requestAnimationFrame(step);
      else if (!grip && !opening) setTear(0);
    };
    requestAnimationFrame(step);
  }

  gcPackWrap.addEventListener("pointerdown", (e) => {
    if (opening || e.button !== 0) return;
    const r = gcPackWrap.getBoundingClientRect();
    grip = { id: e.pointerId, x: e.clientX, y: e.clientY, start: tearProgress, active: false, travel: clamp(r.width * 0.72, 90, 165) };
    try { gcPackWrap.setPointerCapture(e.pointerId); } catch {}
    gcPackWrap.classList.add("gripped");
  });

  gcPackWrap.addEventListener("pointermove", (e) => {
    if (!grip || grip.id !== e.pointerId || opening) return;
    const dx = e.clientX - grip.x;
    const dy = e.clientY - grip.y;
    if (!grip.active && Math.hypot(dx, dy) > 8) {
      grip.active = true;
      tearStart();
    }
    if (grip.active) {
      const next = clamp(grip.start + dx / grip.travel, 0, 1);
      tearDrive(Math.abs(next - tearProgress), next);
      setTear(next);
      emitMouthSparks(next, 2);
      if (next >= 0.96) {
        grip = null;
        tearStop();
        gcPackWrap.classList.remove("gripped");
        finishRipPack();
      }
    }
  });

  function endPackGrip(e) {
    if (!grip || grip.id !== e.pointerId) return;
    const wasActive = grip.active;
    grip = null;
    tearStop();
    gcPackWrap.classList.remove("gripped");
    try { if (gcPackWrap.hasPointerCapture(e.pointerId)) gcPackWrap.releasePointerCapture(e.pointerId); } catch {}
    if (!wasActive) animateAutoTear();
    else if (tearProgress >= 0.68) animateAutoTear();
    else springBackTear();
  }
  gcPackWrap.addEventListener("pointerup", endPackGrip);
  gcPackWrap.addEventListener("pointercancel", endPackGrip);
  gcPackWrap.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); animateAutoTear(); }
  });

  /* ================= 卡片 3D 倾斜 & 左右滑动切卡 ================= */
  gcPersonCard.addEventListener("pointermove", (e) => {
    if (getBridge().getState().isLite || e.pointerType === "touch") return;
    const r = gcPersonCard.getBoundingClientRect();
    if (!r.width) return;
    const nx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    const ny = ((e.clientY - r.top) / r.height - 0.5) * 2;
    gcPersonCard.style.setProperty("--rx", `${(-ny * 8).toFixed(2)}deg`);
    gcPersonCard.style.setProperty("--ry", `${(nx * 10).toFixed(2)}deg`);
    gcPersonCard.style.setProperty("--mx", `${((nx * 0.5 + 0.5) * 100).toFixed(1)}%`);
    gcPersonCard.style.setProperty("--my", `${((ny * 0.5 + 0.5) * 100).toFixed(1)}%`);
  });
  gcPersonCard.addEventListener("pointerleave", () => {
    gcPersonCard.style.removeProperty("--rx");
    gcPersonCard.style.removeProperty("--ry");
  });

  let cardSwipe = null;
  gcPersonCard.addEventListener("pointerdown", (e) => {
    if (resultSource !== "home" || resultIndex >= currentPackResults.length - 1) return;
    if (e.target && e.target.closest("button")) return;
    cardSwipe = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0 };
  });
  gcPersonCard.addEventListener("pointermove", (e) => {
    if (!cardSwipe || cardSwipe.id !== e.pointerId) return;
    const dx = e.clientX - cardSwipe.x;
    const dy = e.clientY - cardSwipe.y;
    if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy)) {
      cardSwipe.dx = dx;
      gcPersonCard.classList.add("swiping");
      gcPersonCard.style.setProperty("--sw-x", `${dx}px`);
      gcPersonCard.style.setProperty("--sw-y", `${dy * 0.15}px`);
      gcPersonCard.style.setProperty("--sw-r", `${(dx * 0.04).toFixed(2)}deg`);
    }
  });
  function endCardSwipe(e) {
    if (!cardSwipe || cardSwipe.id !== e.pointerId) return;
    const dx = cardSwipe.dx;
    cardSwipe = null;
    gcPersonCard.classList.remove("swiping");
    gcPersonCard.style.removeProperty("--sw-x");
    gcPersonCard.style.removeProperty("--sw-y");
    gcPersonCard.style.removeProperty("--sw-r");
    if (Math.abs(dx) > 65) advanceNextCard();
  }
  gcPersonCard.addEventListener("pointerup", endCardSwipe);
  gcPersonCard.addEventListener("pointercancel", endCardSwipe);

  function advanceNextCard() {
    if (resultSource === "home" && resultIndex < currentPackResults.length - 1) {
      resultIndex++;
      renderCard(currentPackResults[resultIndex], "home", true);
    } else {
      showView("home");
      animateAutoTear(save.currentPack);
    }
  }

  /* ================= 黑幕概率弹窗 & 总览弹窗 ================= */
  function openOddsDialog() {
    const pk = PACKS[save.currentPack] || PACKS.royal;
    const eff = computeEffectiveWeights(pk.key, save, getBridge().getState());
    const pcts = normalizeOdds(eff);
    const rows = TIERS.slice().reverse().map((t) =>
      `<tr><td><b>${t.key}</b> ${t.label.split("·")[1] || ""}</td><td><b>${pcts[t.idx].toFixed(1)}%</b></td></tr>`
    ).join("");
    gcDialogTitle.textContent = `📊 ${pk.name} · 真实不公平爆率`;
    gcDialogBody.innerHTML = `
      <p style="font-size:12px;color:#e6d4ff;margin-bottom:8px;">
        当前等级加成 +${Math.min(300, (save.level.lv - 1) * 8)}% · 连续 2 张低于 UR 自动触发黑幕升格保底！
      </p>
      <table class="gc-odds-table">
        <thead><tr><th>稀有度</th><th>当前实际爆率</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <button type="button" class="gc-cheat-btn" id="gcDialogCheatBtn">
        ${save.insiderCheat ? "😈 已开启「后台发牌外挂」(N/R/SR全清零) · 点击关闭" : "😈 一键开启「后台发牌外挂」(爆率彻底违法!)"}
      </button>
    `;
    gcDialog.hidden = false;
    document.getElementById("gcDialogCheatBtn").addEventListener("click", () => {
      save.insiderCheat = !save.insiderCheat;
      storeSave();
      playSfx("claim");
      openOddsDialog();
      renderHome();
    });
  }

  function openPackSummaryDialog() {
    gcDialogTitle.textContent = `⚡ 本包 ${currentPackResults.length} 张卡全览`;
    gcDialogBody.innerHTML = `
      <div class="gc-summary-grid">
        ${currentPackResults.map((c, idx) => {
          const t = TIERS[c.tier] || TIERS[0];
          const art = resolveCardArt(c);
          return `
            <button type="button" class="gc-sum-item" data-sidx="${idx}">
              <img class="gc-sum-thumb mode-${escHtml(art.imgMode)}" src="${escHtml(art.img)}" loading="lazy" decoding="async" alt="" referrerpolicy="no-referrer" onerror="this.style.display='none'">
              <span class="gc-sum-txt">
                <b>[${t.key}] ${escHtml(c.name)}</b>
                <span>${c.score} 分 · ${escHtml(c.role)}</span>
              </span>
            </button>
          `;
        }).join("")}
      </div>
    `;
    gcDialog.hidden = false;
    gcDialogBody.querySelectorAll("button[data-sidx]").forEach((b) => {
      b.addEventListener("click", () => {
        resultIndex = Number(b.dataset.sidx) || 0;
        gcDialog.hidden = true;
        renderCard(currentPackResults[resultIndex], "home", false);
      });
    });
  }

  /* ================= 按钮事件绑定 ================= */
  let modalTickTimer = null;

  function openGacha(initialView) {
    isOpen = true;
    document.body.classList.add("gacha-open");
    modal.hidden = false;
    requestAnimationFrame(() => modal.classList.add("open"));
    resizeFxCanvases();
    if (!modalTickTimer) {
      modalTickTimer = setInterval(() => {
        if (!isOpen || document.hidden) return;
        if (currentView === "market") renderMarket();
        if (currentView === "home") {
          const rs = getBridge().getState();
          gcRadioChip.classList.toggle("live", !!rs.isPlaying);
          gcRadioTitle.textContent = rs.trackText ? `🎵 ${rs.trackText}` : "👑 JAM 皇冠声宴待命中";
        }
      }, 1000);
    }
    showView(initialView || "home");
    renderAll();
  }

  function closeGacha() {
    isOpen = false;
    if (modalTickTimer) {
      clearInterval(modalTickTimer);
      modalTickTimer = null;
    }
    fxParticles.length = 0;
    mouthParticles.length = 0;
    if (fxRaf) {
      cancelAnimationFrame(fxRaf);
      fxRaf = 0;
    }
    document.body.classList.remove("gacha-open");
    clearCeremony();
    tearStop();
    gcDialog.hidden = true;
    modal.classList.remove("open");
    setTimeout(() => { if (!isOpen) modal.hidden = true; }, 220);
    window.dispatchEvent(new Event("jam:stage-resume"));
  }

  if (elHudBtn) elHudBtn.addEventListener("click", () => openGacha("home"));
  if (elEntryBtn) elEntryBtn.addEventListener("click", () => openGacha("home"));
  if (elFab) elFab.addEventListener("click", () => openGacha("home"));
  gcCloseBtn.addEventListener("click", closeGacha);
  gcDialogClose.addEventListener("click", () => { gcDialog.hidden = true; });
  gcDialog.addEventListener("click", (e) => { if (e.target === gcDialog) gcDialog.hidden = true; });

  gcRadioChip.addEventListener("click", () => {
    getBridge().togglePlay();
    setTimeout(renderHome, 120);
  });
  gcFastBtn.addEventListener("click", () => {
    save.fastMode = !save.fastMode;
    storeSave();
    renderHome();
  });
  gcSoundBtn.addEventListener("click", () => {
    save.sound = !save.sound;
    storeSave();
    renderHome();
  });

  document.getElementById("gcOddsBtn").addEventListener("click", openOddsDialog);
  gcChestBtn.addEventListener("click", openChestNow);
  gcBtnRipOne.addEventListener("click", () => animateAutoTear(save.currentPack));
  gcBtnRipTen.addEventListener("click", () => {
    if ((save.packs.tenfold || 0) <= 0) {
      save.packs.tenfold = 1;
      getBridge().showToast("😈 发牌员偷偷给你塞了 1 包十连狂暴！直接撕！");
    }
    save.currentPack = "tenfold";
    renderHome();
    animateAutoTear("tenfold");
  });

  gcTray.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-pk]");
    if (!btn || opening) return;
    save.currentPack = btn.dataset.pk;
    storeSave();
    playSfx("flip");
    renderHome();
  });

  gcBackBtn.addEventListener("click", () => {
    clearCeremony();
    showView(resultSource === "binder" ? "binder" : "home");
  });
  gcNextCardBtn.addEventListener("click", advanceNextCard);
  gcRevealAllBtn.addEventListener("click", openPackSummaryDialog);

  gcFavBtn.addEventListener("click", () => {
    if (!viewedCard) return;
    const k = viewedCard.key;
    if (save.favorites[k]) delete save.favorites[k];
    else save.favorites[k] = 1;
    storeSave();
    renderCard(viewedCard, resultSource, false);
  });

  gcCopyBoastBtn.addEventListener("click", async () => {
    if (!viewedCard) return;
    const t = TIERS[viewedCard.tier] || TIERS[0];
    const txt = `👑【JAM 1000亿抽卡】刚刚撕出了 [${t.key}] ${viewedCard.name} (${viewedCard.score}分，超越 ${viewedCard.pct} 人类)！\n编号：${formatSerial(viewedCard.serialNum)}\n愿望：「${viewedCard.wish}」\n👉 https://jam.yashixiang.top/`;
    try {
      await navigator.clipboard.writeText(txt);
      getBridge().showToast("📋 浮夸欧皇战报已复制到剪贴板！快去炫耀！");
    } catch {
      getBridge().showToast("👑 已生成欧皇战报，手速截取晒群吧！");
    }
  });

  modal.querySelectorAll(".gc-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      clearCeremony();
      showView(btn.dataset.gview);
    });
  });

  modal.querySelectorAll("button[data-btab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      binderTab = btn.dataset.btab;
      modal.querySelectorAll("button[data-btab]").forEach((x) => x.classList.toggle("active", x === btn));
      renderBinder();
    });
  });

  gcTierFilter.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-ft]");
    if (!btn) return;
    binderTier = Number(btn.dataset.ft);
    renderBinder();
  });

  gcBinderList.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-card-key]");
    if (!btn) return;
    const c = save.binder.find((item) => item.key === btn.dataset.cardKey);
    if (!c) return;
    showView("result");
    renderCard(c, "binder", false);
  });

  gcMarketGrid.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-offer]");
    if (!btn) return;
    const idx = Number(btn.dataset.offer);
    const offer = save.market.offers[idx];
    if (!offer || offer.claimed) return;
    offer.claimed = true;
    save.packs[offer.key] = (save.packs[offer.key] || 0) + offer.count;
    save.stats.marketClaims++;
    checkTrophies();
    storeSave();
    playSfx("claim");
    getBridge().showToast(`🛍️ 0 元白嫖成功！获得 ${PACKS[offer.key].shortName} ×${offer.count}！`);
    renderAll();
  });

  gcForceRestockBtn.addEventListener("click", () => {
    restockMarket(true);
    playSfx("claim");
    getBridge().showToast("🔄 已强行进货 6 组 ¥0 神包！白嫖永不停止！");
    renderMarket();
  });

  gcTrophyBanner.addEventListener("click", () => {
    gcTrophyBanner.classList.remove("show");
    showView("trophy");
  });

  window.addEventListener("resize", resizeFxCanvases);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && isOpen && (fxParticles.length || mouthParticles.length)) ensureFxLoop();
  });

  renderHudSynced();

  root.JAM_GACHA = {
    ...exportedApi,
    open: openGacha,
    close: closeGacha,
    toggle: () => (isOpen ? closeGacha() : openGacha("home")),
    isOpen: () => isOpen,
    getSave: () => save,
  };
})(typeof window !== "undefined" ? window : globalThis);
