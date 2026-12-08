-- A4.1. A reserved call remains counted on provider failure. UTC days are independent.
CREATE TABLE IF NOT EXISTS content_model_job_daily (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  job text NOT NULL,
  day date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC')::date),
  calls integer NOT NULL DEFAULT 0 CHECK(calls>=0),
  denied integer NOT NULL DEFAULT 0 CHECK(denied>=0),
  PRIMARY KEY(workspace_id,job,day)
);
CREATE TABLE IF NOT EXISTS content_model_job_cache (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  job text NOT NULL,
  input_hash char(64) NOT NULL,
  output text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,job,input_hash)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['content_model_job_daily','content_model_job_cache'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS ws_isolation ON %I',t);
    EXECUTE format('CREATE POLICY ws_isolation ON %I USING (workspace_id::text=current_setting(''app.workspace_id'',true))
      WITH CHECK (workspace_id::text=current_setting(''app.workspace_id'',true))',t);
  END LOOP;
END $$;
