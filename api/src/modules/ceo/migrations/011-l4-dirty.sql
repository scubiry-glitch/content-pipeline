-- CEO Module · 011 — L4 dirty 标记 + 批注层来源列（ADR-005 G4.3，§7.3 / §9.2）
--
-- 1. ceo_l4_dirty：CEO 命名生成项（L4）的过期标记。relation.changed 传播结束时按节点类型 →
--    房间 → 生成项写入；生成项成功跑完后清除（cleared_at）。一行 = (workspace, scope, axis)，
--    scope_id 为 NULL 表示 workspace 级。dirty = cleared_at IS NULL OR dirty_at > cleared_at。
-- 2. ceo_board_promises.generated_run_id：LLM 生成承诺的来源 run。source_decision_id 从此写
--    真实的 mn 决策 id（批注层），来源 run 单独记录（旧行仍用 'generated:<run>' 占位，不改）。
--
-- 只新增表 / 列 / 索引，幂等，不改动已有数据。
--
-- 回滚:
--   DROP TABLE IF EXISTS ceo_l4_dirty;
--   ALTER TABLE ceo_board_promises DROP COLUMN IF EXISTS generated_run_id;

CREATE TABLE IF NOT EXISTS ceo_l4_dirty (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID NULL,
  scope_id        UUID NULL,
  axis            TEXT NOT NULL,
  room            TEXT NOT NULL,
  dirty_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reason          TEXT NULL,
  mark_count      INT NOT NULL DEFAULT 1,
  cleared_at      TIMESTAMPTZ NULL,
  cleared_run_id  UUID NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_ceo_l4_dirty_key
  ON ceo_l4_dirty ((COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid)),
                   (COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)),
                   axis);

CREATE INDEX IF NOT EXISTS ix_ceo_l4_dirty_open
  ON ceo_l4_dirty (workspace_id, scope_id)
  WHERE cleared_at IS NULL OR dirty_at > cleared_at;

ALTER TABLE ceo_board_promises
  ADD COLUMN IF NOT EXISTS generated_run_id UUID NULL;
