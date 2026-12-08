-- A4.7 金标准范例表（并入 QC 漂移校验与历史趋势，幂等 + FORCE RLS）
CREATE TABLE IF NOT EXISTS content_gold_standards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('storyline', 'document', 'synthesis')),
  target_id TEXT NOT NULL,
  title TEXT NOT NULL,
  expected_score NUMERIC(3, 2) CHECK (expected_score IS NULL OR (expected_score >= 0 AND expected_score <= 5)),
  expected_tier TEXT CHECK (expected_tier IS NULL OR expected_tier IN ('high', 'mid', 'low')),
  rubric_notes TEXT,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, kind, target_id)
);

ALTER TABLE content_gold_standards ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_gold_standards FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'content_gold_standards'
      AND policyname = 'content_gold_standards_ws_isolation'
  ) THEN
    CREATE POLICY content_gold_standards_ws_isolation
      ON content_gold_standards
      USING (
        current_setting('app.workspace_id', true) IS NOT NULL
        AND current_setting('app.workspace_id', true) <> ''
        AND workspace_id::text = current_setting('app.workspace_id', true)
      )
      WITH CHECK (
        current_setting('app.workspace_id', true) IS NOT NULL
        AND current_setting('app.workspace_id', true) <> ''
        AND workspace_id::text = current_setting('app.workspace_id', true)
      );
  END IF;
END $$;
