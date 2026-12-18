import { withStagedOwner } from './runOwner.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { enforceEgressGate } from '../../../../kernel/egress/index.js';
import { withMeetingWorkspace } from '../../../../kernel/operations/accountSlots.js';
import { exchangeReady, usesMeetingExchange, withMeetingExchangeRun } from '../../../../providers/meetingExchange.js';
import { getWorkerId, workerAcceptsModule } from '../../../run-routing/index.js';
import { visibleAsset } from '../../scope/visibility.js';

export { usesMeetingExchange };

// Summary reconciliation and Stage 2 can include additional, independently classified sources.
const related = new AsyncLocalStorage<string[]>();
export function withMeetingSources<T>(ids: string[], call: () => Promise<T>) {
  return usesMeetingExchange() ? related.run([...(related.getStore() ?? []), ...ids], call) : call();
}

type Owner = {
  node: string; instance?: string; workerId: string;
  workspaceId: string; runId: string; meetingId: string;
};

export function canClaimStaged(node: string, instance?: string, payload?: { mode?: string; meetingId?: string }) {
  if (!usesMeetingExchange()) return true;
  return !!instance && exchangeReady(node) && getWorkerId() === node && workerAcceptsModule('mn') &&
    (!payload || (payload.mode === 'staged' && !!payload.meetingId));
}

// Use the same restriction on queue recovery, the conditional UPDATE and the final ownership check.
export function exchangeClaimFilter() {
  if (!usesMeetingExchange()) return '';
  return `AND mn_runs.module='mn' AND mn_runs.scope_kind='meeting' AND mn_runs.metadata->>'mode'='staged'
    AND EXISTS (SELECT FROM kernel_bella_accounts b WHERE b.workspace_id=mn_runs.workspace_id AND b.enabled)
    AND EXISTS (SELECT FROM assets a WHERE a.workspace_id=mn_runs.workspace_id
      AND a.id=mn_runs.scope_id::text AND ${visibleAsset('a')})`;
}

export async function withStagedWorkspace<T>(owner: Owner, run: () => Promise<T>): Promise<T> {
  const { workspaceId, runId, meetingId, node, workerId, instance } = owner;
  return withMeetingWorkspace(workspaceId, () => {
    if (!usesMeetingExchange()) return run();
    if (!canClaimStaged(node, instance)) throw Error('Meeting exchange denied');
    return withMeetingExchangeRun({
      workspaceId, runId, node,
      sources: () => [...new Set(related.getStore())].filter(id => id !== meetingId),
      async verify(lease, payload, approvedBy, phase, sources, batch) {
        await lease.scoped(async db => {
          if (node === 'volcano-beijing' && sources.length) throw Error('Meeting exchange source denied');
          const r = await db.query(
            `SELECT 1 FROM mn_runs
             WHERE workspace_id=$1::uuid AND id=$2::uuid AND scope_id::text=$3
               AND target_worker=$4 AND worker_id=$5 AND state='running'
               AND ($4<>'volcano-beijing' OR (
                 coalesce(preferred_worker,target_worker) IN ('volcano-beijing','cloud-worker-14')
                 AND coalesce(metadata->>'routeMode','preferred')<>'auto'))
               AND EXISTS (SELECT FROM dispatch_workers WHERE workspace_id=$1::uuid AND worker=$4
                 AND instance=$6::uuid AND NOT paused AND 'meeting'=ANY(features)
                 AND heartbeat>clock_timestamp()-interval '90 seconds')
               AND (metadata->>'archiveBatchId') IS NOT DISTINCT FROM $7::text
               AND ($8::text IS NULL OR EXISTS (SELECT FROM kernel_bella_accounts b
                 WHERE b.workspace_id=$1::uuid AND b.account_id=$8 AND b.enabled))
               AND NOT EXISTS (SELECT FROM unnest($9::text[]) AS src(id) WHERE NOT EXISTS (
                 SELECT FROM assets a WHERE a.workspace_id=$1::uuid AND a.id=src.id AND ${visibleAsset('a')}))
               ${exchangeClaimFilter()}`,
            [workspaceId, runId, meetingId, node, workerId, instance, batch, lease.account?.id ?? null, sources],
          );
          if (!r.rows.length || !canClaimStaged(node, instance)) throw Error('Meeting exchange authorization denied');
          // Do not consume expired or cancelled replies, including gateway status events.
          if (phase === 'receipt') return;
          // The transaction must commit before the courier sees the packet. The gate stores only the hash.
          await enforceEgressGate(db, {
            workspaceId, channel: 'webhook', destination: node + '/bella-openapi.ke.com/' + payload.model,
            items: [meetingId, ...sources].map(id => ({ id, confidentiality: 'internal' })),
            humanConfirmed: true, confirmedBy: approvedBy, actorId: approvedBy,
            payloadSummary: JSON.stringify([runId, payload]),
          }, async gate => {
            if (!gate.auditId) throw Error('Meeting exchange audit denied');
          });
        });
      },
    }, () => withStagedOwner(workerId, run));
  });
}
