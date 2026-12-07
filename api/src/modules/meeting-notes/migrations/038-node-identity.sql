-- Meeting Notes Module · 038 — L1 节点身份稳定 · ADR-005 §5.1 / G0.3
--
-- 每个 L1 节点表增加：
--   anchor_turns INT[]   证据 turn（Stage 1 产出；旧数据为空数组）
--   node_status          'active' | 'retracted'（软删除；重跑时没再出现的旧节点标 retracted）
--   retracted_at         撤回时间
-- 说明：ADR 里写的列名是 status，但 mn_open_questions.status 已用于 open/assigned/chronic，
-- 为了所有节点表统一，这里统一叫 node_status。
-- 读取路径（getMeetingAxes / composeAnalysis / v_* 视图）只看 node_status = 'active'。
--
-- 幂等：ADD COLUMN IF NOT EXISTS + 约束存在性检查 + CREATE OR REPLACE VIEW。
-- 回滚（手写，先恢复 037 的视图定义再删列）：
--   重新执行 037-ceo-read-contract.sql
--   ALTER TABLE mn_commitments DROP CONSTRAINT IF EXISTS mn_commitments_node_status_check, DROP COLUMN IF EXISTS anchor_turns, DROP COLUMN IF EXISTS node_status, DROP COLUMN IF EXISTS retracted_at;
--   ALTER TABLE mn_decisions DROP CONSTRAINT IF EXISTS mn_decisions_node_status_check, DROP COLUMN IF EXISTS anchor_turns, DROP COLUMN IF EXISTS node_status, DROP COLUMN IF EXISTS retracted_at;
--   ALTER TABLE mn_assumptions DROP CONSTRAINT IF EXISTS mn_assumptions_node_status_check, DROP COLUMN IF EXISTS anchor_turns, DROP COLUMN IF EXISTS node_status, DROP COLUMN IF EXISTS retracted_at;
--   ALTER TABLE mn_open_questions DROP CONSTRAINT IF EXISTS mn_open_questions_node_status_check, DROP COLUMN IF EXISTS anchor_turns, DROP COLUMN IF EXISTS node_status, DROP COLUMN IF EXISTS retracted_at;
--   ALTER TABLE mn_risks DROP CONSTRAINT IF EXISTS mn_risks_node_status_check, DROP COLUMN IF EXISTS anchor_turns, DROP COLUMN IF EXISTS node_status, DROP COLUMN IF EXISTS retracted_at;
--   ALTER TABLE mn_judgments DROP CONSTRAINT IF EXISTS mn_judgments_node_status_check, DROP COLUMN IF EXISTS anchor_turns, DROP COLUMN IF EXISTS node_status, DROP COLUMN IF EXISTS retracted_at;
--   ALTER TABLE mn_counterfactuals DROP CONSTRAINT IF EXISTS mn_counterfactuals_node_status_check, DROP COLUMN IF EXISTS anchor_turns, DROP COLUMN IF EXISTS node_status, DROP COLUMN IF EXISTS retracted_at;

ALTER TABLE mn_commitments ADD COLUMN IF NOT EXISTS anchor_turns INT[] NOT NULL DEFAULT '{}';
ALTER TABLE mn_commitments ADD COLUMN IF NOT EXISTS node_status VARCHAR(12) NOT NULL DEFAULT 'active';
ALTER TABLE mn_commitments ADD COLUMN IF NOT EXISTS retracted_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mn_commitments_node_status_check') THEN
    ALTER TABLE mn_commitments ADD CONSTRAINT mn_commitments_node_status_check CHECK (node_status IN ('active','retracted'));
  END IF;
END $$;

ALTER TABLE mn_decisions ADD COLUMN IF NOT EXISTS anchor_turns INT[] NOT NULL DEFAULT '{}';
ALTER TABLE mn_decisions ADD COLUMN IF NOT EXISTS node_status VARCHAR(12) NOT NULL DEFAULT 'active';
ALTER TABLE mn_decisions ADD COLUMN IF NOT EXISTS retracted_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mn_decisions_node_status_check') THEN
    ALTER TABLE mn_decisions ADD CONSTRAINT mn_decisions_node_status_check CHECK (node_status IN ('active','retracted'));
  END IF;
END $$;

ALTER TABLE mn_assumptions ADD COLUMN IF NOT EXISTS anchor_turns INT[] NOT NULL DEFAULT '{}';
ALTER TABLE mn_assumptions ADD COLUMN IF NOT EXISTS node_status VARCHAR(12) NOT NULL DEFAULT 'active';
ALTER TABLE mn_assumptions ADD COLUMN IF NOT EXISTS retracted_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mn_assumptions_node_status_check') THEN
    ALTER TABLE mn_assumptions ADD CONSTRAINT mn_assumptions_node_status_check CHECK (node_status IN ('active','retracted'));
  END IF;
