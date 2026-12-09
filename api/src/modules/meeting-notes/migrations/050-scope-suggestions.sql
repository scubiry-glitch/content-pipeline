-- 050 · 分组建议（ADR-006 阶段 2b）：给还没挂项目 / 相关方的会议推荐前三个分组，附理由。
-- 只建议，人采纳后才写 mn_scope_members；驳回、采纳过的 (会议, 分组) 不再重复推荐。规则 9：workspace_id NOT NULL + RLS。
-- Rollback: DROP TABLE IF EXISTS mn_scope_suggestions;
CREATE TABLE IF NOT EXISTS mn_scope_suggestions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id),
  meeting_id  UUID NOT NULL,
  scope_id    UUID NOT NULL REFERENCES mn_scopes(id) ON DELETE CASCADE,
  scope_kind  VARCHAR(16) NOT NULL CHECK (scope_kind IN ('project', 'client')),
  rank        SMALLINT NOT NULL CHECK (rank BETWEEN 1 AND 3),
  score       DOUBLE PRECISION NOT NULL,
  lead        DOUBLE PRECISION,                    -- 仅第一名：第一名分数 / 第二名分数
  reasons     JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{signal: mention|people|storyline, text, weight}]
  state       VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'rejected')),
  source      VARCHAR(16) NOT NULL CHECK (source IN ('nightly', 'meeting', 'manual')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at  TIMESTAMPTZ,
  decided_by  UUID,
  UNIQUE (workspace_id, meeting_id, scope_id),
  CHECK ((state = 'pending') = (decided_at IS NULL))
);
CREATE INDEX IF NOT EXISTS mn_scope_suggestions_review
  ON mn_scope_suggestions (workspace_id, scope_kind, meeting_id) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS mn_scope_suggestions_meeting ON mn_scope_suggestions (meeting_id);

ALTER TABLE mn_scope_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mn_scope_suggestions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON mn_scope_suggestions;
CREATE POLICY ws_isolation ON mn_scope_suggestions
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
