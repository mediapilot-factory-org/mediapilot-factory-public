-- ADR-031. Existing API constraints are retained verbatim in the second branch.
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

CREATE TABLE editorial_dossiers (
 target_key text PRIMARY KEY CHECK(target_key ~ '^[0-9a-f]{64}$'),
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
 story_id uuid NOT NULL REFERENCES stories(id) ON DELETE RESTRICT,
 target jsonb NOT NULL CHECK(jsonb_typeof(target)='object'),
 dossier jsonb NOT NULL CHECK(jsonb_typeof(dossier)='object'),
 content_hash text NOT NULL CHECK(content_hash ~ '^[0-9a-f]{64}$'),
 editorial_id text NOT NULL, revision integer NOT NULL CHECK(revision>=1),
 imported_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 imported_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,editorial_id,revision)
);
CREATE TABLE editorial_fallback_authorizations (
 target_key text PRIMARY KEY CHECK(target_key ~ '^[0-9a-f]{64}$'),
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
 story_id uuid NOT NULL REFERENCES stories(id) ON DELETE RESTRICT,
 target jsonb NOT NULL CHECK(jsonb_typeof(target)='object'),
 maximum_minor bigint NOT NULL CHECK(maximum_minor>0 AND maximum_minor<=9007199254740991),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 authorized_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 authorized_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE editorial_generation_claims (
 id uuid PRIMARY KEY,
 target_key text NOT NULL UNIQUE CHECK(target_key ~ '^[0-9a-f]{64}$'),
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
 story_id uuid NOT NULL REFERENCES stories(id) ON DELETE RESTRICT,
 target jsonb NOT NULL CHECK(jsonb_typeof(target)='object'),
 route text NOT NULL CHECK(route IN ('IMPORT','OPENAI_API')),
 reason text NOT NULL CHECK(reason IN ('PRIORITY_PRESENT','PRIORITY_ABSENT','PRIORITY_INVALID')),
 reserved_minor bigint NOT NULL CHECK(reserved_minor>=0 AND reserved_minor<=9007199254740991),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 content_hash text CHECK(content_hash ~ '^[0-9a-f]{64}$'),
 status text NOT NULL CHECK(status IN ('CLAIMED','COMPLETE','BLOCKED')),
 script_version_id uuid REFERENCES script_versions(id) ON DELETE RESTRICT,
 dossier jsonb CHECK(dossier IS NULL OR jsonb_typeof(dossier)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((status='COMPLETE' AND script_version_id IS NOT NULL AND dossier IS NOT NULL)
   OR (status IN ('CLAIMED','BLOCKED') AND script_version_id IS NULL AND dossier IS NULL)),
 CHECK((route='IMPORT' AND reserved_minor=0 AND content_hash IS NOT NULL)
   OR (route='OPENAI_API' AND content_hash IS NULL))
);

CREATE UNIQUE INDEX editorial_import_claim_unique ON provider_runs((metadata->>'claimId')) WHERE provider_type='EDITORIAL_IMPORT';
CREATE FUNCTION enforce_editorial_import_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.provider_type='EDITORIAL_IMPORT' AND NOT EXISTS(
  SELECT 1 FROM editorial_generation_claims claim JOIN editorial_dossiers dossier ON dossier.target_key=claim.target_key
  WHERE claim.id::text=NEW.metadata->>'claimId' AND claim.status='CLAIMED' AND claim.route='IMPORT'
    AND claim.workspace_id=NEW.workspace_id AND dossier.content_hash=NEW.metadata->>'contentHash'
    AND claim.target->>'inputHash'=NEW.metadata->>'inputHash'
    AND claim.target->>'promptVersionId'=NEW.metadata->>'promptVersion'
    AND claim.target->>'correlationId'=NEW.metadata->>'correlationId'
 ) THEN RAISE EXCEPTION 'Editorial import requires an exact durable claim'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER editorial_import_claim_guard BEFORE INSERT ON provider_runs FOR EACH ROW EXECUTE FUNCTION enforce_editorial_import_claim();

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
        AND provider_run.provider_type IN ('LLM', 'EDITORIAL_IMPORT')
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
CREATE FUNCTION prevent_editorial_import_cost() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM provider_runs WHERE id=NEW.provider_run_id AND provider_type='EDITORIAL_IMPORT') THEN
 RAISE EXCEPTION 'Editorial imports have no API cost entry; subscription and human time are separate'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER editorial_import_cost_guard BEFORE INSERT OR UPDATE ON cost_ledger_entries FOR EACH ROW EXECUTE FUNCTION prevent_editorial_import_cost();
