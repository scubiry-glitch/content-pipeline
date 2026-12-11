CREATE TABLE IF NOT EXISTS mn_workspace_push_settings (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id),
  enabled boolean NOT NULL DEFAULT false,
  webhook_url text NOT NULL,
  public_base_url text NOT NULL,
  label text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  activated_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by text NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mn_workspace_push_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  meeting_id text NOT NULL,
  run_id uuid NOT NULL,
  dedupe_key text NOT NULL,
  purpose text NOT NULL CHECK(purpose IN ('automatic','test')),
  config_revision integer NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','sent','failed','blocked','uncertain','cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  claim_token uuid,
  error_code text,
  egress_audit_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE(workspace_id,dedupe_key)
);
CREATE INDEX IF NOT EXISTS mn_workspace_push_pending ON mn_workspace_push_deliveries(workspace_id,created_at) WHERE state='pending';
DO $$ DECLARE tab text; BEGIN
  FOREACH tab IN ARRAY ARRAY['mn_workspace_push_settings','mn_workspace_push_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('DROP POLICY IF EXISTS ws_isolation ON %I',tab);
    EXECUTE format('CREATE POLICY ws_isolation ON %I USING(workspace_id::text=current_setting(''app.workspace_id'',true)) WITH CHECK(workspace_id::text=current_setting(''app.workspace_id'',true))',tab);
  END LOOP;
END $$;
