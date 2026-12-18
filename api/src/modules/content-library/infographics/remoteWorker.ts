// api/src/modules/content-library/infographics/remoteWorker.ts
// 远程信息图消费者：支持首选节点路由、失败退避重试与健康备援节点自动接管。
// Keep free of db/connection.ts, kernel/workspace/, and meeting-notes/ imports so volcano-beijing standalone bundle can import it.
import type { Dispatch } from '../../../kernel/operations/dispatch.js';
import {
  canFallbackClaimQueueItem,
  choose,
  isRetryableError,
  markWorkerCooldown,
  retryBackoffMs,
  type Worker,
} from '../../../kernel/operations/dispatchPolicy.js';
import { contentTaskId, validateQueuedImage, type ContentCompute } from '../remotePrompts.js';
import { infographicPollMs } from '../../../config/dispatchConfig.js';
import {
  configuredInfographicRenderer,
  readRaster,
  type InfographicRenderer,
} from './renderer.js';

export type InfographicDb = {
  query(sql: string, params?: any[]): Promise<{ rows: any[]; rowCount?: number | null }>;
};
export type InfographicWorkspaceTx = <T>(workspaceId: string, fn: (db: InfographicDb) => Promise<T>) => Promise<T>;

interface ClaimedInfographicJob {
  id: string;
  workspace_id: string;
  input_hash: string;
  destination: string;
  revision: string;
  system_prompt: string;
  user_prompt: string;
  attempts?: number;
  max_attempts?: number;
  failed_workers?: unknown;
  preferred_worker?: string | null;
}

export interface ProcessInfographicResult {
  processed: boolean;
  jobId?: string;
  status?: 'succeeded' | 'retrying' | 'failed';
  error?: string;
}

export async function reclaimTimedOutInfographicJobs(
  db: InfographicDb,
  workspaceId: string,
  defaultMaxAttempts = 3,
): Promise<void> {
  const timedOut = await db.query(
    `SELECT id::text, claimed_by, attempts, max_attempts, failed_workers
       FROM content_infographic_jobs
      WHERE workspace_id = $1 AND status = 'running' AND started_at < now() - interval '5 minutes'
      FOR UPDATE SKIP LOCKED`,
    [workspaceId],
  );
  for (const row of timedOut.rows as Array<{
    id: string;
    claimed_by: string | null;
    attempts?: number;
    max_attempts?: number;
    failed_workers?: unknown;
  }>) {
    const nextAttempts = Number(row.attempts ?? 0) + 1;
    const maxAttempts = Number(row.max_attempts ?? defaultMaxAttempts);
    const errMsg = '远程出图超时（5 分钟未收到结果）';
    const updatedFailed = row.claimed_by
      ? markWorkerCooldown(row.failed_workers, row.claimed_by, nextAttempts)
      : {};
    if (nextAttempts < maxAttempts) {
      await db.query(
        `UPDATE content_infographic_jobs
            SET status = 'queued',
                claimed_by = NULL,
                started_at = NULL,
                attempts = $3,
                next_retry_at = now() + interval '10 seconds',
                failed_workers = $4::jsonb,
                error_message = $5
          WHERE workspace_id = $1 AND id = $2::uuid`,
        [workspaceId, row.id, nextAttempts, JSON.stringify(updatedFailed), errMsg],
      );
    } else {
      await db.query(
        `UPDATE content_infographic_jobs
            SET status = 'failed',
                finished_at = now(),
                attempts = $3,
                failed_workers = $4::jsonb,
                error_message = $5
          WHERE workspace_id = $1 AND id = $2::uuid`,
        [workspaceId, row.id, nextAttempts, JSON.stringify(updatedFailed), errMsg],
      );
    }
  }
}

