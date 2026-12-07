import { randomUUID } from 'node:crypto';
import { readPlanningLedger } from '../../meeting-notes/index.js';
import type { DatabaseAdapter } from '../types.js';
import { getStoredL4MemberHash, saveL4Fingerprint } from '../l4/incremental.js';
import { readAgenda, readPriorCompletions } from './agenda.js';
import { planningPeriod } from './calendar.js';
import { generatePlanningFromLedger } from './generator.js';
import type { PlanningBundle } from './types.js';

export const PLANNING_AXIS = 'planning-daily-weekly' as const;
export interface GetPlanningOptions { scopeId?: string | null; forceRefresh?: boolean; nowIso?: string; }

export async function getPlanningBundle(db: DatabaseAdapter, workspaceId: string | null, opts: GetPlanningOptions = {}): Promise<PlanningBundle> {
  const scopeId = opts.scopeId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(opts.scopeId) ? opts.scopeId : null;
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const { weekStart, recentStart, nextEnd } = planningPeriod(nowIso);
  const agenda = await readAgenda(db, workspaceId, weekStart);
  const savedIds = agenda.flatMap(item => {
    const match = /^mn\.(?:decision|commitment|assumption):([0-9a-f-]{36})$/i.exec(item.sourceKey);
    return match ? [match[1]] : [];
  });
  const ledger = await readPlanningLedger(db, { workspaceId, scopeId, nowIso, recentStart, nextEnd, savedIds });
  const visibleKeys = new Set([
    ...ledger.commitments.flatMap(row => (row.planning_members ?? [row]).map(member => 'mn.commitment:' + member.id)),
    ...ledger.decisions.map(row => 'mn.decision:' + row.id),
    ...ledger.assumptions.map(row => 'mn.assumption:' + row.id),
  ]);
  const scopeAgenda = scopeId ? agenda.filter(item => item.scopeId === scopeId || visibleKeys.has(item.sourceKey)) : agenda;
  const priorCompletions = await readPriorCompletions(db, workspaceId, weekStart, [...visibleKeys]);
  const attention = await db.query(
      `SELECT a.project_id, COALESCE(s.name, a.kind) AS project_name, a.week_start::text AS week_start, a.hours, a.kind
         FROM ceo_attention_alloc a LEFT JOIN mn_scopes s ON s.id = a.project_id AND s.workspace_id = a.workspace_id
        WHERE a.week_start = $1::date AND ($2::uuid IS NULL OR a.workspace_id = $2
           OR a.workspace_id IN (SELECT id FROM workspaces WHERE is_shared)) AND ($3::uuid IS NULL OR a.scope_id = $3)`,
      [weekStart, workspaceId, scopeId]);
  const dirty = await db.query(
      `SELECT (cleared_at IS NULL OR dirty_at > cleared_at) AS dirty, basis_changed, basis_changed_ids
         FROM ceo_l4_dirty WHERE axis=$1 AND workspace_id IS NOT DISTINCT FROM $2::uuid
          AND (scope_id IS NULL OR scope_id = $3::uuid) ORDER BY dirty_at DESC`, [PLANNING_AXIS, workspaceId, scopeId]);
  const storedHash = await getStoredL4MemberHash(db, { workspaceId, scopeId, axis: PLANNING_AXIS });
  const changedIds: string[] = [...new Set<string>(dirty.rows.flatMap(row => row.basis_changed_ids ?? []))];
  const generated = generatePlanningFromLedger({
    nowIso, ...ledger, attention: attention.rows, agenda: scopeAgenda, priorCompletions, basisChangedIds: changedIds,
  });
  const cached = !opts.forceRefresh && storedHash === generated.memberHash;
  if (!cached && generated.dependsOnIds.length) {
    await saveL4Fingerprint(db, { workspaceId, scopeId, axis: PLANNING_AXIS, runId: randomUUID(),
      memberHash: generated.memberHash, dependsOnIds: generated.dependsOnIds });
  }
  return { ...generated, cached, dirty: !cached && dirty.rows.some(row => row.dirty),
    basisChanged: generated.basisChanged || dirty.rows.some(row => row.basis_changed),
    basisChangedIds: [...new Set([...generated.basisChangedIds, ...changedIds])] };
}
