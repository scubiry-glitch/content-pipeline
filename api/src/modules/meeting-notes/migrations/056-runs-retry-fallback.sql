-- mn_runs retry + worker fallback tracking (covers module='mn' and module='ceo').
-- Idempotent.

ALTER TABLE mn_runs
  ADD COLUMN IF NOT EXISTS preferred_worker text,
  ADD COLUMN IF NOT EXISTS retry_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_retries int NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS failed_workers jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_mn_runs_retry_queue
  ON mn_runs (module, state, next_retry_at, created_at ASC)
  WHERE state = 'queued';
