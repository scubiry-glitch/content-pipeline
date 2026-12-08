-- Rollback after review: DROP TABLE content_document_facets, content_entity_reviews.
CREATE TABLE IF NOT EXISTS content_document_facets (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  asset_id varchar(50) NOT NULL,
  kind text NOT NULL CHECK (kind IN ('program','city','party')),
  value text NOT NULL CHECK (length(btrim(value)) BETWEEN 1 AND 250),
  PRIMARY KEY (workspace_id,asset_id,kind,value),
  FOREIGN KEY (workspace_id,asset_id) REFERENCES assets(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS content_document_facets_lookup ON content_document_facets(workspace_id,kind,value);
CREATE TABLE IF NOT EXISTS content_entity_reviews (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  entity_id uuid NOT NULL REFERENCES content_entities(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
  observed_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  PRIMARY KEY (workspace_id,entity_id)
);
ALTER TABLE content_document_facets ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_document_facets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_document_facets;
CREATE POLICY ws_isolation ON content_document_facets
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));
ALTER TABLE content_entity_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_entity_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_entity_reviews;
CREATE POLICY ws_isolation ON content_entity_reviews
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));
