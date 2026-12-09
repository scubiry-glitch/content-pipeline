-- 054 · 迁移账本（ADR-007 G3.2）
-- 统一 runner（api/src/db/migrate.ts）的账本表。version = 文件名去掉 .sql，
-- 所以历史上重号的文件（003/006 各三个等）不用改名也不会冲突。
-- 本文件由 runner 在读账本之前先执行，必须保持幂等。

CREATE TABLE IF NOT EXISTS kernel_migrations (
  version    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  checksum   CHAR(64) NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- applied = runner 真执行过；baseline = 首次登记时探测为已在库里，未重跑
  method     TEXT NOT NULL DEFAULT 'applied' CHECK (method IN ('applied', 'baseline'))
);
