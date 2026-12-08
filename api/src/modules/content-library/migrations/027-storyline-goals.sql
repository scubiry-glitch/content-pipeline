-- A3.4 故事线目标与人工确认表（目标确认后重跑不覆盖，幂等 + FORCE RLS）
CREATE TABLE IF NOT EXISTS content_storyline_goals (
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  line_key TEXT NOT NULL,
  goal TEXT NOT NULL,
  confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual')),
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, line_key)
);

ALTER TABLE content_storyline_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_goals FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'content_storyline_goals'
      AND policyname = 'content_storyline_goals_ws_isolation'
  ) THEN
    CREATE POLICY content_storyline_goals_ws_isolation
      ON content_storyline_goals
      USING (
        current_setting('app.workspace_id', true) IS NOT NULL
        AND current_setting('app.workspace_id', true) <> ''
        AND workspace_id::text = current_setting('app.workspace_id', true)
      )
      WITH CHECK (
        current_setting('app.workspace_id', true) IS NOT NULL
        AND current_setting('app.workspace_id', true) <> ''
        AND workspace_id::text = current_setting('app.workspace_id', true)
      );
  END IF;
END $$;
