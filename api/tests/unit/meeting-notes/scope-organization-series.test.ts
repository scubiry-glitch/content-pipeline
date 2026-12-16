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
