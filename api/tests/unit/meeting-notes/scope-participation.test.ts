import { it, expect, vi } from 'vitest';
import {
  stageParticipation,
  type Sample,
  type Statement,
} from '../../../src/modules/meeting-notes/scope/stageParticipation.js';
import { participationStudy, readParticipation } from '../../../scripts/knowledge/meeting-participation.js';
const workspace = 'local';
const a = '朱雀展馆',
  b = '木棉设计社';
const catalog = [a, b].map((name, i) => ({
  id: 's' + i,
  name,
  kind: 'client' as const,
  workspace,
  status: 'active',
  createdAt: '0',
}));
const action = (id: string) => a + '负责筹办第' + id + '期灯展';
const report = (id: string) => b + '公布了去年第' + id + '季数据';
function doc(id: string) {
  return {
    workspace,
    id,
    day: '2025-02-0' + id,
    when: id,
    family: id,
    text: action(id) + '\n\n' + report(id),
  };
}
const docs = [
  doc('1'),
  doc('2'),
  doc('3'),
  { ...doc('4'), text: a + '负责排练' + '甲'.repeat(95) + b + '公布年度决算数据' },
];
const statements: Statement[] = docs.slice(0, 3).flatMap((d) =>
  [true, false].map((positive) => ({
    workspace,
    meeting: d.id,
    key: d.id + (positive ? 'a' : 'b'),
    quote: positive ? action(d.id) : report(d.id),
    kind: positive ? ('commitment' as const) : ('claim' as const),
    turns: [positive ? 1 : 2],
    at: d.id + 'a',
  })),
);
const sample: Sample = {
  workspace,
  docs,
  catalog,
  statements,
  facts: [],
  reservations: [],
  deny: new Set(),
  receipts: new Set(),
  runs: new Map(docs.map((d) => [d.id, d.id + 'b'])),
};
const encode = async (xs: string[]) => xs.map((x) => [x.includes('负责') ? [1, 0] : [0, 1]]);
const pick = async (c = sample, first = true) =>
  (await stageParticipation(c, encode))[first ? 'first' : 'back'].rows.find((x) => x.meeting === '4');
