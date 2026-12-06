-- Meeting Notes Module · 041 — staged 模式：未解析人物不丢数据（ADR-005 G1.4）
--
-- 1. 承诺的负责人允许为空：person_id DROP NOT NULL，新增 raw_name 保存原始人名；
--    决策提出人 / 问题负责人本来就可空，新增 *_raw_name。
--    复核确认人物后，由 backfillResolvedPerson 按 raw_name 回填 person_id。
-- 2. 5 张节点表的 source CHECK 扩展为接受 'staged'（staged 模式产出，与 llm_extracted / claude_cli 平行）。
--
-- 只放宽约束 + 加可空列，不删数据，可重复执行。
-- 回滚：
--   删除 mn_commitments.raw_name / mn_decisions.proposer_raw_name / mn_open_questions.owner_raw_name 三列；
--   mn_commitments.person_id 需先确认无空值的行再 SET NOT NULL
--   各表 *_source_check 改回不含 'staged' 的列表（需先处理 source='staged' 的行）

ALTER TABLE mn_commitments
  ALTER COLUMN person_id DROP NOT NULL;
ALTER TABLE mn_commitments
  ADD COLUMN IF NOT EXISTS raw_name TEXT NULL;
ALTER TABLE mn_decisions
  ADD COLUMN IF NOT EXISTS proposer_raw_name TEXT NULL;
ALTER TABLE mn_open_questions
  ADD COLUMN IF NOT EXISTS owner_raw_name TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_mn_commitments_unowned
  ON mn_commitments (meeting_id, raw_name) WHERE person_id IS NULL;

ALTER TABLE mn_commitments DROP CONSTRAINT IF EXISTS mn_commitments_source_check;
ALTER TABLE mn_commitments ADD CONSTRAINT mn_commitments_source_check
  CHECK (source IN ('llm_extracted','manual_import','human_edit','restored','claude_cli','staged'));
ALTER TABLE mn_decisions DROP CONSTRAINT IF EXISTS mn_decisions_source_check;
ALTER TABLE mn_decisions ADD CONSTRAINT mn_decisions_source_check
  CHECK (source IN ('llm_extracted','manual_import','human_edit','restored','claude_cli','staged'));
ALTER TABLE mn_assumptions DROP CONSTRAINT IF EXISTS mn_assumptions_source_check;
ALTER TABLE mn_assumptions ADD CONSTRAINT mn_assumptions_source_check
  CHECK (source IN ('llm_extracted','manual_import','human_edit','restored','claude_cli','staged'));
ALTER TABLE mn_open_questions DROP CONSTRAINT IF EXISTS mn_open_questions_source_check;
ALTER TABLE mn_open_questions ADD CONSTRAINT mn_open_questions_source_check
  CHECK (source IN ('llm_extracted','manual_import','human_edit','restored','claude_cli','staged'));
ALTER TABLE mn_risks DROP CONSTRAINT IF EXISTS mn_risks_source_check;
ALTER TABLE mn_risks ADD CONSTRAINT mn_risks_source_check
  CHECK (source IN ('llm_extracted','manual_import','human_edit','restored','claude_cli','staged'));
