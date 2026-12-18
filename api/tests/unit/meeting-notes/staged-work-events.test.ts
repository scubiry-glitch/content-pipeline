import { it, expect } from 'vitest';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { parseStage3Output } from '../../../src/modules/meeting-notes/runs/staged/stage3.js';
import { snapshotFactWork } from '../../../src/modules/meeting-notes/runs/staged/stageFactWork.js';
import { deliveryScopes } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';

const workspace = 'w',
  policy = {
    workspace,
    families: new Map<string, string>(),
    reservations: [],
    deny: new Set<string>(),
    manualProjects: new Map<string, string>(),
  };
const roles = ['project', 'provider', 'recipient'] as const;
type Statement = {
  turn: number;
  subject: string;
  predicate: string;
  object: string;
  quote: string;
  work?: unknown;
};
function replay(id: string, turns: string[], xs: Statement[], promptVersion?: string) {
  const text = turns.join('\n\n'),
    stage = buildStage0({ content: text });
  const facts = xs.map((f) => ({ ...f, subject: { name: f.subject }, anchorTurns: [f.turn] }));
  const { output } = parseStage3Output(JSON.stringify({ facts }), ['knowledge'], {
    stage0: stage,
    skeletonIds: {},
  });
  const ctx = { workspace, meeting: id, runId: 'r' + id, promptVersion };
  const work = snapshotFactWork(ctx, stage, output.facts);
  const run = { ...ctx, work, at: id + '1', snapshot: null, first: true, last: true };
  const records = xs.map((f, i) => ({
    ...f,
    id: id + '-' + i,
    runId: ctx.runId,
    createdAt: id + '0',
    workspaceId: workspace,
    meetingId: id,
    turns: [f.turn],
  }));
  const doc = { workspace, id, when: id, nodes: [], text };
  const restore = () => deliveryScopes(workspace, [doc], [run], [], true, records);
  const meeting = { id, date: null, title: '周会', text, names: [], ingestedAt: id };
  return { work, restore, meeting };
}
const quote = '灯苇计划的光栅板由雪瓦社制作并交付给云岬馆。';
const work = {
  deliverable: '光栅板',
  cue: '制作并交付给',
  project: '灯苇计划',
  provider: '雪瓦社',
  recipient: '云岬馆',
};
const row = { turn: 1, subject: '雪瓦社', predicate: '交付', object: '云岬馆', quote, work };
it('preserves one complete event even if the grammatical subject is the receiving organization', () => {
  const r = replay('1', [quote], [{ ...row, subject: '云岬馆' }]);
  expect(r.restore().get('1')?.proofs).toMatchObject([
    { provider: '雪瓦社', recipient: '云岬馆', project: '灯苇计划', deliverable: '光栅板' },
  ]);
  expect(JSON.stringify(r.work)).not.toMatch(/雪瓦|云岬|灯苇|光栅/);
  const w = r.work[0];
  if (!('provider' in w) || !w.provider) throw Error('missing span');
  w.provider[0]++;
  expect(r.restore().size).toBe(0);
});
it('never combines independent fragments across contradictory or overlapping assignments', () => {
  const full = { ...row, quote: '经现场查验，' + quote };
  const short = { ...row, quote: quote.slice(0, -1), subject: work.recipient };
  const mixed = (other: Statement) => replay('1', [full.quote], [full, other], 'stage3@v11');
  expect(mixed(short).work).toHaveLength(2);
  const reversed = { ...work, provider: work.recipient, recipient: work.provider };
  expect(mixed({ ...short, work: reversed }).work).toEqual([]);
  for (const patch of [
    { subject: '无关单位' },
    { work: { ...work, provider: work.recipient } },
    { work: { ...work, recipient: '其他机构' } },
    { work: { ...work, project: '灯苇计划的光栅板' } },
    { work: { ...work, role: 'provider' } },
  ]) {
    expect(replay('1', [quote], [{ ...row, ...patch }]).restore().size).toBe(0);
  }
});
it('binds repeated verbs to a single clause and rejects a recipient taken from another order', () => {
  const q = '雪瓦社将光栅板交付给云岬馆，青穗社将归档箱交付给鹭峰馆。';
  const a = { ...row, quote: q, work: { ...work, project: undefined, cue: '交付给' } };
  expect(replay('1', [q], [a]).restore().get('1')?.proofs).toHaveLength(1);
  for (const recipient of ['鹭峰馆', '云岬馆，青穗社'])
    expect(replay('1', [q], [{ ...a, work: { ...a.work, recipient } }]).restore().size).toBe(0);
});
it('recovers an unnamed project via two original contracts without inferring from the meeting label', () => {
  const rows = [
    row,
    { ...row, quote: '灯苇计划委托雪瓦社向云岬馆交付第二版光栅板。', work: { ...work, cue: '交付' } },
    { ...row, quote: '云岬馆已从雪瓦社接收光栅板。', work: { ...work, project: undefined, cue: '接收' } },
  ];
  const classify = (xs: Statement[]) => {
    const list = xs.map((r, i) => replay(String(i + 1), [r.quote], [r]));
    return planTags(
      list.map((r) => r.meeting),
      [],
      [],
      [],
      new Map(),
      undefined,
      new Map(list.flatMap((r) => [...r.restore()])),
      policy,
    ).find((t) => t.kind === 'project')?.meetings;
  };
  expect(classify(rows)).toEqual(['1', '2', '3']);
  expect(classify(rows.slice(1))).toBeUndefined();
  expect(
    classify([
      ...rows.slice(0, 2),
      { ...rows[2], quote: '鹿铃馆已从雪瓦社接收光栅板。', work: { ...rows[2].work, recipient: '鹿铃馆' } },
    ]),
  ).toEqual(['1', '2']);
});

