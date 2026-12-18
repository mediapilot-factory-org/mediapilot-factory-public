ALTER TABLE step_runs
  ADD COLUMN manual_retry_count integer NOT NULL DEFAULT 0;

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_manual_retry_count_valid
    CHECK (manual_retry_count >= 0);

ALTER TABLE step_runs
  DROP CONSTRAINT step_runs_attempts_within_limit,
  DROP CONSTRAINT step_runs_timestamps_consistent;

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_attempts_within_limit
    CHECK (
      attempt_count <= max_attempts + manual_retry_count
    ),
  ADD CONSTRAINT step_runs_timestamps_consistent
    CHECK (
      (
        status = 'BLOCKED'
        AND error_code IS NULL
        AND started_at IS NULL
        AND finished_at IS NULL
      )
      OR
      (
        status = 'BLOCKED'
        AND error_code IS NOT NULL
        AND started_at IS NOT NULL
        AND finished_at IS NOT NULL
      )
      OR
      (
        status = 'QUEUED'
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

DROP TRIGGER step_runs_transition_valid ON step_runs;

CREATE OR REPLACE FUNCTION enforce_step_run_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  automatic_retry boolean;
  manual_retry boolean;
  dependency_unblock boolean;
BEGIN
  automatic_retry :=
    OLD.status = 'FAILED'
    AND NEW.status = 'QUEUED'
    AND OLD.error_details ->> 'retryable' = 'true'
    AND OLD.attempt_count < OLD.max_attempts
    AND NEW.manual_retry_count = OLD.manual_retry_count;

  manual_retry :=
    OLD.status IN ('FAILED', 'BLOCKED')
    AND NEW.status = 'QUEUED'
    AND OLD.error_code IS NOT NULL
    AND OLD.error_details ->> 'retryable' = 'false'
    AND NEW.manual_retry_count = OLD.manual_retry_count + 1
    AND NEW.error_details ->> 'manualRetryPending' = 'true';

  dependency_unblock :=
    OLD.status = 'BLOCKED'
    AND NEW.status = 'QUEUED'
    AND OLD.error_code IS NULL
    AND NEW.manual_retry_count = OLD.manual_retry_count;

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

  IF NEW.manual_retry_count IS DISTINCT FROM OLD.manual_retry_count
    AND NOT manual_retry
  THEN
    RAISE EXCEPTION
      'manual_retry_count can only increment during a targeted retry';
  END IF;

  IF NEW.status = OLD.status THEN
    IF OLD.status = 'RUNNING'
      AND NEW.lease_owner IS DISTINCT FROM OLD.lease_owner
    THEN
      IF OLD.lease_expires_at > now() THEN
        RAISE EXCEPTION
          'A running step lease owner cannot change before expiry';
      END IF;

      IF NEW.lease_owner IS NULL
        OR NEW.lease_expires_at <= now()
      THEN
        RAISE EXCEPTION
          'An expired step recovery requires a valid new lease';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  IF NOT (
    dependency_unblock
    OR automatic_retry
    OR manual_retry
    OR (
      OLD.status = 'QUEUED'
      AND NEW.status IN ('RUNNING', 'CANCELED')
    )
    OR (
      OLD.status = 'RUNNING'
      AND NEW.status IN (
        'SUCCEEDED',
        'FAILED',
        'BLOCKED',
        'WAITING_REVIEW',
        'QUEUED'
      )
    )
    OR (
      OLD.status = 'WAITING_REVIEW'
      AND NEW.status IN (
        'SUCCEEDED',
        'FAILED',
        'CANCELED'
      )
    )
    OR (
      OLD.status = 'FAILED'
      AND NEW.status = 'CANCELED'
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
      'BLOCKED',
      'WAITING_REVIEW'
    )
    AND OLD.lease_expires_at <= now()
  THEN
    RAISE EXCEPTION
      'A step cannot be finalized with an expired lease';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER step_runs_transition_valid
BEFORE UPDATE OF
  status,
  attempt_count,
  manual_retry_count,
  lease_owner,
  lease_expires_at,
  error_code,
  error_details
ON step_runs
FOR EACH ROW
EXECUTE FUNCTION enforce_step_run_transition();

CREATE INDEX step_runs_dead_letter_idx
  ON step_runs (
    workflow_run_id,
    status,
    finished_at DESC,
    id DESC
  )
  WHERE status IN ('FAILED', 'BLOCKED')
    AND error_code IS NOT NULL
    AND error_details ->> 'retryable' = 'false';
