import { expect, it, vi } from 'vitest';
import {
  availableBindings,
  historyDays,
  scoreProject,
  replayHistory,
} from '../../../scripts/knowledge/meeting-history.js';

it('按天同时留出，排除无日期和未来会议，不修改先前窗口', () => {
  const days = historyDays([
    { id: 'b', date: '2026-01-02' },
    { id: 'c', date: null },
    { id: 'a', date: '2026-01-01' },
    { id: 'd', date: '2026-01-02 12:00' },
  ]);
  expect(days).toEqual([
    { prior: new Set(), incoming: ['a'] },
    { prior: new Set(['a']), incoming: ['b', 'd'] },
  ]);
});
it('区分未命中、无参照、排除、多项目和错绑', () => {
  expect(scoreProject(['a'], [])).toBe('miss');
  expect(scoreProject(['a'], ['a'])).toBe('hit');
  expect(scoreProject([], ['a'])).toBe('unverified');
  expect(scoreProject(['a'], ['b'])).toBe('conflict');
  expect(scoreProject(['a', 'b'], ['b'])).toBe('ambiguous');
  expect(scoreProject([], ['a'], ['a'])).toBe('excluded');
});
it('基线不符时回滚且不读取会议', async () => {
  const query = vi.fn(async (_sql: string) => ({ rows: [] }));
  await expect(replayHistory({ query }, 'w')).rejects.toThrow('baseline');
  expect(query.mock.calls.map(([s]) => s.split(' ')[0])).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
});
it('按入库顺序逐场回放补录，同一时间按会议 ID 排序', () => {
  const input = [
    { id: 'c', date: '2026-01-01', ingestedAt: '2026-03-02' },
    { id: 'b', date: '2026-02-01', ingestedAt: '2026-03-01' },
    { id: 'a', date: '2026-02-01', ingestedAt: '2026-03-01' },
  ];
  expect(historyDays(input, 'arrival').map((x) => x.incoming)).toEqual([['a'], ['b'], ['c']]);
});
it('绑定时间必须严格早于本批，不使用同刻、后来补标和时间未知的记录', () => {
  const a = { meetingId: 'a', scopeId: 's', boundAt: '2026-01-02T00:00:00.000001Z' };
  expect(
    availableBindings(
      [
        a,
        { ...a, boundAt: undefined },
        { ...a, boundAt: '2026-01-02T00:00:00.000002Z' },
        { ...a, boundAt: '2026-01-03T00:00:00.000000Z' },
      ],
      '2026-01-02T00:00:00.000002Z',
    ),
  ).toEqual([a]);
});

it('标题敏感性抽取十个有唯一参照的会议，不依赖输入顺序，不让无参照混入', async () => {
  const { titleAuditSample } = await import('../../../scripts/knowledge/meeting-history.js');
  const ids = Array.from({ length: 16 }, (_, i) => String(i));
  const history = ids.slice(1).map((meetingId) => ({ meetingId, scopeId: 's' }));
  history.push({ meetingId: '1', scopeId: 'other' });
  const sample = titleAuditSample(ids, history);
  expect(sample.size).toBe(10);
  expect(sample.has('0') || sample.has('1')).toBe(false);
  expect([...titleAuditSample([...ids].reverse(), history)]).toEqual([...sample]);
  expect(titleAuditSample(['0', '1'], history).size).toBe(0);
});
