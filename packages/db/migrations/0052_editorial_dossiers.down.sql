-- Fail closed rather than erase dossier, budget or reconciliation evidence.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM editorial_generation_claims) OR EXISTS(SELECT 1 FROM editorial_dossiers)
 OR EXISTS(SELECT 1 FROM editorial_fallback_authorizations)
 OR EXISTS(SELECT 1 FROM provider_runs WHERE provider_type='EDITORIAL_IMPORT') THEN
 RAISE EXCEPTION '0052 rollback requires explicit archival of editorial evidence'; END IF;
END $$;
DROP TRIGGER editorial_import_cost_guard ON cost_ledger_entries;
DROP FUNCTION prevent_editorial_import_cost();
DROP TRIGGER editorial_import_claim_guard ON provider_runs;
DROP FUNCTION enforce_editorial_import_claim();
DROP INDEX editorial_import_claim_unique;
DROP TABLE editorial_generation_claims;
DROP TABLE editorial_fallback_authorizations;
DROP TABLE editorial_dossiers;
ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_valid_0015 CHECK (provider_type IN ('LLM', 'TTS', 'PLATFORM'));
ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_scope_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_scope_valid_0015 CHECK ((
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
      ));
ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_state_valid;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_state_valid CHECK (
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
  );

CREATE OR REPLACE FUNCTION
  enforce_script_version_provider_run_relation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.provider_run_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM provider_runs AS provider_run
      INNER JOIN stories AS story
        ON story.id = NEW.story_id
      WHERE provider_run.id =
        NEW.provider_run_id
        AND provider_run.workspace_id =
          story.workspace_id
        AND provider_run.provider_type =
          'LLM'
        AND provider_run.status =
          'SUCCEEDED'
    )
  THEN
    RAISE EXCEPTION
      'ScriptVersion and successful ProviderRun must belong to the same workspace';
  END IF;

  RETURN NEW;
END;
$$;
