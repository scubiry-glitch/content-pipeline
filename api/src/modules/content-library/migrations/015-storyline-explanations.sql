-- 015-storyline-explanations.sql
-- ADR-006 P5.2 · 因果 B：LLM 机制解释缓存。按 (工作区, 故事线, memberHash) 缓存，成员不变则 0 次 LLM 调用。
-- 规则 9：workspace_id NOT NULL + ENABLE/FORCE RLS（与 013 同一写法）。
-- 回滚（手写）：DROP TABLE IF EXISTS content_storyline_explanations;

CREATE TABLE IF NOT EXISTS content_storyline_explanations (
  workspace_id UUID NOT NULL,
  storyline_id UUID NOT NULL REFERENCES content_storylines(id) ON DELETE CASCADE,
  member_hash CHAR(64) NOT NULL,
  model TEXT,
  explanations JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, storyline_id, member_hash)
);
CREATE INDEX IF NOT EXISTS idx_content_storyline_explanations_line
  ON content_storyline_explanations (workspace_id, storyline_id, created_at DESC);

ALTER TABLE content_storyline_explanations ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_explanations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_storyline_explanations;
CREATE POLICY ws_isolation ON content_storyline_explanations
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
