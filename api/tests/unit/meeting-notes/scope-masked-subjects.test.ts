import { expect, it } from 'vitest';
import { maskedSubjects, type MaskInput } from '../../../src/modules/meeting-notes/scope/maskedSubjects.js';
import { maskedStudy } from '../../../scripts/knowledge/meeting-masked-subjects.js';
const workspace = 'w',
  a = '潮汐剧场',
  b = '云图书社';
const doc = (id: string, name: string, act: string) => ({
  workspace,
  id,
  when: id,
  day: '2025-01-0' + id,
  family: id,
  text: name + '今年负责' + act + '并跟进第' + id + '期执行情况',
});
const docs = [
  doc('1', a, '舞台声场调整'),
  doc('2', b, '周刊编排'),
  doc('3', a, '灯光布置'),
  doc('4', a, '演员排练'),
];
const catalog = [a, b].map((name, i) => ({
  workspace,
  name,
  id: 's' + i,
  kind: 'client' as const,
  createdAt: '0',
  status: 'active',
}));
const input: MaskInput = {
  workspace,
  docs,
  catalog,
  runs: new Map(docs.map((d) => [d.id, d.id + 'b'])),
  receipts: new Set(),
  facts: [],
  reservations: [],
  deny: new Set(),
};
const encode = async (xs: string[]) => xs.map((s) => [s.includes('周刊') ? [0, 1] : [1, 0]]);
async function last(c = input, enc = encode) {
  const result = await maskedSubjects(c, enc);
  return result.first.find((x) => x.meeting === '4');
}
it('identifies an organization from masked contexts of independent meetings before consulting labels', async () => {
  const observed: string[] = [];
  const r = await last(input, async (xs) => {
    observed.push(...xs);
    return encode(xs);
  });
  expect(observed.length).toBeGreaterThan(0);
  expect(observed.join('')).not.toMatch(/潮汐剧场|云图书社/);
  expect(r).toMatchObject({ literal: { scope: 's0' }, recovered: true, confirmed: true, alternatives: 2 });
});
it('does not retrieve the winning identity from the query itself, copies, foreign rows or later evidence', async () => {
  for (const change of [
    { when: '5' },
    { day: '2025-01-04' },
    { workspace: 'else' },
    { family: '4' },
    { text: docs[3].text },
  ]) {
    const c = { ...input, docs: docs.map((d) => (d.id === '3' ? { ...d, ...change } : d)) };
    expect((await last(c))?.confirmed).toBe(false);
  }
  expect(
    (await last({ ...input, docs: docs.map((d) => (d.id === '3' ? { ...d, family: '1' } : d)) }))?.confirmed,
  ).toBe(false);
});
it('abstains on tied or wrong business evidence, a single candidate and an explicitly rejected name', async () => {
  expect((await last(input, async (xs) => xs.map(() => [[1, 0]])))?.recovered).toBe(false);
  expect((await last({ ...input, docs: [...docs.slice(0, 3), doc('4', a, '周刊编排')] }))?.recovered).toBe(
    false,
  );
  expect((await last({ ...input, catalog: catalog.slice(0, 1) }))?.recovered).toBe(false);
  expect(await last({ ...input, deny: new Set(['4:s0']) })).toBeUndefined();
  expect(await last({ ...input, reservations: [{ name: a, owner: null }] })).toBeUndefined();
});
it('requires a trigger and an existing directory at first, reopens the cold start on backfill', async () => {
  const r = await maskedSubjects(
    { ...input, runs: new Map(), catalog: catalog.map((s) => ({ ...s, createdAt: '5' })) },
    encode,
  );
  expect(r.first).toEqual([]);
  expect(r.back.find((x) => x.meeting === '4')?.confirmed).toBe(true);
  expect((await last({ ...input, runs: new Map(), receipts: new Set(['4']) }))?.recovered).toBe(true);
});
it('requires independent grounded Stage witnesses to propose a missing party, never using names from the future', async () => {
  const facts = docs
    .filter((d) => ['1', '3'].includes(d.id))
    .map((d) => ({
      workspaceId: workspace,
      meetingId: d.id,
      id: d.id,
      entity: 'x',
      name: a,
      entityType: 'company' as const,
      side: 'subject' as const,
      turns: [1],
      quote: d.text,
      createdAt: d.when + 'a',
    }));
  const c = { ...input, facts, catalog: catalog.slice(1) };
  expect(await last(c)).toMatchObject({
    literal: { kind: 'client', name: a },
    recovered: true,
    confirmed: true,
    stage: true,
  });
  for (const patch of [
    { createdAt: '5' },
    { turns: [2] },
    { workspaceId: 'other' },
    { entity: 'other' },
    { quote: '内容无此段落' },
  ])
    expect(await last({ ...c, facts: [facts[0], { ...facts[1], ...patch }] })).toBeUndefined();
});
it('uses only distinct clean mentions, refuses overlapping labels, examples and equally prominent names', async () => {
  for (const text of [
    '仅提及潮汐剧场的方案',
    '<!-- 潮汐剧场今年负责灯光布置 -->',
    '潮汐剧场和云图书社共同开例会，并讨论下一步',
  ]) {
    expect(await last({ ...input, docs: [...docs.slice(0, 3), { ...docs[3], text }] })).toBeUndefined();
  }
  const extended = [...catalog, { ...catalog[0], id: 'c', name: '潮汐剧场东区', status: 'archived' }];
  expect(
    await last({
      ...input,
      catalog: extended,
      docs: [...docs.slice(0, 3), doc('4', '潮汐剧场东区', '灯光布置')],
    }),
  ).toBeUndefined();
});
it('grades frozen labels, reports coverage gains once and never exposes held-out text', async () => {
  const base = { first: [{ meeting: '4', scope: 's0' }], back: [] };
  const report = await maskedStudy(
    { ...input, refs: [{ meetingId: '4', scopeId: 's1', kind: 'client' }] },
    base,
    encode,
  );
  expect(report.first.confirmed.gain.covered).toBe(0);
  expect(report.back.confirmed.gain.client.conflict).toBe(1);
  expect(JSON.stringify(report)).not.toMatch(/剧场|编排|云图/);
});

