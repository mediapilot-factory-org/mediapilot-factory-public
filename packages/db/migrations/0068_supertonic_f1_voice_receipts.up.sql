-- Keep the existing function identities used by the provider constraints and trigger.
-- Reuse the native unique attempt, deferred winner, and no-external-cost checks.
LOCK TABLE provider_runs IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE provider_runs ADD COLUMN local_audio_checkpoint jsonb;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_supertonic_checkpoint_0068 CHECK (
  CASE WHEN provider_type='TTS_NATIVE' AND provider_name='supertonic-f1' AND status='SUCCEEDED' THEN
    COALESCE(CASE WHEN jsonb_typeof(local_audio_checkpoint)='object'
      AND jsonb_typeof(local_audio_checkpoint->'timepoints')='array'
      AND jsonb_typeof(local_audio_checkpoint->'sizeBytes')='number'
      AND local_audio_checkpoint->>'sizeBytes' ~ '^[1-9][0-9]{0,7}$'
      THEN local_audio_checkpoint - ARRAY['objectKey','sizeBytes','timepoints'] = '{}'::jsonb
        AND local_audio_checkpoint->>'objectKey' =
          'workspaces/' || workspace_id || '/productions/' || production_run_id || '/native-voice-checkpoints/' || id || '.wav'
        AND (local_audio_checkpoint->>'sizeBytes')::int BETWEEN 45 AND 34603008
        AND jsonb_array_length(local_audio_checkpoint->'timepoints') BETWEEN 1 AND 200
      ELSE false END, false)
  ELSE local_audio_checkpoint IS NULL END
);

CREATE OR REPLACE FUNCTION provider_run_piper_internal_valid(value provider_runs)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
    value.provider_type = 'TTS_NATIVE'
    AND value.operation = 'media.generate_voice'
    AND (
      (value.provider_name = 'piper-siwis' AND value.model_name = 'fr_FR-siwis-medium'
        AND value.metadata->>'voiceConfigVersion' = 'voice-config-fr-siwis-qualification-v1'
        AND value.metadata->>'engineVersion' = '1.8.0'
        AND value.metadata->>'modelSha256' = 'b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef')
      OR (value.provider_name = 'supertonic-f1' AND value.model_name = 'supertonic-3-f1'
        AND value.metadata->>'voiceConfigVersion' = 'voice-config-fr-supertonic-f1-v1'
        AND value.metadata->>'engineVersion' = '2.0.3'
        AND value.metadata->>'modelSha256' = '82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427')
    )
    AND value.production_run_id IS NOT NULL AND value.audio_master_generation_id IS NOT NULL
    AND value.external_request_id IS NULL AND value.input_units IS NULL AND value.output_units IS NULL
    AND value.metadata ?& ARRAY['correlationId','generationId','scriptVersionId','voiceConfigVersion',
      'voiceConfigHash','ssmlHash','startAuthorizationHash','engineVersion','modelSha256',
      'inputCharacters','attemptNumber','maxAttempts']
    AND value.metadata - ARRAY['correlationId','generationId','scriptVersionId','voiceConfigVersion',
      'voiceConfigHash','ssmlHash','startAuthorizationHash','engineVersion','modelSha256',
      'inputCharacters','attemptNumber','maxAttempts'] = '{}'::jsonb
    AND value.metadata->>'voiceConfigHash' ~ '^[0-9a-f]{64}$'
    AND value.metadata->>'ssmlHash' ~ '^[0-9a-f]{64}$'
    AND value.metadata->>'startAuthorizationHash' ~ '^[0-9a-f]{64}$'
    AND jsonb_typeof(value.metadata->'attemptNumber') = 'number'
    AND jsonb_typeof(value.metadata->'maxAttempts') = 'number'
    AND jsonb_typeof(value.metadata->'inputCharacters') = 'number'
    AND CASE WHEN value.metadata->>'attemptNumber' ~ '^[1-9][0-9]{0,2}$'
      AND value.metadata->>'maxAttempts' ~ '^[1-9][0-9]{0,2}$'
      AND value.metadata->>'inputCharacters' ~ '^[1-9][0-9]{0,4}$'
      THEN (value.metadata->>'attemptNumber')::int <= (value.metadata->>'maxAttempts')::int
        AND (value.metadata->>'inputCharacters')::int <= 40000 ELSE false END
    AND (
      (value.status = 'STARTED' AND value.input_characters IS NULL AND value.billable_characters IS NULL
        AND value.cost_estimate_minor IS NULL AND value.latency_ms IS NULL AND value.finished_at IS NULL
        AND value.error_classification IS NULL AND value.error_code IS NULL
        AND value.local_audio_sha256 IS NULL AND value.local_audio_duration_ms IS NULL)
      OR (value.status = 'SUCCEEDED' AND value.cost_estimate_minor = 0 AND value.billable_characters = 0
        AND value.input_characters::text = value.metadata->>'inputCharacters'
        AND value.latency_ms IS NOT NULL AND value.finished_at IS NOT NULL
        AND value.error_classification IS NULL AND value.error_code IS NULL
        AND value.local_audio_sha256 ~ '^[0-9a-f]{64}$' AND value.local_audio_duration_ms > 0)
      OR (value.status = 'FAILED' AND value.cost_estimate_minor = 0 AND value.billable_characters = 0
        AND value.input_characters::text = value.metadata->>'inputCharacters'
        AND value.latency_ms IS NOT NULL AND value.finished_at IS NOT NULL
        AND value.error_classification IS NOT NULL AND value.error_code IS NOT NULL
        AND value.local_audio_sha256 IS NULL AND value.local_audio_duration_ms IS NULL)
    ), false);
