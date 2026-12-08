-- A2.1. A legacy line can acquire its first topic later. Its meeting-facing view stays intact.
ALTER TABLE content_storylines
  ADD COLUMN IF NOT EXISTS topic_id uuid REFERENCES kernel_registry_entries(id),
  ADD COLUMN IF NOT EXISTS topic_assignment text NOT NULL DEFAULT 'rule'
    CHECK (topic_assignment IN ('rule','manual'));
CREATE INDEX IF NOT EXISTS content_storylines_by_topic ON content_storylines(workspace_id,topic_id) WHERE topic_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS content_storylines_owner_id ON content_storylines(workspace_id,id);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='content_storyline_members'::regclass AND conname='content_storyline_member_kinds') THEN
    ALTER TABLE content_storyline_members
      DROP CONSTRAINT content_storyline_members_source_kind_check,
      ADD CONSTRAINT content_storyline_member_kinds CHECK (source_kind IN ('meeting','meeting_question','document','discussion'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='content_storyline_members'::regclass AND conname='content_storyline_member_owner_fk') THEN
    ALTER TABLE content_storyline_members ADD CONSTRAINT content_storyline_member_owner_fk
      FOREIGN KEY(workspace_id,storyline_id) REFERENCES content_storylines(workspace_id,id) ON DELETE CASCADE;
  END IF;
END $$;

-- Keep the original UUID through registry merges, so undo restores the former association.
CREATE OR REPLACE FUNCTION content_check_storyline_topic() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.topic_id IS NOT NULL THEN
    PERFORM 1 FROM kernel_registry_entries n WHERE n.id=NEW.topic_id AND n.kind='topic' AND n.state='confirmed'
      AND (n.workspace_id=NEW.workspace_id OR n.workspace_id IN (SELECT id FROM _shared_workspace_ids)) FOR SHARE OF n;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Storyline requires a visible confirmed topic' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER verify_storyline_topic BEFORE INSERT OR UPDATE OF topic_id,workspace_id ON content_storylines
  FOR EACH ROW EXECUTE FUNCTION content_check_storyline_topic();
