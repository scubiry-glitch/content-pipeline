import { it, expect, vi } from 'vitest';
import {
  prepareIntake,
  type IntakeCohort,
} from '../../../src/modules/meeting-notes/scope/intakeRetrieval.js';
import { relationRecall } from '../../../scripts/knowledge/meeting-relation-recall.js';

const workspace = 'w';
const docs = [
  '决定设计海报灯箱',
  '讨论西馆消防审批',
  '西馆消防审批继续讨论，同时决定拆出灯箱制版',
  '灯箱工作拆出东馆安装',
].map((text, i) => ({
  workspace,
  id: String(i),
  when: String(i + 1),
  day: '2025-03-0' + (i + 1),
  title: '',
  text,
}));
const data: IntakeCohort = {
  workspace,
  docs,
  catalog: ['p', 'q'].map((id) => ({ id, name: id, workspace, kind: 'project', status: 'active' })),
  refs: docs.map((d) => ({ meetingId: d.id, kind: 'project', scopeId: d.id === '3' ? 'q' : 'p' })),
  deny: new Set(),
  triggered: new Set(),
};
const nodes = docs.map((d) => ({ workspace, key: 'mn.decision:' + d.id, meeting: d.id, at: d.when }));
const edges = [2, 3].map((i) => ({
  workspace,
  id: 'e' + i,
  meeting: String(i),
  from: nodes[i].key,
  to: nodes[0].key,
  rel: 'based_on',
  turns: [1],
  quote: i === 2 ? '同时决定拆出灯箱制版' : docs[i].text,
  at: docs[i].when,
}));
const graph = { workspace, docs, nodes, edges, runs: new Map() };
const encode = async (xs: string[]) => xs.map((t) => [t.includes('消防') ? [1, 0] : [0, 1]]);
const run = async (c = data, g = graph, encoder = encode) =>
  relationRecall(c, await prepareIntake(c, encoder), g, encoder);
it('compares body and localized evidence on the same earlier meetings, grading scope separately', async () => {
  const r = await run();
  expect(r.forks).toMatchObject({
    n: 2,
    body: { one: 1, five: 1 },
    quote: { one: 2, five: 2, hit: 1, conflict: 1, unknown: 0 },
  });
  expect(r.joins.n).toBe(0);
  expect(r.afterDissent.n).toBe(0);
  expect(r.all.n).toBe(2);
});
it('keeps ranking blind to absent and vetoed project references', async () => {
  const a = await run({ ...data, refs: [] });
  expect(a.forks.quote).toMatchObject({ one: 2, unknown: 2, hit: 0, conflict: 0 });
  const b = await run({ ...data, deny: new Set(['2:p', '3:p']) });
  expect(b.forks.quote).toMatchObject({ one: 2, excluded: 2, hit: 0, conflict: 0 });
});
it('never encodes ungrounded or foreign claims, or uses later documents to break a tie', async () => {
  const spy = vi.fn(encode);
  const a = await run(
    data,
    {
      ...graph,
      edges: [
        ...edges,
        { ...edges[0], id: 'z', quote: '不存在的项目' },
        { ...edges[1], workspace: 'other', quote: '别处' },
      ],
    },
    spy,
  );
  expect(a.all.n).toBe(2);
  expect(spy.mock.calls.flat(2)).not.toContain('不存在的项目');
  expect(spy.mock.calls.flat(2)).not.toContain('别处');
  const b = await run(data, graph, async (xs) => xs.map(() => [[1, 0]]));
  expect(b.all.quote).toMatchObject({ one: 0, five: 2 });
  await expect(run(data, { ...graph, workspace: 'else' })).rejects.toThrow();
});
it('excludes same-family sources, simple references and duplicate paths', async () => {
  const same = docs.map((d) => ({ ...d, family: d.id === '2' ? '0' : d.id }));
  const a = await run({ ...data, docs: same }, { ...graph, docs: same });
  expect(a.forks.n).toBe(0);
  expect(a.all.n).toBe(1);
  const other = { ...nodes[0], key: 'mn.judgment:0' };
  const b = await run(data, {
    ...graph,
    nodes: [...nodes, other],
    edges: [...edges, { ...edges[0], id: 'x', from: 'mn.meeting:2', to: other.key, rel: 'reuses' }],
  });
  expect(b.all.n).toBe(2);
});

it('compares a fixed five-family budget, counts overlap once and does not select across ties', async () => {
  const a = await run();
  expect(a.all.combined).toEqual({ five: 2, added: 1, lost: 0 });
  const b = await run(data, graph, async (xs) => xs.map(() => [[1, 0]]));
  expect(b.all.combined).toEqual({ five: 2, added: 0, lost: 0 });
});

it('charges competing proposals against the same five places and refuses a six-way tie', async () => {
  const many = Array.from({ length: 7 }, (_, i) => ({
    ...docs[0],
    id: String(i),
    day: '2025-04-0' + (i + 1),
    text: i === 6 ? '讨论多个业务同时决定拆出灯箱制版' : '前序工作' + i,
  }));
  const g = {
    ...graph,
    docs: many,
    nodes: many.map((d) => ({ ...nodes[0], meeting: d.id, key: 'mn.decision:' + d.id })),
    edges: [{ ...edges[0], from: 'mn.decision:6', meeting: '6', to: 'mn.decision:4' }],
  };
  const c = { ...data, docs: many };
  const vectors = async (xs: string[]) =>
    xs.map((t) => [t.startsWith('讨论') ? [1, 0] : t.startsWith('前序') ? [1, Number(t.at(-1))] : [0, 1]]);
  const a = await run(c, g, vectors);
  expect(a.all.body.five).toBe(1);
  expect(a.all.combined.five).toBe(1);
  const b = await run(c, g, async (xs) => xs.map(() => [[1, 0]]));
  expect(b.all.body.five).toBe(0);
  expect(b.all.combined.five).toBe(0);
  const d = await run(c, { ...g, edges: [{ ...g.edges[0], to: 'mn.decision:3' }] }, vectors);
  expect(d.all.combined).toEqual({ five: 0, added: 0, lost: 1 });
});
