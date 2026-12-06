-- Meeting Notes Module · 039 — scope 关联主体 · ADR-005 §4.2 / §5.4 / G0.5
--
-- mn_scopes(kind=client/project) 是组织会议的容器；content_entities(type=company/project) 是
-- 会议里提到的主体。两者此前互不相关。这里加一个可空外键把 scope 关联到主体，用于：
--   - 自动推荐 scope 绑定
--   - L2 召回时 scope 与主体互相补充
-- 只加列，不回填（谁关联谁由用户/后续工具决定）。
--
-- 幂等：ADD COLUMN IF NOT EXISTS + CREATE INDEX IF NOT EXISTS。
-- 回滚（手写）：
--   DROP INDEX IF EXISTS idx_mn_scopes_entity;
--   ALTER TABLE mn_scopes DROP COLUMN IF EXISTS entity_id;

ALTER TABLE mn_scopes
  ADD COLUMN IF NOT EXISTS entity_id UUID NULL REFERENCES content_entities(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_mn_scopes_entity ON mn_scopes(entity_id) WHERE entity_id IS NOT NULL;
