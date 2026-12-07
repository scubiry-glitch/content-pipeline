-- 047-meeting-same-as.sql
-- “其实是同一场会议”的文档映射：重复导入、上 / 下分段、同一录音的不同转写、逐字稿 + 纪要。
-- meeting_id → canonical_meeting_id（同组里内容最长的那份）。只用于跨会议计数（故事线、因果），不改动、不隐藏原文档。
-- source='auto' 由 dedupe/sameMeeting.ts 检测（每次刷新整体替换 auto 行）；source='manual' 为人工指定，检测不覆盖。
-- 规则 9：workspace_id NOT NULL + ENABLE/FORCE RLS。
-- 回滚（手写）：DROP TABLE IF EXISTS mn_meeting_same_as;

CREATE TABLE IF NOT EXISTS mn_meeting_same_as (
  workspace_id UUID NOT NULL,
  meeting_id VARCHAR(64) NOT NULL,
  canonical_meeting_id VARCHAR(64) NOT NULL,
  reason VARCHAR(32) NOT NULL,
  containment NUMERIC(5, 3),
  jaccard NUMERIC(5, 3),
  source VARCHAR(8) NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual')),
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, meeting_id),
  CHECK (meeting_id <> canonical_meeting_id)
);
CREATE INDEX IF NOT EXISTS idx_mn_meeting_same_as_canonical ON mn_meeting_same_as (workspace_id, canonical_meeting_id);

ALTER TABLE mn_meeting_same_as ENABLE ROW LEVEL SECURITY;
ALTER TABLE mn_meeting_same_as FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON mn_meeting_same_as;
CREATE POLICY ws_isolation ON mn_meeting_same_as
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
