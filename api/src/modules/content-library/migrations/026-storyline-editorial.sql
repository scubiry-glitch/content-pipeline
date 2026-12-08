-- A3.4. Both tables are overlays on the stable projected key, including before the first rebuild.
-- Rollback: drop both tables, then drop content_check_storyline_edit_scope().
CREATE TABLE IF NOT EXISTS content_storyline_confirmed_goals (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  scope_id uuid REFERENCES mn_scopes(id) ON DELETE CASCADE,
  line_key text NOT NULL CHECK(length(line_key) BETWEEN 1 AND 200),
  goal text NOT NULL CHECK(length(btrim(goal)) BETWEEN 1 AND 2000),
  revision integer NOT NULL CHECK(revision>0), confirmed_by text NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT(workspace_id,scope_id,line_key)
);
CREATE TABLE IF NOT EXISTS content_storyline_member_decisions (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  scope_id uuid REFERENCES mn_scopes(id) ON DELETE CASCADE,
  line_key text NOT NULL CHECK(length(line_key) BETWEEN 1 AND 200),
  source_kind text NOT NULL CHECK(source_kind IN ('document','meeting_question','discussion')),
  source_id text NOT NULL CHECK(length(source_id)>0), included boolean NOT NULL,
  UNIQUE NULLS NOT DISTINCT(workspace_id,scope_id,line_key,source_kind,source_id)
);
CREATE OR REPLACE FUNCTION content_check_storyline_edit_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.scope_id IS NOT NULL THEN
    PERFORM 1 FROM mn_scopes WHERE workspace_id=NEW.workspace_id AND id=NEW.scope_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid storyline scope' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['content_storyline_confirmed_goals','content_storyline_member_decisions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS ws_isolation ON %I',t);
    EXECUTE format('CREATE POLICY ws_isolation ON %I USING(workspace_id::text=current_setting(''app.workspace_id'',true))
      WITH CHECK(workspace_id::text=current_setting(''app.workspace_id'',true))',t);
    EXECUTE format('CREATE OR REPLACE TRIGGER verify_edit_scope BEFORE INSERT OR UPDATE ON %I
      FOR EACH ROW EXECUTE FUNCTION content_check_storyline_edit_scope()',t);
  END LOOP;
END $$;
