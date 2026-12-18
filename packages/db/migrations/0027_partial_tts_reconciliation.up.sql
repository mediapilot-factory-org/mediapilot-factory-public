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
      SELECT 1 FROM provider_runs
      WHERE audio_master_generation_id = OLD.id
    )
    AND NOT EXISTS (
      SELECT 1
      FROM job_attempts AS attempt
      JOIN provider_runs AS provider
        ON provider.audio_master_generation_id = OLD.id
      WHERE attempt.step_run_id = OLD.step_run_id
        AND attempt.attempt_number = OLD.attempt_number
        AND attempt.status = 'FAILED'
        AND attempt.replay_authorized_at IS NOT NULL
        AND attempt.reconciliation_evidence ->> 'outcome' =
          'PARTIAL_PROVIDER_EFFECT_NON_REUSABLE'
        AND attempt.reconciliation_evidence #>> '{providerEvidence,providerRunId}' =
          provider.id::text
        AND attempt.reconciliation_evidence #>> '{providerEvidence,externalEvidence,source}' =
          'GOOGLE_CLOUD_MONITORING'
        AND provider.status = 'UNKNOWN'
        AND provider.external_request_id IS NULL
        AND provider.input_characters IS NULL
        AND provider.billable_characters IS NULL
        AND provider.error_classification = 'UNKNOWN_RESULT'
        AND provider.error_code = 'TTS_PROVIDER_UNTYPED_ERROR'
        AND 1 = (
          SELECT count(*) FROM provider_runs AS count_provider
          WHERE count_provider.audio_master_generation_id = OLD.id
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
