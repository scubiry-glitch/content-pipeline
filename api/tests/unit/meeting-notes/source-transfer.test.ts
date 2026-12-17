import { it, expect } from 'vitest';
import { sourceTransfer } from '../../../scripts/knowledge/meeting-source-transfer.js';
const earlier = '青峰项目需要编制石桥施工图。';
const source = (id: string, day: string, lines: string[]) => ({
  workspace: 'w',
  id,
  family: id,
  day,
  when: day,
  title: '会议',
  text: lines.join('\n\n'),
  goals: [],
  links: new Set<string>(),
  nodes: [
    {
      key: id + '-job',
      kind: 'mn.commitment',
      text: lines[0],
      sourceText: lines[0],
      quote: lines[0],
      originalAction: true,
    },
  ],
});
const a = source('a', '2', [earlier, '石桥施工图的桥墩设计。', '沉降检查和桥面防水。']);
const b = source('b', '1', ['橙湖项目需要制作印刷品。', '杂志印刷机。', '彩页设计排版。']);
const q = source('q', '3', [
  '我们现在确认石桥施工图的桥墩设计。',
  '石桥施工图需要细化。',
  '沉降检查和桥面防水已经做完。',
  '桥面防水仍需验收。',
]);
const ref = (meetingId: string, scopeId: string, kind = 'project') => ({ meetingId, scopeId, kind });
const project = (id: string, name: string) => ({
  workspace: 'w',
  id,
  name,
  kind: 'project' as const,
  status: 'active',
  createdAt: '0',
});
const input = {
  workspace: 'w',
  docs: [a, b, q],
  catalog: [
    project('aa', '青峰项目'),
    project('bb', '橙湖项目'),
    { ...project('c', '联合公司'), kind: 'client' as const },
  ],
  protectedNames: [],
  deny: new Set<string>(),
  covered: { first: new Set<string>(), back: new Set<string>() },
  anchors: [a, b, q].map((d) => ({ workspace: 'w', meeting: d.id, key: d.id + '-job', turns: [1] })),
  edges: [
    {
      id: 'edge',
      workspaceId: 'w',
      meeting: 'q',
      prior: 'a',
      source: 'mn.meeting:q',
      target: 'a-job',
      quote: '桥面防水已经做完',
      rel: 'progresses',
    },
  ],
  refs: [ref('a', 'aa'), ref('b', 'bb'), ref('q', 'aa'), ref('a', 'c', 'client'), ref('b', 'c', 'client')],
};
type Patch = Partial<Parameters<typeof sourceTransfer>[0]>;
const run = (patch: Patch = {}) => sourceTransfer({ ...input, ...patch });
it('compares real prior work with a different project at the same organization and a hidden-source forecast', () => {
  const r = run().first;
  expect(r.observed).toMatchObject({ pairs: 1, hit: 1, conflict: 0, found: 1 });
  expect(r.swap).toMatchObject({ win: 1, loss: 0, tie: 0 });
  expect(r.reconstructed.hit).toBe(1);
  expect(r.automatic.hit).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/项目|桥面|edge|青峰|q-job/);
});
it('can forecast the work correctly and still have the wrong project', () => {
  const r = run({ refs: [ref('a', 'aa'), ref('q', 'bb')] }).first;
  expect(r.observed.conflict).toBe(1);
  expect(r.observed.found).toBe(1);
  expect(r.automatic.conflict).toBe(1);
  expect(r.swap.win).toBe(0);
});
it('never uses project labels or observed links to pick the source', () => {
  const r = run({ refs: [], edges: [] }).first;
  expect(r.reconstructed.unknown).toBe(1);
  expect(r.automatic.unknown).toBe(1);
  expect(r.observed.pairs).toBe(0);
});
it('limits first to earlier arrivals and back to earlier work dates, one vote per family', () => {
  const r = run({ docs: [{ ...a, when: '3' }, b, q] });
  expect(r.first.observed.pairs).toBe(0);
  expect(r.back.observed.pairs).toBe(1);
  for (const change of [{ day: q.day }, { workspace: 'other' }, { family: q.family }, { text: q.text }]) {
    expect(run({ docs: [{ ...a, ...change }, b, q] }).back.observed.pairs).toBe(0);
  }
  expect(run({ edges: [...input.edges, ...input.edges] }).first.observed.pairs).toBe(1);
});
it('checks both endpoints, source quotes, relation type and visibility', () => {
  for (const patch of [
    { workspaceId: 'x' },
    { source: 'mn.meeting:else' },
    { target: 'q-job' },
    { quote: '并没有这句话' },
    { rel: 'based_on' },
  ]) {
    expect(run({ edges: [{ ...input.edges[0], ...patch }] }).first.observed.pairs).toBe(0);
  }
  expect(run({ anchors: [] }).first.observed.pairs).toBe(0);
  expect(run({ anchors: [] }).first.automatic.added).toBe(0);
  expect(() => run({ workspace: '' })).toThrow();
});
it('blocks late, disabled, foreign, rejected, already covered or ambiguous project transfers', () => {
  for (const patch of [{ createdAt: '3' }, { status: 'archived' }, { workspace: 'x' }]) {
    const r = run({ catalog: [{ ...input.catalog[0], ...patch }, ...input.catalog.slice(1)] });
    expect(r.first.automatic.added).toBe(0);
  }
  for (const k of ['a:aa', 'q:aa']) expect(run({ deny: new Set([k]) }).first.automatic.added).toBe(0);
  expect(run({ protectedNames: ['青峰项目'] }).first.automatic.added).toBe(0);
  expect(run({ covered: { first: new Set(['q']), back: new Set() } }).first.automatic.added).toBe(0);
  expect(run({ refs: [...input.refs, ref('a', 'bb')] }).first.observed.ambiguous).toBe(1);
});
it('does not count repeated material as independent confirmation of the forecast', () => {
  const d = source('q', '3', ['石桥施工图和桥墩设计。', '石桥施工图和桥墩设计。']);
  expect(run({ docs: [a, b, d] }).first.automatic.added).toBe(0);
});

