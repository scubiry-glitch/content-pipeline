import { it, expect, vi } from 'vitest';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import {
  type DeliveryIndex,
  type DeliveryProof,
} from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import {
  readDeliveryPolicy,
  type DeliveryPolicy,
} from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';
import type { Proposal } from '../../../scripts/knowledge/meeting-stack.js';

const workspace = 'w',
  project = '山海工程',
  provider = '晨雀厂',
  recipient = '松河社',
  deliverable = '一号展厅灯箱';
const policy: DeliveryPolicy = {
  workspace,
  families: new Map(),
  reservations: [],
  deny: new Set(),
  manualProjects: new Map(),
};
const docs = ['1', '2', '3'].map((id) => ({
  id,
  ingestedAt: id,
  title: '例会',
  date: null,
  text: '交流记录' + id,
  names: [],
}));
const proofs: DeliveryProof[] = docs.map(({ id }) => ({
  workspace,
  meeting: id,
  at: id + 'a',
  key: 'mn.commitment:' + id,
  action: '第' + id + '批交付' + deliverable,
  quote:
    '第' + id + '次由' + provider + '给' + recipient + '交付' + deliverable + (id === '3' ? '' : project),
  deliverable,
  project: id === '3' ? undefined : project,
  provider,
  recipient,
}));
const index = (ps = proofs): DeliveryIndex =>
  new Map(
    ps.map((p) => [
      p.meeting,
      {
        projects: p.project ? [p.project] : [],
        clients: [p.provider, p.recipient].filter((n): n is string => !!n),
        proofs: [p],
      },
    ]),
  );
