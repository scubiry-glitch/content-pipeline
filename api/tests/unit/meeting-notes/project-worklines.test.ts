import { it, expect } from 'vitest';
import { buildProjectCards } from '../../../src/modules/meeting-notes/scope/projectCards.js';
import { indexDefinitions } from '../../../src/modules/meeting-notes/scope/projectDefinitions.js';
import { projectWorklines } from '../../../src/modules/meeting-notes/scope/projectWorklines.js';

const catalog = ['东山建设', '河湾工程'].map((name, i) => ({
  name,
  id: String(i),
  kind: 'project' as const,
  status: 'active',
}));
const pumps = '提交机场泵站调试报告',
  cranes = '核对码头吊装设备清单',
  roads = '检查道路沥青施工质量';
const encode = async (texts: string[]) =>
  texts.map((t) => [t.includes('泵站') ? [1, 0, 0] : t.includes('码头') ? [0, 1, 0] : [0, 0, 1]]);
function doc(id: string, items: string[], project = -1, when = '1', actor = 'worker') {
  const name = catalog[project]?.name ?? '';
  return {
    id,
    workspace: 'w',
    when,
    title: name,
    goals: [],
    text: name + '开工。' + items.map((t) => name + t + '。').join('') + '场次' + id + '。',
    nodes: items.map((text, i) => ({
      key: id + i,
      text,
      sourceText: name + text,
      actor,
      kind: 'mn.commitment',
    })),
    links: new Set<string>(),
  };
}
const a = doc('a', [pumps, cranes], 0),
  b = doc('b', [pumps, cranes], 0),
  r = doc('r', [roads], 1),
  q = doc('q', [pumps, cranes], -1, '3');