END $$;

ALTER TABLE mn_open_questions ADD COLUMN IF NOT EXISTS anchor_turns INT[] NOT NULL DEFAULT '{}';
ALTER TABLE mn_open_questions ADD COLUMN IF NOT EXISTS node_status VARCHAR(12) NOT NULL DEFAULT 'active';
ALTER TABLE mn_open_questions ADD COLUMN IF NOT EXISTS retracted_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mn_open_questions_node_status_check') THEN
    ALTER TABLE mn_open_questions ADD CONSTRAINT mn_open_questions_node_status_check CHECK (node_status IN ('active','retracted'));
  END IF;
END $$;

ALTER TABLE mn_risks ADD COLUMN IF NOT EXISTS anchor_turns INT[] NOT NULL DEFAULT '{}';
ALTER TABLE mn_risks ADD COLUMN IF NOT EXISTS node_status VARCHAR(12) NOT NULL DEFAULT 'active';
ALTER TABLE mn_risks ADD COLUMN IF NOT EXISTS retracted_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mn_risks_node_status_check') THEN
    ALTER TABLE mn_risks ADD CONSTRAINT mn_risks_node_status_check CHECK (node_status IN ('active','retracted'));
  END IF;
END $$;

ALTER TABLE mn_judgments ADD COLUMN IF NOT EXISTS anchor_turns INT[] NOT NULL DEFAULT '{}';
ALTER TABLE mn_judgments ADD COLUMN IF NOT EXISTS node_status VARCHAR(12) NOT NULL DEFAULT 'active';
ALTER TABLE mn_judgments ADD COLUMN IF NOT EXISTS retracted_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mn_judgments_node_status_check') THEN
    ALTER TABLE mn_judgments ADD CONSTRAINT mn_judgments_node_status_check CHECK (node_status IN ('active','retracted'));
  END IF;
END $$;

ALTER TABLE mn_counterfactuals ADD COLUMN IF NOT EXISTS anchor_turns INT[] NOT NULL DEFAULT '{}';
ALTER TABLE mn_counterfactuals ADD COLUMN IF NOT EXISTS node_status VARCHAR(12) NOT NULL DEFAULT 'active';
ALTER TABLE mn_counterfactuals ADD COLUMN IF NOT EXISTS retracted_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mn_counterfactuals_node_status_check') THEN
    ALTER TABLE mn_counterfactuals ADD CONSTRAINT mn_counterfactuals_node_status_check CHECK (node_status IN ('active','retracted'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_mn_decisions_meeting_active ON mn_decisions(meeting_id) WHERE node_status = 'active';
CREATE INDEX IF NOT EXISTS idx_mn_commitments_meeting_active ON mn_commitments(meeting_id) WHERE node_status = 'active';

-- 视图过滤 retracted（列与 037 相同，只加 WHERE）
DROP VIEW IF EXISTS v_commitment_ledger CASCADE;
CREATE OR REPLACE VIEW v_commitment_ledger AS
SELECT c.id,
       c.workspace_id,
       COALESCE(
         (SELECT array_agg(DISTINCT sm.scope_id) FROM mn_scope_members sm WHERE sm.meeting_id = c.meeting_id),
         '{}'::uuid[]
       ) AS scope_ids,
       c.meeting_id,
       c.person_id,
       p.canonical_name AS owner_name,
       c.text,
       c.due_at,
       c.state,
       CASE c.state
         WHEN 'on_track' THEN 'in_progress'
         WHEN 'slipped'  THEN 'late'
         ELSE c.state
       END AS status,
       c.progress,
       c.meeting_id AS last_evidence_meeting_id,
       CASE
         WHEN c.due_at IS NOT NULL AND c.due_at < NOW() AND c.state <> 'done'
           THEN EXTRACT(DAY FROM NOW() - c.due_at)::int
       END AS overdue_days,
       c.source,
       c.created_at,
       c.updated_at
  FROM mn_commitments c
  LEFT JOIN mn_people p ON p.id = c.person_id
 WHERE c.node_status = 'active';

DROP VIEW IF EXISTS v_judgment_reuse CASCADE;
CREATE OR REPLACE VIEW v_judgment_reuse AS
SELECT j.id,
       j.workspace_id,
       COALESCE(
         (SELECT array_agg(DISTINCT sm.scope_id) FROM mn_scope_members sm WHERE sm.meeting_id = j.abstracted_from_meeting_id),
         '{}'::uuid[]
       ) AS scope_ids,
       j.text,
       j.domain,
       j.domain AS kind,
       j.reuse_count,
       j.linked_meeting_ids AS linked_meetings,
       j.abstracted_from_meeting_id,
       j.author_person_id,
       j.generality_score,
       j.source,
       j.created_at,
       j.updated_at
  FROM mn_judgments j
 WHERE j.node_status = 'active';
