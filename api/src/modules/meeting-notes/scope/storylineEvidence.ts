import type { SuggestDb } from './suggestRepository.js';

// 只取可见会议中的唯一议程与已生效的直接决策关系。由消费方再验证两个端点。
export async function storylineEvidence(db: SuggestDb, ws: string, meetings: string[]) {
  const evidence = new Map<
    string,
    {
      agenda?: string;
      agendaId?: string;
      decision?: string;
      predecessors?: { id: string; rel: 'based_on' | 'reaffirms' | 'same_as' }[];
    }
  >();
  if (!meetings.length) return evidence;
  const ready = await db.query(
    "SELECT to_regclass('mn_agenda_members') IS NOT NULL AND to_regclass('mn_agenda_items') IS NOT NULL AS agenda",
  );
  if (ready.rows[0]?.agenda) {
    const agenda = await db.query(
      `SELECT a.meeting_id, m.node_type, m.node_id, min(a.title) title, min(a.id::text) agenda_id
      FROM mn_agenda_items a JOIN mn_agenda_members m ON m.agenda_item_id=a.id
      WHERE a.workspace_id=$1 AND a.meeting_id::text=ANY($2::text[])
      GROUP BY a.meeting_id,m.node_type,m.node_id HAVING count(distinct a.id)=1`,
      [ws, meetings],
    );
    for (const r of agenda.rows)
      evidence.set([r.meeting_id, r.node_type, r.node_id].join(':'), {
        agenda: r.title,
        agendaId: r.agenda_id,
      });
  }
  const links = await db.query(
    `WITH edges AS (
    SELECT meeting_id,src_type AS kind,src_id AS node,dst_id AS decision FROM mn_relations
     WHERE workspace_id=$1 AND status='active' AND dst_type='mn.decision'
       AND (src_type,rel) IN (('mn.commitment','implements'),('mn.question','blocks'),('mn.assumption','underpins'),
        ('mn.counterfactual','rejected_at'),('mn.judgment','abstracted_from'))
    UNION ALL SELECT meeting_id,dst_type,dst_id,src_id FROM mn_relations
     WHERE workspace_id=$1 AND status='active' AND src_type='mn.decision' AND dst_type='mn.tension' AND rel='contested_by'
  ) SELECT meeting_id,kind,node,min(decision::text) AS decision FROM edges
    WHERE meeting_id::text=ANY($2::text[]) GROUP BY meeting_id,kind,node HAVING count(distinct decision)=1`,
    [ws, meetings],
  );
  for (const r of links.rows) {
    const key = [r.meeting_id, r.kind.slice(3), r.node].join(':');
    evidence.set(key, { ...evidence.get(key), decision: r.decision });
  }
  // 只取本场作出的决定。下游仅在同一可见项目边界内解析前序，不向客户端暴露原始边。
  const decisions = await db.query(
    `SELECT meeting_id,src_id,dst_id,rel FROM mn_relations
     WHERE workspace_id=$1 AND status='active' AND layer='L2'
       AND src_type='mn.decision' AND dst_type='mn.decision'
       AND rel IN ('based_on','reaffirms','same_as') AND meeting_id::text=ANY($2::text[])
     ORDER BY src_id,dst_id,rel`,
    [ws, meetings],
  );
  for (const r of decisions.rows) {
    const key = [r.meeting_id, 'decision', r.src_id].join(':');
    const value = evidence.get(key) ?? {};
    (value.predecessors ??= []).push({ id: r.dst_id, rel: r.rel });
    evidence.set(key, value);
  }
  return evidence;
}
