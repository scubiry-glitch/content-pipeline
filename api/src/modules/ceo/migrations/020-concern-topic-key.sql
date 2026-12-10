-- 020-concern-topic-key.sql · G-B4 关切计数真实归并
--
-- 问题：ceo_director_concerns.raised_count 由模型写入，每次运行直接 INSERT 一行，
-- 同一件事被提三次就有三行 raised_count = 1。界面上的「N 次」其实是行数，
-- 不是真次数；hero 的「反复关切」没有可信底座。
--
-- 做法：加归一化主题键 topic_key，配合「部分」唯一索引。用部分索引是因为
-- 历史行 topic_key 为 NULL（无法从自由文本安全推断），NULL 不参与唯一性冲突；
-- 归并历史数据是独立的一次性操作，需要人工确认（见执行计划 G-B4）。
--
-- 幂等：ADD COLUMN IF NOT EXISTS / CREATE UNIQUE INDEX IF NOT EXISTS。
-- 回滚：
--   DROP INDEX IF EXISTS ux_ceo_director_concerns_topic_key;
--   ALTER TABLE ceo_director_concerns DROP COLUMN IF EXISTS topic_key;

ALTER TABLE ceo_director_concerns
  ADD COLUMN IF NOT EXISTS topic_key TEXT NULL;

-- 同一工作区、同一董事、同一归一化主题只允许一行（topic_key 为 NULL 的历史行不受约束）
CREATE UNIQUE INDEX IF NOT EXISTS ux_ceo_director_concerns_topic_key
  ON ceo_director_concerns (workspace_id, director_id, topic_key)
  WHERE topic_key IS NOT NULL;

-- 归并前的核对视图：找出会被合并的重复组（只读，供人工确认后再动数据）
CREATE OR REPLACE VIEW v_ceo_concern_merge_candidates AS
SELECT workspace_id,
       director_id,
       topic_key,
       COUNT(*)::int                                        AS rows_to_merge,
       SUM(raised_count)::int                               AS merged_count,
       MIN(raised_at)                                       AS earliest_raised,
       array_agg(id::text ORDER BY raised_at)               AS concern_ids,
       array_agg(topic ORDER BY raised_at)                  AS topics
  FROM ceo_director_concerns
 WHERE topic_key IS NOT NULL
 GROUP BY workspace_id, director_id, topic_key
HAVING COUNT(*) > 1;