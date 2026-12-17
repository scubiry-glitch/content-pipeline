import { it, expect } from 'vitest';
import { compareMethods } from '../../../scripts/knowledge/meeting-methods.js';
const d = {
  workspace: 'w',
  id: 'm',
  family: 'f',
  when: '3',
  text: '周末更新仓库门禁。',
  title: '',
  goals: ['仓库门禁'],
  nodes: [],
  links: new Set<string>(),
};
const old = { ...d, id: 'h', family: 'p', when: '1', text: '更新仓库门禁和录像。' };
const scopes = [{ id: 'p', name: '暖风工程', kind: 'project' as const, status: 'active' }];
const ref = { meetingId: 'h', scopeId: 'p', kind: 'project', boundAt: '2', confirmed: true };
const sample = { ...ref, meetingId: 'm' };
const encode = async (xs: string[]) => xs.map((t) => [t.includes('门禁') ? [1, 0] : [0, 1]]);
async function run(source = old, feedback = ref, held = ['m'], denied: string[] = []) {
  return compareMethods('w', [source, d], scopes, [feedback, sample], new Set(denied), held, encode);
}
it('counts only distinct earlier operator feedback and keeps predictions separate from coverage', async () => {
  const r = await run();
  expect(r.holdout.learned.project).toMatchObject({ total: 1, hit: 1, fromHistory: 1 });
  expect(r.holdout.directory.project.fromHistory).toBe(0);
  expect(r.holdout.related.project.fromHistory).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/门禁|暖风/);
});
it('isolates holdout families, duplicate text, equal dates, future labels, machine tags and rejected history', async () => {
  for (const result of [
    await run({ ...old, workspace: 'else' }),
    await run({ ...old, family: 'f' }),
    await run({ ...old, text: d.text }),
    await run({ ...old, when: '3' }),
    await run(old, { ...ref, boundAt: '3' }),
    await run(old, { ...ref, confirmed: false }),
    await run(old, ref, ['h', 'm']),
    await run(old, ref, ['m'], ['h:p']),
  ])
    expect(result.holdout.learned.project.fromHistory).toBe(0);
});
it('does not count rejection as a hit and never offers a denied assignment', async () => {
  const result = await run(old, ref, ['m'], ['m:p']);
  expect(result.holdout.learned.project).toMatchObject({ hit: 0, offered: 0 });
});

it('keeps every visible record in the denominator without guessing from blank content', async () => {
  const blank = { ...d, text: ' ', title: '', goals: [] };
  const result = await compareMethods('w', [blank], scopes, [sample], new Set(), ['m'], encode);
  expect(result.all.fused).toMatchObject({ records: 1, known: 1, anyFirst: 0, project: { offered: 0 } });
});
it('ranks recurring substantive references above a passing mention and ignores future context', async () => {
  const target = {
    ...d,
    text: '暖风工程安排门禁。暖风工程要求明天到货。暖风工程安排检查。顺便提到冬季工程。',
  };
  const catalog = [{ ...scopes[0], id: 'b', name: '冬季工程' }, ...scopes];
  const run = async (rows: (typeof d)[]) =>
    compareMethods('w', rows, catalog, [sample], new Set(), ['m'], encode);
  const result = await run([target]);
  expect(result.holdout.fused.project.hit).toBe(1);
  expect((await run([target, { ...old, when: '4' }])).holdout).toEqual(result.holdout);
});
it('distinguishes agreement from both actual coverage and oracle recall', async () => {
  const target = { ...d, text: '暖风工程安排门禁检查。暖风工程更新方案。', goals: ['暖风工程门禁'] };
  const catalog = [...scopes, { ...scopes[0], id: 's', name: '另一个项目' }];
  const r = await compareMethods('w', [target], catalog, [sample], new Set(), ['m'], encode);
  expect(r.all.consensus.project).toMatchObject({ hit: 1, offered: 1 });
  expect((await run()).holdout.consensus.project.offered).toBe(0);
});
