-- Writing is optional. A laptop on the original 037 schema can continue updating source_revision
-- without having to know about these fields. Stale leases never match a revised card.
ALTER TABLE cl_moments
  ADD COLUMN IF NOT EXISTS writing_revision char(64),
  ADD COLUMN IF NOT EXISTS writing_catalog char(64),
  ADD COLUMN IF NOT EXISTS writing_state text CHECK (writing_state IN ('leased','written','local')),
  ADD COLUMN IF NOT EXISTS writing_lease uuid,
  ADD COLUMN IF NOT EXISTS writing_attempts smallint NOT NULL DEFAULT 0 CHECK (writing_attempts BETWEEN 0 AND 3),
  ADD COLUMN IF NOT EXISTS writing_due_at timestamptz;
