import type { MomentDraft, MomentSource } from './types.js';

// 摘录保留标点与说话轮次，且必须是原文的精确子串。短笺只提出读法或问题，不补写事实、因果或人名。
type Note = Pick<MomentDraft, 'kind' | 'title' | 'body'>;
type Reading = {
  match: RegExp;
  maxHit?: number;
  guard?: (norm: string) => boolean;
  bonus?: (norm: string) => number;
  note: (hit: string, norm: string) => Note;
};

const glimmerNoise =
  /阳光(?:融资|信贷|贷款|食堂|政务|采购|保险|理财|招采|私募|基金|银行|社区|城)|私募阳光|掌声欢迎|热烈掌声|灯光秀|打卡|光线追踪|[\p{Unified_Ideograph}]{2,6}(?:苑|大厦|小区|花园)|曝光|等距视角|低多边形|3D|生图|提示词|渲染|像素|亿元|万元|利率报到|股票代码/iu;
const highlightNegative =
  /没有|未能|并未|尚未|仍未|待明确|待定|待确认|待补|待填|待核|待落地|挂账|可能|不知道|万一|大概|或许|也许|说不定|估计|拍个数|拟|将于|初步规划|目前处于|准备阶段|如果|希望|计划|预计|争取|能否|是否|担心|问题不大|虽然.{0,16}(?:但是|但)|[?？]/u;
const proverb =
  /酒香也怕巷子深|磨刀不误砍柴工|欲速则不达|一口吃不成(?:个)?胖子|罗马不是一天建成的?|万事开头难|巧妇难为无米之炊|好钢(?:要)?用在刀刃上|摸着石头过河|牵一发而动全身|行百里者半九十|千里之堤[，,]?溃于蚁穴|授人以鱼不如授人以渔|治标不治本|头痛医头[，,]?脚痛医脚|雷声大[，,]?雨点小|换汤不换药|一分钱一分货|羊毛出在羊身上|天下没有免费的午餐|鸡蛋(?:不要)?放在(?:同)?一个篮子|船到桥头自然直|丑媳妇总要见公婆|心急吃不了热豆腐|兵马未动[，,]?粮草先行|没有金刚钻[，,]?别揽瓷器活|赔了夫人又折兵|捡了芝麻丢了西瓜/u;
const emotion =
  /哭了|红了眼|眼眶|眼泪|泪水|崩溃|心疼|心酸|委屈|憋屈|窝火|揪心|扛不住|熬不住|撑不住|睡不着|舍不得|不甘心|太难了|真的很难|很感动|特别感动|挺感动|鼻子一酸|激动得|手心冒汗|后背发凉|吓了一跳|心里发慌|心里没底|很焦虑|特别焦虑|很失望|特别失望|憋了一口气|咬着牙/u;
const dissent =
  /坚决反对|强烈反对|明确反对|当场反对|不同意(?!见)|不认同|不赞成|吵了起来|吵起来|争执不下|争论不休|争了(?:很久|半天|一下午|好几轮)|拍了桌子|拍桌子|各执一词|僵持不下|分歧(?:很大|巨大|明显|严重)|针锋相对|唱反调|不买账|当场否|否决了|驳回了/u;
const milestone =
  /拍板(?=了|定|[，,])|一锤定音|定下来了|就这么定了|签下|签约了|正式签约|中标(?![金项额率统])|拿下了|首单落地(?!时间|日期|节点|情况)|第一单(?!时间|日期)|(?:成功)?破冰(?:了|成功)|成功破冰|扭亏为盈|扭亏|打通了|跑通了|零的突破|翻了一番|创历史新高|叫停了|当场叫停|砍掉了(?!\s*[\d.])|果断放弃|及时收手/u;
// 年报、政府工作报告的套话：句式再像论断也不入笺。
const officialese =
  /牢牢|筑牢|守牢|守住.{0,8}底线|确保.{2,14}(?:可控|落实|到位|安全)|零容忍|高质量发展|深入贯彻|全面贯彻|稳中求进|坚决打好|扎实推进|奋力|全力以赴|保驾护航|习近平|党中央|党委|新时代|主题教育/u;
