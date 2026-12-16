import { it, expect } from 'vitest';
import { semanticProject } from '../../../src/modules/meeting-notes/scope/projectSemantics.js';
const x = [1, 0],
  y = [0, 1];
const row = (id: string, parts: number[][], when: string) => ({
  id,
  parts,
  when,
  fingerprint: id,
  workspace: 'w',
});
const target = row('new', [x, x, x], '2025-02-01');
const history = ['a', 'b', 'c', 'd'].map((id, i) => ({
  ...row(id, i < 2 ? [x, x] : [y, y], '2025-01-0' + (i + 1)),
  scopeId: i < 2 ? 'p' : 'q',
  boundAt: '2025-01-15',
}));
const classify = (examples = history, m = target) => semanticProject(m, examples, ['p', 'q']);
it('按正文片段和不同来源识别项目，保留出处与分数', () => {
  expect(classify()).toMatchObject({ action: 'bind', scopeId: 'p', sources: ['a', 'b'] });
  expect(classify([...history].reverse())).toEqual(classify());
});
it('拒绝同文副本、跨工作区、事后绑定、自动结果和自身投票', () => {
  for (const patch of [
    { fingerprint: 'a' },
    { fingerprint: 'new' },
    { workspace: 'z' },
    { boundAt: target.when },
    { when: target.when },
    { automatic: true },
    { id: 'new' },
  ]) {
    const r = classify([history[0], { ...history[1], ...patch }, ...history.slice(2)]);
    expect(r?.action).not.toBe('bind');
  }
});
it('两项目证据相当或输入缺失时不选项目', () => {
  expect(classify(history, row('new', [x, y], target.when))?.action).not.toBe('bind');
  expect(classify(history, row('new', [], target.when))).toBeUndefined();
  expect(classify([...history, { ...history[0], scopeId: 'q' }])?.action).not.toBe('bind');
  expect(semanticProject(target, history, [])).toBeUndefined();
});
it('正文和项目含义可独立召回新项目，但没有历史不能只靠名称写入', () => {
  const profiles = [
    { id: 'p', workspace: 'w', vector: x, mentions: 0 },
    { id: 'q', workspace: 'w', vector: y, mentions: 0 },
  ];
  expect(semanticProject(target, [], ['p', 'q'], profiles)).toMatchObject({ action: 'review', scopeId: 'p' });
  expect(semanticProject(target, history, ['p', 'q'], profiles)).toMatchObject({ action: 'bind', scopeId: 'p' });
  expect(
    semanticProject(
      target,
      [],
      ['p', 'q'],
      profiles.map((p) => ({ ...p, workspace: 'other' })),
    ),
  ).toBeUndefined();
});
it('语义模式独立选择，显式其他项目阻断，待审不回落到标题猜测', async () => {
  const { planTags } = await import('../../../src/modules/meeting-notes/scope/autoScope.js');
  const scopes = ['港口', '运输'].map((name, i) => ({
    name,
    id: i ? 'q' : 'p',
    kind: 'project' as const,
    status: 'active',
  }));
  const m = { id: 'new', title: '例会', names: [], date: null, text: '本月计划更新' };
  const decide = (title: string, action: 'bind' | 'review') =>
    planTags([{ ...m, title }], [], scopes, [], new Map(), new Map([['new', { ...classify()!, action }]]));
  expect(decide('例会', 'bind')).toMatchObject([{ id: 'p' }]);
  expect(decide('运输', 'bind')).toEqual([]);
  expect(decide('港口', 'review')).toEqual([]);
});
