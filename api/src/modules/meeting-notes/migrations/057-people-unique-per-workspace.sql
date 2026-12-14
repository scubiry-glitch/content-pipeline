-- 057：mn_people 的「姓名 + 单位」唯一约束改为按工作区。
-- 002 建表时人物表还没有 workspace_id，UNIQUE (canonical_name, org) 是全局的：
-- 某工作区已有「某单位 某人」时，其他工作区的同一人就不能再填同一个单位。
-- 人物记录现已按工作区隔离（ensurePersonByName 的查重也限定在会议所属工作区），
-- 所以唯一性应当是 (workspace_id, canonical_name, org)。幂等：可重复执行。

ALTER TABLE mn_people
  DROP CONSTRAINT IF EXISTS mn_people_canonical_name_org_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'mn_people_workspace_name_org_key'
       AND conrelid = 'mn_people'::regclass
  ) THEN
    ALTER TABLE mn_people
      ADD CONSTRAINT mn_people_workspace_name_org_key
      UNIQUE (workspace_id, canonical_name, org);
  END IF;
END $$;
