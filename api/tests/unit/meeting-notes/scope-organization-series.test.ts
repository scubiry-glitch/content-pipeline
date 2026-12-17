import { it, expect } from 'vitest';
import { organizationSeries } from '../../../src/modules/meeting-notes/scope/organizationSeries.js';
import {
  deliveryGrowth,
  type DeliveryPolicy,
} from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import type { DeliveryIndex } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';

const workspace = 'w',
  name = '岩雀工坊',
  entity = 'e';
function example(id: string, item: string, direct: boolean) {
  const title = name + '讨论' + item;
  const quote = (direct ? name : '我们') + '今天定下' + item + '的规格。';
  const text = quote + '\n\n' + name + '需要先复核尺寸。\n\n' + name + '下周确认' + item + '。';
  const m = { id, title, text, ingestedAt: id + '0', names: [], date: null };
  const r = { workspace, meeting: id, runId: 'r' + id, at: id + '3', title };
  const f = {
    workspaceId: workspace,
    meetingId: id,
    runId: r.runId,
    id: 'f' + id,
    createdAt: id + '1',
    subject: name,
    predicate: '确定',
    object: item,
    quote,
    turns: [1],
  };
  const e = { ...f, entity, side: 'subject' as const, name, entityType: 'company' as const };
  return { m, r, f, e };
}
const a = example('1', '展板', true),
  b = example('2', '地砖', false);
