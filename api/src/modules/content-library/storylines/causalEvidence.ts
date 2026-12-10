import { createHash } from 'node:crypto';
import type { MemberSourceKind } from './engine.js';
import type { StorylineQueryClient } from './repository.js';

export interface CausalEvidence {
  id: string;
  lineId: string;
  kind: MemberSourceKind;
  sourceId: string;
  at: string | null;
  role: string;
  decisionId: string | null;
  title: string | null;
  detail: string | null;
}

export async function loadCausalEvidence(db: StorylineQueryClient, ws: string, lineIds: string[]): Promise<CausalEvidence[]> {
  if (!lineIds.length) return [];
  const result = await db.query(`SELECT m.id::text, m.storyline_id::text AS "lineId", m.source_kind AS kind,
      m.source_id AS "sourceId", m.at, m.role, m.decision_id AS "decisionId",
      left(CASE m.source_kind WHEN 'meeting' THEN mt.title WHEN 'meeting_question' THEN q.text
        WHEN 'meeting_signal' THEN m.event->>'title'
        WHEN 'document' THEN a.title WHEN 'discussion' THEN CASE WHEN m.event->>'confidentiality'='public'
          THEN m.event->>'title' END END, 500) AS title,
      CASE WHEN d.title IS NOT NULL THEN '决策：' || left(d.title,200) ||
        CASE WHEN d.rationale IS NULL THEN '' ELSE '（' || left(d.rationale,120) || '）' END END AS detail
    FROM content_storyline_members m
    LEFT JOIN v_mn_meeting mt ON m.source_kind='meeting' AND mt.workspace_id=m.workspace_id AND mt.id::text=m.source_id
    LEFT JOIN v_decision_lineage d ON d.workspace_id=m.workspace_id AND d.id::text=m.decision_id
    LEFT JOIN v_question_ledger q ON m.source_kind='meeting_question' AND q.workspace_id=m.workspace_id AND q.id::text=m.source_id
    LEFT JOIN assets a ON m.source_kind='document' AND a.workspace_id=m.workspace_id AND a.id=m.source_id
      AND a.confidentiality='public' AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
    WHERE m.workspace_id=$1 AND m.storyline_id=ANY($2::uuid[]) ORDER BY m.storyline_id,m.id`, [ws, lineIds]);
  return result.rows as CausalEvidence[];
}

export function evidenceHash(label: string, evidence: CausalEvidence[]) {
  const rows = evidence.map(e => JSON.stringify([e.id,e.lineId,e.kind,e.sourceId,e.at,e.role,e.decisionId,e.title,e.detail])).sort();
  return createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
}
