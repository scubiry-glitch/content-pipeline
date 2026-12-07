-- Meeting Notes Module · 042 — L3 读取契约：完整 v_* 视图（ADR-005 §5.5 / G3.1）
--
-- 1. 承诺 state 允许 'cancelled'（L2 cancels 边由派生刷新器写入缓存列）。
-- 2. 补齐 §5.5 的 9 个视图。视图只看 node_status = 'active' 的节点、status = 'active' 的边。
--    列名对齐 CEO 现有查询（scope_ids / owner_name / status / kind）。
--    v_commitment_ledger / v_judgment_reuse 保持 037/038 的列顺序，新列只追加在末尾
--    （CREATE OR REPLACE VIEW 的要求），旧调用方不受影响。
--
-- 只放宽约束 + 建视图，不改数据，可重复执行。
-- 回滚：
--   视图：依次 DROP VIEW v_cross_axis_links / v_entity_dossier / v_person_reliability / v_risk_heat /
--         v_question_ledger / v_assumption_status / v_decision_lineage；
--         v_commitment_ledger、v_judgment_reuse 重新执行 038 中的定义（需先 DROP VIEW 再建，因为列变少了）。
--   约束：先把 state = 'cancelled' 的行处理掉，再把 mn_commitments_state_check 改回不含 'cancelled' 的列表。

ALTER TABLE mn_commitments DROP CONSTRAINT IF EXISTS mn_commitments_state_check;
ALTER TABLE mn_commitments ADD CONSTRAINT mn_commitments_state_check
  CHECK (state IN ('on_track','at_risk','done','slipped','cancelled'));

CREATE INDEX IF NOT EXISTS idx_mn_relations_dst_active
  ON mn_relations (dst_type, dst_id, rel) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_mn_relations_src_active
  ON mn_relations (src_type, src_id, rel) WHERE status = 'active';

-- ============================================================
-- v_commitment_ledger（037/038 列 + raw_name / unowned / cancelled 状态 / 最近证据会议）
-- ============================================================
DROP VIEW IF EXISTS v_commitment_ledger CASCADE;
CREATE OR REPLACE VIEW v_commitment_ledger AS
SELECT c.id,
       c.workspace_id,
       COALESCE(
         (SELECT array_agg(DISTINCT sm.scope_id) FROM mn_scope_members sm WHERE sm.meeting_id = c.meeting_id),
         '{}'::uuid[]
       ) AS scope_ids,
       c.meeting_id,
       c.person_id,
       COALESCE(p.canonical_name, left(c.raw_name, 200)::varchar(200)) AS owner_name,
       c.text,
       c.due_at,
       c.state,
       CASE c.state
         WHEN 'on_track' THEN 'in_progress'
         WHEN 'slipped'  THEN 'late'
         ELSE c.state
       END AS status,
       c.progress,
       COALESCE(
         (SELECT r.meeting_id
            FROM mn_relations r
           WHERE r.dst_type = 'mn.commitment' AND r.dst_id = c.id AND r.status = 'active'
             AND r.rel IN ('progresses','completes','cancels') AND r.meeting_id IS NOT NULL
           ORDER BY r.meeting_date DESC NULLS LAST, r.created_at DESC
           LIMIT 1),
         c.meeting_id
       ) AS last_evidence_meeting_id,
       CASE
         WHEN c.due_at IS NOT NULL AND c.due_at < NOW() AND c.state NOT IN ('done','cancelled')
           THEN EXTRACT(DAY FROM NOW() - c.due_at)::int
       END AS overdue_days,
       c.source,
       c.created_at,
       c.updated_at,
       c.raw_name,
       (c.person_id IS NULL) AS unowned
  FROM mn_commitments c
  LEFT JOIN mn_people p ON p.id = c.person_id
 WHERE c.node_status = 'active';

