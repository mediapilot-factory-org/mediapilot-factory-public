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

CREATE OR REPLACE FUNCTION protect_audio_master_generation()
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
    AND NEW.attempt_number = OLD.attempt_number + 1;

  IF OLD.status = 'READY'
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
    AND NOT (
      OLD.attempt_number BETWEEN 1 AND 2
      AND OLD.attempt_number = (
        SELECT count(*)
        FROM provider_runs AS count_provider
        WHERE count_provider.audio_master_generation_id = OLD.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM provider_runs AS provider
        WHERE provider.audio_master_generation_id = OLD.id
          AND NOT EXISTS (
            SELECT 1
            FROM job_attempts AS attempt
            WHERE attempt.step_run_id = OLD.step_run_id
              AND attempt.attempt_number BETWEEN 1 AND OLD.attempt_number
              AND attempt.attempt_number::text =
                provider.metadata ->> 'attemptNumber'
              AND attempt.attempt_number::text =
                provider.metadata ->> 'maxAttempts'
              AND attempt.status = 'FAILED'
              AND attempt.replay_authorized_at IS NOT NULL
              AND attempt.reconciliation_evidence ->> 'outcome' =
                'PARTIAL_PROVIDER_EFFECT_NON_REUSABLE'
              AND attempt.reconciliation_evidence #>>
                '{providerEvidence,providerRunId}' = provider.id::text
              AND attempt.reconciliation_evidence #>>
                '{providerEvidence,externalEvidence,source}' =
                'GOOGLE_CLOUD_MONITORING'
              AND attempt.reconciliation_evidence #>>
                '{providerEvidence,externalEvidence,service}' =
                'texttospeech.googleapis.com'
              AND attempt.reconciliation_evidence #>>
                '{providerEvidence,externalEvidence,method}' =
                'google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech'
              AND attempt.reconciliation_evidence #>>
                '{providerEvidence,externalEvidence,providerRunId}' =
                provider.id::text
              AND attempt.reconciliation_evidence #>>
                '{providerEvidence,externalEvidence,observedRequestCount}' = '1'
              AND attempt.reconciliation_evidence #>>
                '{providerEvidence,externalEvidence,successfulRequestCount}' = '1'
              AND provider.status = 'UNKNOWN'
              AND provider.external_request_id IS NULL
              AND provider.input_characters IS NULL
              AND provider.billable_characters IS NULL
              AND provider.error_classification = 'UNKNOWN_RESULT'
              AND provider.error_code = 'TTS_PROVIDER_UNTYPED_ERROR'
          )
      )
    )
  THEN
    RAISE EXCEPTION
      'Audio Master provider evidence is not authorized for reconciled replay';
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
