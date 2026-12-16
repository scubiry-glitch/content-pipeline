import { it, expect, vi } from 'vitest';
import { replayDecisionSearch } from '../../../scripts/knowledge/meeting-decision-search.js';

const make = (id: string, when: string, which: string, family = id) => {
  const quote = '今天决定启动授信审批' + which + '。';
  const distract = '昨天讨论了所有日常经营管理信息，继续征集材料' + which + '。';
  return {
    workspace: 'w',
    id,
    when,
    family,
    text: distract + '\n\n' + quote,
    title: '绝密标题',
    goals: [],
    decisionSummary: '绝密摘要',
    links: new Set<string>(),
    nodes: [
      {
        key: id + 'd',
        kind: 'mn.decision',
        text: '绝密注释',
        sourceText: '决定启动授信审批',
        quote,
        originalAction: true,
      },
    ],
  };
};
const a = make('a', '1', '甲'),
  b = make('b', '2', '乙');
const anchor = (d: typeof a) => ({ workspace: d.workspace, meeting: d.id, key: d.id + 'd', turns: [2] });
const input = {
  workspace: 'w',
  docs: [a, b],
  anchors: [anchor(a), anchor(b)],
  edges: [],
  catalog: ['银行组', '经营组'].map((name, i) => ({
    id: String(i),
    kind: 'project' as const,
    name,
    workspace: 'w',
    status: 'active',
    createdAt: '0',
  })),
  covered: { first: new Set(['a']), back: new Set(['a']) },
  refs: [{ meetingId: 'b', kind: 'project', scopeId: '0' }],
  deny: new Set<string>(),
};
const encode = vi.fn(async (xs: string[]) =>
  xs.map((s) => [s.includes('授信') || s === '银行组' ? [1, 0] : [0, 1]]),
);
const run = (changes: Partial<Parameters<typeof replayDecisionSearch>[0]> = {}) =>
  replayDecisionSearch({ ...input, ...changes }, encode);
it('learns on earlier meetings, independently checks the entire hidden quote, and reports a paired project control', async () => {
  encode.mockClear();
  const r = await run();
  expect(r.first.picked).toBe(1);
  expect(r.first.found).toBe(1);
  expect(r.first.longestFound).toBe(0);
  expect(r.first.randomExpected).toBeCloseTo(0.5);
  expect(r.back.found).toBe(2);
  expect(r.first.project.retrieved.hit).toBe(1);
  expect(r.first.project.longest.conflict).toBe(1);
  expect(r.first.project.known.hit).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/授信|银行|经营|绝密/);
  expect(encode.mock.calls.flat(2).join('')).not.toContain('绝密');
});
it('keeps targets without a decision separate and cannot change retrieval by hiding their annotations', async () => {
  const r = await run({ docs: [a, { ...b, nodes: [] }] });
  expect(r.first.withoutGold).toBe(1);
  expect(r.first.found).toBe(0);
  expect(r.first.project.retrieved.hit).toBe(1);
  expect(r.first.project.known.hit).toBe(0);
  expect(r.back.picked).toBe(1);
});
it('never trains on a copy, an identical transcript or a different workspace', async () => {
  for (const extra of [
    { ...a, family: 'b' },
    { ...a, text: b.text },
    { ...a, workspace: 'other' },
  ]) {
    const r = await run({ docs: [extra, b] });
    expect(r.back.picked).toBe(0);
  }
});
it('uses neither concurrent training records nor later catalog entries at arrival', async () => {
  expect((await run({ docs: [a, { ...b, when: '1' }] })).first.picked).toBe(0);
  const r = await run({ catalog: input.catalog.map((s) => ({ ...s, createdAt: '2' })) });
  expect(r.first.project.retrieved.hit).toBe(0);
  expect(r.back.project.retrieved.hit).toBe(1);
});
it('drops all turns overlapping a cited quote even when the citation spans two turns', async () => {
  const r = await run({
    edges: [{ workspaceId: 'w', meeting: 'b', source: 'other', quote: '材料乙。今天决定' }],
  });
  expect(r.first.picked).toBe(0);
  expect(r.back.picked).toBe(0);
});
it('respects vetoes and keeps missing project references separate', async () => {
  expect((await run({ refs: [] })).first.project.retrieved.unknown).toBe(1);
  expect((await run({ deny: new Set(['b:0']) })).first.project.retrieved).toEqual({
    hit: 0,
    conflict: 0,
    unknown: 0,
  });
});
it('does not use stale anchors for training or verification', async () => {
  expect((await run({ anchors: [{ ...anchor(a), turns: [1] }, anchor(b)] })).first.picked).toBe(0);
});
it('requires a workspace and checks offline encoder output cardinality', async () => {
  await expect(run({ workspace: '' })).rejects.toThrow(/workspace/);
  await expect(replayDecisionSearch(input, async () => [])).rejects.toThrow(/count/);
});
it('counts empty or undated records in the visible denominator without training or predicting from them', async () => {
  const r = await run({
    docs: [a, b, { ...make('x', '3', '丙'), text: '' }, make('y', '', '丁'), { ...a, workspace: 'other' }],
  });
  expect(r.first.total).toBe(4);
  expect(r.first.unusable).toBe(2);
  expect(r.first.picked).toBe(1);
});
it('separates unreachable projects even when both the source and the decision are correctly identified', async () => {
  const node = { ...b.nodes[0], quote: b.text.split('\n')[0], sourceText: '继续征集经营材料', key: 'other' };
  const r = await run({
    docs: [a, { ...b, nodes: [node, ...b.nodes] }],
    anchors: [...input.anchors, { ...anchor(b), key: 'other', turns: [1] }],
    catalog: [...input.catalog, { ...input.catalog[0], name: '后来组', id: 'future', createdAt: '3' }],
    refs: [{ meetingId: 'b', kind: 'project', scopeId: 'future' }],
  });
  expect(r.first.identified).toBe(1);
  expect(r.first.verified.conflict).toBe(1);
  expect(r.first.unavailable.verified).toBe(1);
  expect(r.first.unavailable.retrieved).toBe(1);
  expect(r.first.unavailable.known).toBe(1);
  expect(r.back.unavailable.retrieved).toBe(0);
});
