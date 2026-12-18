CREATE TABLE provider_runs (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  provider_type text NOT NULL,
  provider_name text NOT NULL,
  model_name text NOT NULL,
  operation text NOT NULL,
  request_fingerprint text NOT NULL,
  status text NOT NULL,
  external_request_id text,
  input_units bigint,
  output_units bigint,
  latency_ms bigint,
  cost_estimate_minor bigint,
  error_classification text,
  error_code text,
  metadata jsonb NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT provider_runs_pkey
    PRIMARY KEY (id),

  CONSTRAINT provider_runs_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT provider_runs_id_workspace_unique
    UNIQUE (id, workspace_id),

  CONSTRAINT provider_runs_type_not_blank
    CHECK (btrim(provider_type) <> ''),

  CONSTRAINT provider_runs_provider_not_blank
    CHECK (btrim(provider_name) <> ''),

  CONSTRAINT provider_runs_model_not_blank
    CHECK (btrim(model_name) <> ''),

  CONSTRAINT provider_runs_operation_not_blank
    CHECK (btrim(operation) <> ''),

  CONSTRAINT provider_runs_fingerprint_valid
    CHECK (
      request_fingerprint ~ '^[0-9a-f]{64}$'
    ),

  CONSTRAINT provider_runs_status_valid
    CHECK (
      status IN (
        'STARTED',
        'SUCCEEDED',
        'FAILED',
        'UNKNOWN'
      )
    ),

  CONSTRAINT provider_runs_external_request_not_blank
    CHECK (
      external_request_id IS NULL
      OR btrim(external_request_id) <> ''
    ),

  CONSTRAINT provider_runs_input_units_valid
    CHECK (
      input_units IS NULL
      OR input_units >= 0
    ),

  CONSTRAINT provider_runs_output_units_valid
    CHECK (
      output_units IS NULL
      OR output_units >= 0
    ),

  CONSTRAINT provider_runs_latency_valid
    CHECK (
      latency_ms IS NULL
      OR latency_ms >= 0
    ),

  CONSTRAINT provider_runs_cost_estimate_valid
    CHECK (
      cost_estimate_minor IS NULL
      OR cost_estimate_minor >= 0
    ),

  CONSTRAINT provider_runs_error_classification_not_blank
    CHECK (
      error_classification IS NULL
      OR btrim(error_classification) <> ''
    ),

  CONSTRAINT provider_runs_error_code_not_blank
    CHECK (
      error_code IS NULL
      OR btrim(error_code) <> ''
    ),

  CONSTRAINT provider_runs_metadata_object
    CHECK (
      jsonb_typeof(metadata) = 'object'
    ),

  CONSTRAINT provider_runs_finished_after_started
    CHECK (
      finished_at IS NULL
      OR finished_at >= started_at
    ),

  CONSTRAINT provider_runs_unknown_classification
    CHECK (
      status <> 'UNKNOWN'
      OR error_classification = 'UNKNOWN_RESULT'
    ),

  CONSTRAINT provider_runs_state_valid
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
          (
            input_units IS NULL
            AND output_units IS NULL
          )
          OR
          (
            input_units IS NOT NULL
            AND output_units IS NOT NULL
          )
        )
        AND latency_ms IS NOT NULL
        AND cost_estimate_minor IS NOT NULL
        AND finished_at IS NOT NULL
      )
    )
);

CREATE INDEX provider_runs_workspace_started_idx
  ON provider_runs (
    workspace_id,
    started_at DESC
  );

CREATE INDEX provider_runs_provider_started_idx
  ON provider_runs (
    provider_type,
    provider_name,
    model_name,
    started_at DESC
  );

CREATE INDEX provider_runs_status_started_idx
  ON provider_runs (
    status,
    started_at
  );

CREATE INDEX provider_runs_request_fingerprint_idx
  ON provider_runs (
    request_fingerprint
  );

CREATE FUNCTION protect_provider_run()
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

CREATE TRIGGER provider_runs_terminal_protected
  BEFORE UPDATE OR DELETE
  ON provider_runs
  FOR EACH ROW
  EXECUTE FUNCTION protect_provider_run();

ALTER TABLE cost_ledger_entries
  ADD CONSTRAINT
    cost_ledger_entries_provider_run_workspace_fk
  FOREIGN KEY (
    provider_run_id,
    workspace_id
  )
  REFERENCES provider_runs (
    id,
    workspace_id
  )
  ON UPDATE RESTRICT
  ON DELETE RESTRICT;

CREATE FUNCTION
  enforce_provider_run_cost_relation()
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

CREATE UNIQUE INDEX
  cost_ledger_entries_provider_run_unique
  ON cost_ledger_entries (provider_run_id)
  WHERE provider_run_id IS NOT NULL
    AND status IN (
      'ESTIMATED',
      'CONFIRMED'
    );

ALTER TABLE script_versions
  DROP CONSTRAINT
    script_versions_provider_reserved;

ALTER TABLE script_versions
  ADD CONSTRAINT
    script_versions_provider_run_fk
  FOREIGN KEY (provider_run_id)
  REFERENCES provider_runs (id)
  ON UPDATE RESTRICT
  ON DELETE RESTRICT;

CREATE UNIQUE INDEX
  script_versions_provider_run_unique
  ON script_versions (provider_run_id)
  WHERE provider_run_id IS NOT NULL;

CREATE FUNCTION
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

CREATE TRIGGER
  script_versions_provider_run_consistent
  BEFORE INSERT OR UPDATE OF
    story_id,
    provider_run_id
  ON script_versions
  FOR EACH ROW
  EXECUTE FUNCTION
    enforce_script_version_provider_run_relation();