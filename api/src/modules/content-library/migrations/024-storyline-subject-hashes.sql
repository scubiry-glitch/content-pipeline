-- A2.2. A NULL scope is the whole workspace. Storyline storage reserves the zero UUID for it.
-- Rollback: DROP TABLE content_storyline_subject_hashes; existing lines and members are independent.
CREATE TABLE IF NOT EXISTS content_storyline_subject_hashes (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  scope_id uuid CHECK (scope_id <> '00000000-0000-0000-0000-000000000000'::uuid),
  subject_id uuid NOT NULL,
  input_hash text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE NULLS NOT DISTINCT (workspace_id, scope_id, subject_id),
  FOREIGN KEY (workspace_id, subject_id) REFERENCES kernel_registry_entries(workspace_id, id)
);

ALTER TABLE content_storyline_subject_hashes ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_subject_hashes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_storyline_subject_hashes;
CREATE POLICY ws_isolation ON content_storyline_subject_hashes
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));
