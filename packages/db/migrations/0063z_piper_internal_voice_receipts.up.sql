ALTER TABLE provider_runs
  ADD COLUMN local_audio_sha256 text,
  ADD COLUMN local_audio_duration_ms bigint;

CREATE FUNCTION provider_run_piper_internal_valid(value provider_runs)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
    value.provider_type = 'TTS_NATIVE'
    AND value.provider_name = 'piper-siwis'
    AND value.operation = 'media.generate_voice'
    AND value.model_name = 'fr_FR-siwis-medium'
    AND value.production_run_id IS NOT NULL AND value.audio_master_generation_id IS NOT NULL
    AND value.external_request_id IS NULL AND value.input_units IS NULL AND value.output_units IS NULL
    AND value.metadata ?& ARRAY['correlationId','generationId','scriptVersionId','voiceConfigVersion',
      'voiceConfigHash','ssmlHash','startAuthorizationHash','engineVersion','modelSha256',
      'inputCharacters','attemptNumber','maxAttempts']
    AND value.metadata - ARRAY['correlationId','generationId','scriptVersionId','voiceConfigVersion',
      'voiceConfigHash','ssmlHash','startAuthorizationHash','engineVersion','modelSha256',
      'inputCharacters','attemptNumber','maxAttempts'] = '{}'::jsonb
    AND value.metadata->>'voiceConfigVersion' = 'voice-config-fr-siwis-qualification-v1'
    AND value.metadata->>'engineVersion' = '1.8.0'
    AND value.metadata->>'modelSha256' = 'b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef'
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

