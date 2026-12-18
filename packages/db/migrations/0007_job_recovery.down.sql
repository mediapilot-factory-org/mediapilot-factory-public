DROP INDEX IF EXISTS job_attempts_reconstructible_idx;

DROP TRIGGER job_attempts_identity_immutable
  ON job_attempts;

CREATE OR REPLACE FUNCTION
  prevent_job_attempt_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.step_run_id IS DISTINCT FROM OLD.step_run_id
    OR NEW.job_id IS DISTINCT FROM OLD.job_id
    OR NEW.queue_name IS DISTINCT FROM OLD.queue_name
    OR NEW.attempt_number
      IS DISTINCT FROM OLD.attempt_number
  THEN
    RAISE EXCEPTION
      'A job attempt identity cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER job_attempts_identity_immutable
BEFORE UPDATE OF
  step_run_id,
  job_id,
  queue_name,
  attempt_number
ON job_attempts
FOR EACH ROW
EXECUTE FUNCTION prevent_job_attempt_identity_change();

ALTER TABLE job_attempts
  DROP CONSTRAINT
    job_attempts_replay_authorization_valid,
  DROP CONSTRAINT
    job_attempts_recovery_policy_valid,
  DROP CONSTRAINT
    job_attempts_job_payload_valid,
  DROP COLUMN replay_authorized_at,
  DROP COLUMN recovery_policy,
  DROP COLUMN job_payload;
