import { registeredDecisions } from '../../../src/modules/meeting-notes/scope/registeredDecisions.js';
import type { StageEndpoint } from '../../../src/modules/content-library/index.js';
import { expect, it } from 'vitest';
import { companyEvidence } from '../../../src/modules/meeting-notes/scope/companyEvidence.js';
import type { DeliveryIndex } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import {
  deliveryGrowth,
  type DeliveryPolicy,
} from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';

const name = '星港制造';
const entry = { id: 'co', kind: 'client' as const, name, status: 'active', createdAt: '01' };
const policy: DeliveryPolicy = {
  workspace: 'w',
  families: new Map(),
  deny: new Set(),
  reservations: [],
  manualProjects: new Map(),
};
function fixture() {
  const quote = name + '确认要更换传送带。';
  const first = {
    id: 'a',
    ingestedAt: '10',
    names: [],
    title: '运营会议',
    date: null,
    text: quote + '\n\n' + name + '已核对维修预算。',
  };
  const second = {
    ...first,
    id: 'b',
    ingestedAt: '20',
    title: '整理后的会议',
    text: name + '安排进场时间。\n\n' + name + '负责现场调试。',
  };
  const docs = [first, second];
  const runs = docs.map((d, i) => ({
    workspace: 'w',
    meeting: d.id,
    runId: 'run-' + d.id,
    at: i ? '25' : '15',
    title: i ? name + '沟通会' : '例会',
  }));
  const fact = {
    workspaceId: 'w',
    meetingId: 'a',
    id: 'f',
    createdAt: '13',
    runId: 'run-a',
    subject: name,
    predicate: '确认',
    object: '传送带',
    quote,
    turns: [1],
  };
  const end = { ...fact, entity: 'org', entityType: 'company' as const, name, side: 'subject' as const };
  const facts = [fact],
    ends: StageEndpoint[] = [end];
  function index() {
    const result: DeliveryIndex = new Map();
    for (const item of companyEvidence('w', docs, runs, facts, ends)) {
      const row = result.get(item.meeting) ?? { clients: [], projects: [], company: [] };
      (row.company ??= []).push(item);
      result.set(item.meeting, row);
    }
    return result;
  }
  const grow = (p = policy, scopes: Parameters<typeof deliveryGrowth>[1] = [entry]) =>
    deliveryGrowth(docs, scopes, index(), p, [], new Map());
  return { first, second, docs, runs, fact, end, facts, ends, index, grow };
}
it('uses the named original heading and an independent typed source for a known company only on the focused meeting', () => {
  const x = fixture();
  expect(x.grow()).toMatchObject([{ id: 'co', kind: 'client', meetings: ['b'] }]);
  expect(x.grow(policy, [])).toEqual([]);
  x.docs.reverse();
  expect(x.grow()[0].meetings).toEqual(['b']);
});
it('requires independent focus in the source as well to form a new company and recomputes on withdrawal', () => {
  const x = fixture();
  x.runs[0].title = name + '维修';
  const group = x.grow(policy, []);
  expect(group).toMatchObject([
    { name, kind: 'client', ownerEntity: 'org', deliveryOrigin: true, meetings: ['a', 'b'] },
  ]);
  const catalog = [{ ...entry, deliveryOrigin: true, ownerEntity: 'org' }];
  expect(x.grow(policy, catalog)[0].meetings).toEqual(['a', 'b']);
  x.facts.length = 0;
  expect(x.grow(policy, catalog)).toEqual([]);
});
it.each([
  'foreign',
  'run',
  'late',
  'otherTurn',
  'changed',
  'example',
  'withdrawn',
  'title',
  'copy',
  'oneLine',
  'sameStatement',
  'hidden',
  'copiedTitle',
  'sameSpeech',
  'ambiguous',
  'branch',
  'opposite',
  'competing',
  'short',
] as const)('rejects %s evidence', (mode) => {
  const x = fixture();
  if (mode === 'foreign') x.end.workspaceId = 'outside';
  if (mode === 'run') x.fact.runId = 'other';
  if (mode === 'late') x.fact.createdAt = '16';
  if (mode === 'otherTurn') x.fact.turns = [2];
  if (mode === 'changed') x.first.text = x.first.text.replace('传送带', '齿轮');
  if (mode === 'example') x.runs[1].title = '例如' + name;
  if (mode === 'withdrawn') x.second.text += '\n\n' + name + '不再合作。';
  if (mode === 'title') x.runs[1].title = '';
  if (mode === 'copy') x.second.text = x.first.text;
  if (mode === 'oneLine') x.second.text = x.second.text.split('\n')[0];
  if (mode === 'sameStatement')
    x.second.text = [x.second.text.split('\n')[0], x.second.text.split('\n')[0]].join('\n\n');
  if (mode === 'hidden') x.second.text = '<!--' + x.second.text + '-->';
  if (mode === 'copiedTitle') x.second.text = x.runs[1].title + '纪要。\n\n' + x.runs[1].title + '安排。';
  if (mode === 'sameSpeech') x.second.text = x.first.text + '\n\n无关发言。';
  if (mode === 'ambiguous') x.ends.push({ ...x.end, entity: 'other' });
  if (mode === 'opposite') x.ends[0] = { ...x.end, side: 'object' };
  if (mode === 'competing') {
    x.ends.push({ ...x.end, meetingId: 'b', id: 'x', entity: 'other' });
    x.facts.push({ ...x.fact, meetingId: 'b', id: 'x', runId: 'run-b', createdAt: '23' });
  }
  if (mode === 'short') x.runs[1].title = '星港';
  const scopes =
    mode === 'branch' ? [entry, { ...entry, id: 'branch', name: name + '南区', parentId: 'co' }] : [entry];
  expect(x.grow(policy, scopes)).toEqual([]);
});
it('allows a repeated operational detail only if each side still names distinct work', () => {
  const x = fixture();
  x.second.text = x.first.text.split('\n\n')[1] + '\n\n' + name + '今天验收调试。';
  expect(x.grow()[0]?.meetings).toEqual(['b']);
  x.second.text = x.first.text;
  expect(x.grow()).toEqual([]);
});
it('keeps speech when the original title is exactly the company name', () => {
  const x = fixture();
  x.runs[1].title = name;
  expect(x.grow()[0]?.meetings).toEqual(['b']);
});
it('masks a longer roster entry only at the point where it occurs', () => {
  const x = fixture();
  const person = name + '赵经理';
  const p = { ...policy, reservations: [{ name: person, owner: null, person: true }] };
  expect(x.grow(p)[0]?.meetings).toEqual(['b']);
  expect(x.grow({ ...policy, reservations: [{ name: person, owner: null }] })).toEqual([]);
  x.second.text += '\n\n' + person + '发言了。';
  expect(x.grow(p)[0]?.meetings).toEqual(['b']);
  x.runs[1].title = person + '沟通会';
  expect(x.grow(p)).toEqual([]);
  x.runs[1].title = name + '派工会';
  x.second.text = x.second.text.replace(name, person);
  expect(x.grow(p)).toEqual([]);
});
it('rejects a typed company quoted only inside a person label even if the body has other independent company mentions', () => {
  const x = fixture();
  const person = '负责人王某' + name;
  x.fact.quote = x.end.quote = person + '确认要更换传送带。';
  x.first.text = x.fact.quote + '\n\n' + name + '要求工程到场。\n\n' + name + '提供设备资料。';
  const p = { ...policy, reservations: [{ name: person, owner: null, person: true }] };
  expect(x.grow(p)).toEqual([]);
});
it('extends a pending same-name group only through a shared witness without pinning its identity', () => {
  const x = fixture();
  x.runs[0].title = name + '维修';
  const classify = (meetings: string[]) =>
    deliveryGrowth(
      x.docs,
      [],
      x.index(),
      policy,
      [{ name, kind: 'client', id: undefined, meetings }],
      new Map(),
    );
  const matched = classify(['a', 'other']);
  expect(matched).toEqual([{ name, kind: 'client', id: undefined, meetings: ['a', 'b', 'other'] }]);
  expect(classify(['else', 'other'])).toEqual([
    { name, kind: 'client', id: undefined, meetings: ['else', 'other'] },
  ]);
  expect(classify(['a', 'other'])).toEqual(matched);
});
it('allows two independent titled meetings to qualify against one original company source, without propagating inferred labels', () => {
  const x = fixture();
  x.runs[0].title = name + '抢修';
  const extra = {
    ...x.second,
    id: 'c',
    text: name + '负责厂区验收。\n\n' + name + '下周安排检修。',
    ingestedAt: '30',
  };
  x.docs.push(extra);
  x.runs.push({ ...x.runs[1], meeting: 'c', runId: 'run-c', title: name + '验收会', at: '35' });
  const grow = (families = policy.families) =>
    deliveryGrowth(
      x.docs,
      [],
      x.index(),
      { ...policy, families },
      [{ name, kind: 'client', id: undefined, meetings: ['b', 'old'] }],
      new Map(),
    )[0].meetings;
  expect(grow()).toEqual(['a', 'b', 'c', 'old']);
  expect(grow(new Map([['c', 'b']]))).not.toContain('c');
  extra.text = x.first.text + '\n\n临时发言。';
  expect(grow()).not.toContain('c');
  x.facts.length = 0;
  expect(grow()).toEqual(['b', 'old']);
});
it('vetoes overlapping names, mixed types, person reservations and a denial on either source', () => {
  const x = fixture();
  expect(x.grow({ ...policy, families: new Map([['a', 'b']]) })).toEqual([]);
  for (const id of ['a', 'b']) expect(x.grow({ ...policy, deny: new Set([id + ':co']) })).toEqual([]);
  expect(x.grow({ ...policy, reservations: [{ name, owner: null }] })).toEqual([]);
  expect(x.grow(policy, [entry, { ...entry, id: 'z', kind: 'project' }])).toEqual([]);
  expect(x.grow(policy, [entry, { ...entry, id: 'z', name: name + '分部' }])).toEqual([]);
  expect(x.grow(policy, [{ ...entry, entityId: 'other' }])).toEqual([]);
});
it('replay ignores a future source even when the full index knows the name', () => {
  const x = fixture();
  function replay() {
    const proposals = { first: [], back: [] };
    const index = x.index();
    arrivalCatalog(
      'w',
      x.docs,
      [entry],
      [],
      new Map(),
      new Set(),
      [],
      () => false,
      { first: new Set(), back: new Set() },
      proposals,
      {
        finished: new Map(x.runs.map((r) => [r.meeting, r.at])),
        namesAt: new Map(),
        agendas: [],
        deliveryPolicy: policy,
        firstDelivery: index,
        backDelivery: index,
      },
    );
    return proposals;
  }
  expect(replay().first).toEqual([{ meeting: 'b', scope: 'co' }]);
  x.runs[0].at = '30';
  expect(replay().first).toEqual([]);
  expect(replay().back).toEqual([{ meeting: 'b', scope: 'co' }]);
});

