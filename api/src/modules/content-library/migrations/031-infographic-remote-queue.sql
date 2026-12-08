-- A4.6-remote: Remote worker (laptop-worker) Bella Seedream infographic job queue.
-- Rollback: DROP TABLE IF EXISTS content_infographic_jobs;
CREATE TABLE IF NOT EXISTS content_infographic_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  line_key text NOT NULL,
  actor_id text NOT NULL,
  input_hash char(64) NOT NULL,
  revision text NOT NULL,
  destination text NOT NULL,
  system_prompt text NOT NULL,
  user_prompt text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  target_worker text,
  claimed_by text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS content_infographic_jobs_claim_idx
  ON content_infographic_jobs (workspace_id, status, created_at)
  WHERE status IN ('queued', 'running');

CREATE UNIQUE INDEX IF NOT EXISTS content_infographic_jobs_active_hash_idx
  ON content_infographic_jobs (workspace_id, input_hash)
  WHERE status IN ('queued', 'running');

ALTER TABLE content_infographic_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_infographic_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_infographic_jobs;
CREATE POLICY ws_isolation ON content_infographic_jobs
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));
