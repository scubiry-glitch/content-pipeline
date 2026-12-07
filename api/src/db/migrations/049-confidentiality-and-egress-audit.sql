-- 049-confidentiality-and-egress-audit.sql
-- ADR-006 P3.2 · 保密分级（public|internal|secret，默认 internal）+ 外发门禁审计表 kernel_egress_audit
-- 严格遵守规则 9：新表 workspace_id UUID NOT NULL + ENABLE/FORCE ROW LEVEL SECURITY + ws_isolation 策略。
-- 全部 DDL 幂等，可重复执行。

-- 1. 来源与账本核心节点表追加 confidentiality 列（默认 internal）
ALTER TABLE assets
  ADD COLUMN IF NOT EXISTS confidentiality TEXT NOT NULL DEFAULT 'internal'
  CHECK (confidentiality IN ('public', 'internal', 'secret'));

ALTER TABLE mn_decisions
  ADD COLUMN IF NOT EXISTS confidentiality TEXT NOT NULL DEFAULT 'internal'
  CHECK (confidentiality IN ('public', 'internal', 'secret'));

ALTER TABLE mn_commitments
  ADD COLUMN IF NOT EXISTS confidentiality TEXT NOT NULL DEFAULT 'internal'
  CHECK (confidentiality IN ('public', 'internal', 'secret'));

ALTER TABLE mn_assumptions
  ADD COLUMN IF NOT EXISTS confidentiality TEXT NOT NULL DEFAULT 'internal'
  CHECK (confidentiality IN ('public', 'internal', 'secret'));

ALTER TABLE mn_open_questions
  ADD COLUMN IF NOT EXISTS confidentiality TEXT NOT NULL DEFAULT 'internal'
  CHECK (confidentiality IN ('public', 'internal', 'secret'));

ALTER TABLE mn_risks
  ADD COLUMN IF NOT EXISTS confidentiality TEXT NOT NULL DEFAULT 'internal'
  CHECK (confidentiality IN ('public', 'internal', 'secret'));

ALTER TABLE mn_judgments
  ADD COLUMN IF NOT EXISTS confidentiality TEXT NOT NULL DEFAULT 'internal'
  CHECK (confidentiality IN ('public', 'internal', 'secret'));

-- 2. 外发门禁审计日志表（飞书推送、Markdown 导出、Webhook 等统一落账）
CREATE TABLE IF NOT EXISTS kernel_egress_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  channel TEXT NOT NULL,
  destination TEXT,
  highest_confidentiality TEXT NOT NULL CHECK (highest_confidentiality IN ('public', 'internal', 'secret')),
  decision TEXT NOT NULL CHECK (decision IN ('allowed', 'blocked', 'confirmed_allowed')),
  human_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  confirmed_by TEXT,
  actor_id TEXT,
  item_ids TEXT[] NOT NULL DEFAULT '{}'::text[],
  payload_hash TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kernel_egress_audit_ws_created
  ON kernel_egress_audit (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_kernel_egress_audit_ws_decision
  ON kernel_egress_audit (workspace_id, decision, created_at DESC);

ALTER TABLE kernel_egress_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE kernel_egress_audit FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ws_isolation ON kernel_egress_audit;
CREATE POLICY ws_isolation ON kernel_egress_audit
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
