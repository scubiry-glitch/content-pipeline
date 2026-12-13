-- A null kind marks an inspected source revision without a usable passage.
CREATE TABLE IF NOT EXISTS cl_moments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  source_type text NOT NULL CHECK (source_type IN ('meeting', 'document')),
  source_id varchar(50) NOT NULL,
  source_revision char(64) NOT NULL,
  kind text CHECK (kind IN ('glimmer', 'letter', 'echo', 'highlight')),
  title text,
  quote text,
  body text,
  turn integer CHECK (turn IS NULL OR (turn > 0 AND source_type = 'meeting')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, source_type, source_id),
  FOREIGN KEY (workspace_id, source_id) REFERENCES assets(workspace_id, id) ON DELETE CASCADE,
  CHECK (
    (kind IS NULL AND title IS NULL AND quote IS NULL AND body IS NULL AND turn IS NULL) OR
    (kind IS NOT NULL AND title IS NOT NULL AND quote IS NOT NULL AND body IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS cl_moments_recent ON cl_moments (workspace_id, created_at DESC, id)
  WHERE kind IS NOT NULL;

CREATE TABLE IF NOT EXISTS cl_moment_art (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  kind text NOT NULL CHECK (kind IN ('glimmer', 'letter', 'echo', 'highlight')),
  mime_type text,
  image_data bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, kind),
  CHECK (
    (image_data IS NULL AND mime_type IS NULL) OR
    (image_data IS NOT NULL AND mime_type IS NOT NULL AND mime_type IN ('image/png','image/jpeg')
      AND octet_length(image_data) BETWEEN 1 AND 8388608)
  )
);

ALTER TABLE cl_moments ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_moments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON cl_moments;
CREATE POLICY ws_isolation ON cl_moments
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));

ALTER TABLE cl_moment_art ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_moment_art FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON cl_moment_art;
CREATE POLICY ws_isolation ON cl_moment_art
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));
