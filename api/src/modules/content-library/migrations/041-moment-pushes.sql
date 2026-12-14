-- 每日信笺飞书推送账本：幂等防重（同一工作区+目的地每天最多 1 张，已成功推送的信笺不重复推送）
CREATE TABLE IF NOT EXISTS cl_moment_pushes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  moment_id uuid NOT NULL REFERENCES cl_moments(id) ON DELETE CASCADE,
  destination text NOT NULL,
  push_day date NOT NULL,
  state text NOT NULL CHECK (state IN ('sending', 'sent', 'failed')),
  message_id text,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, destination, push_day)
);

CREATE UNIQUE INDEX IF NOT EXISTS cl_moment_pushes_unique_moment
  ON cl_moment_pushes (workspace_id, destination, moment_id)
  WHERE state IN ('sending', 'sent');

CREATE INDEX IF NOT EXISTS cl_moment_pushes_ws_dest_day
  ON cl_moment_pushes (workspace_id, destination, push_day DESC);

ALTER TABLE cl_moment_pushes ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_moment_pushes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON cl_moment_pushes;
CREATE POLICY ws_isolation ON cl_moment_pushes
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));
