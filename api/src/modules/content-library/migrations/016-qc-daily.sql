-- 016-qc-daily.sql
-- ADR-006 P5.4 · 7 维 pipelineQC 每日体检卡。每个工作区每天一行，重复运行覆盖当天结果。
-- 规则 9：workspace_id NOT NULL + ENABLE/FORCE RLS。
-- 回滚（手写）：DROP TABLE IF EXISTS content_qc_daily;

CREATE TABLE IF NOT EXISTS content_qc_daily (
  workspace_id UUID NOT NULL,
  day DATE NOT NULL,
  overall INTEGER,
  status VARCHAR(8) NOT NULL CHECK (status IN ('ok', 'warn', 'fail', 'na')),
  dimensions JSONB NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, day)
);

ALTER TABLE content_qc_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_qc_daily FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_qc_daily;
CREATE POLICY ws_isolation ON content_qc_daily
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
