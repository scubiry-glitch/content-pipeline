import { expect, it, vi } from 'vitest';
import {
  originalProject,
  readOriginalProjects,
} from '../../../src/modules/meeting-notes/scope/originalProject.js';
import { completeProjects } from '../../../src/modules/meeting-notes/scope/projectProof.js';
import { factWorkVersions } from '../../../src/modules/meeting-notes/runs/staged/stageFactWork.js';
import type { DeliveryPolicy } from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
const workspace = 'one',
  title = '2026-06-08 关于北岸防洪的验收讨论.txt';
const a = '北岸防洪由甲组承接泵站安装。',
  b = '本周把北岸防洪的复测交给乙组。';
const body = a + '\n\n' + b;
const p = { kind: 'project' as const, id: 'p', name: '北岸防洪', status: 'active', createdAt: '10' };
const q = { ...p, id: 'q', name: '东院扩建' };
const meeting = { id: 'm', ingestedAt: '20', title: '设备例会', date: null, text: body, names: [] };
const policy: DeliveryPolicy = {
  workspace,
  families: new Map(),
  manualProjects: new Map(),
  reservations: [],
  deny: new Set(),
};
const source = { workspace, meeting: 'm', at: '22', first: true, last: true, title, runId: 'r' };
it('identifies a directory project in a longer original title with two different turns', () => {
  expect(originalProject(title, body, [p, q])).toBe('p');
  expect(originalProject(title, body, [q, p])).toBe('p');
  expect(originalProject(title, '旧'.repeat(18000) + '\n\n' + body, [p, q])).toBe('p');
});
it('accepts a project alone as the heading without counting a copied heading as a turn', () => {
  expect(originalProject(p.name, body, [p])).toBe('p');
  expect(originalProject(p.name, p.name + '\n\n' + a, [p])).toBeUndefined();
});
it('counts only distinct recorded turns, keeping a visible rejection outside the transcript', () => {
  const transcript = (summary: string, extra = '') =>
    ['Get达人', '📑 智能总结', summary, '原文', '🟢 说话人1 [00:00:03] ' + a, extra].join('\n\n');
  const second = '🟣 说话人2 [00:00:12] ' + b;
  expect(originalProject(title, transcript(b), [p])).toBeUndefined();
  expect(originalProject(title, transcript('例会', second), [p])).toBe('p');
  expect(originalProject(title, transcript('不属于北岸防洪。', second), [p])).toBeUndefined();
});
it.each([
  ['no heading', '', body],
  ['title only', title, '其他事宜'],
  ['one turn', title, a + b],
  ['repeated', title, a + '\n\n' + a],
  ['hidden', title, a + '\n\n<!--' + b + '-->'],
  ['title echo', title, title + '\n\n' + b],
  ['logistics', title, '北岸防洪。\n\n' + b],
  ['competition', title + '东院扩建', body],
  ['rejected title', '不涉及' + title, body],
  ['veto outside preview', title, body + '\n\n' + '另'.repeat(18000) + '。不属于北岸防洪。'],
  ['example', title, '只举例' + a + '\n\n' + b],
])('rejects %s', (_kind, t, text) => expect(originalProject(t, text, [p, q])).toBeUndefined());
it('excludes ambiguous identities, parent categories and unsafe aliases', () => {
  for (const other of [
    { ...q, name: p.name },
    { ...q, name: p.name + '专项' },
    { ...q, kind: 'client' as const, name: p.name },
    { ...q, parentId: p.id },
  ]) {
    expect(originalProject(title, body, [p, other])).toBeUndefined();
  }
  for (const change of [{ status: 'archived' }, { deliveryOrigin: true }, { commissionKey: 'auto' }])
    expect(originalProject(title, body, [{ ...p, ...change }])).toBeUndefined();
  for (const n of ['北岸', '项目管理', '1234'])
    expect(
      originalProject(title.replaceAll(p.name, n), body.replaceAll(p.name, n), [{ ...p, name: n }]),
    ).toBeUndefined();
});
it('requires word boundaries on both sides of Latin names', () => {
  const scope = { ...p, name: 'tide' };
  const match = (t: string) =>
    originalProject(title.replaceAll(p.name, t), body.replaceAll(p.name, t), [scope]);
  expect(match(' TIDE ')).toBe('p');
  expect(match(' riptide ')).toBeUndefined();
});
function fake(rows: (typeof source)[] = [source], texts = [{ id: 'm', content: body }]) {
  const query = vi.fn(async (sql: string, params?: unknown[]) => ({
    rows: sql.includes('mn_runs') ? rows : texts,
  }));
  return { query };
}
it('does not admit a future project into the arrival catalog', async () => {
  const db = fake();
  const result = await readOriginalProjects(db, workspace, [meeting], [{ ...p, createdAt: '21' }]);
  expect(result.first.size).toBe(0);
  expect(result.back.get('m')).toBe('p');
  expect(db.query).toHaveBeenCalledTimes(2);
  for (const [sql, params] of db.query.mock.calls) {
    expect(sql).toContain('workspace_id=$1');
    expect(sql).toContain('is_hidden IS NOT TRUE');
    expect(sql).toContain('confidentiality IN');
    expect(params).toEqual(
      sql.includes('FROM mn_runs') ? [workspace, ['m'], factWorkVersions] : [workspace, ['m']],
    );
  }
});
it.each([{ workspace: 'other' }, { meeting: 'other' }, { title: '' }, { at: '19' }, { runId: '' }])(
  'omits unavailable run %o',
  async (change) => {
    const db = fake([{ ...source, ...change }]);
    const result = await readOriginalProjects(db, workspace, [meeting], [p]);
    expect(result.back.size + result.first.size).toBe(0);
    expect(db.query).toHaveBeenCalledTimes(1);
  },
);
it('never mixes first and latest runs or trusts an unavailable transcript', async () => {
  const db = fake([
    { ...source, last: false },
    { ...source, first: false, title: '别的主题' },
  ]);
  const result = await readOriginalProjects(db, workspace, [meeting], [p]);
  expect(result.first.get('m')).toBe('p');
  expect(result.back.size).toBe(0);
  expect((await readOriginalProjects(fake([source], []), workspace, [meeting], [p])).first.size).toBe(0);
});
it('keeps normal competing agenda, denial and existing assignment protections', async () => {
  const { back } = await readOriginalProjects(fake(), workspace, [meeting], [p, q]);
  const run = (x: DeliveryPolicy, projects: string[] = []) =>
    completeProjects([], [meeting], [p, q], new Map(), new Map([['m', { projects, clients: [] }]]), x, back);
  expect(run(policy)).toHaveLength(1);
  expect(run(policy, [q.name])).toHaveLength(0);
  expect(run({ ...policy, deny: new Set(['m:p']) })).toHaveLength(0);
  expect(run({ ...policy, reservations: [{ name: p.name, owner: null, person: true }] })).toHaveLength(0);
  const prior = [{ kind: 'client' as const, id: 'z', name: '南风社', meetings: ['m'] }];
  expect(completeProjects(prior, [meeting], [p, q], new Map(), undefined, policy, back)).toEqual(prior);
});
