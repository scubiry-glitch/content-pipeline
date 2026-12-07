-- 048-ceo-l4-incremental.sql
-- ADR-006 P1.5 · CEO L4 增量更新（member_hash 跳过 + depends_on_ids 失效传播 + 依据已变化标记）
-- 仅向已有表 ceo_l4_dirty 追加可空/带默认值列，100% 幂等且不破坏现有读写。

ALTER TABLE ceo_l4_dirty
  ADD COLUMN IF NOT EXISTS member_hash TEXT,
  ADD COLUMN IF NOT EXISTS depends_on_ids TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS basis_changed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS basis_changed_ids TEXT[] NOT NULL DEFAULT '{}'::text[];

CREATE INDEX IF NOT EXISTS idx_ceo_l4_dirty_depends_on
  ON ceo_l4_dirty USING GIN (depends_on_ids);
