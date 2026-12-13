import type { PoolClient } from 'pg';

/** Only active ledger entries whose underlying meeting has a known event date. */
export async function readMeetingSignals(db: Pick<PoolClient,'query'>, workspaceId: string, cutoff: string) {
  const result = await db.query(`
    WITH nodes AS (
      SELECT id, coalesce(last_raised_meeting_id,first_raised_meeting_id)::text AS meeting,
             'question' AS kind,text, due_at, NULL::jsonb AS moments
      FROM mn_open_questions WHERE workspace_id=$1 AND node_status='active' AND retracted_at IS NULL
        AND status IN ('open','assigned','chronic') AND updated_at <= $2 AND confidentiality IN ('internal','public')
      UNION ALL
      SELECT id,meeting_id::text,'commitment',text,due_at,NULL FROM mn_commitments
      WHERE workspace_id=$1 AND node_status='active' AND retracted_at IS NULL AND updated_at <= $2
        AND state IN ('on_track','at_risk','slipped') AND confidentiality IN ('internal','public')
      UNION ALL
      SELECT id,meeting_id::text,'decision',title,NULL,NULL FROM mn_decisions
      WHERE workspace_id=$1 AND node_status='active' AND retracted_at IS NULL AND updated_at <= $2
        AND is_current AND confidentiality IN ('internal','public')
      UNION ALL
      SELECT id,meeting_id::text,'tension',concat_ws(' · ',topic,summary),NULL,moments FROM mn_tensions
      WHERE workspace_id=$1 AND computed_at <= $2 AND jsonb_typeof(moments)='array'
    )
    SELECT m.workspace_id AS workspace,n.id,n.kind,n.meeting,coalesce(s.canonical_meeting_id,m.id) AS canonical,
      m.title,m.meeting_date AS occurred,left(n.text,500) AS text,n.due_at AS due,
      ARRAY(SELECT left(x->>'quote',220) FROM jsonb_array_elements(n.moments) x
        WHERE nullif(x->>'quote','') IS NOT NULL AND coalesce(x->>'reported','false') <> 'true' LIMIT 4) AS sides
    FROM nodes n JOIN v_mn_meeting m ON m.id=n.meeting AND m.workspace_id=$1
    JOIN assets a ON a.id=m.id AND a.workspace_id=$1 AND a.confidentiality IN ('public','internal')
      AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.metadata->>'archived' IS DISTINCT FROM 'true'
    LEFT JOIN mn_meeting_same_as s ON s.workspace_id=$1 AND s.meeting_id=m.id AND s.detected_at <= $2
    WHERE m.created_at <= $2 AND m.meeting_date BETWEEN $2::timestamptz - interval '90 days' AND $2
    ORDER BY m.meeting_date DESC,n.id LIMIT 1600`, [workspaceId,cutoff]);
  // 同时刻的多份转写可能还未完成同会映射，保守地共用一个讨论计数。
  const byTime = new Map<number,string>();
  return result.rows.map(row => {
    const at = new Date(row.occurred).getTime();
    if (!byTime.has(at)) byTime.set(at,row.canonical);
    return { ...row, canonical: byTime.get(at) };
  });
}