export async function processNextRemoteInfographicJob(deps: {
  listWorkspaces: () => Promise<string[]>;
  withWorkspace: InfographicWorkspaceTx;
  renderer?: InfographicRenderer;
  remoteCompute?: ContentCompute;
  workerId: string;
  instance?: string;
  maxAttempts?: number;
  log?: (msg: string) => void;
}): Promise<ProcessInfographicResult> {
  if (!deps.renderer && !deps.remoteCompute) return { processed: false };
  const withWs = deps.withWorkspace;
  const maxAttemptsDefault = deps.maxAttempts ?? 3;
  const workspaces = await deps.listWorkspaces();

  let claimed: ClaimedInfographicJob | null = null;
  for (const ws of workspaces) {
    const row = await withWs(ws, async (db) => {
      const installed = await db.query(
        "SELECT to_regclass('content_infographic_jobs') AS jobs, to_regclass('dispatch_workers') AS workers",
      );
      if (!deps.instance || !installed.rows[0]?.jobs || !installed.rows[0]?.workers) return null;

      let liveWorkers: Worker[] = [];
      if (installed.rows[0]?.workers) {
        const liveRes = await db.query(
          `SELECT worker, features, free, paused, instance
             FROM dispatch_workers
            WHERE workspace_id = $1 AND heartbeat > now() - interval '90 seconds'`,
          [ws],
        );
        if (!liveRes.rows.some(r=>r.worker===deps.workerId && !r.paused &&
          r.features.includes('infographic') && r.instance===deps.instance)) return null;
        await reclaimTimedOutInfographicJobs(db, ws, maxAttemptsDefault);
        liveWorkers = liveRes.rows.filter(r=>!r.paused) as Worker[];
      }

      const candidates = await db.query(
        `SELECT id::text, workspace_id::text, input_hash, system_prompt, user_prompt,
                target_worker, preferred_worker, attempts, max_attempts, failed_workers,
                created_at
           FROM content_infographic_jobs
          WHERE workspace_id = $1
            AND status = 'queued'
            AND (next_retry_at IS NULL OR next_retry_at <= now())
          ORDER BY created_at ASC
          LIMIT 10`,
        [ws],
      );

      const nowMs = Date.now();
      for (const candidate of candidates.rows as Array<{
        id: string;
        target_worker: string | null;
        preferred_worker: string | null;
        failed_workers?: unknown;
        created_at?: string | Date | null;
      }>) {
        const preferred = candidate.preferred_worker ?? candidate.target_worker;
        const createdMs = candidate.created_at ? new Date(candidate.created_at).getTime() : 0;
        const queuedAgeMs = Number.isFinite(createdMs) && createdMs > 0 ? Math.max(0, nowMs - createdMs) : 0;
        const decision = canFallbackClaimQueueItem({
          task: 'infographic',
          workerId: deps.workerId,
          preferredWorker: preferred,
          liveWorkers,
          failedWorkers: candidate.failed_workers,
          queuedAgeMs,
          allowBusyFallbackAfterMs: 0,
          offlineGraceMs: 30_000,
          nowMs,
        });
        if (!decision.allowed) continue;

        const res = await db.query(
          `UPDATE content_infographic_jobs
              SET status = 'running',
                  claimed_by = $2,
                  target_worker = $2,
                  last_worker = $2,
                  started_at = now(),
                  preferred_worker = COALESCE(preferred_worker, target_worker, 'volcano-beijing')
            WHERE workspace_id = $1
              AND id = $3::uuid
              AND status = 'queued'
              AND EXISTS (SELECT 1 FROM dispatch_workers w WHERE w.workspace_id=$1 AND w.worker=$2
                AND w.instance=$4::uuid AND NOT w.paused AND 'infographic'=ANY(w.features)
                AND w.heartbeat>clock_timestamp()-interval '90 seconds')
              AND (next_retry_at IS NULL OR next_retry_at <= now())
          RETURNING id::text, workspace_id::text, input_hash, system_prompt, user_prompt, revision, destination,
                    attempts, max_attempts, failed_workers, preferred_worker`,
          [ws, deps.workerId, candidate.id, deps.instance],
        );
        if (res.rows[0]) {
          if (decision.failover) {
            deps.log?.(
              `🖼️ [infographic-worker] failover job=${candidate.id} from=${preferred ?? 'none'} to=${deps.workerId} reason=${decision.reason}`,
            );
          }
          return res.rows[0] as ClaimedInfographicJob;
        }
      }
      return null;
    });
    if (row) {
      claimed = row;
      break;
    }
  }

  if (!claimed) return { processed: false };

  try {
    const kind = claimed.revision === 'moment-card-art-v1' ? 'art' : 'infographic';
    const attempt = Number(claimed.attempts ?? 0);
    if (deps.remoteCompute) validateQueuedImage(kind, claimed.destination, claimed.system_prompt, claimed.user_prompt);
    const raster = readRaster(deps.remoteCompute
      ? await deps.remoteCompute(kind, {
          workspaceId: claimed.workspace_id,
          taskId: contentTaskId(claimed.workspace_id, kind, claimed.id, claimed.input_hash, attempt),
          destination: claimed.destination, system: claimed.system_prompt, prompt: claimed.user_prompt,
          ...(kind === 'art' ? { subtype: 'card' } : {}),
        })
      : await deps.renderer!.render(claimed.system_prompt, claimed.user_prompt));
    const serialized = JSON.stringify(raster);
    const saved = await withWs(claimed.workspace_id, async (db) => {
      // A late result must not publish to cache after the job was reclaimed (even by the same worker).
      const done = await db.query(
        `UPDATE content_infographic_jobs
            SET status = 'succeeded', finished_at = now(), error_message = NULL
          WHERE workspace_id = $1 AND id = $2::uuid AND status = 'running' AND claimed_by = $3 AND attempts = $4
            AND started_at >= now() - interval '5 minutes' RETURNING id`,
        [claimed!.workspace_id, claimed!.id, deps.workerId, attempt],
      );
      if (!(done.rowCount ?? done.rows.length)) return false;
      await db.query(
        `INSERT INTO content_model_job_cache(workspace_id, job, input_hash, output)
         VALUES ($1, 'infographic', $2, $3)
         ON CONFLICT (workspace_id, job, input_hash) DO UPDATE SET output = EXCLUDED.output`,
        [claimed!.workspace_id, claimed!.input_hash, serialized],
      );
      return true;
    });
    if (!saved) return { processed: false };
    return { processed: true, jobId: claimed.id, status: 'succeeded' };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const message = deps.remoteCompute ? '远端出图失败' : reason;
    const nextAttempts = Number(claimed.attempts ?? 0) + 1;
    const maxAttempts = Number(claimed.max_attempts ?? maxAttemptsDefault);
    const shouldRetry = isRetryableError(reason) && nextAttempts < maxAttempts;

    if (shouldRetry) {
      const updatedFailed = markWorkerCooldown(claimed.failed_workers, deps.workerId, nextAttempts);
      await withWs(claimed.workspace_id, async (db) => {
        const hasDispatch = await db.query("SELECT to_regclass('dispatch_workers') AS workers");
        let hasFallback = false;
        if (hasDispatch.rows[0]?.workers) {
          const liveRes = await db.query(
            `SELECT worker, features, free, paused, instance
               FROM dispatch_workers
              WHERE workspace_id = $1 AND heartbeat > now() - interval '90 seconds'`,
            [claimed!.workspace_id],
          );
          hasFallback =
            choose('infographic', liveRes.rows.filter(r=>!r.paused) as Worker[], {
              preferred: claimed!.preferred_worker,
              failedWorkers: updatedFailed,
              requireFree: false,
            }) !== null;
        }
        const delayMs = retryBackoffMs(nextAttempts, hasFallback);
        await db.query(
          `UPDATE content_infographic_jobs
              SET status = 'queued',
                  claimed_by = NULL,
                  started_at = NULL,
                  attempts = $3,
                  next_retry_at = now() + ($4::int * interval '1 millisecond'),
                  failed_workers = $5::jsonb,
                  error_message = $6
            WHERE workspace_id = $1 AND id = $2::uuid AND status = 'running'
              AND claimed_by = $7 AND attempts = $3::int - 1`,
          [
            claimed!.workspace_id,
            claimed!.id,
            nextAttempts,
            delayMs,
            JSON.stringify(updatedFailed),
            message.slice(0, 500),
            deps.workerId,
          ],
        );
      });
      return { processed: true, jobId: claimed.id, status: 'retrying', error: message };
    }

    await withWs(claimed.workspace_id, async (db) => {
      await db.query(
        `UPDATE content_infographic_jobs
            SET status = 'failed', finished_at = now(), attempts = $3, error_message = $4
          WHERE workspace_id = $1 AND id = $2::uuid AND status = 'running'
            AND claimed_by = $5 AND attempts = $3::int - 1`,
        [claimed!.workspace_id, claimed!.id, nextAttempts, message.slice(0, 500), deps.workerId],
      );
    });
    return { processed: true, jobId: claimed.id, status: 'failed', error: message };
  }
}