-- Historical provider contracts below are unchanged. The one additional branch
-- admits only the native Piper scope and its bounded consumption receipt.
ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_valid_0015 CHECK ((((provider_type = 'EDITORIAL_IMPORT' AND provider_name IN ('codex-editorial-import','chatgpt-editorial-import')
 AND model_name = 'external-model-unattested' AND operation = 'script.generate-version'
 AND status = 'SUCCEEDED' AND production_run_id IS NULL AND audio_master_generation_id IS NULL
 AND input_units IS NULL AND output_units IS NULL AND input_characters IS NULL AND billable_characters IS NULL
 AND cost_estimate_minor IS NULL AND external_request_id IS NULL AND latency_ms = 0
 AND error_classification IS NULL AND error_code IS NULL AND finished_at IS NOT NULL
 AND metadata->>'origin' = 'EDITORIAL_IMPORT' AND metadata->>'contentHash' ~ '^[0-9a-f]{64}$'
 AND metadata->>'inputHash' ~ '^[0-9a-f]{64}$' AND metadata->>'correlationId' IS NOT NULL
 AND metadata->>'promptVersion' IS NOT NULL AND metadata->>'claimId' IS NOT NULL) IS TRUE) OR (provider_type IN ('LLM', 'TTS', 'PLATFORM'))) OR provider_run_piper_internal_valid(provider_runs));

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_scope_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_scope_valid_0015 CHECK ((((provider_type = 'EDITORIAL_IMPORT' AND provider_name IN ('codex-editorial-import','chatgpt-editorial-import')
 AND model_name = 'external-model-unattested' AND operation = 'script.generate-version'
 AND status = 'SUCCEEDED' AND production_run_id IS NULL AND audio_master_generation_id IS NULL
 AND input_units IS NULL AND output_units IS NULL AND input_characters IS NULL AND billable_characters IS NULL
 AND cost_estimate_minor IS NULL AND external_request_id IS NULL AND latency_ms = 0
 AND error_classification IS NULL AND error_code IS NULL AND finished_at IS NOT NULL
 AND metadata->>'origin' = 'EDITORIAL_IMPORT' AND metadata->>'contentHash' ~ '^[0-9a-f]{64}$'
 AND metadata->>'inputHash' ~ '^[0-9a-f]{64}$' AND metadata->>'correlationId' IS NOT NULL
 AND metadata->>'promptVersion' IS NOT NULL AND metadata->>'claimId' IS NOT NULL) IS TRUE) OR ((
      (
        provider_type = 'LLM'
        AND model_name IS NOT NULL
        AND btrim(model_name) <> ''
        AND production_run_id IS NULL
        AND audio_master_generation_id IS NULL
        AND input_characters IS NULL
        AND billable_characters IS NULL
      )
      OR
      (
        provider_type = 'TTS'
        AND model_name IS NULL
        AND production_run_id IS NOT NULL
        AND audio_master_generation_id IS NOT NULL
        AND input_units IS NULL
        AND output_units IS NULL
        AND provider_run_tts_metadata_valid(metadata)
      )
    ) OR (
        provider_type = 'PLATFORM'
        AND provider_name = 'google-youtube'
        AND model_name IS NOT NULL
        AND model_name = 'analytics-v2'
        AND operation = 'youtube.analytics.collect'
        AND production_run_id IS NULL
        AND audio_master_generation_id IS NULL
        AND input_characters IS NULL
        AND billable_characters IS NULL
      ))) OR provider_run_piper_internal_valid(provider_runs));

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_state_valid;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_state_valid CHECK ((((provider_type = 'EDITORIAL_IMPORT' AND provider_name IN ('codex-editorial-import','chatgpt-editorial-import')
 AND model_name = 'external-model-unattested' AND operation = 'script.generate-version'
 AND status = 'SUCCEEDED' AND production_run_id IS NULL AND audio_master_generation_id IS NULL
 AND input_units IS NULL AND output_units IS NULL AND input_characters IS NULL AND billable_characters IS NULL
 AND cost_estimate_minor IS NULL AND external_request_id IS NULL AND latency_ms = 0
 AND error_classification IS NULL AND error_code IS NULL AND finished_at IS NOT NULL
 AND metadata->>'origin' = 'EDITORIAL_IMPORT' AND metadata->>'contentHash' ~ '^[0-9a-f]{64}$'
 AND metadata->>'inputHash' ~ '^[0-9a-f]{64}$' AND metadata->>'correlationId' IS NOT NULL
 AND metadata->>'promptVersion' IS NOT NULL AND metadata->>'claimId' IS NOT NULL) IS TRUE) OR (
    (
      provider_type IN ('LLM', 'PLATFORM')
      AND (
        (
          status = 'STARTED'
          AND external_request_id IS NULL
          AND input_units IS NULL
          AND output_units IS NULL
          AND latency_ms IS NULL
          AND cost_estimate_minor IS NULL
          AND error_classification IS NULL
          AND error_code IS NULL
          AND finished_at IS NULL
        )
        OR
        (
          status = 'SUCCEEDED'
          AND input_units IS NOT NULL
          AND output_units IS NOT NULL
          AND latency_ms IS NOT NULL
          AND cost_estimate_minor IS NOT NULL
          AND error_classification IS NULL
          AND error_code IS NULL
          AND finished_at IS NOT NULL
        )
        OR
        (
          status IN ('FAILED', 'UNKNOWN')
          AND (
            (input_units IS NULL AND output_units IS NULL)
            OR
            (input_units IS NOT NULL AND output_units IS NOT NULL)
          )
          AND latency_ms IS NOT NULL
          AND cost_estimate_minor IS NOT NULL
          AND finished_at IS NOT NULL
        )
      )
    )
    OR
    (
      provider_type = 'TTS'
      AND input_units IS NULL
      AND output_units IS NULL
      AND (
        (
          status = 'STARTED'
          AND input_characters IS NULL
          AND billable_characters IS NULL
          AND external_request_id IS NULL
          AND latency_ms IS NULL
          AND cost_estimate_minor IS NULL
          AND error_classification IS NULL
          AND error_code IS NULL
          AND finished_at IS NULL
        )
        OR
        (
          status = 'SUCCEEDED'
          AND input_characters IS NOT NULL
          AND billable_characters IS NOT NULL
          AND latency_ms IS NOT NULL
          AND cost_estimate_minor IS NOT NULL
          AND error_classification IS NULL
          AND error_code IS NULL
          AND finished_at IS NOT NULL
        )
        OR
        (
          status IN ('FAILED', 'UNKNOWN')
          AND (
            (input_characters IS NULL AND billable_characters IS NULL)
            OR
            (input_characters IS NOT NULL AND billable_characters IS NOT NULL)
          )
          AND latency_ms IS NOT NULL
          AND cost_estimate_minor IS NOT NULL
          AND finished_at IS NOT NULL
        )
      )
    )
  )) OR provider_run_piper_internal_valid(provider_runs));
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_local_audio_scope_0063z CHECK (
  provider_type = 'TTS_NATIVE' OR (local_audio_sha256 IS NULL AND local_audio_duration_ms IS NULL)
);

