import type { ContextVote } from './maskedSubjects.js';
// Only fictional cases. 甲组 takes part in this work, 乙组 is incidental.
// Position is balanced so a preference for the first name cannot pass the control.
const train = [
  '今天排期交给甲组处理，乙组只列入通讯录。',
  '乙组年初做过调研，这次交给甲组来做。',
  '这次服务面向甲组，乙组只是会议场地的提供者。',
  '原计划让乙组牵头，最终由甲组派人落实。',
  '通知甲组明天签约，乙组没有参加这次投标。',
  '乙组已有类似功能，本轮升级是为甲组做的。',
  '甲组要为本次进场出具许可，乙组不用办理。',
  '乙组做过公开演示，甲组会给我们交付最新版。',
  '甲组提出增加备份，乙组的版本就不考虑了。',
  '大家看过乙组的报价，一致拍板选甲组。',
  '甲组承诺年底前开通，乙组还在谈。',
  '乙组只是拿来作对比的，我方已和甲组启动联调。',
  '甲组周二提供数据，乙组的资料过期了。',
  '乙组的情况只是带过，这单是甲组下的。',
  '我们为甲组提供上门维护，乙组的软件作为工具。',
  '乙组没有新安排，甲组已经定下交货日期。',
];
const test = [
  '甲组要求更换包装标签，乙组那次退货只是个例。',
  '乙组要的方案已作废；本轮需求来自甲组。',
  '客户甲组临时加订三箱，隔壁的乙组没跟单。',
  '乙组在旁听，是甲组付费请我们来查问题的。',
  '甲组下了采购单，乙组咨询后没有下单。',
  '提到的乙组和这单没有关系，甲组刚刚委托我们打样。',
  '乙组的照片已经存档，下一期由甲组负责拍摄。',
  '甲组报价获批负责后续配送，乙组落选。',
  '乙组推荐了新人选，现在维修是甲组在做。',
  '甲组下周搭建会场，乙组只在隔壁办活动。',
  '乙组生产过相近的零件，新的由甲组加工。',
  '甲组在执行现场巡检，乙组的教材只用来参考。',
  '甲组收货地址已定，乙组只是物流园的名称。',
  '参照乙组的评分表，最终验收请甲组签字。',
  '把剩余款项结给甲组，乙组早就结清了。',
  '乙组是原来的使用方，甲组将收到这批新设备。',
  '交付名单只有甲组，乙组这次不在名单里。',
  '先前说的乙组不是签收单位，真正签收的是甲组。',
  '乙组的测试不能代替甲组的最终评审。',
  '甲组已经参加联合开发，乙组还在等邀请。',
  '备选是乙组，当前和甲组一起做试点。',
  '甲组和我们一起承担费用，乙组只观摩。',
  '乙组的管理经验供借鉴，预算归甲组审批。',
  '甲组今天就开始现场配合，乙组并没有进场。',
];
// Equal-role controls used to estimate an abstention threshold are disjoint from evaluation.
const calibration = [
  '甲组和乙组都在这一轮签约了。',
  '乙组负责设计，甲组负责施工，两边同步交付。',
  '由甲组发起，乙组共同承担费用。',
  '乙组验收甲组交过来的样品，今天就安排。',
  '甲组和乙组都不是本次的供货方。',
  '乙组原先有兴趣，甲组也询过价，后来都退出了。',
  '甲组要不要换成乙组还没想好。',
  '乙组的资料和甲组的报告仅用于参考。',
];
const neutral = [
  '甲组和乙组一起承担现场服务。',
  '乙组订购两套，甲组订购一套。',
  '甲组这边刚付了定金，乙组已收到订单。',
  '乙组、甲组都安排代表参加联合评审。',
  '甲组写初稿，乙组周五终审。',
  '乙组先发一版给客户，甲组后天负责回访。',
  '这次甲组与乙组各自确认了一批到货。',
  '乙组供应零件，甲组负责安装。',
  '甲组只是路过，乙组也不参与。',
  '乙组上个月在做类似试验，甲组去年也做过。',
  '暂时不选甲组，也不用找乙组。',
  '乙组是否有意向还在了解，甲组也没答复。',
  '甲组和乙组的例子只是帮助理解。',
  '过去请过乙组，后来找过甲组，现在都不再用了。',
  '没决定请甲组还是乙组，先等报价。',
  '乙组未入围，甲组已撤标。',
];
const projects = {
  train: [
    '甲线先启动，乙线暂缓。',
    '这份报告从乙线借来的，今天的议题是甲线。',
    '甲线周四进场，乙线只是去年做过的样板。',
    '手里乙线的事已经了结，接下来只交付甲线。',
    '甲线的排期本周必须定，乙线另约。',
    '不要以为还在讨论乙线，现在说的是甲线。',
    '甲线上周五验收通过，乙线从未立项。',
    '沿用乙线的做法，给甲线批了一笔钱。',
    '甲线才是本次合同对应的工程，乙线已排除。',
    '和乙线不同，甲线需要另外报备。',
    '甲线先按新图纸办，乙线的图这次用不上。',
    '不要再投乙线，剩余预算全部交给甲线。',
    '甲线六月必须完工，乙线只是同期的一个设想。',
    '原本要给乙线的设备现在划拨甲线。',
    '甲线的测试请下周一来做，乙线不在计划内。',
    '乙线已移交别的团队，我们负责的是甲线。',
  ],
  test: [
    '本周推进甲线，不再跟进乙线。',
    '先放一放乙线，集中人手解决甲线的问题。',
    '甲线需要补一道手续，乙线之前也办过。',
    '上次乙线这个环节出过问题，甲线今天要定应急预案。',
    '甲线的脚本参考乙线的旧版本再改一轮。',
    '不用重做乙线，重点是把甲线的物料备齐。',
    '签的是甲线的单子，乙线那部分已经作废。',
    '没有达到要求的乙线先不管，今天决定给甲线增加人手。',
    '甲线刚收到客户变更，乙线等下次再议。',
    '把乙线当年用过的模板找出来，甲线照着做。',
    '请尽快打通甲线的流程，不要照搬乙线的方案。',
    '前面报的乙线是口误，交付的是甲线。',
  ],
  calibration: [
    '甲线和乙线一起发布。',
    '乙线做前端，甲线做后端。',
    '甲线和乙线均已关闭。',
    '乙线还是甲线暂时都没有决定。',
    '甲线的进度按周报，乙线的进度按月报。',
    '乙线、甲线只是两个历史例子。',
    '甲线和乙线各增一个岗位。',
    '乙线和甲线都不在复议范围内。',
  ],
  neutral: [
    '乙线的人明早来，甲线的人下午来。',
    '甲线给乙线提供底层服务，两边都需要跟进。',
    '当场通过了乙线和甲线两份决议。',
    '把甲线和乙线各自的评审结果整理出来。',
    '乙线与甲线这次都不做了。',
    '甲线去年结束，乙线前年就结束了。',
    '乙线目前只是备选，甲线也没批。',
    '甲线和乙线的材料都只能作参考。',
  ],
};
function move(text: string, x: string, y: string, other: string) {
  const i = text.indexOf(x),
    j = text.indexOf(y);
  if (
    i < 0 ||
    j < 0 ||
    i !== text.lastIndexOf(x) ||
    j !== text.lastIndexOf(y) ||
    text.includes('□') ||
    text.includes(other)
  )
    return;
  if (i < j ? i + x.length > j : j + y.length > i) return;
  function focus(a: string, b: string) {
    return i < j
      ? text.slice(0, i) + a + text.slice(i + x.length, j) + b + text.slice(j + y.length)
      : text.slice(0, j) + b + text.slice(j + y.length, i) + a + text.slice(i + x.length);
  }
  return [focus('□', other), focus(other, '□')];
}
export function focusTest(project = false) {
  const examples = project ? projects : { train, test, calibration, neutral };
  const convert = (text: string) => {
    const pair = project ? move(text, '甲线', '乙线', '其他项目') : move(text, '甲组', '乙组', '其他机构');
    if (!pair) throw Error('invalid focus pair');
    return pair;
  };
  return {
    train: examples.train.map(convert),
    test: examples.test.map(convert),
    calibration: examples.calibration.map(convert),
    neutral: examples.neutral.map(convert),
  };
}
export function focusExamples(text: string, choices: ContextVote[]) {
  const result: { a: ContextVote; b: ContextVote; pair: string[] }[] = [];
  if (choices.length < 2) return result;
  const body = text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '。')
    .normalize('NFKC')
    .toLowerCase();
  for (const span of new Set(body.split(/[。？！!?;\n]+/u).map((t) => t.trim()))) {
    if (span.length > 200 || span.length < 6) continue;
    const items = choices
      .filter((x) => span.includes(x.name))
      .sort((a, b) => span.indexOf(a.name) - span.indexOf(b.name));
    if (items.length !== 2) continue;
    const [a, b] = items;
    if (!a.item.scope || !b.item.scope || a.item.kind !== b.item.kind) continue;
    const pair = move(span, a.name, b.name, a.item.kind === 'project' ? '其他项目' : '其他机构');
    if (pair) result.push({ a, b, pair });
  }
  return result;
}
export function focusChoice(
  samples: ReturnType<typeof focusExamples>,
  score: (t: string, kind: ContextVote['item']['kind']) => number | undefined,
) {
  const rows = samples.flatMap(({ a, b, pair }) => {
    const x = score(pair[0], a.item.kind),
      y = score(pair[1], a.item.kind);
    if (x == null || y == null || !Number.isFinite(x - y) || Math.abs(x - y) <= 1e-7) return [];
    return [{ winner: x > y ? a : b, other: x > y ? b : a, first: a, margin: Math.abs(x - y) }];
  });
  // A single pair per meeting for matched comparisons. Never resolve a split by ordering.
  const [one] = rows;
  if (!one || rows.some((r) => r.winner !== one.winner || r.other !== one.other)) return;
  return { ...one, margin: Math.min(...rows.map((r) => r.margin)) };
}