const p: DeliveryPolicy = {
  workspace,
  deny: new Set(),
  manualProjects: new Map(),
  reservations: [],
  families: new Map(),
};
const scope = { name, id: 'org', kind: 'client' as const, status: 'active', createdAt: '30' };
function series(x = a) {
  return organizationSeries(workspace, [x.m], [x.r], [x.f], [x.e]);
}
function index(xs = [a, b]): DeliveryIndex {
  return new Map(xs.map((x) => [x.m.id, { clients: [], projects: [], series: series(x) }]));
}
function grow(xs = [a, b], policy = p) {
  return deliveryGrowth(
    xs.map((x) => x.m),
    [],
    index(xs),
    policy,
    [],
    new Map(),
  );
}
it('corroborates an institution in the original heading and distinct speech across independent runs', () => {
  expect(grow()).toMatchObject([{ kind: 'client', name, ownerEntity: entity, meetings: ['1', '2'] }]);
  expect(grow([b, a])).toEqual(grow());
  expect(grow([b])).toEqual([]);
  expect(grow([b, example('3', '标牌', false)])).toEqual([]);
  expect(grow([a, example('3', '展板', true)])).toEqual([]);
  expect(grow([a, b], { ...p, families: new Map([['1', '2']]) })).toEqual([]);
});
it('requires the original title, same-run fact, exact spoken turn, unique subject and visible workspace', () => {
  for (const r of [
    { workspace: 'other' },
    { meeting: 'x' },
    { at: '10' },
    { title: '周会' },
    { title: '仅举例' + name },
    { runId: 'x' },
  ])
    expect(series({ ...a, r: { ...a.r, ...r } })).toEqual([]);
  for (const f of [
    { workspaceId: 'other' },
    { turns: [2] },
    { quote: '没有出现的发言' },
    { createdAt: '15' },
    { subject: '其他单位' },
  ])
    expect(series({ ...a, f: { ...a.f, ...f } })).toEqual([]);
  for (const e of [{ workspaceId: 'other' }, { entity: '' }, { name: '其他单位' }, { id: 'other' }])
    expect(series({ ...a, e: { ...a.e, ...e } })).toEqual([]);
  expect(organizationSeries(workspace, [a.m], [a.r], [a.f], [{ ...a.e, side: 'object' }])).toEqual([]);
  expect(organizationSeries(workspace, [a.m], [a.r], [a.f], [{ ...a.e, entityType: 'project' }])).toEqual([]);
  expect(organizationSeries(workspace, [a.m], [a.r], [a.f], [a.e, { ...a.e, entity: 'ambiguous' }])).toEqual(
    [],
  );
});
it('excludes repeated titles, copies of a single sentence, comments and explicit counterevidence', () => {
  for (const text of [
    a.f.quote + '\n\n' + a.r.title,
    a.f.quote.repeat(3),
    a.f.quote + '\n<!--' + a.m.text + '-->',
    a.m.text + '\n' + name + '不参与本次交付。',
    a.m.text + '\n' + name + '仅作参考。',
  ])
    expect(series({ ...a, m: { ...a.m, text } })).toEqual([]);
});
it('blocks name collisions, reservations, withdrawals and late evidence', () => {
  expect(grow([a, { ...b, e: { ...b.e, entity: 'other' } }])).toEqual([]);
  expect(grow([a, b], { ...p, cutoff: '22' })).toEqual([]);
  expect(grow([a, b], { ...p, reservations: [{ name, owner: null }] })).toEqual([]);
  for (const s of [{ ...scope, status: 'archived' }, { ...scope, entityId: 'other' }, scope]) {
    expect(
      deliveryGrowth([a.m, b.m], [s], index(), { ...p, deny: new Set(['1:org']) }, [], new Map()),
    ).toEqual([]);
  }
});
it('withholds later catalog names from first classification without bypassing exclusions on either witness', () => {
  function replay(registeredAt: string | undefined, deny = new Set<string>(), extra = false) {
    const coverage = { first: new Set<string>(), back: new Set<string>() };
    const proposals: NonNullable<Parameters<typeof arrivalCatalog>[9]> = { first: [], back: [] };
    const policy = {
      ...p,
      deny,
      reservations: [{ name, owner: scope.id, registeredAt }, ...(extra ? [{ name, owner: null }] : [])],
    };
    arrivalCatalog(
      workspace,
      [a.m, b.m],
      [scope],
      [],
      new Map(),
      deny,
      [],
      () => false,
      coverage,
      proposals,
      {
        finished: new Map([
          ['1', '13'],
          ['2', '23'],
        ]),
        namesAt: new Map(),
        agendas: [],
        firstDelivery: index(),
        backDelivery: index(),
        deliveryPolicy: policy,
      },
    );
    return proposals;
  }
  const t = replay('31');
  expect(t.first).toEqual([{ meeting: '2', kind: 'client', name }]);
  expect(t.back).toEqual([
    { meeting: '1', scope: 'org' },
    { meeting: '2', scope: 'org' },
  ]);
  for (const d of ['1:org', '2:org']) expect(replay('31', new Set([d])).first).toEqual([]);
  expect(replay('31', new Set(), true).first).toEqual([]);
  expect(replay('12').first).toEqual([]);
  expect(replay(undefined).first).toEqual([]);
});
it('adds series members to a new base group only when they share a witness, keeping the independent basis intact', () => {
  const base = [{ kind: 'client' as const, name, id: undefined, meetings: ['1', '3'] }];
  const apply = (meetings: string[]) =>
    deliveryGrowth([a.m, b.m], [], index(), p, [{ ...base[0], meetings }], new Map());
  expect(apply(['1', '3'])).toEqual([{ ...base[0], meetings: ['1', '2', '3'] }]);
  expect(apply(['3', '4'])).toEqual([{ ...base[0], meetings: ['3', '4'] }]);
  expect(base[0].meetings).toEqual(['1', '3']);
});
it('isolates an illustrative aside while retaining two independent business statements', () => {
  const aside = { ...a, m: { ...a.m, text: a.m.text + '\n例如岩雀工坊去年的配色。' } };
  expect(grow([aside, b])).toHaveLength(1);
  const illustration = {
    ...a,
    m: { ...a.m, text: a.f.quote + '\n例如岩雀工坊去年的配色。\n比如岩雀工坊展板样本。' },
  };
  expect(grow([illustration, b])).toEqual([]);
});

