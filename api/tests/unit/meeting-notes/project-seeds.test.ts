import { it, expect } from 'vitest';
import { buildProjectCards } from '../../../src/modules/meeting-notes/scope/projectCards.js';
import { indexDefinitions } from '../../../src/modules/meeting-notes/scope/projectDefinitions.js';
import { projectSeeds } from '../../../src/modules/meeting-notes/scope/projectSeeds.js';
import { seedReport } from '../../../scripts/knowledge/meeting-seeds.js';
const encode = async (xs: string[]) => xs.map((t) => [t.includes('港区') ? [1, 0] : [0, 1]]);
const make = (id: string, goal = '完成港区供水管道建设', when = id) => ({
  workspace: 'w',
  id,
  when,
  goals: [goal],
  title: '周会',
  links: new Set<string>(),
  text: id + '。' + goal + '。提交加压泵站调试报告。核对取水设备清单。',
  nodes: ['提交加压泵站调试报告', '核对取水设备清单'].map((text, i) => ({
    key: id + i,
    text,
    sourceText: text,
    kind: 'mn.commitment',
  })),
});
const a = make('1'),
  b = make('2'),
  r = make('3', '落实铁路运输保障', '1');
async function run(docs = [a, b, r], first = true) {
  const cards = await buildProjectCards('w', docs, [], new Set(), [], encode);
  const data = await indexDefinitions('w', cards, docs, [], encode, true);
  return projectSeeds(data, first);
}
it('links independent objectives and distinct deliveries without project names or labels', async () => {
  const row = (await run()).find((t) => t.meeting === '2')!;
  expect(row.seed?.meeting).toBe('1');
  expect(row.seed?.pairs.length).toBeGreaterThanOrEqual(2);
  expect(row.seed?.pairs.every((p) => p.current && p.source)).toBe(true);
});
it('abstains for copies, a single action, a shared timestamp, a different workspace or tied goals', async () => {
  for (const docs of [
    [{ ...a, text: b.text }, b, r],
    [{ ...a, nodes: a.nodes.slice(0, 1) }, b, r],
    [{ ...a, when: '2' }, b, r],
    [{ ...a, workspace: 'other' }, b, r],
    [a, b, r, make('0')],
  ])
    expect((await run(docs)).find((t) => t.meeting === '2')?.seed).toBeUndefined();
  expect((await run([a, { ...b, when: '4' }, r], false)).find((t) => t.meeting === '1')?.seed?.meeting).toBe(
    '2',
  );
});
it('requires independent goal evidence and suppresses conflicts before scoring', async () => {
  expect(
    (await run([a, { ...b, goals: ['提交加压泵站调试报告'] }, r])).find((t) => t.meeting === '2')?.seed,
  ).toBeUndefined();
  const rows = await run();
  const refs = ['1', '2'].map((meetingId) => ({ meetingId, kind: 'project', scopeId: 'p' }));
  const report = (scopeId: string, deny: string[] = []) =>
    seedReport(rows, ['2'], [refs[0], { ...refs[1], scopeId }], new Set(deny), [
      { id: 'p', createdAt: '4', kind: 'project' },
    ]);
  expect(report('p').seed).toMatchObject({ same: 1, different: 0, preCreation: 1 });
  expect(report('q').seed.different).toBe(1);
  expect(report('p', ['1:p']).seed.unknown).toBe(1);
});
