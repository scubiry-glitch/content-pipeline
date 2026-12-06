-- 043-hitrate-merge.sql — ADR-005 G3.5 · 合并重复的命中率表
--
-- 保留 mn_model_hitrates，弃用 mn_mental_model_hit_stats（ADR §5.4）：
--   - longitudinal/mentalModelHitRate 改写 mn_model_hitrates(window_label = 'all')，
--     原 flag / trend_30d 放进 metadata；
--   - 旧表只加弃用注释，不删表、不删数据；
--   - 旧表已有的行一次性拷贝为 window_label = 'all'（已有同键行则跳过）。
-- 幂等：COMMENT 可重复执行；INSERT … ON CONFLICT DO NOTHING。
--
-- 回滚（手动）：
--   COMMENT ON TABLE mn_mental_model_hit_stats IS NULL;
--   DELETE FROM mn_model_hitrates WHERE window_label = 'all' AND metadata->>'merged_from' = 'mn_mental_model_hit_stats';

COMMENT ON TABLE mn_mental_model_hit_stats IS
  'DEPRECATED (ADR-005 G3.5): 已合并到 mn_model_hitrates(window_label=''all'')，不再写入；保留只读，勿删。';

INSERT INTO mn_model_hitrates
  (scope_id, model_name, window_label, total_invocations, correct_count, hit_rate, computed_at, metadata)
SELECT s.scope_id,
       s.model_name,
       'all',
       s.invocations,
       s.hits,
       LEAST(ROUND(s.hit_rate, 3), 1),
       s.computed_at,
       jsonb_build_object(
         'flag', s.flag,
         'trend_30d', s.trend_30d,
         'last_updated_run_id', s.last_updated_run_id,
         'merged_from', 'mn_mental_model_hit_stats'
       )
  FROM mn_mental_model_hit_stats s
ON CONFLICT (COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid), model_name, window_label)
DO NOTHING;
