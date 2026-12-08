-- A3.6. One receipt per actual workspace attempt. Rollback: drop content_pipeline_runs.
CREATE TABLE IF NOT EXISTS content_pipeline_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  task text NOT NULL CHECK (task IN ('archive_import','storyline_rebuild','quality_check','self_heal')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','partial','failed')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  counts jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(counts)='object' AND NOT jsonb_path_exists(counts, '$.* ? (@.type() != "number" || @ < 0 || @ != @.floor())')),
  CHECK ((status='running')=(finished_at IS NULL))
);
CREATE INDEX IF NOT EXISTS content_pipeline_runs_history ON content_pipeline_runs(workspace_id,started_at DESC,id DESC);
ALTER TABLE content_pipeline_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_pipeline_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_pipeline_runs;
CREATE POLICY ws_isolation ON content_pipeline_runs
  USING (workspace_id::text=current_setting('app.workspace_id',true))
  WITH CHECK (workspace_id::text=current_setting('app.workspace_id',true));
