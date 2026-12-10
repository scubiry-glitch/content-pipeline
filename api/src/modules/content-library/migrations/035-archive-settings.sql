-- ADR-006 P6.2：文档归档设置（全局一行），每次修改另记一行历史。
-- 归档来源（98wiki / 99wiki）跨工作区，所以是全局表，登记在 RLS 守卫的 GLOBAL_TABLE_WHITELIST。
-- settings 的结构由 api/src/modules/content-library/sources/archive/settings.ts 校验；这里只给一份初始值，与 P6.2 之前写死的行为一致。
-- Rollback: DROP TABLE content_archive_settings_history; DROP TABLE content_archive_settings;
CREATE TABLE IF NOT EXISTS content_archive_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  settings jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS content_archive_settings_history (
  revision integer PRIMARY KEY,
  settings jsonb NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO content_archive_settings (id, settings, revision, updated_by)
VALUES (1, jsonb_build_object(
  'workspaces', jsonb_build_object('98wiki', 'default', '99wiki', '99wiki'),
  'secretReasons', jsonb_build_array('商密', '薪酬', '客户名单', '未公开'),
  'autoPublish', jsonb_build_object('enabled', false, 'minSignalTier', 'low'),
  'autoHoldMeetingFiles', true,
  'holds', jsonb_build_array(),
  'ingestIntervalMinutes', 30,
  'enrichment', jsonb_build_object('enabled', false, 'dailyAt', '03:00', 'maxPerRun', 50)
), 1, 'migration:035')
ON CONFLICT (id) DO NOTHING;

INSERT INTO content_archive_settings_history (revision, settings, updated_by, updated_at)
SELECT revision, settings, updated_by, updated_at FROM content_archive_settings
ON CONFLICT (revision) DO NOTHING;
