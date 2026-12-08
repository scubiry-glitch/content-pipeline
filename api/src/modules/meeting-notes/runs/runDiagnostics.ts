import type { DatabaseAdapter } from '../types.js';
import type { RunQueue } from './runQueue.js';

export async function readRunDiagnostics(
  db: DatabaseAdapter,
  workerId: string,
  queue: Pick<RunQueue, 'stats' | 'peek'>,
): Promise<{
  workerId: string;
  queue: { pending: number; running: number; concurrency: number };
  /** F5 · 内存队列里 pending items 的实际成分（dedupe 后 id → 出现次数）+ db 状态对照 */
  queuePending?: Array<{
    id: string;
    enqueuedAt: number;
    ageMs: number;
    dbState?: string | null;
  }>;
  dbStateBreakdown: Array<{ state: string; n: number }>;
  activeRuns: Array<{
    id: string;
    axis: string;
    worker_id: string | null;
    started_at: string | null;
    heartbeat_age_s: number | null;
    currentStep: string | null;
  }>;
  staleQueued: Array<{
    id: string;
    axis: string;
    created_at: string;
    age_s: number;
  }>;
}> {
  const queueStats = queue.stats();
  const peekItems = queue.peek(50);

  const breakdownR = await db.query(
    `SELECT state, count(*)::int AS n
       FROM mn_runs
      WHERE created_at > NOW() - INTERVAL '24 hours'
      GROUP BY state ORDER BY state`,
  );

  const activeR = await db.query(
    `SELECT id::text, axis, worker_id,
            started_at::text AS started_at,
            EXTRACT(EPOCH FROM (NOW() - last_heartbeat_at))::int AS heartbeat_age_s,
            metadata->>'currentStep' AS current_step
       FROM mn_runs
      WHERE state = 'running'
      ORDER BY started_at DESC
      LIMIT 20`,
  );

  const staleQR = await db.query(
    `SELECT id::text, axis, created_at::text,
            EXTRACT(EPOCH FROM (NOW() - created_at))::int AS age_s
       FROM mn_runs
      WHERE state = 'queued'
        AND created_at < NOW() - INTERVAL '5 minutes'
      ORDER BY created_at ASC
      LIMIT 20`,
  );

  // F5 · 把 peek 出的内存 pending items 跟 DB state 对照，让运维一眼看出有多少是 stale
  let queuePending: Array<{ id: string; enqueuedAt: number; ageMs: number; dbState?: string | null }> = peekItems.map((p) => ({
    id: p.id,
    enqueuedAt: p.enqueuedAt,
    ageMs: p.ageMs,
  }));
  if (peekItems.length > 0) {
    const ids = peekItems.map((p) => p.id);
    try {
      const stateR = await db.query(
        `SELECT id::text, state FROM mn_runs WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      const stateMap = new Map<string, string>(stateR.rows.map((r: any) => [r.id, r.state]));
      queuePending = peekItems.map((p) => ({
        id: p.id,
        enqueuedAt: p.enqueuedAt,
        ageMs: p.ageMs,
        dbState: stateMap.get(p.id) ?? null,
      }));
    } catch (e) {
      console.warn('[RunEngine] queuePending dbState lookup failed:', (e as Error).message);
    }
  }

  return {
    workerId,
    queue: queueStats,
    queuePending,
    dbStateBreakdown: breakdownR.rows,
    activeRuns: activeR.rows.map((r: any) => ({
      id: r.id,
      axis: r.axis,
      worker_id: r.worker_id,
      started_at: r.started_at,
      heartbeat_age_s: r.heartbeat_age_s,
      currentStep: r.current_step,
    })),
    staleQueued: staleQR.rows.map((r: any) => ({
      id: r.id,
      axis: r.axis,
      created_at: r.created_at,
      age_s: r.age_s,
    })),
  };
}
