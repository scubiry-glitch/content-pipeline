-- 053: 研究产品「正式投递」专用角色。
-- deliver() 要求 row_security 真实生效（current_setting('row_security')='on' 且
-- row_security_active('research_deliveries')），而超级用户/BYPASSRLS 连接会绕过 RLS，
-- 故投递事务内以 `SET LOCAL ROLE research_app` 进入本角色执行。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'research_app') THEN
    CREATE ROLE research_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO research_app;

-- 仅授予 research_* 表的 DML 权限；角色 NOLOGIN，只能由连接角色在事务内 SET ROLE 进入。
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename LIKE 'research\_%' ESCAPE '\'
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO research_app', t);
  END LOOP;
END
$$;

-- 049 的出站审计表：投递时写入出站记录
GRANT SELECT, INSERT ON kernel_egress_audit TO research_app;
