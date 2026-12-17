import { dialogueSubjects } from '../../../scripts/knowledge/meeting-dialogue-subjects.js';
import { it, expect, vi } from 'vitest';
import {
  slottedRank,
  dialogueStudy,
  dialoguePairs,
  readDialogue,
  type DialogueInput,
} from '../../../scripts/knowledge/meeting-dialogue-paths.js';

it('keeps unpaired ranks fixed even if paired scores have another scale', () => {
  const all = new Map([
    ['A', 0.95],
    ['B', 0.9],
    ['C', 0.8],
  ]);
  const duo = new Map([
    ['A', 0.02],
    ['C', 0.03],
  ]);
  expect(['A', 'B', 'C'].map((k) => slottedRank(all, duo, k))).toEqual([3, 2, 1]);
  duo.set('C', 0.02);
  expect(slottedRank(all, duo, 'A')).toBe(3);
  expect(slottedRank(all, duo, 'C')).toBe(3);
});
const workspace = 'w';
const entry = (id: string, i: number) => ({
  workspace,
  id,
  day: '2025-03-0' + i,
  when: '2025-03-0' + i + 'T00:00:00.000000Z',
  text: '独立原文' + id,
});
const a = entry('a', 1),
  b = entry('b', 2),
  t = entry('t', 3);
const fact = (before: string, after: string) => ({ newCognition: [{ before, after, trigger: '原因' }] });
const snap = (m: typeof a, analysis: unknown) => ({
  workspace,
  meeting: m.id,
  at: m.when,
  first: true,
  last: true,
  analysis,
});
const ref = (m: typeof a, scopeId: string) => ({
  meetingId: m.id,
  scopeId,
  kind: 'project',
  boundAt: m.when,
});
function fixture(): DialogueInput {
  return {
    workspace,
    docs: [a, b, t],
    nodes: [],
    edges: [],
    runs: new Map(),
    deny: new Set<string>(),
    catalog: ['one', 'two'].map((id) => ({
      id,
      name: id,
      kind: 'project',
      workspace,
      status: 'active',
      createdAt: '2024-01-01T00:00:00.000000Z',
    })),
    refs: [ref(a, 'one'), ref(b, 'two'), ref(t, 'one')],
    records: [
      snap(a, fact('原来甲', '后来乙')),
      snap(b, fact('原来乙', '后来甲')),
      snap(t, fact('开始甲', '改成乙')),
    ],
  };
}
const encode = async (xs: string[]) =>
  xs.map((x) => [x.endsWith('甲') ? [1, 0.1] : x.endsWith('乙') ? [0, 1] : [1, 1]]);
const run = (input: DialogueInput) => dialogueStudy(input, { first: [], back: [] }, encode);