// 「不是…而是」「先…再…」是最常见的两类句子；同一张短笺重复几十次就成了模板。按句子落点分写法，
// 只看原句里的词，不替原句补事实。
type Variant = { when?: RegExp; title: string; body: string };
const pickVariant = (norm: string, variants: Variant[]) => {
  const hit = variants.find((v) => v.when?.test(norm));
  if (hit) return { title: hit.title, body: hit.body };
  const rest = variants.filter((v) => !v.when);
  let h = 0;
  for (const ch of norm) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  const v = rest[h % rest.length];
  return { title: v.title, body: v.body };
};
const contrastVariants: Variant[] = [
  {
    when: /(?:并非|不是).{0,20}(?:波动|缩量|下降|恶化|失血|偏离|问题|困境|断点|阻碍|不能用)|(?:波动|缩量|下降|恶化|失血|偏离|阻碍|困境).{0,12}(?:并非|不是|不在于)/u,
    title: '先别急着下诊断',
    body: '看得见的症状和真正的成因，被这句话拆开了。眼下的数字，我们读成了哪一种？',
  },
  {
    when: /客户|用户|消费者|客群/u,
    title: '他们为什么而来',
    body: '这句话把视线挪到了对方那一侧。站在他们的位置看，真正留住人的是哪样东西？',
  },
  {
    when: /未来|最终|长期|下半场|终极|方向/u,
    title: '拉长了看',
    body: '把时间拉长，眼前的热闹就退到了一边。三年后回看，今天哪一步还算数？',
  },
  {
    when: /闭环|机制|体系|组织|治理|中台|约束|底座|结构|判据|流程|纽带|入口/u,
    title: '要动的是底座',
    body: '前半句是看得见的一件事，后半句是撑着它的那一层。手头的方案，动的是哪一层？',
  },
  {
    when: /重点|关键|变量|标准|判断|衡量|核心/u,
    title: '换一把尺子',
    body: '尺子一换，排序跟着就变了。用后半句这把尺子量，手头哪件事会掉到后面？',
  },
  { title: '一念之辨', body: '前一半是容易滑过去的惯性，后一半才是真正的落点。对照眼下，我们停在哪一边？' },
  { title: '错开的那一步', body: '最顺手的那件事，未必是最该做的那件。这句话把两者分开了，我们在做哪一件？' },
];
const orderVariants: Variant[] = [
  {
    when: /宁可|与其/u,
    title: '舍得的那一半',
    body: '为了保住一样东西，宁愿放下另一样。眼下我们愿意放下的，是哪一样？',
  },
  {
    when: /先.{0,6}(?:验证|试点|小范围|对照|跑通|试)/u,
    title: '先小后大',
    body: '先在小处验证，再往大处铺开。眼下有没有哪一步，还没验证就想先铺开了？',
  },
  {
    when: /数据|基线|标签户数|数$|先有数/u,
    title: '先有数，再动手',
    body: '先拿到数，判断才有底。下一个决定，手里有它需要的那组数吗？',
  },
  {
    when: /先.{0,4}(?:定义|厘清|明确|问|选|定|理清|想清)/u,
    title: '先把问题问对',
    body: '动手之前，先把问题问对。这件事里，还有哪个前提没说清楚？',
  },
  { title: '取舍的次序', body: '先后之间藏着真正的轻重。如果只能先保住前半步，眼下最该放下哪一件？' },
  { title: '一步一步来', body: '顺序本身就是判断。把这两步对调一下，会先坏掉哪一环？' },
];
const bureaucratic = /先(?:核清|通读|梳理|收集|汇总|报送).{2,24}再(?:选择|按本|开展|推进|上报)/u;

