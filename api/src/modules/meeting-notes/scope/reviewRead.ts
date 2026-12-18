import type { SuggestDb } from './suggestRepository.js';
import type { Snapshot } from './review.js';
import { visibleAsset, visibleSources } from './visibility.js';

// One statement gives counters and page a common MVCC snapshot. Never select stored
// explanation text into a response: it can contain names or old storyline labels.
export async function snapshots(db: SuggestDb, ws: string, id?: string, q = '', ids?:string[]): Promise<Snapshot[]> {
  const result = await db.query(
    `
 WITH visible AS MATERIALIZED (
 SELECT v.id, v.title, v.meeting_date,a.created_at,md5(coalesce(a.content,'')) AS revision
 FROM v_mn_meeting v JOIN assets a ON a.id=v.id AND a.workspace_id=$1
 WHERE v.workspace_id=$1 AND ${visibleAsset('a')}
 AND ($4::text[] IS NULL OR v.id=ANY($4)) AND ($2::text IS NULL OR v.id=$2) AND strpos(lower(coalesce(v.title,'')),lower($3))>0
 )
 SELECT v.id AS "meetingId",coalesce(v.title,'') AS title,
 to_char(v.meeting_date AT TIME ZONE 'UTC','YYYY-MM-DD') AS "meetingDate", v.revision,
 jsonb_build_object('state',coalesce(r.state,'missing'),'runId',r.id,'stale',
 coalesce(r.state<>'succeeded' AND EXISTS(SELECT FROM mn_runs x WHERE x.workspace_id=$1 AND x.module='mn'
 AND x.scope_kind='meeting' AND x.scope_id::text=v.id AND x.state='succeeded'),false)) analysis,
 ARRAY(SELECT jsonb_build_object('scopeId',s.id,'name',s.name,'kind',s.kind,
 'origin',CASE WHEN b.bound_by IS NOT NULL THEN 'manual' WHEN b.reason='adr008:classification:v1' THEN 'automatic' ELSE 'unknown' END,
 'locked',coalesce(s.metadata->>'locked'='true',false),'boundAt',b.bound_at)
 FROM mn_scope_members b JOIN mn_scopes s ON s.id=b.scope_id AND s.workspace_id=$1
 WHERE b.workspace_id=$1 AND b.meeting_id::text=v.id AND s.status='active' AND s.kind IN ('project','client') ORDER BY s.id) bindings,
 ARRAY(SELECT jsonb_build_object('id',g.id,'scopeId',g.scope_id,'name',s.name,'kind',s.kind,
 'rank',g.rank,'score',g.score,'state',g.state,'reasons',g.reasons,
 'sourceRevision',ARRAY(SELECT md5(coalesce(src.title,'')||chr(10)||coalesce(src.content,'')) FROM assets src
 WHERE src.workspace_id=$1 AND src.id IN (SELECT mid FROM jsonb_array_elements(g.reasons) reason,
 LATERAL jsonb_array_elements_text(reason->'sources') link(mid)) ORDER BY src.id))
 FROM mn_scope_suggestions g JOIN mn_scopes s ON s.id=g.scope_id AND s.workspace_id=$1
 WHERE g.workspace_id=$1 AND g.meeting_id::text=v.id AND s.status='active' AND s.kind=g.scope_kind
 AND ${visibleSources}
 ORDER BY g.scope_kind,g.rank,g.id) choices,
 ARRAY(SELECT DISTINCT ON (e.scope_id) jsonb_build_object('id',e.id::text,'event',e.event,'scopeId',e.scope_id)
 FROM mn_scope_tag_events e WHERE e.workspace_id=$1 AND e.meeting_id::text=v.id ORDER BY e.scope_id,e.id DESC) events,
 ARRAY(SELECT DISTINCT ON (d.kind) jsonb_build_object('id',d.id,'action',d.action,'kind',d.kind,'fingerprint',d.fingerprint)
 FROM mn_scope_decisions d WHERE d.workspace_id=$1 AND d.meeting_id::text=v.id ORDER BY d.kind,d.seq DESC) decisions
 FROM visible v LEFT JOIN LATERAL (SELECT id,state FROM mn_runs WHERE workspace_id=$1 AND module='mn'
 AND scope_kind='meeting' AND scope_id::text=v.id ORDER BY created_at DESC,id DESC LIMIT 1) r ON true
 ORDER BY v.created_at DESC,v.id DESC`,
    [ws, id ?? null, q, ids??null],
  );
  return result.rows;
}

// 只补展示用的标题，不改变审核版本或建议的来源顺序。
export async function sourceTitles(db: SuggestDb, ws: string, current: string, sources: string[]) {
  const ids = [...new Set(sources.filter(id => id !== current))];
  if (!ids.length) return {};
  const { rows } = await db.query(
    `SELECT v.id, v.title FROM v_mn_meeting v
     JOIN assets a ON a.id=v.id AND a.workspace_id=$1
     WHERE v.workspace_id=$1 AND v.id=ANY($2::text[]) AND ${visibleAsset('a')}`,
    [ws, ids],
  );
  return Object.fromEntries(rows.filter(r => r.title?.trim()).map(r => [r.id, r.title.trim()]));
}
