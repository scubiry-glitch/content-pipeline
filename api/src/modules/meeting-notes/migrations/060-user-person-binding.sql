-- 060 · 登录账号 ↔ 花名册人物绑定（整合工作台「我是谁」）
--
-- 账号是全局的、人物按工作区隔离，所以绑定键是 (workspace_id, user_id)：一个账号在一个工作区最多绑一个人物。
-- 人物必须是本工作区的 mn_people（写入时用 INSERT … SELECT 校验），人物删除时绑定随之消失。
-- 用途：首页问候处选择「我在花名册里是谁」，后续「我的承诺 / 我的发言」筛选据此进行。幂等：可重复执行。

CREATE TABLE IF NOT EXISTS mn_user_person_bindings (
  workspace_id uuid NOT NULL,
  user_id      uuid NOT NULL,
  person_id    uuid NOT NULL REFERENCES mn_people(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_mn_user_person_bindings_person ON mn_user_person_bindings(person_id);

DO $$ DECLARE tab text; BEGIN
  FOREACH tab IN ARRAY ARRAY['mn_user_person_bindings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('DROP POLICY IF EXISTS ws_isolation ON %I',tab);
    EXECUTE format('CREATE POLICY ws_isolation ON %I USING(workspace_id::text=current_setting(''app.workspace_id'',true)) WITH CHECK(workspace_id::text=current_setting(''app.workspace_id'',true))',tab);
  END LOOP;
END $$;
