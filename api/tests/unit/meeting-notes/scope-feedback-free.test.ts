import { expect, it, vi } from 'vitest';
import { feedbackFreeReport } from '../../../scripts/knowledge/meeting-feedback-free.js';
import { readIntake } from '../../../scripts/knowledge/meeting-intake.js';
import { auditBusiness } from '../../../scripts/knowledge/meeting-business.js';

function setup(): Parameters<typeof feedbackFreeReport>[0] {
  const workspace = 'w';
  const docs = ['x', 'y', 'z'].map((id) => ({ id, workspace, when: '2', family: id }));
  const catalog = ['甲计划', '乙计划', '青禾集团'].map((name, i) => ({
    workspace,
    id: String(i),
    name,
    kind: i === 2 ? ('client' as const) : ('project' as const),
    status: 'active',
    aliases: i === 2 ? ['青禾'] : [],
    createdAt: i === 2 ? '3' : '1',
  }));
  const rows = [
    { meeting: 'x', scope: '0' },
    { meeting: 'y', scope: '1' },
    { meeting: 'z', scope: '2' },
  ];
  return {
    workspace,
    docs,
    catalog,
    base: { first: [...rows, { meeting: 'z', kind: 'client', name: '青禾' }], back: [...rows] },
  };
}
const feedback = () => ({
  deny: new Set(['x:0']),
  refs: [
    { meetingId: 'x', scopeId: '1', kind: 'project' },
    { meetingId: 'y', scopeId: '1', kind: 'project' },
    { meetingId: 'z', scopeId: '2', kind: 'client' },
  ],
});
it('freezes both passes before reading any feedback', async () => {
  const x = setup();
  const r = await feedbackFreeReport(x, async () => {
    x.base.first.length = 0;
    x.base.back.length = 0;
    return feedback();
  });
  expect(r.first.raw.covered).toBe(3);
  expect(r.back.raw.covered).toBe(3);
  expect(r.first.raw.project).toMatchObject({ conflict: 1, hit: 1, unknown: 0 });
  expect(r.back.raw.client.hit).toBe(1);
  expect(r.first.raw.client.novel).toBe(1);
  expect(r.first.rejected.project).toBe(1);
  expect(r.first.afterVeto.covered).toBe(2);
  expect(r.first.rejected.meetings).toBe(1);
  expect(JSON.stringify(r)).not.toContain('青禾');
});
it('does not restore an explicitly rejected item as a hit or replace it by the next project', async () => {
  const x = setup();
  x.base.back.push({ meeting: 'x', scope: '1' });
  const f = feedback();
  f.refs[0].scopeId = '0';
  const r = await feedbackFreeReport(x, async () => f);
  expect(r.first.raw.project.unknown).toBe(1);
  expect(r.first.rejected.project).toBe(1);
  expect(r.back.raw.project.hit).toBe(1);
  expect(r.back.afterVeto.covered).toBe(2);
});
it('reports rejected aliases for new identities separately from exact id rejections', async () => {
  const f = feedback();
  f.deny.add('z:2');
  const r = await feedbackFreeReport(setup(), async () => f);
  expect(r.first.rejected).toEqual({ project: 1, client: 0, novel: 1, meetings: 2 });
  expect(r.back.rejected.client).toBe(1);
  expect(r.first.afterVeto.covered).toBe(1);
});
it('retains new names separately, with no positive credit from aliases', async () => {
  const x = setup();
  x.base.first.push({ meeting: 'x', kind: 'client', name: '新集团' });
  const r = await feedbackFreeReport(x, async () => feedback());
  expect(r.first.discovery).toMatchObject({ hit: 1, absent: 1 });
  expect(r.first.afterVeto.client.hit).toBe(0);
  expect(r.first.afterVeto.covered).toBe(3);
});
it('does not project ambiguous or foreign directory matches onto new proposals', async () => {
  const x = setup();
  x.catalog.push({ ...x.catalog[2], id: '3' });
  x.docs.push({ id: 'elsewhere', workspace: 'other', when: '2', family: 'e' });
  x.base.first.push({ meeting: 'elsewhere', scope: '1' });
  const r = await feedbackFreeReport(x, async () => feedback());
  expect(r.total).toBe(3);
  expect(r.first.discovery.ambiguous).toBe(1);
  x.catalog[3].workspace = 'other';
  expect((await feedbackFreeReport(x, async () => feedback())).first.discovery.hit).toBe(1);
});
it('keeps ungraded predictions in the denominator', async () => {
  const x = setup();
  x.base.first = [];
  const r = await feedbackFreeReport(x, async () => ({ refs: [], deny: new Set() }));
  expect(r.first.raw.covered).toBe(0);
  expect(r.total).toBe(3);
  expect(r.back.raw.project.unknown).toBe(2);
});
it('uses the binding gate by default and omits it only in the counterfactual', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  await readIntake({ query }, 'w', ['x']);
  await readIntake({ query }, 'w', ['x'], 'feedback-free');
  expect(query.mock.calls[0][0]).toContain('mn_scope_members');
  expect(query.mock.calls[1][0]).not.toContain('mn_scope_members');
  expect(query.mock.calls[1][0]).toContain("r.state='failed'");
});
it('does not read feedback before loading the evidence, even when an event table exists', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('transaction_read_only')) return { rows: [{ safe: true }] };
    if (sql.includes('SELECT v.id::text AS id,v.title'))
      return {
        rows: [{ id: 'x', ingested_at: '2', title: 'x', text: '录音', date: '2026-01-01', names: [] }],
      };
    if (sql.includes("to_regclass('mn_scope_tag_events')")) return { rows: [{ ready: true }] };
    return { rows: [] };
  });
  const result = await auditBusiness(
    { query } as any,
    'w',
    undefined,
    true,
    undefined,
    false,
    false,
    false,
    false,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    'feedback-free',
  );
  const calls = query.mock.calls.map(([q]) => q);
  const start = calls.findIndex(
    (q) => q.includes("to_regclass('mn_scope_tag_events')") || q.includes('mn_scope_suggestions'),
  );
  expect(start).toBeGreaterThan(calls.findIndex((q) => q.includes('mn_agenda_items')));
  expect(
    calls.slice(0, start).some((q) => q.includes('FROM mn_scope_members') && !q.includes('$2::uuid IS NULL')),
  ).toBe(false);
  expect(calls.slice(start).some((q) => q.includes("event='excluded'"))).toBe(true);
  expect(result).toMatchObject({ total: 1 });
});

