-- 047-l3-views-view-meta.sql
-- ADR-006 P1.4 · 在 L3 v_* 视图末尾追加 display_state 和 proposed_relation_count 两列
-- 严格遵守只追加末尾原则（CREATE OR REPLACE VIEW 无需 DROP，100% 幂等且不破坏现有调用方）。

-- 1. v_commitment_ledger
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
       (c.person_id IS NULL) AS unowned,
       CASE WHEN c.source = 'staged' THEN 'ok'::text ELSE 'degraded'::text END AS display_state,
       (SELECT count(*)::int FROM mn_relations pr
         WHERE pr.status = 'proposed'
           AND ((pr.src_type = 'mn.commitment' AND pr.src_id = c.id)
             OR (pr.dst_type = 'mn.commitment' AND pr.dst_id = c.id))) AS proposed_relation_count
  FROM mn_commitments c
  LEFT JOIN mn_people p ON p.id = c.person_id
 WHERE c.node_status = 'active';

-- 2. v_decision_lineage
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
       d.updated_at,
       CASE WHEN d.source = 'staged' THEN 'ok'::text ELSE 'degraded'::text END AS display_state,
       (SELECT count(*)::int FROM mn_relations pr
         WHERE pr.status = 'proposed'
           AND ((pr.src_type = 'mn.decision' AND pr.src_id = d.id)
             OR (pr.dst_type = 'mn.decision' AND pr.dst_id = d.id))) AS proposed_relation_count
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

-- 3. v_assumption_status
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
       a.updated_at,
       CASE WHEN a.source = 'staged' THEN 'ok'::text ELSE 'degraded'::text END AS display_state,
       (SELECT count(*)::int FROM mn_relations pr
         WHERE pr.status = 'proposed'
           AND ((pr.src_type = 'mn.assumption' AND pr.src_id = a.id)
             OR (pr.dst_type = 'mn.assumption' AND pr.dst_id = a.id))) AS proposed_relation_count
  FROM mn_assumptions a
 WHERE a.node_status = 'active';

-- 4. v_question_ledger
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
       q.updated_at,
       CASE WHEN q.source = 'staged' THEN 'ok'::text ELSE 'degraded'::text END AS display_state,
       (SELECT count(*)::int FROM mn_relations pr
         WHERE pr.status = 'proposed'
           AND ((pr.src_type = 'mn.question' AND pr.src_id = q.id)
             OR (pr.dst_type = 'mn.question' AND pr.dst_id = q.id))) AS proposed_relation_count
  FROM mn_open_questions q
  LEFT JOIN mn_people p ON p.id = q.owner_person_id
 WHERE q.node_status = 'active';

-- 5. v_risk_heat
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
       r.updated_at,
       CASE WHEN r.source = 'staged' THEN 'ok'::text ELSE 'degraded'::text END AS display_state,
       (SELECT count(*)::int FROM mn_relations pr
         WHERE pr.status = 'proposed'
           AND ((pr.src_type = 'mn.risk' AND pr.src_id = r.id)
             OR (pr.dst_type = 'mn.risk' AND pr.dst_id = r.id))) AS proposed_relation_count
  FROM mn_risks r
 WHERE r.node_status = 'active';

-- 6. v_judgment_reuse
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
       j.updated_at,
       CASE WHEN j.source = 'staged' THEN 'ok'::text ELSE 'degraded'::text END AS display_state,
       (SELECT count(*)::int FROM mn_relations pr
         WHERE pr.status = 'proposed'
           AND ((pr.src_type = 'mn.judgment' AND pr.src_id = j.id)
             OR (pr.dst_type = 'mn.judgment' AND pr.dst_id = j.id))) AS proposed_relation_count
  FROM mn_judgments j
 WHERE j.node_status = 'active';

-- 7. v_person_reliability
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
       COALESCE(c.total, 0) + COALESCE(a.confirmed, 0) + COALESCE(a.falsified, 0) + COALESCE(f.judged, 0) AS sample_n,
       CASE WHEN COALESCE(c.total, 0) + COALESCE(a.confirmed, 0) + COALESCE(a.falsified, 0) + COALESCE(f.judged, 0) >= 3
            THEN 'ok'::text ELSE 'degraded'::text END AS display_state,
       (SELECT count(*)::int FROM mn_relations pr
         WHERE pr.status = 'proposed'
           AND ((pr.src_type = 'mn.person' AND pr.src_id = p.id)
             OR (pr.dst_type = 'mn.person' AND pr.dst_id = p.id))) AS proposed_relation_count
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

-- 8. v_entity_dossier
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
         ORDER BY r2.meeting_date DESC NULLS LAST, r2.created_at DESC LIMIT 1) AS latest_risk,
       'ok'::text AS display_state,
       (SELECT count(*)::int FROM mn_relations pr
         WHERE pr.status = 'proposed'
           AND pr.dst_type IN ('content.entity', 'ce.entity')
           AND pr.dst_id = e.id
           AND pr.workspace_id = r.workspace_id) AS proposed_relation_count
  FROM mn_relations r
  JOIN content_entities e ON e.id = r.dst_id
 WHERE r.rel = 'about' AND r.status = 'active' AND r.dst_type IN ('content.entity', 'ce.entity')
 GROUP BY e.id, e.entity_type, e.canonical_name, r.workspace_id;
