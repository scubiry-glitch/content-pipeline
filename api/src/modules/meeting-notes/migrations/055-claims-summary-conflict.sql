-- 055 · 事实上的纪要矛盾（G6.2）
-- 纪要与逐字稿对同一事实说法不一致时记 {quote, note}；决议等其他节点记在 metadata.summaryConflict。
ALTER TABLE mn_claims ADD COLUMN IF NOT EXISTS summary_conflict jsonb;
