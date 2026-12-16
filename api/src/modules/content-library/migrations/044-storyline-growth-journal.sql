-- 记录自动发现阶段的来源、线键和首见次序，不存标题、正文或主体名。人工编辑另存。
CREATE TABLE IF NOT EXISTS cl_storyline_growth_events (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  event_id bigint GENERATED ALWAYS AS IDENTITY,
  scope_id uuid,
  meeting_id text NOT NULL,
  position bigint NOT NULL CHECK (position > 0),
  active boolean NOT NULL,
  assignments jsonb NOT NULL CHECK (jsonb_typeof(assignments) = 'array'),
  reason text NOT NULL,
  policy_version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,event_id)
);
CREATE INDEX IF NOT EXISTS cl_storyline_growth_latest
 ON cl_storyline_growth_events(workspace_id,scope_id,meeting_id,event_id DESC);
ALTER TABLE cl_storyline_growth_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_storyline_growth_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON cl_storyline_growth_events;
CREATE POLICY ws_isolation ON cl_storyline_growth_events
 USING (workspace_id::text=current_setting('app.workspace_id',true))
 WITH CHECK (workspace_id::text=current_setting('app.workspace_id',true));
