-- 只过滤同区主记录仍可见、且自身没有轴数据的副本。保留已有依赖和授权。
CREATE OR REPLACE FUNCTION mn_duplicate_has_data(ws uuid, mid text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH ref AS (SELECT CASE WHEN mid ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN mid::uuid END AS id)
  SELECT id IS NULL
    OR EXISTS (SELECT FROM mn_open_questions q WHERE q.workspace_id=ws AND q.node_status='active'
                AND (q.first_raised_meeting_id=ref.id OR q.last_raised_meeting_id=ref.id))
    OR EXISTS (SELECT FROM mn_commitments c WHERE c.workspace_id=ws AND c.meeting_id=ref.id)
    OR EXISTS (SELECT FROM mn_decisions d WHERE d.workspace_id=ws AND d.meeting_id=ref.id)
    OR EXISTS (SELECT FROM mn_relations r WHERE r.workspace_id=ws AND r.meeting_id=ref.id)
    OR EXISTS (SELECT FROM mn_tensions t WHERE t.workspace_id=ws AND t.meeting_id::text=mid)
    OR EXISTS (SELECT FROM mn_assumptions a WHERE a.workspace_id=ws AND a.meeting_id=ref.id)
    OR EXISTS (SELECT FROM mn_judgments j WHERE j.workspace_id=ws AND j.abstracted_from_meeting_id=ref.id)
    -- 老共识轨道没有 workspace_id，经资产主键核对归属。
    OR EXISTS (SELECT FROM mn_consensus_tracks t JOIN assets a ON a.id=t.meeting_id::text
               WHERE a.workspace_id=ws AND t.meeting_id=ref.id)
  FROM ref
$$;
CREATE OR REPLACE VIEW v_mn_meeting AS
SELECT a.id,
       a.workspace_id,
       a.title,
       a.type,
       COALESCE(
         mn_try_timestamptz(a.metadata->>'occurred_at'),
         mn_try_timestamptz(a.metadata->>'meeting_date'),
         mn_try_timestamptz(a.metadata->'analysis'->>'date'),
         a.created_at
       ) AS meeting_date,
       a.created_at
  FROM assets a
 WHERE (a.type IN ('meeting_note','meeting_minutes') OR a.metadata ? 'meeting_kind')
   AND NOT coalesce(a.is_hidden,false) AND NOT coalesce(a.is_deleted,false)
   AND NOT EXISTS (
     SELECT FROM mn_meeting_same_as s
     JOIN assets target ON target.workspace_id=s.workspace_id AND target.id=s.canonical_meeting_id
       AND NOT coalesce(target.is_hidden,false) AND NOT coalesce(target.is_deleted,false)
       AND (target.type IN ('meeting_note','meeting_minutes') OR target.metadata ? 'meeting_kind')
     WHERE s.workspace_id=a.workspace_id AND s.meeting_id=a.id
       AND NOT EXISTS (SELECT FROM mn_meeting_same_as x WHERE x.workspace_id=s.workspace_id AND x.meeting_id=target.id)
       AND NOT mn_duplicate_has_data(a.workspace_id,a.id)
   );