it('keeps the response with its own claim and separates a change from its trigger', () => {
  const rows = dialoguePairs({
    crossView: [
      { claim: '提前交付', responses: [{ text: '还要验收', stance: 'against' }] },
      { claim: '没有回应', responses: [] },
    ],
    newCognition: [{ before: '原先可用', after: '尚未通过', trigger: '提交复核' }],
  });
  expect(rows).toEqual([
    { kind: 'exchange', left: '提前交付', right: '还要验收' },
    { kind: 'revision', left: '原先可用', right: '尚未通过' },
  ]);
});
it('does not splice incomplete or malformed pairs from adjacent issues', () => {
  expect(
    dialoguePairs({
      crossView: [{ claim: '甲方主张' }, { responses: [{ text: '这是另一议题' }] }],
      newCognition: [
        { after: '尚未通过' },
        { before: '原先可用' },
        { before: '同一决定', after: '同一决定' },
      ],
      summary: { scqa: { question: '怎么做' } },
    }),
  ).toEqual([]);
  expect(dialoguePairs({ crossView: [null, { responses: 'unknown' }], newCognition: false })).toEqual([]);
});
it('distinguishes matching trajectories from their reverse with the same topic words', async () => {
  const res = await run(fixture());
  expect(res.first.parallel.gain.project).toMatchObject({ hit: 1, conflict: 1 });
  expect(res.first.reversed.gain.project).toMatchObject({ hit: 0, conflict: 2 });
  expect(res.first.guarded.gain.project).toMatchObject({ hit: 1, conflict: 0 });
});
it('never promotes the next labelled source when the best has missing, late or vetoed history', async () => {
  for (const change of [
    { refs: [ref(b, 'two'), ref(t, 'one')] },
    { deny: new Set(['t:one']) },
    { refs: [{ ...ref(a, 'one'), boundAt: t.when }, ref(b, 'two'), ref(t, 'one')] },
  ]) {
    const r = await run({ ...fixture(), ...change });
    expect(r.first.parallel.gain.project.hit).toBe(0);
    expect(r.first.parallel.gain.project.conflict).toBeLessThanOrEqual(1);
  }
});
it('leaves targets with no eligible prior passage out of first, keeps last only for backfill', async () => {
  const x = fixture();
  x.records[2].first = false;
  const r = await run(x);
  expect(r.first.available).toBe(2);
  expect(r.back.available).toBe(3);
  expect(r.first.parallel.gain.project.hit).toBe(0);
  expect(r.back.parallel.gain.project.hit).toBe(2);
});
it('does not let a same-meeting edition or a different workspace cast a vote', async () => {
  const x = fixture();
  x.docs = [
    { ...a, family: 'family' },
    { ...t, family: 'family' },
    { ...b, workspace: 'other' },
  ];
  expect((await run(x)).back.parallel.gain.covered).toBe(0);
});
it('rejects stale or ambiguous snapshots and encoder shape errors', async () => {
  const x = fixture();
  x.records.push(x.records[0]);
  x.records[1].at = a.when;
  expect((await run(x)).back.available).toBe(1);
  await expect(dialogueStudy(fixture(), { first: [], back: [] }, async () => [])).rejects.toThrow();
});
it('holds the first and last success fixed before checking metadata and workspace', async () => {
  const query = vi.fn(async () => ({ rows: [] }));
  await readDialogue({ query }, 'w', ['a']);
  const [sql, args] = query.mock.calls[0] as unknown as [string, unknown[]];
  expect(args).toEqual(['w', ['a']]);
  expect(sql.indexOf('row_number()')).toBeLessThan(sql.indexOf('failedGroups'));
  for (const s of [
    'workspace_id=$1',
    'is_hidden',
    'is_deleted',
    'archived',
    'confidentiality',
    'runId',
    'written',
    'failedGroups',
  ])
    expect(sql).toContain(s);
});

it('holds the labels and old relation quotes outside retrieval and compares the change itself', async () => {
  const x = fixture();
  x.nodes = x.docs.map((d) => ({ meeting: d.id, key: 'mn.decision:' + d.id, workspace, at: d.when }));
  x.edges = [
    {
      workspace,
      meeting: t.id,
      id: 'old',
      rel: 'based_on',
      from: 'mn.decision:t',
      to: 'mn.decision:a',
      quote: t.text,
      turns: [1],
      at: t.when,
    },
  ];
  const r = await run(x);
  expect(r.recall).toMatchObject({
    n: 1,
    eligible: 1,
    totals: {
      body: { one: 0, five: 1 },
      parallel: { one: 1 },
      change: { one: 1 },
      reversed: { one: 0 },
      combined: { one: 1 },
    },
  });
  expect((await run({ ...x, refs: [] })).recall).toEqual(r.recall);
  const missing = await run({ ...x, records: x.records.slice(1) });
  expect(missing.recall.eligible).toBe(0);
  expect(missing.full).toMatchObject({
    n: 1,
    eligible: 1,
    totals: { body: { five: 1 }, fallback: { five: 1 } },
  });
  const blank = await run({ ...x, records: [] });
  expect(blank.full.totals.fallback).toEqual(blank.full.totals.body);
  expect(blank.full.totals.slots).toEqual(blank.full.totals.body);
  expect((await run({ ...x, edges: [] })).back).toEqual(r.back);
});
it('does not borrow an identity from an unlabelled copy or skip conflicts on a copy lacking analysis', async () => {
  const x = fixture();
  const copy = { ...a, id: 'copy' };
  x.docs.push(copy);
  x.refs.push(ref(copy, 'two'));
  const r = await run(x);
  expect(r.first.parallel.gain.covered).toBe(0);
});
it('requires raw support in both meetings for a repeated related party', async () => {
  const x = fixture();
  x.catalog.push({
    workspace,
    id: 'org',
    kind: 'client',
    name: '星禾馆',
    status: 'active',
    createdAt: '2024',
  });
  x.docs = x.docs.map((d) => (d.id === 't' ? { ...d, text: d.text + '星禾馆' } : d));
  x.records = [snap(a, fact('星禾馆甲', '后来乙')), snap(t, fact('星禾馆甲', '改成乙'))];
  const res = await run(x);
  expect(res.first.named.gain.client.unknown).toBe(1);
  expect(res.first.repeated.gain.covered).toBe(0);
  x.docs[0] = { ...a, text: a.text + '星禾馆' };
  expect((await run(x)).first.repeated.gain.covered).toBe(1);
});
it('uses exact pairs with no same-subject vote for a missing quotation or a future source', async () => {
  const x = fixture();
  x.records[0].at = t.when;
  expect((await run(x)).first.parallel.gain.project.hit).toBe(0);
  const spy = vi.fn(encode);
  x.records.push({ ...snap(a, fact('其他空间甲', '其他空间乙')), workspace: 'else' });
  await dialogueStudy(x, { first: [], back: [] }, spy);
  expect(spy.mock.calls.flat(2)).not.toContain('其他空间甲');
});

