// Process only the affected commitments. A report can update an open delivery,
// but only a deliberate human status decision can reopen a terminal one.
// Retain the initial due date independently of the latest progress percentage.
export const commitmentReplay = `
WITH RECURSIVE targets AS (
 SELECT c.id,c.workspace_id,c.state,c.source,c.execution_origin,
   EXISTS (SELECT FROM mn_relations x WHERE x.workspace_id=c.workspace_id AND x.dst_type='mn.commitment'
     AND x.dst_id=c.id AND x.rel IN ('progresses','completes','cancels','slipped')
     AND x.status IN ('rejected','retracted')) AS had_inactive,
   coalesce(c.execution_origin,jsonb_build_object('due',c.due_at,'progress',CASE WHEN c.state='done' THEN NULL ELSE c.progress END,
     'state',CASE WHEN c.state IN ('done','cancelled') AND NOT EXISTS(
       SELECT FROM mn_relations x WHERE x.workspace_id=c.workspace_id AND x.dst_type='mn.commitment'
       AND x.dst_id=c.id AND x.rel IN ('completes','cancels') AND x.status IN ('active','retracted','rejected')
     ) THEN c.state WHEN c.state='at_risk' THEN c.state ELSE 'on_track' END)) AS base
 FROM mn_commitments c WHERE c.node_status = 'active' AND c.id=ANY($1::uuid[])
), changes AS (
 SELECT r.*,coalesce(r.meeting_date,r.created_at) AS effective,
   r.created_by='human' AND r.src_type='human.review' AND r.src_id=r.dst_id AS manual
 FROM mn_relations r JOIN targets t ON t.id=r.dst_id AND t.workspace_id=r.workspace_id
 WHERE r.dst_type='mn.commitment' AND r.status = 'active'
   AND r.rel IN ('progresses','completes','cancels','slipped')
), ordered AS (
 SELECT r.*,row_number() OVER(PARTITION BY dst_id ORDER BY effective,manual,created_at,id) AS seq
 FROM changes r WHERE r.rel <> 'slipped'
 AND (manual OR NOT EXISTS (
   SELECT FROM changes x WHERE x.dst_id=r.dst_id AND x.effective=r.effective
   AND (x.manual OR (x.rel IN ('completes','cancels') AND r.rel IN ('completes','cancels') AND x.rel<>r.rel))))
), steps(id,seq,state,progress,due) AS (
 SELECT id,0::bigint, coalesce(base->>'state','on_track'),
   CASE WHEN base->>'state'='done' THEN 1
     ELSE coalesce((base->>'progress')::numeric,0) END,mn_try_timestamptz(base->>'due')
 FROM targets
 UNION ALL
 SELECT s.id,r.seq,
   CASE WHEN hold THEN s.state WHEN r.rel='completes' THEN 'done' WHEN r.rel='cancels' THEN 'cancelled'
        WHEN r.manual THEN 'on_track' ELSE s.state END,
   CASE WHEN hold THEN s.progress WHEN r.rel='completes' THEN 1
        WHEN r.rel='progresses' AND r.attrs->>'progress' ~ '^(0([.][0-9]+)?|1([.]0+)?)$'
        THEN (r.attrs->>'progress')::numeric ELSE s.progress END,
   CASE WHEN NOT hold AND r.rel='progresses' THEN coalesce(mn_try_timestamptz(r.attrs->>'new_due'),s.due) ELSE s.due END
 FROM steps s JOIN ordered r ON r.dst_id=s.id AND r.seq=s.seq+1
 CROSS JOIN LATERAL (SELECT NOT r.manual AND s.state IN ('done','cancelled') AS hold) guard
), final AS (
 SELECT DISTINCT ON (id) * FROM steps ORDER BY id,seq DESC
)
UPDATE mn_commitments c SET
 state=CASE WHEN s.state IN ('done','cancelled') THEN s.state
            WHEN EXISTS(SELECT FROM changes x WHERE x.dst_id=c.id AND x.rel = 'slipped') THEN 'slipped'
            ELSE s.state END,
 progress=s.progress,due_at=s.due,
 execution_origin=CASE WHEN t.execution_origin IS NULL AND s.seq>0 THEN t.base ELSE c.execution_origin END,
 updated_at=now()
 FROM targets t JOIN final s USING(id)
 WHERE c.id=t.id AND c.workspace_id=t.workspace_id AND
 (t.source = 'staged' OR t.execution_origin IS NOT NULL OR t.had_inactive OR
 EXISTS(SELECT FROM changes x WHERE x.dst_id=t.id))
`;