it('keeps both branches as evidence while withholding a meeting-wide project when only one has support', () => {
  const other = '雾线工程的堤岸沙盘由画云坊交付给鹿铃馆。';
  const alternate = {
    turn: 2,
    subject: '画云坊',
    predicate: '交付',
    object: '鹿铃馆',
    quote: other,
    work: {
      project: '雾线工程',
      provider: '画云坊',
      recipient: '鹿铃馆',
      cue: '交付给',
      deliverable: '堤岸沙盘',
    },
  };
  const next = '灯苇计划委托雪瓦社向云岬馆交付第二版光栅板。';
  const xs = [
    replay('1', [quote, other], [row, alternate]),
    replay('2', [next], [{ ...row, quote: next, work: { ...work, cue: '交付' } }]),
  ];
  expect(xs[0].restore().get('1')?.proofs).toHaveLength(2);
  const tags = planTags(
    xs.map((x) => x.meeting),
    [],
    [],
    [],
    new Map(),
    undefined,
    new Map(xs.flatMap((x) => [...x.restore()])),
    policy,
  );
  expect(tags.filter((t) => t.kind === 'project')).toEqual([]);
  expect(tags.find((t) => t.name === '雪瓦社')?.meetings).toEqual(['1', '2']);
});

it('does not import a causal explanation or a second order as a party to the delivery', () => {
  const q = '因为云岬馆暂停收货，雪瓦社向柳木馆交付光栅板。';
  const bad = { ...row, quote: q, work: { ...work, project: undefined, cue: '交付' } };
  expect(replay('1', [q], [bad]).restore().size).toBe(0);
  const ok = { ...bad, work: { ...bad.work, recipient: '柳木馆' } };
  expect(replay('1', [q], [ok]).restore().get('1')?.proofs).toMatchObject([{ recipient: '柳木馆' }]);
});
it('withholds an unnamed contract if two equally grounded project branches disagree', () => {
  const other = '荷纹工程的光栅板由雪瓦社交付给云岬馆。';
  const second = { ...row, quote: other, work: { ...work, project: '荷纹工程', cue: '交付给' } };
  const third = {
    ...row,
    quote: '云岬馆已从雪瓦社接收光栅板。',
    work: { ...work, project: undefined, cue: '接收' },
  };
  const fourth = {
    ...row,
    quote: '灯苇计划委托雪瓦社向云岬馆交付第二版光栅板。',
    work: { ...work, cue: '交付' },
  };
  const xs = [row, second, third, fourth].map((r, i) => replay(String(i + 1), [r.quote], [r]));
  const tags = planTags(
    xs.map((x) => x.meeting),
    [],
    [],
    [],
    new Map(),
    undefined,
    new Map(xs.flatMap((x) => [...x.restore()])),
    policy,
  );
  expect(tags.filter((t) => t.kind === 'project').map((t) => t.meetings)).toEqual([['1', '4']]);
});
it('refuses a fronted item lifted from another order even when the verbs differ', () => {
  for (const q of [
    '光栅板由长帆社制作，雪瓦社将归档箱交给云岬馆。',
    '灯苇计划的光栅板；雪瓦社将归档箱交给云岬馆。',
  ]) {
    const work = {
      deliverable: '光栅板',
      cue: '交给',
      provider: '雪瓦社',
      recipient: '云岬馆',
      project: q.startsWith('灯') ? '灯苇计划' : undefined,
    };
    expect(replay('1', [q], [{ ...row, quote: q, work }]).restore().size).toBe(0);
  }
});
it('rejects opposing directions on the same item even when the two fact summaries differ', () => {
  const reversed = {
    ...row,
    subject: work.recipient,
    object: work.provider,
    work: { ...work, provider: work.recipient, recipient: work.provider },
  };
  for (const pair of [
    [row, reversed],
    [reversed, row],
  ]) {
    const r = replay('1', [quote], pair);
    expect(r.restore().size).toBe(0);
  }
});
// Frozen model responses and independently written expectations, all fictional.
type Case = {
  turns: string[];
  expected: [number, string, string, string][];
  facts: Statement[];
  single: Statement[];
};
// prettier-ignore
const set1:Case[]=[
{"turns":["北港展外景的纸船要换色，延误由我解释。","灯苇计划的光栅板由雪瓦社制作并交付给云岬馆。","潮音社只提供了参考案例，本次没有委托。","现在讨论另一个会场的停车安排。"],"expected":[[2,"灯苇计划","project","光栅板"],[2,"雪瓦社","provider","光栅板"],[2,"云岬馆","recipient","光栅板"]],"facts":[{"turn":2,"subject":"雪瓦社","predicate":"制作并交付给","object":"云岬馆","quote":"灯苇计划的光栅板由雪瓦社制作并交付给云岬馆。","work":{"deliverable":"光栅板","cue":"制作并交付给","project":"灯苇计划","provider":"雪瓦社","recipient":"云岬馆"}}],"single":[{"turn":2,"subject":"雪瓦社","predicate":"制作并交付","object":"云岬馆","quote":"灯苇计划的光栅板由雪瓦社制作并交付给云岬馆。","work":{"role":"provider","cue":"制作并交付给","deliverable":"灯苇计划的光栅板"}}]},
{"turns":["昨天有人问到交付安排。","灯苇计划这批光栅板，云岬馆已经从雪瓦社接收。","我听说潮音社也要做，没证实。","北港展暂时不启动。"],"expected":[[2,"灯苇计划","project","光栅板"],[2,"雪瓦社","provider","光栅板"],[2,"云岬馆","recipient","光栅板"]],"facts":[{"turn":2,"subject":"云岬馆","predicate":"接收","object":"光栅板","quote":"灯苇计划这批光栅板，云岬馆已经从雪瓦社接收。","work":{"deliverable":"光栅板","cue":"接收","project":"灯苇计划","provider":"雪瓦社","recipient":"云岬馆"}}],"single":[{"turn":2,"subject":"云岬馆","predicate":"接收","object":"灯苇计划这批光栅板","quote":"灯苇计划这批光栅板，云岬馆已经从雪瓦社接收。","work":{"role":"recipient","cue":"已经从雪瓦社接收","deliverable":"灯苇计划这批光栅板"}}]},
{"turns":["起初由青穗社承制蜂巢布景。","刚才的安排作废，青穗社退出。","现在明确，长帆社负责制作并交付蜂巢布景。","由白沫剧院负责接收蜂巢布景。"],"expected":[[3,"长帆社","provider","蜂巢布景"],[4,"白沫剧院","recipient","蜂巢布景"]],"facts":[{"turn":3,"subject":"长帆社","predicate":"制作并交付","object":"蜂巢布景","quote":"现在明确，长帆社负责制作并交付蜂巢布景。","work":{"deliverable":"蜂巢布景","cue":"制作并交付","provider":"长帆社"}},{"turn":4,"subject":"白沫剧院","predicate":"接收","object":"蜂巢布景","quote":"由白沫剧院负责接收蜂巢布景。","work":{"deliverable":"蜂巢布景","cue":"接收","recipient":"白沫剧院"}}],"single":[{"turn":3,"subject":"长帆社","predicate":"制作并交付","object":"蜂巢布景","quote":"现在明确，长帆社负责制作并交付蜂巢布景。","work":{"role":"provider","cue":"负责制作并交付","deliverable":"蜂巢布景"}},{"turn":4,"subject":"白沫剧院","predicate":"接收","object":"蜂巢布景","quote":"由白沫剧院负责接收蜂巢布景。","work":{"role":"recipient","cue":"负责接收","deliverable":"蜂巢布景"}}]},
{"turns":["如果小溪社通过审查，就由他们负责交付海图。","小溪社未通过，海图没有签约。","候选方流叶坊也拒绝了。","那就不交付，改天再说。"],"expected":[],"facts":[],"single":[]},
{"turns":["白沫剧院已验收长帆社交付的蜂巢布景。","青穗社今天只是参加讨论。","把之前说的预算数字撤掉，交付结论保留。"],"expected":[[1,"白沫剧院","recipient","蜂巢布景"],[1,"长帆社","provider","蜂巢布景"]],"facts":[{"turn":1,"subject":"长帆社","predicate":"交付","object":"蜂巢布景","quote":"白沫剧院已验收长帆社交付的蜂巢布景。","work":{"deliverable":"蜂巢布景","cue":"交付","provider":"长帆社","recipient":"白沫剧院"}}],"single":[{"turn":1,"subject":"白沫剧院","predicate":"验收","object":"蜂巢布景","quote":"白沫剧院已验收长帆社交付的蜂巢布景。","work":{"role":"recipient","cue":"已验收长帆社交付的","deliverable":"蜂巢布景"}}]},
{"turns":["第三批灯牌由苔石社交给赤鲤馆。","另有第三批灯牌由苔石社交给银鸥馆。","这两个馆采购的批次编号恰巧一样。","第二份还没签，刚才提到的银鸥馆只是意向，撤回第二项。"],"expected":[[1,"苔石社","provider","第三批灯牌"],[1,"赤鲤馆","recipient","第三批灯牌"]],"facts":[{"turn":1,"subject":"苔石社","predicate":"交给","object":"赤鲤馆","quote":"第三批灯牌由苔石社交给赤鲤馆。","work":{"deliverable":"第三批灯牌","cue":"交给","provider":"苔石社","recipient":"赤鲤馆"}}],"single":[{"turn":1,"subject":"苔石社","predicate":"交给","object":"赤鲤馆","quote":"第三批灯牌由苔石社交给赤鲤馆。","work":{"role":"provider","cue":"交给","deliverable":"第三批灯牌"}}]},
{"turns":["星禾工程的纸鸢套件由竹涛社交付给鹭峰馆，归档箱由栗风社交付给云沙馆。","鹭峰馆与云沙馆没有互换。","提醒一下，两个交付物不要串单。"],"expected":[[1,"星禾工程","project","纸鸢套件"],[1,"竹涛社","provider","纸鸢套件"],[1,"鹭峰馆","recipient","纸鸢套件"],[1,"栗风社","provider","归档箱"],[1,"云沙馆","recipient","归档箱"],[1,"星禾工程","project","归档箱"]],"facts":[{"turn":1,"subject":"竹涛社","predicate":"交付给","object":"鹭峰馆","quote":"星禾工程的纸鸢套件由竹涛社交付给鹭峰馆，归档箱由栗风社交付给云沙馆。","work":{"deliverable":"纸鸢套件","cue":"交付给","project":"星禾工程","provider":"竹涛社","recipient":"鹭峰馆"}},{"turn":1,"subject":"栗风社","predicate":"交付给","object":"云沙馆","quote":"星禾工程的纸鸢套件由竹涛社交付给鹭峰馆，归档箱由栗风社交付给云沙馆。","work":{"deliverable":"归档箱","cue":"交付给","provider":"栗风社","recipient":"云沙馆"}}],"single":[{"turn":1,"subject":"竹涛社","predicate":"交付","object":"鹭峰馆","quote":"星禾工程的纸鸢套件由竹涛社交付给鹭峰馆，归档箱由栗风社交付给云沙馆。","work":{"role":"provider","cue":"交付给","deliverable":"星禾工程的纸鸢套件"}},{"turn":1,"subject":"栗风社","predicate":"交付","object":"云沙馆","quote":"星禾工程的纸鸢套件由竹涛社交付给鹭峰馆，归档箱由栗风社交付给云沙馆。","work":{"role":"provider","cue":"交付给","deliverable":"归档箱"}}]},
{"turns":["晨霜社很有名，我们参照了他们的仓储案例。","会议纪要写着‘晨霜社完成物资交付’，这句与实际不符，请删去。","罗青是个人，他领取了纸样。","上面的材料只是参考，今天只讨论流程。"],"expected":[],"facts":[],"single":[]}
];
// prettier-ignore
const set2:Case[]=[
{"turns":["本次验收两个不相关的委托。","荷纹工程的压花模板由七星社交付给星禾馆，雾线工程的堤岸沙盘由画云坊交付给鹿铃馆。","都已签收，不涉及第三方。"],"expected":[[2,"荷纹工程","project","压花模板"],[2,"七星社","provider","压花模板"],[2,"星禾馆","recipient","压花模板"],[2,"雾线工程","project","堤岸沙盘"],[2,"画云坊","provider","堤岸沙盘"],[2,"鹿铃馆","recipient","堤岸沙盘"]],"facts":[{"turn":2,"subject":"七星社","predicate":"交付给","object":"星禾馆","quote":"荷纹工程的压花模板由七星社交付给星禾馆，雾线工程的堤岸沙盘由画云坊交付给鹿铃馆。","work":{"deliverable":"压花模板","cue":"交付给","project":"荷纹工程","provider":"七星社","recipient":"星禾馆"}},{"turn":2,"subject":"画云坊","predicate":"交付给","object":"鹿铃馆","quote":"荷纹工程的压花模板由七星社交付给星禾馆，雾线工程的堤岸沙盘由画云坊交付给鹿铃馆。","work":{"deliverable":"堤岸沙盘","cue":"交付给","project":"雾线工程","provider":"画云坊","recipient":"鹿铃馆"}}],"single":[]},
{"turns":["七星社正在讨论明年的方案。","星禾馆已接收七星社为荷纹工程制作的压花模板。","鹿铃馆没有参与本批验收。"],"expected":[[2,"荷纹工程","project","压花模板"],[2,"七星社","provider","压花模板"],[2,"星禾馆","recipient","压花模板"]],"facts":[{"turn":2,"subject":"星禾馆","predicate":"接收","object":"压花模板","quote":"星禾馆已接收七星社为荷纹工程制作的压花模板。","work":{"deliverable":"压花模板","cue":"接收","project":"荷纹工程","provider":"七星社","recipient":"星禾馆"}}],"single":[]},
{"turns":["请听最后结论。","红叶社负责制作倒影窗。","不对，我刚看了补充协议，倒影窗改由斑竹社承制。","红叶社已退出，委托方仍在讨论。"],"expected":[[3,"斑竹社","provider","倒影窗"]],"facts":[{"turn":3,"subject":"斑竹社","predicate":"承制","object":"倒影窗","quote":"不对，我刚看了补充协议，倒影窗改由斑竹社承制。","work":{"deliverable":"倒影窗","cue":"承制","provider":"斑竹社"}}],"single":[]},
{"turns":["墙上写的‘铁翼坊向翠塔馆交付木架’是排版用的假数据。","今天我们先培训，所有展示内容都不对应实际委托。"],"expected":[],"facts":[],"single":[]},
{"turns":["倒影窗由斑竹社负责制作。","枣城馆是本次倒影窗的正式接收方。","如果下个月扩容，会再请海花坊制作倒影窗。"],"expected":[[1,"斑竹社","provider","倒影窗"],[2,"枣城馆","recipient","倒影窗"]],"facts":[{"turn":1,"subject":"斑竹社","predicate":"负责制作","object":"倒影窗","quote":"倒影窗由斑竹社负责制作。","work":{"deliverable":"倒影窗","cue":"负责制作","provider":"斑竹社"}},{"turn":2,"subject":"枣城馆","predicate":"是","object":"本次倒影窗的正式接收方","quote":"枣城馆是本次倒影窗的正式接收方。","work":{"deliverable":"倒影窗","recipient":"枣城馆"}}],"single":[]},
{"turns":["杜月是个人，不是机构。","我上次举的海州馆验收展架的例子不要再放报告里了。","发货和撤回两份通知还在冲突，双方都没确认。"],"expected":[],"facts":[],"single":[]},
{"turns":["画云坊已经向鹿铃馆交付堤岸沙盘。","去年同样是这两家做雕塑，项目名称我忘了。","今天只确认沙盘，不补其他项目名称。"],"expected":[[1,"画云坊","provider","堤岸沙盘"],[1,"鹿铃馆","recipient","堤岸沙盘"]],"facts":[{"turn":1,"subject":"画云坊","predicate":"交付","object":"鹿铃馆","quote":"画云坊已经向鹿铃馆交付堤岸沙盘。","work":{"deliverable":"堤岸沙盘","cue":"交付","provider":"画云坊","recipient":"鹿铃馆"}}],"single":[]},
{"turns":["关于潮声工程，前面说的接收方先撤销。","潮声工程的第一批潮汐盒由河光社交付给静石馆。","河光社已收到静石馆交付的第二批音轨。","双方是分别采购，第二批与潮声工程没有关系。"],"expected":[[2,"潮声工程","project","第一批潮汐盒"],[2,"河光社","provider","第一批潮汐盒"],[2,"静石馆","recipient","第一批潮汐盒"],[3,"静石馆","provider","第二批音轨"],[3,"河光社","recipient","第二批音轨"]],"facts":[{"turn":2,"subject":"河光社","predicate":"交付给","object":"静石馆","quote":"潮声工程的第一批潮汐盒由河光社交付给静石馆。","work":{"deliverable":"第一批潮汐盒","cue":"交付给","project":"潮声工程","provider":"河光社","recipient":"静石馆"}},{"turn":3,"subject":"河光社","predicate":"收到","object":"第二批音轨","quote":"河光社已收到静石馆交付的第二批音轨。","work":{"deliverable":"第二批音轨","cue":"交付","provider":"静石馆","recipient":"河光社"}}],"single":[]}
];
for (const [label, sample, method, score] of [
  ['single', set1, 'single', 4],
  ['events', set1, 'facts', 17],
  ['second', set2, 'facts', 18],
] as const) {
  it('checks grounded role, side and item together on the fictional set ' + label, () => {
    let hits = 0;
    for (const [i, c] of sample.entries()) {
      const id = String(i + 1);
      const proofs = replay(id, c.turns, c[method]).restore().get(id)?.proofs ?? [];
      const actual = proofs.flatMap((p) =>
        roles.flatMap((k) =>
          p[k] ? [[c.turns.findIndex((t) => t.includes(p.quote)) + 1, p[k], k, p.deliverable]] : [],
        ),
      );
      for (const entry of actual)
        expect(c.expected.map((y) => y.slice(0, 3))).toContainEqual(entry.slice(0, 3));
      if (method === 'facts') for (const entry of actual) expect(c.expected).toContainEqual(entry);
      expect(new Set(actual.map((x) => JSON.stringify(x))).size).toBe(actual.length);
      hits += actual.filter((x) => c.expected.some((y) => JSON.stringify(x) === JSON.stringify(y))).length;
    }
    expect(hits).toBe(score);
  });
}
