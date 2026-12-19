-- Per-user navigation is independent of shared index decisions and membership.
CREATE TABLE IF NOT EXISTS content_storyline_tabs (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), scope_id uuid, actor text NOT NULL,
 prefs jsonb NOT NULL, revision integer NOT NULL,
 UNIQUE NULLS NOT DISTINCT(workspace_id,scope_id,actor)
);
CREATE TABLE IF NOT EXISTS content_storyline_index_choices (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), scope_id uuid, line_key text NOT NULL,
 indexed boolean NOT NULL, actor text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE NULLS NOT DISTINCT(workspace_id,scope_id,line_key)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['content_storyline_tabs','content_storyline_index_choices'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
   EXECUTE format('DROP POLICY IF EXISTS ws_isolation ON %I',t);
   EXECUTE format('CREATE POLICY ws_isolation ON %I USING(workspace_id::text=current_setting(''app.workspace_id'',true))
    WITH CHECK(workspace_id::text=current_setting(''app.workspace_id'',true))',t);
 END LOOP;
END $$;
