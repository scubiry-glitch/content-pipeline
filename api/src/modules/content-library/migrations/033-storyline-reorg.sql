-- ADR-006 阶段 2a：故事线重整。故事线是读时投影；这里只存「上次重整时的成员快照」与「两次之间的变更日志」。
-- 重整从不改线、不改人工成员决定（content_storyline_member_decisions）。
-- Rollback: DROP TABLE IF EXISTS content_storyline_reorg_events, content_storyline_membership;
--           并把 content_pipeline_runs_task_check 改回不含 'storyline_reorg' 的四项（先删掉该 task 的记录）。
CREATE TABLE IF NOT EXISTS content_storyline_membership (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  line_key text NOT NULL,
  line_label text NOT NULL,
  member_kind text NOT NULL CHECK (member_kind IN ('meeting_question','document','discussion')),
  member_id text NOT NULL,
  reason text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, line_key, member_kind, member_id)
);
ALTER TABLE content_storyline_membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_membership FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_storyline_membership;
CREATE POLICY ws_isolation ON content_storyline_membership
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));

CREATE TABLE IF NOT EXISTS content_storyline_reorg_events (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  run_at timestamptz NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('cron','manual','cli')),
  event text NOT NULL CHECK (event IN ('line_added','line_removed','member_joined','member_left','member_moved')),
  line_key text NOT NULL,
  line_label text NOT NULL,
  member_kind text CHECK (member_kind IN ('meeting_question','document','discussion')),
  member_id text,
  from_line_key text,
  from_line_label text,
  reason text NOT NULL,
  CHECK ((event LIKE 'member_%') = (member_kind IS NOT NULL AND member_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS content_storyline_reorg_events_history
  ON content_storyline_reorg_events (workspace_id, run_at DESC, id);
CREATE INDEX IF NOT EXISTS content_storyline_reorg_events_line
  ON content_storyline_reorg_events (workspace_id, line_key, run_at DESC);
ALTER TABLE content_storyline_reorg_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_reorg_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_storyline_reorg_events;
CREATE POLICY ws_isolation ON content_storyline_reorg_events
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));

-- 运行回执：028 的 content_pipeline_runs 若已存在，放行新任务 storyline_reorg（028 不在启动清单里，表可能不存在）。
DO $runs$
BEGIN
  IF to_regclass('content_pipeline_runs') IS NOT NULL THEN
    ALTER TABLE content_pipeline_runs DROP CONSTRAINT IF EXISTS content_pipeline_runs_task_check;
    ALTER TABLE content_pipeline_runs ADD CONSTRAINT content_pipeline_runs_task_check
      CHECK (task IN ('archive_import','storyline_rebuild','quality_check','self_heal','storyline_reorg'));
  END IF;
END $runs$;