// 先选高辨识度细节、边界论断与时间对账信号；同类候选优先选干净完整、适合独立阅读的一句。
const readings: Reading[] = [
  {
    match: /[零一二三四五六七八九十百两半\d]+(?:分钟|小时|天|周)(?=.{0,5}留给)/u,
    maxHit: 12,
    note: (hit) => ({
      kind: 'highlight',
      title: '留出来的' + hit,
      body: '一张日程表上，最容易被挤掉的，往往就是这' + hit + '。下次还想把它留给谁？',
    }),
  },
  {
    match: /第二(?=.{1,28}第二)/u,
    maxHit: 12,
    // 「第二主卡」「第二张年费」是序数，不是两次落子；只有「第二个 / 第二次 / 第二间」这类量词才是。
    guard: (norm) => !/第三个|第四个|不也是|第[一二三四五六七八九十]+季度/u.test(norm) && !/第二(?![个次间遍步轮天周句声眼面站家份封本页行字章节幕场所遍])[\p{Unified_Ideograph}]/u.test(norm),
    note: () => ({
      kind: 'echo',
      title: '两个「第二」',
      body: '读到第二个「第二」，再折回去看第一个。两件事的先后，藏着怎样的取舍？',
    }),
  },
  {
    match:
      /(?:下次|下一次|明年|明天|来年|下周|下个月|[一二三四五六七八九十两半\d]+(?:天|周|年|个月)后)(?=.{0,18}(?:再看|记得|别忘|回(?:头|来)(?=.{0,6}(?:再)?(?:看|读))|重读|写给|试着|再问|再来))/u,
    maxHit: 12,
    note: (hit) => ({
      kind: 'letter',
      title: '写给' + hit + '的你',
      body: '重读这句话时，先别急着往下翻。' + hit + '，你最想把哪一点变化写回来？哪怕只有一行。',
    }),
  },
  {
    match:
      /证伪条件[:：]|则本文.{1,18}判断错|未来不是.{2,28}而是.{4,42}(?:优势|胜出|留存)|时刻准备迎接变化/u,
    maxHit: 80,
    guard: (norm) => !cutOff(norm),
    note: () => ({
      kind: 'letter',
      title: '留待时间对账',
      body: '把今天的判断封存起来。等走到验证节点再拆开对照，哪条假设立住了，哪条该亲手修正？',
    }),
  },
  {
    match:
      /可以执行[，,]但不能成为|只有.{4,42}才称得上.{2,16}[；;，,]否则只是|谁没.{2,10}[，,]谁才是真正的|害怕被.{1,12}替代[，,]本质是因为|容忍.{2,16}[，,]不接受|是.{2,12}的结果[，,]?不是手段|不是农场[—\-]+不用急着/u,
    maxHit: 90,
    bonus: () => 1.2,
    note: () => ({
      kind: 'echo',
      title: '立住的边界',
      body: '一句话把模糊的地带切出了清晰的棱角。拿它去量眼下的事，哪一步最该守住分寸？',
    }),
  },
  {
    // 「低用信率不是病，…才是病」「真正的窗口是财政贴息，不是对手虚弱」「解决的是获客，不是授信闭环」：病灶型论断。
    match: /不是.{1,24}[，,].{1,32}才是|真正的.{1,16}是.{2,24}[，,]不是|解决的是.{2,20}[，,]不是/u,
    maxHit: 64,
    bonus: () => 1.4,
    note: (_hit, norm) =>
      /病|症|根/u.test(norm)
        ? {
            kind: 'echo',
            title: '病根在后半句',
            body: '前半句替一个常见的误诊开了脱，后半句才点出真正的病根。眼下我们在治哪一个？',
          }
        : {
            kind: 'echo',
            title: '后半句才是正题',
            body: '容易被当成答案的，被这句话轻轻放到了一边。若按后半句重排，手头哪件事要先挪位置？',
          },
  },
  {
    match: /只有[^，,；;]{2,14}才[^，,；;]{2,16}[。！!]$/u,
    maxHit: 40,
    // 「它只有新的一些机构才能给我们开」是会上的口语交代，不是一句立得住的门槛。
    guard: (norm) => norm.length <= 36 && !/我们|咱们|你们|一些|这个|那个|就是/u.test(norm),
    note: () => ({
      kind: 'echo',
      title: '门槛在哪里',
      body: '一句话划出了门槛：不是人人都适用。我们要服务的人，站在门槛的哪一边？',
    }),
  },
  {
    match: proverb,
    maxHit: 16,
    bonus: () => 0.6,
    note: (hit) => ({
      kind: 'echo',
      title: '一句老话',
      body: '「' + hit + '」是老话，放在这里却正好压住了整段分析。换到手头的事，它提醒的是哪一处？',
    }),
  },
  {
    // 情感强烈：人在事里的真实反应，比结论更容易被记住。
    match: emotion,
    maxHit: 10,
    guard: (norm) => norm.length <= 72 && !/感动中国|[%％]|同比|亿元|万元/u.test(norm),
    bonus: () => 0.4,
    note: () => ({
      kind: 'glimmer',
      title: '心里那一下',
      body: '结论会被改写，那一刻的心情却很难再找回来。再读一遍，当时压在心上的是什么？',
    }),
  },
  {
    // 分歧剧烈：先不判输赢，封存起来留给结果对账。
    match: dissent,
    maxHit: 12,
    guard: (norm) => norm.length <= 90 && !/请|如有|可于|反馈|征求意见|异议的?[，,]?(?:应|须|可)/u.test(norm),
    bonus: () => 0.5,
    note: () => ({
      kind: 'letter',
      title: '留给时间裁判的分歧',
      body: '分歧先记下，不急着判输赢。等结果出来再翻回这一页：当时谁的担心落了地？',
    }),
  },
  {
    match:
      /不抢戏但永远在|一起坚持了\s*[零一二三四五六七八九十百\d]+\s*天|两人一起登顶|只凭运气[，,]?可不容易|家里最大的一笔决定|不是带看[，,]是做诊断/u,
    maxHit: 32,
    bonus: () => 0.8,
    note: () => ({
      kind: 'glimmer',
      title: '细处的一束光',
      body: '宏大的结论之外，真正让人记住的往往是这一处具体的落点。再读一遍，最触动你的是哪个词？',
    }),
  },
  {
    match:
      /光(?=.{0,8}(?:照|落|洒|透|移|斜))|阳光|日光|灯光|树影|晚霞|晨光|一盏灯|一杯[茶水]|笑声|掌声|松了[一口]+气|露出笑|轻声|笑了|停顿了|沉默了/u,
    maxHit: 12,
    // A glimmer is a scene, not a market report: no institutions, no figures, at most one enumeration.
    guard: (norm) =>
      !glimmerNoise.test(norm) && !/[\p{Unified_Ideograph}]{1,6}(?:部门|企业|项目|市场|政策|行业)|同比|增长|[%％]|\d{2,}/u.test(norm) &&
      (norm.match(/这个|那个/gu)?.length ?? 0) < 2 &&
      (norm.match(/、/gu)?.length ?? 0) <= 1,
    note: (hit) => ({
      kind: 'glimmer',
      title: /了$|轻声/u.test(hit) ? '停在这一刻' : '那一刻的' + hit,
      body:
        '如果只记结论，这一笔很容易被略过。再读一遍，' +
        (/光|影|灯|霞/u.test(hit) ? '试着想一想，当时的光落在哪里。' : '你还记得那一刻身边有什么声音吗？'),
    }),
  },
  {
    match: milestone,
    maxHit: 14,
    // 「供领导拍板」「能拍板的动作」是在写拍板，不是拍了板；带大额数字或同比的是统计口径，不是现场。
    guard: (norm) =>
      norm.length >= 12 && !highlightNegative.test(norm) && !/只要|一旦|只需|假如|要是|力争|目标是|有望|争创|确保|(?:供|请|需要?|待|能|让)[\p{Unified_Ideograph}]{0,4}拍板/u.test(norm) &&
      !/\d+(?:\.\d+)?\s*(?:亿|万|%|％)|同比|增量/u.test(norm),
    note: (hit) => ({
      kind: 'highlight',
      title: /拍板|定音|定下|这么定/u.test(hit)
        ? '拍板的那一刻'
        : /叫停|砍掉|放弃|收手/u.test(hit)
          ? '停下也是一步'
          : /破冰|扭亏|打通|跑通|零的突破/u.test(hit)
            ? '翻过去的那一页'
            : '拿下的这一城',
      body: '把这一步单独留出来。回头看，是哪一个判断或哪一次坚持，让它在那时落了地？',
    }),
  },
  {
    // 「不要一页塞十个观点；宁可拆两页。」「清批次表，不等集中爆发。」：短促、可照做的一步。
    match: /不要.{2,20}[；;，,]\s*宁可|宁可.{1,16}[，,]也不|[，,]不等(?![于同])[^，,]{2,12}[。！!]$/u,
    maxHit: 40,
    guard: (norm) => norm.length <= 40,
    bonus: () => 0.4,
    note: () => ({
      kind: 'highlight',
      title: '先落这一子',
      body: '短短一句，能照着做的只有一步。明天开工前，先把哪件事按它来？',
    }),
  },
  {
    match:
      /终于(?:等到|做到|完成|解决|达成|通过|找到|成功|实现|能)|首次(?:完成|实现|突破|达成|通过|成功|省级立法)|第一次(?:做到|成功|完成|收到|实现|独立)|由.{2,14}转为直接运营|达成一致|如期交付|提前完成|正式上线|顺利通过|下轮再加/u,
    maxHit: 36,
    guard: (norm) => norm.length >= 14 && !highlightNegative.test(norm),
    note: (hit) => ({
      kind: 'highlight',
      title: /第一次|首次/u.test(hit) ? '第一次，值得记下' : '往前走了一步',
      body: '把这一句单独留出来。回头看，是哪一个小小的动作，让事情从那时起有了变化？',
    }),
  },
  {
    match:
      // 报告体常省掉「而是」：「挡住的从来不是预算，是抵押权」「红利是确权红利，不是杠杆红利。」
      /(?:从来|根本)?不是(?=.{1,42}而是)|(?:从来|根本)?不是(?=[^，,。；;]{1,24}[，,]是[^，,。；;]{2})|(?<=是[^，,。；;]{2,20})[，,]不是(?=[^，,。；;]{2,16}[。！]$)|并非(?=.{1,42}而是)|不在于(?=.{1,36}而在于)|不该再当(?=.{1,24}而要当)|不再是(?=.{1,24}而是)/u,
    maxHit: 16,
    // 文档自述（本文件、本章、小标题）、脱敏标记、口语「不是说」和问句都不是论断。
    guard: (norm) => !/(?:而是|而在于|而要当)[^。！？!?…”」』]*$/u.test(norm) &&
      !/不是说|脱敏|本文件|本文|本章|本节|正文|小标题|[?？]$/u.test(norm),
    bonus: (norm) =>
      (/本质|真正|放大|重构|入口|诊断|忠实|履约|授权|信任|跳跃|长期/u.test(norm) ? 1.1 : 0) +
      (bureaucratic.test(norm) ? -1.5 : 0),
    note: (_hit, norm) =>
      /本质|忠实|放大|跳跃/u.test(norm)
        ? {
            kind: 'echo',
            title: '看清底牌',
            body: '把表象轻轻拨开，底下露出来的是真正起作用的逻辑。换这个视角再看，手头的题会怎么解？',
          }
        : /从来|不再是|不该再当/u.test(norm)
          ? {
              kind: 'echo',
              title: '换一道锚点',
              body: '旧的习惯说法被轻轻划掉，新的锚点落在了后半句。若按后半句重排优先级，第一步先改什么？',
            }
          : /[，,]不是[^，,。；;]{2,16}[。！]$/u.test(norm) && !/而是/u.test(norm)
            ? {
                kind: 'echo',
                title: '划掉的那一半',
                body: '先把要的立住，再把容易混进来的那一半划掉。眼下手里的事，哪一样其实属于被划掉的那边？',
              }
            : { kind: 'echo', ...pickVariant(norm, contrastVariants) },
  },
  {
    match: /与其(?=.{1,36}不如)|宁可(?=.{1,36}也)|从来在落地[，,]规划只是开头|先(?=.{2,32}[，,]再)/u,
    maxHit: 24,
    guard: (norm) => /[。！？…”」』）)]$/u.test(norm),
    bonus: (norm) => (bureaucratic.test(norm) ? -2 : 0),
    note: (_hit, norm) => ({ kind: 'echo', ...pickVariant(norm, orderVariants) }),
  },
  {
    match:
      /凭什么.{6,48}[？?]|在找规律.{1,20}还是.{2,20}[？?]|真正(?:重要|在意|想要|需要|不可替代).{0,24}[？?]?|衡量.{2,18}是否真的.{2,18}而不是|最怕|最难的|忘不了|一直记得|有没有想过/u,
    maxHit: 64,
    note: () => ({
      kind: 'echo',
      title: '留给自己的追问',
      body: '好问题比现成结论更耐读。合上这一页之前，不妨先用一句话试着回答它。',
    }),
  },
  {
    match: /写给.{0,6}自己|希望自己|提醒自己|别忘了|记得给|给未来|回头看|如果重来|下次我会/u,
    maxHit: 16,
    note: () => ({
      kind: 'letter',
      title: '寄给日后重读的你',
      body: '把这句话寄到下一次翻开这页的时候。那时的你，还愿意照着今天的想法试一试吗？',
    }),
  },
];

