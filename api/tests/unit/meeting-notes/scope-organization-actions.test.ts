import { it, expect } from 'vitest';
import {
  organizationActions,
  type ActionSource,
} from '../../../src/modules/meeting-notes/scope/organizationActions.js';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import type { DeliveryIndex } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import type { DeliveryPolicy } from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import type { StageRelation, StageEndpoint } from '../../../src/modules/content-library/index.js';
const workspace = 'w',
  name = '山鹭工坊',
  entity = 'e';
const policy: DeliveryPolicy = {
  workspace,
  families: new Map(),
  deny: new Set(),
  reservations: [],
  manualProjects: new Map(),
};
function example(id: string, item: string) {
  const quote = name + '周五负责交付' + item + '。',
    text = '讨论制作安排。\n\n' + quote;
  const m = { id, title: '周会', text, names: [], date: null, ingestedAt: id + '0' };
  const source: ActionSource = {
    meeting: id,
    workspace,
    runId: 'run' + id,
    at: id + '3',
    when: id + '0',
    text,
    key: 'c' + id,
    owner: name,
    task: name + '制作' + item,
    quote,
    turns: [2],
    created: id + '1',
    changed: id + '2',
  };
  const fact: StageRelation = {
    id: 'f' + id,
    workspaceId: workspace,
    meetingId: id,
    runId: source.runId,
    createdAt: id + '1',
    subject: name,
    predicate: '负责',
    object: item,
    quote,
    turns: [2],
  };
  const end: StageEndpoint = { ...fact, entity, name, side: 'subject', entityType: 'organization' };
  return { m, source, fact, end };
}
const a = example('1', '展板'),
  b = example('2', '灯箱');
const read = (x = a) => organizationActions(workspace, [x.source], [x.fact], [x.end]);
const existing = { name, id: 's', kind: 'client' as const, status: 'active' };
function tags(
  xs = [a, b],
  p = policy,
  catalog: (typeof existing & { deliveryOrigin?: boolean; ownerEntity?: string; entityId?: string })[] = [],
) {
  const index: DeliveryIndex = new Map(
    xs.map((x) => [x.m.id, { projects: [], clients: [], owners: read(x) }]),
  );
  return planTags(
    xs.map((x) => x.m),
    [],
    catalog,
    [],
    new Map(),
    undefined,
    index,
    p,
  );
}
it('uses distinct organizational commitments to form one client with the two meetings and no project', () => {
  expect(read()).toMatchObject([{ name, entity, meeting: '1', key: 'c1' }]);
  expect(tags([a])).toEqual([]);
  expect(tags()).toEqual([
    expect.objectContaining({
      kind: 'client',
      name,
      meetings: ['1', '2'],
      deliveryOrigin: true,
      ownerEntity: entity,
    }),
  ]);
  expect(tags([b, a])).toEqual(tags());
});
it('never upgrades an institution mentioned in unrelated speech, a summary or an object into the owner', () => {
  for (const changes of [
    { owner: '陌生工坊' },
    { quote: '未提到的工作' },
    { turns: [1] },
    { turns: [] },
    { task: '周末的活动安排' },
    { text: '<!--' + a.m.text + '-->' },
    { text: '工作调整\n\n山鹭工坊不参与。' + a.source.quote },
  ]) {
    expect(read({ ...a, source: { ...a.source, ...changes } })).toEqual([]);
  }
  expect(read({ ...a, end: { ...a.end, side: 'object' } })).toEqual([]);
  expect(read({ ...a, end: { ...a.end, entityType: 'project' } })).toEqual([]);
});
it('checks both time windows, original turns, workspace and exact fact identity', () => {
  for (const patch of [
    { workspace: 'x' },
    { meeting: 'x' },
    { created: '09' },
    { changed: '14' },
    { runId: 'r2' },
    { at: '' },
  ])
    expect(read({ ...a, source: { ...a.source, ...patch } })).toEqual([]);
  for (const patch of [
    { runId: 'other' },
    { workspaceId: 'x' },
    { meetingId: 'x' },
    { id: 'z' },
    { createdAt: '15' },
    { turns: [1] },
    { quote: '旧版' },
  ])
    expect(read({ ...a, fact: { ...a.fact, ...patch } })).toEqual([]);
  for (const patch of [
    { name: '同名' },
    { workspaceId: 'x' },
    { meetingId: 'x' },
    { entity: '' },
    { id: 'f2' },
  ])
    expect(read({ ...a, end: { ...a.end, ...patch } })).toEqual([]);
});
it('keeps one vote per family and rejects duplicate commitments and same-name conflicting identities', () => {
  expect(tags([a, b], { ...policy, families: new Map([['2', '1']]) })).toEqual([]);
  expect(tags([a, example('2', '展板')])).toEqual([]);
  const c = example('3', '模型');
  c.end.entity = 'other';
  expect(tags([a, b, c])).toEqual([]);
  expect(tags([a, b], policy, [{ ...existing, deliveryOrigin: true, ownerEntity: 'other' }])).toEqual([]);
});
it('respects personal names, competing reservations, exclusions, archived groups and chronology', () => {
  expect(tags([a, b], { ...policy, reservations: [{ name, owner: null }] })).toEqual([]);
  expect(tags([a, b], { ...policy, reservations: [{ name, owner: 'x' }] }, [existing])).toEqual([]);
  expect(tags([a, b], { ...policy, cutoff: '22' })).toEqual([]);
  expect(tags([a, b], policy, [{ ...existing, status: 'archived' }])).toEqual([]);
  expect(
    tags([a, b], { ...policy, deny: new Set(['2:s']) }, [
      { ...existing, deliveryOrigin: true, ownerEntity: entity },
    ]),
  ).toEqual([]);
  expect(tags([a], policy, [{ ...existing, deliveryOrigin: true, ownerEntity: entity }])).toEqual([]);
});
it('rejects competing assignments on a single source claim even when one has more witnesses', () => {
  const f = { ...a.fact, id: 'g' };
  expect(
    organizationActions(workspace, [a.source], [a.fact, f], [a.end, { ...a.end, id: 'g', entity: 'other' }]),
  ).toEqual([]);
});