function activity(x = a) {
  const title = '例会';
  const item = x.f.object + '尺寸清单';
  const quote = (x.f.quote.includes(name) ? name : '我们') + '今天提交' + item + '。';
  const next = name + '会在会场核对实测数据。';
  const m = { ...x.m, title, text: [quote, next, name + '下月要复核验收单。'].join('\n\n') };
  const r = { ...x.r, title };
  const facts = [
    { ...x.f, object: item, quote },
    { ...x.f, id: x.f.id + 'b', quote: next, turns: [2], object: '实测数据' },
  ];
  const ends = facts.map((f) => ({ ...x.e, ...f }));
  const action = {
    workspace,
    meeting: m.id,
    key: 'mn.decision:' + m.id,
    created: r.at,
    changed: r.at,
    turns: [1],
    quote,
  };
  return { m, r, facts, ends, action };
}
function recognize(c = activity()) {
  return organizationSeries(workspace, [c.m], [c.r], c.facts, c.ends, [c.action]);
}
function exercise(xs = [activity(a), activity(b)], policy = p) {
  const evidence: DeliveryIndex = new Map(
    xs.map((x) => [x.m.id, { clients: [], projects: [], series: recognize(x) }]),
  );
  return deliveryGrowth(
    xs.map((x) => x.m),
    [],
    evidence,
    policy,
    [],
    new Map(),
  );
}
it('corroborates titleless operations through anchored work and separate subject facts on two business occasions', () => {
  expect(exercise()).toMatchObject([{ kind: 'client', name, ownerEntity: entity, meetings: ['1', '2'] }]);
  expect(exercise([activity()])).toEqual([]);
  expect(exercise(undefined, { ...p, families: new Map([['1', '2']]) })).toEqual([]);
  expect(exercise(undefined, { ...p, cutoff: '22' })).toEqual([]);
  expect(exercise([activity(b), activity(example('3', '椅子', false))])).toEqual([]);
});
it('requires different facts on separate turns, not two variants of a single claim', () => {
  const c = activity();
  expect(recognize(c).length).toBeGreaterThan(0);
  expect(recognize({ ...c, facts: c.facts.slice(0, 1) })).toEqual([]);
  const other = { ...c.facts[1], quote: c.facts[0].quote, turns: [1] };
  expect(
    recognize({ ...c, facts: [c.facts[0], other], ends: [c.ends[0], { ...c.ends[1], ...other }] }),
  ).toEqual([]);
  expect(recognize({ ...c, facts: [c.facts[0], { ...c.facts[1], runId: 'r0' }] })).toEqual([]);
});
it('verifies the action, original turn and evidence clock before grouping an unnamed meeting', () => {
  const c = activity();
  for (const patch of [
    { workspace: 'other' },
    { meeting: 'other' },
    { key: '' },
    { changed: '14' },
    { created: '09' },
    { changed: '09' },
    { turns: [2] },
    { quote: '录音里没有的决定' },
  ])
    expect(recognize({ ...c, action: { ...c.action, ...patch } })).toEqual([]);
  expect(recognize({ ...c, m: { ...c.m, text: c.m.text + '\n' + name + '不再合作。' } })).toEqual([]);
  expect(recognize({ ...c, m: { ...c.m, text: '<!--' + c.action.quote + '-->\n\n' + c.m.text } })).toEqual(
    [],
  );
});
it('rejects an unrelated decision in the same turn and a conflicting subject on the action', () => {
  const c = activity(),
    quote = '我们决定关闭食堂。';
  expect(
    recognize({
      ...c,
      m: { ...c.m, text: c.m.text.replace(c.action.quote, c.action.quote + quote) },
      action: { ...c.action, quote },
    }),
  ).toEqual([]);
  const f = { ...c.facts[0], id: 'other', subject: '青海工坊' };
  expect(
    recognize({
      ...c,
      facts: [...c.facts, f],
      ends: [...c.ends, { ...c.ends[0], ...f, name: f.subject, entity: 'other' }],
    }),
  ).toEqual([]);
});
it('cannot use a copied action to support a different claim in another meeting', () => {
  const first = activity(),
    second = activity(b);
  const quote = '今天建立交付清单';
  const revise = (x: typeof first) => {
    const combined = x.action.quote.replace('。', '，' + quote + '。');
    return {
      ...x,
      m: { ...x.m, text: x.m.text.replace(x.action.quote, combined) },
      action: { ...x.action, quote },
      facts: [{ ...x.facts[0], quote: combined }, x.facts[1]],
      ends: [{ ...x.ends[0], quote: combined }, x.ends[1]],
    };
  };
  const xs = [revise(first), revise(second)];
  expect(recognize(xs[0])).toHaveLength(1);
  expect(exercise(xs)).toEqual([]);
});