-- ============================================================
-- v_decision_lineage
-- ============================================================
DROP VIEW IF EXISTS v_decision_lineage CASCADE;
CREATE OR REPLACE VIEW v_decision_lineage AS
SELECT d.id,
       d.workspace_id,
       COALESCE(
         (SELECT array_agg(DISTINCT s) FROM (
            SELECT sm.scope_id AS s FROM mn_scope_members sm WHERE sm.meeting_id = d.meeting_id
            UNION SELECT d.scope_id WHERE d.scope_id IS NOT NULL) x),
         '{}'::uuid[]
       ) AS scope_ids,
       d.meeting_id,
       d.title,
       d.is_current,
       d.superseded_by_id AS superseded_by,
       d.based_on_ids AS based_on,
       (ua.falsified > 0 OR dep.superseded > 0 OR rv.reason IS NOT NULL) AS needs_review,
       CASE
         WHEN ua.falsified > 0 THEN 'assumption_falsified'
         WHEN dep.superseded > 0 THEN 'dependency_superseded'
         ELSE rv.reason
       END AS review_reason,
       ua.weakest_grade AS weakest_assumption_grade,
       ua.assumption_count,
       d.confidence,
       d.proposer_person_id,
       COALESCE(p.canonical_name, left(d.proposer_raw_name, 200)::varchar(200)) AS proposer_name,
       d.rationale,
       d.source,
       d.created_at,
       d.updated_at
  FROM mn_decisions d
  LEFT JOIN mn_people p ON p.id = d.proposer_person_id
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS assumption_count,
           max(a.evidence_grade)::text AS weakest_grade,
           count(*) FILTER (WHERE a.verification_state = 'falsified')::int AS falsified
      FROM mn_assumptions a
     WHERE a.node_status = 'active'
       AND (d.id = ANY(a.underpins_decision_ids)
            OR EXISTS (SELECT 1 FROM mn_relations r
                        WHERE r.rel = 'underpins' AND r.status = 'active'
                          AND r.src_type = 'mn.assumption' AND r.src_id = a.id
                          AND r.dst_type = 'mn.decision' AND r.dst_id = d.id))
  ) ua ON TRUE
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS superseded
      FROM mn_decisions b
     WHERE b.id = ANY(d.based_on_ids) AND b.node_status = 'active' AND b.is_current = FALSE
  ) dep ON TRUE
  LEFT JOIN LATERAL (
    SELECT COALESCE(r.attrs->>'reason', 'needs_review') AS reason
      FROM mn_relations r
     WHERE r.rel = 'needs_review' AND r.status = 'active'
       AND r.dst_type = 'mn.decision' AND r.dst_id = d.id
     ORDER BY r.created_at DESC
     LIMIT 1
  ) rv ON TRUE
 WHERE d.node_status = 'active';

-- ============================================================
-- v_assumption_status
-- ============================================================
DROP VIEW IF EXISTS v_assumption_status CASCADE;
CREATE OR REPLACE VIEW v_assumption_status AS
SELECT a.id,
       a.workspace_id,
       COALESCE(
         (SELECT array_agg(DISTINCT s) FROM (
            SELECT sm.scope_id AS s FROM mn_scope_members sm WHERE sm.meeting_id = a.meeting_id
            UNION SELECT a.scope_id WHERE a.scope_id IS NOT NULL) x),
         '{}'::uuid[]
       ) AS scope_ids,
       a.meeting_id,
       a.text,
       a.evidence_grade AS grade,
       a.verification_state AS state,
       (SELECT r.meeting_id FROM mn_relations r
         WHERE r.rel = 'falsifies' AND r.status = 'active'
           AND r.dst_type = 'mn.assumption' AND r.dst_id = a.id
         ORDER BY r.meeting_date DESC NULLS LAST, r.created_at DESC LIMIT 1) AS falsified_in_meeting,
       (SELECT r.meeting_id FROM mn_relations r
         WHERE r.rel = 'confirms' AND r.status = 'active'
           AND r.dst_type = 'mn.assumption' AND r.dst_id = a.id
         ORDER BY r.meeting_date DESC NULLS LAST, r.created_at DESC LIMIT 1) AS confirmed_in_meeting,
       COALESCE(
         (SELECT array_agg(DISTINCT x.id) FROM (
            SELECT unnest(a.underpins_decision_ids) AS id
            UNION
            SELECT r.dst_id FROM mn_relations r
             WHERE r.rel = 'underpins' AND r.status = 'active'
               AND r.src_type = 'mn.assumption' AND r.src_id = a.id AND r.dst_type = 'mn.decision') x
          JOIN mn_decisions dd ON dd.id = x.id AND dd.node_status = 'active'),
         '{}'::uuid[]
       ) AS affected_decisions,
       a.confidence,
       a.verifier_person_id,
       a.due_at,
       a.source,
       a.created_at,
       a.updated_at
  FROM mn_assumptions a
 WHERE a.node_status = 'active';

-- ============================================================
-- v_question_ledger
-- ============================================================
DROP VIEW IF EXISTS v_question_ledger CASCADE;
CREATE OR REPLACE VIEW v_question_ledger AS
SELECT q.id,
       q.workspace_id,
       COALESCE(
         (SELECT array_agg(DISTINCT s) FROM (
            SELECT sm.scope_id AS s FROM mn_scope_members sm
             WHERE sm.meeting_id IN (q.first_raised_meeting_id, q.last_raised_meeting_id)
            UNION SELECT q.scope_id WHERE q.scope_id IS NOT NULL) x),
         '{}'::uuid[]
       ) AS scope_ids,
       q.text,
       q.category,
       q.status,
       q.times_raised,
       q.first_raised_meeting_id AS first_meeting,
       q.last_raised_meeting_id AS last_meeting,
       (SELECT r.src_id FROM mn_relations r
         WHERE r.rel = 'resolves' AND r.status = 'active'
           AND r.dst_type = 'mn.question' AND r.dst_id = q.id
         ORDER BY r.meeting_date DESC NULLS LAST, r.created_at DESC LIMIT 1) AS resolved_by,
       q.owner_person_id,
       COALESCE(p.canonical_name, left(q.owner_raw_name, 200)::varchar(200)) AS owner_name,
       q.due_at,
       q.source,
       q.created_at,
       q.updated_at
  FROM mn_open_questions q
  LEFT JOIN mn_people p ON p.id = q.owner_person_id
 WHERE q.node_status = 'active';

