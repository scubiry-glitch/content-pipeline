import { expect, it } from 'vitest';
import { organizationSeries } from '../../../src/modules/meeting-notes/scope/organizationSeries.js';
import {
  deliveryGrowth,
  type DeliveryPolicy,
} from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';

const name = '青帆';
function doc(id: string, direct: boolean, title = false) {
  const subject = direct ? name : '对方';
  const item = id === '1' ? '灯箱' : '展板';
  const quote = subject + '确认了' + item + '的规格。';
  const task = '联系' + name + '核对' + item + '图纸';
  const next = '明天再核对' + item + '图纸。';
  const text = [quote, next, name + '要求周四交货。', name + '将验收' + item + '。'].join('\n\n');
  const m = { id, names: [], date: null, title: '例会', text, ingestedAt: id + '0' };
  const r = {
    workspace: 'w',
    meeting: id,
    at: id + '4',
    runId: 'r' + id,
    title: title ? name + '交付' : '例会',
    assigned: true,
  };
  const fact = {
    workspaceId: 'w',
    meetingId: id,
    runId: r.runId,
    id: 'f' + id,
    subject: name,
    predicate: '确认',
    object: item,
    turns: [1],
    quote,
    createdAt: id + '2',
  };
  const facts = [fact, { ...fact, id: 'g' + id, predicate: '复核', object: '图纸', turns: [2], quote: next }];
  const ends = facts.map((f) => ({
    ...f,
    entity: 'e',
    name,
    entityType: 'company' as const,
    side: 'subject' as const,
  }));
  const action = {
    workspace: 'w',
    meeting: id,
    key: 'mn.commitment:' + id,
    quote: next,
    turns: [2],
    created: id + '1',
    changed: id + '3',
    task,
    publishedRun: r.runId,
  };
  return { m, r, facts, ends, actions: [action] };
}
const policy: DeliveryPolicy = {
  workspace: 'w',
  deny: new Set(),
  manualProjects: new Map(),
  reservations: [],
  families: new Map(),
};
function input() {
  const a = doc('1', true),
    b = doc('2', false);
  a.actions = [];
  a.facts.pop();
  a.ends.pop();
  return [a, b];
}
function index(xs = input()) {
  return new Map(
    xs.map((x) => [
      x.m.id,
      {
        projects: [],
        clients: [],
        series: organizationSeries('w', [x.m], [x.r], x.facts, x.ends, x.actions),
      },
    ]),
  );
}
function run(xs = input(), p = policy, scopes: Parameters<typeof deliveryGrowth>[1] = []) {
  return deliveryGrowth(
    xs.map((x) => x.m),
    scopes,
    index(xs),
    p,
    [],
    new Map(),
  );
}
it('combines a quoted company and a corroborated task without inferring any delivery direction or project', () => {
  expect(run()).toMatchObject([{ kind: 'client', name, ownerEntity: 'e', meetings: ['1', '2'] }]);
  expect(run(input().reverse())).toEqual(run());
  const xs = input();
  xs[1].actions = [];
  xs[1].r.title = name + '验收';
  xs[1].facts.pop();
  xs[1].ends.pop();
  expect(run(xs)).toEqual(run());
});
it('admits an action independently anchored in a different turn from a named fact', () => {
  const xs = input();
  const b = doc('2', true);
  b.facts.pop();
  b.ends.pop();
  expect(run([xs[0], b])).toMatchObject([{ kind: 'client', name, meetings: ['1', '2'] }]);
});
it.each([
  'stale',
  'withdrawn',
  'later',
  'unpublished',
  'missing',
  'sameClaim',
  'conflicting',
  'object',
  'example',
  'branch',
  'copied',
  'noSpeech',
  'sameEntityDifferentName',
] as const)('rejects %s company evidence', (mode) => {
  const xs = input(),
    [a, b] = xs;
  if (mode === 'stale') b.actions[0].publishedRun = 'another';
  if (mode === 'withdrawn') b.actions = [];
  if (mode === 'later') b.actions[0].changed = '25';
  if (mode === 'unpublished') b.r.assigned = false;
  if (mode === 'missing') b.actions[0].quote = '其他发言';
  if (mode === 'sameClaim') {
    b.facts.pop();
    b.ends.pop();
  }
  if (mode === 'conflicting') b.ends.push({ ...b.ends[0], entity: 'x' });
  if (mode === 'object') for (const e of b.ends) Object.assign(e, { side: 'object' });
  if (mode === 'example') b.actions[0].task = '例如' + b.actions[0].task;
  if (mode === 'branch') b.ends.push({ ...b.ends[0], entity: 'child', name: name + '分部' });
  if (mode === 'copied') b.m.text = a.m.text;
  if (mode === 'noSpeech') xs[0] = doc('1', false, true);
  if (mode === 'sameEntityDifferentName') b.ends.push({ ...b.ends[0], name: '其他公司' });
  expect(run(xs)).toEqual([]);
});
it('rejects a commitment from an unrelated statement even when it is in the same turn', () => {
  const xs = input(),
    b = xs[1];
  b.m.text = b.m.text.replace(b.actions[0].quote, b.actions[0].quote + '另外核对其他会场的灯箱图纸。');
  b.actions[0].quote = '另外核对其他会场的灯箱图纸。';
  expect(run(xs)).toEqual([]);
});
it('rejects a task with the company name but no identifiable work in its cited words', () => {
  const [a] = input(),
    b = doc('2', true);
  b.actions[0].task = name + '负责布置展厅';
  expect(run([a, b])).toEqual([]);
});
it('does not let a comparison supply independent evidence', () => {
  const xs = input(),
    b = xs[1];
  b.actions[0].task = '竞品对比' + name + '的展板图纸';
  expect(run(xs)).toEqual([]);
  const pair = input();
  pair[1].r.title = '与' + name + '竞品对比';
  pair[1].actions = [];
  expect(run(pair)).toEqual([]);
});
it('does not infer a party from two quotations alone, two titles alone or a copied family', () => {
  const xs = input();
  const other = doc('2', true);
  other.actions = [];
  expect(run([xs[0], other])).toEqual([]);
  expect(run([doc('1', false, true), doc('2', false, true)])).toEqual([]);
  expect(run(xs, { ...policy, families: new Map([['1', '2']]) })).toEqual([]);
});
it('withholds ambiguous parent names and requires a stable exact identity on replay', () => {
  const scope = {
    id: 's',
    name,
    kind: 'client' as const,
    status: 'active',
    deliveryOrigin: true,
    ownerEntity: 'e',
  };
  const child = { ...scope, id: 'c', name: name + '分公司', ownerEntity: 'other' };
  expect(run(input(), policy, [scope])).toMatchObject([{ id: 's', meetings: ['1', '2'] }]);
  expect(run(input(), policy, [scope, child])).toEqual([]);
  expect(run(input(), policy, [{ ...scope, ownerEntity: 'else' }])).toEqual([]);
  expect(run(input(), { ...policy, deny: new Set(['1:s']) }, [scope])).toEqual([]);
  expect(run(input(), { ...policy, reservations: [{ name, owner: null }] })).toEqual([]);
  expect(run(input(), { ...policy, reservations: [{ name: child.name, owner: child.id }] })).toEqual([]);
});
it('does not treat the short name of an unlinked directory or a parent as a specific company', () => {
  const parent = { id: 'p', name, status: 'active', kind: 'client' as const };
  const branch = { ...parent, id: 'branch', name: '蓝岛分部', parentId: parent.id };
  expect(run(input(), policy, [parent])).toEqual([]);
  expect(run(input(), policy, [{ ...parent, entityId: 'e' }, branch])).toEqual([]);
});
it('discovers only on arrival of the second original and withholds a late first result', () => {
  const xs = input(),
    delivery = index(xs);
  const replay = (late = false) => {
    if (late) delivery.get('1')!.series.forEach((s) => (s.at = '25'));
    const coverage = { first: new Set<string>(), back: new Set<string>() };
    arrivalCatalog(
      'w',
      xs.map((x) => x.m),
      [],
      [],
      new Map(),
      new Set(),
      [],
      () => false,
      coverage,
      undefined,
      {
        finished: new Map([
          ['1', late ? '25' : '14'],
          ['2', '24'],
        ]),
        namesAt: new Map(),
        agendas: [],
        deliveryPolicy: policy,
        firstDelivery: delivery,
        backDelivery: delivery,
      },
    );
    return [[...coverage.first], [...coverage.back]];
  };
  expect(replay()).toEqual([['2'], ['1', '2']]);
  expect(replay(true)).toEqual([[], ['1', '2']]);
});
