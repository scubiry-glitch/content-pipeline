// runs/workerFailover.ts — mn_runs 节点健康检查、跨节点认领接管、失败退避重入队与僵尸恢复
import {
  beijing,
  canFallbackClaimQueueItem,
  choose,
  isRetryableError,
  markWorkerCooldown,
  pruneFailedWorkers,
  retryBackoffMs,
  type Worker,
} from '../../../kernel/operations/dispatchPolicy.js';

export { claimMnRun } from './workerClaim.js';

export interface RunDbLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

export async function fetchLiveWorkersByWorkspace(
  db: RunDbLike,
  workspaceIds: string[],
): Promise<Map<string, Worker[]>> {
  const unique = [...new Set(workspaceIds.filter((id) => typeof id === 'string' && id.length > 0))];
  const map = new Map<string, Worker[]>();
  if (!unique.length) return map;

  const reg = await db.query("SELECT to_regclass('dispatch_workers') IS NOT NULL AS ready");
  if (!reg.rows[0]?.ready) return map;

  // 节点是否在线是节点属性，不是工作区属性：心跳逐工作区写入，重启或链路慢时首轮要几分钟才铺满，
  // 期间按工作区判离线会把显式派给它的任务转走（2026-12-14 cloud-worker-14 实测）。
  // 本工作区有新鲜行用本工作区的；没有就借该节点在其它工作区最新的一行。
  const { rows } = await db.query(
    `SELECT workspace_id::text AS workspace_id, worker, CASE WHEN paused THEN '{}'::text[] ELSE features END AS features, free
       FROM dispatch_workers
      WHERE heartbeat > NOW() - INTERVAL '90 seconds'
      ORDER BY heartbeat DESC`,
    [],
  );
  type Row = { workspace_id: string; worker: string; features: string[]; free: number };
  const toWorker = (row: Row): Worker => ({ worker: row.worker, features: row.features ?? [], free: Number(row.free ?? 0) });
  const freshestByWorker = new Map<string, Row>();
  for (const row of rows as Row[]) {
    if (!freshestByWorker.has(row.worker)) freshestByWorker.set(row.worker, row);
  }
  for (const ws of unique) {
    const own = (rows as Row[]).filter((row) => row.workspace_id === ws);
    const seen = new Set(own.map((row) => row.worker));
    const list = own.map(toWorker);
    for (const [worker, row] of freshestByWorker) {
      if (!seen.has(worker)) list.push(toWorker(row));
    }
    if (list.length) map.set(ws, list);
  }
  return map;
}

export async function filterClaimableMnRuns<
  T extends {
    workspace_id?: string | null;
    target_worker?: string | null;
    preferred_worker?: string | null;
    failed_workers?: unknown;
    created_at?: string | Date | null;
  },
>(db: RunDbLike, workerId: string, rows: T[]): Promise<T[]> {
  if (!rows.length) return [];
  const wsIds = rows.map((r) => r.workspace_id).filter((id): id is string => Boolean(id));
  const liveByWs = await fetchLiveWorkersByWorkspace(db, wsIds);
  const nowMs = Date.now();
  const out: T[] = [];

  for (const row of rows) {
    const preferred = row.preferred_worker ?? row.target_worker ?? null;
    const liveWorkers = row.workspace_id ? (liveByWs.get(String(row.workspace_id)) ?? []) : [];
    const createdMs = row.created_at ? new Date(row.created_at).getTime() : 0;
    const queuedAgeMs = Number.isFinite(createdMs) && createdMs > 0 ? Math.max(0, nowMs - createdMs) : 0;
    const decision = canFallbackClaimQueueItem({
      routeMode: (row as {metadata?: any}).metadata?.routeMode,
      task: 'meeting',
      workerId,
      preferredWorker: preferred,
      liveWorkers,
      failedWorkers: row.failed_workers,
      queuedAgeMs,
      offlineGraceMs: 90_000,
      nowMs,
    });
    if (decision.allowed) out.push(row);
  }
  return out;
}

