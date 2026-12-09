-- ADR-006 身份统一 · 阶段 3：registry 新增 kind='scope'（role: project / client / topic）。
-- 会议纪要 mn_scopes（聚合容器）经 external_key='mn_scope:<uuid>' 挂入 registry；
-- mn_scopes 表结构与 L2 runs 引用全部不动（治理层与运行层解耦）。
-- Rollback: UPDATE kernel_registry_entries SET external_key=NULL WHERE kind='scope';
--           DELETE FROM kernel_registry_entries WHERE kind='scope';
--           ALTER TABLE kernel_registry_entries DROP CONSTRAINT ...; 重建旧 CHECK。
ALTER TABLE kernel_registry_entries DROP CONSTRAINT IF EXISTS kernel_registry_entries_kind_check;
ALTER TABLE kernel_registry_entries
  ADD CONSTRAINT kernel_registry_entries_kind_check
  CHECK (kind IN ('entity', 'axis', 'topic', 'scope'));