it('learns an action vs claim contrast from other independent meetings, with a reversed control', async () => {
  const r = await pick();
  expect(r).toMatchObject({ active: { scope: 's0' }, background: { scope: 's1' }, training: 3 });
  expect(r?.direct).toBeUndefined();
  const result = await stageParticipation(sample, encode);
  expect(result.first.paired).toMatchObject({ total: 1, correct: 1 });
  expect(result.back.paired).toMatchObject({ total: 3, correct: 3 });
  expect(result.first.rows.find((x) => x.meeting === '1')?.direct).toEqual({ meeting: '1', scope: 's0' });
  expect(result.first.rows.find((x) => x.meeting === '1')?.active).toBeUndefined();
});
it('rejects bad anchors, inaccessible evidence and conflicting labels for the same statement', async () => {
  for (const patch of [
    { workspace: 'foreign' },
    { turns: [2] },
    { quote: '编造的活动说明' },
    { at: '' },
    { at: '0' },
  ]) {
    const altered = statements.map((s) => (s.kind === 'commitment' ? { ...s, ...patch } : s));
    expect((await pick({ ...sample, statements: altered }))?.active).toBeUndefined();
  }
  const both = [
    ...statements,
    ...statements
      .filter((s) => s.kind === 'commitment')
      .map((s) => ({ ...s, key: s.key + 'c', kind: 'claim' as const })),
  ];
  expect((await pick({ ...sample, statements: both }))?.active).toBeUndefined();
});
it('holds out same-day results, future revisions, duplicate families and the query itself', async () => {
  const c = { ...sample, statements: statements.map((s) => ({ ...s, at: '5' })) };
  expect((await pick(c))?.active).toBeUndefined();
  expect((await pick(c, false))?.active).toEqual({ scope: 's0', meeting: '4' });
  for (const f of [{ day: docs[3].day }, { family: '4' }, { family: '1' }, { when: '5' }]) {
    const d = docs.map((x) => (x.id === '4' ? x : { ...x, ...f }));
    expect((await pick({ ...sample, docs: d }))?.active).toBeUndefined();
  }
});
it('suppresses equal results, repeated templates, exclusions and meetings without triggers', async () => {
  const tied = async (xs: string[]) => xs.map(() => [[1, 0]]);
  expect((await stageParticipation(sample, tied)).back.rows.every((x) => !x.active)).toBe(true);
  expect((await pick({ ...sample, deny: new Set(['4:s0']) }))?.active).toBeUndefined();
  expect(await pick({ ...sample, runs: new Map() })).toBeUndefined();
  expect((await pick({ ...sample, runs: new Map(), receipts: new Set(['4']) }))?.active).toMatchObject({
    scope: 's0',
  });
  const clone = docs.map((x) => (x.id === '4' ? x : { ...x, text: doc('1').text + '\n\n' + x.id }));
  expect(
    (
      await pick({
        ...sample,
        docs: clone,
        statements: statements.map((s) => ({ ...s, quote: s.kind === 'claim' ? report('1') : action('1') })),
      })
    )?.active,
  ).toBeUndefined();
});
it('requires distinct original quotations and one resolved target for direct evidence', async () => {
  const c = {
    ...sample,
    statements: [...statements, { ...statements[1], key: 'x', kind: 'decision' as const }],
  };
  expect((await stageParticipation(c, encode)).back.rows.find((x) => x.meeting === '1')?.direct).toEqual({
    meeting: '1',
    scope: 's0',
  });
  const altered = statements.map((s) => (s.kind === 'claim' ? { ...s, kind: 'decision' as const } : s));
  expect(
    (await stageParticipation({ ...sample, statements: altered }, encode)).back.rows.every((x) => !x.direct),
  ).toBe(true);
});
it('scores references only after selection, preserving baseline and hiding identities', async () => {
  const base = { first: [{ meeting: '4', scope: 's0' }], back: [] };
  const r = await participationStudy(
    { ...sample, refs: [{ meetingId: '4', scopeId: 's1', kind: 'client' }] },
    base,
    encode,
  );
  expect(r.first.active.gain.client.conflict).toBe(0);
  expect(r.back.active.gain.client.conflict).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/朱雀|木棉|灯展|s0|s1/);
});
it('limits staged quotes to original, visible versions in the authorized workspace', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readParticipation(db, '', []);
  expect(db.query).not.toHaveBeenCalled();
  await readParticipation(db, workspace, ['1']);
  for (const [sql, params] of db.query.mock.calls) {
    expect(params).toEqual([workspace, ['1']]);
    for (const key of [
      'workspace_id=$1',
      'a.is_hidden IS NOT TRUE',
      'a.is_deleted IS NOT TRUE',
      'a.confidentiality',
      'archived',
      'anchor_turns',
      'updated_at',
      'created_at',
    ])
      expect(sql).toContain(key);
    expect(sql).not.toMatch(/mn_scope_members|INSERT |UPDATE |DELETE /);
  }
});