CREATE UNIQUE INDEX provider_runs_piper_generation_attempt_0063z
  ON provider_runs (audio_master_generation_id, (metadata->>'attemptNumber'))
  WHERE provider_type = 'TTS_NATIVE';

CREATE FUNCTION enforce_piper_provider_run_authority_0063z()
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
      AND generation.voice_profile_key='piper-siwis-fr-v1'
      AND generation.voice_config_content_hash=NEW.metadata->>'voiceConfigHash'
      AND generation.ssml_hash=NEW.metadata->>'ssmlHash'
      AND generation.input_characters::text=NEW.metadata->>'inputCharacters'
      AND grant_row.authorization_hash=NEW.metadata->>'startAuthorizationHash'
      AND grant_row.evidence#>'{command,voiceQualification}' = '{"schemaVersion":"piper-siwis-qualification.v1","profileKey":"piper-siwis-fr-v1","use":"INTERNAL_QUALIFICATION","voiceConfigVersion":"voice-config-fr-siwis-qualification-v1"}'::jsonb
  ) THEN
    RAISE EXCEPTION 'Piper ProviderRun requires its exact frozen internal qualification and creating Audio Master';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER provider_runs_piper_authority_0063z BEFORE INSERT ON provider_runs
  FOR EACH ROW WHEN (NEW.provider_type = 'TTS_NATIVE') EXECUTE FUNCTION enforce_piper_provider_run_authority_0063z();

CREATE FUNCTION enforce_piper_success_winner_0063z()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM audio_master_generations WHERE id=NEW.audio_master_generation_id
      AND workspace_id=NEW.workspace_id AND production_run_id=NEW.production_run_id AND provider_run_id=NEW.id
  ) THEN
    RAISE EXCEPTION 'A successful Piper ProviderRun must be the winning Audio Master ProviderRun';
  END IF;
  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER provider_runs_piper_winner_0063z AFTER UPDATE ON provider_runs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.provider_type='TTS_NATIVE' AND NEW.status='SUCCEEDED') EXECUTE FUNCTION enforce_piper_success_winner_0063z();

CREATE FUNCTION reject_piper_external_cost_0063z()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_runs WHERE id=NEW.provider_run_id AND workspace_id=NEW.workspace_id
    AND provider_type='TTS_NATIVE') THEN
    RAISE EXCEPTION 'Piper native consumption is evidenced by its ProviderRun outside the cost ledger';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cost_ledger_reject_piper_cost_0063z BEFORE INSERT OR UPDATE OF provider_run_id,workspace_id ON cost_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION reject_piper_external_cost_0063z();

CREATE OR REPLACE FUNCTION enforce_audio_master_provider_run_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.provider_run_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM provider_runs AS native
    WHERE native.id=NEW.provider_run_id AND native.workspace_id=NEW.workspace_id
      AND native.provider_type='TTS_NATIVE' AND native.status='SUCCEEDED'
      AND native.production_run_id=NEW.production_run_id AND native.audio_master_generation_id=NEW.id
  ) THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM provider_runs AS provider_run
    INNER JOIN tts_quota_allocations AS allocation
      ON allocation.provider_run_id = provider_run.id
      AND allocation.workspace_id = provider_run.workspace_id
      AND allocation.production_run_id =
        provider_run.production_run_id
      AND allocation.audio_master_generation_id = NEW.id
    WHERE provider_run.id = NEW.provider_run_id
      AND provider_run.workspace_id = NEW.workspace_id
      AND provider_run.provider_type = 'TTS'
      AND provider_run.status = 'SUCCEEDED'
      AND provider_run.production_run_id = NEW.production_run_id
      AND provider_run.audio_master_generation_id = NEW.id
  ) THEN
    RAISE EXCEPTION
      'Audio Master provider link requires its successful TTS financial allocation';
  END IF;

  RETURN NEW;
END;
$$;
