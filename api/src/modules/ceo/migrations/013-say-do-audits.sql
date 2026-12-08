-- CEO Module · 013 — 罗盘「言行对账」结果（CEO 房间标志 AI 功能 P5-1）
-- 每次对账一行；读取取最新。member_hash 相同则跳过模型调用。只新增表，幂等。
-- 回滚：DROP TABLE IF EXISTS ceo_say_do_audits;

CREATE TABLE IF NOT EXISTS ceo_say_do_audits (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id),
  generated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  window_weeks  INT NOT NULL,
  member_hash   TEXT NOT NULL,
  run_id        UUID NULL,
  payload       JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_ceo_say_do_audits_ws_time
  ON ceo_say_do_audits (workspace_id, generated_at DESC);

ALTER TABLE ceo_say_do_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE ceo_say_do_audits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON ceo_say_do_audits;
CREATE POLICY ws_isolation ON ceo_say_do_audits
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
