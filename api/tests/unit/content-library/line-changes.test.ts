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
