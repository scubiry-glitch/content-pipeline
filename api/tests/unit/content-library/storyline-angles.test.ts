import { expect, it } from 'vitest';
import { buildAngles } from '../../../src/modules/content-library/storylines/angles.js';
import { changeTabs } from '../../../src/modules/content-library/storylines/anglePreferences.js';
import { compareMemberships } from '../../../src/modules/content-library/views/routeImpact.js';
import type { Track } from '../../../src/modules/content-library/storylines/perspectives.js';
const track = (id: string, family = id): Track => ({
  key: id,
  label: id,
  lastAt: null,
  facts: [{ id: 'decision:' + id, kind: 'decision', text: id, meetingId: id, turn: 1, family, project: 'p' }],
});
const edge = (id: string) => ({
  from: 'decision:' + id,
  to: 'decision:o',
  cross: true,
  rel: 'based_on',
  meetingId: id,
  at: '2026-10-01',
  turn: 2,
  status: 'active' as const,
});
const o = track('o'),
  a = track('a'),
  b = track('b'),
  c = track('c');
const run = (lines: Track[], edges = [edge('a'), edge('b')], space = 'ws') =>
  buildAngles(space, null, lines, edges, new Map(lines.map((t) => [t.key, t.facts[0].family]))).find(
    (v) => v.kind === 'based_on' && v.anchor?.meetingId === 'o',
  );
it('一项决定、两条线，重投去重。新会自动进入，撤回至零仍保留相同引用', () => {
  const v = run([o, a, b], [edge('a'), edge('b'), edge('a')])!;
  expect(v.recommended).toBe(true);
  expect(v.matches.map((m) => m.key).sort()).toEqual(['a', 'b']);
  const next = run([c, o, b, a], [edge('b'), edge('c'), edge('a')])!;
  expect(next.id).toBe(v.id);
  expect(next.version).not.toBe(v.version);
  expect(next.matches).toHaveLength(3);
  expect(run([o, a, b], [])).toMatchObject({ id: v.id, recommended: false, matches: [] });
  expect(run([o, a, b], undefined, 'other')?.id).not.toBe(v.id);
});
it('同名、同场副本、错项目、无引文、多归属、撤回不产生推荐', () => {
  for (const fact of [{ project: 'x' }, { state: 'withdrawn' }, { family: 'o' }]) {
    expect(run([o, a, { ...b, facts: [{ ...b.facts[0], ...fact }] }])?.recommended).toBe(false);
  }
  expect(run([o, a, b, { ...a, key: 'alias' }])?.recommended).toBe(false);
  expect(run([o, a, b], [edge('a'), { ...edge('b'), turn: 0 }])?.recommended).toBe(false);
  expect(run([a, b])).toBeUndefined();
});
it('同场落实和跨会引用分别计算，不推断依赖', () => {
  const work = [a, b].map((t) => ({
    ...t,
    facts: [{ ...t.facts[0], meetingId: 'o', family: 'o', kind: 'commitment', id: 'commitment:' + t.key }],
  }));
  const edges = work.map((t) => ({
    ...edge(t.key),
    from: t.facts[0].id,
    meetingId: 'o',
    cross: false,
    rel: 'implements',
  }));
  const r = buildAngles('w', null, [o, ...work], edges, new Map([['o', 'o']]));
  expect(r.filter((v) => v.recommended).map((v) => v.kind)).toEqual(['implements']);
});
it('页签去重、改名排序、关闭、忽略仅改变个人偏好', () => {
  const act = (id: string) => ({ action: 'pin' as const, id });
  const one = changeTabs({ pins: [], ignored: [] }, act('a'));
  const two = changeTabs(changeTabs(one, act('b')), act('a'));
  expect(two.pins).toHaveLength(2);
  const moved = changeTabs(changeTabs(two, { action: 'rename', id: 'b', name: '验收' }), {
    action: 'left',
    id: 'b',
  });
  expect(moved.pins[0]).toEqual({ id: 'b', name: '验收' });
  expect(changeTabs(moved, { action: 'close', id: 'b' })).toEqual(one);
  expect(changeTabs(one, { action: 'ignore', id: 'c', version: 'v' }).ignored).toEqual([
    { id: 'c', version: 'v' },
  ]);
});
it('停用预览按来源区分保留、转线、失去和新增，部分退出单列', () => {
  const line = (key: string, ids: string[]) => ({
    key,
    members: ids.map((id) => ({ kind: 'document', id })),
  });
  const r = compareMemberships(
    [line('A', ['1', '2', '3', '4']), line('B', ['4'])],
    [line('A', ['1']), line('B', ['2', '4', '5'])],
  );
  expect(r).toMatchObject({ same: 1, moved: 1, lost: 1, gained: 1, partial: 1, before: 5, after: 4 });
});
