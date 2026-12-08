-- A weekly answer belongs to its workspace as well as its author.
ALTER TABLE ceo_balcony_reflections DROP CONSTRAINT IF EXISTS ceo_balcony_reflections_user_id_week_start_prism_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS ceo_reflection_workspace_week
  ON ceo_balcony_reflections (workspace_id,user_id,week_start,prism_id);
