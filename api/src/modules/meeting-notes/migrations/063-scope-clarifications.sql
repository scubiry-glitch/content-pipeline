-- Append-only revisions. Roll back by disabling writes and retaining the history.
CREATE TABLE IF NOT EXISTS mn_scope_clarifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 decision_id uuid NOT NULL REFERENCES mn_scope_decisions(id),
 item_kind text NOT NULL CHECK(item_kind IN ('commitment','decision')),
 item_id uuid NOT NULL,
 version integer NOT NULL CHECK(version>0),
 actor uuid NOT NULL, request_key uuid NOT NULL,
 request jsonb NOT NULL, source jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,decision_id,item_kind,item_id,version),
 UNIQUE(workspace_id,actor,request_key)
);
ALTER TABLE mn_scope_clarifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE mn_scope_clarifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON mn_scope_clarifications;
CREATE POLICY ws_isolation ON mn_scope_clarifications
 USING(workspace_id::text=current_setting('app.workspace_id',true))
 WITH CHECK(workspace_id::text=current_setting('app.workspace_id',true));
