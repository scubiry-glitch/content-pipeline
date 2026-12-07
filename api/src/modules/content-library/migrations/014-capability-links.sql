-- 014-capability-links.sql
-- ADR-006 P4.5 · 文档 ↔ 能力/概念 归属（能力 × 项目矩阵的行维度）
-- 规则 9：workspace_id NOT NULL + ENABLE/FORCE RLS；策略与 010/011 同为严格按 app.workspace_id 过滤。
-- 回滚（手写）：DROP TABLE IF EXISTS content_document_capabilities;

CREATE TABLE IF NOT EXISTS content_document_capabilities (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  asset_id varchar(50) NOT NULL,
  node_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, asset_id, node_id),
  FOREIGN KEY (workspace_id, asset_id) REFERENCES assets(workspace_id, id) ON DELETE CASCADE
);
DO $$ BEGIN
  ALTER TABLE content_document_capabilities
    ADD CONSTRAINT content_document_capabilities_node_fk
    FOREIGN KEY (node_id) REFERENCES content_taxonomy_nodes(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS content_document_capabilities_node ON content_document_capabilities(workspace_id, node_id);

ALTER TABLE content_document_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_document_capabilities FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_document_capabilities;
CREATE POLICY ws_isolation ON content_document_capabilities
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));
