-- ADR-006 身份统一 · 阶段 2：文档当事人（party 文本）→ kernel registry 实体映射。
-- facets.value 保持纯文本不动；本表是「文本 → registry entity」的关联层。
-- Rollback: DROP TABLE content_party_links;
CREATE TABLE IF NOT EXISTS content_party_links (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  asset_id varchar(50) NOT NULL,
  value text NOT NULL CHECK (length(btrim(value)) BETWEEN 1 AND 250),
  entry_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'candidate' CHECK (state IN ('candidate','confirmed','rejected')),
  matched_by text NOT NULL DEFAULT 'manual', -- exact_name / exact_alias / auto_org / auto_person_new
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, asset_id, value),
  FOREIGN KEY (workspace_id, entry_id) REFERENCES kernel_registry_entries(workspace_id, id)
);
CREATE INDEX IF NOT EXISTS content_party_links_by_entry ON content_party_links(workspace_id, entry_id);
CREATE INDEX IF NOT EXISTS content_party_links_review ON content_party_links(workspace_id, created_at) WHERE state = 'candidate';
DO $policy$
BEGIN
  EXECUTE format('ALTER TABLE content_party_links ENABLE ROW LEVEL SECURITY');
  EXECUTE format('ALTER TABLE content_party_links FORCE ROW LEVEL SECURITY');
  EXECUTE format('DROP POLICY IF EXISTS party_links_owner ON content_party_links');
  EXECUTE format('CREATE POLICY party_links_owner ON content_party_links USING (workspace_id::text=current_setting(''app.workspace_id'',true))
    WITH CHECK (workspace_id::text=current_setting(''app.workspace_id'',true))');
END $policy$;