const hardReject =
  /https?:|www\.|@|<[^>]+>|!\[[^\]]*\]\(|[/\\](?:root|Users|var|tmp)[/\\]|99wiki[/\\]|INDEX\s*#\d|[|{}]|说话人\s*\d|\[\d{1,2}:\d{2}(?::\d{2})?\]|\(\d{1,2}:\d{2}(?::\d{2})?\)|→|⇒|^\p{L}[\p{L}\p{N}·]{0,15}(?:\([^)\n]{0,24}\)){1,3}\s*[:：]|这个这个|(?:这个|那个){2,}|对对对|呃.{0,8}呃|题外话|玩一圈|归档于|接手后应|详见附件|请查收|以下简称|股票代码|\*\*|\\n|\u0000|`|[◆■►✦✓]|翻船|淹死|毒死|遇难|遗体|跳楼|自杀|见各章|见附录/iu;
const truncatedTail = /[；;]\s*(?:同时|另外|此外|并且|而且|其中|后续|已请|详见)[^。！？!?]*$/u;
const chatterCount = (norm: string) => (norm.match(/然后|就是|其实|的话|嘛|呢|那么|那个|对吧/gu)?.length ?? 0);
// Five or more commas before any full stop, or an immediately repeated 2-8 character phrase, marks pasted ASR
// transcript rather than a written sentence.
// A conversational opener plus two or more spoken-register words marks pasted meeting transcript.
const spoken = (norm: string) =>
  /^(?:应该|那么|那么就是|然后|就是|我觉得|咱们|这个|那个|反正|好吧)/u.test(norm) &&
  (norm.match(/我觉得|咱们|聊|搞|弄|干明白|弄明白|咋|啥|吧/gu)?.length ?? 0) >= 2;
// 会议逐字稿里的口语提问、担忧转折、界面指代与碎句闲聊：不成独立金句，不入笺。
const oralFragment = (norm: string) =>
  /^(?:我想问一下|请问一下|问一下|有这个界面|发给我们)/u.test(norm) ||
  /(?:我想问一下|比较担心的是|左侧的这一层|右侧的这一层|这个界面|那个界面|不是.{1,8}部[，,]是.{1,8}部门的)/u.test(norm) ||
  /为什么(?:要)?觉得是/u.test(norm) ||
  (/如果你/u.test(norm) && /的话/u.test(norm) && /但是/u.test(norm));
const runOn = (norm: string) =>
  /,[^。!??]*,[^。!??]*,[^。!??]*,[^。!??]*,[^。!??]*,/u.test(norm) || /([\p{Unified_Ideograph}]{2,8})\1/u.test(norm);

/** 仅通过索引切片剥离行首项目符号与标签，确保返回字符串永远是原文的精确连续子串 */
// A PDF line that ends without a full stop in the middle of a sentence, or whose first clause is a stray
// character left over from the previous line, is a fragment rather than a sentence.
// 「…则本文判断错」 states a falsification condition and legitimately ends without a full stop.
const cutOff = (norm: string) => !/[。！？!?”』）)]$|(?:判断错|不成立)$/u.test(norm);
// norm is NFKC, so a full-width comma arrives as ",".
// 「决，理由是…」「个部门的，应…」 begin with a stray fragment of the previous PDF line; short openers
// (「因此，」「只凭运气，」) are a legitimate first clause.
// Code identifiers, file extensions and build-tool vocabulary belong to engineering notes, not to a sentence worth
// keeping. hardReject is case-insensitive, so these live apart from it to tell `base_prompt` from `Token`.
const engineering =
  /[A-Za-z]+_[A-Za-z]+|\b[a-z]+[A-Z][A-Za-z]+\b|\.(?:html|pdf|md|ts|json)\b|\bDOM\b|\bCLI\b|\bWAF\b|\bAPI\b|\bUE\b|preflight|build[A-Z]|\bHTML\b|\bLLM\b/u;
