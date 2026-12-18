-- Fail closed: 0030 cannot roll back after any fourth voice recovery authority is retained.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM step_runs
    WHERE step_key = 'media.generate_voice'
      AND reconciled_replay_count = 3
  ) OR EXISTS (
    SELECT 1
    FROM job_attempts
    WHERE reconciliation_evidence ->> 'outcome' =
      'PROVIDER_SUCCESS_BYTES_IRRECOVERABLE'
  ) THEN
    RAISE EXCEPTION
      'Cannot roll back 0030 while fourth voice recovery evidence exists';
  END IF;
END;
$$;

ALTER TABLE step_runs
  DROP CONSTRAINT step_runs_reconciled_replay_count_valid;

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_reconciled_replay_count_valid
    CHECK (reconciled_replay_count BETWEEN 0 AND 2);

CREATE OR REPLACE FUNCTION enforce_step_run_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE  automatic_retry boolean;
  manual_retry boolean;
  dependency_unblock boolean;
  reconciled_replay boolean;
BEGIN
  automatic_retry :=
    OLD.status = 'FAILED'
    AND NEW.status = 'QUEUED'
    AND OLD.error_details ->> 'retryable' = 'true'
    AND OLD.attempt_count < OLD.max_attempts
    AND NEW.manual_retry_count = OLD.manual_retry_count
    AND NEW.reconciled_replay_count = OLD.reconciled_replay_count;

  manual_retry :=
    OLD.status IN ('FAILED', 'BLOCKED')
    AND NEW.status = 'QUEUED'
    AND OLD.error_code IS NOT NULL
    AND OLD.error_details ->> 'retryable' = 'false'
    AND NEW.manual_retry_count = OLD.manual_retry_count + 1
    AND NEW.reconciled_replay_count = OLD.reconciled_replay_count
    AND NEW.error_details ->> 'manualRetryPending' = 'true';

  dependency_unblock :=
    OLD.status = 'BLOCKED'
    AND NEW.status = 'QUEUED'
    AND OLD.error_code IS NULL
    AND NEW.manual_retry_count = OLD.manual_retry_count
    AND NEW.reconciled_replay_count = OLD.reconciled_replay_count;  reconciled_replay :=
    OLD.status = 'BLOCKED'
    AND NEW.status = 'QUEUED'
    AND OLD.step_key = 'media.generate_voice'
    AND OLD.error_code = 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
    AND OLD.error_details ->> 'retryable' = 'false'
    AND OLD.reconciled_replay_count BETWEEN 0 AND 1
    AND OLD.attempt_count = OLD.reconciled_replay_count + 1
    AND NEW.reconciled_replay_count = OLD.reconciled_replay_count + 1
    AND NEW.manual_retry_count = OLD.manual_retry_count
    AND NEW.error_details ->> 'reconciledReplayPending' = 'true';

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
  END IF;  IF NEW.manual_retry_count IS DISTINCT FROM OLD.manual_retry_count
    AND NOT manual_retry
  THEN
    RAISE EXCEPTION
      'manual_retry_count can only increment during a targeted retry';
  END IF;

  IF NEW.reconciled_replay_count IS DISTINCT FROM OLD.reconciled_replay_count
    AND NOT reconciled_replay
  THEN
    RAISE EXCEPTION
      'reconciled_replay_count can only increment after a safe voice reconciliation';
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
  END IF;  IF NOT (
    dependency_unblock
    OR automatic_retry
    OR manual_retry
    OR reconciled_replay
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
      AND NEW.status IN ('SUCCEEDED', 'FAILED', 'CANCELED')
    )
    OR (
      OLD.status = 'FAILED'
      AND NEW.status = 'CANCELED'
    )
  )
  THEN
    RAISE EXCEPTION
      'Invalid step run transition: % -> %', OLD.status, NEW.status;
  END IF;  IF OLD.status = 'RUNNING'
    AND NEW.status = 'QUEUED'
    AND OLD.lease_expires_at > now()
  THEN
    RAISE EXCEPTION
      'A running step can only be requeued after lease expiry';
  END IF;

  IF OLD.status = 'RUNNING'
    AND NEW.status IN (
      'SUCCEEDED', 'FAILED', 'BLOCKED', 'WAITING_REVIEW'
    )
    AND OLD.lease_expires_at <= now()
  THEN
    RAISE EXCEPTION
      'A step cannot be finalized with an expired lease';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION protect_audio_master_provider_run_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.provider_run_id IS NOT NULL THEN
      RAISE EXCEPTION
        'Audio Master generation must be inserted without a ProviderRun winner';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.provider_run_id IS DISTINCT FROM OLD.provider_run_id THEN
    IF OLD.provider_run_id IS NULL
      AND NEW.provider_run_id IS NOT NULL
      AND OLD.status = 'CREATING'
      AND NEW.status = 'CREATING'
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION
      'Audio Master ProviderRun winner can be linked once while CREATING';
  END IF;

  RETURN NEW;
END;
$$;
