-- 一笺一画：按单张信笺脱敏意象生成的专属宋式配画缓存（随 source_revision 校验，优先于分类通用配画）
CREATE TABLE IF NOT EXISTS cl_moment_card_art (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  moment_id uuid NOT NULL REFERENCES cl_moments(id) ON DELETE CASCADE,
  source_revision char(64) NOT NULL,
  scene_prompt text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg')),
  image_data bytea NOT NULL CHECK (octet_length(image_data) BETWEEN 1 AND 8388608),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, moment_id)
);

ALTER TABLE cl_moment_card_art ENABLE ROW LEVEL SECURITY;
ALTER TABLE cl_moment_card_art FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON cl_moment_card_art;
CREATE POLICY ws_isolation ON cl_moment_card_art
  USING (workspace_id::text = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id::text = current_setting('app.workspace_id', true));