const strayHead = (norm: string) => /^[^，,。！？、][，,、]|^[^，,。！？]{1,4}的[，,]/u.test(norm);
// Two or more spaces inside Chinese text mark a table cell or a heading skeleton.
const spacedFragment = (norm: string) => (norm.match(/\p{Unified_Ideograph} \p{Unified_Ideograph}/gu) ?? []).length >= 2;
const doubled = (norm: string) => (norm.match(/([\p{Unified_Ideograph}])\1/gu)?.length ?? 0) >= 3;
// 「阅读结论：」「①【反常识】」「9.3 / 10 · 结论：」 are the document's labels, not the sentence.
const genericLabel =
  /^(?:\d?【[^】\n]{1,8}】\s*[:：]?|[\p{Unified_Ideograph}A-Za-z0-9 .·/\-—]{2,14}?[:：])\s*/u;
const stripGenericLabel = (norm: string) => {
  let out = norm;
  for (let i = 0; i < 2; i++) {
    const hit = genericLabel.exec(out);
    if (!hit || out.length - hit[0].length < 16) break;
    out = out.slice(hit[0].length);
  }
  return out;
};

function extractCleanQuoteSlice(rawLine: string): string | null {
  if (/^\s*#{1,6}\s/u.test(rawLine) || /^\s*P\d+\s/iu.test(rawLine)) return null;
  let start = 0;
  let end = rawLine.length;
  while (start < end && /\s/u.test(rawLine[start])) start++;
  while (end > start && /\s/u.test(rawLine[end - 1])) end--;
  if (end - start < 9) return null;

  const prefixNorm = rawLine.slice(start, Math.min(end, start + 28)).normalize('NFKC');
  const bulletMatch = /^(?:[>\-*•●▪]+\s*|\d{1,2}[.、）)]\s*|[（(]\d{1,2}[)）]\s*|[一二三四五六七八九十]{1,3}\s+|\d{1,2}[\p{Unified_Ideograph}]{0,10}[:：]\s*)+/u.exec(prefixNorm);
  if (bulletMatch && bulletMatch[0].length < end - start) {
    start += bulletMatch[0].length;
  }
  const afterBulletNorm = rawLine.slice(start, Math.min(end, start + 24)).normalize('NFKC');
  const labelMatch =
    /^(?:\*\*\s*)?(?:核心判断|总判断|战略判断|补充判断|核心观点|核心论点|核心结论|核心战略方向|对AI替代的观点|一句话)\s*(?:[（(][^）)]{1,8}[)）])?\s*[:：]\s*(?:\*\*\s*)?/u.exec(
      afterBulletNorm,
    );
  if (labelMatch && labelMatch[0].length < end - start) {
    start += labelMatch[0].length;
  }
  if (rawLine.slice(start, start + 2) === '**' && rawLine.slice(end - 2, end) === '**' && end - start > 12) {
    start += 2;
    end -= 2;
  } else if (rawLine.slice(end - 2, end) === '**' && !rawLine.slice(start, end - 2).includes('**')) {
    end -= 2;
  }
  while (start < end && /\s/u.test(rawLine[start])) start++;
  while (end > start && /\s/u.test(rawLine[end - 1])) end--;
  const quote = rawLine.slice(start, end);
  return quote;
}

