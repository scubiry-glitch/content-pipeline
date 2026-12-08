-- 每个工作区为每份已处理的归档保存来源、实际资产和微秒精度的更新水位。
-- 回滚（需确认）: DROP TABLE content_archive_imports;
CREATE TABLE IF NOT EXISTS content_archive_imports (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  raw_id uuid NOT NULL,
  file_sha256 char(64) NOT NULL,
  text_sha256 char(64) NOT NULL,
  source_updated_at timestamptz NOT NULL,
  asset_id varchar(50) NOT NULL,
  metadata jsonb NOT NULL,
  PRIMARY KEY (workspace_id, raw_id),
  FOREIGN KEY (workspace_id,asset_id) REFERENCES assets(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS content_archive_text_lookup
  ON content_archive_imports(workspace_id,text_sha256);
ALTER TABLE content_archive_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_archive_imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_archive_imports;
CREATE POLICY ws_isolation ON content_archive_imports
  USING (workspace_id::text = current_setting('app.workspace_id',true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id',true));
