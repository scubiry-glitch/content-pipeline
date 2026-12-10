-- 交付卡片标题需要工作区显示名；research_app 是交付事务的执行角色。
-- 列级授权：只暴露 name，不放大到全表。
GRANT SELECT (name) ON workspaces TO research_app;
