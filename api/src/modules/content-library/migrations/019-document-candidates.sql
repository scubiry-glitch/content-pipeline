-- Each candidate points to its source asset. Text and clearance are read from assets.
-- Rollback: stop the consumer, then drop the trigger, its function and the candidate table.
CREATE TABLE IF NOT EXISTS content_document_candidates (
  workspace_id uuid NOT NULL,
  asset_id varchar(50) NOT NULL,
  document_sha256 char(64) NOT NULL,
  facts_state text NOT NULL CHECK (facts_state IN ('cited','deferred')),
  PRIMARY KEY (workspace_id,asset_id),
  FOREIGN KEY (workspace_id,asset_id) REFERENCES assets(workspace_id,id) ON DELETE CASCADE
);
ALTER TABLE content_document_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_document_candidates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_document_candidates;
CREATE POLICY ws_isolation ON content_document_candidates
  USING (workspace_id::text = current_setting('app.workspace_id',true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id',true));

-- Withdraw derived public excerpts as soon as the source disappears, changes or becomes restricted.
CREATE OR REPLACE FUNCTION content_revoke_document_citations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.document_sha256 IS NOT DISTINCT FROM OLD.document_sha256
      AND NEW.content IS NOT DISTINCT FROM OLD.content
      AND NEW.confidentiality IS NOT DISTINCT FROM OLD.confidentiality
      AND NEW.is_deleted IS NOT DISTINCT FROM OLD.is_deleted
      AND NEW.is_hidden IS NOT DISTINCT FROM OLD.is_hidden THEN RETURN NULL; END IF;
  END IF;
  DELETE FROM content_facts WHERE asset_id=OLD.id AND context->>'source'='document_l1'
    AND context->>'workspaceId'=OLD.workspace_id::text;
  IF TG_OP='UPDATE' THEN
    IF NEW.document_sha256 IS DISTINCT FROM OLD.document_sha256 OR NEW.content IS DISTINCT FROM OLD.content
       OR NEW.is_deleted IS TRUE OR NEW.is_hidden IS TRUE THEN
      DELETE FROM content_document_candidates WHERE workspace_id=OLD.workspace_id AND asset_id=OLD.id;
    ELSIF NEW.confidentiality IS DISTINCT FROM OLD.confidentiality THEN
      UPDATE content_document_candidates SET facts_state='deferred' WHERE workspace_id=OLD.workspace_id AND asset_id=OLD.id;
    END IF;
    -- A document made visible/public again needs a new delivery; the original receipt stays immutable.
    IF NEW.document_sha256 IS NOT NULL AND NEW.is_deleted IS NOT TRUE AND NEW.is_hidden IS NOT TRUE
       AND (OLD.is_deleted IS TRUE OR OLD.is_hidden IS TRUE OR
         (NEW.confidentiality='public' AND OLD.confidentiality IS DISTINCT FROM 'public' AND EXISTS (
           SELECT 1 FROM content_document_candidates WHERE workspace_id=NEW.workspace_id AND asset_id=NEW.id
         ))) THEN
      INSERT INTO kernel_outbox(workspace_id,type,payload)
        VALUES (NEW.workspace_id,'doc.ingested',jsonb_build_object('workspaceId',NEW.workspace_id,'assetId',NEW.id));
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER revoke_document_citations AFTER UPDATE OF content,document_sha256,confidentiality,is_deleted,is_hidden OR DELETE ON assets
FOR EACH ROW WHEN (OLD.document_sha256 IS NOT NULL) EXECUTE FUNCTION content_revoke_document_citations();
