-- A3.3. A projected line can be moved before it has a content_storylines row.
-- Rollback: DROP TABLE content_storyline_subject_assignments; DROP FUNCTION content_check_graph_subject();
CREATE TABLE IF NOT EXISTS content_storyline_subject_assignments (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  scope_id uuid,
  line_key text NOT NULL CHECK(length(line_key) BETWEEN 1 AND 200),
  subject_id uuid NOT NULL,
  UNIQUE NULLS NOT DISTINCT(workspace_id,scope_id,line_key),
  FOREIGN KEY(workspace_id,subject_id) REFERENCES kernel_registry_entries(workspace_id,id)
);
ALTER TABLE content_storyline_subject_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_subject_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_storyline_subject_assignments;
CREATE POLICY ws_isolation ON content_storyline_subject_assignments
  USING (workspace_id::text=current_setting('app.workspace_id',true))
  WITH CHECK (workspace_id::text=current_setting('app.workspace_id',true));

CREATE OR REPLACE FUNCTION content_check_graph_subject() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.scope_id IS NOT NULL THEN
    PERFORM 1 FROM mn_scopes WHERE workspace_id=NEW.workspace_id AND id=NEW.scope_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Expected a workspace scope' USING ERRCODE='23514'; END IF;
  END IF;
  PERFORM 1 FROM kernel_registry_entries WHERE workspace_id=NEW.workspace_id AND id=NEW.subject_id
    AND kind='entity' AND role='subject' AND state='confirmed' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected a confirmed workspace subject' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER verify_graph_line_subject BEFORE INSERT OR UPDATE ON content_storyline_subject_assignments
  FOR EACH ROW EXECUTE FUNCTION content_check_graph_subject();
