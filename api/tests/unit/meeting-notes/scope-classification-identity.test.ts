import { expect, it } from 'vitest';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import type { DeliveryPolicy } from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';
import { developSubjects } from '../../../src/modules/meeting-notes/scope/subjectGrowth.js';
const company = '北岭工坊',
  alias = '北岭社';
const docs = ['1', '2'].map((id) => ({
  id,
  title: '例会',
  date: null,
  ingestedAt: id + '0',
  names: [],
  text: '合作方：' + alias + '。第' + id + '次交付。',
}));
const existing = { kind: 'client' as const, id: 's', status: 'active', name: company, createdAt: '01' };
const claim = { name: alias, owner: 's', role: 'client', alias: true };
const policy: DeliveryPolicy = {
  workspace: 'w',
  reservations: [claim],
  manualProjects: new Map(),
  families: new Map(),
  deny: new Set(),
};
type Catalog = Parameters<typeof planTags>[2];
function run(p: Partial<DeliveryPolicy> = {}, catalog: Catalog = [existing], meetings = docs) {
  return planTags(
    meetings,
    developSubjects('w', meetings, []),
    catalog,
    [],
    new Map(),
    undefined,
    undefined,
    { ...policy, ...p },
  );
}
it('resolves a confirmed alias with no delivery index, retaining only the canonical scope', () => {
  expect(run()).toEqual([{ name: company, id: 's', kind: 'client', meetings: ['1', '2'] }]);
  expect(run({}, [existing], [docs[0]])).toMatchObject([{ id: 's', meetings: ['1'] }]);
  expect(run({}, [existing], [docs[0], { ...docs[1], text: '相关方：' + company }])).toMatchObject([
    { id: 's', meetings: ['1', '2'] },
  ]);
  expect(run({ deny: new Set(['1:s']) })).toMatchObject([{ id: 's', meetings: ['2'] }]);
});
it('does not recreate a renamed scope or interpret a stale registry name as a confirmed alias', () => {
  expect(run({ reservations: [{ ...claim, alias: false }] })).toEqual([]);
  expect(run({ reservations: [{ ...claim, alias: false }], deny: new Set(['1:s']) })).toEqual([]);
});
it.each([
  'person',
  'owner',
  'kind',
  'target',
  'retired',
  'unknown',
  'ambiguous',
  'delivery',
  'undated',
  'overlap',
] as const)('rejects an unsafe %s alias instead of creating a shadow group', (mode) => {
  const p: DeliveryPolicy = { ...policy, reservations: [{ ...claim }] };
  const catalog: Catalog = [{ ...existing }];
  if (mode === 'person') p.reservations.push({ name: alias, owner: null });
  if (mode === 'owner') p.reservations.push({ ...claim, owner: 'other' });
  if (mode === 'kind') p.reservations[0].role = 'project';
  if (mode === 'target') catalog[0].kind = 'project';
  if (mode === 'retired') catalog[0].status = 'archived';
  if (mode === 'unknown') catalog.length = 0;
  if (mode === 'ambiguous') catalog.push({ ...existing, id: 'another' });
  if (mode === 'delivery') catalog[0].deliveryOrigin = true;
  if (mode === 'undated') p.cutoff = '35';
  if (mode === 'overlap') catalog.push({ ...existing, id: 'other', name: alias });
  expect(run(p, catalog)).toEqual([]);
});
it('does not manufacture a new subject under a reserved name or use a rejected witness', () => {
  expect(run({ reservations: [{ name: alias, owner: null }] }, [])).toEqual([]);
  const future = { ...claim, alias: false, future: true };
  expect(run({ reservations: [future], cutoff: '35' }, [])).toMatchObject([
    { name: alias, meetings: ['1', '2'] },
  ]);
  expect(run({ reservations: [future], cutoff: '35', deny: new Set(['2:s']) }, [])).toEqual([]);
});
it('resolves a project through an explicit alias only, preserving user control and rejecting competition', () => {
  const project = { ...existing, kind: 'project' as const };
  const p = { reservations: [{ ...claim, role: 'project' }] };
  const meetings = docs.map((m) => ({ ...m, text: '项目：' + alias }));
  expect(run(p, [project], meetings)).toMatchObject([{ kind: 'project', id: 's', meetings: ['1', '2'] }]);
  expect(run({ ...p, manualProjects: new Map([['1', 'other']]) }, [project], meetings)).toMatchObject([
    { id: 's', meetings: ['2'] },
  ]);
  expect(
    run(
      p,
      [project],
      meetings.map((m) => ({ ...m, text: m.text + '。项目：红树林项目' })),
    ),
  ).toEqual([]);
});
it('does not use a mere extracted mention as evidence of a role via an alias', () => {
  const mentions = docs.map((m) => ({
    ...m,
    text: '今天比较了' + alias + '的宣传案例。',
    names: [{ name: alias, kind: 'client' as const }],
  }));
  expect(
    planTags(
      mentions,
      developSubjects('w', mentions, []),
      [existing],
      [],
      new Map(),
      undefined,
      undefined,
      policy,
    ),
  ).toEqual([]);
});
it('does not let a profile override the reserved owner of its matched alias', () => {
  const profiles = developSubjects('w', docs, [
    { id: 'e', name: '南岸工坊', aliases: [alias], state: 'confirmed' },
  ]);
  expect(planTags(docs, profiles, [existing], [], new Map(), undefined, undefined, policy)).toEqual([]);
});
it('applies reservations to first and retrospective replay even with no delivery evidence', () => {
  const coverage = { first: new Set<string>(), back: new Set<string>() };
  const output: NonNullable<Parameters<typeof arrivalCatalog>[9]> = { first: [], back: [] };
  arrivalCatalog('w', docs, [existing], [], new Map(), policy.deny, [], () => false, coverage, output, {
    finished: new Map([
      ['1', '12'],
      ['2', '22'],
    ]),
    namesAt: new Map(),
    agendas: [],
    deliveryPolicy: policy,
  });
  expect(output.first).toEqual([]);
  expect(output.back).toEqual([
    { meeting: '1', scope: 's' },
    { meeting: '2', scope: 's' },
  ]);
});

