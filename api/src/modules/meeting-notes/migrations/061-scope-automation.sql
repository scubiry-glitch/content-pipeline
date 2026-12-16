-- ADR-008. Preserve the reason for each transition, including explicit unbinds.
CREATE TABLE IF NOT EXISTS mn_scope_tag_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  meeting_id uuid NOT NULL,
  scope_id uuid NOT NULL,
  event text NOT NULL CHECK(event IN ('auto','withdrawn','excluded','manual')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mn_scope_tag_latest ON mn_scope_tag_events(workspace_id,meeting_id,scope_id,id DESC);
ALTER TABLE mn_scope_tag_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mn_scope_tag_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON mn_scope_tag_events;
CREATE POLICY ws_isolation ON mn_scope_tag_events
 USING (workspace_id::text=current_setting('app.workspace_id',true))
 WITH CHECK (workspace_id::text=current_setting('app.workspace_id',true));
