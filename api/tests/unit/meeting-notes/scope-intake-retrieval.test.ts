import { it, expect, vi } from 'vitest';
import {
  prepareIntake,
  retrieveIntake,
  type IntakeCohort,
} from '../../../src/modules/meeting-notes/scope/intakeRetrieval.js';
import { intakeRetrievalStudy } from '../../../scripts/knowledge/meeting-intake-retrieval.js';
const workspace = 'w';
const docs = ['灯箱设计', '灯箱制版', '剧场演出', '灯箱验收'].map((title, i) => ({
  workspace,
  id: String(i),
  when: String(i + 1),
  title: '20251201_' + title + '.md',
  text: title + '\n\n' + ['开始设计海报灯箱', '确定海报灯箱图纸', '剧场新节目开演', '本月交付海报灯箱'][i],
}));
const catalog = [
  { workspace, id: 'p', kind: 'project' as const, status: 'active', name: '展陈', createdAt: '0' },
  { workspace, id: 'q', kind: 'project' as const, status: 'active', name: '演出', createdAt: '0' },
];
const refs = docs.map((d, i) => ({
  meetingId: d.id,
  kind: 'project',
  scopeId: i === 2 ? 'q' : 'p',
  boundAt: d.when + 'a',
}));
const input: IntakeCohort = {
  workspace,
  docs,
  catalog,
  refs,
  deny: new Set(),
  triggered: new Set(docs.map((d) => d.id)),
};
const encode = async (xs: string[]) =>
  xs.map((s) => {
    const a = s.includes('剧场')
      ? [0, 1, 0]
      : s.includes('制版') || s.includes('图纸')
        ? [0.95, 0, 0.3]
        : s.includes('设计')
          ? [1, 0, 0]
          : [1, 0, 0.05];
    return [a];
  });
const run = async (patch: Partial<IntakeCohort> = {}, first = true) => {
  const c = { ...input, ...patch };
  return retrieveIntake(c, await prepareIntake(c, encode), first).find((r) => r.meeting === '3')!;
};
it('uses reciprocal title-to-body retrieval and separates corroboration by another original meeting', async () => {
  const r = await run();
  expect(r.reciprocal).toEqual(['p']);
  expect(r.independent).toEqual(['p']);
  expect(r.witnesses).toEqual(['0', '1']);
  expect(
    (await run({ docs: docs.map((d) => (d.id === '1' ? { ...d, family: '0' } : d)) })).independent,
  ).toEqual([]);
});
it('never consults the target label or labels on other renditions of it', async () => {
  const same = docs.map((d) => (d.id === '0' ? { ...d, family: '3' } : d));
  const changed = refs.map((r) => (['0', '3'].includes(r.meetingId) ? { ...r, scopeId: 'q' } : r));
  expect(await run({ docs: same, refs: changed })).toEqual(await run({ docs: same }));
  expect((await run({ docs: same })).witnesses).not.toContain('0');
});
it('stops at an unlabelled nearest case, including censored labels and conflicting versions', async () => {
  for (const patch of [
    { refs: refs.slice(1) },
    { refs: refs.map((r, i) => (i ? r : { ...r, boundAt: '9' })) },
    { deny: new Set(['0:p']) },
    { refs: [...refs, { ...refs[0], scopeId: 'q' }] },
    {
      docs: docs.map((d) => (d.id === '1' ? { ...d, family: '0' } : d)),
      refs: refs.map((r, i) => (i === 1 ? { ...r, scopeId: 'q' } : r)),
    },
  ])
    expect((await run(patch)).reciprocal).toEqual([]);
});
it('requires the historical scope and trigger and never retries another label after target exclusion', async () => {
  for (const patch of [
    { catalog: catalog.map((s) => ({ ...s, createdAt: '4' })) },
    { triggered: new Set<string>() },
    { deny: new Set(['3:p']) },
    { catalog: catalog.map((s) => ({ ...s, workspace: 'z' })) },
    { catalog: catalog.map((s) => ({ ...s, status: 'archived' })) },
  ])
    expect((await run(patch)).reciprocal).toEqual([]);
  expect((await run({ triggered: new Set() }, false)).reciprocal).toEqual(['p']);
});
it('excludes simultaneous or later meetings on arrival even if a historical reference is backdated', async () => {
  const later = docs.map((d) => (d.id === '3' ? d : { ...d, when: '4' }));
  expect((await run({ docs: later })).reciprocal).toEqual([]);
  expect((await run({ docs: later }, false)).reciprocal).toEqual(['p']);
});
it('strips headers, comments and filenames before local inference and avoids other workspaces', async () => {
  const encodeSpy = vi.fn(encode);
  await prepareIntake(
    {
      ...input,
      docs: [
        { ...docs[0], text: '<!--伪造-->\n# 灯箱设计\n厂方正在复核展品' },
        { ...docs[1], workspace: 'x' },
      ],
    },
    encodeSpy,
  );
  const xs = encodeSpy.mock.calls.flatMap(([xs]) => xs);
  expect(xs.filter((x) => x.includes('灯箱设计'))).toHaveLength(1);
  expect(xs.join(' ')).not.toMatch(/伪造|20251201|\.md|灯箱制版/);
  expect(xs.join(' ')).toContain('厂方正在复核展品');
});
it('rejects identical body copies and an ambiguous top rank without ordering by database ID', async () => {
  const identical = docs.map((d) => (d.id === '0' ? { ...d, text: docs[3].text } : d));
  expect((await run({ docs: identical })).witnesses).not.toContain('0');
  const ties = await prepareIntake(input, async (xs) => xs.map(() => [[1, 0]]));
  expect(retrieveIntake(input, ties, true).find((d) => d.meeting === '3')!.reciprocal).toEqual([]);
  expect(() => retrieveIntake({ ...input, workspace: 'z' }, ties, true)).toThrow();
});
it('reports only anonymous counts and distinguishes conflicts and missing references from hits', async () => {
  const grade = (r: typeof refs) =>
    intakeRetrievalStudy({ ...input, refs: r }, { first: [], back: [] }, encode);
  const good = await grade(refs);
  expect(good.first.independent.gain.project.hit).toBe(1);
  expect((await grade(refs.slice(0, -1))).first.independent.gain.project.unknown).toBe(1);
  expect(
    (await grade(refs.map((r, i) => (i === 3 ? { ...r, scopeId: 'q' } : r)))).first.independent.gain.project
      .conflict,
  ).toBe(1);
  expect(JSON.stringify(good)).not.toMatch(/灯箱|展陈|海报/);
});

