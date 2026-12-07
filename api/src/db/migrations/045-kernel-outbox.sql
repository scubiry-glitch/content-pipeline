-- 045-kernel-outbox.sql
-- ADR-006 P0.4: 事务性 Outbox 表（kernel_outbox + kernel_outbox_consumed）
--
-- 遵循 ADR-006 规则 9：
--   - 两张新表均带 workspace_id UUID NOT NULL
--   - 均开启 ENABLE + FORCE ROW LEVEL SECURITY 与既有 ws_isolation 策略
--   - 幂等可重复执行
--
-- 回滚：
--   DROP TABLE IF EXISTS kernel_outbox_consumed;
--   DROP TABLE IF EXISTS kernel_outbox;

BEGIN;

CREATE TABLE IF NOT EXISTS kernel_outbox (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id),
  type         VARCHAR(120) NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
  status       VARCHAR(20) NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'dead_letter')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  last_error   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kernel_outbox_poll
  ON kernel_outbox (type, available_at, created_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_kernel_outbox_workspace
  ON kernel_outbox (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS kernel_outbox_consumed (
  event_id     UUID NOT NULL REFERENCES kernel_outbox(id) ON DELETE CASCADE,
  consumer     VARCHAR(120) NOT NULL,
  workspace_id UUID NOT NULL REFERENCES workspaces(id),
  consumed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_id, consumer)
);

CREATE INDEX IF NOT EXISTS idx_kernel_outbox_consumed_ws
  ON kernel_outbox_consumed (workspace_id, consumed_at DESC);

-- RLS（与 039-rls-workspace-isolation.sql 保持一致；隔离线 T4 统一收紧为 fail-closed）
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['kernel_outbox', 'kernel_outbox_consumed'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS ws_isolation ON %I', t);
    EXECUTE format($p$
      CREATE POLICY ws_isolation ON %I
        FOR ALL TO PUBLIC
        USING (
          current_setting('app.workspace_id', TRUE) IS NULL
          OR current_setting('app.workspace_id', TRUE) = ''
          OR workspace_id::text = current_setting('app.workspace_id', TRUE)
          OR workspace_id IN (SELECT id FROM _shared_workspace_ids)
        )
        WITH CHECK (
          current_setting('app.workspace_id', TRUE) IS NULL
          OR current_setting('app.workspace_id', TRUE) = ''
          OR workspace_id::text = current_setting('app.workspace_id', TRUE)
        )
    $p$, t);
  END LOOP;
END $$;

COMMIT;
