-- 045 · ADR-005 修正：v_cross_axis_links 中 tension 为独立的轴（§4.3 轴 × 层矩阵）
--
-- 042 把 mn.tension 归到 meta 轴，contested_by（决策 → 张力）因此显示为 projects → meta。
-- ADR §4.3：tension 轴 = 张力、共识、分歧、crossView；meta 轴 = 决策质量、必要性、情绪曲线（都挂在会议上，
-- 目前不是关系端点）。本迁移只重建视图，列名 / 顺序与 042 完全相同（CREATE OR REPLACE 的要求）。
-- mn_cross_axis_links 兼容层里旧的 meta 同步行会在下次同步时清零（count = 0，不删除），并新增 tension 行。
--
-- 回滚：重新执行 042-l3-views.sql 中 v_cross_axis_links 一段（把 'tension' 两处改回 'meta' 即可）。

DROP VIEW IF EXISTS v_cross_axis_links CASCADE;
CREATE OR REPLACE VIEW v_cross_axis_links AS
WITH typed AS (
  SELECT r.*,
         CASE
           WHEN r.src_type IN ('mn.commitment','mn.person') THEN 'people'
           WHEN r.src_type IN ('mn.decision','mn.assumption','mn.question','mn.risk') THEN 'projects'
           WHEN r.src_type IN ('mn.judgment','mn.mental_model','mn.bias','mn.counterfactual') THEN 'knowledge'
           WHEN r.src_type IN ('mn.tension','mn.consensus','mn.divergence') THEN 'tension'
           WHEN r.src_type IN ('mn.decision_quality','mn.necessity','mn.affect') THEN 'meta'
         END AS src_axis,
         CASE
           WHEN r.dst_type IN ('mn.commitment','mn.person') THEN 'people'
           WHEN r.dst_type IN ('mn.decision','mn.assumption','mn.question','mn.risk') THEN 'projects'
           WHEN r.dst_type IN ('mn.judgment','mn.mental_model','mn.bias','mn.counterfactual') THEN 'knowledge'
           WHEN r.dst_type IN ('mn.tension','mn.consensus','mn.divergence') THEN 'tension'
           WHEN r.dst_type IN ('mn.decision_quality','mn.necessity','mn.affect') THEN 'meta'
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