function titledPair() {
  const { docs, runs } = fixture();
  const org = { workspace: 'w', id: 'registry', name, created: '01' };
  const actions = docs.map((m, i) => {
    const work = i ? '运输入场' : '设备采购';
    runs[i].title = name + work;
    const quote = name + '已批准' + work;
    m.text = quote + '。\n\n' + name + (i ? '安排车辆停放位置。' : '负责核对采购预算。');
    return {
      workspace: 'w',
      meeting: m.id,
      key: 'mn.decision:' + i,
      quote,
      statement: (i ? '' : name) + '确认' + work,
      turns: [1],
      created: i ? '23' : '13',
      changed: i ? '23' : '13',
    };
  });
  const directory = [org];
  const index = () => {
    const result: DeliveryIndex = new Map();
    for (const witness of registeredDecisions('w', docs, runs, directory, actions)) {
      result.set(witness.meeting, { projects: [], clients: [], registered: witness });
    }
    return result;
  };
  const grow = (p = policy, scopes: Parameters<typeof deliveryGrowth>[1] = []) =>
    deliveryGrowth(docs, scopes, index(), p, [], new Map());
  return { docs, runs, actions, org, directory, index, grow };
}

it('discovers a related party from separately titled decisions and rechecks both sources on replay', () => {
  const x = titledPair();
  expect(x.grow()).toEqual([
    { name, kind: 'client', id: undefined, deliveryOrigin: true, meetings: ['a', 'b'] },
  ]);
  const created = { ...entry, deliveryOrigin: true };
  expect(x.grow(policy, [created])).toMatchObject([{ id: 'co', meetings: ['a', 'b'] }]);
  expect(x.grow({ ...policy, deny: new Set(['a:co']) }, [created])).toEqual([]);
  expect(x.grow({ ...policy, cutoff: '24' })).toEqual([]);
  expect(x.grow({ ...policy, families: new Map([['a', 'b']]) })).toEqual([]);
  expect(x.grow({ ...policy, reservations: [{ name, owner: 'else', alias: true }] })).toEqual([]);
  expect(x.grow(policy, [created, { ...entry, id: 'child', name: '分组', parentId: 'co' }])).toEqual([]);
  const checkClock = () => {
    const proposals = { first: [], back: [] };
    const index = x.index();
    arrivalCatalog(
      'w',
      x.docs,
      [],
      [],
      new Map(),
      new Set(),
      [],
      () => false,
      { first: new Set(), back: new Set() },
      proposals,
      {
        finished: new Map(x.runs.map((r) => [r.meeting, r.at])),
        namesAt: new Map(),
        agendas: [],
        deliveryPolicy: policy,
        firstDelivery: index,
        backDelivery: index,
      },
    );
    return proposals;
  };
  expect(checkClock().first).toEqual([{ meeting: 'b', kind: 'client', name }]);
  x.runs[0].at = '30';
  expect(checkClock().first).toEqual([]);
  expect(checkClock().back).toHaveLength(2);
  x.actions.pop();
  expect(x.grow(policy, [created])).toEqual([]);
});