it('splits later name recovery from alias-only links, deduplicates sources and checks review provenance', async () => {
  const x = setup();
  x.base.first.push({ meeting: 'x', kind: 'client', name: '青禾集团' });
  x.docs[0].family = 'z';
  const f = feedback();
  f.refs.push({ meetingId: 'x', scopeId: '2', kind: 'client' });
  const r = await feedbackFreeReport(x, async () => ({
    ...f,
    sources: [
      { ...f.refs[2], workspace: 'w', source: 'replace' as const, previous: '9' },
      { ...f.refs[3], workspace: 'other', source: 'accept' as const, previous: null },
    ],
  }));
  expect(r.first.matched).toEqual({
    meetings: 2,
    families: 1,
    subjects: 1,
    canonical: 1,
    later: 2,
    reviewed: 1,
  });
});
it('never credits late creation for an equal time, a missing time or an already known name', async () => {
  for (const when of ['2', '1', undefined]) {
    const x = setup();
    x.catalog[2].createdAt = when;
    x.base.first = x.base.first.filter((p) => !('scope' in p && p.scope === '2'));
    const f = feedback();
    const r = await feedbackFreeReport(x, async () => ({
      ...f,
      sources: [{ ...f.refs[2], workspace: 'w', source: 'other' as const, previous: null }],
    }));
    expect(r.first.matched.later).toBe(0);
    expect(r.first.matched.reviewed).toBe(0);
  }
});

it('grades the earliest copy in each family before consulting feedback or later versions', async () => {
  const x = setup();
  x.docs[1].family = 'x';
  x.docs[1].when = '4';
  x.docs.reverse();
  const r = await feedbackFreeReport(x, async () => {
    x.docs.reverse();
    x.docs[0].when = '5';
    return feedback();
  });
  expect(r.independent).toEqual({ total: 2, undated: 0, tied: 0 });
  expect(r.first.earliest).toMatchObject({ covered: 1, project: { hit: 0 }, client: { novel: 1 } });
  expect(r.back.earliest).toMatchObject({ covered: 1, project: { hit: 0 }, client: { hit: 1 } });
  expect(r.back.afterVeto.families).toBe(2);
});

it('keeps missing times in the denominator and breaks ties independently of the result', async () => {
  const x = setup();
  x.docs[1].family = 'x';
  x.docs[2].when = '';
  const r = await feedbackFreeReport(x, async () => feedback());
  expect(r.independent).toEqual({ total: 2, undated: 1, tied: 1 });
  expect(r.first.earliest.covered).toBe(0);
  expect(r.back.earliest.covered).toBe(0);
  x.docs.reverse();
  expect(await feedbackFreeReport(x, async () => feedback())).toEqual(r);
});
