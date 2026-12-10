-- 交付卡片标题需要工作区显示名；research_app 是交付事务的执行角色。
-- 列级授权：只暴露 id/name，不放大到全表。
-- WHERE id=$1 会引用 id 列，PostgreSQL 对 WHERE 引用的列同样要求 SELECT 权限。
GRANT SELECT (id, name) ON workspaces TO research_app;
