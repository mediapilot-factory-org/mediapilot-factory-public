-- PostgreSQL 0014 cannot represent S6-007 financial evidence, so rollback
-- removes managed TTS ProviderRun, Cost Ledger, and quota data while preserving
-- historical TTS costs that predate provider associations.

DROP TRIGGER IF EXISTS
  provider_runs_tts_financial_evidence_complete_0015
  ON provider_runs;
DROP TRIGGER IF EXISTS
  cost_ledger_entries_tts_financial_evidence_complete_0015
  ON cost_ledger_entries;
DROP FUNCTION IF EXISTS
  enforce_terminal_tts_financial_evidence();
DROP FUNCTION IF EXISTS
  enforce_tts_base_cost_financial_evidence();
DROP FUNCTION IF EXISTS
  assert_tts_financial_evidence_complete(uuid, uuid);

DROP TRIGGER IF EXISTS
  audio_master_generations_provider_run_protected
  ON audio_master_generations;
DROP FUNCTION IF EXISTS
  protect_audio_master_provider_run_link();

DROP TRIGGER IF EXISTS
  audio_master_generations_provider_run_consistent
  ON audio_master_generations;
DROP FUNCTION IF EXISTS
  enforce_audio_master_provider_run_link();

DROP TRIGGER IF EXISTS
  audio_master_generations_protected
  ON audio_master_generations;

UPDATE audio_master_generations AS generation
SET provider_run_id = NULL
WHERE provider_run_id IN (
  SELECT id
  FROM provider_runs
  WHERE provider_type = 'TTS'
);

CREATE TRIGGER audio_master_generations_protected
  BEFORE UPDATE OR DELETE
  ON audio_master_generations
  FOR EACH ROW
  EXECUTE FUNCTION protect_audio_master_generation();

DROP TRIGGER IF EXISTS
  tts_quota_allocations_immutable
  ON tts_quota_allocations;
DROP FUNCTION IF EXISTS
  protect_tts_quota_allocation();
DROP TRIGGER IF EXISTS
  tts_quota_allocations_relations_consistent
  ON tts_quota_allocations;
DROP FUNCTION IF EXISTS
  enforce_tts_quota_allocation_relations();
DROP TABLE IF EXISTS tts_quota_allocations;

DROP TRIGGER IF EXISTS
  tts_quota_period_counters_protected
  ON tts_quota_period_counters;
DROP FUNCTION IF EXISTS
  protect_tts_quota_period_counter();
DROP TABLE IF EXISTS tts_quota_period_counters;

DROP TRIGGER IF EXISTS
  cost_ledger_entries_tts_base_protected
  ON cost_ledger_entries;
DROP FUNCTION IF EXISTS
  protect_tts_cost_ledger_entry();

DROP TRIGGER IF EXISTS
  cost_ledger_entries_confirmed_protected
  ON cost_ledger_entries;

DELETE FROM cost_ledger_entries AS cost
WHERE EXISTS (
  SELECT 1
  FROM provider_runs AS provider_run
  WHERE provider_run.id = cost.provider_run_id
    AND provider_run.workspace_id = cost.workspace_id
    AND provider_run.provider_type = 'TTS'
);

CREATE TRIGGER cost_ledger_entries_confirmed_protected
  BEFORE UPDATE OR DELETE
  ON cost_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION protect_confirmed_cost_ledger_entry();

DROP TRIGGER IF EXISTS
  provider_runs_terminal_protected
  ON provider_runs;

DELETE FROM provider_runs
WHERE provider_type = 'TTS';

DROP TRIGGER IF EXISTS
  provider_runs_tts_relations_consistent
  ON provider_runs;
DROP FUNCTION IF EXISTS
  enforce_tts_provider_run_relations();

ALTER TABLE audio_master_generations
  DROP CONSTRAINT IF EXISTS
    audio_master_generations_provider_workspace_fk_0015;
DROP INDEX IF EXISTS
  audio_master_generations_provider_run_unique_0015;