it('counts independent meetings before admitting a new project or client, including after withdrawal', () => {
  const history = docs.map((d) => ({
    ...d,
    title: '青山项目',
    text: '合作方：北岭社。第' + d.id + '次对接。',
  }));
  const copy = { ...history[1], id: '3', text: history[1].text.replace('。', ' 。') };
  const independent = { ...history[0], id: '4', text: '合作方：北岭社。今天确定交期。' };
  const p = {
    reservations: [],
    families: new Map([
      ['1', 'parent'],
      ['2', 'parent'],
    ]),
  };
  expect(run(p, [], [...history, copy])).toEqual([]);
  expect(run({ reservations: [] }, [], [history[1], copy])).toEqual([]);
  const tags = run(p, [], [...history, copy, independent]);
  expect(tags.map((t) => t.kind).sort()).toEqual(['client', 'project']);
  for (const tag of tags) expect(tag.meetings).toEqual(['1', '2', '3', '4']);
  const directory = tags.map((t) => ({ id: t.kind, kind: t.kind, status: 'active', name: t.name }));
  const automatic = directory.map((s) => ({ ...s, classificationOrigin: true }));
  expect(run(p, automatic, [...history, copy])).toEqual([]);
  expect(run(p, directory, [history[0]])).toHaveLength(2);
  expect(
    run({ ...p, deny: new Set(['4:project', '4:client']) }, automatic, [...history, copy, independent]),
  ).toEqual([]);
});

