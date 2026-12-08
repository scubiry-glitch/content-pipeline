-- A1.2. Source IDs and rules are private to a single workspace; a pin only references an external node.
CREATE TABLE IF NOT EXISTS content_dashboard_config (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  kind text NOT NULL CHECK (kind IN ('domain','route','override','alias','pin','okr')),
  external_id text NOT NULL,
  data jsonb NOT NULL,
  entry_id uuid,
  subject_id uuid,
  PRIMARY KEY(workspace_id,kind,external_id),
  FOREIGN KEY(workspace_id,entry_id) REFERENCES kernel_registry_entries(workspace_id,id),
  FOREIGN KEY(workspace_id,subject_id) REFERENCES kernel_registry_entries(workspace_id,id)
);
ALTER TABLE content_dashboard_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_dashboard_config FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_dashboard_config;
CREATE POLICY ws_isolation ON content_dashboard_config
  USING (workspace_id::text=current_setting('app.workspace_id',true))
  WITH CHECK (workspace_id::text=current_setting('app.workspace_id',true));
