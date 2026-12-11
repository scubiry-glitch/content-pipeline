/**
 * ADR-006 P6.13：协调房间主图「承诺漏斗」+ 节奏数据修正
 * - 漏斗逐级是子集，「说话人 N」等占位不算具名（与拖延的形状同一口径），逾期按 7 天宽限
 * - 节奏数据按日期排序（原来 String(Date) 按字母排，12 月排到 10 月前），并返回支线小时
 */
import { describe, expect, it, vi } from 'vitest';
import { buildCommitmentFlow, buildCommitmentFunnel, type DelayCommitment } from '../../../src/modules/ceo/rooms/tower/delayShape.js';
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

describe('P6.13 · 承诺进出（替换按钟点的热力图）', () => {
  it('按周（周一起）统计新增与到期，到期分办结 / 逾期（7 天宽限）', () => {
    const today = '2026-12-11'; // 周五，本周一 12-07
    const many = Array.from({ length: 10 }, () => c({ meetingDate: '2026-12-08' }));
    const flow = buildCommitmentFlow([
      ...many,
      c({ meetingDate: '2026-11-30', dueAt: '2026-11-25' }), // 11-23 那周到期，已逾期
      c({ meetingDate: '2026-11-30', dueAt: '2026-11-26', status: 'done' }), // 同周到期，已办结
      c({ meetingDate: '2026-11-30', dueAt: '2026-12-09' }), // 本周到期，宽限内
      c({ meetingDate: '2025-01-06' }), // 窗口外
    ], today);
    expect(flow.unit).toBe('week');
    expect(flow.buckets.map((b) => b.start)).toEqual(['2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07']);
    const by = Object.fromEntries(flow.buckets.map((b) => [b.start, b]));
    expect(by['2026-12-07']).toMatchObject({ created: 10, due: 1, dueDone: 0, dueLate: 0 });
    expect(by['2026-11-30']).toMatchObject({ created: 3, due: 0 });
    expect(by['2026-11-23']).toMatchObject({ created: 0, due: 2, dueDone: 1, dueLate: 1 });
  });

  it('近 8 周进出不足 10 条时改按月看近 8 个月', () => {
    const flow = buildCommitmentFlow([
      c({ meetingDate: '2026-07-15', dueAt: '2026-08-01' }),
      c({ meetingDate: '2026-07-20' }),
      c({ meetingDate: '2026-12-02' }),
    ], '2026-12-11');
    expect(flow.unit).toBe('month');
    expect(flow.buckets.map((b) => b.start)).toEqual(['2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
    const by = Object.fromEntries(flow.buckets.map((b) => [b.start, b]));
    expect(by['2026-07-01'].created).toBe(2);
    expect(by['2026-08-01']).toMatchObject({ due: 1, dueLate: 1 });
    expect(by['2026-12-01'].created).toBe(1);
  });
});
