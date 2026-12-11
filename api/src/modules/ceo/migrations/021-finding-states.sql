-- CEO Module · 021 — finding 的用户状态：知道了 / 暂时别提（审计 §12 G-F2 / D-F2）
--
-- finding_key 由 shared/findingKey.ts 从 (房间, kind, 主体 id 集合) 算出，主体集合变化即为新 key，
-- 所以"主体集合变化时自动解除"不需要额外字段：旧 key 的状态自然不再命中。
-- acked：一直有效（同一件事不再计入首页 high 与推荐）；snoozed：到 snooze_until 为止。
-- 只新增表，幂等。
-- 回滚：DROP TABLE IF EXISTS ceo_finding_states;

CREATE TABLE IF NOT EXISTS ceo_finding_states (
  workspace_id  UUID NOT NULL REFERENCES workspaces(id),
  finding_key   TEXT NOT NULL,
  room          TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('acked', 'snoozed')),
  snooze_until  TIMESTAMPTZ NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, finding_key),
  CHECK (state <> 'snoozed' OR snooze_until IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS ix_ceo_finding_states_ws_room
  ON ceo_finding_states (workspace_id, room);

ALTER TABLE ceo_finding_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE ceo_finding_states FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON ceo_finding_states;
CREATE POLICY ws_isolation ON ceo_finding_states
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
