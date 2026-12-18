DROP INDEX IF EXISTS step_runs_dead_letter_idx;

DROP TRIGGER IF EXISTS step_runs_transition_valid ON step_runs;
DROP FUNCTION IF EXISTS enforce_step_run_transition();

UPDATE step_runs
SET status = 'FAILED'
WHERE status = 'BLOCKED'
  AND error_code IS NOT NULL;

UPDATE step_runs
SET
  max_attempts = GREATEST(
    max_attempts,
    attempt_count + CASE
      WHEN status = 'QUEUED'
        AND error_details ->> 'manualRetryPending' = 'true'
      THEN 1
      ELSE 0
    END
  ),
  error_code = CASE
    WHEN status = 'QUEUED' THEN NULL
    ELSE error_code
  END,
  error_details = CASE
    WHEN status = 'QUEUED' THEN NULL
    ELSE error_details
  END;

ALTER TABLE step_runs
  DROP CONSTRAINT step_runs_attempts_within_limit,
  DROP CONSTRAINT step_runs_timestamps_consistent,
  DROP CONSTRAINT step_runs_manual_retry_count_valid,
  DROP COLUMN manual_retry_count;

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_attempts_within_limit
    CHECK (attempt_count <= max_attempts),
  ADD CONSTRAINT step_runs_timestamps_consistent
    CHECK (
      (
        status IN ('BLOCKED', 'QUEUED')
        AND started_at IS NULL
        AND finished_at IS NULL
      )
      OR
      (
        status IN ('RUNNING', 'WAITING_REVIEW')
        AND started_at IS NOT NULL
        AND finished_at IS NULL
      )
      OR
      (
        status IN (
          'SUCCEEDED',
          'FAILED',
          'SKIPPED',
          'CANCELED'
        )
        AND finished_at IS NOT NULL
      )
    );

CREATE FUNCTION enforce_step_run_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'QUEUED'
    AND NEW.status = 'RUNNING'
  THEN
    IF NEW.attempt_count <> OLD.attempt_count + 1 THEN
      RAISE EXCEPTION
        'Starting a step must increment attempt_count by one';
    END IF;

    IF NEW.lease_expires_at <= now() THEN
      RAISE EXCEPTION
        'A new step lease must expire in the future';
    END IF;
  ELSIF NEW.attempt_count IS DISTINCT FROM OLD.attempt_count THEN
    RAISE EXCEPTION
      'attempt_count can only change when QUEUED becomes RUNNING';
  END IF;

  IF NEW.status = OLD.status THEN
    IF OLD.status = 'RUNNING'
      AND NEW.lease_owner IS DISTINCT FROM OLD.lease_owner
    THEN
      RAISE EXCEPTION
        'A running step lease owner cannot change';
    END IF;

    RETURN NEW;
  END IF;

  IF NOT (
    (
      OLD.status = 'BLOCKED'
      AND NEW.status = 'QUEUED'
    )
    OR
    (
      OLD.status = 'QUEUED'
      AND NEW.status IN ('RUNNING', 'CANCELED')
    )
    OR
    (
      OLD.status = 'RUNNING'
      AND NEW.status IN (
        'SUCCEEDED',
        'FAILED',
        'WAITING_REVIEW',
        'QUEUED'
      )
    )
    OR
    (
      OLD.status = 'WAITING_REVIEW'
      AND NEW.status IN (
        'SUCCEEDED',
        'FAILED',
        'CANCELED'
      )
    )
    OR
    (
      OLD.status = 'FAILED'
      AND NEW.status IN ('QUEUED', 'CANCELED')
    )
  )
  THEN
    RAISE EXCEPTION
      'Invalid step run transition: % -> %',
      OLD.status,
      NEW.status;
  END IF;

  IF OLD.status = 'RUNNING'
    AND NEW.status = 'QUEUED'
    AND OLD.lease_expires_at > now()
  THEN
    RAISE EXCEPTION
      'A running step can only be requeued after lease expiry';
  END IF;

  IF OLD.status = 'RUNNING'
    AND NEW.status IN (
      'SUCCEEDED',
      'FAILED',
      'WAITING_REVIEW'
    )
    AND OLD.lease_expires_at <= now()
  THEN
    RAISE EXCEPTION
      'A step cannot be finalized with an expired lease';
  END IF;

  IF OLD.status = 'FAILED'
    AND NEW.status = 'QUEUED'
    AND OLD.attempt_count >= OLD.max_attempts
  THEN
    RAISE EXCEPTION
      'A failed step cannot be retried after max_attempts';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER step_runs_transition_valid
BEFORE UPDATE OF
  status,
  attempt_count,
  lease_owner,
  lease_expires_at
ON step_runs
FOR EACH ROW
EXECUTE FUNCTION enforce_step_run_transition();
