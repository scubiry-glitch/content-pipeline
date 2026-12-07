// api/src/modules/ceo/planning/service.ts
// 规划生成器 DB 聚合 + memberHash 增量缓存 + P1.5 dirty 联动（ADR-006 P3.1）

import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../types.js';
import {
  getStoredL4MemberHash,
  saveL4Fingerprint,
} from '../l4/incremental.js';
import { generatePlanningFromLedger } from './generator.js';
import type {
  PlanningAttentionRow,
  PlanningAssumptionRow,
  PlanningBundle,
  PlanningCommitmentRow,
  PlanningDecisionRow,
} from './types.js';

export const PLANNING_AXIS = 'planning-daily-weekly' as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function wsClause(col: string, idx: number): string {
  return `(${col} = $${idx}::uuid OR ${col} IN (SELECT id FROM workspaces WHERE is_shared))`;
}

export interface GetPlanningOptions {
  scopeId?: string | null;
  forceRefresh?: boolean;
  nowIso?: string;
}

export async function getPlanningBundle(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: GetPlanningOptions = {},
): Promise<PlanningBundle> {
  const scopeId = opts.scopeId && UUID_RE.test(opts.scopeId) ? opts.scopeId : null;
  const nowIso = opts.nowIso ?? new Date().toISOString();

  const buildFilter = (alias: string, hasScopeIds: boolean) => {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (workspaceId) {
      params.push(workspaceId);
      clauses.push(wsClause(`${alias}.workspace_id`, params.length));
    }
    if (scopeId && hasScopeIds) {
      params.push(scopeId);
      clauses.push(`$${params.length}::uuid = ANY(${alias}.scope_ids)`);
    }
    return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  };

  const safeQuery = async <T>(sql: string, params: unknown[]): Promise<T[]> => {
    try {
      const r = await db.query(sql, params);
      return (r.rows ?? []) as T[];
    } catch {
      return [];
    }
  };

  const cF = buildFilter('v', true);
  const dF = buildFilter('v', true);
  const aF = buildFilter('v', true);

  // 注意：若 049 保密分级迁移尚未运行，外层回退查询不含 confidentiality 列（默认 internal）
  const queryCommitments = async (): Promise<PlanningCommitmentRow[]> => {
    try {
      const r = await db.query(
        `SELECT v.id::text AS id, v.text, v.owner_name, v.person_id::text AS person_id,
                v.meeting_id::text AS meeting_id, v.state, v.progress, v.due_at, v.overdue_days,
                v.unowned, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, COALESCE(c.confidentiality, 'internal') AS confidentiality
           FROM v_commitment_ledger v
           JOIN mn_commitments c ON c.id = v.id
           ${cF.where}
          ORDER BY v.updated_at DESC NULLS LAST
          LIMIT 150`,
        cF.params,
      );
      return r.rows ?? [];
    } catch {
      return safeQuery<PlanningCommitmentRow>(
        `SELECT v.id::text AS id, v.text, v.owner_name, v.person_id::text AS person_id,
                v.meeting_id::text AS meeting_id, v.state, v.progress, v.due_at, v.overdue_days,
                v.unowned, v.source, v.created_at, v.updated_at,
                CASE WHEN v.source = 'staged' THEN 'ok' ELSE 'degraded' END AS display_state,
                0 AS proposed_relation_count
           FROM v_commitment_ledger v
           ${cF.where}
          ORDER BY v.updated_at DESC NULLS LAST
          LIMIT 150`,
        cF.params,
      );
    }
  };

  const queryDecisions = async (): Promise<PlanningDecisionRow[]> => {
    try {
      const r = await db.query(
        `SELECT v.id::text AS id, v.title, v.rationale, v.meeting_id::text AS meeting_id,
                v.proposer_person_id::text AS proposer_person_id, v.proposer_name,
                v.is_current, v.needs_review, v.review_reason,
                v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, COALESCE(d.confidentiality, 'internal') AS confidentiality
           FROM v_decision_lineage v
           JOIN mn_decisions d ON d.id = v.id
           ${dF.where}
          ORDER BY v.updated_at DESC NULLS LAST
          LIMIT 100`,
        dF.params,
      );
      return r.rows ?? [];
    } catch {
      return safeQuery<PlanningDecisionRow>(
        `SELECT v.id::text AS id, v.title, v.rationale, v.meeting_id::text AS meeting_id,
                v.proposer_person_id::text AS proposer_person_id, v.proposer_name,
                v.is_current, v.needs_review, v.review_reason,
                v.source, v.created_at, v.updated_at,
                CASE WHEN v.source = 'staged' THEN 'ok' ELSE 'degraded' END AS display_state,
                0 AS proposed_relation_count
           FROM v_decision_lineage v
           ${dF.where}
          ORDER BY v.updated_at DESC NULLS LAST
          LIMIT 100`,
        dF.params,
      );
    }
  };

  const queryAssumptions = async (): Promise<PlanningAssumptionRow[]> => {
    try {
      const r = await db.query(
        `SELECT v.id::text AS id, v.text, v.meeting_id::text AS meeting_id,
                v.grade, v.state, v.affected_decisions,
                v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, COALESCE(a.confidentiality, 'internal') AS confidentiality
           FROM v_assumption_status v
           JOIN mn_assumptions a ON a.id = v.id
           ${aF.where}
          ORDER BY v.updated_at DESC NULLS LAST
          LIMIT 100`,
        aF.params,
      );
      return r.rows ?? [];
    } catch {
      return safeQuery<PlanningAssumptionRow>(
        `SELECT v.id::text AS id, v.text, v.meeting_id::text AS meeting_id,
                v.grade, v.state, v.affected_decisions,
                v.source, v.created_at, v.updated_at,
                CASE WHEN v.source = 'staged' THEN 'ok' ELSE 'degraded' END AS display_state,
                0 AS proposed_relation_count
           FROM v_assumption_status v
           ${aF.where}
          ORDER BY v.updated_at DESC NULLS LAST
          LIMIT 100`,
        aF.params,
      );
    }
  };

  const attParams: unknown[] = [];
  const attClauses: string[] = [`a.week_start >= CURRENT_DATE - INTERVAL '28 days'`];
  if (workspaceId) {
    attParams.push(workspaceId);
    attClauses.push(wsClause('a.workspace_id', attParams.length));
  }
  if (scopeId) {
    attParams.push(scopeId);
    attClauses.push(`a.scope_id = $${attParams.length}::uuid`);
  }

  const [commitments, decisions, assumptions, attention, dirtyRows, storedHash] = await Promise.all([
    queryCommitments(),
    queryDecisions(),
    queryAssumptions(),
    safeQuery<PlanningAttentionRow>(
      `SELECT a.project_id::text AS project_id,
              COALESCE(s.name, a.kind, '核心项目') AS project_name,
              a.week_start, a.hours, a.kind
         FROM ceo_attention_alloc a
         LEFT JOIN mn_scopes s ON s.id = a.project_id
        WHERE ${attClauses.join(' AND ')}
        ORDER BY a.week_start DESC
        LIMIT 100`,
      attParams,
    ),
    safeQuery<{ dirty: boolean; basis_changed: boolean; basis_changed_ids: string[] | null }>(
      `SELECT (cleared_at IS NULL OR dirty_at > cleared_at) AS dirty,
              COALESCE(basis_changed, FALSE) AS basis_changed,
              COALESCE(basis_changed_ids, '{}'::text[]) AS basis_changed_ids
         FROM ceo_l4_dirty
        WHERE axis = $1
          AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
          AND ($3::uuid IS NULL OR scope_id IS NULL OR scope_id = $3::uuid)
        ORDER BY dirty_at DESC
        LIMIT 1`,
      [PLANNING_AXIS, workspaceId, scopeId],
    ),
    getStoredL4MemberHash(db, { workspaceId, scopeId, axis: PLANNING_AXIS }),
  ]);

  const dirtyRow = dirtyRows[0] ?? null;
  const generated = generatePlanningFromLedger({
    nowIso,
    commitments,
    decisions,
    assumptions,
    attention,
    basisChangedIds: dirtyRow?.basis_changed_ids ?? [],
  });

  const isHashMatch = Boolean(storedHash && storedHash === generated.memberHash && !opts.forceRefresh);
  if (!isHashMatch && generated.dependsOnIds.length > 0) {
    await saveL4Fingerprint(db, {
      workspaceId,
      scopeId,
      axis: PLANNING_AXIS,
      runId: randomUUID(),
      memberHash: generated.memberHash,
      dependsOnIds: generated.dependsOnIds,
    }).catch(() => { /* best effort */ });
  }

  return {
    ...generated,
    cached: isHashMatch,
    dirty: Boolean(dirtyRow?.dirty && !isHashMatch),
    basisChanged: Boolean(dirtyRow?.basis_changed) || generated.basisChanged,
    basisChangedIds: Array.from(
      new Set([...(dirtyRow?.basis_changed_ids ?? []), ...generated.basisChangedIds]),
    ),
  };
}
