-- 017-storyline-semantic.sql
-- 故事线语义合并：同一 scope 内意思相同、说法不同的开放问题合成一条线。
--   1. content_storylines.merged_into：被合并线吸收的单条线（不删除，成员只增不减）；视图只露出未被吸收的线。
--   2. content_storyline_groupings：LLM 分组结果缓存（按问题集合 hash），会议运行时只读最近一次分组，不调 LLM。
-- 规则 9：workspace_id NOT NULL + ENABLE/FORCE RLS。
-- 回滚（手写）：
--   CREATE OR REPLACE VIEW v_content_storyline_lineage ...（去掉 WHERE s.merged_into IS NULL，见 013）;
--   ALTER TABLE content_storylines DROP COLUMN IF EXISTS merged_into;
--   DROP TABLE IF EXISTS content_storyline_groupings;

ALTER TABLE content_storylines ADD COLUMN IF NOT EXISTS merged_into UUID NULL;
CREATE INDEX IF NOT EXISTS idx_content_storylines_merged_into ON content_storylines (merged_into) WHERE merged_into IS NOT NULL;

CREATE OR REPLACE VIEW v_content_storyline_lineage WITH (security_invoker = true) AS
SELECT s.id,
       s.workspace_id,
       s.scope_id,
       s.label AS topic,
       s.birth_meeting_id,
       s.health_state,
       s.last_active_at,
       COALESCE((SELECT jsonb_agg(m.event ORDER BY m.ordinal)
                   FROM content_storyline_members m
                  WHERE m.storyline_id = s.id AND m.source_kind = 'meeting'), '[]'::jsonb) AS lineage_chain,
       s.mention_count,
       s.created_at,
       s.updated_at
  FROM content_storylines s
 WHERE s.merged_into IS NULL;

CREATE TABLE IF NOT EXISTS content_storyline_groupings (
  id BIGSERIAL PRIMARY KEY,
  workspace_id UUID NOT NULL,
  scope_id UUID NOT NULL,
  input_hash CHAR(64) NOT NULL,
  question_count INTEGER NOT NULL,
  groups JSONB NOT NULL,
  model VARCHAR(80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, scope_id, input_hash)
);
CREATE INDEX IF NOT EXISTS idx_content_storyline_groupings_latest
  ON content_storyline_groupings (workspace_id, scope_id, created_at DESC);

ALTER TABLE content_storyline_groupings ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_groupings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_storyline_groupings;
CREATE POLICY ws_isolation ON content_storyline_groupings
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
