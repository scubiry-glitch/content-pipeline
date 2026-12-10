-- 052-meeting-merge-view.sql
-- 会议归并视图（goal: meeting-merge-view）：v_mn_meeting 过滤
--   ① is_hidden 空壳资产（正文为空的手工占位条目）
--   ② same_as 已登记、且自身没有任何轴数据的副本会议（纯文档重复，隐藏零损失）
-- 语义变更说明：047 中 same_as 原为「只用于跨会议计数，不改动、不隐藏原文档」。
-- 本迁移起，视图层开始按 same_as 归并：无轴数据的副本不再出现在会议列表/视图。
-- 有轴数据的副本仍可见（数据等第三级数据归并后自然并入），不改任何表数据。
-- 回滚（手写）：按 037 的 v_mn_meeting 定义重建视图；DROP FUNCTION mn_meeting_has_axis_data;
--   UPDATE assets SET is_hidden=false, hidden_reason=NULL WHERE hidden_reason='empty_body_shell';
--   DELETE FROM mn_meeting_same_as WHERE source='manual' AND detected_at >= '2026-12-10';

-- 判定一场会议（assets.id）是否产生了任何轴数据（开放问题/承诺/决议/关系/张力/假设/共识轨道/判断）。
-- 参数名用 p_meeting_id：PostgreSQL 列名优先于同名参数，避免被解析成各表的 meeting_id 列。
-- STABLE：仅读。INVOKER：跟随调用者权限（RLS 下走调用者可见范围）。
CREATE OR REPLACE FUNCTION mn_meeting_has_axis_data(p_meeting_id VARCHAR(64))
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (SELECT 1 FROM mn_open_questions q WHERE q.first_raised_meeting_id::text = p_meeting_id AND q.node_status = 'active')
      OR EXISTS (SELECT 1 FROM mn_commitments c  WHERE c.meeting_id::text  = p_meeting_id)
      OR EXISTS (SELECT 1 FROM mn_decisions d    WHERE d.meeting_id::text  = p_meeting_id)
      OR EXISTS (SELECT 1 FROM mn_relations r    WHERE r.meeting_id::text  = p_meeting_id)
      OR EXISTS (SELECT 1 FROM mn_tensions t     WHERE t.meeting_id::text  = p_meeting_id)
      OR EXISTS (SELECT 1 FROM mn_assumptions a  WHERE a.meeting_id::text  = p_meeting_id)
      OR EXISTS (SELECT 1 FROM mn_consensus_tracks ct WHERE ct.meeting_id::text = p_meeting_id)
      OR EXISTS (SELECT 1 FROM mn_judgments j    WHERE j.abstracted_from_meeting_id::text = p_meeting_id);
$$;

DROP VIEW IF EXISTS v_mn_meeting CASCADE;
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
 WHERE (a.type IN ('meeting_note', 'meeting_minutes') OR a.metadata ? 'meeting_kind')
   AND COALESCE(a.is_hidden, FALSE) IS NOT TRUE
   AND NOT EXISTS (
         SELECT 1
           FROM mn_meeting_same_as s
          WHERE s.workspace_id = a.workspace_id
            AND s.meeting_id = a.id::text
            AND mn_meeting_has_axis_data(a.id::text) IS NOT TRUE
       );
