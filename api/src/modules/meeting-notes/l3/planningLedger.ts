import type { DatabaseAdapter } from '../types.js';

/** 可见的 L3 账本、来源会议和最近一次有效的业务证据。使用业务日期，未注明会议日期的归档件不以入库时间冒充新事件。 */
export async function readPlanningLedger(db: Pick<DatabaseAdapter, 'query'>, opts: {
  workspaceId: string | null; scopeId: string | null; nowIso: string;
  recentStart: string; nextEnd: string; savedIds: string[];
}) {
  const params = [opts.workspaceId, opts.scopeId, opts.nowIso, opts.recentStart, opts.nextEnd, opts.savedIds];
  const sources = {
    commitment: { view: 'v_commitment_ledger', table: 'mn_commitments', rels: ['progresses', 'completes', 'cancels', 'slipped'] },
    decision: { view: 'v_decision_lineage', table: 'mn_decisions', rels: ['supersedes', 'needs_review', 'reaffirms'] },
    assumption: { view: 'v_assumption_status', table: 'mn_assumptions', rels: ['confirms', 'falsifies'] },
  };
  async function read(kind: keyof typeof sources) {
    const { view, table, rels } = sources[kind];
    const dueWindow = kind === 'commitment'
      ? "OR (v.due_at AT TIME ZONE 'Australia/Sydney')::date BETWEEN $4::date AND $5::date"
      : '';
    const { rows } = await db.query(
      `WITH meetings AS MATERIALIZED (
           SELECT a.id, a.workspace_id, a.created_at, a.confidentiality,
                  COALESCE(mn_try_timestamptz(a.metadata->>'occurred_at'),
                           mn_try_timestamptz(a.metadata->>'meeting_date'),
                           mn_try_timestamptz(a.metadata->'analysis'->>'date')) AS meeting_date
             FROM assets a
            WHERE (a.type IN ('meeting_note','meeting_minutes') OR a.metadata ? 'meeting_kind')
              AND ($1::uuid IS NULL OR a.workspace_id = $1 OR a.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
         )
       SELECT v.*, GREATEST(m.meeting_date, ev.business_at) AS evidence_at,
              CASE WHEN ev.business_at >= m.meeting_date OR m.meeting_date IS NULL
                   THEN COALESCE(ev.meeting_id, v.meeting_id) ELSE v.meeting_id END AS evidence_meeting_id,
              CASE WHEN ev.business_at >= m.meeting_date OR m.meeting_date IS NULL THEN ev.id END AS evidence_id,
              CASE
                WHEN 'secret' IN (n.confidentiality, m.confidentiality, ev.confidentiality) THEN 'secret'
                WHEN n.confidentiality = 'public' AND COALESCE(m.confidentiality, 'public') = 'public'
                     AND COALESCE(ev.confidentiality, 'public') = 'public' THEN 'public'
                ELSE 'internal'
              END AS confidentiality
         FROM ${view} v JOIN ${table} n ON n.id = v.id
         LEFT JOIN meetings origin ON origin.id = v.meeting_id::text AND origin.workspace_id = v.workspace_id
         CROSS JOIN LATERAL (SELECT origin.confidentiality, CASE WHEN origin.meeting_date <= $3::timestamptz
                                    THEN origin.meeting_date END AS meeting_date) m
         LEFT JOIN LATERAL (
           SELECT r.id, r.meeting_id, em.confidentiality, evidence.business_at
             FROM mn_relations r
             LEFT JOIN meetings em ON em.id = r.meeting_id::text AND em.workspace_id = v.workspace_id
             CROSS JOIN LATERAL (SELECT COALESCE(em.meeting_date, CASE WHEN
               date_trunc('milliseconds', r.meeting_date) IS DISTINCT FROM date_trunc('milliseconds', em.created_at)
               THEN r.meeting_date END) AS business_at) evidence
            WHERE r.workspace_id = v.workspace_id AND r.dst_id = v.id AND r.dst_type = $7
              AND r.status = 'active' AND r.rel = ANY($8::text[])
              AND evidence.business_at <= $3::timestamptz
            ORDER BY business_at DESC, r.created_at DESC, r.id LIMIT 1
         ) ev ON TRUE
        WHERE ($1::uuid IS NULL OR v.workspace_id = $1 OR v.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
          AND ($2::uuid IS NULL OR $2 = ANY(v.scope_ids))
          AND ((GREATEST(m.meeting_date, ev.business_at) AT TIME ZONE 'Australia/Sydney')::date
                  BETWEEN $4::date AND $5::date ${dueWindow} OR v.id = ANY($6::uuid[]))
        ORDER BY evidence_at DESC NULLS LAST, v.id`,
      [...params, 'mn.' + kind, rels],
    );
    return rows;
  }
  const commitments = await read('commitment');
  const decisions = await read('decision');
  const assumptions = await read('assumption');
  return { commitments, decisions, assumptions };
}