it('compares the source model against background and discloses unseen vocabulary separately', () => {
  const r = run().first;
  expect(r.forecast.known).toBeGreaterThan(0);
  expect(r.forecast.unknown).toBeGreaterThan(0);
  expect(r.forecast.fixedPositive).toBe(1);
  expect(r.forecast.preferred).toBe(1);
  expect(r.forecast.sameProject.hit).toBe(1);
});
it('excludes repeated prefix terms from suffix predictions and does not score a copy as direct validation', () => {
  const copy = { ...q, id: 'qq', when: '4', family: 'q' };
  const r = run({ docs: [a, b, q, copy], refs: [ref('a', 'aa'), ref('qq', 'aa')] }).first;
  expect(r.automatic.unknown).toBe(1);
  expect(r.automatic.hit).toBe(0);
  const repeat = source('q', '3', ['我们确认石桥施工图的桥墩设计。', '我们确认石桥施工图的桥墩设计。']);
  expect(run({ docs: [a, b, repeat] }).first.forecast.known).toBe(0);
});
it('compares a frozen source with new Stage content and checks it independently of the edge', () => {
  const follow = source('q', '3', [
    '我们现在确认石桥施工图的桥墩设计。',
    '石桥施工图需要细化。',
    '沉降检查和桥面防水已经做完。',
    '桥面防水仍需验收。',
  ]);
  follow.nodes = [
    { ...q.nodes[0], text: '桥面防水已经做完', sourceText: '桥面防水已经做完', quote: '桥面防水已经做完' },
  ];
  const anchors = [...input.anchors.slice(0, 2), { workspace: 'w', meeting: 'q', key: 'q-job', turns: [3] }];
  const r = run({ docs: [a, b, follow], edges: [], anchors }).first;
  expect(r.stage.tested).toBe(1);
  expect(r.stage.positive).toBe(1);
  expect(r.stage.hit).toBe(1);
  expect(run({ docs: [a, b, follow], anchors: [] }).first.stage.tested).toBe(0);
});
it('stratifies direct and inferred links by binding provenance only after freezing forecasts', () => {
  const tagged = (m: string, s: string, confirmed: boolean, boundAt: string) => ({
    ...ref(m, s),
    confirmed,
    boundAt,
  });
  const refs = [tagged('a', 'aa', true, '2'), tagged('b', 'bb', true, '1'), tagged('q', 'aa', true, '3')];
  const r = run({ refs }).first;
  expect(r.provenance.observed.both).toEqual({ pairs: 1, hit: 1, expected: 0.5, timely: 1 });
  expect(r.provenance.stable.both).toEqual(r.provenance.observed.both);
  const controlled = run({ refs: [tagged('a', 'aa', false, '3'), ...refs.slice(1)] }).first;
  expect(controlled.provenance.observed.mixed).toEqual({ pairs: 1, hit: 1, expected: 1, timely: 0 });
  expect(controlled.automatic).toEqual(r.automatic);
  expect(
    run({ refs: refs.map((r) => ({ ...r, confirmed: false })) }).back.provenance.observed.neither.pairs,
  ).toBe(1);
});
it('never infers binding provenance from missing metadata, rejected rows or contradictory copies', () => {
  expect(run().first.provenance.observed.neither.pairs).toBe(0);
  const refs = input.refs.map((t) => ({ ...t, confirmed: true, boundAt: '1' }));
  const other = { ...a, id: 'aa-copy', when: '7' };
  const duplicate = { ...ref(other.id, 'aa'), confirmed: false, boundAt: '7' };
  const r = run({ docs: [a, other, b, q], refs: [...refs, duplicate], deny: new Set(['b:bb']) }).first;
  expect(r.provenance.observed.both).toEqual({ pairs: 1, hit: 1, expected: 1, timely: 1 });
  expect(
    run({ docs: [a, other, b, q], refs: [...refs, { ...duplicate, scopeId: 'bb' }] }).first.provenance
      .observed.both.pairs,
  ).toBe(0);
});