import { arrivalCatalog, replayDeliveryPolicy } from '../../../scripts/knowledge/meeting-arrival.js';
it('isolates legacy read-only replay from runtime policy and retains known denials and locks', async () => {
  const statements: string[] = [];
  const query = async (sql: string) => {
    statements.push(sql);
    return { rows: [{ name, owner: null }] };
  };
  const p = await replayDeliveryPolicy({ query }, workspace, false, new Set(['1:x']), new Map([['2', '1']]), [
    { meetingId: '1', kind: 'project', scopeId: 'p' },
  ]);
  expect(p.reservations).toEqual([{ name, owner: null }]);
  expect(p.deny.has('1:x')).toBe(true);
  expect(p.manualProjects.get('1')).toBe('p');
  expect(p.families.get('2')).toBe('1');
  expect(statements.join(' ')).not.toContain('mn_scope_tag_events');
});
it('counts the second original commitment on arrival and both on backfill, never borrowing a late action', () => {
  const run = (late = false) => {
    const coverage = { first: new Set<string>(), back: new Set<string>() };
    const index: DeliveryIndex = new Map(
      [a, b].map((x) => [x.m.id, { projects: [], clients: [], owners: read(x) }]),
    );
    if (late) index.get('1')!.owners![0].at = '24';
    arrivalCatalog(
      workspace,
      [a.m, b.m],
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
          ['1', '13'],
          ['2', '23'],
        ]),
        namesAt: new Map(),
        agendas: [],
        deliveryPolicy: policy,
        firstDelivery: index,
        backDelivery: index,
      },
    );
    return coverage;
  };
  expect([...run().first]).toEqual(['2']);
  expect([...run().back]).toEqual(['1', '2']);
  expect(run(true).first.size).toBe(0);
});
it('does not move an owner from an adjacent statement or a comment to an action', () => {
  const quote = '周五负责交付展板。';
  for (const text of [
    '工作调整\n\n山鹭工坊负责收货。' + quote,
    '<!--旧版\n\n已撤销-->\n\n山鹭工坊' + quote,
  ]) {
    expect(
      read({
        ...a,
        source: { ...a.source, text, quote },
        fact: { ...a.fact, quote },
        end: { ...a.end, quote },
      }),
    ).toEqual([]);
  }
});
it('rejects existing entity mismatches and a second name for a pinned entity', () => {
  expect(tags([a, b], policy, [{ ...existing, entityId: 'other' }])).toEqual([]);
  for (const patch of [{ entityId: entity }, { ownerEntity: entity }])
    expect(tags([a, b], policy, [{ ...existing, name: '前身机构', ...patch }])).toEqual([]);
  const c = JSON.parse(JSON.stringify(example('3', '模型')).replaceAll(name, '前身机构'));
  expect(tags([a, b, c])).toEqual([]);
  expect(tags([a, b], policy, [{ ...existing, entityId: entity }])).toHaveLength(1);
});