function ongoing(x = activity()) {
  const next = x.m.text.split('\n\n')[2];
  const f = {
    ...x.facts[0],
    id: x.m.id + '-extra',
    predicate: '复核',
    object: '验收单',
    quote: next,
    turns: [3],
  };
  return {
    ...x,
    action: { ...x.action, quote: '未发布的决定' },
    facts: [...x.facts, f],
    ends: [...x.ends, { ...x.ends[0], ...f }],
  };
}
it('allows a recurring unambiguous subject to join a directly named series but never to start one on its own', () => {
  const x = ongoing(activity(b));
  expect(recognize(x).length).toBeGreaterThan(0);
  expect(exercise([ongoing(), x])).toEqual([]);
  expect(exercise([activity(), x])).toEqual([]);
  const titled = activity();
  titled.r.title = titled.m.title = name + '展板讨论';
  expect(exercise([titled, x])).toMatchObject([{ kind: 'client', name, meetings: ['1', '2'] }]);
  expect(exercise([titled, x], { ...p, families: new Map([['1', '2']]) })).toEqual([]);
});
it('three versions of the same assertion, a competing institution or a second identity cannot support a continuation', () => {
  const x = ongoing();
  expect(
    recognize({ ...x, facts: x.facts.map((f) => ({ ...f, object: '同一事项', predicate: '确认' })) }),
  ).toEqual([]);
  const f = { ...x.facts[0], subject: '白鹭', id: 'second' };
  expect(
    recognize({
      ...x,
      facts: [...x.facts, f],
      ends: [...x.ends, { ...x.ends[0], ...f, entity: 'alt', name: f.subject }],
    }),
  ).toEqual([]);
});

it('can take the direct quote from the continuation and the title from an independent earlier meeting', () => {
  const named = example('1', '器材', false);
  const recurring = ongoing(activity(example('2', '送货', true)));
  const idx = index([named]);
  idx.set('2', { projects: [], clients: [], series: recognize(recurring) });
  expect(deliveryGrowth([named.m, recurring.m], [], idx, p, [], new Map())).toMatchObject([
    { kind: 'client', meetings: ['1', '2'] },
  ]);
});
it('requires two separate headings for an indirect continuation when the institution is only in surrounding speech', () => {
  const heading = example('1', '巡检', false);
  const other = example('2', '送货', false);
  const x = ongoing(activity(example('3', '图纸', false)));
  for (const f of [...x.facts, ...x.ends]) f.quote = f.quote.replace(name, '');
  expect(recognize(x).filter((f) => f.direct)).toEqual([]);
  const test = (prefix: string, policy = p) => {
    const first = { ...heading, m: { ...heading.m, text: prefix + heading.m.text } };
    const idx = index([first, other]);
    idx.set('3', { projects: [], clients: [], series: recognize(x) });
    const meetings = [first.m, other.m, x.m];
    return deliveryGrowth(meetings, [], idx, policy, [], new Map());
  };
  expect(test(name + '在场。')).toMatchObject([{ kind: 'client', meetings: ['1', '2', '3'] }]);
  expect(test(name + '在场。', { ...p, families: new Map([['1', '2']]) })).toEqual([]);
  expect(test(name + '在场。', { ...p, cutoff: '23' })).toEqual([]);
  expect(test('例如' + name + '的排版。')).toEqual([]);
  expect(test('')).toEqual([]);
});
it('does not attribute an action across a clause boundary inside an unpunctuated turn', () => {
  const x = activity(),
    quote = '我们决定暂停食堂供餐';
  const claim = x.action.quote.slice(0, -1);
  x.m.text = x.m.text.replace(x.action.quote, claim + '，同时' + quote + '。');
  x.facts[0].quote = claim;
  x.ends[0].quote = claim;
  x.action.quote = quote;
  expect(recognize(x)).toEqual([]);
});

it('recognizes the original decision through a later refresh without inheriting edited responsibility', async () => {
  const { snapshotActions } = await import('../../../src/modules/meeting-notes/runs/staged/actionVersion.js');
  const c = activity(),
    statement = '制作尺寸清单';
  const sk = {
    decisions: [
      { localId: 'D1', title: statement, quote: c.action.quote, anchorTurns: c.action.turns, proposer: null },
    ],
    commitments: [],
  } as unknown as Parameters<typeof snapshotActions>[1];
  const actionVersions = snapshotActions(c.r, sk, { D1: { type: 'mn.decision', id: c.m.id } });
  const r = { ...c.r, actionVersions };
  const action = { ...c.action, statement, changed: '14' };
  expect(recognize({ ...c, r, action }).length).toBeGreaterThan(0);
  const edited = { ...action, actor: 'someone' };
  expect(recognize({ ...c, r, action: edited })).toEqual([]);
});

it('follows the original visible turn after a hidden paragraph without relocating an old reference', () => {
  const x = example('9', '灯具', true);
  x.m.text = '<!--内部索引-->\n\n' + x.m.text;
  expect(series(x)).toEqual([]);
  x.e.turns = x.f.turns = [2];
  expect(series(x)).toHaveLength(1);
  x.m.text = '<!--\n\n' + x.f.quote + '\n\n-->\n\n' + x.m.text;
  expect(series(x)).toEqual([]);
});
