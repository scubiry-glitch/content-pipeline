-- 048 · 会议每日整理记录（同场会议识别 → 通用标题起名 → 议题线语义合并）
-- 每个工作区每天一行；result 存各步骤计数与错误。规则 9：workspace_id NOT NULL + RLS。
CREATE TABLE IF NOT EXISTS mn_hygiene_daily (
  workspace_id UUID NOT NULL,
  day          DATE NOT NULL,
  status       VARCHAR(16) NOT NULL DEFAULT 'ok',   -- ok | partial | error
  result       JSONB NOT NULL DEFAULT '{}'::jsonb,
  llm_calls    INT NOT NULL DEFAULT 0,
  computed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, day)
);

ALTER TABLE mn_hygiene_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE mn_hygiene_daily FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON mn_hygiene_daily;
CREATE POLICY ws_isolation ON mn_hygiene_daily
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