it('keeps a published institutional responsibility across a progress refresh only with a matching version', async () => {
  const { snapshotActions } = await import('../../../src/modules/meeting-notes/runs/staged/actionVersion.js');
  const c = { ...a.source, key: 'mn.commitment:job', changed: '14' };
  const sk = {
    decisions: [],
    commitments: [
      {
        localId: 'C1',
        owner: { name: c.owner, personId: null },
        text: c.task,
        quote: c.quote,
        anchorTurns: c.turns,
      },
    ],
  } as unknown as Parameters<typeof snapshotActions>[1];
  const actionVersions = snapshotActions(c, sk, { C1: { id: 'job', type: 'mn.commitment' } });
  const source = { ...c, actionVersions };
  expect(read({ ...a, source })).toHaveLength(1);
  expect(read({ ...a, source: { ...source, task: source.task + '新批次' } })).toEqual([]);
});

it('uses a separated owner field only when the same utterance explicitly assigns the fact object', () => {
  const split = (x: typeof a) => ({
    ...x,
    source: { ...x.source, task: '交付' + x.fact.object },
    fact: { ...x.fact, subjectEntityId: entity },
  });
  const one = split(a),
    two = split(b);
  expect(tags([one, two])).toMatchObject([{ kind: 'client', ownerEntity: entity, meetings: ['1', '2'] }]);
  for (const patch of [
    { task: '交付颜料' },
    { task: '展板' },
    { task: '取消交付展板' },
    { text: one.m.text + '\n\n山鹭工坊退出合作。' },
  ])
    expect(read({ ...one, source: { ...one.source, ...patch } })).toEqual([]);
  for (const patch of [
    { subjectEntityId: 'other' },
    { subjectEntityId: null },
    { predicate: '协商' },
    { object: '旧版' },
  ])
    expect(read({ ...one, fact: { ...one.fact, ...patch } })).toEqual([]);
  for (const quote of [
    name + '反馈价格，别家负责交付展板。',
    '负责交付展板给' + name + '。',
    name + '不再负责交付展板。',
  ]) {
    expect(
      read({
        ...one,
        source: { ...one.source, text: '背景。\n\n' + quote, quote },
        fact: { ...one.fact, quote },
        end: { ...one.end, quote },
      }),
    ).toEqual([]);
  }
});
it('rejects stale links and mismatched fact endpoints even when the action names the owner', () => {
  expect(read({ ...a, fact: { ...a.fact, subjectEntityId: 'changed' } })).toEqual([]);
  for (const patch of [{ turns: [1] }, { createdAt: '12' }])
    expect(read({ ...a, end: { ...a.end, ...patch } })).toEqual([]);
  expect(organizationActions(workspace, [a.source], [a.fact], [a.end, a.end])).toEqual([]);
});

it('does not count the same work twice when the second task omits its owner', () => {
  const left = example('1', '展板');
  left.source.task = name + '负责交付展板';
  const right = example('2', '展板');
  right.source.task = '交付展板';
  right.fact.subjectEntityId = entity;
  const quote = name + '下周负责交付展板。';
  right.source.text = right.m.text = '另一次讨论。\n\n' + quote;
  right.source.quote = right.fact.quote = right.end.quote = quote;
  expect(read(right)).toHaveLength(1);
  expect(tags([left, right])).toEqual([]);
});
