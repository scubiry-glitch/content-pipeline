import { it, expect, vi } from 'vitest';
import { pilotWindow, pilotCounts, runPilot } from '../../../src/scripts/storyline-pilot.js';
import { buildBoard } from '../../../src/modules/content-library/views/storylineBoard.js';

it('七天窗口按三种日期排除补录、重绑、未来场次和重复会议', () => {
  const start = '2026-12-10T00:00:00Z',
    now = new Date('2026-12-16T12:00:00Z');
  const m = { id: 'a', meeting_date: start, created_at: start, bound_at: start };
  const before = '2026-12-09T00:00:00Z';
  expect(
    pilotWindow(
      [
        m,
        m,
        { ...m, id: 'b', meeting_date: before },
        { ...m, id: 'c', created_at: before },
        { ...m, id: 'd', meeting_date: '2026-12-20T00:00:00Z' },
      ],
      start,
      now,
    ),
  ).toMatchObject({ newCandidates: 1, backfilled: 1, rebound: 1 });
  expect(() => pilotWindow([], start, new Date('2026-12-18'))).toThrow();
  expect(() => pilotWindow([], 'invalid', now)).toThrow();
});

it('归属按来源去重，另报多线引用和单节点，不输出正文或标识', () => {
  const line = { lineId: 'secret', key: 'hidden', label: 'private', ids: ['decision:secret'] };
  const b = buildBoard(
    [line, { ...line, lineId: 'other' }],
    [
      { kind: 'decision', text: 'secret title', id: 'secret', at: null },
      { kind: 'risk', text: 'hidden', id: 'r', at: null },
    ],
    new Date(),
  );
  const stats = pilotCounts(b);
  expect(stats).toMatchObject({
    lines: 2,
    assigned: 1,
    multiLineSources: 1,
    singletons: 2,
    issues: 2,
    byKind: { decision: { visible: 1, assigned: 1 }, risk: { visible: 1, assigned: 0 } },
  });
  expect(JSON.stringify(stats)).not.toMatch(/secret|private|hidden/);
});

it('只读事务验证项目边界，拒绝配置变化，异常仍回滚', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  await expect(runPilot({ query }, 'ws', 'scope')).rejects.toThrow();
  expect(query.mock.calls[0][0]).toContain('READ ONLY');
  expect(query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  expect(query.mock.calls[1][1]).toEqual(['ws', 'scope']);
});
