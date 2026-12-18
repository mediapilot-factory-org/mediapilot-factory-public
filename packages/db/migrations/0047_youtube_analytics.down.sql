DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM analytics_snapshots) OR EXISTS(SELECT 1 FROM youtube_analytics_collections)
    OR EXISTS(SELECT 1 FROM provider_runs WHERE provider_type='PLATFORM')
    THEN RAISE EXCEPTION 'Cannot roll back 0047 with durable analytics history'; END IF;
END $$;
DROP TABLE analytics_snapshots;
DROP FUNCTION enforce_analytics_snapshot();
DROP TABLE youtube_analytics_collections;
DROP FUNCTION enforce_youtube_analytics_collection();
DROP FUNCTION protect_analytics_truncate();

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_valid_0015 CHECK (provider_type IN ('LLM', 'TTS'));

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_scope_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_scope_valid_0015 CHECK (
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
    );

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_state_valid;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_state_valid CHECK (
    (
      provider_type = 'LLM'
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
