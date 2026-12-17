import { expect, it } from 'vitest';
import type { LineFact } from '../../../src/modules/content-library/storylines/issues.js';
import { summarizeLine } from '../../../src/modules/content-library/storylines/changes.js';
const d: LineFact = { id: 'd', kind: 'decision', text: '付款周期七天', at: '2026-01-01' };
const now = new Date('2026-04-01'),
  since = '2026-03-01';
it('提议和复述不能推翻原方案或解除停滞', () => {
  const r = summarizeLine(
    [d, { ...d, id: 'q', kind: 'question', text: '是否改为三天' }, { ...d, id: 'd2', at: '2026-03-30' }],
    now,
    since,
  );
  expect(r.current.map((f) => f.id)).toEqual(['d']);
  expect(r.changes.map((c) => c.type)).toEqual(['repeat']);
  expect(r.stalled).toBe(true);
});
it('显式替代才更新结论，时间迟到只算补录', () => {
  const next = { ...d, id: 'new', text: '付款周期三天', at: '2026-03-30', supersedes: 'd' };
  const x = summarizeLine([next, d, { ...d, id: 'old', text: '设备试点', updated: '2026-03-29' }], now, since);
  expect(x.current.map((f) => f.id)).toContain('new');
  expect(x.current.map((f) => f.id)).not.toContain('d');
  expect(x.changes.map((c) => c.type).sort()).toEqual(['backfill', 'replaced']);
  expect(x.stalled).toBe(false);
  expect(x.version).toBe(
    summarizeLine([d, next, { ...d, id: 'old', text: '设备试点', updated: '2026-03-29' }], now).version,
  );
});
it('完成项不再催办，逾期、无主、反证、风险单条保留', () => {
  const c = { ...d, kind: 'commitment' as const, state: 'open', due: '2026-02-01' };
  const x = summarizeLine(
    [
      c,
      { ...c, id: 'done', state: 'done', updated: '2026-03-02' },
      { ...d, id: 'r', kind: 'risk' },
      { ...d, id: 't', kind: 'tension' },
    ],
    now,
    since,
  );
  expect(x.attention.map((f) => f.id).sort()).toEqual(['d', 'r', 't']);
  expect(x.changes.map((c) => c.type)).toEqual(['completed']);
  expect(x.attention.find((f) => f.id === 'd')?.reasons).toEqual(['overdue', 'unowned']);
});

it('三场替代链及末次行动始终归入首个子议题，复述保留来源', () => {
  const first = { ...d, meetingId: 'm1' };
  const second = { ...d, id: 'b', meetingId: 'm2', at: '2026-02-01', text: '调整账期', supersedes: 'd' };
  const third = { ...d, id: 'c', meetingId: 'm3', at: '2026-03-01', text: '改按月支付', supersedes: 'b' };
  const task = {
    ...third,
    kind: 'commitment' as const,
    id: 'task',
    supersedes: undefined,
    implements: 'c',
    text: '同步合同',
  };
  const repeat = { ...first, id: 'r', meetingId: 'mr', at: '2026-01-02' };
  const data = [task, third, second, repeat, first];
  const x = summarizeLine(data, now);
  expect(x.issues).toHaveLength(1);
  expect(x.issues[0].key).toBe(summarizeLine([first], now).issues[0].key);
  expect(x.issues[0].evolution).toEqual({ meetingCount: 4, currentIds: ['c'], replacedIds: ['b', 'd'] });
  expect(x).toEqual(summarizeLine([...data].reverse(), now));
});

it('异常替代环不能让两个现行决策互相失效', () => {
  const a = { ...d, supersedes: 'b' };
  const b = { ...d, id: 'b', text: '按量采购', supersedes: 'd' };
  const x = summarizeLine([a, b], now);
  expect(x.current).toHaveLength(2);
});
