import { it, expect, vi } from 'vitest';
import { evidenceStudy } from '../../../scripts/knowledge/meeting-evidence-study.js';
const project = (id: string, name: string) => ({
  id,
  workspace: 'w',
  status: 'active',
  kind: 'project' as const,
  name,
  aliases: [name + '别称'],
  createdAt: '1',
});
const catalog = [project('a', '青峰'), project('b', '红山')];
function meeting(id: string, when: string, body: string, actor: string) {
  const quote = '本周向南港交付图纸';
  return {
    workspace: 'w',
    id,
    when,
    family: id,
    title: '',
    text: quote + '。' + body,
    links: new Set<string>(),
    goals: [],
    nodes: [
      { kind: 'mn.commitment', key: id, actor, text: quote, sourceText: quote, quote, originalAction: true },
    ],
  };
}
const a = meeting('source', '2', '青峰别称地下水泵验收', 'p1');
const b = meeting('other', '2', '红山照明灯光布置', 'p2');
const q = meeting('query', '4', '青峰地下水泵试验', 'p1');
const ref = (meetingId: string, scopeId: string, kind = 'project') => ({ meetingId, scopeId, kind });
const reviews = [a, b].map((d, i) => ({
  workspace: 'w',
  meeting: d.id,
  accepted: true,
  scope: i ? 'b' : 'a',
  at: '3',
}));
const base = {
  workspace: 'w',
  docs: [a, b, q],
  catalog,
  reviews,
  refs: [ref(a.id, 'a'), ref(b.id, 'b'), ref(q.id, 'a')],
  deny: new Set<string>(),
  anchors: [a, b, q].map((d) => ({ workspace: 'w', key: d.id, meeting: d.id, turns: [1] })),
  covered: { first: new Set([a.id, b.id]), back: new Set([a.id, b.id]) },
};
const judge = vi.fn(async (xs: string[]) => xs.map(() => '-|南港|图纸'));
const run = (options: Partial<Parameters<typeof evidenceStudy>[0]> = {}) =>
  evidenceStudy({ ...base, ...options }, judge);
it('measures independent comparisons without using the target membership to select a project', async () => {
  const r = await run();
  expect(r.first.open.nearest).toMatchObject({ hit: 1, conflict: 0, unknown: 0 });
  expect(r.assay.nearest.hit).toBe(2);
  expect(r.recipients).toBe(3);
  const changed = await run({ refs: [...base.refs.slice(0, 2), ref(q.id, 'b')] });
  expect(changed.first.open.nearest.conflict).toBe(1);
  expect((await run({ refs: base.refs.slice(0, 2) })).first.open.nearest.unknown).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/青峰|南港|query|图纸|p1/);
});
it('excludes later feedback, equal timestamps, future catalogs and copied or foreign meetings', async () => {
  for (const patch of [
    { reviews: reviews.map((r) => ({ ...r, at: '4' })) },
    { catalog: catalog.map((s) => ({ ...s, createdAt: '5' })) },
    { docs: [{ ...a, when: '4' }, { ...b, when: '5' }, q] },
    { docs: [{ ...a, family: q.family }, { ...b, workspace: 'other' }, q] },
    { docs: [{ ...a, text: q.text }, { ...b, workspace: 'other' }, q] },
    { reviews: reviews.map((r) => ({ ...r, workspace: 'other' })) },
  ]) {
    const r = await run(patch);
    expect(r.first.open.sources).toBe(0);
  }
  expect((await run({ reviews: reviews.map((r) => ({ ...r, at: '5' })) })).back.open.nearest.hit).toBe(1);
});
it('keeps excluded, conflicting and mixed-version sources out of feedback', async () => {
  const other = { ...b, family: a.family };
  expect((await run({ docs: [a, other, q] })).back.open.sources).toBe(0);
  expect((await run({ deny: new Set(['source:a', 'other:b']) })).back.open.sources).toBe(0);
  expect((await run({ deny: new Set(['query:a']) })).back.open.nearest.hit).toBe(0);
});
it('masks project names and aliases, requires anchored original work and a grounded recipient', async () => {
  judge.mockClear();
  const masked = '向青峰别称交付设备图纸';
  const sample = {
    ...q,
    text: masked,
    nodes: q.nodes.map((n) => ({ ...n, sourceText: masked, quote: masked })),
  };
  const r = await run({ docs: [a, b, sample], anchors: base.anchors.slice(1) });
  expect(JSON.stringify(judge.mock.calls)).not.toContain('青峰');
  expect(r.recipients).toBe(1);
  expect((await run({ anchors: [] })).owners).toBe(0);
});
it('does not rank a tied competitor by input order or use a client as the actual project', async () => {
  const left = { ...a, text: '青峰 水泵图纸' },
    right = { ...b, text: '红山 水泵图纸' };
  const r = await run({ docs: [left, right, q], refs: [...base.refs.slice(0, 2), ref(q.id, 'a', 'client')] });
  expect(r.back.open.nearest.selected).toBe(0);
  expect(r.back.open.withoutProject).toBe(1);
});

it('isolates lack of timely reviews from lack of projects and keeps hypothetical labels out of arrival', async () => {
  const after = await run({ reviews: [] });
  expect(after.first.open.sources).toBe(0);
  expect(after.immediate.open.sameAvailable).toBe(1);
  expect(after.immediate.open.nearest.hit).toBe(1);
  expect(after.discovered.open.nearest.hit).toBe(1);
  const late = await run({ catalog: catalog.map((p) => ({ ...p, createdAt: '5' })) });
  expect(late.immediate.open.sources).toBe(0);
  expect(late.discovered.open.sameAvailable).toBe(1);
  expect(late.first.all.sameAvailable).toBe(0);
});
it('never makes an inactive project a candidate, even in a privileged comparison', async () => {
  const r = await run({ catalog: catalog.map((p) => ({ ...p, status: 'blocked' })) });
  expect(r.back.all.sources).toBe(0);
  expect(r.assay.total).toBe(0);
  expect(r.discovered.open.sameAvailable).toBe(0);
});
it('keeps an idealized known party separate from any user-facing predictions', async () => {
  const withClient = await run({ refs: [...base.refs, ref(q.id, 'x', 'client'), ref(b.id, 'x', 'client')] });
  expect(withClient.assay.clients.lost).toBe(1);
  expect(withClient.first).toEqual((await run()).first);
  expect(withClient.back).toEqual((await run()).back);
});
it('measures changes only on grounded identities and never accepts a fabricated recipient', async () => {
  const r = await evidenceStudy(base, async (xs) => xs.map(() => '-|北港|图纸'));
  expect(r.recipients).toBe(0);
  expect(r.assay.recipients.informative).toBe(0);
  expect(r.assay.owners.informative).toBe(2);
});
