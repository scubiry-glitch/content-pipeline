/**
 * 策略自动选中的 cp（claude-cli）失败 → 改跑一次 staged（不论失败原因：超时 / 输出坏 / 网关）
 */
import { describe, it, expect, vi } from 'vitest';
import { autoCpFallbackToStaged } from '../../../src/modules/meeting-notes/runs/cpFallback.js';

const DEC = { mode: 'claude-cli', important: true, importanceSource: 'auto', auto: true, reason: '标题含「战略」' };

function fakeDb(meta: any, stagedActive = false) {
  const sqls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    sqls.push({ sql, params });
    if (/SELECT metadata FROM mn_runs/.test(sql)) return { rows: meta ? [{ metadata: meta }] : [] };
    if (/metadata->>'mode' = 'staged'/.test(sql)) return { rows: stagedActive ? [{ '?column?': 1 }] : [] };
    return { rows: [] };
  });
  return { sqls, query };
}
const args = { runId: 'r1', mode: 'claude-cli', scope: { kind: 'meeting', id: 'm1' }, axis: 'all', preset: 'standard', error: 'claude CLI killed: soft timeout 1200000ms' } as any;

describe('autoCpFallbackToStaged', () => {
  it('自动选中的 cp 失败：入队 staged（带 modeDecision），原 run 记 fallback', async () => {
    const { sqls, query } = fakeDb({ mode: 'claude-cli', modeDecision: DEC });
    const enqueue = vi.fn(async () => ({ ok: true, runId: 'r2' }));
    const r = await autoCpFallbackToStaged({ db: { query }, enqueue }, args);
    expect(r).toEqual({ enqueued: true, runId: 'r2' });
    const req = (enqueue.mock.calls[0] as any[])[0];
    expect(req).toMatchObject({ mode: 'staged', scope: { kind: 'meeting', id: 'm1' }, parentRunId: 'r1', triggeredBy: 'cascade' });
    expect(req.modeDecision).toMatchObject({ mode: 'staged', auto: true, important: true });
    expect(req.modeDecision.reason).toMatch(/cp 失败兜底/);
    expect(sqls.some((x) => /'fallback'/.test(x.sql) && x.params.includes('r2'))).toBe(true);
  });
  it('手动指定的 cp（无 modeDecision）：不兜底', async () => {
    const { query } = fakeDb({ mode: 'claude-cli' });
    const enqueue = vi.fn();
    expect(await autoCpFallbackToStaged({ db: { query }, enqueue }, args)).toEqual({ enqueued: false, reason: 'not-auto' });
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('非 claude-cli 模式 / 非会议 scope：不兜底', async () => {
    const { query } = fakeDb({ modeDecision: DEC });
    const enqueue = vi.fn();
    expect((await autoCpFallbackToStaged({ db: { query }, enqueue }, { ...args, mode: 'staged' })).enqueued).toBe(false);
    expect((await autoCpFallbackToStaged({ db: { query }, enqueue }, { ...args, scope: { kind: 'project', id: 'p' } })).enqueued).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('同会议已有 staged 在排队 / 运行：不重复入队', async () => {
    const { query } = fakeDb({ modeDecision: DEC }, true);
    const enqueue = vi.fn();
    expect(await autoCpFallbackToStaged({ db: { query }, enqueue }, args)).toEqual({ enqueued: false, reason: 'staged-active' });
  });
  it('MN_AUTO_CP_FALLBACK=0：关闭兜底', async () => {
    const { query } = fakeDb({ modeDecision: DEC });
    const enqueue = vi.fn();
    expect((await autoCpFallbackToStaged({ db: { query }, enqueue }, args, { MN_AUTO_CP_FALLBACK: '0' } as any)).reason).toBe('disabled');
  });
});