const managed = { kind: 'project' as const, name: project, id: 'p', status: 'active', deliveryOrigin: true };
const tags = (
  ps = proofs,
  patch: Partial<DeliveryPolicy> = {},
  scopes: Parameters<typeof planTags>[2] = [],
  meetings = docs,
) => planTags(meetings, [], scopes, [], new Map(), undefined, index(ps), { ...policy, ...patch });
const projects = (...args: Parameters<typeof tags>) => tags(...args).filter((t) => t.kind === 'project');
it('creates a project and both clients from real roles, then recovers the omitted project on a third delivery', () => {
  const r = tags();
  expect(r).toHaveLength(3);
  expect(r.map((t) => t.name).sort()).toEqual([project, provider, recipient].sort());
  for (const t of r) expect(t).toMatchObject({ deliveryOrigin: true, meetings: ['1', '2', '3'] });
  expect(tags(proofs.slice(0, 1))).toEqual([]);
  expect(projects([proofs[0], proofs[2]])).toEqual([]);
});
it('requires two distinct actions and proofs from independent local meetings', () => {
  for (const patch of [
    { quote: proofs[0].quote },
    { key: proofs[0].key },
    { action: proofs[0].action },
    { workspace: 'other' },
    { at: '' },
  ])
    expect(tags([proofs[0], { ...proofs[1], ...patch }])).toEqual([]);
  expect(projects(proofs, { families: new Map([['1', '2']]) })).toEqual([]);
  expect(
    projects(
      proofs,
      {},
      [],
      docs.map((d) => ({ ...d, text: '相同内容' })),
    ),
  ).toEqual([]);
});
it('does not transfer a project after a handover, missing role, changed object or competing title', () => {
  for (const patch of [
    { provider: recipient, recipient: provider },
    { provider: undefined },
    { recipient: undefined },
    { deliverable: '二号展厅灯箱' },
  ])
    expect(projects([...proofs.slice(0, 2), { ...proofs[2], ...patch }])[0].meetings).toEqual(['1', '2']);
  const clash = docs.map((d) => (d.id === '3' ? { ...d, title: '另一个项目周会' } : d));
  expect(projects(proofs, {}, [], clash)[0].meetings).toEqual(['1', '2']);
});
it('does not count the same company in opposite roles as repeated delivery evidence', () => {
  const pair = [proofs[0], { ...proofs[1], provider: recipient, recipient: provider }];
  expect(tags(pair).map((t) => t.name)).toEqual([project]);
});
it('does not revive protected names, homonyms, ambiguous directory names or manually excluded witnesses', () => {
  for (const owner of [null, 'other'])
    expect(projects(proofs, { reservations: [{ name: project, owner }] })).toEqual([]);
  expect(projects(proofs, {}, [{ ...managed, status: 'archived' }])).toEqual([]);
  expect(projects(proofs, {}, [managed, { ...managed, id: 'q' }])).toEqual([]);
  expect(projects(proofs, { deny: new Set(['1:p']) }, [managed])).toEqual([]);
  expect(projects(proofs, { manualProjects: new Map([['1', 'other']]) }, [managed])).toEqual([]);
});
it('requires revalidation on later passes even when a previously created group exists', () => {
  expect(projects(proofs, {}, [managed])[0]).toMatchObject({ id: 'p', meetings: ['1', '2', '3'] });
  expect(projects(proofs.slice(1), {}, [managed])).toEqual([]);
  expect(planTags(docs, [], [managed], [], new Map(), undefined, index())).toEqual([]);
});
it('keeps the same deliverable in two different projects ambiguous for an unnamed meeting', () => {
  const extra = {
    ...proofs[0],
    meeting: '4',
    at: '4a',
    key: 'x',
    project: '海棠工程',
    quote: '海棠工程也采购同样灯箱',
  };
  const many = [...docs, { ...docs[0], id: '4', ingestedAt: '4', text: '其他会议' }];
  expect(projects([...proofs, extra], {}, [], many)[0].meetings).toEqual(['1', '2']);
});
it('distinguishes first, backfill, delayed processing and duplicates without reusing the later catalog', () => {
  function run(ps: DeliveryProof[], same = false) {
    const out: { first: Proposal[]; back: Proposal[] } = { first: [], back: [] };
    arrivalCatalog(
      workspace,
      docs.map((d) => ({ ...d, family: same ? 'all' : d.id })),
      [],
      [],
      new Map(),
      new Set(),
      [],
      () => false,
      { first: new Set(), back: new Set() },
      out,
      {
        finished: new Map(docs.map((d) => [d.id, d.id + 'b'])),
        namesAt: new Map(),
        agendas: [],
        firstDelivery: index(ps),
        backDelivery: index(ps),
        deliveryPolicy: policy,
      },
    );
    return [out.first, out.back].map((rows) =>
      rows.filter((t) => 'kind' in t && t.kind === 'project').map((t) => t.meeting),
    );
  }
  expect(run(proofs)).toEqual([
    ['2', '3'],
    ['1', '2', '3'],
  ]);
  expect(run([{ ...proofs[0], at: '5' }, ...proofs.slice(1)])).toEqual([[], ['1', '2', '3']]);
  expect(run(proofs, true)).toEqual([[], []]);
});
it('reads exclusions, reservations, same-meeting and manual locks only in the workspace', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readDeliveryPolicy(db, workspace);
  const sql = db.query.mock.calls.map(([s]) => s).join(' ');
  for (const s of [
    'mn_meeting_same_as',
    'kernel_registry_aliases',
    'mn_people',
    'mn_scope_suggestions',
    'mn_scope_tag_events',
    'mn_scope_members',
    'workspace_id=$1',
  ])
    expect(sql).toContain(s);
  for (const [, args] of db.query.mock.calls) expect(args.flat()).toContain(workspace);
});

it('extends a previously known project only on the independently corroborated unnamed delivery', () => {
  const existing = { ...managed, deliveryOrigin: false };
  expect(projects(proofs, {}, [existing])).toEqual([
    expect.objectContaining({ id: 'p', meetings: ['1', '2', '3'] }),
  ]);
  expect(projects(proofs, { deny: new Set(['3:p']) }, [existing])[0].meetings).toEqual(['1', '2']);
});

it('does not use generic deliverables or negative action evidence for project transfer', () => {
  const generic = proofs.map((p) => ({
    ...p,
    deliverable: '方案',
    action: p.action.replace(deliverable, '方案'),
    quote: p.quote.replace(deliverable, '方案'),
  }));
  expect(projects(generic)[0]?.meetings ?? []).not.toContain('3');
  const negative = proofs.map((p, i) => (i === 2 ? { ...p, action: '仅提及' + p.action } : p));
  expect(projects(negative)[0].meetings).toEqual(['1', '2']);
});