it('keeps a registry entry, an original heading, two independent utterances and a live decision mandatory', () => {
  for (const change of [
    (x: ReturnType<typeof titledPair>) => (x.org.workspace = 'else'),
    (x) => (x.org.created = '10'),
    (x) => x.directory.push({ ...x.org, id: 'duplicate' }),
    (x) => (x.runs[0].title = '普通会议'),
    (x) => (x.actions[0].statement = '批准设备采购'),
    (x) => (x.actions[1].changed = '26'),
    (x) => (x.actions[0].turns = [2]),
    (x) => (x.docs[0].text = x.actions[0].quote),
    (x) => (x.docs[1].text += '\n\n' + name + '不再参与合作。'),
    (x) => (x.docs[0].text = '<!--' + x.docs[0].text + '-->'),
    (x) => (x.actions[0].workspace = 'other'),
    (x) => (x.actions[1].statement = '安排下次会议'),
    (x) => (x.actions[1].key = 'mn.commitment:1'),
    (x) => {
      x.directory.push({ ...x.org, id: 'other', name: '星云剧社' });
      x.actions[1].statement = '星云剧社确认运输入场';
    },
    (x) => {
      x.actions[1].quote = x.actions[0].quote;
      x.actions[1].statement = '参加设备采购';
      x.docs[1].text = x.actions[1].quote + '。\n\n' + name + '安排车辆停放。';
    },
  ] as ((x: ReturnType<typeof titledPair>) => unknown)[]) {
    const x = titledPair();
    change(x);
    expect(x.grow(), String(change)).toEqual([]);
  }
});
