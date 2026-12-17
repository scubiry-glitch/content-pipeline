import { it, expect, vi } from 'vitest';
import { readStageRelations } from '../../../src/modules/content-library/facts/meetingSubjectFacts.js';
import { factRoles, type RoleTrial } from '../../../src/modules/meeting-notes/scope/factRoles.js';
import { factRoleStudy } from '../../../scripts/knowledge/meeting-fact-roles.js';

const workspace = 'w',
  names = ['星河书社', '东湾剧团'];
const rows = [
  ['样书', '音响'],
  ['音响', '样书'],
  ['样书', '音响'],
  ['样书', '音响'],
];
const utter = (id: number, j: number) => '第' + id + '期已经交付' + rows[id - 1][j] + '请签收';
const docs = rows.map((_, i) => ({
  workspace,
  id: String(i + 1),
  when: String(i + 1),
  day: '2025-01-0' + (i + 1),
  text: [utter(i + 1, 0), utter(i + 1, 1)].join('\n\n'),
}));
const facts = docs.flatMap((d, i) =>
  rows[i].map((object, j) => ({
    workspaceId: workspace,
    meetingId: d.id,
    id: d.id + '-' + j,
    subject: names[j],
    predicate: '交付',
    object,
    quote: utter(i + 1, j),
    turns: [j + 1],
    createdAt: d.when + 'a',
  })),
);
const actions = docs.map((d) => ({
  workspace,
  meeting: d.id,
  key: 'mn.commitment:' + d.id,
  turns: [1],
  quote: utter(+d.id, 0),
  at: d.when + 'a',
  kind: 'commitment' as const,
}));
const catalog = ['p', 'q'].map((id) => ({
  workspace,
  id,
  status: 'active',
  kind: 'project' as const,
  name: id,
  createdAt: '0',
}));
const refs = docs.map((d) => ({
  meetingId: d.id,
  scopeId: d.id === '2' ? 'q' : 'p',
  kind: 'project',
  boundAt: d.when + 'b',
}));
const input: RoleTrial = {
  workspace,
  docs,
  refs,
  catalog,
  facts,
  actions,
  runs: new Map(docs.map((d) => [d.id, d.when + 'c'])),
  deny: new Set(),
};
const encode = async (xs: string[]) =>
  xs.map((s) => [
    s.includes(names[0]) ? [1, 0] : s.includes(names[1]) ? [0, 1] : s.includes('样书') ? [1, 0] : [0, 1],
  ]);
const trial = async (patch: Partial<RoleTrial> = {}) =>
  (await factRoles({ ...input, ...patch }, encode)).first.find((x) => x.meeting === '4')!;
