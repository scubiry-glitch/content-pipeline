-- Rollback: disable review writes and retain receipts for replay/audit.
CREATE TABLE IF NOT EXISTS mn_scope_decisions (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 id uuid NOT NULL UNIQUE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 meeting_id uuid NOT NULL, actor uuid NOT NULL, request_key uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('project','client')),
 action text NOT NULL CHECK(action IN ('accept','reject','replace','assign','defer','resume')),
 request jsonb NOT NULL, before_bindings jsonb NOT NULL, evidence jsonb NOT NULL,
 fingerprint text NOT NULL, response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,actor,request_key)
);
CREATE INDEX IF NOT EXISTS mn_scope_decisions_recent ON mn_scope_decisions(workspace_id,meeting_id,kind,seq DESC);
ALTER TABLE mn_scope_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mn_scope_decisions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON mn_scope_decisions;
CREATE POLICY ws_isolation ON mn_scope_decisions
 USING(workspace_id::text=current_setting('app.workspace_id',true))
 WITH CHECK(workspace_id::text=current_setting('app.workspace_id',true));
