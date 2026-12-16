import { it, expect, vi } from 'vitest';
import {
  judgeAttribution,
  verifyPairs,
  type Ballot,
} from '../../../src/modules/meeting-notes/scope/attribution.js';

const catalog = [
  { id: 'secret1', kind: 'client' as const, status: 'active', name: '蓝湖工程' },
  { id: 'secret2', kind: 'project' as const, status: 'active', name: '运河改造' },
];
const doc = {
  workspace: 'w',
  id: 'private',
  title: '调试计划',
  when: '1',
  goals: ['完工验收'],
  text: '蓝湖工程明早提交泵站调试报告。我们还要核对预算。',
  nodes: [
    { key: 'node', kind: 'mn.commitment', text: '内部注释', sourceText: '蓝湖工程按时提交泵站调试报告' },
  ],
  links: new Set<string>(),
  candidates: ['secret1', 'secret2', 'secret1'],
};
const answer = (b: Ballot) => b.选项.find((t) => t[2] === '蓝湖工程')![0] + '1';
const pick = async (xs: Ballot[]) => xs.map(answer);
it('keeps two panels separate, reverses IDs, requires cited work and reports source positions', async () => {
  const judge = vi.fn(pick);
  const r = await judgeAttribution(
    'w',
    [doc, { ...doc, workspace: 'other', text: '外部资料' }],
    catalog,
    new Set(),
    [],
    judge,
  );
  const [a, b] = judge.mock.calls[0][0];
  expect(a.选项.map((t) => t[2])).toEqual(b.选项.map((t) => t[2]).reverse());
  expect(a.选项).toHaveLength(2);
  expect(JSON.stringify(a)).not.toMatch(/明早|外部|注释|secret|private/);
  expect(JSON.stringify(b)).not.toMatch(/按时|验收|外部|注释|secret|private/);
  expect(r).toHaveLength(1);
  expect(r[0]).toMatchObject({
    meeting: 'private',
    both: 'secret1',
    grounded: 'secret1',
    key: 'node',
    statement: 0,
  });
  expect(JSON.stringify(r)).not.toContain('泵站');
});
it('same position in reversed lists, missing sources, invalid choices and malformed outputs never prove an assignment', async () => {
  for (const responses of [
    ['A1', 'A1'],
    ['A1', 'B9'],
    ['A1', 'B1说明'],
    ['A1', 'B1', 'B1'],
    ['A1'],
    ['A1', '0'],
  ]) {
    const rows = await judgeAttribution('w', [doc], catalog, new Set(), [], async () => responses);
    expect(rows[0]?.both).toBeUndefined();
  }
});
it('isolates denied, protected, withdrawn, retired and cross-workspace subjects', async () => {
  for (const row of [
    { ...doc, text: '蓝湖工程不再合作。' + doc.text },
    { ...doc, workspace: 'x' },
    { ...doc, candidates: [] },
  ]) {
    const rows = await judgeAttribution('w', [row], catalog, new Set(), [], async (xs) => xs.map(() => 'A1'));
    expect(rows[0]?.grounded).toBeUndefined();
  }
  for (const [deny, protectedNames, items] of [
    [new Set(['private:secret1']), [], catalog],
    [new Set<string>(), ['蓝湖工程'], catalog],
    [new Set<string>(), [], catalog.map((t) => ({ ...t, status: 'blocked' }))],
  ] as const) {
    const rows = await judgeAttribution('w', [doc], items, deny, [...protectedNames], async (xs) =>
      xs.map(() => 'A1'),
    );
    expect(rows[0]?.grounded).toBeUndefined();
  }
});
it('rejects mere mention, unrelated work, duplicate statements and missing decisions even on model agreement', async () => {
  for (const text of [
    '蓝湖工程只负责道路清扫。',
    '例如蓝湖工程提交泵站调试报告。',
    '蓝湖工程按时提交泵站调试报告。',
    '蓝湖工程和运河改造提交泵站调试报告。',
  ]) {
    const rows = await judgeAttribution('w', [{ ...doc, text }], catalog, new Set(), [], pick);
    expect(rows[0]?.grounded).toBeUndefined();
  }
  const rows = await judgeAttribution('w', [{ ...doc, nodes: [] }], catalog, new Set(), [], pick);
  expect(rows[0]?.grounded).toBeUndefined();
});
it('asks about the work without divulging the candidate name and recovers a missing action subject', async () => {
  const input = { ...doc, nodes: [{ ...doc.nodes[0], sourceText: '明天提交泵站调试报告' }] };
  const judge = vi.fn(async (xs: unknown[]) => xs.map(() => 'Y'));
  const r = await verifyPairs('w', [input], catalog, new Set(), [], judge, judge);
  expect(JSON.stringify(judge.mock.calls)).not.toMatch(/蓝湖|运河|secret/);
  expect(r[0]).toMatchObject({ paired: 'secret1', linked: 'secret1', statement: 0, key: 'node' });
  expect(r[0].direct).toBeUndefined();
  const no = await verifyPairs('w', [input], catalog, new Set(), [], async (xs) => xs.map(() => 'Y?'), judge);
  expect(no[0]?.paired).toBeUndefined();
});
it('cannot transfer responsibilities across competitors, vetoes or workspace boundaries', async () => {
  const yes = async (xs: unknown[]) => xs.map(() => 'Y');
  const two = [catalog[0], { ...catalog[0], id: 'secret2', name: '红湾工程' }];
  const both = {
    ...doc,
    text: doc.text + '红湾工程昨天提交泵站调试报告。',
    nodes: [...doc.nodes, { ...doc.nodes[0], key: 'other', sourceText: '红湾工程按时提交泵站调试报告' }],
  };
  const r = await verifyPairs('w', [both], two, new Set(), [], yes, yes);
  expect(r[0]?.paired).toBeUndefined();
  for (const d of [
    { ...doc, workspace: 'bad' },
    { ...doc, text: '蓝湖工程不再合作。' + doc.text },
    { ...doc, nodes: [] },
    { ...doc, text: '蓝湖工程明早提交泵站调试报告，红湾工程负责。' },
    { ...doc, nodes: [{ ...doc.nodes[0], sourceText: '红湾工程负责提交泵站调试报告' }] },
  ]) {
    const rows = await verifyPairs('w', [d], two, new Set(), [], yes, yes);
    expect(rows[0]?.paired).toBeUndefined();
  }
  for (const [deny, protectedNames] of [
    [new Set(['private:secret1']), []],
    [new Set<string>(), ['蓝湖工程']],
  ] as const) {
    const rows = await verifyPairs('w', [doc], two, deny, [...protectedNames], yes, yes);
    expect(rows[0]?.paired).toBeUndefined();
  }
});
it('requires two separate checks after a matched pair, without reusing a nearby sentence', async () => {
  const both = async (xs: unknown[]) => xs.map(() => 'Y');
  for (const bad of [['Y'], ['N', 'Y'], ['Y', 'N'], ['Y', 'Y', 'Y'], ['Y', 'Y.']]) {
    const rows = await verifyPairs('w', [doc], catalog, new Set(), [], both, async () => bad);
    expect(rows).toEqual([]);
  }
  const judge = vi.fn(both);
  const check = vi.fn(both);
  const rows = await verifyPairs('w', [doc], catalog, new Set(), [], judge, check);
  expect(rows).toEqual([
    expect.objectContaining({
      paired: 'secret1',
      linked: 'secret1',
      direct: 'secret1',
      key: 'node',
      statement: 0,
    }),
  ]);
  expect(check.mock.calls[0][0]).toEqual(['甲方按时提交泵站调试报告', '甲方明早提交泵站调试报告']);
});
it('does not infer an unmentioned project or accept the same source twice', async () => {
  const project = { ...catalog[0], kind: 'project' as const };
  const both = vi.fn(async (xs: unknown[]) => xs.map(() => 'Y'));
  for (const nodes of [
    [{ ...doc.nodes[0], sourceText: '提交泵站调试报告' }],
    [{ ...doc.nodes[0], sourceText: '蓝湖工程明早提交泵站调试报告' }],
    [{ ...doc.nodes[0], kind: 'mn.question' }],
  ]) {
    expect(await verifyPairs('w', [{ ...doc, nodes }], [project], new Set(), [], both, both)).toEqual([]);
  }
  expect(both).not.toHaveBeenCalled();
});
it('hides all aliases of one subject when comparing the supporting lines', async () => {
  const judge = vi.fn(async (xs: unknown[]) => xs.map(() => 'Y'));
  const x = { ...doc, text: '蓝湖工程（旧称山泉建工）明早提交泵站调试报告。' };
  await verifyPairs('w', [x], [{ ...catalog[0], aliases: ['山泉建工'] }], new Set(), [], judge, judge);
  expect(JSON.stringify(judge.mock.calls)).not.toMatch(/山泉|蓝湖工程/);
});
it('measures the ceiling before inference and only compares historical labels after selection', async () => {
  const { pairReach } = await import('../../../scripts/knowledge/meeting-attribution.js');
  const docs = [
    doc,
    { ...doc, id: 'blocked', candidates: [] },
    { ...doc, id: 'none', text: '安排下一次会议。' },
    { ...doc, id: 'shadow', workspace: 'other' },
  ];
  const refs = docs.map((d) => ({ meetingId: d.id, scopeId: 'secret1', kind: 'client' }));
  const r = pairReach('w', docs, catalog, new Set(), [], refs);
  expect(r.all).toMatchObject({ meetings: 3, known: 3, available: 2, nominated: 1, direct: 1, linked: 1 });
  expect(r.client).toMatchObject({ available: 2, known: 3, direct: 1 });
  expect(r.project.known).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/secret|蓝湖/);
  expect(pairReach('w', [doc], catalog, new Set(['private:secret1']), [], refs).all.known).toBe(0);
});
it('isolates model proposals from the coverage baseline and counts conflicts only on newly covered records', async () => {
  const { goalReport } = await import('../../../scripts/knowledge/meeting-goals.js');
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const docs = [doc, { ...doc, id: 'known' }, { ...doc, id: 'new' }];
  const refs = docs
    .slice(0, 2)
    .map((d) => ({ meetingId: d.id, scopeId: 'other', kind: 'client', boundAt: '0' }));
  const report = businessReport(docs, catalog, refs, [], new Map(), new Map(), () => []);
  const verdicts = docs.map((d) => ({ meeting: d.id, paired: 'secret1' }));
  const g = goalReport(
    docs,
    catalog,
    new Set(),
    [{ meeting: 'known', scope: 'secret2' }],
    [],
    new Map(),
    true,
    report,
    [],
    refs,
    [],
    [],
    [],
    verdicts,
  );
  const sample = docs.map((t) => t.id);
  expect(g.attribution(sample).paired).toMatchObject({
    covered: 3,
    added: { unknown: 1, different: 1, match: 0 },
    client: [0, 1, 1],
  });
  expect(g.attribution(['new']).paired.added).toEqual({ unknown: 1, different: 0, match: 0 });
  expect(g.reviewed(sample)).toMatchObject({ covered: 1, clientOther: 0 });
});
it('distinguishes lack of a recorded name, name protection and missing execution evidence', async () => {
  const { pairReach } = await import('../../../scripts/knowledge/meeting-attribution.js');
  const docs = [
    doc,
    { ...doc, id: 'untagged', text: '给客户交付报告。' },
    { ...doc, id: 'missing', nodes: [] },
    { ...doc, id: 'protected', text: '运河改造项目要交报告。' },
  ];
  const refs = docs.map((d) => ({
    meetingId: d.id,
    scopeId: d.id === 'protected' ? 'secret2' : 'secret1',
    kind: d.id === 'protected' ? 'project' : 'client',
  }));
  expect(pairReach('w', docs, catalog, new Set(), ['运河改造'], refs).all).toMatchObject({
    meetings: 4,
    known: 4,
    literal: 3,
    safe: 2,
    withAction: 1,
    available: 1,
  });
});
it('distinguishes roster protection from ambiguous directory and nested or generic names in diagnostics', async () => {
  const { pairReach } = await import('../../../scripts/knowledge/meeting-attribution.js');
  const refs = [{ meetingId: doc.id, scopeId: 'secret1', kind: 'client' }];
  const score = (items: typeof catalog, names: string[]) =>
    pairReach('w', [doc], items, new Set(), names, refs).all;
  expect(score(catalog, ['蓝湖工程'])).toMatchObject({
    protectedOnly: 1,
    sharedName: 0,
    unusable: 0,
    safe: 0,
  });
  const alias = { ...catalog[1], aliases: ['蓝湖工程'] };
  expect(score([catalog[0], alias], [])).toMatchObject({
    protectedOnly: 0,
    sharedName: 1,
    unusable: 0,
    safe: 0,
  });
  expect(score(catalog, ['蓝湖工程明早'])).toMatchObject({
    protectedOnly: 1,
    sharedName: 0,
    unusable: 0,
    safe: 0,
  });
});