const CJK_SUPP_MAP: Readonly<Record<string, string>> = Object.freeze({
  '⺂': '乛', '⺇': '几', '⺞': '歹', '⺟': '母', '⺠': '民', '⺡': '氵', '⺰': '纟',
  '⻁': '虎', '⻄': '西', '⻅': '见', '⻆': '角', '⻈': '讠', '⻉': '贝', '⻋': '车',
  '⻓': '长', '⻔': '门', '⻘': '青', '⻚': '页', '⻛': '风', '⻜': '飞', '⻝': '食',
  '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻨': '麦', '⻩': '黄',
  '⻬': '齐', '⻮': '齿', '⻰': '龙',
});
export const normalizeLine = (s: string) =>
  s.replace(/[\u2e80-\u2fdf]/gu, (ch) => CJK_SUPP_MAP[ch] ?? ch).normalize('NFKC');

export function draftMoment(passages: MomentSource['passages']): MomentDraft | null {
  let best: MomentDraft | null = null;
  let score = 0;
  // PDF 硬折行：上一行是没写完的长句时，这一行的第一个分句只是它的后半截（「竞争优势，最终成功中标…」）。
  let prevOpen = false;
  for (const { text, turn } of passages) {
    for (const physical of text.split(/\r?\n/u)) {
    const trimmed = physical.trim();
    const continues = turn === null && prevOpen && !/^(?:[>\-*•●▪]|\d{1,2}[.、）)]|[（(]\d|[一二三四五六七八九十]{1,3}、)/u.test(trimmed);
    // 只认停在字或数字上的长正文行；以逗号收尾的下一行是完整分句，分隔线、列表元数据、来源栏不是正文。
    prevOpen =
      trimmed.length >= 20 && /[\p{L}\p{N}]$/u.test(trimmed) && /\p{Unified_Ideograph}/u.test(trimmed) &&
      !/^(?:[-*>]\s|\d{1,2}[.、]\s)|\*\*|[|｜]/u.test(trimmed);
    for (const [segment, rawLine] of physical.split(/(?<=[。！？!?])/u).entries()) {
      if (continues && segment === 0) continue;
      const clean = extractCleanQuoteSlice(rawLine);
      if (!clean || clean.length < 9 || clean.length > 108) continue;
      const labeled = normalizeLine(clean);
      // Prefer the sentence under its label; 「证伪条件」 itself is the rule keyword, so there the label stays.
      const stripped = stripGenericLabel(labeled);
      const keepsLabel = stripped !== labeled && /证伪/u.test(labeled.slice(0, labeled.length - stripped.length));
      for (const norm of [...new Set(keepsLabel ? [labeled, stripped] : [stripped, labeled])]) {
      const oddQuotes = ((norm.match(/"/gu) ?? []).length) % 2 === 1;
      if (hardReject.test(norm) || officialese.test(norm) || engineering.test(norm) || /^[的了着过地得]|^面的/u.test(norm) || oddQuotes || /[：:，,、]$/u.test(norm) || truncatedTail.test(norm) || /[,，][A-Za-z0-9]{1,6}$/u.test(norm) || chatterCount(norm) >= 4 || runOn(norm) || spoken(norm) || oralFragment(norm) || cutOff(norm) || strayHead(norm) || doubled(norm) || spacedFragment(norm)) continue;
      const quote = clean.slice(labeled.indexOf(norm));
      for (const [i, { match, maxHit = 12, guard, bonus, note }] of readings.entries()) {
        const hit = match.exec(norm);
        if (!hit || hit[0].length > maxHit) continue;
        if (guard && !guard(norm)) continue;
        const lengthBonus = norm.length >= 16 && norm.length <= 68 ? 0.6 : 0;
        const completeBonus = /[。！？!?”」』）)]$/u.test(norm) ? 0.3 : 0;
        const extra = bonus ? bonus(norm) : 0;
        const value = readings.length - i + lengthBonus + completeBonus + extra;
        if (value <= score) continue;
        const draft = note(hit[0], norm);
        if (draft.kind === 'highlight' && highlightNegative.test(norm)) continue;
        best = { ...draft, quote, turn };
        score = value;
      }
      }
    }
    }
  }
  return best;
}
