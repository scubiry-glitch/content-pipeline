-- No bulk rewrite. Preserve the terms seen before the first G6 event replay.
ALTER TABLE mn_commitments ADD COLUMN IF NOT EXISTS execution_origin jsonb;
