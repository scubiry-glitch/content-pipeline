import { it, expect } from 'vitest';
import { buildBoard } from '../../../src/modules/content-library/views/storylineBoard.js';
import type { LineFact } from '../../../src/modules/content-library/storylines/issues.js';
import type { BusinessEdge } from '../../../src/modules/meeting-notes/index.js';
const now = new Date('2026-04-01');
const d: LineFact = {
  id: 'a',
  kind: 'decision',
  text: '验收后结算',
  meetingId: 'one',
  state: 'current',
  at: '2026-01-01',
};
const c: LineFact = {
  ...d,
  id: 'c',
  kind: 'commitment',
  text: '交付联调报告',
  implements: 'a',
  owner: '陈工',
  due: '2026-03-01',
  state: 'on_track',
};
const next: LineFact = { ...d, id: 'b', text: '付款改为分期', meetingId: 'two', at: '2026-02-01' };
const edge: BusinessEdge = {
  rel: 'progresses',
  to: 'commitment:c',
  at: '2026-03-03',
  meetingId: 'three',
  turn: 9,
  cross: true,
  status: 'active',
};
const line = { key: 'a', lineId: 'a', label: '交付', ids: ['decision:a', 'decision:b'] };
const board = (facts: LineFact[], edges: BusinessEdge[], since?: string) =>
  buildBoard([line], facts, now, since, undefined, undefined, edges);
it('主线与子议题用同一份承诺和证据，履约更新发生在汇报会议，重复读取稳定', () => {
  const b = board([d, c], [edge]);
  const l = b.items[0];
  expect(l.brief?.current).toEqual(['decision:a']);
  expect(l.brief?.next).toEqual(['commitment:c']);
  expect(l.brief?.blockers).toEqual(['commitment:c']);
  expect(l.brief?.latest).toMatchObject({ rel: 'progresses', turn: 9, at: edge.at });
  expect(l.issues[0].brief).toEqual(l.brief);
  expect(board([c, d], [edge, edge])).toEqual(b);
  expect(board([d, c], []).version).not.toBe(b.version);
  expect(board([d, c], [edge], '2026-03-05').items[0].brief?.latest).toBeUndefined();
  const finished = board(
    [d, { ...c, state: 'done' }],
    [edge, { ...edge, rel: 'completes', at: '2026-03-05' }],
  ).items[0];
  expect(finished.brief).toMatchObject({ next: [], blockers: [], latest: { rel: 'completes' } });
});
it('提案与冲突线索不替代有效决定，未归线来源与关系保留且不扩大归属', () => {
  const proposal: BusinessEdge = {
    ...edge,
    from: 'decision:b',
    to: 'decision:a',
    rel: 'supersedes',
    status: 'proposed',
  };
  const issue = { ...proposal, rel: 'conflicts_with', status: 'clue' as const };
  const b = board([d, next], [proposal, issue]);
  expect(b.items[0].brief?.current).toHaveLength(2);
  expect(b.items[0].brief?.latest?.rel).not.toBe('supersedes');
  expect(b.items[0].brief?.events).toHaveLength(2);
  const un = buildBoard([], [d, next], now, undefined, undefined, undefined, [issue]);
  expect(un.unassignedBrief?.events).toHaveLength(1);
  expect(un.totals.assigned).toBe(0);
  expect(board([d], [proposal]).items[0].brief?.events).toEqual([]);
});
it('不把重申、补录、已解决问题或完成承诺列为本期新增决定或待办', () => {
  const repeat = { ...next, text: d.text };
  const question: LineFact = { ...d, kind: 'question', state: 'resolved', related: 'a' };
  const b = board(
    [d, repeat, question, { ...c, state: 'cancelled' }],
    [{ ...edge, from: 'decision:b', to: 'decision:a', rel: 'reaffirms' }],
    '2026-01-20',
  );
  expect(b.items[0].brief).toMatchObject({ blockers: [], next: [] });
  expect(b.items[0].brief?.latest).toBeUndefined();
});

it('重复表述保留每个来源的关系；近期有履约进展时不误报停滞', () => {
  const repeat = { ...next, text: d.text };
  const recent = { ...edge, at: '2026-03-30' };
  const reaffirm = {
    ...edge,
    rel: 'reaffirms',
    from: 'decision:b',
    to: 'decision:a',
    meetingId: 'two',
    at: '2026-02-01',
  };
  const b = board([d, repeat, c], [recent, reaffirm]);
  expect(b.items[0].stalled).toBe(false);
  expect(b.items[0].lastChange).toBe(recent.at);
  expect(b.items[0].brief?.context).toEqual([]);
  expect(b.items[0].brief?.events).toHaveLength(2);
  expect(board([d, repeat, c], [recent, reaffirm], '2026-03-31').version).toBe(b.version);
});
it('独立证据沿承诺回溯到决策，不穿透无关工作或候选关系', () => {
  const action = { ...c, implements: undefined };
  const link = {
    ...edge,
    rel: 'implements',
    from: 'commitment:c',
    to: 'decision:a',
    meetingId: 'one',
    cross: false,
    at: d.at!,
  };
  const b = board([d, action], [edge, link]);
  expect(b.items[0].brief?.events.map((e) => e.rel)).toEqual(['progresses', 'implements']);
  expect(b.items[0].sourceCount).toBe(1);
  expect(b.items[0].brief?.context).toEqual([action]);
  expect(board([d, action], [edge, { ...link, status: 'proposed' }]).items[0].brief?.events).toHaveLength(1);
});
