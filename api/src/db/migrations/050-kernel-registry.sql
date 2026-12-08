-- ADR-006 A1.1. Rollback after dependent apps are detached: drop mounts, aliases,
-- merges, entries, then kernel_registry_key(text). UUIDs identify original entries across merges.
CREATE OR REPLACE FUNCTION kernel_registry_key(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT lower(btrim(regexp_replace(normalize($1,NFKC),'[[:space:]]+',' ','g')))
$$;

CREATE TABLE IF NOT EXISTS kernel_registry_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  kind text NOT NULL CHECK (kind IN ('entity','axis','topic')),
  role text NOT NULL DEFAULT '',
  name text NOT NULL CHECK (length(kernel_registry_key(name)) BETWEEN 1 AND 500),
  name_key text GENERATED ALWAYS AS (kernel_registry_key(name)) STORED,
  axis text CHECK (axis IN ('people','projects','knowledge')),
  parent_id uuid REFERENCES kernel_registry_entries(id),
  state text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','confirmed','rejected','merged')),
  merged_into uuid,
  external_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,external_key),
  FOREIGN KEY(workspace_id,merged_into) REFERENCES kernel_registry_entries(workspace_id,id),
  CHECK ((kind='axis')=(axis IS NOT NULL)),
  CHECK (parent_id IS NULL OR kind='axis'),
  CHECK ((state='merged')=(merged_into IS NOT NULL)),
  CHECK (id IS DISTINCT FROM parent_id AND id IS DISTINCT FROM merged_into)
);
CREATE UNIQUE INDEX IF NOT EXISTS kernel_registry_entry_identity ON kernel_registry_entries
  (workspace_id,kind,role,COALESCE(axis,''),COALESCE(parent_id,'00000000-0000-0000-0000-000000000000'::uuid),name_key);
CREATE INDEX IF NOT EXISTS kernel_registry_review_queue ON kernel_registry_entries(workspace_id,created_at,id) WHERE state='candidate';

CREATE TABLE IF NOT EXISTS kernel_registry_aliases (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  entry_id uuid NOT NULL REFERENCES kernel_registry_entries(id),
  alias text NOT NULL CHECK (length(kernel_registry_key(alias)) BETWEEN 1 AND 500),
  alias_key text GENERATED ALWAYS AS (kernel_registry_key(alias)) STORED,
  PRIMARY KEY(workspace_id,entry_id,alias_key)
);
CREATE INDEX IF NOT EXISTS kernel_registry_alias_match ON kernel_registry_aliases(workspace_id,alias_key);
CREATE TABLE IF NOT EXISTS kernel_registry_merges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  source_id uuid NOT NULL,
  target_id uuid NOT NULL,
  previous_state text NOT NULL CHECK (previous_state IN ('candidate','confirmed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  FOREIGN KEY(workspace_id,source_id) REFERENCES kernel_registry_entries(workspace_id,id),
  FOREIGN KEY(workspace_id,target_id) REFERENCES kernel_registry_entries(workspace_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS kernel_registry_active_merge ON kernel_registry_merges(workspace_id,source_id) WHERE undone_at IS NULL;
CREATE TABLE IF NOT EXISTS kernel_registry_mounts (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  topic_id uuid NOT NULL REFERENCES kernel_registry_entries(id),
  node_id uuid NOT NULL REFERENCES kernel_registry_entries(id),
  state text NOT NULL CHECK (state IN ('proposed','active','rejected','retracted')),
  PRIMARY KEY(workspace_id,topic_id,node_id)
);

DO $policy$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kernel_registry_entries','kernel_registry_aliases','kernel_registry_merges','kernel_registry_mounts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS registry_owner ON %I',t);
    EXECUTE format('CREATE POLICY registry_owner ON %I USING (workspace_id::text=current_setting(''app.workspace_id'',true))
      WITH CHECK (workspace_id::text=current_setting(''app.workspace_id'',true))',t);
    IF t<>'kernel_registry_merges' THEN
      EXECUTE format('DROP POLICY IF EXISTS registry_shared_read ON %I',t);
      EXECUTE format('CREATE POLICY registry_shared_read ON %I FOR SELECT USING
        (nullif(current_setting(''app.workspace_id'',true),'''') IS NOT NULL AND workspace_id IN (SELECT id FROM _shared_workspace_ids))',t);
    END IF;
  END LOOP;
END $policy$;
