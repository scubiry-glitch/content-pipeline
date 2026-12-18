import { beijing } from '../../../kernel/operations/dispatchPolicy.js';
import { exchangeClaimFilter, usesMeetingExchange } from './staged/meetingExchange.js';
import type { RunDbLike } from './workerFailover.js';

/** Recheck the registered instance in the same statement that acquires the run. */
export async function claimMnRun(db: RunDbLike, params: {
  runId: string; workerId: string; node: string; dispatchInstance?: string;
  failover: boolean; host: string; pid: number;
}): Promise<boolean> {
  const { runId, workerId, node, dispatchInstance, failover, host, pid } = params;
  if (!dispatchInstance && (node === beijing || usesMeetingExchange())) return false;
  const claim = await db.query(
      `UPDATE mn_runs
          SET state = 'running', started_at = NOW(),
              worker_id = $2, last_heartbeat_at = NOW(),
              preferred_worker = COALESCE(preferred_worker, target_worker), target_worker = $5,
              metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('apiHost', $3::text, 'apiPid', $4::int)
        WHERE id = $1 AND state = 'queued' ${exchangeClaimFilter()}
          AND ($6::boolean OR target_worker IS NULL OR target_worker=$5
               OR ($5='volcano-beijing' AND target_worker='cloud-worker-14'))
          AND ($5<>'volcano-beijing' OR (
               module='mn' AND scope_kind='meeting'
               AND coalesce(preferred_worker,target_worker) IN ('volcano-beijing','cloud-worker-14')
               AND coalesce(metadata->>'routeMode','preferred')<>'auto'))
          AND (next_retry_at IS NULL OR next_retry_at <= NOW())
          ${dispatchInstance ? `AND EXISTS (SELECT FROM dispatch_workers d
             WHERE d.workspace_id=mn_runs.workspace_id AND d.worker=$5 AND d.instance=$7::uuid
               AND NOT d.paused AND 'meeting'=ANY(d.features)
               AND d.heartbeat > clock_timestamp() - interval '90 seconds')` : ''}
        RETURNING id`,
      [runId, workerId, host, pid, node, failover, ...(dispatchInstance ? [dispatchInstance] : [])],
  );
  return (claim.rowCount ?? claim.rows.length) > 0;
}