$$;

CREATE OR REPLACE FUNCTION enforce_piper_provider_run_authority_0063z()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'STARTED' OR NOT EXISTS (
    SELECT 1 FROM audio_master_generations generation
    JOIN production_runs production ON production.id=generation.production_run_id
      AND production.workspace_id=generation.workspace_id
    JOIN story_approved_kickoff_receipts receipt ON receipt.id=production.kickoff_receipt_id
      AND receipt.workspace_id=production.workspace_id AND receipt.channel_profile_id=production.channel_profile_id
      AND receipt.story_id=production.story_id
    JOIN production_start_authorizations grant_row ON grant_row.kickoff_receipt_id=receipt.id
    WHERE generation.id=NEW.audio_master_generation_id AND generation.status='CREATING'
      AND generation.workspace_id=NEW.workspace_id AND generation.production_run_id=NEW.production_run_id
      AND generation.id::text=NEW.metadata->>'generationId'
      AND generation.script_version_id::text=NEW.metadata->>'scriptVersionId'
      AND generation.correlation_id::text=NEW.metadata->>'correlationId'
      AND generation.correlation_id=receipt.correlation_id
      AND generation.voice_config_version=NEW.metadata->>'voiceConfigVersion'
      AND generation.voice_config_content_hash=NEW.metadata->>'voiceConfigHash'
      AND generation.ssml_hash=NEW.metadata->>'ssmlHash'
      AND generation.input_characters::text=NEW.metadata->>'inputCharacters'
      AND grant_row.authorization_hash=NEW.metadata->>'startAuthorizationHash'
      AND (
        (NEW.provider_name='piper-siwis' AND generation.voice_profile_key='piper-siwis-fr-v1'
          AND grant_row.evidence#>'{command,voiceQualification}' = '{"schemaVersion":"piper-siwis-qualification.v1","profileKey":"piper-siwis-fr-v1","use":"INTERNAL_QUALIFICATION","voiceConfigVersion":"voice-config-fr-siwis-qualification-v1"}'::jsonb)
        OR (NEW.provider_name='supertonic-f1' AND generation.voice_profile_key='supertonic-f1-fr-v1'
          AND generation.attempt_number::text=NEW.metadata->>'attemptNumber'
          AND generation.provider_run_id IS NULL AND generation.lease_expires_at>clock_timestamp()
          AND grant_row.evidence#>'{command,voiceQualification}' = '{"schemaVersion":"supertonic-f1-qualification.v1","profileKey":"supertonic-f1-fr-v1","use":"COMMERCIAL_NARRATION","voiceConfigVersion":"voice-config-fr-supertonic-f1-v1"}'::jsonb)
      )
  ) THEN
    RAISE EXCEPTION 'Native voice ProviderRun requires its exact frozen qualification and creating Audio Master';
  END IF;
  RETURN NEW;
END;
$$;
