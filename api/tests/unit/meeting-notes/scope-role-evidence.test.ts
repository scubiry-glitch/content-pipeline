import { expect, it, vi } from 'vitest';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';
import { type Proposal } from '../../../scripts/knowledge/meeting-stack.js';
import { readGrowthInputs } from '../../../src/modules/meeting-notes/scope/subjectGrowth.js';
import { roleEvidence, type RoleInput } from '../../../src/modules/meeting-notes/scope/roleEvidence.js';
import { sourceHash } from '../../../src/modules/meeting-notes/review/identitySource.js';
import {
  roleStudy,
  readEvidenceClock,
  readRoster,
  readAttendance,
} from '../../../scripts/knowledge/meeting-role-evidence.js';
const workspace = 'w';
const inputs = ['1', '2', '3'].map((id) => ({
  id,
  title: '例会',
  date: '2025-01-0' + id,
  ingestedAt: id,
  text: '甲方提到北岭工坊' + id,
  names: [{ name: '北岭工坊', kind: 'client' as const }],
}));
const catalog = [
  { workspace, id: 'o', kind: 'client' as const, name: '北岭工坊', createdAt: '0', status: 'active' },
];
it('separates the earliest successful run from asynchronous name extraction and excludes failed first triggers', () => {
  const base = { first: [] as Proposal[], back: [] as Proposal[] };
  const r = arrivalCatalog(
    workspace,
    inputs,
    catalog,
    [],
    new Map(),
    new Set(),
    [],
    () => false,
    { first: new Set(), back: new Set() },
    base,
    {
      finished: new Map([
        ['1', '1a'],
        ['2', '2a'],
      ]),
      namesAt: new Map([
        ['1', '1b'],
        ['2', '2a'],
        ['3', '3'],
      ]),
      agendas: [],
    },
  );
  expect(base.first).toEqual([{ meeting: '2', scope: 'o' }]);
  expect(base.back).toHaveLength(3);
  expect(r.total).toBe(3);
  expect(r.covered).toBe(1);
});
it('never lets old meetings acquire later names when evaluating a new subject', () => {
  function replay(at: string) {
    const base = { first: [] as Proposal[], back: [] as Proposal[] };
    arrivalCatalog(
      workspace,
      inputs.slice(0, 2),
      [],
      [],
      new Map(),
      new Set(),
      [],
      () => false,
      { first: new Set(), back: new Set() },
      base,
      {
        finished: new Map([
          ['1', '1a'],
          ['2', '2a'],
        ]),
        namesAt: new Map([
          ['1', at],
          ['2', '2'],
        ]),
        agendas: [],
      },
    );
    return base;
  }
  expect(replay('3').first).toEqual([]);
  expect(replay('1b').first).toEqual([{ meeting: '2', kind: 'client', name: '北岭工坊' }]);
  expect(replay('3').back).toHaveLength(2);
});

it('drops stale extractions before both automatic growth and replay', async () => {
  const query = vi.fn(async (_q: string) => ({ rows: [] }));
  await readGrowthInputs({ query } as never, workspace, null);
  expect(query.mock.calls[0][0]).toContain('x.fingerprint=md5(');
});

