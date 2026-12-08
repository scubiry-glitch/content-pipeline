-- App 2 compatibility for the knowledge-axis taxonomy. Preserve UUIDs, aliases,
-- source asset FKs and the old document link table. The legacy tree remains readable.
-- Rollback after review: restore the old link FK after reconciling new registry IDs;
-- detach the mirror trigger and drop the compatibility view and source mapping.
CREATE TABLE IF NOT EXISTS content_registry_taxonomy_sources (
  workspace_id uuid NOT NULL,
  node_id uuid NOT NULL,
  asset_id varchar(50) NOT NULL,
  PRIMARY KEY(workspace_id,node_id),
  FOREIGN KEY(workspace_id,node_id) REFERENCES kernel_registry_entries(workspace_id,id),
  FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id)
);
ALTER TABLE content_registry_taxonomy_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_registry_taxonomy_sources FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_registry_taxonomy_sources;
CREATE POLICY ws_isolation ON content_registry_taxonomy_sources
  USING (workspace_id::text=current_setting('app.workspace_id',true))
  WITH CHECK (workspace_id::text=current_setting('app.workspace_id',true));

INSERT INTO kernel_registry_entries(id,workspace_id,kind,axis,role,name,parent_id,state)
  SELECT id,workspace_id,'axis','knowledge',kind,name,parent_id,'confirmed' FROM content_taxonomy_nodes
  ON CONFLICT(id) DO NOTHING;
INSERT INTO kernel_registry_aliases(workspace_id,entry_id,alias)
  SELECT n.workspace_id,n.id,a FROM content_taxonomy_nodes n CROSS JOIN LATERAL unnest(n.aliases) a
  ON CONFLICT DO NOTHING;
INSERT INTO content_registry_taxonomy_sources(workspace_id,node_id,asset_id)
  SELECT workspace_id,id,source_asset_id FROM content_taxonomy_nodes WHERE source_asset_id IS NOT NULL
  ON CONFLICT DO NOTHING;

-- Preserve writes from API processes still using the previous schema during rollout.
CREATE OR REPLACE FUNCTION content_mirror_old_taxonomy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO kernel_registry_entries(id,workspace_id,kind,axis,role,name,parent_id,state)
    VALUES (NEW.id,NEW.workspace_id,'axis','knowledge',NEW.kind,NEW.name,NEW.parent_id,'confirmed')
    ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,parent_id=EXCLUDED.parent_id;
  INSERT INTO kernel_registry_aliases(workspace_id,entry_id,alias)
    SELECT NEW.workspace_id,NEW.id,a FROM unnest(NEW.aliases) a ON CONFLICT DO NOTHING;
  IF NEW.source_asset_id IS NOT NULL THEN
    INSERT INTO content_registry_taxonomy_sources(workspace_id,node_id,asset_id)
      VALUES(NEW.workspace_id,NEW.id,NEW.source_asset_id) ON CONFLICT(workspace_id,node_id)
      DO UPDATE SET asset_id=EXCLUDED.asset_id;
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER mirror_old_taxonomy AFTER INSERT OR UPDATE ON content_taxonomy_nodes
  FOR EACH ROW EXECUTE FUNCTION content_mirror_old_taxonomy();

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='content_document_capabilities'::regclass
    AND conname='content_document_capabilities_node_fk' AND confrelid='content_taxonomy_nodes'::regclass) THEN
    ALTER TABLE content_document_capabilities DROP CONSTRAINT content_document_capabilities_node_fk;
    ALTER TABLE content_document_capabilities ADD CONSTRAINT content_document_capabilities_node_fk
      FOREIGN KEY(workspace_id,node_id) REFERENCES kernel_registry_entries(workspace_id,id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE OR REPLACE VIEW v_content_registry_taxonomy WITH (security_invoker=true) AS
  SELECT e.id,e.workspace_id,e.role AS kind,e.name,
    ARRAY(SELECT a.alias FROM kernel_registry_aliases a WHERE a.workspace_id=e.workspace_id AND a.entry_id=e.id ORDER BY a.alias) AS aliases,
    e.parent_id,CASE e.role WHEN 'capability' THEN 'domain' WHEN 'concept' THEN 'capability' END AS parent_kind,
    s.asset_id AS source_asset_id
  FROM kernel_registry_entries e LEFT JOIN content_registry_taxonomy_sources s ON (s.workspace_id,s.node_id)=(e.workspace_id,e.id)
  WHERE e.kind='axis' AND e.axis='knowledge' AND e.role IN ('domain','capability','concept') AND e.state='confirmed';
