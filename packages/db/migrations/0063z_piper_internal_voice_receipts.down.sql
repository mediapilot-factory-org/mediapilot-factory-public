LOCK TABLE production_start_authorizations, provider_runs IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM provider_runs WHERE provider_type='TTS_NATIVE') OR EXISTS (
    SELECT 1 FROM production_start_authorizations WHERE evidence->'command' ? 'voiceQualification'
  ) THEN RAISE EXCEPTION '0063z rollback refuses to remove frozen Piper authority or consumption receipts'; END IF;
END $$;

DROP TRIGGER cost_ledger_reject_piper_cost_0063z ON cost_ledger_entries;
DROP TRIGGER provider_runs_piper_winner_0063z ON provider_runs;
DROP TRIGGER provider_runs_piper_authority_0063z ON provider_runs;
DROP FUNCTION reject_piper_external_cost_0063z();
DROP FUNCTION enforce_piper_success_winner_0063z();
DROP FUNCTION enforce_piper_provider_run_authority_0063z();
DROP INDEX provider_runs_piper_generation_attempt_0063z;
ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_local_audio_scope_0063z;

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_valid_0015 CHECK (((provider_type = 'EDITORIAL_IMPORT' AND provider_name IN ('codex-editorial-import','chatgpt-editorial-import')
 AND model_name = 'external-model-unattested' AND operation = 'script.generate-version'
 AND status = 'SUCCEEDED' AND production_run_id IS NULL AND audio_master_generation_id IS NULL
 AND input_units IS NULL AND output_units IS NULL AND input_characters IS NULL AND billable_characters IS NULL
 AND cost_estimate_minor IS NULL AND external_request_id IS NULL AND latency_ms = 0
 AND error_classification IS NULL AND error_code IS NULL AND finished_at IS NOT NULL
 AND metadata->>'origin' = 'EDITORIAL_IMPORT' AND metadata->>'contentHash' ~ '^[0-9a-f]{64}$'
 AND metadata->>'inputHash' ~ '^[0-9a-f]{64}$' AND metadata->>'correlationId' IS NOT NULL
 AND metadata->>'promptVersion' IS NOT NULL AND metadata->>'claimId' IS NOT NULL) IS TRUE) OR (provider_type IN ('LLM', 'TTS', 'PLATFORM')));

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_scope_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_scope_valid_0015 CHECK (((provider_type = 'EDITORIAL_IMPORT' AND provider_name IN ('codex-editorial-import','chatgpt-editorial-import')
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
      )));

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_state_valid;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_state_valid CHECK (((provider_type = 'EDITORIAL_IMPORT' AND provider_name IN ('codex-editorial-import','chatgpt-editorial-import')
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
  ));

CREATE OR REPLACE FUNCTION enforce_audio_master_provider_run_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.provider_run_id IS NULL THEN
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

DROP FUNCTION provider_run_piper_internal_valid(provider_runs);
ALTER TABLE provider_runs DROP COLUMN local_audio_sha256, DROP COLUMN local_audio_duration_ms;