function names() {
  const x = fixture();
  x.docs = x.docs.map((m) => ({ ...m, text: m.text + '。星禾馆负责交付展板。' }));
  const records = x.docs.map((m) =>
    snap(m, { ...fact('星禾馆甲', '展板乙'), _generated: { runId: 'run' + m.id } }),
  );
  const endpoints = x.docs.map((m) => ({
    workspaceId: workspace,
    meetingId: m.id,
    id: 'f' + m.id,
    entityType: 'company' as const,
    quote: '星禾馆负责交付展板。',
    createdAt: m.when,
    side: 'subject' as const,
    name: '星禾馆',
    entity: 'e',
    turns: [1],
  }));
  const facts = endpoints.map((e) => ({
    ...e,
    runId: 'run' + e.meetingId,
    subject: e.name,
    predicate: '负责',
    object: '展板',
  }));
  const catalog = [
    { id: 'org', workspace, name: '星禾馆', kind: 'client' as const, status: 'active', createdAt: t.when },
  ];
  const refs = x.docs.map((d) => ({ meetingId: d.id, kind: 'client', scopeId: 'org' }));
  return { ...x, records, endpoints, facts, catalog, refs };
}
it('freezes typed names without the directory or target labels and separates late identities', () => {
  const x = names();
  const res = dialogueSubjects(x);
  expect(res.first.shared).toMatchObject({ meetings: 2, hit: 2, late: 2, unknown: 0, unresolved: 0 });
  expect(res.back.shared).toMatchObject({ meetings: 3, hit: 3, late: 0 });
  expect(res.first.shared).toMatchObject({ lateHit: 2, hitScopes: 1, topHits: 2 });
  expect(res.back.shared.lateHit).toBe(0);
  expect(dialogueSubjects({ ...x, catalog: [], refs: [] }).first.shared).toMatchObject({
    meetings: 2,
    unresolved: 2,
    hit: 0,
  });
  expect(dialogueSubjects({ ...x, refs: [] }).back.shared.unknown).toBe(3);
});
it('requires the same entity, original speech, workspace and run on independent meetings', () => {
  const x = names();
  for (const c of [
    { ...x, docs: x.docs.map((m) => ({ ...m, family: 'single' })) },
    { ...x, docs: x.docs.map((m) => ({ ...m, text: '不同话题' + m.id })) },
    { ...x, endpoints: x.endpoints.map((e) => ({ ...e, entity: e.id })) },
    { ...x, endpoints: x.endpoints.map((e) => ({ ...e, workspaceId: 'else' })) },
    { ...x, facts: x.facts.map((f) => ({ ...f, runId: 'earlier' })) },
    { ...x, facts: x.facts.map((f) => ({ ...f, createdAt: '2999' })) },
  ])
    expect(dialogueSubjects(c).back.shared.meetings).toBe(0);
});
it('counts an explicit denial separately and does not learn from future or repeated quotations', () => {
  const x = names();
  x.deny = new Set(['b:org']);
  expect(dialogueSubjects(x).first.shared).toMatchObject({ excluded: 1, hit: 1 });
  expect(dialogueSubjects(x).back.distinct.meetings).toBe(0);
  x.records[0].at = t.when;
  x.records[1].at = t.when;
  expect(dialogueSubjects(x).first.shared.meetings).toBe(0);
});
