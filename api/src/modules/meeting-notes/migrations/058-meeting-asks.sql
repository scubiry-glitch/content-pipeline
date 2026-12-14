-- 058 · 会议「问」的回答自动存档（ADR-006 整合工作台：专家频道「研讨」引用）
--
-- /meetings/:id/ask/stream 正常结束且有回答时写一行；中途停止、出错的不写。
-- 一次提问问多位回答者时，每位一行，按 question + meeting_id 归为同一议题。
-- respondent_ref：专家为 expertId，花名册人物为 personId，参会人为原稿标签或 id，本会为空。
-- 幂等：可重复执行。

CREATE TABLE IF NOT EXISTS mn_asks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  user_id text,
  question text NOT NULL,
  focus_title text,
  respondent_kind text NOT NULL CHECK (respondent_kind IN ('meeting','participant','person','expert')),
  respondent_ref text,
  respondent_name text NOT NULL,
  simulated boolean NOT NULL DEFAULT false,
  answer text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mn_asks_ws_created ON mn_asks (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mn_asks_meeting ON mn_asks (meeting_id);
