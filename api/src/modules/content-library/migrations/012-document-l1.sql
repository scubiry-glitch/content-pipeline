-- Rollback after review: drop assets_document_sha_per_workspace and the three new columns.
-- Older assets keep NULL classifications until they are ingested via a document adapter.
ALTER TABLE assets ADD COLUMN IF NOT EXISTS source_kind text;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS signal_tier text CHECK (signal_tier IN ('low','medium','high'));
ALTER TABLE assets ADD COLUMN IF NOT EXISTS document_sha256 char(64);
CREATE UNIQUE INDEX IF NOT EXISTS assets_document_sha_per_workspace
  ON assets(workspace_id,document_sha256) WHERE document_sha256 IS NOT NULL AND is_deleted IS NOT TRUE;

-- Manual editing of the extracted text invalidates the original byte digest and citations.
CREATE OR REPLACE FUNCTION content_invalidate_document_l1() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.document_sha256 := NULL;
  NEW.signal_tier := NULL;
  NEW.metadata := NEW.metadata - 'documentL1';
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS invalidate_document_l1 ON assets;
CREATE TRIGGER invalidate_document_l1 BEFORE UPDATE OF content ON assets
FOR EACH ROW WHEN (OLD.document_sha256 IS NOT NULL AND OLD.content IS DISTINCT FROM NEW.content)
EXECUTE FUNCTION content_invalidate_document_l1();
-- Rollback the trigger and function before removing the columns above.
