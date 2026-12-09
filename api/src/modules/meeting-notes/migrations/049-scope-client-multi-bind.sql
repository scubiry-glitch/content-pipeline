-- 049-scope-client-multi-bind.sql
-- 相关方（kind='client'）改为多绑定：一场会议可挂多个相关方 scope。
-- project / topic 维持 027 的「移动即替换」语义。
-- 实现：改写 027 的触发器函数，仅对 project/topic 在 INSERT 前删同 kind 旧绑定。
-- client 存量数据无需清理 —— 此前被旧触发器保证每会议每相关方组只一条，
-- 新语义只是放开上限，不产生重复。

CREATE OR REPLACE FUNCTION mn_scope_members_one_per_kind()
RETURNS TRIGGER AS $$
DECLARE
  new_kind text;
BEGIN
  SELECT kind INTO new_kind FROM mn_scopes WHERE id = NEW.scope_id;
  -- client：多绑定放行（049）；project/topic：维持替换语义（027）
  IF new_kind IN ('project', 'topic') THEN
    DELETE FROM mn_scope_members sm
    USING mn_scopes s
    WHERE sm.meeting_id = NEW.meeting_id
      AND s.id = sm.scope_id
      AND s.kind = new_kind
      AND sm.scope_id != NEW.scope_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Rollback (manual): 恢复为对所有 kind 都替换，即把上面 IF 条件改回
--   IF new_kind IS NOT NULL THEN
-- 并手动清理同 (meeting_id, kind) 的多余 client 绑定。
