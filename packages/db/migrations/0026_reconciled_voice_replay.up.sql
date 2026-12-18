ALTER TABLE step_runs
  ADD COLUMN reconciled_replay_count integer NOT NULL DEFAULT 0;

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_reconciled_replay_count_valid
    CHECK (reconciled_replay_count BETWEEN 0 AND 1),
  ADD CONSTRAINT step_runs_reconciled_replay_voice_only
    CHECK (
      reconciled_replay_count = 0
      OR step_key = 'media.generate_voice'
    );

ALTER TABLE step_runs
  DROP CONSTRAINT step_runs_attempts_within_limit;

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_attempts_within_limit
    CHECK (
      attempt_count <=
        max_attempts + manual_retry_count + reconciled_replay_count
    );

DROP TRIGGER step_runs_transition_valid ON step_runs;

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
    AND OLD.reconciled_replay_count = 0
    AND NEW.reconciled_replay_count = 1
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

CREATE TRIGGER step_runs_transition_valid
BEFORE UPDATE OF
  status, attempt_count, manual_retry_count,
  reconciled_replay_count, lease_owner, lease_expires_at,
  error_code, error_details
ON step_runs
FOR EACH ROW
EXECUTE FUNCTION enforce_step_run_transition();CREATE OR REPLACE FUNCTION protect_final_job_attempt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('COMPLETED', 'FAILED', 'STALLED') THEN
    IF OLD.status = 'FAILED'
      AND OLD.recovery_policy = 'RECONCILE_BEFORE_REPLAY'
      AND NEW.status = OLD.status
      AND NEW.worker_id IS NOT DISTINCT FROM OLD.worker_id
      AND NEW.started_at IS NOT DISTINCT FROM OLD.started_at
      AND NEW.finished_at IS NOT DISTINCT FROM OLD.finished_at
      AND NEW.error_code IS NOT DISTINCT FROM OLD.error_code
      AND NEW.metrics IS NOT DISTINCT FROM OLD.metrics
      AND OLD.replay_authorized_at IS NULL
      AND NEW.replay_authorized_at IS NOT NULL
      AND NEW.reconciliation_evidence IS NOT NULL
      AND NEW.reconciled_by IS NOT NULL
      AND NEW.reconciled_at = NEW.replay_authorized_at
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION
      'A final job attempt cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;CREATE OR REPLACE FUNCTION protect_audio_master_generation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  reconciled_replay boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Audio Master generations cannot be deleted';
  END IF;

  reconciled_replay :=
    OLD.status = 'INVALID'
    AND OLD.invalid_code = 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
    AND NEW.status = 'CREATING'
    AND OLD.artifact_id IS NULL
    AND NEW.artifact_id IS NULL
    AND OLD.provider_run_id IS NULL
    AND NEW.provider_run_id IS NULL
    AND OLD.provider_request_id IS NULL
    AND NEW.provider_request_id IS NULL
    AND OLD.manifest_json IS NULL
    AND NEW.manifest_json IS NULL
    AND NEW.invalid_at IS NULL
    AND NEW.invalid_code IS NULL
    AND NEW.ready_at IS NULL
    AND NEW.lease_owner IS NOT NULL
    AND NEW.lease_expires_at IS NOT NULL
    AND NEW.attempt_number = OLD.attempt_number + 1;  IF OLD.status = 'READY'
    OR (OLD.status = 'INVALID' AND NOT reconciled_replay)
  THEN
    RAISE EXCEPTION
      'A terminal Audio Master generation cannot be modified';
  END IF;

  IF reconciled_replay
    AND EXISTS (
      SELECT 1
      FROM provider_runs
      WHERE audio_master_generation_id = OLD.id
    )
  THEN
    RAISE EXCEPTION
      'An Audio Master with provider evidence cannot be replayed as NO_PROVIDER_CALL';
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
    OR NEW.voice_profile_key IS DISTINCT FROM OLD.voice_profile_key    OR NEW.ssml_builder_version IS DISTINCT FROM OLD.ssml_builder_version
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
      (OLD.status = 'CREATING' AND NEW.status IN ('READY', 'INVALID'))
      OR reconciled_replay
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