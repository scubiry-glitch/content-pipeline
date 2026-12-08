CREATE TABLE IF NOT EXISTS ceo_planning_items (
  workspace_id UUID NOT NULL REFERENCES workspaces(id),
  week_start DATE NOT NULL,
  source_key TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('planned', 'delegated', 'done')),
  owner TEXT,
  review_on DATE,
  next_step TEXT,
  basis_version TEXT NOT NULL,
  confidentiality TEXT NOT NULL CHECK (confidentiality IN ('public','internal','secret')),
  scope_id UUID,
  revision UUID NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (workspace_id, source_key, week_start),
  CHECK (state <> 'delegated' OR (NULLIF(trim(owner), '') IS NOT NULL AND review_on IS NOT NULL))
);
ALTER TABLE ceo_planning_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE ceo_planning_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON ceo_planning_items;
CREATE POLICY ws_isolation ON ceo_planning_items
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