const unit = catalog[0].name;
function fixture(): RoleInput {
  const source = '小林在北岭工坊工作';
  const quote = '北岭工坊由小林负责提交一版蓝图';
  const docs = inputs.slice(0, 2).map(({ id, title }) => ({
    id,
    title,
    workspace,
    text: id === '1' ? source : quote,
    when: id,
    goals: [],
    nodes:
      id === '1'
        ? []
        : [
            {
              key: 'k',
              kind: 'mn.commitment',
              originalAction: true,
              sourceText: '提交蓝图',
              quote,
              actor: 'p',
            },
          ],
  }));
  return {
    workspace,
    docs,
    catalog: [...catalog],
    deny: new Set(),
    finished: new Map([['2', '2a']]),
    people: [
      {
        workspace,
        id: 'p',
        at: '1',
        history: {
          facts: [
            {
              field: '单位',
              value: unit,
              evidence: [{ meetingId: '1', sourceHash: sourceHash(source), lines: [1] }],
            },
          ],
        },
      },
    ],
    bindings: docs.map((d) => ({
      id: d.id,
      workspace,
      meetingId: d.id,
      personId: 'p',
      label: '小林',
      at: d.id,
      status: 'confirmed',
    })),
    anchors: [{ workspace, meeting: '2', key: 'k', turns: [1], at: '2' }],
  };
}
it('traces organization through a different meeting and an anchored responsibility, emitting no project', () => {
  const r = roleEvidence(fixture(), true);
  expect(r.named).toEqual([{ meeting: '2', scope: 'o', origin: '1', key: 'k' }]);
  expect(r.assigned).toEqual(r.named);
});
it('keeps attendance and assignment distinct from acting on behalf of an organization', () => {
  const f = fixture();
  f.docs[1].nodes[0].quote = '小林负责提交一版蓝图';
  expect(roleEvidence(f, true).assigned).toHaveLength(1);
  expect(roleEvidence(f, true).named).toEqual([]);
  f.anchors[0].turns = [2];
  expect(roleEvidence(f, true).assigned).toEqual([]);
  expect(roleEvidence(f, true).presence).toHaveLength(1);
});
it('does not use late identity, late actions or unsuccessful runs on first pass', () => {
  for (const change of [
    (i: RoleInput) => (i.people[0].at = '3'),
    (i: RoleInput) => (i.bindings[1].at = '3'),
    (i: RoleInput) => (i.bindings[0].at = '3'),
    (i: RoleInput) => (i.anchors[0].at = '3'),
    (i: RoleInput) => (i.finished = new Map()),
  ]) {
    const f = fixture();
    change(f);
    expect(roleEvidence(f, true).named).toEqual([]);
    expect(roleEvidence(f, false).named).toHaveLength(1);
  }
});
it('rejects unrelated tenants, same-family copies, unconfirmed people, stale or competing claims', () => {
  for (const change of [
    (i: RoleInput) => (i.people[0].workspace = 'x'),
    (i: RoleInput) => (i.bindings[0].workspace = 'x'),
    (i: RoleInput) => (i.anchors[0].workspace = 'x'),
    (i: RoleInput) => (i.docs[0].family = '2'),
    (i: RoleInput) => (i.bindings[0].status = 'suggested'),
    (i: RoleInput) => (i.docs[0].text += '1'),
    (i: RoleInput) => (i.people[0].history!.facts![0].value = '他处'),
    (i: RoleInput) => i.catalog.push({ ...catalog[0], id: 'oo' }),
    (i: RoleInput) => i.people[0].history!.facts!.push({ ...i.people[0].history!.facts![0], value: '北岭' }),
  ]) {
    const f = fixture();
    change(f);
    expect(roleEvidence(f, false).named).toEqual([]);
  }
});
it('counts explicit exclusions on either end before emitting suggestions', () => {
  for (const id of ['1', '2']) {
    const f = fixture();
    f.deny = new Set([id + ':o']);
    const r = roleEvidence(f, false);
    expect(r.presence).toEqual([]);
    expect(r.named).toEqual([]);
    expect(r.vetoed.presence).toBe(1);
  }
});

it('does not date a later speaker identification by an earlier binding for the same person', () => {
  const f = fixture();
  f.people[0].history = null;
  f.bindings.push({
    ...f.bindings[0],
    id: 'later',
    at: '3',
    evidence: {
      personId: 'p',
      sourceHash: sourceHash(f.docs[0].text),
      facts: [{ field: '单位', value: unit, lines: [1] }],
    },
  });
  expect(roleEvidence(f, true).presence).toEqual([]);
  expect(roleEvidence(f, false).named).toHaveLength(1);
});
it('also separates isolated first-pass project evidence from retrospective evidence', () => {
  const proposals = {
    first: [] as Proposal[],
    back: [] as Proposal[],
    isolated: [] as Proposal[],
    isolatedFirst: [] as Proposal[],
  };
  const docs = inputs.map((d) => ({ ...d, names: [{ name: unit, kind: 'project' as const }] }));
  arrivalCatalog(
    workspace,
    docs,
    [{ ...catalog[0], kind: 'project' }],
    [],
    new Map(),
    new Set(),
    [],
    () => false,
    { first: new Set(), back: new Set() },
    proposals,
    {
      finished: new Map([
        ['1', '1a'],
        ['2', '2a'],
      ]),
      namesAt: new Map([
        ['1', '1b'],
        ['2', '2a'],
        ['3', '3'],
      ]),
      agendas: [],
    },
  );
  expect(proposals.isolated).toHaveLength(3);
  expect(proposals.isolatedFirst).toEqual([{ meeting: '2', scope: 'o' }]);
});
it('separates unknowns from conflicts, never changes choices from references, and reports totals only', () => {
  const input = { ...fixture(), base: { first: [], back: [] } };
  const a = roleStudy({ ...input, refs: [] });
  const b = roleStudy({
    ...input,
    refs: [{ meetingId: '2', scopeId: 'other', kind: 'client' }],
    catalog: [...catalog, { ...catalog[0], name: '其他', id: 'other' }],
  });
  expect(a.first.named.added.client.unknown).toBe(1);
  expect(b.first.named.added.client.conflict).toBe(1);
  expect(b.first.named.covered).toBe(a.first.named.covered);
  expect(JSON.stringify(a)).not.toContain(unit);
});
it('limits roster and timing queries to visible scoped assets', async () => {
  const query = vi.fn(async (_q: string, _args: unknown[]) => ({ rows: [] }));
  for (const read of [readEvidenceClock, readRoster, readAttendance]) {
    await read({ query } as never, workspace, []);
    expect(query).not.toHaveBeenCalled();
    await read({ query } as never, workspace, ['1']);
    for (const [sql, params] of query.mock.calls) {
      expect(sql).toContain('a.workspace_id=$1');
      expect(sql).toContain('ANY($2::text[])');
      expect(sql).toContain('a.is_hidden IS NOT TRUE');
      expect(params).toEqual([workspace, ['1']]);
    }
    if (read === readAttendance)
      expect(query.mock.calls[0][0]).not.toMatch(/identityEvidence|nameRepairProfile|raw_label/);
    query.mockClear();
  }
});
