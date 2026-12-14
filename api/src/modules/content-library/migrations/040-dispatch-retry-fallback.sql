-- Unified dispatch retry + worker fallback + local-mac registration (migration 040).
-- Idempotent; keeps dispatch_workers / dispatch_tasks / content_infographic_jobs RLS policies intact.

ALTER TABLE dispatch_workers DROP CONSTRAINT IF EXISTS dispatch_workers_worker_check;
ALTER TABLE dispatch_workers ADD CONSTRAINT dispatch_workers_worker_check
  CHECK (worker IN ('volcano-beijing', 'laptop-worker', 'local-mac'));

ALTER TABLE dispatch_tasks DROP CONSTRAINT IF EXISTS dispatch_tasks_task_check;
ALTER TABLE dispatch_tasks ADD CONSTRAINT dispatch_tasks_task_check
  CHECK (task IN ('review', 'enrich', 'document', 'excerpt', 'writing', 'art', 'infographic'));

ALTER TABLE dispatch_tasks
  ADD COLUMN IF NOT EXISTS attempts int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts int NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS failed_workers jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE IF EXISTS content_infographic_jobs
  ADD COLUMN IF NOT EXISTS preferred_worker text,
  ADD COLUMN IF NOT EXISTS attempts int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts int NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS failed_workers jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_worker text;

DO $$
BEGIN
  IF to_regclass('content_infographic_jobs') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS content_infographic_jobs_retry_idx
      ON content_infographic_jobs (workspace_id, status, next_retry_at, created_at)
      WHERE status = 'queued';
  END IF;
END $$;