ALTER TABLE audio_master_generations
  DROP COLUMN IF EXISTS provider_run_id;

ALTER TABLE cost_ledger_entries
  DROP CONSTRAINT IF EXISTS
    cost_ledger_entries_tts_scope_valid_0015;

DROP TRIGGER
  cost_ledger_entries_provider_run_consistent
  ON cost_ledger_entries;

CREATE OR REPLACE FUNCTION enforce_provider_run_cost_relation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  linked_provider_type text;
BEGIN
  IF NEW.provider_run_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT provider_type
  INTO linked_provider_type
  FROM provider_runs
  WHERE id = NEW.provider_run_id
    AND workspace_id = NEW.workspace_id;

  IF linked_provider_type IS NULL THEN
    RAISE EXCEPTION
      'Cost ledger entry and ProviderRun must belong to the same workspace';
  END IF;

  IF linked_provider_type = 'LLM'
    AND NEW.cost_type <> 'LLM'
  THEN
    RAISE EXCEPTION
      'An LLM ProviderRun requires an LLM cost entry';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER
  cost_ledger_entries_provider_run_consistent
  BEFORE INSERT OR UPDATE OF
    provider_run_id,
    workspace_id,
    cost_type
  ON cost_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION
    enforce_provider_run_cost_relation();

ALTER TABLE provider_runs
  DROP CONSTRAINT IF EXISTS provider_runs_state_valid,
  DROP CONSTRAINT IF EXISTS
    provider_runs_tts_usage_matches_metadata_0015,
  DROP CONSTRAINT IF EXISTS
    provider_runs_type_scope_valid_0015,
  DROP CONSTRAINT IF EXISTS
    provider_runs_tts_characters_valid_0015,
  DROP CONSTRAINT IF EXISTS
    provider_runs_type_valid_0015,
  DROP CONSTRAINT IF EXISTS
    provider_runs_audio_master_workspace_fk_0015,
  DROP CONSTRAINT IF EXISTS
    provider_runs_production_workspace_fk_0015;

CREATE OR REPLACE FUNCTION protect_provider_run()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION
      'Provider runs cannot be deleted';
  END IF;

  IF OLD.status <> 'STARTED' THEN
    RAISE EXCEPTION
      'A terminal ProviderRun cannot be modified';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.provider_type IS DISTINCT FROM OLD.provider_type
    OR NEW.provider_name IS DISTINCT FROM OLD.provider_name
    OR NEW.model_name IS DISTINCT FROM OLD.model_name
    OR NEW.operation IS DISTINCT FROM OLD.operation
    OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
    OR NEW.metadata IS DISTINCT FROM OLD.metadata
    OR NEW.started_at IS DISTINCT FROM OLD.started_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION
      'ProviderRun identity and request metadata are immutable';
  END IF;

  IF NEW.status = 'STARTED' THEN
    RAISE EXCEPTION
      'A ProviderRun update must finalize the run';
  END IF;

  RETURN NEW;
END;
$$;

ALTER TABLE provider_runs
  DROP COLUMN IF EXISTS billable_characters,
  DROP COLUMN IF EXISTS input_characters,
  DROP COLUMN IF EXISTS audio_master_generation_id,
  DROP COLUMN IF EXISTS production_run_id,
  ALTER COLUMN model_name SET NOT NULL;

ALTER TABLE provider_runs
  ADD CONSTRAINT provider_runs_state_valid
  CHECK (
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
  );

CREATE TRIGGER provider_runs_terminal_protected
  BEFORE UPDATE OR DELETE
  ON provider_runs
  FOR EACH ROW
  EXECUTE FUNCTION protect_provider_run();

ALTER TABLE cost_ledger_entries
  DROP CONSTRAINT IF EXISTS
    cost_ledger_entries_id_workspace_unique_0015;

ALTER TABLE production_runs
  DROP CONSTRAINT IF EXISTS
    production_runs_id_workspace_unique_0015;

DROP FUNCTION IF EXISTS provider_run_tts_metadata_valid(jsonb);
