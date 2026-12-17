import { expect, it } from 'vitest';
import {
  conditionalRanks,
  groundedActions,
  type Sample,
} from '../../../src/modules/meeting-notes/scope/conditionalRanking.js';
import { prepareIntake } from '../../../src/modules/meeting-notes/scope/intakeRetrieval.js';
import { rankingStudy } from '../../../scripts/knowledge/meeting-conditional-ranking.js';
const workspace = 'w';
const docs = Array.from({ length: 25 }, (_, i) => ({
  workspace,
  id: String(i),
  when: i === 24 ? '4' : '1',
  title: (i % 2 ? '剧场' : '灯箱') + '安排' + i,
  text: (i % 2 ? '剧场演出' : '灯箱交付') + '事项' + i,
}));
const catalog = ['灯箱', '剧场', '甲方', '乙方'].map((name, i) => ({
  name,
  id: name,
  kind: i < 2 ? ('project' as const) : ('client' as const),
  workspace,
  status: 'active',
  createdAt: '0',
}));
const refs = docs.flatMap((d, i) =>
  [catalog[i % 2], catalog[2 + (i % 4 >= 2 ? 1 : 0)]].map((s) => ({
    meetingId: d.id,
    kind: s.kind,
    scopeId: s.id,
    boundAt: '2',
  })),
);
const input: Sample = {
  workspace,
  docs,
  catalog,
  refs,
  triggered: new Set(['24']),
  deny: new Set(),
  runs: new Map([['24', '5']]),
  nodes: new Map([['24', [{ key: 'd', originalAction: true, quote: docs[24].text }]]]),
  anchors: [{ workspace, meeting: '24', key: 'd', turns: [1], at: '5' }],
};
const encode = async (xs: string[]) =>
  xs.map((t) => [t.includes('灯箱') ? [1, 0] : t.includes('剧场') ? [0, 1] : [0.7, 0.7]]);
async function run(c = input, first = true) {
  const idx = await prepareIntake(c, encode);
  return (await conditionalRanks(c, idx, first, encode)).find((r) => r.meeting === '24')!;
}
it('compares projects inside the same client without knowing the query client', async () => {
  const r = await run();
  expect(r.project).toMatchObject({
    ranked: '灯箱',
    tested: '灯箱',
    matched: '灯箱',
    name: '灯箱',
    work: '灯箱',
  });
  expect(r.client.ranked).toBeUndefined();
  expect(r.project.exceedances).toBe(0);
});
it('does not learn from a target, a future label, a simultaneous source or another workspace', async () => {
  for (const c of [
    { ...input, refs: refs.map((r) => ({ ...r, boundAt: '4' })) },
    { ...input, docs: docs.map((d) => ({ ...d, when: '4' })) },
    { ...input, docs: docs.map((d) => ({ ...d, workspace: d.id === '24' ? workspace : 'out' })) },
    { ...input, docs: docs.map((d) => ({ ...d, family: 'same' })) },
  ]) {
    const r = await run(c);
    expect(r.project.ranked).toBeUndefined();
    expect(r.project.name).toBe('灯箱');
  }
  const changed = refs.map((r) => (r.meetingId === '24' ? { ...r, scopeId: '剧场' } : r));
  expect(await run({ ...input, refs: changed })).toEqual(await run());
});
it('withholds when versions disagree, rejects do not create a runner-up and labels cannot cross kinds', async () => {
  const r = await run({ ...input, docs: docs.map((d, i) => ({ ...d, family: String(Math.floor(i / 2)) })) });
  expect(r.project.ranked).toBeUndefined();
  const veto = await run({ ...input, deny: new Set(['24:灯箱']) });
  expect(veto.project.name).toBeUndefined();
  expect(veto.project.ranked).toBeUndefined();
  expect(
    (await run({ ...input, refs: refs.map((r) => ({ ...r, kind: 'client' })) })).project.ranked,
  ).toBeUndefined();
});
it('uses only independently supported families and real within-client contrasts', async () => {
  const r = await run({ ...input, refs: refs.filter((r) => r.kind === 'project') });
  expect(r.project.ranked).toBe('灯箱');
  expect(r.project.matched).toBeUndefined();
  const single = await run({
    ...input,
    docs: docs.map((d, i) => ({ ...d, family: i % 2 ? 'b' : i === 24 ? 't' : 'a' })),
  });
  expect(single.project.ranked).toBeUndefined();
});
it('separates late, amended or unlocatable actions from raw inputs', async () => {
  expect(groundedActions(input, true).get('24')).toBe(docs[24].text);
  for (const patch of [{ turns: [2] }, { at: '6' }, { workspace: 'else' }, { at: '2' }]) {
    const c = { ...input, anchors: [{ ...input.anchors[0], ...patch }] };
    expect(groundedActions(c, true).size).toBe(0);
    expect((await run(c)).project.work).toBeUndefined();
  }
  expect(groundedActions({ ...input, anchors: [{ ...input.anchors[0], at: '6' }] }, false).size).toBe(1);
});
it('does not promote a competing project after veto, or a directory unavailable at arrival', async () => {
  expect(
    (await run({ ...input, catalog: catalog.map((s) => ({ ...s, createdAt: '4' })) })).project.name,
  ).toBeUndefined();
  expect(await run({ ...input, triggered: new Set() })).toBeUndefined();
  expect((await run({ ...input, triggered: new Set() }, false)).project.tested).toBe('灯箱');
});
it('scores cold start separately without exposing a title or a scope name', async () => {
  const report = await rankingStudy(
    { ...input, refs: refs.filter((r) => r.meetingId === '24') },
    { first: [], back: [] },
    encode,
  );
  expect(report.first.cold).toMatchObject({ known: 1, hit: 1, conflict: 0 });
  expect(JSON.stringify(report)).not.toContain('灯箱');
});

it('does not count shared labels without actual competing alternatives in a stratum', async () => {
  const exclusive = refs.map((r) =>
    r.kind === 'client' ? { ...r, scopeId: +r.meetingId % 2 ? '乙方' : '甲方' } : r,
  );
  const r = await run({ ...input, refs: exclusive });
  expect(r.project.ranked).toBe('灯箱');
  expect(r.project.matched).toBeUndefined();
});
it('uses the same random control regardless of the order in which meetings are read', async () => {
  const altered = { ...input, docs: [...docs.filter((_, i) => i % 2), ...docs.filter((_, i) => !(i % 2))] };
  expect(await run(altered)).toEqual(await run());
});
it('distinguishes choosing an impossible project from a wrong choice when a name was available', async () => {
  const late = {
    ...input,
    catalog: [
      ...catalog.map((s, i) => (i === 0 ? { ...s, createdAt: '8' } : s)),
      { ...catalog[1], name: '新灯箱', id: 'other' },
    ],
  };
  const report = await rankingStudy(late, { first: [], back: [] }, encode);
  expect(report.first.cold).toMatchObject({ known: 1, unavailable: 1, impossibleChoice: 1, conflict: 1 });
});
it('counts missing triggers with unique references apart from evaluable meetings', async () => {
  const r = await rankingStudy(input, { first: [], back: [] }, encode);
  expect(r.first.missing).toBe(24);
  expect(r.back.missing).toBe(0);
});
