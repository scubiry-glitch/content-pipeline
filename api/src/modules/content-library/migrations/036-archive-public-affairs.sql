-- 归档原始记录是既有共享抽取缓存；只扩展来源枚举，不改数据或其他约束。
-- 新安装尚未导入原始缓存表时跳过，公共事务线安装器另行检查该前置。
DO $$
BEGIN
  IF to_regclass('archive_raw_records') IS NOT NULL THEN
    ALTER TABLE archive_raw_records DROP CONSTRAINT IF EXISTS archive_raw_records_source_domain_check;
    ALTER TABLE archive_raw_records ADD CONSTRAINT archive_raw_records_source_domain_check
      CHECK (source_domain IN ('99wiki', '98wiki', 'public-affairs'));
  END IF;
END $$;
