-- CEO Module · 018 — 阳台「三个问题」结果（CEO 房间标志 AI 功能 P5-6）
-- 每次反思提问一行；读取取最新。member_hash 相同则跳过模型调用。只新增表，幂等。
-- 回滚：DROP TABLE IF EXISTS ceo_balcony_three_questions;

CREATE TABLE IF NOT EXISTS ceo_balcony_three_questions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id),
  generated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  window_days   INT NOT NULL,
  member_hash   TEXT NOT NULL,
  run_id        UUID NULL,
  payload       JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_ceo_balcony_three_questions_ws_time
  ON ceo_balcony_three_questions (workspace_id, generated_at DESC);

ALTER TABLE ceo_balcony_three_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ceo_balcony_three_questions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON ceo_balcony_three_questions;
CREATE POLICY ws_isolation ON ceo_balcony_three_questions
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