export async function prepareMnRunClaimWithFailover(
  db: RunDbLike,
  params: { runId: string; node: string; dispatchInstance?: string },
): Promise<{ allowed: boolean; failover?: { from: string; to: string; reason: string } }> {
  if (params.node === beijing && !params.dispatchInstance) return { allowed: false };
  const res = await db.query(
    `SELECT workspace_id::text AS workspace_id, target_worker, preferred_worker,
            failed_workers, created_at, next_retry_at, metadata->>'routeMode' AS route_mode
       FROM mn_runs
      WHERE id = $1::uuid AND state = 'queued'`,
    [params.runId],
  );
  const row = res.rows[0] as
    | {
        workspace_id: string | null;
        target_worker: string | null;
        preferred_worker: string | null;
        failed_workers?: unknown;
        created_at?: string | Date | null;
        next_retry_at?: string | Date | null;
      }
    | undefined;
  if (!row) return { allowed: params.node !== beijing };
  if (params.node === beijing && !row.workspace_id) return { allowed: false };
  if (row.next_retry_at && new Date(row.next_retry_at).getTime() > Date.now()) {
    return { allowed: false };
  }

  if (params.dispatchInstance && row.workspace_id) {
    const inst = await db.query(
      `SELECT 1 FROM dispatch_workers
        WHERE workspace_id = $1::uuid
          AND worker = $2
          AND instance = $3::uuid AND NOT paused
          AND heartbeat > NOW() - INTERVAL '90 seconds'
          AND 'meeting' = ANY(features)`,
      [row.workspace_id, params.node, params.dispatchInstance],
    );
    if (!inst.rows.length) return { allowed: false };
  }

  const preferred = row.preferred_worker ?? row.target_worker ?? null;
  const liveMap = row.workspace_id ? await fetchLiveWorkersByWorkspace(db, [row.workspace_id]) : new Map();
  const liveWorkers = row.workspace_id ? (liveMap.get(row.workspace_id) ?? []) : [];
  const createdMs = row.created_at ? new Date(row.created_at).getTime() : 0;
  const queuedAgeMs = Number.isFinite(createdMs) && createdMs > 0 ? Math.max(0, Date.now() - createdMs) : 0;
  const decision = canFallbackClaimQueueItem({
    task: 'meeting',
    workerId: params.node,
    routeMode: res.rows[0]?.route_mode,
    preferredWorker: preferred,
    liveWorkers,
    failedWorkers: row.failed_workers,
    queuedAgeMs,
    offlineGraceMs: 90_000,
  });
  if (!decision.allowed) return { allowed: false };
  if (decision.failover) {
    return {
      allowed: true,
      failover: { from: preferred ?? 'none', to: params.node, reason: decision.reason ?? 'failover' },
    };
  }
  // target_worker 会在失败重排时钉到当时选中的备援；首选冷却结束或选中的主节点恢复后，
  // 路由门禁已放行本节点，但 claim UPDATE 仍按 target_worker 过滤会把它挡死。
  // 用 failover 标记放行并归还给当前选中节点（routeMode=preferred / auto 都能回收）。
  if (row.target_worker && row.target_worker !== params.node) {
    return {
      allowed: true,
      failover: { from: row.target_worker, to: params.node, reason: 'target-reclaim' },
    };
  }
  return { allowed: true };
}

