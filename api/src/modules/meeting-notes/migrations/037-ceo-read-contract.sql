-- Meeting Notes Module · 037 — L3 读取契约（最小版）· ADR-005 §5.5 / G0.1
--
-- CEO 多处查询引用了不存在的列（mn_commitments.scope_id/owner_name/status、
-- mn_judgments.kind/scope_id）和表（mn_meetings、mn_scope_memberships）。
-- 这里提供最小视图，列名对齐 CEO 现有查询，下游只需把表名换成视图名。
-- scope 关系经 mn_scope_members（会议 ↔ scope 多对多）得到 scope_ids uuid[]，
-- 过滤写法：`$n::uuid[] IS NULL OR scope_ids && $n::uuid[]`。
--
-- 幂等：CREATE OR REPLACE。
-- 回滚（手写）：
--   DROP VIEW IF EXISTS v_judgment_reuse;
--   DROP VIEW IF EXISTS v_commitment_ledger;
--   DROP VIEW IF EXISTS v_mn_meeting;
--   DROP FUNCTION IF EXISTS mn_try_timestamptz(text);

-- 宽松时间解析：非法字符串返回 NULL，避免一条脏数据让整个视图查询报错
CREATE OR REPLACE FUNCTION mn_try_timestamptz(s text) RETURNS timestamptz
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF s IS NULL OR btrim(s) = '' THEN
    RETURN NULL;
  END IF;
  RETURN s::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

-- 会议：assets 中的会议类条目；meeting_date = occurred_at → meeting_date → analysis.date → created_at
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
 WHERE a.type IN ('meeting_note', 'meeting_minutes')
    OR a.metadata ? 'meeting_kind';

-- 承诺账本：status 暂时映射自 state（on_track→in_progress，slipped→late，其余原样）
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
       p.canonical_name AS owner_name,
       c.text,
       c.due_at,
       c.state,
       CASE c.state
         WHEN 'on_track' THEN 'in_progress'
         WHEN 'slipped'  THEN 'late'
         ELSE c.state
       END AS status,
       c.progress,
       c.meeting_id AS last_evidence_meeting_id,
       CASE
         WHEN c.due_at IS NOT NULL AND c.due_at < NOW() AND c.state <> 'done'
           THEN EXTRACT(DAY FROM NOW() - c.due_at)::int
       END AS overdue_days,
       c.source,
       c.created_at,
       c.updated_at
  FROM mn_commitments c
  LEFT JOIN mn_people p ON p.id = c.person_id;

-- 判断复用：domain AS kind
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
  FROM mn_judgments j;