async function run(docs = [a, b, r, q], first = true, deny: string[] = []) {
  const cards = await buildProjectCards('w', docs, catalog, new Set(deny), [], encode);
  const index = await indexDefinitions('w', cards, docs, catalog, encode, true);
  return projectWorklines(index, first).find((t) => t.meeting === 'q')!;
}
it('supports different deliverables in one project without a shared meeting objective, citing both independent sources', async () => {
  const row = await run();
  expect(row.accepted).toBe('0');
  expect(row.lines).toHaveLength(2);
  expect(row.lines.map((t) => t.key).sort()).toEqual(['q0', 'q1']);
  expect(new Set(row.lines[0].sources.map((s) => s.meeting))).toEqual(new Set(['a', 'b']));
  expect(row.lines[0].sources.every((s) => s.key && s.statement >= 0)).toBe(true);
});
it('never turns another copy, future meeting or another workspace into two votes', async () => {
  const v = { ...b, when: '4' };
  for (const x of [v, { ...b, when: '3' }, { ...b, text: a.text }, { ...b, workspace: 'other' }]) {
    expect((await run([a, x, r, q])).accepted).toBeUndefined();
  }
  expect((await run([a, v, r, q], false)).accepted).toBe('0');
  expect((await run(undefined, true, ['q:0'])).accepted).toBeUndefined();
  expect((await run(undefined, true, ['b:0'])).accepted).toBeUndefined();
});
it('abstains when another project uses the same work or evidence is split across two projects', async () => {
  const conflict = doc('x', [pumps, cranes], 1);
  expect((await run([a, b, r, conflict, q])).accepted).toBeUndefined();
  const mixed = doc('q', [pumps, roads], -1, '3');
  expect((await run([a, b, r, doc('s', [roads], 1), mixed])).accepted).toBeUndefined();
});
it('does not use a shared actor alone, unsupported Stage text, or a named competitor', async () => {
  for (const x of [
    doc('q', ['调整林区防火隔离带'], -1, '3'),
    { ...q, text: '今天讨论另外的事情。' },
    doc('q', [pumps], 1, '3'),
  ]) {
    expect((await run([a, b, r, x])).accepted).toBeUndefined();
  }
});
it('includes a fourth action without expanding the existing definition baseline', async () => {
  const t = doc('q', [roads, '调整林区防火隔离带', '修订港口道路验收合同', pumps], -1, '3');
  const cards = await buildProjectCards('w', [a, b, t], catalog, new Set(), [], encode);
  const idx = await indexDefinitions('w', cards, [a, b, t], catalog, encode, true);
  expect(idx.data.get('q')!.delivery).toHaveLength(3);
  expect(idx.data.get('q')!.actions).toHaveLength(4);
  expect(
    projectWorklines(idx, true)
      .find((o) => o.meeting === 'q')
      ?.lines.some((l) => l.key === 'q3'),
  ).toBe(true);
});
it('scores a line before reading labels and counts a cross-project source as a disagreement', async () => {
  const { lineReport } = await import('../../../scripts/knowledge/meeting-worklines.js');
  const refs = [a, b, q].map((x) => ({ meetingId: x.id, scopeId: x === b ? '1' : '0', kind: 'project' }));
  const result = lineReport([await run()], refs, new Set(), ['q']);
  expect(result).toMatchObject({
    withLines: 1,
    withMultiple: 1,
    comparable: 1,
    mixed: 1,
    accepted: { hit: 1, unnamedHit: 1 },
  });
  expect(JSON.stringify(result)).not.toMatch(/worker|泵站|码头|q0/);
});
it('never reassigns an already selected project in the coverage report', async () => {
  const { goalReport } = await import('../../../scripts/knowledge/meeting-goals.js');
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const refs = [{ meetingId: 'q', scopeId: '0', kind: 'project', boundAt: '4' }];
  const report = businessReport([q], catalog, refs, [], new Map(), new Map(), () => []);
  const score = (prev: string[] = [], deny: string[] = []) =>
    goalReport(
      [q],
      catalog,
      new Set(deny),
      prev.map((scope) => ({ meeting: 'q', scope })),
      [],
      new Map(),
      true,
      report,
      [],
      refs,
      [],
      [],
    );
  const row = await run();
  expect(score().withCards(['q'], [], [], [row]).project.hit).toBe(1);
  expect(score(['1']).withCards(['q'], [], [], [row]).project.conflict).toBe(1);
  expect(score([], ['q:0']).withCards(['q'], [], [], [row]).covered).toBe(0);
  expect(score().withCards(['q'], [], [], [{ ...row, lines: [] }]).covered).toBe(0);
});
it('tests whether two different actions converge on the same independent meeting before consulting the reference', async () => {
  const { lineReport } = await import('../../../scripts/knowledge/meeting-worklines.js');
  const refs = [a, b, q].map((x) => ({ meetingId: x.id, scopeId: '0', kind: 'project' }));
  const row = await run();
  const audit = (r: typeof row) => lineReport([r], refs, new Set(), ['q']);
  expect(audit(row)).toMatchObject({ bundle: { comparable: 1, same: 1 }, owner: { same: 1 } });
  const duplicate = { ...row, lines: [row.lines[0], row.lines[0]] };
  expect(audit(duplicate).bundle.comparable).toBe(0);
  const split = { ...row, lines: row.lines.map((l, i) => ({ ...l, sources: [l.sources[i]] })) };
  expect(audit(split).bundle.comparable).toBe(0);
  const shared = {
    ...row,
    lines: row.lines.map((l) => ({ ...l, sources: l.sources.map((s) => ({ ...s, statement: 0 })) })),
  };
  expect(audit(shared).bundle.comparable).toBe(0);
});
it('allows one matching historical delivery when both meetings independently establish the project identity', async () => {
  const other = doc('q', [pumps], 0, '3');
  const vote = await run([a, r, other]);
  expect(vote.witnessed).toBe('0');
  expect(vote.accepted).toBeUndefined();
  expect((await run([a, r, { ...other, text: '东山建设开工。' + pumps + '。' }])).witnessed).toBeUndefined();
  expect((await run([a, r, other], true, ['q:0'])).witnessed).toBeUndefined();
  expect((await run([a, r, other], true, ['a:0'])).witnessed).toBeUndefined();
  expect((await run([a, r, q])).witnessed).toBeUndefined();
});
it('reports distinct recurring work inside each reference project even if no anchor is available', async () => {
  const { lineReport } = await import('../../../scripts/knowledge/meeting-worklines.js');
  const unlabelled = [doc('a', [pumps, cranes]), doc('b', [pumps, cranes]), q];
  const refs = unlabelled.map((x) => ({ meetingId: x.id, scopeId: '0', kind: 'project' }));
  const row = await run(unlabelled);
  expect(row.proposed).toBeUndefined();
  const report = (r: typeof row) => lineReport([r], refs, new Set(), ['q']).projects;
  expect(report(row)).toMatchObject({ known: 1, recurring: 1, separate: 1 });
  expect(report({ ...row, lines: row.lines.map((l) => ({ ...l, terms: ['同一事项'] })) }).separate).toBe(0);
  expect(report({ ...row, lines: [row.lines[0]] }).separate).toBe(0);
});
it('tests client overlap as a post-hoc comparison only, including shared clients of different projects', async () => {
  const { lineReport } = await import('../../../scripts/knowledge/meeting-worklines.js');
  const row = await run();
  const refs = [a, b, q].map((x) => ({ meetingId: x.id, scopeId: x === b ? '1' : '0', kind: 'project' }));
  const clients = [a, b, q].map((x) => ({ meetingId: x.id, scopeId: 'bank', kind: 'client' }));
  const audit = (deny: string[]) => lineReport([row], [...refs, ...clients], new Set(deny), ['q']);
  expect(audit([]).sharedClient).toMatchObject({ comparable: 1, mixed: 1, same: 0 });
  expect(audit(['b:bank']).sharedClient).toMatchObject({ comparable: 1, mixed: 0, same: 1 });
  expect(audit(['q:bank']).sharedClient.comparable).toBe(0);
  expect(audit([]).accepted).toEqual(audit(['q:bank']).accepted);
});
