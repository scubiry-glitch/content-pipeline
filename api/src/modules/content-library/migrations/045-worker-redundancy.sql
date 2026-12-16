-- G1. Keep existing instances and leases. Never backfill a guessed machine identity.
ALTER TABLE dispatch_workers DROP CONSTRAINT IF EXISTS dispatch_workers_worker_check;
ALTER TABLE dispatch_workers ADD CONSTRAINT dispatch_workers_worker_check
 CHECK (worker IN ('volcano-beijing','laptop-worker','local-mac','cloud-worker-14','vm46'));
ALTER TABLE dispatch_workers ADD COLUMN IF NOT EXISTS machine text,
 ADD COLUMN IF NOT EXISTS build text, ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false;
ALTER TABLE IF EXISTS mn_runs ADD COLUMN IF NOT EXISTS stage_cache jsonb;
