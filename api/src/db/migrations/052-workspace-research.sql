-- Research products. Immutable public source versions can be referenced by several workspaces.
CREATE TABLE IF NOT EXISTS research_source_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  url text NOT NULL, publisher text NOT NULL, published_at timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(), content text NOT NULL, digest text NOT NULL,
  UNIQUE(url,digest)
);
CREATE OR REPLACE FUNCTION research_source_immutable() RETURNS trigger LANGUAGE plpgsql AS $immutable$
BEGIN
  RAISE EXCEPTION 'A correction must create a new public source version';
END $immutable$;
CREATE OR REPLACE TRIGGER research_source_immutable BEFORE UPDATE ON research_source_versions
FOR EACH ROW EXECUTE FUNCTION research_source_immutable();
-- Keys are drawn only from the service-owned list of public search channels.
CREATE TABLE IF NOT EXISTS research_public_batches (
  channel text NOT NULL, window_start timestamptz NOT NULL, claim uuid NOT NULL,
  available_at timestamptz NOT NULL, results jsonb, failed boolean NOT NULL DEFAULT false,
  PRIMARY KEY(channel,window_start)
);
CREATE TABLE IF NOT EXISTS research_products (
  workspace_id uuid NOT NULL REFERENCES workspaces(id), product text NOT NULL CHECK(product IN ('learning','credit-daily')),
  config jsonb NOT NULL, revision integer NOT NULL DEFAULT 1,
  PRIMARY KEY(workspace_id,product)
);
CREATE TABLE IF NOT EXISTS research_evidence (
  workspace_id uuid NOT NULL REFERENCES workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(),
  source_id uuid REFERENCES research_source_versions(id), source_ref text NOT NULL, source_date timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(), digest text NOT NULL, entry jsonb NOT NULL,
  PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,digest)
);
CREATE INDEX IF NOT EXISTS research_evidence_by_date ON research_evidence(workspace_id,source_date DESC);
CREATE TABLE IF NOT EXISTS research_topic_archives (
  workspace_id uuid NOT NULL REFERENCES workspaces(id), issue_date date NOT NULL, digest text NOT NULL,
  archive jsonb NOT NULL, imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,issue_date,digest)
);
CREATE TABLE IF NOT EXISTS research_runs (
  workspace_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), product text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('topics','study','daily')), business_key text NOT NULL,
  issue_date date NOT NULL, version integer NOT NULL CHECK(version>0),
  state text NOT NULL CHECK(state IN ('queued','running','awaiting_card','awaiting_final','ready','failed')),
  step text NOT NULL, input jsonb NOT NULL, result jsonb NOT NULL DEFAULT '{}', decisions jsonb NOT NULL DEFAULT '[]',
  claim uuid, lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, error text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,product,kind,business_key,version),
  FOREIGN KEY(workspace_id,product) REFERENCES research_products(workspace_id,product)
);
CREATE INDEX IF NOT EXISTS research_runs_due ON research_runs(workspace_id,state,lease_until);
CREATE TABLE IF NOT EXISTS research_attempts (
  workspace_id uuid NOT NULL, run_id uuid NOT NULL, claim uuid NOT NULL,
  step text NOT NULL, state text NOT NULL CHECK(state IN ('running','completed','failed','expired')),
  started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, error text,
  PRIMARY KEY(workspace_id,run_id,claim), FOREIGN KEY(workspace_id,run_id) REFERENCES research_runs(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS research_artifacts (
  workspace_id uuid NOT NULL, run_id uuid NOT NULL, name text NOT NULL, mime text NOT NULL,
  digest text NOT NULL, content bytea NOT NULL,
  PRIMARY KEY(workspace_id,run_id,name),
  FOREIGN KEY(workspace_id,run_id) REFERENCES research_runs(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS research_deliveries (
  workspace_id uuid NOT NULL, run_id uuid NOT NULL, account text NOT NULL, destination text NOT NULL,
  state text NOT NULL CHECK(state IN ('sending','delivered','uncertain','rejected')), message_id text,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,run_id,account,destination),
  FOREIGN KEY(workspace_id,run_id) REFERENCES research_runs(workspace_id,id)
);
DO $research$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['research_products','research_evidence','research_topic_archives','research_runs','research_attempts','research_artifacts','research_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname=current_schema() AND tablename=t AND policyname='research_workspace') THEN
      EXECUTE format('CREATE POLICY research_workspace ON %I USING (workspace_id::text = current_setting(''app.workspace_id'',true)) WITH CHECK (workspace_id::text = current_setting(''app.workspace_id'',true))',t);
    END IF;
  END LOOP;
END $research$;