const vote = (meetingId: string, scopeId = 's0') => ({
  workspace,
  meetingId,
  scopeId,
  kind: 'client',
  boundAt: meetingId + 'b',
  confirmed: true,
});
async function matched(feedback: ReturnType<typeof vote>[], c = input, enc = encode) {
  const result = await maskedSubjects({ ...c, feedback }, enc);
  return result.matches.first.find((r) => r.meeting === '4');
}
it('holds out target, same family, late and foreign feedback even when the name is mentioned', async () => {
  for (const row of [
    vote('4'),
    { ...vote('1'), boundAt: '4' },
    { ...vote('1'), workspace: 'foreign' },
    { ...vote('1'), kind: 'project' },
  ]) {
    expect(await matched([row])).toBeUndefined();
  }
  expect(
    await matched([vote('1')], {
      ...input,
      docs: docs.map((d) => (d.id === '1' ? { ...d, family: '4' } : d)),
    }),
  ).toBeUndefined();
  expect(await matched([vote('1')], { ...input, deny: new Set(['1:s0']) })).toBeUndefined();
  expect(await matched([vote('1'), vote('3')])).toMatchObject({ scope: 's0', two: true, contrast: false });
});
it('compares different outcomes on the same name instead of treating a mention as a positive', async () => {
  const refs = [vote('1', 's1'), vote('3')];
  const discriminate = async (xs: string[]) => xs.map((x) => [x.includes('舞台') ? [0, 1] : [1, 0]]);
  expect(await matched(refs, input, discriminate)).toMatchObject({ scope: 's0', two: false, contrast: true });
  expect(await matched(refs, input, encode)).toBeUndefined();
  expect(await matched([vote('1'), vote('3', 's1')], input, discriminate)).toBeUndefined();
  expect(
    await matched(
      refs,
      { ...input, docs: docs.map((d) => (d.id === '1' ? { ...d, family: '3' } : d)) },
      discriminate,
    ),
  ).toBeUndefined();
});
it('separates a same-name history match from a blind name recovery, including ties of literal counts', async () => {
  const tied = { ...input, docs: [...docs.slice(0, 3), doc('4', a, '演员排练及' + b + '书单制作')] };
  expect(await last(tied)).toBeUndefined();
  expect(await matched([vote('1'), vote('2', 's1')], tied)).toMatchObject({ scope: 's0' });
  expect(
    await matched([vote('1'), vote('2', 's1')], tied, async (xs) => xs.map(() => [[1, 0]])),
  ).toBeUndefined();
});

it('keeps the same candidate pool for a label frequency comparison without using name recovery', async () => {
  const c = { ...input, feedback: [vote('1'), vote('3', 's1')] };
  const r = await maskedSubjects(c, encode);
  expect(r.prior.first.find((x) => x.meeting === '4')).toMatchObject({ scope: 's0' });
  expect(r.matches.first.find((x) => x.meeting === '4')).toBeUndefined();
  expect((await maskedSubjects({ ...c, feedback: [vote('4')] }, encode)).prior.first).toEqual([]);
});
it('does not reveal a name occurring repeatedly in one local context or train on hidden sections', async () => {
  const texts: string[] = [];
  const d = { ...docs[3], text: a + '交给' + a + '工作人员的舞台搭建任务，<!-- 隐藏事项 -->明早验收' };
  const x = await last({ ...input, docs: [...docs.slice(0, 3), d] }, async (xs) => {
    texts.push(...xs);
    return encode(xs);
  });
  expect(x?.mentions).toBe(1);
  expect(texts.join('')).not.toMatch(/隐藏事项|潮汐剧场/);
});
it('holds back a missing timestamp, a future directory entry, and a veto while retaining historical comparisons', async () => {
  expect(await matched([{ ...vote('1'), boundAt: '' }])).toBeUndefined();
  expect(
    await matched([vote('1')], { ...input, catalog: catalog.map((s) => ({ ...s, createdAt: '4' })) }),
  ).toBeUndefined();
  expect(await matched([vote('1')], { ...input, deny: new Set(['4:s0']) })).toBeUndefined();
  expect(
    await matched([vote('1')], {
      ...input,
      docs: docs.map((d) => (d.id === '1' ? { ...d, day: 'bad' } : d)),
    }),
  ).toBeUndefined();
});
