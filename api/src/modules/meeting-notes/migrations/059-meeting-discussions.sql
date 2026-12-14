-- 059 · 研讨（「问」的多轮版，ADR-006 整合工作台：专家频道「研讨」）
--
-- 一次研讨 = 议题 + 材料（一场会议，或一张卡片的原文）+ 1–4 位回答者，最多三轮：
--   1 各自判断 → 2 交叉质疑 → 3 主理人归纳（synthesis）。
-- 每位回答者每一轮的回答写进 mn_asks（discussion_id + round），与单独的会议追问共用一张表；
-- 单独追问的 discussion_id 为空。材料不是会议时 meeting_id 为空。
-- state：running → done / stopped（用户停止或断开）/ failed。幂等：可重复执行。

CREATE TABLE IF NOT EXISTS mn_discussions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  topic text NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('meeting','note')),
  meeting_id uuid,
  source_origin text,
  source_title text,
  source_text text,
  lead_expert_id text,
  rounds smallint NOT NULL DEFAULT 3 CHECK (rounds BETWEEN 1 AND 3),
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','done','stopped','failed')),
  synthesis text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_mn_discussions_ws_created ON mn_discussions (workspace_id, created_at DESC);

ALTER TABLE mn_asks ADD COLUMN IF NOT EXISTS discussion_id uuid REFERENCES mn_discussions(id) ON DELETE CASCADE;
ALTER TABLE mn_asks ADD COLUMN IF NOT EXISTS round smallint NOT NULL DEFAULT 1;
ALTER TABLE mn_asks ALTER COLUMN meeting_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mn_asks_discussion ON mn_asks (discussion_id, round, created_at);
