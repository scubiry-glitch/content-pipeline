-- Only workers with a separately provisioned wrapping key can open the sealed account.
CREATE TABLE IF NOT EXISTS kernel_bella_accounts (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  account_id text NOT NULL CHECK (account_id ~ '^[0-9a-f]{64}$'),
  sealed bytea NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  enabled boolean NOT NULL DEFAULT false,
  cooldown_until timestamptz,
  PRIMARY KEY (workspace_id, account_id)
);
ALTER TABLE kernel_bella_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE kernel_bella_accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON kernel_bella_accounts FROM PUBLIC;
DO $policy$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = 'kernel_bella_accounts'::regclass AND polname = 'bella_workspace') THEN
    CREATE POLICY bella_workspace ON kernel_bella_accounts
      USING (workspace_id::text = current_setting('app.workspace_id',true))
      WITH CHECK (workspace_id::text = current_setting('app.workspace_id',true));
  END IF;
END
$policy$;