export async function requeueOrFailMnRun(
  db: RunDbLike,
  params: {
    runId: string;
    workerId: string;
    node: string;
    errorMessage: string;
    costMs: number;
    inputTokens: number;
    outputTokens: number;
    llmCalls: number;
    bellaUsageJson: string | null;
  },
): Promise<{ requeued: boolean; retryCount: number; nextWorker: string | null; delayMs?: number }> {
  const curRes = await db.query(
    `SELECT workspace_id::text AS workspace_id, target_worker, preferred_worker,
            retry_count, max_retries, failed_workers, metadata->>'routeMode' AS route_mode
       FROM mn_runs
      WHERE id = $1::uuid AND state = 'running' AND worker_id = $2`,
    [params.runId, params.workerId],
  );
  const cur = curRes.rows[0] as
    | {
        workspace_id: string | null;
        target_worker: string | null;
        preferred_worker: string | null;
        retry_count?: number;
        max_retries?: number;
        failed_workers?: unknown;
      }
    | undefined;
  const currentRetry = Number(cur?.retry_count ?? 0);
  const maxRetries = Number(cur?.max_retries ?? 2);
  if (!cur || !isRetryableError(params.errorMessage) || currentRetry >= maxRetries) {
    return { requeued: false, retryCount: currentRetry, nextWorker: null };
  }

  const nextRetry = currentRetry + 1;
  const preferred = cur.preferred_worker ?? cur.target_worker ?? null;
  const updatedFailed = markWorkerCooldown(cur.failed_workers, params.node, nextRetry);
  const liveMap = cur.workspace_id ? await fetchLiveWorkersByWorkspace(db, [cur.workspace_id]) : new Map();
  const liveWorkers = cur.workspace_id ? (liveMap.get(cur.workspace_id) ?? []) : [];
  const chosen = choose('meeting', liveWorkers, {
    preferred,
    failedWorkers: updatedFailed,
    requireFree: false,
  });
  const nextWorker = curRes.rows[0]?.route_mode === 'locked' ? preferred : chosen ?? cur.target_worker ?? null;
  const hasFallback = Boolean(chosen && chosen !== params.node);
  const delayMs = retryBackoffMs(nextRetry, hasFallback);
  const errSnippet = params.errorMessage.slice(0, 500);

  const upd = await db.query(
    `UPDATE mn_runs
        SET state = 'queued',
            finished_at = NULL,
            started_at = NULL,
            last_heartbeat_at = NULL,
            worker_id = NULL,
            cost_ms = $2,
            error_message = $3,
            cost_tokens = $4,
            retry_count = $5,
            preferred_worker = COALESCE(preferred_worker, target_worker),
            target_worker = $6,
            next_retry_at = NOW() + ($7::int * INTERVAL '1 millisecond'),
            failed_workers = $8::jsonb,
            metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
              'currentStep', '重试排队',
              'inputTokens', $9::int,
              'outputTokens', $10::int,
              'llmCalls', $11::int,
              'lastRetryError', $3::text,
              'lastFailedWorker', $12::text
            )
            || CASE WHEN $13::jsonb IS NULL THEN '{}'::jsonb
                    ELSE jsonb_build_object('bellaUsage', $13::jsonb) END
      WHERE id = $1::uuid AND state = 'running' AND worker_id = $14
      RETURNING id`,
    [
      params.runId,
      params.costMs,
      errSnippet,
      params.inputTokens + params.outputTokens,
      nextRetry,
      nextWorker,
      delayMs,
      JSON.stringify(updatedFailed),
      params.inputTokens,
      params.outputTokens,
      params.llmCalls,
      params.node,
      params.bellaUsageJson,
      params.workerId,
    ],
  );
  if (!upd.rows.length) {
    return { requeued: false, retryCount: currentRetry, nextWorker: null };
  }
  return { requeued: true, retryCount: nextRetry, nextWorker, delayMs };
}

