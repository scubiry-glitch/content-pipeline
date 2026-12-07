-- 013-storylines.sql
-- ADR-006 P4.4 · App 2 故事线（接替 mn_topic_lineage 的写入职责）
-- - 每条故事线归属唯一工作区（规则 9：workspace_id NOT NULL + ENABLE/FORCE RLS + ws_isolation）。
-- - 历史行保留原 UUID 作为 content_storylines.id；mn_topic_lineage 保留到观察期结束，不再写入。
-- - 成员表逐事件保存原始 JSON（event），视图按 ordinal 还原旧 lineage_chain，保证逐行对账。
-- 幂等：IF NOT EXISTS / CREATE OR REPLACE。
-- 回滚（手写）：
--   DROP VIEW IF EXISTS v_content_storyline_lineage;
--   DROP TABLE IF EXISTS content_storyline_members;
--   DROP TABLE IF EXISTS content_storylines;

CREATE TABLE IF NOT EXISTS content_storylines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  scope_id UUID,
  topic_key VARCHAR(200) NOT NULL,
  label VARCHAR(200) NOT NULL,
  label_source VARCHAR(16) NOT NULL DEFAULT 'auto' CHECK (label_source IN ('auto', 'manual')),
  birth_meeting_id UUID,
  health_state VARCHAR(16) NOT NULL DEFAULT 'alive',
  last_active_at TIMESTAMPTZ,
  mention_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_content_storylines_ws_scope_key
  ON content_storylines (workspace_id, COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid), topic_key);
CREATE INDEX IF NOT EXISTS idx_content_storylines_health
  ON content_storylines (workspace_id, health_state, last_active_at DESC);

CREATE TABLE IF NOT EXISTS content_storyline_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  storyline_id UUID NOT NULL REFERENCES content_storylines(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  source_kind VARCHAR(16) NOT NULL DEFAULT 'meeting' CHECK (source_kind IN ('meeting', 'document')),
  source_id TEXT NOT NULL,
  role VARCHAR(32) NOT NULL,
  decision_id TEXT,
  at TEXT,
  event JSONB NOT NULL,
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_content_storyline_members_key
  ON content_storyline_members (storyline_id, source_kind, source_id, role, COALESCE(decision_id, ''));
CREATE INDEX IF NOT EXISTS idx_content_storyline_members_ws_source
  ON content_storyline_members (workspace_id, source_kind, source_id);

ALTER TABLE content_storylines ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storylines FORCE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_members FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ws_isolation ON content_storylines;
CREATE POLICY ws_isolation ON content_storylines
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

DROP POLICY IF EXISTS ws_isolation ON content_storyline_members;
CREATE POLICY ws_isolation ON content_storyline_members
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

-- 公开读契约：与 mn_topic_lineage 同形（多一列 workspace_id），App 1 / CEO 只读这里。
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
  FROM content_storylines s;