it('reads only original current Stage triples with visible assets and the source clock', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readStageRelations(db, '', ['4']);
  await readStageRelations(db, 'w', []);
  expect(db.query).not.toHaveBeenCalled();
  await readStageRelations(db, 'w', ['4']);
  const [sql, args] = db.query.mock.calls[0];
  expect(args).toEqual(['w', ['4']]);
  for (const x of [
    'a.workspace_id=$1',
    'a.id=ANY($2',
    'a.is_deleted IS NOT TRUE',
    'a.is_hidden IS NOT TRUE',
    "a.metadata->>'archived' IS DISTINCT FROM 'true'",
    "a.confidentiality IN ('public','internal')",
    "f.context->>'source'='staged'",
    "f.context->>'meetingId'=a.id",
    'f.is_current IS TRUE',
    'f.superseded_by IS NULL',
    "f.context->'anchorTurns'",
    'f.created_at AT TIME ZONE',
    'f.subject',
    'f.predicate',
    'f.object',
  ])
    expect(sql).toContain(x);
  expect(sql).not.toMatch(/content_entities|UPDATE |INSERT |mn_scope/);
});
it('distinguishes who delivered which item when the sets of names and objects are identical', async () => {
  const r = await trial();
  expect(r.project.subject).toBeUndefined();
  expect(r.project.work).toBeUndefined();
  expect(r.project.unpaired).toBeUndefined();
  expect(r.project.paired).toBe('p');
  expect(r.project.rotated).toBe('q');
  expect(r.project.corroborated).toBe('p');
  expect(r.project.action).toBe('p');
  expect(r.literal).toBe(0);
});
it('can retrieve a single independent project but never confirm it twice through meeting versions', async () => {
  const r = await trial({ docs: docs.map((d) => ({ ...d, family: d.id === '3' ? '1' : d.id })) });
  expect(r.project.paired).toBe('p');
  expect(r.project.corroborated).toBeUndefined();
});
it('checks quotation agreement independently from a second source and fails closed without either', async () => {
  const semantic = async (xs: string[]) =>
    encode(
      xs.map((s) => {
        if (!s.includes('期已经')) return s;
        const reversed = s.startsWith('第2');
        return names[Number(s.includes('样书') === reversed)];
      }),
    );
  const r = await factRoles(input, semantic);
  // Both exposures contain the same unordered sets. One channel alone cannot attest to the other.
  expect(r.first.at(-1)?.project.crossChecked).toBeUndefined();
  const distinct = async (xs: string[]) =>
    encode(xs.map((s) => (s.includes('期已经') ? names[Number(s.startsWith('第2'))] : s)));
  expect((await factRoles(input, distinct)).first.at(-1)?.project.crossChecked).toBe('p');
  expect(
    (await factRoles({ ...input, docs: docs.filter((d) => d.id !== '3') }, distinct)).first.at(-1)?.project
      .crossChecked,
  ).toBeUndefined();
});
it('does not count identical source statements from distinct documents as independent support', async () => {
  const r = await trial({
    docs: docs.map((d) => (d.id === '3' ? { ...d, text: docs[0].text + '。其他会务安排' } : d)),
    facts: facts.map((f) => (f.meetingId === '3' ? { ...f, quote: utter(1, f.turns[0] - 1) } : f)),
  });
  expect(r.project.paired).toBe('p');
  expect(r.project.corroborated).toBeUndefined();
});
it('compares the paired record to both an unpaired and shuffled record on the same meeting', async () => {
  const r = await factRoleStudy(input, { first: [], back: [] }, encode);
  expect(r.first.unpairedChange.comparable).toBe(0);
  expect(r.first.change.changed).toBe(2);
  expect(r.first.change.correct).toBe(2);
  expect(r.first.change.broken).toBe(0);
});
it('excludes ambiguous project families, rejected choices and the target from support', async () => {
  expect((await trial({ refs: refs.filter((x) => x.scopeId === 'p') })).project.paired).toBeUndefined();
  expect((await trial({ deny: new Set(['4:p']) })).project.paired).toBeUndefined();
  const changed = refs.map((r) => (r.meetingId === '4' ? { ...r, scopeId: 'q' } : r));
  expect((await trial({ refs: changed })).project.paired).toBe('p');
  const r = await trial({ refs: [...refs, { ...refs[0], scopeId: 'q' }] });
  expect(r.project.corroborated).toBeUndefined();
});
it('checks claim clocks, source day, directory, binding time and tenant separately', async () => {
  for (const patch of [
    { docs: docs.map((d) => (d.id === '2' ? { ...d, workspace: 'other' } : d)) },
    { docs: docs.map((d) => (d.id === '2' ? { ...d, day: docs[3].day } : d)) },
    { docs: docs.map((d) => (d.id === '2' ? { ...d, when: '5' } : d)) },
    { facts: facts.map((f) => (f.meetingId === '2' ? { ...f, createdAt: '4' } : f)) },
    { catalog: catalog.map((s) => (s.id === 'q' ? { ...s, createdAt: '4' } : s)) },
    { refs: refs.map((r) => (r.meetingId === '2' ? { ...r, boundAt: '4' } : r)) },
  ])
    expect((await trial(patch)).project.paired).toBeUndefined();
});
it('does not use a late target frame in the first pass, but can use it on backfill', async () => {
  const report = await factRoles(
    { ...input, facts: facts.map((f) => (f.meetingId === '4' ? { ...f, createdAt: '5' } : f)) },
    encode,
  );
  expect(report.first.some((x) => x.meeting === '4')).toBe(false);
  expect(report.back.find((x) => x.meeting === '4')?.project.paired).toBe('p');
  expect((await factRoles({ ...input, runs: new Map() }, encode)).first).toEqual([]);
});
it('requires the right turn for each role and for each overlapping action', async () => {
  const result = await factRoles({ ...input, facts: facts.map((f) => ({ ...f, turns: [99] })) }, encode);
  expect(result.back).toEqual([]);
  const r = await trial({ actions: actions.map((a) => ({ ...a, turns: [2] })) });
  expect(r.project.action).toBeUndefined();
  expect(r.project.paired).toBe('p');
});
it('does not infer a role effect from a single subject, or reuse a copied quote', async () => {
  const r = await trial({ facts: facts.filter((f) => f.turns[0] === 1) });
  expect(r.project.rotated).toBeUndefined();
  const copied = await trial({
    docs: docs.map((d) => (d.id === '1' ? { ...d, text: docs[3].text + '。补充' } : d)),
    facts: facts.map((f) => (f.meetingId === '1' ? { ...f, quote: utter(4, f.turns[0] - 1) } : f)),
  });
  expect(copied.project.corroborated).toBeUndefined();
});
it('rejects wrong dimension and nonfinite embeddings', async () => {
  await expect(factRoles(input, async (xs) => xs.map((_, i) => [i ? [1, 0] : [1]]))).rejects.toThrow();
  await expect(factRoles(input, async (xs) => xs.map(() => [[NaN]]))).rejects.toThrow();
});
it('compares encoders on the same available meetings and never upgrades a one-sided attribution', async () => {
  const controls = { first: [], back: [] };
  const empty = async (xs: string[]) => xs.map(() => [[1, 0]]);
  const a = await factRoleStudy(input, controls, encode, encode);
  expect(a.first.consensus?.paired.total).toBe(a.first.paired.total);
  const b = await factRoleStudy(input, controls, encode, empty);
  expect(b.first.consensus?.paired.total).toBe(0);
  expect(b.first.paired.total).toBeGreaterThan(0);
  expect(b.first.consensus?.crossChecked.gain.covered).toBe(0);
});
it('separates projects from counterparties and grades only gains with anonymous output', async () => {
  const clients = catalog.map((s) => ({ ...s, id: 'c' + s.id, kind: 'client' as const }));
  const r = await factRoleStudy(
    {
      ...input,
      catalog: [...catalog, ...clients],
      refs: [...refs, ...refs.map((x) => ({ ...x, scopeId: 'c' + x.scopeId, kind: 'client' }))],
    },
    { first: [{ meeting: '4', scope: 'p' }], back: [] },
    encode,
  );
  expect(r.first.paired.gain.covered).toBe(1);
  expect(r.first.paired.gain.client.hit).toBe(1);
  expect(r.first.paired.gain.project.hit).toBe(1);
  expect(r.first.change.correct).toBe(2);
  expect(JSON.stringify(r)).not.toContain(names[0]);
  expect(JSON.stringify(r)).not.toContain('样书');
});