it('reads visible originals only, never falling back to an analysis title', async () => {
  const { readIntakeSources } = await import('../../../scripts/knowledge/meeting-intake-retrieval.js');
  const db = {
    query: vi.fn().mockResolvedValue({
      rows: [
        { id: '1', original: '导览筹备会', filename: '旧档.md', text: '资料' },
        { id: '2', filename: '98ac98765432ffee-展陈.md', text: '展板' },
        { id: '3', title: '生成标题' },
      ],
    }),
  };
  const m = await readIntakeSources(db, workspace, ['1', '2', '3']);
  expect(m.get('1')?.title).toBe('导览筹备会');
  expect(m.get('2')?.title).toBe('展陈.md');
  expect(m.get('3')?.title).toBe('');
  const [sql, vars] = db.query.mock.calls[0];
  expect(vars).toEqual([workspace, ['1', '2', '3']]);
  for (const x of [
    'a.workspace_id=$1',
    'a.id=ANY($2',
    'a.is_deleted IS NOT TRUE',
    'a.is_hidden IS NOT TRUE',
    "a.metadata->>'archived'",
    "a.confidentiality IN ('public','internal')",
    "a.metadata->>'originalTitle'",
  ])
    expect(sql).toContain(x);
  expect(sql).not.toMatch(/analysis|a\.title|mn_scope_members/);
});

it('intersects multiple clients across independent meetings without letting vetoes decide among rivals', async () => {
  const clients = ['a', 'b', 'c'].map((id) => ({ ...catalog[0], kind: 'client' as const, id }));
  const bindings = (xs: string[]) =>
    xs.map((scopeId, i) => ({ ...refs[i < 2 ? 0 : 1], kind: 'client', scopeId }));
  const c = { catalog: clients, refs: bindings(['a', 'b', 'c', 'a']) };
  expect((await run(c)).overlap).toEqual(['a']);
  expect((await run({ ...c, deny: new Set(['3:a']) })).overlap).toEqual([]);
  expect((await run({ ...c, refs: bindings(['a', 'b', 'a', 'b']), deny: new Set(['3:b']) })).overlap).toEqual(
    [],
  );
});
it('counts only prior labelled families as opportunities and applies opportunity scoring after choices', async () => {
  const a = await intakeRetrievalStudy(input, { first: [], back: [] }, encode);
  expect(a.first.history).toMatchObject({ known: 4, one: 2, two: 1 });
  expect(a.back.history).toMatchObject({ known: 4, one: 3, two: 3 });
  const later = await intakeRetrievalStudy(
    { ...input, refs: refs.map((r) => ({ ...r, boundAt: '9' })) },
    { first: [], back: [] },
    encode,
  );
  expect(later.first.history.one).toBe(0);
});
it('does not combine different renditions to fabricate a two-way winner', async () => {
  const same = { ...input, docs: docs.map((d) => (d.id === '1' ? { ...d, family: '0' } : d)) };
  const index = await prepareIntake(same, encode);
  index.pairs[3][0].cross = 1;
  index.pairs[0][3].cross = 0.25;
  index.pairs[3][1].cross = 0.25;
  index.pairs[1][3].cross = 1;
  expect(retrieveIntake(same, index, true).find((d) => d.meeting === '3')!.reciprocal).toEqual([]);
});

it('distinguishes delayed decisions from the lack of relevant earlier meetings without counting hindsight', async () => {
  const late = { ...input, refs: refs.map((r) => ({ ...r, boundAt: '9' })) };
  const result = await intakeRetrievalStudy(late, { first: [], back: [] }, encode);
  expect(result.first.body.total.covered).toBe(0);
  expect(result.immediate.history.one).toBe(2);
  expect(result.immediate.body.project.hit).toBe(2);
  expect(result.immediate.agreement.project.hit).toBe(2);
  const future = await intakeRetrievalStudy(
    { ...late, catalog: catalog.map((s) => ({ ...s, createdAt: '9' })) },
    { first: [], back: [] },
    encode,
  );
  expect(future.immediate.body.covered).toBe(0);
});
