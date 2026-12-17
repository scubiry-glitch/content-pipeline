import { it, expect, vi } from 'vitest';
import { studyIntent } from '../../../scripts/knowledge/meeting-intent.js';
const make = (id: string, when: string, text: string) => ({
  id,
  when,
  family: id,
  text,
  title: '会商',
  workspace: 'w',
  links: new Set<string>(),
  goals: [],
  nodes: [{ key: id + '-d', kind: 'mn.decision', text, sourceText: text, quote: text, originalAction: true }],
});
const a = make('a', '1', '今年继续推动一般经营管理。');
const b = make('b', '2', '加强季度日常经营管理。');
const c = make('c', '3', '经营管理需要调整信贷授信。');
const project = (id: string, name: string) => ({
  id,
  name,
  kind: 'project' as const,
  status: 'active',
  createdAt: '0',
  workspace: 'w',
});
const ref = (meetingId: string, scopeId: string, kind = 'project') => ({
  meetingId,
  scopeId,
  kind,
  confirmed: true,
});
const edit = { meeting: 'c', workspace: 'w', kind: 'project', before: 'common', after: 'loan', at: '5' };
const input = {
  workspace: 'w',
  docs: [a, b, c],
  anchors: [a, b, c].map((d) => ({ workspace: 'w', meeting: d.id, key: d.id + '-d', turns: [1] })),
  agenda: [],
  edges: [],
  catalog: [project('common', '常规组'), project('loan', '银行组')],
  refs: [ref('c', 'loan')],
  deny: new Set(['c:common']),
  covered: { first: new Set(['a', 'b']), back: new Set(['a', 'b']) },
  corrections: async () => [edit],
};
const encode = vi.fn(async (xs: string[]) =>
  xs.map((s) => [
    s === '常规组' ? [1, 0] : s === '银行组' ? [0, 1] : s.includes('信贷') ? [0.8, 0.6] : [1, 0],
  ]),
);
type Patch = Partial<Parameters<typeof studyIntent>[0]>;
const run = (patch: Patch = {}) => studyIntent({ ...input, ...patch }, encode);
it('removes the popularity of a generic project while finding the specific decision without labels', async () => {
  const r = await run();
  expect(r.first.project.raw.conflict).toBe(0);
  expect(r.back.project.center.hit).toBe(1);
  expect(r.first.project.strict.hit).toBe(1);
  expect(r.first.added).toBe(1);
  expect(r.corrections.project.raw.loss).toBe(1);
  expect(r.corrections.project.center.win).toBe(1);
  expect(r.corrections.project.center.top).toBe(1);
  expect(r.corrections.project.center.expected).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/银行组|常规组|信贷/);
});
it('freezes the rankings before reading corrections, vetoes rejected winners without promoting the runner up', async () => {
  const order: string[] = [];
  const r = await studyIntent(
    {
      ...input,
      deny: new Set(['c:loan']),
      corrections: async () => {
        order.push('labels');
        return [edit];
      },
    },
    async (xs) => {
      order.push('encode');
      return encode(xs);
    },
  );
  expect(order).toEqual(['encode', 'labels']);
  expect(r.first.added).toBe(0);
  expect(r.corrections.project.count).toBe(0);
});
it('excludes co-arrivals, future examples and alternate versions from the background', async () => {
  const r = await run({ docs: [{ ...a, when: '3' }, { ...b, when: '4' }, c] });
  expect(r.first.added).toBe(0);
  expect(r.back.added).toBe(1);
  expect((await run({ docs: [{ ...a, family: 'c' }, { ...b, family: 'c' }, c] })).back.added).toBe(0);
  expect(
    (await run({ catalog: [input.catalog[0], { ...input.catalog[1], createdAt: '3' }] })).first.added,
  ).toBe(0);
});
it('excludes the whole cited turn, directly referenced decisions and stale quotes', async () => {
  const edge = { workspaceId: 'w', meeting: 'c', source: 'mn.meeting:c', quote: '需要调整信贷授信' };
  for (const patch of [
    { edges: [edge] },
    { edges: [{ ...edge, quote: '旧引文已消失', source: 'c-d' }] },
    { anchors: input.anchors.slice(0, 2) },
  ]) {
    expect((await run(patch)).back.added).toBe(0);
  }
  expect((await run({ edges: [{ ...edge, workspaceId: 'other' }] })).back.added).toBe(1);
});
it('uses a verified agenda as a separate source when decisions are missing, never uses foreign content', async () => {
  const agenda = { workspace: 'w', meeting: 'c', turns: [1], quote: c.text, title: '审核信贷额度' };
  const docs = [a, b, { ...c, nodes: [] }];
  expect((await run({ docs, agenda: [agenda] })).first.added).toBe(1);
  expect((await run({ docs, agenda: [{ ...agenda, workspace: 'other' }] })).first.added).toBe(0);
  expect((await run({ docs: [a, b, { ...c, workspace: 'other' }] })).back.added).toBe(0);
  await expect(run({ workspace: '' })).rejects.toThrow();
});
it('separates unlabeled choices, disagreements and previously covered meetings', async () => {
  expect((await run({ refs: [] })).first.project.strict.unknown).toBe(1);
  expect((await run({ refs: [ref('c', 'common')], deny: new Set() })).first.project.strict.conflict).toBe(1);
  expect((await run({ covered: { first: new Set(['a', 'b', 'c']), back: new Set() } })).first.added).toBe(0);
  await expect(studyIntent(input, async () => [])).rejects.toThrow();
});
it('counts a joint decision once, and reports how many uncovered meetings have evidence at all', async () => {
  const catalog = [
    ...input.catalog,
    ...input.catalog.map((s) => ({ ...s, id: s.id + '-client', kind: 'client' as const })),
  ];
  const r = await run({ catalog, docs: [a, b, c, make('none', '4', '尚无可用的发言标记。')] });
  expect(r.first.evidence).toBe(1);
  expect(r.first.project.strict.added).toBe(1);
  expect(r.first.client.strict.added).toBe(1);
  expect(r.first.added).toBe(1);
  expect(r.first.anyConflict).toBe(0);
  expect(r.first.allVerified).toBe(0);
  expect(r.first.hasUnknown).toBe(1);
  const conflict = await run({ catalog, refs: [...input.refs, ref('c', 'common-client', 'client')] });
  expect(conflict.first.anyConflict).toBe(1);
  expect(conflict.first.allVerified).toBe(0);
});
it('does not allow an unencodable catalog option to eliminate the background for all other projects', async () => {
  const r = await studyIntent(
    { ...input, catalog: [project('empty', '占位档案'), ...input.catalog] },
    async (xs) => {
      const vectors = await encode(xs);
      return vectors.map((v, i) => (xs[i] === '占位档案' ? [] : v));
    },
  );
  expect(r.first.project.strict.hit).toBe(1);
});
it('does not count unrelated transcripts as evidence of the original choice even when every transcript prefers it', async () => {
  const r = await studyIntent(input, async (xs) => xs.map((s) => [s === '常规组' ? [0, 1] : [1, 0]]));
  expect(r.corrections.project.raw.win).toBe(1);
  expect(r.corrections.project.raw.expected).toBe(1);
  expect(r.corrections.project.center.tie).toBe(1);
  expect(r.back.added).toBe(0);
});
