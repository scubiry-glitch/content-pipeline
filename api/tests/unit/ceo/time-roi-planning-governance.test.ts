import { describe, expect, it, vi } from 'vitest';
import { aggregateTimeRoi } from '../../../src/modules/ceo/aggregators/time-roi.js';
import { CeoScheduler } from '../../../src/modules/ceo/pipelines/scheduler.js';
import { generatePlanningFromLedger } from '../../../src/modules/ceo/planning/generator.js';
import { isPlaceholderOwnerName } from '../../../src/modules/ceo/planning/signals.js';
import { resolveCommitmentDueDate } from '../../../src/modules/meeting-notes/parse/dueDateResolver.js';
import { batchTriageCommitments } from '../../../src/modules/meeting-notes/review/commitmentStatusService.js';
import type { CeoEngineDeps } from '../../../src/modules/ceo/types.js';

describe('Step 1 · Weekly Time ROI aggregator + scheduler', () => {
  it('aggregateTimeRoi aggregates v_mn_meeting weekly durations and writes workspace-scoped rows', async () => {
    const queries: Array<{ sql: string; params: any[] }> = [];
    const deps = {
      db: {
        query: vi.fn(async (sql: string, params: any[] = []) => {
          queries.push({ sql, params });
          if (sql.includes('FROM v_mn_meeting')) {
            return {
              rows: [
                { mtg_at: '2026-12-07T02:00:00Z', duration_min: 60 },
                { mtg_at: '2026-12-08T04:00:00Z', duration_min: 45 },
                { mtg_at: '2026-12-02T03:00:00Z', duration_min: 90 },
              ],
            };
          }
          return { rows: [] };
        }),
      },
    } as unknown as CeoEngineDeps;

    const out = await aggregateTimeRoi(deps, 'system', 'ws-default');
    expect(out.inserted).toBe(2);
    expect(out.weeks).toEqual(['2026-12-07', '2026-11-30']);
    const insertCalls = queries.filter((q) => q.sql.includes('INSERT INTO ceo_time_roi'));
    expect(insertCalls).toHaveLength(2);
    // 2026-12-07 week: 1.75h meetings → deepFocus = 45 - 1.75*1.15 - 5 = 37.99
    expect(insertCalls[0].params[1]).toBe('2026-12-07');
    expect(insertCalls[0].params[4]).toBe(1.75);
    expect(insertCalls[0].params[5]).toBe(18);
  });

  it('CeoScheduler.maybeDailyDerivedTick invokes refreshTimeRoi alongside attention and L4', async () => {
    const refreshAttention = vi.fn(async () => ({ scopes: 1, inserted: 1, failed: 0 }));
    const refreshTimeRoi = vi.fn(async () => ({ inserted: 4, weeks: ['2026-12-07'] }));
    const refreshL4 = vi.fn(async () => ({ disabled: false, picked: 0, enqueued: 0, failed: 0, skipped: 0 }));
    const sched = new CeoScheduler(
      { db: { query: async () => ({ rows: [] }) } } as any,
      { refreshAttention, refreshTimeRoi, refreshL4 },
    );

    await sched.maybeDailyDerivedTick(new Date(2026, 11, 8, 4, 35));
    expect(refreshAttention).toHaveBeenCalledTimes(1);
    expect(refreshTimeRoi).toHaveBeenCalledTimes(1);
    expect(refreshL4).toHaveBeenCalledTimes(1);
  });
});

describe('Step 2 · Planning DailyFocus actionability ranking', () => {
  it('ranks named-owner commitments ahead of placeholder/unowned dateless commitments on same priority', () => {
    expect(isPlaceholderOwnerName('说话人3')).toBe(true);
    expect(isPlaceholderOwnerName('Speaker 1')).toBe(true);
    expect(isPlaceholderOwnerName('赵一濛')).toBe(false);

    const out = generatePlanningFromLedger({
      nowIso: '2026-12-08T02:00:00.000Z',
      commitments: [
        {
          id: 'c-placeholder-newer',
          text: '银联外部行业观察占位记录',
          owner_name: '说话人4',
          person_id: null,
          meeting_id: 'm1',
          state: 'on_track',
          progress: 0,
          due_at: null,
          overdue_days: null,
          unowned: true,
          source: 'staged',
          updated_at: '2026-12-07T00:00:00.000Z',
          evidence_at: '2026-12-07T00:00:00.000Z',
          display_state: 'ok',
          confidentiality: 'internal',
        },
        {
          id: 'c-named-earlier',
          text: '确认贵阳旅居首批商家入驻签约条款',
          owner_name: '赵一濛',
          person_id: 'p1',
          meeting_id: 'm2',
          state: 'on_track',
          progress: 0,
          due_at: null,
          overdue_days: null,
          unowned: false,
          source: 'staged',
          updated_at: '2026-12-05T00:00:00.000Z',
          evidence_at: '2026-12-05T00:00:00.000Z',
          display_state: 'ok',
          confidentiality: 'internal',
        },
      ],
      decisions: [],
      assumptions: [],
      attention: [],
    });

    expect(out.dailyFocus[0].dependsOnIds).toEqual(['c-named-earlier']);
    expect(out.dailyFocus[1].dependsOnIds).toEqual(['c-placeholder-newer']);
  });
});

describe('Step 3 · Due date resolver & batch commitment triage', () => {
  it('resolveCommitmentDueDate converts Chinese relative dates accurately against meeting anchor', () => {
    // 2026-12-08 is Tuesday
    const anchor = '2026-12-08T10:00:00Z';
    expect(resolveCommitmentDueDate('2026-12-20', '任意内容', anchor)).toBe('2026-12-20');
    expect(resolveCommitmentDueDate(null, '团队12月10日前全员到贵阳访客', anchor)).toBe('2026-12-10');
    expect(resolveCommitmentDueDate(null, '1月15日前提交跨年结算单', anchor)).toBe('2027-01-15');
    expect(resolveCommitmentDueDate(null, '明天同步给法务复核', anchor)).toBe('2026-12-09');
    expect(resolveCommitmentDueDate(null, '本周五前给出三套报价方案', anchor)).toBe('2026-12-11');
    expect(resolveCommitmentDueDate(null, '下周三拉通银行接口', anchor)).toBe('2026-12-16');
    expect(resolveCommitmentDueDate(null, '两周内完成灰度测试', anchor)).toBe('2026-12-22');
    expect(resolveCommitmentDueDate(null, '本月底前上线一期', anchor)).toBe('2026-12-31');
    expect(resolveCommitmentDueDate(null, '没有时间线索的普通承诺', anchor)).toBeNull();
  });

  it('batchTriageCommitments supports dryRun preview and excludes dated rows', async () => {
    const queries: string[] = [];
    const db = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM v_commitment_ledger')) {
          return { rows: [{ id: '11111111-1111-4111-8111-111111111111' }, { id: '22222222-2222-4222-8222-222222222222' }] };
        }
        return { rows: [] };
      }),
    };

    const preview = await batchTriageCommitments(db as any, 'ws-1', {
      mode: 'archive_stale_undated',
      olderThanDays: 60,
      dryRun: true,
    });
    expect(preview.dryRun).toBe(true);
    expect(preview.matched).toBe(2);
    expect(preview.updated).toBe(0);
    expect(queries[0]).toContain('due_at IS NULL');
    expect(queries[0]).toContain('make_interval(days =>');
  });
});