-- ============================================================
-- v_risk_heat
-- ============================================================
DROP VIEW IF EXISTS v_risk_heat CASCADE;
CREATE OR REPLACE VIEW v_risk_heat AS
SELECT r.id,
       r.workspace_id,
       COALESCE(
         (SELECT array_agg(DISTINCT s) FROM (
            SELECT sm.scope_id AS s FROM mn_scope_members sm
             WHERE sm.meeting_id::text = r.metadata->>'firstRaisedMeetingId'
            UNION SELECT r.scope_id WHERE r.scope_id IS NOT NULL) x),
         '{}'::uuid[]
       ) AS scope_ids,
       r.text,
       r.severity,
       r.heat_score AS heat,
       r.trend,
       r.action_taken AS has_action,
       r.mention_count,
       r.metadata->>'firstRaisedMeetingId' AS first_meeting,
       r.source,
       r.created_at,
       r.updated_at
  FROM mn_risks r
 WHERE r.node_status = 'active';

-- ============================================================
-- v_judgment_reuse（同 038）
-- ============================================================
DROP VIEW IF EXISTS v_judgment_reuse CASCADE;
CREATE OR REPLACE VIEW v_judgment_reuse AS
SELECT j.id,
       j.workspace_id,
       COALESCE(
         (SELECT array_agg(DISTINCT sm.scope_id) FROM mn_scope_members sm WHERE sm.meeting_id = j.abstracted_from_meeting_id),
         '{}'::uuid[]
       ) AS scope_ids,
       j.text,
       j.domain,
       j.domain AS kind,
       j.reuse_count,
       j.linked_meeting_ids AS linked_meetings,
       j.abstracted_from_meeting_id,
       j.author_person_id,
       j.generality_score,
       j.source,
       j.created_at,
       j.updated_at
  FROM mn_judgments j
 WHERE j.node_status = 'active';

-- ============================================================
-- v_person_reliability
--   commit_kept_rate     = done / (done + slipped)，已取消的不计
--   assumption_hit_rate  = 本人提出的决策所依赖的假设中 confirmed / (confirmed + falsified)
--   counterfactual_accuracy = 本人否掉的路径事后被判 invalid 的比例
-- ============================================================
DROP VIEW IF EXISTS v_person_reliability CASCADE;
CREATE OR REPLACE VIEW v_person_reliability AS
SELECT p.id AS person_id,
       p.workspace_id,
       p.canonical_name AS name,
       COALESCE(c.total, 0) AS commit_total,
       COALESCE(c.done, 0) AS commit_done,
       COALESCE(c.slipped, 0) AS commit_slipped,
       CASE WHEN COALESCE(c.done, 0) + COALESCE(c.slipped, 0) > 0
            THEN round(c.done::numeric / (c.done + c.slipped), 3) END AS commit_kept_rate,
       CASE WHEN COALESCE(a.confirmed, 0) + COALESCE(a.falsified, 0) > 0
            THEN round(a.confirmed::numeric / (a.confirmed + a.falsified), 3) END AS assumption_hit_rate,
       CASE WHEN COALESCE(f.judged, 0) > 0
            THEN round(f.right_calls::numeric / f.judged, 3) END AS counterfactual_accuracy,
       COALESCE(c.total, 0) + COALESCE(a.confirmed, 0) + COALESCE(a.falsified, 0) + COALESCE(f.judged, 0) AS sample_n
  FROM mn_people p
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE state = 'done')::int AS done,
           count(*) FILTER (WHERE state = 'slipped')::int AS slipped
      FROM mn_commitments WHERE person_id = p.id AND node_status = 'active'
  ) c ON TRUE
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE a.verification_state = 'confirmed')::int AS confirmed,
           count(*) FILTER (WHERE a.verification_state = 'falsified')::int AS falsified
      FROM mn_decisions d
      JOIN mn_assumptions a ON a.node_status = 'active' AND d.id = ANY(a.underpins_decision_ids)
     WHERE d.proposer_person_id = p.id AND d.node_status = 'active'
  ) a ON TRUE
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE current_validity IN ('valid','invalid'))::int AS judged,
           count(*) FILTER (WHERE current_validity = 'invalid')::int AS right_calls
      FROM mn_counterfactuals WHERE rejected_by_person_id = p.id AND node_status = 'active'
  ) f ON TRUE
 WHERE COALESCE(c.total, 0) + COALESCE(a.confirmed, 0) + COALESCE(a.falsified, 0) + COALESCE(f.judged, 0) > 0;