// The shared connection only reads workspace IDs. With RLS, defer to scoped transactions.
export async function pendingInfographicWorkspaces(query: InfographicDb['query']): Promise<string[]> {
  const { rows } = await query(`
    SELECT w.id::text AS id FROM workspaces w
     WHERE row_security_active('content_infographic_jobs') OR EXISTS (
       SELECT 1 FROM content_infographic_jobs j WHERE j.workspace_id=w.id
         AND ((j.status='queued' AND (j.next_retry_at IS NULL OR j.next_retry_at<=now()))
           OR (j.status='running' AND j.started_at<now()-interval '5 minutes'))
     ) ORDER BY w.created_at ASC`);
  return rows.map(row => row.id);
}

export function startRemoteInfographicWorker(opts: {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
  withWorkspaceTx: InfographicWorkspaceTx;
  workerId: string;
  env?: NodeJS.ProcessEnv;
  dispatch?: Dispatch;
  remoteCompute?: ContentCompute;
  online?: () => boolean;
  pollMs?: number;
  log?: (msg: string) => void;
}) {
  const env = opts.env;
  const log = opts.log ?? ((msg: string) => {
    process.stdout.write(msg + '\n');
  });
  const renderer = opts.remoteCompute ? undefined : configuredInfographicRenderer(env);
  if (!opts.dispatch) return { async stop() {} };
  if (!renderer && !opts.remoteCompute) {
    log(`🖼️ [infographic-worker] 未检测到 Bella/Gemini 出图凭证，跳过远程出图消费 (worker=${opts.workerId})`);
    return {
      async stop() {},
    };
  }
  opts.dispatch?.enable('infographic');
  const pollMs = infographicPollMs(env, opts.pollMs);
  let active = true;
  let running: Promise<void> | undefined;

  const listWorkspaces = () => pendingInfographicWorkspaces(opts.query);

  const tick = () => {
    if (!active || running || opts.online?.() === false) return running ?? Promise.resolve();
    running = (async () => {
      try {
        do {
          const res = await processNextRemoteInfographicJob({
            listWorkspaces,
            withWorkspace: opts.withWorkspaceTx,
            renderer,
            remoteCompute: opts.remoteCompute,
            workerId: opts.workerId,
            instance: opts.dispatch?.instance,
            log,
          });
          if (!res.processed) break;
          log(
            `🖼️ [infographic-worker] job=${res.jobId} worker=${opts.workerId} status=${res.status}${res.error ? ` err=${res.error}` : ''}`,
          );
        } while (active && opts.online?.() !== false);
      } catch (err) {
        log(`[infographic-worker] poll error: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  const timer = setInterval(() => {
    void tick();
  }, pollMs);
  if (typeof timer.unref === 'function') timer.unref();
  void tick();
  log(`🖼️ [infographic-worker] started (worker=${opts.workerId}, dest=${renderer?.destination ?? 'exchange'}, poll=${pollMs}ms)`);
  return {
    async stop() {
      active = false;
      clearInterval(timer);
      await running;
    },
  };
}