export async function requeueZombiesOrOrphans(
  db: RunDbLike,
  ids: string[],
  reason: string,
): Promise<{ requeuedIds: string[]; failedIds: string[] }> {
  if (!ids.length) return { requeuedIds: [], failedIds: [] };
  const rowsRes = await db.query(
    `SELECT id::text AS id, workspace_id::text AS workspace_id, target_worker, preferred_worker,
            retry_count, max_retries, failed_workers, metadata->>'routeMode' AS route_mode
       FROM mn_runs
      WHERE id = ANY($1::uuid[]) AND state = 'failed'`,
    [ids],
  );
  const rowsById = new Map<string, any>(rowsRes.rows.map((r) => [r.id as string, r]));
  const wsIds = rowsRes.rows.map((r) => r.workspace_id).filter((x): x is string => Boolean(x));
  const liveByWs = await fetchLiveWorkersByWorkspace(db, wsIds);

  const requeuedSet = new Set<string>();
  for (const id of ids) {
    const row = rowsById.get(id);
    if (!row) continue;
    const currentRetry = Number(row.retry_count ?? 0);
    const maxRetries = Number(row.max_retries ?? 2);
    if (currentRetry >= maxRetries) continue;

    const nextRetry = currentRetry + 1;
    const crashedWorker = (row.target_worker as string | null) ?? null;
    const updatedFailed = crashedWorker
      ? markWorkerCooldown(row.failed_workers, crashedWorker, nextRetry)
      : pruneFailedWorkers(row.failed_workers);
    const liveWorkers = row.workspace_id ? (liveByWs.get(String(row.workspace_id)) ?? []) : [];
    const preferred = (row.preferred_worker as string | null) ?? crashedWorker;
    const nextWorker = row.route_mode === 'locked' ? preferred :
      choose('meeting', liveWorkers, { preferred, failedWorkers: updatedFailed, requireFree: false }) ??
      crashedWorker;

    const r = await db.query(
      `UPDATE mn_runs
          SET state = 'queued',
              finished_at = NULL,
              started_at = NULL,
              last_heartbeat_at = NULL,
              worker_id = NULL,
              retry_count = $2,
              preferred_worker = COALESCE(preferred_worker, target_worker),
              target_worker = $3,
              next_retry_at = NOW() + INTERVAL '10 seconds',
              failed_workers = $4::jsonb,
              error_message = $5,
              metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                'currentStep', '异常中断后等待重试',
                'lastZombieReason', $5::text
              )
        WHERE id = $1::uuid AND state = 'failed'
        RETURNING id`,
      [id, nextRetry, nextWorker, JSON.stringify(updatedFailed), reason.slice(0, 500)],
    );
    if (r.rows.length) requeuedSet.add(id);
  }

  return {
    requeuedIds: ids.filter((id) => requeuedSet.has(id)),
    failedIds: ids.filter((id) => !requeuedSet.has(id)),
  };
}

export async function markOfflineWorkerZombies(
  db: RunDbLike,
  heartbeatStaleMin: number,
  myHost: string,
): Promise<string[]> {
  const reg = await db.query("SELECT to_regclass('dispatch_workers') IS NOT NULL AS ready");
  if (!reg.rows[0]?.ready) return [];
  const res = await db.query(
    `UPDATE mn_runs
        SET state = 'failed',
            finished_at = NOW(),
            error_message = COALESCE(error_message, 'heartbeat-timeout: target worker offline'),
            metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
              'currentStep', '失败 · 远端节点失联超时',
              'currentStepKey', 'zombie-remote',
              'zombieDetectedAt', NOW()::text
            )
      WHERE state = 'running'
        AND module = 'mn'
        AND target_worker IS NOT NULL
        AND COALESCE(metadata->>'apiHost', '') <> $2::text
        AND COALESCE(last_heartbeat_at, started_at) < NOW() - ($1::int * INTERVAL '1 minute')
        AND NOT EXISTS (
          SELECT 1 FROM dispatch_workers w
           WHERE w.workspace_id = mn_runs.workspace_id
             AND w.worker = mn_runs.target_worker
             AND w.heartbeat > NOW() - INTERVAL '5 minutes'
        )
      RETURNING id::text AS id`,
    [heartbeatStaleMin, myHost],
  );
  return (res.rows ?? []).map((r: { id: string }) => r.id);
}

export async function finishZombieSweep(
  db: RunDbLike,
  publish: (event: string, payload: { runId: string; error: string }) => Promise<unknown>,
  localIds: string[],
  reason: string,
  extra?: { heartbeatStaleMin: number; myHost: string },
  onPublishError?: (err: unknown) => void,
): Promise<{ failedIds: string[]; requeuedIds: string[] }> {
  const remoteIds = extra ? await markOfflineWorkerZombies(db, extra.heartbeatStaleMin, extra.myHost) : [];
  const rz = await requeueZombiesOrOrphans(db, [...localIds, ...remoteIds], reason);
  for (const id of rz.failedIds) {
    try {
      await publish('mn.run.failed', { runId: id, error: reason });
    } catch (e) {
      onPublishError?.(e);
    }
  }
  return rz;
}