-- ============================================================
-- v_entity_dossier：按 about 边聚合主体档案
-- ============================================================
DROP VIEW IF EXISTS v_entity_dossier CASCADE;
CREATE OR REPLACE VIEW v_entity_dossier AS
SELECT e.id AS entity_id,
       e.entity_type AS kind,
       e.canonical_name AS name,
       r.workspace_id,
       count(*) FILTER (WHERE r.src_type = 'mn.decision')::int   AS decisions,
       count(*) FILTER (WHERE r.src_type = 'mn.risk')::int       AS risks,
       count(*) FILTER (WHERE r.src_type = 'mn.question')::int   AS questions,
       count(*) FILTER (WHERE r.src_type = 'mn.commitment')::int AS commitments,
       count(*)::int AS total_mentions,
       count(DISTINCT r.meeting_id)::int AS meetings,
       max(r.meeting_date) AS last_meeting_date,
       (SELECT dd.title FROM mn_relations r2 JOIN mn_decisions dd ON dd.id = r2.src_id AND dd.node_status = 'active'
         WHERE r2.rel = 'about' AND r2.status = 'active' AND r2.src_type = 'mn.decision' AND r2.dst_id = e.id
         ORDER BY r2.meeting_date DESC NULLS LAST, r2.created_at DESC LIMIT 1) AS latest_decision,
       (SELECT rr.text FROM mn_relations r2 JOIN mn_risks rr ON rr.id = r2.src_id AND rr.node_status = 'active'
         WHERE r2.rel = 'about' AND r2.status = 'active' AND r2.src_type = 'mn.risk' AND r2.dst_id = e.id
         ORDER BY r2.meeting_date DESC NULLS LAST, r2.created_at DESC LIMIT 1) AS latest_risk
  FROM mn_relations r
  JOIN content_entities e ON e.id = r.dst_id
 WHERE r.rel = 'about' AND r.status = 'active' AND r.dst_type IN ('content.entity', 'ce.entity')
 GROUP BY e.id, e.entity_type, e.canonical_name, r.workspace_id;

-- ============================================================
-- v_cross_axis_links：跨轴（人物 / 项目 / 知识 / 会议氛围）的 active 边，按端点 + rel 聚合
-- ============================================================
DROP VIEW IF EXISTS v_cross_axis_links CASCADE;
CREATE OR REPLACE VIEW v_cross_axis_links AS
WITH typed AS (
  SELECT r.*,
         CASE
           WHEN r.src_type IN ('mn.commitment','mn.person') THEN 'people'
           WHEN r.src_type IN ('mn.decision','mn.assumption','mn.question','mn.risk') THEN 'projects'
           WHEN r.src_type IN ('mn.judgment','mn.mental_model','mn.bias','mn.counterfactual') THEN 'knowledge'
           WHEN r.src_type IN ('mn.tension') THEN 'meta'
         END AS src_axis,
         CASE
           WHEN r.dst_type IN ('mn.commitment','mn.person') THEN 'people'
           WHEN r.dst_type IN ('mn.decision','mn.assumption','mn.question','mn.risk') THEN 'projects'
           WHEN r.dst_type IN ('mn.judgment','mn.mental_model','mn.bias','mn.counterfactual') THEN 'knowledge'
           WHEN r.dst_type IN ('mn.tension') THEN 'meta'
         END AS dst_axis
    FROM mn_relations r
   WHERE r.status = 'active'
)
SELECT t.workspace_id,
       t.src_type,
       t.src_id,
       t.src_axis,
       t.dst_type,
       t.dst_id,
       t.dst_axis,
       t.rel,
       min(t.layer) AS layer,
       round(avg(COALESCE(t.confidence, 1))::numeric, 3) AS score,
       sum(CASE WHEN jsonb_typeof(t.evidence) = 'array' THEN jsonb_array_length(t.evidence) ELSE 0 END)::int AS evidence_count,
       count(*)::int AS edge_count,
       array_agg(DISTINCT t.meeting_id) FILTER (WHERE t.meeting_id IS NOT NULL) AS meeting_ids,
       max(t.meeting_date) AS last_meeting_date
  FROM typed t
 WHERE t.src_axis IS NOT NULL AND t.dst_axis IS NOT NULL AND t.src_axis <> t.dst_axis
 GROUP BY t.workspace_id, t.src_type, t.src_id, t.src_axis, t.dst_type, t.dst_id, t.dst_axis, t.rel;
