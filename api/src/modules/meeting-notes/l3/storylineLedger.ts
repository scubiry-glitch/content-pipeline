import type { SuggestDb } from '../scope/suggestRepository.js';

export type LedgerEntry = {
  id: string;
  kind: 'decision' | 'commitment' | 'question' | 'risk';
  text: string;
  meetingId: string | null;
  at: string | null;
  updated: string | null;
  owner: string | null;
  due: string | null;
  state: string | null;
  severity: string | null;
  anchors: number[];
  implements?: string;
  blockedLink?: boolean;
  related?: string;
  supersedes?: string;
};
const iso = (s: Date | string | null) => (s ? new Date(s).toISOString() : null);
// 读取有权限的账本，先限定工作区和范围。风险的原始提及不代表风险发生时间。
export async function readStorylineLedger(
  db: SuggestDb,
  ws: string,
  scope: string | null,
): Promise<LedgerEntry[]> {
  const rows = await db.query(
    `WITH facts AS (
 SELECT v.id,'decision'::text AS kind,v.title AS text,v.meeting_id::text AS meeting,v.updated_at,
 NULL::text AS owner,NULL::timestamptz AS due,CASE WHEN v.is_current IS FALSE THEN 'superseded' ELSE 'current' END AS state,
 NULL::text AS severity,x.anchor_turns,v.superseded_by AS successor
 FROM v_decision_lineage v JOIN mn_decisions x ON x.id=v.id
 WHERE v.workspace_id=$1 AND x.workspace_id=$1 AND x.confidentiality IN ('public','internal')
 AND x.retracted_at IS NULL AND ($2::uuid IS NULL OR $2=ANY(v.scope_ids))
 UNION ALL SELECT v.id,'commitment',v.text,v.meeting_id::text,v.updated_at,
 CASE WHEN v.unowned THEN NULL ELSE v.owner_name END,v.due_at,v.state,NULL,x.anchor_turns,NULL
 FROM v_commitment_ledger v JOIN mn_commitments x ON x.id=v.id
 WHERE v.workspace_id=$1 AND x.workspace_id=$1 AND x.confidentiality IN ('public','internal')
 AND x.retracted_at IS NULL AND ($2::uuid IS NULL OR $2=ANY(v.scope_ids))
 UNION ALL SELECT v.id,'question',v.text,v.first_meeting::text,v.updated_at,v.owner_name,v.due_at,v.status,NULL,x.anchor_turns,NULL
 FROM v_question_ledger v JOIN mn_open_questions x ON x.id=v.id
 WHERE v.workspace_id=$1 AND x.workspace_id=$1 AND x.confidentiality IN ('public','internal')
 AND x.retracted_at IS NULL AND ($2::uuid IS NULL OR $2=ANY(v.scope_ids))
 UNION ALL SELECT v.id,'risk',v.text,v.first_meeting::text,v.updated_at,NULL,NULL,NULL,v.severity::text,x.anchor_turns,NULL
 FROM v_risk_heat v JOIN mn_risks x ON x.id=v.id
 WHERE v.workspace_id=$1 AND x.workspace_id=$1 AND x.confidentiality IN ('public','internal')
 AND x.retracted_at IS NULL AND ($2::uuid IS NULL OR $2=ANY(v.scope_ids))
 )
 SELECT f.*,m.meeting_date,
 (f.kind='commitment' AND EXISTS (SELECT 1 FROM mn_relations r
   WHERE r.workspace_id=$1 AND r.src_type='mn.commitment' AND r.src_id=f.id AND r.dst_type='mn.decision'
     AND r.rel='implements')) AS has_link, (SELECT min(r.dst_id::text) FROM mn_relations r
 WHERE r.workspace_id=$1 AND r.src_id=f.id AND r.src_type='mn.'||f.kind
 AND r.status='active' AND r.dst_type='mn.decision' AND ((f.kind='commitment' AND r.rel='implements') OR
 (f.kind IN ('risk','question') AND r.rel IN ('blocks','threatens','affects')))
 HAVING count(DISTINCT r.dst_id)=1 AND min(r.dst_id::text) IN (SELECT known.id::text FROM facts known WHERE known.kind='decision')) AS linked
 FROM facts f LEFT JOIN v_mn_meeting m ON m.workspace_id=$1 AND m.id=f.meeting
 LEFT JOIN assets a ON a.workspace_id=$1 AND a.id=m.id
 WHERE (f.kind='risk' AND f.meeting IS NULL) OR
 (a.id IS NOT NULL AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
 AND a.confidentiality IN ('internal','public') AND a.metadata->>'archived' IS DISTINCT FROM 'true')
 ORDER BY f.id`,
    [ws, scope],
  );
  const decisions = new Set(rows.rows.filter((r) => r.kind === 'decision').map((r) => r.id));
  const previous = new Map<string, string | undefined>();
  for (const row of rows.rows) {
    if (row.kind !== 'decision' || !row.successor) continue;
    previous.set(row.successor, previous.has(row.successor) ? undefined : row.id);
  }
  return rows.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    text: r.text,
    meetingId: r.meeting,
    at: r.kind === 'risk' ? null : iso(r.meeting_date),
    updated: iso(r.updated_at),
    owner: r.owner,
    due: iso(r.due),
    state: r.state,
    severity: r.severity,
    anchors: Array.isArray(r.anchor_turns) ? r.anchor_turns.filter(Number.isInteger) : [],
    ...(r.kind === 'decision' && previous.get(r.id) ? { supersedes: previous.get(r.id) } : {}),
    ...(r.has_link && !decisions.has(r.linked) ? { blockedLink: true } : {}),
    ...(decisions.has(r.linked)
      ? r.kind === 'commitment'
        ? { implements: r.linked }
        : { related: r.linked }
      : {}),
  }));
}

// 已有同一性和解答关系只支持同题展示，不据此改变决定状态、来源归属或权限。
export async function readIssueLinks(db: SuggestDb, ws: string, visible: ReadonlySet<string>) {
  const links = new Map<string, string[]>();
  if (visible.size < 2) return links;
  const { rows } = await db.query(
    `SELECT substr(src_type,4)||':'||src_id AS src,substr(dst_type,4)||':'||dst_id AS dst
    FROM mn_relations WHERE workspace_id=$1 AND status='active'
      AND ((rel='same_as' AND src_type=dst_type AND src_type LIKE 'mn.%')
        OR (rel='resolves' AND src_type='mn.decision' AND dst_type='mn.question'))
      AND src_id::text=ANY($2::text[]) AND dst_id::text=ANY($2::text[])`,
    [ws, [...visible].map((k) => k.slice(k.indexOf(':') + 1))],
  );
  for (const { src, dst } of rows) {
    if (!visible.has(src) || !visible.has(dst) || src === dst) continue;
    if (!links.has(src)) links.set(src, []);
    links.get(src)!.push(dst);
  }
  return links;
}