it('does not count a manually locked meeting as a witness for a different project', () => {
  const meetings = docs.map((m) => ({ ...m, title: '青山项目', text: '交付说明' + m.id }));
  const p = { manualProjects: new Map([['1', 'other']]) };
  expect(run(p, [], meetings)).toEqual([]);
  const named = { ...existing, kind: 'project' as const, name: '青山项目' };
  expect(run(p, [named], meetings)).toMatchObject([{ id: 's', meetings: ['2'] }]);
});

const projectName = '青山项目';
const lateProject = { ...existing, kind: 'project' as const, name: projectName, createdAt: '30' };
const lateClaim = { name: projectName, role: 'project', owner: 's', registeredAt: '31' };
function projectReplay(
  p: Partial<DeliveryPolicy> = {},
  catalog: Catalog = [lateProject],
  stage: 'fields' | 'activity' | 'standalone' | 'late' = 'fields',
) {
  const input = docs.map((d, i) => ({
    ...d,
    title: stage === 'fields' ? projectName : d.title,
    text: projectName + (i ? '落实设备验收。' : '完成线路安装。'),
  }));
  const output: NonNullable<Parameters<typeof arrivalCatalog>[9]> = { first: [], back: [] };
  const delivery =
    stage !== 'fields'
      ? new Map(
          input.map((m, i) => [
            m.id,
            {
              clients: [],
              projects: [],
              proofs: stage === 'activity' ? [] : undefined,
              participants: [
                {
                  workspace: 'w',
                  meeting: m.id,
                  key: 'fact' + i,
                  at: stage === 'late' && !i ? '23' : m.id + '1',
                  quote: m.text,
                  kind: 'project' as const,
                  name: projectName,
                  entity: 'e',
                  matter: i ? '设备验收' : '线路安装',
                },
              ],
            },
          ]),
        )
      : undefined;
  arrivalCatalog(
    'w',
    input,
    catalog,
    [],
    new Map(),
    p.deny ?? policy.deny,
    [],
    () => false,
    { first: new Set(), back: new Set() },
    output,
    {
      finished: new Map([
        ['1', '12'],
        ['2', '22'],
      ]),
      namesAt: new Map(),
      agendas: [],
      deliveryPolicy: { ...policy, reservations: [lateClaim], ...p },
      firstDelivery: delivery,
      backDelivery: delivery,
    },
  );
  return output;
}
it.each(['fields', 'activity', 'standalone'] as const)(
  'discovers the same project before later registration and resolves it only on backfill (Stage %s)',
  (stage) => {
    const absent = projectReplay({ reservations: [] }, [], stage);
    expect(absent.first).toEqual([{ meeting: '2', kind: 'project', name: projectName }]);
    const later = projectReplay({}, [lateProject], stage);
    expect(later.first).toEqual(absent.first);
    expect(later.back).toEqual([
      { meeting: '1', scope: 's' },
      { meeting: '2', scope: 's' },
    ]);
    if (stage === 'standalone') expect(projectReplay({}, [lateProject], 'late').first).toEqual([]);
    for (const p of [
      { deny: new Set(['1:s']) },
      { manualProjects: new Map([['1', 's']]) },
      {
        families: new Map([
          ['1', 'same'],
          ['2', 'same'],
        ]),
      },
      { reservations: [lateClaim, { ...lateClaim, owner: 'other' }] },
      { reservations: [lateClaim, { ...lateClaim, owner: null, person: true }] },
      ...[
        { alias: true },
        { role: 'client' },
        { role: undefined },
        { registeredAt: '20' },
        { registeredAt: undefined },
      ].map((change) => ({ reservations: [{ ...lateClaim, ...change }] })),
    ])
      expect(projectReplay(p, [lateProject], stage).first).toEqual([]);
    for (const change of [
      { createdAt: '20' },
      { createdAt: undefined },
      { status: 'archived' },
      { name: '改名项目' },
    ])
      expect(projectReplay({}, [{ ...lateProject, ...change }], stage).first).toEqual([]);
  },
);
