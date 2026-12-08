-- A3.3. Rollback: drop the trigger and its function, then drop domain_id.
ALTER TABLE kernel_registry_entries ADD COLUMN IF NOT EXISTS domain_id uuid;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='kernel_registry_entries'::regclass AND conname='registry_subject_domain_fk') THEN
    ALTER TABLE kernel_registry_entries ADD CONSTRAINT registry_subject_domain_fk
      FOREIGN KEY(workspace_id,domain_id) REFERENCES kernel_registry_entries(workspace_id,id),
      ADD CONSTRAINT registry_domain_owner CHECK (domain_id IS NULL OR (kind='entity' AND role='subject'));
  END IF;
END $$;
CREATE OR REPLACE FUNCTION kernel_check_subject_domain() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.domain_id IS NOT NULL THEN
    PERFORM 1 FROM kernel_registry_entries WHERE workspace_id=NEW.workspace_id AND id=NEW.domain_id
      AND kind='axis' AND axis='knowledge' AND role='domain' AND state='confirmed' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Expected a confirmed workspace domain' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER verify_registry_subject_domain BEFORE INSERT OR UPDATE OF domain_id,workspace_id
  ON kernel_registry_entries FOR EACH ROW EXECUTE FUNCTION kernel_check_subject_domain();
