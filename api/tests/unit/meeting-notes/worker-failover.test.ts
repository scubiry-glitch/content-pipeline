import { describe, expect, it, vi } from 'vitest';
import {
  claimMnRun,
  filterClaimableMnRuns,
  finishZombieSweep,
  prepareMnRunClaimWithFailover,
  requeueOrFailMnRun,
} from '../../../src/modules/meeting-notes/runs/workerFailover.js';
import { markWorkerCooldown } from '../../../src/kernel/operations/dispatchPolicy.js';
import { CeoRunQueue } from '../../../src/modules/ceo/pipelines/runQueue.js';

const mockRouting = vi.hoisted(() => ({
  getWorkerId: vi.fn(() => 'local-mac'),
  workerAcceptsModule: vi.fn(() => true),
  resolveTargetWorker: vi.fn(async () => null),
}));
const mockCeoHandler = vi.hoisted(() => ({
  handleCeoRun: vi.fn(),
}));

vi.mock('../../../src/modules/run-routing/index.js', () => mockRouting);
vi.mock('../../../src/modules/ceo/pipelines/runHandlers.js', () => mockCeoHandler);

describe('mn_runs 与 CEO 节点重试降级', () => {
  const ws = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const runId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('在领取更新内复查目标工作区、登记实例、暂停、能力和心跳；兼容无登记表的旧路径', async () => {
    const query = vi.fn(async (_sql: string, _args?: unknown[]) => ({ rows: [] }));
    const item = { runId, node: 'laptop-worker', workerId: 'lease', pid: 1, host: 'mini', failover: false };
    expect(await claimMnRun({ query }, { ...item, dispatchInstance: ws })).toBe(false);
    const [sql, args] = query.mock.calls[0];
    expect(sql).toMatch(/workspace_id\s*=\s*mn_runs.workspace_id/);
    expect(sql).toMatch(/worker\s*=\s*\$5/);
    expect(sql).toMatch(/instance\s*=\s*\$7::uuid/);
    expect(sql).toMatch(/NOT (?:d\.)?paused/);
    expect(sql).toMatch(/'meeting'\s*=\s*ANY\((?:d\.)?features\)/);
    expect(sql).toContain('90 seconds');
    expect(args?.[6]).toBe(ws);
    await claimMnRun({ query }, item);
    expect(query.mock.calls[1][0]).not.toContain('dispatch_workers');
    expect(query.mock.calls[1][1]).toHaveLength(6);
  });

  it('filterClaimableMnRuns 保护在线笔记本不被抢活，离线或冷却时由 local-mac 接管，且永不给 volcano-beijing', async () => {
    const makeDb = (workers: any[]) => ({
      query: vi.fn(async (sql: string) => {
        if (sql.includes("to_regclass('dispatch_workers')")) return { rows: [{ ready: true }] };
        if (sql.includes('FROM dispatch_workers')) return { rows: workers };
        return { rows: [] };
      }),
    });

    const rowOnline = {
      id: runId,
      workspace_id: ws,
      target_worker: 'laptop-worker',
      preferred_worker: 'laptop-worker',
      failed_workers: {},
      created_at: new Date(Date.now() - 120_000),
    };

    // MacBook 在线满载（free=0）：local-mac 不抢
    const busyDb = makeDb([
      { workspace_id: ws, worker: 'laptop-worker', features: ['meeting'], free: 0 },
      { workspace_id: ws, worker: 'local-mac', features: ['meeting'], free: 2 },
    ]);
    expect(await filterClaimableMnRuns(busyDb, 'local-mac', [rowOnline])).toEqual([]);

    // MacBook 离线：local-mac 立即接管；volcano-beijing 绝对禁止
    const offlineDb = makeDb([
      { workspace_id: ws, worker: 'local-mac', features: ['meeting'], free: 2 },
      { workspace_id: ws, worker: 'volcano-beijing', features: ['meeting'], free: 1 },
    ]);
    expect(await filterClaimableMnRuns(offlineDb, 'local-mac', [rowOnline])).toHaveLength(1);
    expect(await filterClaimableMnRuns(offlineDb, 'volcano-beijing', [rowOnline])).toEqual([]);
  });

  it('节点在线按节点判：首选节点只在别的工作区有新鲜心跳（重启后心跳还没铺满）也不被抢', async () => {
    const otherWs = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const row = {
      id: runId,
      workspace_id: ws,
      target_worker: 'cloud-worker-14',
      preferred_worker: 'cloud-worker-14',
      failed_workers: {},
      created_at: new Date(Date.now() - 300_000),
    };
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("to_regclass('dispatch_workers')")) return { rows: [{ ready: true }] };
        if (sql.includes('FROM dispatch_workers')) {
          return {
            rows: [
              { workspace_id: otherWs, worker: 'cloud-worker-14', features: ['meeting'], free: 3 },
              { workspace_id: ws, worker: 'laptop-worker', features: ['meeting'], free: 5 },
              { workspace_id: ws, worker: 'local-mac', features: ['meeting'], free: 2 },
            ],
          };
        }
        return { rows: [] };
      }),
    };
    expect(await filterClaimableMnRuns(db, 'laptop-worker', [row])).toEqual([]);
    expect(await filterClaimableMnRuns(db, 'local-mac', [row])).toEqual([]);
    expect(await filterClaimableMnRuns(db, 'cloud-worker-14', [row])).toHaveLength(1);
  });

  it('prepareMnRunClaimWithFailover 阻止未到重试时间的 run，并在首选冷却时放行备援', async () => {
    const futureRetryDb = {
      query: vi.fn(async () => ({
        rows: [{ workspace_id: ws, target_worker: 'laptop-worker', next_retry_at: new Date(Date.now() + 30_000) }],
      })),
    };
    expect(await prepareMnRunClaimWithFailover(futureRetryDb, { runId, node: 'local-mac' })).toEqual({ allowed: false });

    const cooledDb = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM mn_runs')) {
          return {
            rows: [
              {
                workspace_id: ws,
                target_worker: 'laptop-worker',
                preferred_worker: 'laptop-worker',
                failed_workers: markWorkerCooldown({}, 'laptop-worker', 1),
                created_at: new Date(Date.now() - 5000),
                next_retry_at: null,
              },
            ],
          };
        }
        if (sql.includes("to_regclass('dispatch_workers')")) return { rows: [{ ready: true }] };
        if (sql.includes('FROM dispatch_workers')) {
          return {
            rows: [
              { workspace_id: ws, worker: 'laptop-worker', features: ['meeting'], free: 4 },
              { workspace_id: ws, worker: 'local-mac', features: ['meeting'], free: 2 },
            ],
          };
        }
        return { rows: [] };
      }),
    };
    expect(await prepareMnRunClaimWithFailover(cooledDb, { runId, node: 'local-mac' })).toEqual({
      allowed: true,
      failover: { from: 'laptop-worker', to: 'local-mac', reason: 'preferred-cooldown' },
    });
  });

  it('首选节点恢复后可从备援 target_worker 回收已重新排队的 run，备援在有在线首选时不抢活', async () => {
    const row = {
      workspace_id: ws,
      target_worker: 'local-mac',
      preferred_worker: 'laptop-worker',
      failed_workers: {},
      created_at: new Date(Date.now() - 10 * 60_000),
      next_retry_at: null,
      route_mode: 'preferred',
    };
    const live = [
      { workspace_id: ws, worker: 'laptop-worker', features: ['meeting'], free: 5 },
      { workspace_id: ws, worker: 'local-mac', features: ['meeting'], free: 2 },
    ];
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM mn_runs')) return { rows: [row] };
        if (sql.includes("to_regclass('dispatch_workers')")) return { rows: [{ ready: true }] };
        if (sql.includes('FROM dispatch_workers')) return { rows: live };
        return { rows: [] };
      }),
    };
    // 首选在线且已过冷却：首选可回收，target_worker 虽然指向备援也不应阻塞领取
    expect(await prepareMnRunClaimWithFailover(db, { runId, node: 'laptop-worker' })).toEqual({
      allowed: true,
      failover: { from: 'local-mac', to: 'laptop-worker', reason: 'target-reclaim' },
    });
    // 备援仍让位给在线的首选
    expect(await prepareMnRunClaimWithFailover(db, { runId, node: 'local-mac' })).toEqual({ allowed: false });

    // auto 模式下 target_worker 被上次失败钉在备援，选中的主节点也应可回收
    row.route_mode = 'auto';
    row.preferred_worker = 'local-mac';
    row.target_worker = 'laptop-worker';
    expect(await prepareMnRunClaimWithFailover(db, { runId, node: 'local-mac' })).toEqual({
      allowed: true,
      failover: { from: 'laptop-worker', to: 'local-mac', reason: 'target-reclaim' },
    });
  });

  it('requeueOrFailMnRun 对瞬时错重入队并切换至健康备援，确定性错或耗尽次数直接放弃', async () => {
    let updatedParams: any[] | undefined;
    const db = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('FROM mn_runs')) {
          return {
            rows: [
              {
                workspace_id: ws,
                target_worker: 'laptop-worker',
                preferred_worker: 'laptop-worker',
                retry_count: 0,
                max_retries: 2,
                failed_workers: {},
              },
            ],
          };
        }
        if (sql.includes("to_regclass('dispatch_workers')")) return { rows: [{ ready: true }] };
        if (sql.includes('FROM dispatch_workers')) {
          return {
            rows: [
              { workspace_id: ws, worker: 'laptop-worker', features: ['meeting'], free: 4 },
              { workspace_id: ws, worker: 'local-mac', features: ['meeting'], free: 2 },
            ],
          };
        }
        if (sql.includes('UPDATE mn_runs')) {
          updatedParams = params;
          return { rows: [{ id: runId }] };
        }
        return { rows: [] };
      }),
    };

    const retried = await requeueOrFailMnRun(db, {
      runId, workerId: "lease",
      node: 'laptop-worker',
      errorMessage: 'HTTP 429 rate limited',
      costMs: 1200,
      inputTokens: 10,
      outputTokens: 5,
      llmCalls: 1,
      bellaUsageJson: null,
    });
    expect(retried).toEqual({ requeued: true, retryCount: 1, nextWorker: 'local-mac', delayMs: 10_000 });
    expect(updatedParams?.[5]).toBe('local-mac');
    expect(updatedParams?.[13]).toBe('lease');
    expect(db.query.mock.calls[0][0]).toMatch(/worker_id\s*=\s*\$2/);
    expect(db.query.mock.calls.find(([sql]) => sql.includes('UPDATE mn_runs'))?.[0]).toMatch(/worker_id\s*=\s*\$14/);

    const nonRetryable = await requeueOrFailMnRun(db, {
      runId, workerId: "lease",
      node: 'laptop-worker',
      errorMessage: 'EgressBlockedError: 商密未确认',
      costMs: 100,
      inputTokens: 0,
      outputTokens: 0,
      llmCalls: 0,
      bellaUsageJson: null,
    });
    expect(nonRetryable.requeued).toBe(false);
  });

  it('finishZombieSweep 回收可重试僵尸回 queued 且不触发 failed 事件', async () => {
    const published: string[] = [];
    const r2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const db = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes("to_regclass('dispatch_workers')")) return { rows: [{ ready: true }] };
        if (sql.includes('FROM dispatch_workers')) {
          return { rows: [{ workspace_id: ws, worker: 'local-mac', features: ['meeting'], free: 2 }] };
        }
        if (sql.includes('FROM mn_runs')) {
          return {
            rows: [
              { id: runId, workspace_id: ws, target_worker: 'laptop-worker', retry_count: 0, max_retries: 2, failed_workers: {} },
              { id: r2, workspace_id: ws, target_worker: 'laptop-worker', retry_count: 2, max_retries: 2, failed_workers: {} },
            ],
          };
        }
        if (sql.includes('UPDATE mn_runs') && params[0] === runId) {
          expect(params[2]).toBe('local-mac');
          return { rows: [{ id: runId }] };
        }
        return { rows: [] };
      }),
    };

    const res = await finishZombieSweep(
      db,
      async (_ev, p) => {
        published.push(p.runId);
      },
      [runId, r2],
      'heartbeat-timeout',
    );
    expect(res).toEqual({ requeuedIds: [runId], failedIds: [r2] });
    expect(published).toEqual([r2]);
  });

  it('CeoRunQueue 拒绝在 volcano-beijing 执行，瞬时失败后冷却并退避重试', async () => {
    mockRouting.getWorkerId.mockReturnValue('volcano-beijing');
    const q = new CeoRunQueue({ db: { query: vi.fn() } } as any);
    (q as any).running = true;
    expect(await q.drain()).toEqual({ picked: 0 });

    mockRouting.getWorkerId.mockReturnValue('local-mac');
    mockCeoHandler.handleCeoRun.mockResolvedValueOnce({ ok: false, error: 'upstream HTTP 503' });
    const row: any = {
      id: runId,
      axis: 'compass-echo',
      scope_kind: 'project',
      scope_id: null,
      workspace_id: ws,
      metadata: {},
      target_worker: null,
      preferred_worker: null,
      retry_count: 0,
      max_retries: 2,
      failed_workers: {},
      created_at: new Date(),
    };
    let calls = 0;
    const db = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes("to_regclass('dispatch_workers')")) return { rows: [{ name: 'dispatch_workers' }] };
        if (sql.includes("WHERE module = 'ceo' AND state = 'queued'")) {
          calls++;
          return { rows: calls === 1 ? [row] : [] };
        }
        if (sql.includes('FROM dispatch_workers')) {
          return { rows: [{ workspace_id: ws, worker: 'local-mac', features: ['ceo'], free: 1 }, { workspace_id: ws, worker: 'laptop-worker', features: ['ceo'], free: 1 }] };
        }
        if (sql.includes("SET state = 'running'")) return { rows: [{ id: runId }] };
        if (sql.includes("SET state = 'queued'")) {
          row.retry_count = params[1];
          row.target_worker = params[2];
          row.failed_workers = JSON.parse(params[4]);
          return { rows: [{ id: runId }] };
        }
        return { rows: [] };
      }),
    };
    const q2 = new CeoRunQueue({ db } as any);
    (q2 as any).running = true;
    expect(await q2.drain()).toEqual({ picked: 1 });
    expect(row.retry_count).toBe(1);
    expect(row.target_worker).toBe('laptop-worker');
    expect(row.failed_workers).toHaveProperty('local-mac');
  });
});
