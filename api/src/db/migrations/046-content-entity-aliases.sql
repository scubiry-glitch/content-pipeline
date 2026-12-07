-- 046-content-entity-aliases.sql
-- ADR-006 P1.2 · 公共主体的租户私有别名表
-- 公共主体（content_entities）的租户私有别名只写本表，不写回 content_entities.aliases，避免跨租户泄漏。
-- 严格遵守规则 9：workspace_id UUID NOT NULL + ENABLE/FORCE ROW LEVEL SECURITY + ws_isolation policy。

CREATE TABLE IF NOT EXISTS content_entity_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  entity_id UUID NOT NULL REFERENCES content_entities(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT content_entity_aliases_ws_entity_alias_uniq UNIQUE (workspace_id, entity_id, alias)
);

CREATE INDEX IF NOT EXISTS idx_content_entity_aliases_ws_alias
  ON content_entity_aliases (workspace_id, alias);

CREATE INDEX IF NOT EXISTS idx_content_entity_aliases_ws_entity
  ON content_entity_aliases (workspace_id, entity_id);

ALTER TABLE content_entity_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_entity_aliases FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ws_isolation ON content_entity_aliases;
CREATE POLICY ws_isolation ON content_entity_aliases
  USING (
    current_setting('app.workspace_id', true) IS NULL
    OR current_setting('app.workspace_id', true) = ''
    OR workspace_id::text = current_setting('app.workspace_id', true)
  )
  WITH CHECK (
    current_setting('app.workspace_id', true) IS NULL
    OR current_setting('app.workspace_id', true) = ''
    OR workspace_id::text = current_setting('app.workspace_id', true)
  );
