/**
 * ADR-006 P6.13：协调房间主图「承诺漏斗」+ 节奏数据修正
 * - 漏斗逐级是子集，「说话人 N」等占位不算具名（与拖延的形状同一口径），逾期按 7 天宽限
 * - 节奏数据按日期排序（原来 String(Date) 按字母排，12 月排到 10 月前），并返回支线小时
 */
import { describe, expect, it, vi } from 'vitest';
import { buildCommitmentFunnel, type DelayCommitment } from '../../../src/modules/ceo/rooms/tower/delayShape.js';
import { getRhythmPulse } from '../../../src/modules/ceo/rooms/tower/service.js';

const base: DelayCommitment = {
  id: 'x', text: 't', ownerName: '刘静', unowned: false, status: 'in_progress', dueAt: null, overdueDays: 0,
  meetingId: 'm', meetingTitle: '', meetingDate: '2026-12-01', scopes: [], slipped: false,
};
const c = (p: Partial<DelayCommitment>): DelayCommitment => ({ ...base, ...p });

describe('P6.13 · 承诺漏斗', () => {
  it('全部 → 具名 → 有截止日 → 办结，逐级子集；占位责任人不算具名；逾期扣 7 天宽限', () => {
    const f = buildCommitmentFunnel([
      c({ ownerName: '说话人 1', dueAt: '2026-01-01' }), // 占位：不算具名，即使有截止日
      c({ ownerName: null }),
      c({ unowned: true }),
      c({}), // 具名无截止
      c({ dueAt: '2026-01-01' }), // 具名有截止、早已逾期
      c({ dueAt: '2999-01-01' }), // 具名有截止、未到期
      c({ dueAt: '2026-01-01', status: 'done' }), // 办结
      c({ status: 'done' }), // 办结但无截止：只计 doneAll
    ]);
    expect(f).toEqual({ total: 8, named: 5, namedDue: 3, namedDueDone: 1, namedDueLate: 1, doneAll: 2 });
    expect(f.named).toBeLessThanOrEqual(f.total);
    expect(f.namedDue).toBeLessThanOrEqual(f.named);
    expect(f.namedDueDone + f.namedDueLate).toBeLessThanOrEqual(f.namedDue);
  });
});

describe('P6.13 · 节奏数据', () => {
  it('周按日期排序、键是 YYYY-MM-DD，并带支线小时', async () => {
    const rows = [
      { week_start: new Date('2026-12-07T00:00:00+11:00'), kind: 'main', h: '2' },
      { week_start: new Date('2026-10-12T00:00:00+11:00'), kind: 'main', h: '7' },
      { week_start: new Date('2026-10-12T00:00:00+11:00'), kind: 'branch', h: '6' },
      { week_start: new Date('2026-11-02T00:00:00+11:00'), kind: 'firefighting', h: '1.5' },
    ];
    const deps = { db: { query: vi.fn(async () => ({ rows })) } } as any;
    const r = await getRhythmPulse(deps, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', {});
    expect(r.weeks.map((w) => w.weekStart)).toEqual(['2026-10-12', '2026-11-02', '2026-12-07']);
    expect(r.weeks[0]).toMatchObject({ mainHours: 7, branchHours: 6, firefightingHours: 0 });
    expect(r.weeks[1].firefightingHours).toBe(1.5);
  });
});
