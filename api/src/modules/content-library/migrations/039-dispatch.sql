-- No material, prompts or credentials in the scheduler.
CREATE TABLE IF NOT EXISTS dispatch_workers (
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 worker text NOT NULL CHECK (worker IN ('volcano-beijing','laptop-worker')),
 instance uuid NOT NULL,
 features text[] NOT NULL,
 capacity int NOT NULL CHECK (capacity>0),
 free int NOT NULL CHECK (free BETWEEN 0 AND capacity),
 heartbeat timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,worker)
);
CREATE TABLE IF NOT EXISTS dispatch_tasks (
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 task text NOT NULL CHECK (task IN ('review','enrich','document','excerpt','writing','art')),
 owner uuid,
 worker text,
 expires timestamptz,
 requested timestamptz,
 started timestamptz,
 completed timestamptz,
 outcome text,
 PRIMARY KEY(workspace_id,task)
);
ALTER TABLE dispatch_workers ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatch_workers FORCE ROW LEVEL SECURITY;
ALTER TABLE dispatch_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatch_tasks FORCE ROW LEVEL SECURITY;
DO $$
DECLARE t text;
BEGIN
 FOR t IN SELECT unnest(ARRAY['dispatch_workers','dispatch_tasks']) LOOP
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname=current_schema() AND tablename=t AND policyname='ws_isolation') THEN
   EXECUTE format('CREATE POLICY ws_isolation ON %I USING (workspace_id::text=current_setting(''app.workspace_id'',true)) WITH CHECK (workspace_id::text=current_setting(''app.workspace_id'',true))',t);
  END IF;
 END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS dispatch_enrichment (
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 raw_id uuid NOT NULL,
 revision text NOT NULL,
 requested timestamptz NOT NULL DEFAULT now(),
 attempt int NOT NULL DEFAULT 0,
 due timestamptz NOT NULL DEFAULT now(),
 completed timestamptz,
 PRIMARY KEY(workspace_id,raw_id)
);
ALTER TABLE dispatch_enrichment ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatch_enrichment FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname=current_schema() AND tablename='dispatch_enrichment' AND policyname='ws_isolation') THEN
  CREATE POLICY ws_isolation ON dispatch_enrichment USING(workspace_id::text=current_setting('app.workspace_id',true))
   WITH CHECK(workspace_id::text=current_setting('app.workspace_id',true));
 END IF;
END $$;