it('changes the focus inside a shared sentence and compares the competing actor on exactly the same meetings', async () => {
  const text = b + '只提供参考，' + a + '确定承办展览。';
  const observed: string[] = [];
  const encoder = async (xs: string[]) => {
    observed.push(...xs);
    return xs.map((s) => [s.includes('□确定承办') || s.includes('交给□处理') ? [1, 0] : [0, 1]]);
  };
  const held = { ...sample, docs: [{ ...docs[3], text }], statements: [] };
  const r = await stageParticipation(held, encoder);
  expect(r.first.rows[0]).toMatchObject({
    focus: { scope: 's0' },
    other: { scope: 's1' },
    leading: { scope: 's1' },
  });
  expect(observed).toContain('其他机构只提供参考,□确定承办展览');
  expect(observed).toContain('□只提供参考,其他机构确定承办展览');
  expect(r.focusTest.pairs).toBe(24);
  expect(
    (await stageParticipation({ ...held, deny: new Set(['4:s0']) }, encoder)).first.rows[0].focus,
  ).toBeUndefined();
});
it('never compares actors across sentences or kinds and declines ambiguous winners', async () => {
  const q = docs[3];
  const named = a + '确定承办展览。' + b + '只提供参考。';
  const input = { ...sample, docs: [{ ...q, text: named }], statements: [] };
  expect((await stageParticipation(input, encode)).first.rows[0].focus).toBeUndefined();
  const same = { ...input, docs: [{ ...q, text: named.replace('。', '，') }] };
  const rank = async (xs: string[]) =>
    xs.map((x) => [x.includes('□确定承办') || x.includes('交给□处理') ? [1, 0] : [0, 1]]);
  expect((await stageParticipation(same, encode)).first.rows[0].focus).toBeUndefined();
  expect(
    (
      await stageParticipation(
        { ...same, catalog: [catalog[0], { ...catalog[1], kind: 'project' as const }] },
        rank,
      )
    ).first.rows[0].focus,
  ).toBeUndefined();
});

it('measures false forced choices on both-active and neither-active controls, and suppresses weak margins', async () => {
  const d = { ...docs[3], text: b + '只提供参考，' + a + '确定承办展览。' };
  const encoder = async (xs: string[]) =>
    xs.map((s) => [
      s.includes('□确定承办') || s.includes('交给□处理') || s.includes('□和其他机构') ? [1, 0] : [0, 1],
    ]);
  const r = await stageParticipation({ ...sample, docs: [d], statements: [] }, encoder);
  expect(r.focusTest).toMatchObject({ nullPairs: 16 });
  expect(r.focusTest.falseChoices).toBeGreaterThan(0);
  expect(r.focusTest.falseStrong).toBe(0);
  expect(r.first.rows[0].focus).toBeDefined();
  expect(r.first.rows[0].strong).toBeUndefined();
});

it('keeps project comparison separate from same-sentence institutional role scoring', async () => {
  const c = {
    ...sample,
    catalog: catalog.map((s) => ({ ...s, kind: 'project' as const })),
    docs: [{ ...docs[3], text: b + '只是参照，今天推进' + a + '。' }],
    statements: [],
  };
  const seen: string[] = [];
  const r = await stageParticipation(c, async (xs) => {
    seen.push(...xs);
    return xs.map((x) => [x.includes('推进□') || x.includes('□先启动') ? [1, 0] : [0, 1]]);
  });
  expect(r.projectTest).toMatchObject({ pairs: 12, nullPairs: 8 });
  expect(seen).toContain('其他项目只是参照,今天推进□');
  expect(seen).not.toContain('其他机构只是参照,今天推进□');
  expect(r.first.rows[0].focus).toMatchObject({ scope: 's0' });
});

it('measures the candidate ceiling before role selection without treating wrong or unconfirmed names as verified', async () => {
  const bad = { ...docs[3], text: a + '负责组织开幕式' };
  const extra = { ...doc('5'), id: '5', text: '只有参会日期和地点' };
  const c = {
    ...sample,
    docs: [...docs.slice(0, 3), bad, extra],
    refs: [
      { meetingId: '4', scopeId: 's1', kind: 'client' },
      { meetingId: '2', scopeId: 's0', kind: 'client' },
    ],
  };
  const r = await participationStudy(c, { first: [{ meeting: '1', scope: 's0' }], back: [] }, encode);
  expect(r.first.opportunity).toMatchObject({
    baseline: 1,
    possible: 4,
    supported: 1,
    conflict: 1,
    unknown: 1,
    noTrigger: 1,
    noCandidate: 0,
  });
  expect(r.back.opportunity).toMatchObject({
    baseline: 0,
    possible: 4,
    supported: 1,
    conflict: 1,
    unknown: 2,
    noTrigger: 0,
    noCandidate: 1,
  });
});
