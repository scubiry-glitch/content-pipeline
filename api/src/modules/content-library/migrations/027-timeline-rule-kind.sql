-- A3.5. Extend the private config types under the existing composite key and FORCE RLS.
-- Rollback after exporting and explicitly retiring any timeline_rule rows: reapply the
-- constraint below with the original six values. Existing routes, aliases and pins retain their keys.
ALTER TABLE content_dashboard_config
  DROP CONSTRAINT IF EXISTS content_dashboard_config_kind_check,
  ADD CONSTRAINT content_dashboard_config_kind_check
    CHECK (kind IN ('domain','route','override','alias','pin','okr','timeline_rule'));
