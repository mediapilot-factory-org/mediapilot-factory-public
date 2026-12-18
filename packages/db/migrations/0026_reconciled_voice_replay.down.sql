DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM step_runs
    WHERE reconciled_replay_count <> 0
  ) THEN
    RAISE EXCEPTION
      'Cannot roll back reconciled voice replay after durable replay consumption';
  END IF;
END;
$$;
DROP TRIGGER step_runs_transition_valid ON step_runs;

ALTER TABLE step_runs
  DROP CONSTRAINT step_runs_attempts_within_limit,
  DROP CONSTRAINT step_runs_reconciled_replay_voice_only,
  DROP CONSTRAINT step_runs_reconciled_replay_count_valid;

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_attempts_within_limit
    CHECK (attempt_count <= max_attempts + manual_retry_count);

ALTER TABLE step_runs DROP COLUMN reconciled_replay_count;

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


CREATE OR REPLACE FUNCTION protect_final_job_attempt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN (
    'COMPLETED',
    'FAILED',
    'STALLED'
  )
  THEN
    RAISE EXCEPTION
      'A final job attempt cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;


CREATE OR REPLACE FUNCTION protect_audio_master_generation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Audio Master generations cannot be deleted';
  END IF;

  IF OLD.status IN ('READY', 'INVALID') THEN
    RAISE EXCEPTION
      'A terminal Audio Master generation cannot be modified';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
    OR NEW.workflow_run_id IS DISTINCT FROM OLD.workflow_run_id
    OR NEW.step_run_id IS DISTINCT FROM OLD.step_run_id
    OR NEW.script_version_id IS DISTINCT FROM OLD.script_version_id
    OR NEW.generation_key IS DISTINCT FROM OLD.generation_key
    OR NEW.voice_config_version IS DISTINCT FROM OLD.voice_config_version
    OR NEW.voice_config_content_hash IS DISTINCT FROM OLD.voice_config_content_hash
    OR NEW.voice_profile_key IS DISTINCT FROM OLD.voice_profile_key
    OR NEW.ssml_builder_version IS DISTINCT FROM OLD.ssml_builder_version
    OR NEW.ssml_hash IS DISTINCT FROM OLD.ssml_hash
    OR NEW.input_characters IS DISTINCT FROM OLD.input_characters
    OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION
      'Audio Master generation identity is immutable';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
    AND NOT (
      OLD.status = 'CREATING'
      AND NEW.status IN ('READY', 'INVALID')
    )
  THEN
    RAISE EXCEPTION
      'Invalid Audio Master generation transition: % -> %',
      OLD.status,
      NEW.status;
  END IF;

  RETURN NEW;
END;
$$;

