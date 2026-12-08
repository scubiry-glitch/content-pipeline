-- A1.3. Rollback: drop content_question_topics, then content_check_question_topic().
CREATE TABLE IF NOT EXISTS content_question_topics (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  scope_id uuid NOT NULL REFERENCES mn_scopes(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES mn_open_questions(id) ON DELETE CASCADE,
  topic_id uuid NOT NULL REFERENCES kernel_registry_entries(id),
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','confirmed','rejected')),
  origin text NOT NULL CHECK (origin IN ('rule','model')),
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,scope_id,question_id,topic_id),
  CHECK ((state='proposed' AND decided_by IS NULL AND decided_at IS NULL)
      OR (state<>'proposed' AND length(btrim(decided_by))>0 AND decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS content_question_topics_review ON content_question_topics(workspace_id,scope_id,topic_id) WHERE state='proposed';
ALTER TABLE content_question_topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_question_topics FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_question_topics;
CREATE POLICY ws_isolation ON content_question_topics
  USING (workspace_id::text=current_setting('app.workspace_id',true))
  WITH CHECK (workspace_id::text=current_setting('app.workspace_id',true));

CREATE OR REPLACE FUNCTION content_check_question_topic() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM mn_scopes WHERE id=NEW.scope_id AND workspace_id=NEW.workspace_id)
    OR NOT EXISTS (SELECT 1 FROM v_question_ledger WHERE id=NEW.question_id
         AND workspace_id=NEW.workspace_id AND NEW.scope_id=ANY(scope_ids)) THEN
    RAISE EXCEPTION 'Question outside workspace scope' USING ERRCODE='23514';
  END IF;
  -- Shared entries are read-only for tenant roles. The FK protects the original UUID.
  IF NOT EXISTS (WITH RECURSIVE topics(id,state,merged_into) AS (
    SELECT id,state,merged_into FROM kernel_registry_entries WHERE id=NEW.topic_id AND kind='topic'
      AND (workspace_id=NEW.workspace_id OR workspace_id IN (SELECT id FROM _shared_workspace_ids))
    UNION SELECT n.id,n.state,n.merged_into FROM topics t JOIN kernel_registry_entries n ON n.id=t.merged_into
      WHERE t.state='merged' AND n.kind='topic' AND (n.workspace_id=NEW.workspace_id OR n.workspace_id IN (SELECT id FROM _shared_workspace_ids))
  ) SELECT 1 FROM topics WHERE state='confirmed' OR (NEW.state<>'confirmed' AND state='candidate')) THEN
    RAISE EXCEPTION 'Expected a visible topic' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER verify_question_topic BEFORE INSERT OR UPDATE ON content_question_topics
  FOR EACH ROW EXECUTE FUNCTION content_check_question_topic();
