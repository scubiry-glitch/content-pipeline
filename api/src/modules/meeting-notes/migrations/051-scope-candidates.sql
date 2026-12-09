-- ADR-006 身份统一 · 阶段 3：registry 新增 kind='scope'（role: project / client / topic）。
-- 会议纪要 mn_scopes（聚合容器）经 external_key='mn_scope:<uuid>' 挂入 registry；
-- mn_scopes 表结构与 L2 runs 引用全部不动（治理层与运行层解耦）。
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='kernel_registry_entries'::regclass
      AND conname='kernel_registry_entries_kind_check' AND position('scope' in pg_get_constraintdef(oid))>0) THEN
    ALTER TABLE kernel_registry_entries DROP CONSTRAINT IF EXISTS kernel_registry_entries_kind_check;
    ALTER TABLE kernel_registry_entries ADD CONSTRAINT kernel_registry_entries_kind_check CHECK(kind IN ('entity','axis','topic','scope'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS mn_scope_extractions (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  meeting_id uuid NOT NULL,
  fingerprint text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  names jsonb,
  PRIMARY KEY (workspace_id, meeting_id)
);
CREATE TABLE IF NOT EXISTS mn_scope_candidate_reviews (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  entry_id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('project','client')),
  evidence uuid[] NOT NULL,
  parent_id uuid REFERENCES mn_scopes(id) ON DELETE SET NULL,
  decision text CHECK (decision IN ('create','alias','theme','reject')),
  FOREIGN KEY (workspace_id,entry_id) REFERENCES kernel_registry_entries(workspace_id,id)
);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['mn_scope_extractions','mn_scope_candidate_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('DROP POLICY IF EXISTS ws_isolation ON %I', tab);
    EXECUTE format('CREATE POLICY ws_isolation ON %I USING (workspace_id::text=current_setting(''app.workspace_id'',true))', tab);
  END LOOP;
END $$;
