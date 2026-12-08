-- CEO Module · 015 — 塔台「拖延的形状」结果（CEO 房间标志 AI 功能 P5-3）
-- 每次诊断一行；读取取最新。member_hash 相同则跳过模型调用。只新增表，幂等。
-- 回滚：DROP TABLE IF EXISTS ceo_tower_delay_shapes;

CREATE TABLE IF NOT EXISTS ceo_tower_delay_shapes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id),
  generated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  member_hash   TEXT NOT NULL,
  run_id        UUID NULL,
  payload       JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_ceo_tower_delay_shapes_ws_time
  ON ceo_tower_delay_shapes (workspace_id, generated_at DESC);

ALTER TABLE ceo_tower_delay_shapes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ceo_tower_delay_shapes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON ceo_tower_delay_shapes;
CREATE POLICY ws_isolation ON ceo_tower_delay_shapes
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
