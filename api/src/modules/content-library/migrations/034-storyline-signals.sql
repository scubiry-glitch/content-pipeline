-- ADR-006 P4.4：故事线成员新增「会议信号」(meeting_signal)。
-- 一类成员 + 子类型 signalType（决议 / 假设 / 张力 / 可复用判断 / 承诺 / 反事实），子类型与标题快照存在
-- content_storyline_members.event 里，不加列。这里只放开四处的成员类型 CHECK；重复执行时定义里已含 meeting_signal 则跳过。
-- Rollback: 先删掉 source_kind / member_kind = 'meeting_signal' 的行，再把四个 CHECK 改回不含 'meeting_signal' 的清单。
DO $$
DECLARE
  c record;
BEGIN
  -- 1. content_storyline_members：约束有名字（content_storyline_member_kinds，见 022）。
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'content_storyline_members'::regclass AND conname = 'content_storyline_member_kinds'
      AND pg_get_constraintdef(oid) LIKE '%meeting_signal%'
  ) THEN
    ALTER TABLE content_storyline_members DROP CONSTRAINT IF EXISTS content_storyline_member_kinds;
    ALTER TABLE content_storyline_members
      ADD CONSTRAINT content_storyline_member_kinds
      CHECK (source_kind IN ('meeting', 'meeting_question', 'document', 'discussion', 'meeting_signal'));
  END IF;

  -- 2. content_storyline_member_decisions（026）：CHECK 没有显式名字，按定义找到旧约束再替换。
  -- 026 不在启动清单（ensureKnowledgeSchema 只纳入 010–023、031–036），
  -- 纯启动 DDL 引导的库（如远端 worker 机）没有这张表；to_regclass 返回 NULL 时跳过，不抛 42P01。
  IF to_regclass('content_storyline_member_decisions') IS NOT NULL THEN
    FOR c IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'content_storyline_member_decisions'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%source_kind%'
        AND pg_get_constraintdef(oid) NOT LIKE '%meeting_signal%'
    LOOP
      EXECUTE format('ALTER TABLE content_storyline_member_decisions DROP CONSTRAINT %I', c.conname);
    END LOOP;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'content_storyline_member_decisions'::regclass
        AND pg_get_constraintdef(oid) LIKE '%source_kind%meeting_signal%'
    ) THEN
      ALTER TABLE content_storyline_member_decisions
        ADD CONSTRAINT content_storyline_member_decisions_source_kind_check
        CHECK (source_kind IN ('document', 'meeting_question', 'discussion', 'meeting_signal'));
    END IF;
  END IF;

  -- 3. content_storyline_membership（033，重整时的成员快照）。
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'content_storyline_membership'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%member_kind%'
      AND pg_get_constraintdef(oid) NOT LIKE '%meeting_signal%'
  LOOP
    EXECUTE format('ALTER TABLE content_storyline_membership DROP CONSTRAINT %I', c.conname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'content_storyline_membership'::regclass
      AND pg_get_constraintdef(oid) LIKE '%member_kind%meeting_signal%'
  ) THEN
    ALTER TABLE content_storyline_membership
      ADD CONSTRAINT content_storyline_membership_member_kind_check
      CHECK (member_kind IN ('meeting_question', 'document', 'discussion', 'meeting_signal'));
  END IF;

  -- 4. content_storyline_reorg_events（033，重整变更日志）。
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'content_storyline_reorg_events'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%member_kind%'
      AND pg_get_constraintdef(oid) NOT LIKE '%meeting_signal%'
  LOOP
    EXECUTE format('ALTER TABLE content_storyline_reorg_events DROP CONSTRAINT %I', c.conname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'content_storyline_reorg_events'::regclass
      AND pg_get_constraintdef(oid) LIKE '%member_kind%meeting_signal%'
  ) THEN
    ALTER TABLE content_storyline_reorg_events
      ADD CONSTRAINT content_storyline_reorg_events_member_kind_check
      CHECK (member_kind IN ('meeting_question', 'document', 'discussion', 'meeting_signal'));
  END IF;
END $$;
