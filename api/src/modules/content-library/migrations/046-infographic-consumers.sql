-- Retired copies may still issue raw UPDATEs. A skipped claim returns no payload.
CREATE OR REPLACE FUNCTION cl_check_infographic_consumer() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF NEW.status='running' AND NOT EXISTS (
    SELECT 1 FROM dispatch_workers w
     WHERE w.workspace_id=NEW.workspace_id AND w.worker=NEW.claimed_by
       AND w.worker IN ('local-mac','laptop-worker','volcano-beijing')
       AND 'infographic'=ANY(w.features) AND NOT w.paused
       AND w.heartbeat>clock_timestamp()-interval '90 seconds'
  ) THEN
    RETURN NULL;
  END IF;
  -- Pre-dispatch sweepers bypassed retries and marked any timed-out job terminal.
  IF TG_OP='UPDATE' AND OLD.status='running' AND NEW.status='failed'
     AND NEW.attempts=OLD.attempts AND NEW.attempts<NEW.max_attempts
     AND NEW.error_message LIKE '远程出图超时%' THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER cl_infographic_consumer
BEFORE INSERT OR UPDATE OF status,claimed_by ON content_infographic_jobs
FOR EACH ROW EXECUTE FUNCTION cl_check_infographic_consumer();
