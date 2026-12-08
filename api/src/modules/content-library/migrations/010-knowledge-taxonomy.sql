-- Rollback after review: drop content_taxonomy_nodes, trigger protect_foundation on assets,
-- function content_protect_foundation(), assets_ws_id_for_knowledge and column assets.pinned.
ALTER TABLE assets ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS assets_ws_id_for_knowledge ON assets(workspace_id, id);

CREATE TABLE IF NOT EXISTS content_taxonomy_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  kind text NOT NULL CHECK (kind IN ('domain', 'capability', 'concept')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 250),
  aliases text[] NOT NULL DEFAULT '{}',
  parent_id uuid,
  parent_kind text GENERATED ALWAYS AS (CASE kind WHEN 'capability' THEN 'domain' WHEN 'concept' THEN 'capability' END) STORED,
  source_asset_id varchar(50),
  CHECK ((kind = 'domain') = (parent_id IS NULL)),
  UNIQUE (workspace_id, id, kind),
  FOREIGN KEY (workspace_id, parent_id, parent_kind) REFERENCES content_taxonomy_nodes(workspace_id,id,kind),
  FOREIGN KEY (workspace_id, source_asset_id) REFERENCES assets(workspace_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS content_taxonomy_root_name ON content_taxonomy_nodes(workspace_id, lower(name)) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS content_taxonomy_child_name ON content_taxonomy_nodes(workspace_id,parent_id,lower(name)) WHERE parent_id IS NOT NULL;
ALTER TABLE content_taxonomy_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_taxonomy_nodes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_taxonomy_nodes;
CREATE POLICY ws_isolation ON content_taxonomy_nodes
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));

CREATE OR REPLACE FUNCTION content_protect_foundation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.pinned AND (OLD.content, OLD.title) IS DISTINCT FROM (NEW.content, NEW.title) THEN
    RAISE EXCEPTION 'Unpin the pinned foundation document before replacing its text' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS protect_foundation ON assets;
CREATE TRIGGER protect_foundation BEFORE UPDATE OF title, content ON assets
FOR EACH ROW WHEN (OLD.pinned) EXECUTE FUNCTION content_protect_foundation();
