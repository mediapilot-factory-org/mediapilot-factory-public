ALTER TABLE production_runs
  ADD CONSTRAINT production_runs_id_workspace_unique_0015
  UNIQUE (id, workspace_id);

ALTER TABLE cost_ledger_entries
  ADD CONSTRAINT cost_ledger_entries_id_workspace_unique_0015
  UNIQUE (id, workspace_id);

CREATE FUNCTION provider_run_tts_metadata_valid(value jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  required_keys constant text[] := ARRAY[
    'version',
    'family',
    'sku',
    'attemptNumber',
    'maxAttempts',
    'correlationId',
    'generationId',
    'scriptVersionId',
    'voiceConfigVersion',
    'voiceConfigHash',
    'ssmlHash',
    'countingPolicyId',
    'countingPolicyVersion',
    'countingPolicyHash',
    'pricingPolicyId',
    'pricingPolicyVersion',
    'pricingPolicyHash',
    'quotaPolicyId',
    'quotaPolicyVersion',
    'quotaPolicyHash',
    'inputCharacters',
    'billableCharacters'
  ]::text[];
  text_key text;
  hash_key text;
  attempt_number numeric;
  maximum_attempts numeric;
  input_characters numeric;
  billable_characters numeric;
BEGIN
  IF jsonb_typeof(value) <> 'object'
    OR NOT value ?& required_keys
    OR (SELECT count(*) FROM jsonb_object_keys(value)) <>
      cardinality(required_keys)
  THEN
    RETURN false;
  END IF;

  IF value -> 'version' <> '1'::jsonb THEN
    RETURN false;
  END IF;

  FOREACH text_key IN ARRAY ARRAY[
    'family',
    'sku',
    'correlationId',
    'generationId',
    'scriptVersionId',
    'voiceConfigVersion',
    'countingPolicyId',
    'countingPolicyVersion',
    'pricingPolicyId',
    'pricingPolicyVersion',
    'quotaPolicyId',
    'quotaPolicyVersion'
  ]::text[]
  LOOP
    IF jsonb_typeof(value -> text_key) <> 'string'
      OR btrim(value ->> text_key) = ''
      OR length(value ->> text_key) > 1024
    THEN
      RETURN false;
    END IF;
  END LOOP;

  FOREACH hash_key IN ARRAY ARRAY[
    'voiceConfigHash',
    'ssmlHash',
    'countingPolicyHash',
    'pricingPolicyHash',
    'quotaPolicyHash'
  ]::text[]
  LOOP
    IF jsonb_typeof(value -> hash_key) <> 'string'
      OR value ->> hash_key !~ '^[0-9a-f]{64}$'
    THEN
      RETURN false;
    END IF;
  END LOOP;

  IF jsonb_typeof(value -> 'attemptNumber') <> 'number'
    OR jsonb_typeof(value -> 'maxAttempts') <> 'number'
    OR value ->> 'attemptNumber' !~ '^[1-9][0-9]*$'
    OR value ->> 'maxAttempts' !~ '^[1-9][0-9]*$'
    OR jsonb_typeof(value -> 'inputCharacters') <> 'number'
    OR jsonb_typeof(value -> 'billableCharacters') <> 'number'
    OR value ->> 'inputCharacters' !~ '^(0|[1-9][0-9]*)$'
    OR value ->> 'billableCharacters' !~ '^(0|[1-9][0-9]*)$'
  THEN
    RETURN false;
  END IF;

  attempt_number := (value ->> 'attemptNumber')::numeric;
  maximum_attempts := (value ->> 'maxAttempts')::numeric;
  input_characters := (value ->> 'inputCharacters')::numeric;
  billable_characters := (value ->> 'billableCharacters')::numeric;

  IF attempt_number > 9007199254740991
    OR maximum_attempts > 9007199254740991
    OR attempt_number > maximum_attempts
    OR input_characters > 9007199254740991
    OR billable_characters > 9007199254740991
    OR billable_characters > input_characters
  THEN
    RETURN false;
  END IF;

  PERFORM (value ->> 'correlationId')::uuid;
  PERFORM (value ->> 'generationId')::uuid;
  PERFORM (value ->> 'scriptVersionId')::uuid;

  RETURN true;
EXCEPTION
  WHEN others THEN
    RETURN false;
END;
$$;

ALTER TABLE provider_runs
  ALTER COLUMN model_name DROP NOT NULL,
  ADD COLUMN production_run_id uuid,
  ADD COLUMN audio_master_generation_id uuid,
  ADD COLUMN input_characters bigint,
  ADD COLUMN billable_characters bigint,
  ADD CONSTRAINT provider_runs_production_workspace_fk_0015
    FOREIGN KEY (production_run_id, workspace_id)
    REFERENCES production_runs (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  ADD CONSTRAINT provider_runs_audio_master_workspace_fk_0015
    FOREIGN KEY (audio_master_generation_id, workspace_id)
    REFERENCES audio_master_generations (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  ADD CONSTRAINT provider_runs_type_valid_0015
    CHECK (provider_type IN ('LLM', 'TTS')),
  ADD CONSTRAINT provider_runs_tts_characters_valid_0015
    CHECK (
      input_characters IS NULL
      OR (
        input_characters >= 0
        AND billable_characters IS NOT NULL
        AND billable_characters >= 0
        AND billable_characters <= input_characters
      )
    ),
  ADD CONSTRAINT provider_runs_type_scope_valid_0015
    CHECK (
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
    ),
  ADD CONSTRAINT provider_runs_tts_usage_matches_metadata_0015
    CHECK (
      provider_type <> 'TTS'
      OR input_characters IS NULL
      OR (
        input_characters =
          (metadata ->> 'inputCharacters')::bigint
        AND billable_characters =
          (metadata ->> 'billableCharacters')::bigint
      )
    );

ALTER TABLE provider_runs
  DROP CONSTRAINT provider_runs_state_valid;

ALTER TABLE provider_runs
  ADD CONSTRAINT provider_runs_state_valid
  CHECK (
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

CREATE FUNCTION enforce_tts_provider_run_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.provider_type <> 'TTS' THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM audio_master_generations AS generation
    WHERE generation.id = NEW.audio_master_generation_id
      AND generation.workspace_id = NEW.workspace_id
      AND generation.production_run_id = NEW.production_run_id
      AND generation.status = 'CREATING'
      AND generation.id::text = NEW.metadata ->> 'generationId'
      AND generation.script_version_id::text =
        NEW.metadata ->> 'scriptVersionId'
      AND generation.correlation_id::text =
        NEW.metadata ->> 'correlationId'
      AND generation.voice_config_version =
        NEW.metadata ->> 'voiceConfigVersion'
      AND generation.voice_config_content_hash =
        NEW.metadata ->> 'voiceConfigHash'
      AND generation.ssml_hash = NEW.metadata ->> 'ssmlHash'
      AND generation.input_characters =
        (NEW.metadata ->> 'inputCharacters')::bigint
  ) THEN
    RAISE EXCEPTION
      'TTS ProviderRun must match one CREATING Audio Master generation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER provider_runs_tts_relations_consistent
  BEFORE INSERT OR UPDATE OF
    workspace_id,
    provider_type,
    production_run_id,
    audio_master_generation_id,
    metadata
  ON provider_runs
  FOR EACH ROW
  EXECUTE FUNCTION enforce_tts_provider_run_relations();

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
    OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
    OR NEW.audio_master_generation_id IS DISTINCT FROM
      OLD.audio_master_generation_id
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

ALTER TABLE cost_ledger_entries
  ADD CONSTRAINT cost_ledger_entries_tts_scope_valid_0015
  CHECK (
    cost_type <> 'TTS'
    OR (
      provider_run_id IS NOT NULL
      AND production_run_id IS NOT NULL
      AND quantity IS NOT NULL
      AND unit = 'CHARACTER'
      AND pricing_version IS NOT NULL
      AND btrim(pricing_version) <> ''
    )
  ) NOT VALID;

CREATE OR REPLACE FUNCTION enforce_provider_run_cost_relation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  linked_provider_type text;
  linked_production_run_id uuid;
  linked_status text;
BEGIN
  IF NEW.provider_run_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT provider_type, production_run_id, status
  INTO
    linked_provider_type,
    linked_production_run_id,
    linked_status
  FROM provider_runs
  WHERE id = NEW.provider_run_id
    AND workspace_id = NEW.workspace_id;

  IF linked_provider_type IS NULL THEN
    RAISE EXCEPTION
      'Cost ledger entry and ProviderRun must belong to the same workspace';
  END IF;

  IF linked_provider_type = 'LLM'
    AND (
      NEW.cost_type <> 'LLM'
      OR NEW.unit IS DISTINCT FROM 'TOKEN'
      OR NEW.production_run_id IS NOT NULL
    )
  THEN
    RAISE EXCEPTION
      'An LLM ProviderRun requires an LLM TOKEN cost without a ProductionRun';
  END IF;

  IF linked_provider_type = 'TTS'
    AND (
      linked_status NOT IN ('SUCCEEDED', 'FAILED', 'UNKNOWN')
      OR
      NEW.cost_type <> 'TTS'
      OR NEW.unit IS DISTINCT FROM 'CHARACTER'
      OR NEW.production_run_id IS DISTINCT FROM
        linked_production_run_id
      OR NEW.quantity IS NULL
      OR NEW.pricing_version IS NULL
      OR btrim(NEW.pricing_version) = ''
    )
  THEN
    RAISE EXCEPTION
      'A TTS cost requires a terminal TTS ProviderRun, CHARACTER quantity, pricing, and its ProductionRun';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER
  cost_ledger_entries_provider_run_consistent
  ON cost_ledger_entries;

CREATE TRIGGER
  cost_ledger_entries_provider_run_consistent
  BEFORE INSERT OR UPDATE OF
    provider_run_id,
    workspace_id,
    production_run_id,
    cost_type,
    amount_minor,
    currency,
    status,
    quantity,
    unit,
    pricing_version
  ON cost_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION
    enforce_provider_run_cost_relation();

CREATE FUNCTION protect_tts_cost_ledger_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.cost_type = 'TTS'
      AND OLD.provider_run_id IS NOT NULL
      AND OLD.status IN ('ESTIMATED', 'CONFIRMED')
    THEN
      RAISE EXCEPTION
        'A managed TTS base cost entry cannot be modified or deleted; create an ADJUSTMENT entry instead';
    END IF;

    RETURN OLD;
  END IF;

  IF OLD.cost_type = 'TTS'
    AND OLD.provider_run_id IS NOT NULL
  THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION
        'A managed TTS cost status is immutable';
    END IF;

    IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
      OR NEW.provider_run_id IS DISTINCT FROM OLD.provider_run_id
      OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
      OR NEW.cost_type IS DISTINCT FROM OLD.cost_type
    THEN
      RAISE EXCEPTION
        'Managed TTS cost association fields are immutable';
    END IF;

    IF OLD.status IN ('ESTIMATED', 'CONFIRMED') THEN
      RAISE EXCEPTION
        'A managed TTS base cost entry cannot be modified or deleted; create an ADJUSTMENT entry instead';
    END IF;
  END IF;

  IF NEW.cost_type = 'TTS'
    AND NEW.provider_run_id IS NOT NULL
    AND (
      NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
      OR NEW.provider_run_id IS DISTINCT FROM OLD.provider_run_id
      OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
      OR NEW.cost_type IS DISTINCT FROM OLD.cost_type
    )
  THEN
    RAISE EXCEPTION
      'Managed TTS cost association fields are immutable';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER cost_ledger_entries_tts_base_protected
  BEFORE UPDATE OR DELETE
  ON cost_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION protect_tts_cost_ledger_entry();

CREATE TABLE tts_quota_period_counters (
  quota_scope_key text NOT NULL,
  quota_period date NOT NULL,
  provider_name text NOT NULL,
  billing_family text NOT NULL,
  sku text NOT NULL,
  scope_authority text NOT NULL,
  quota_policy_id text NOT NULL,
  quota_policy_version text NOT NULL,
  quota_policy_hash text NOT NULL,
  free_characters_limit bigint NOT NULL,
  free_characters_allocated bigint NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,

  CONSTRAINT tts_quota_period_counters_pkey
    PRIMARY KEY (
      quota_scope_key,
      quota_period,
      provider_name,
      billing_family,
      sku
    ),
  CONSTRAINT tts_quota_period_counters_scope_valid
    CHECK (
      btrim(quota_scope_key) <> ''
      AND length(quota_scope_key) <= 1024
    ),
  CONSTRAINT tts_quota_period_counters_period_valid
    CHECK (
      quota_period =
        date_trunc('month', quota_period)::date
    ),
  CONSTRAINT tts_quota_period_counters_identity_valid
    CHECK (
      btrim(provider_name) <> ''
      AND length(provider_name) <= 1024
      AND btrim(billing_family) <> ''
      AND length(billing_family) <= 1024
      AND btrim(sku) <> ''
      AND length(sku) <= 1024
    ),
  CONSTRAINT tts_quota_period_counters_authority_valid
    CHECK (
      scope_authority IN ('DEDICATED', 'SHARED', 'UNKNOWN')
    ),
  CONSTRAINT tts_quota_period_counters_policy_valid
    CHECK (
      btrim(quota_policy_id) <> ''
      AND length(quota_policy_id) <= 1024
      AND btrim(quota_policy_version) <> ''
      AND length(quota_policy_version) <= 1024
      AND quota_policy_hash ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT tts_quota_period_counters_quantities_valid
    CHECK (
      free_characters_limit > 0
      AND free_characters_allocated >= 0
      AND free_characters_allocated <= free_characters_limit
    ),
  CONSTRAINT tts_quota_period_counters_timestamps_valid
    CHECK (updated_at >= created_at)
);

CREATE INDEX tts_quota_period_counters_provider_period_idx
  ON tts_quota_period_counters (
    provider_name,
    billing_family,
    sku,
    quota_period
  );

CREATE FUNCTION protect_tts_quota_period_counter()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION
      'TTS quota period counters cannot be deleted';
  END IF;

  IF NEW.quota_scope_key IS DISTINCT FROM OLD.quota_scope_key
    OR NEW.quota_period IS DISTINCT FROM OLD.quota_period
    OR NEW.provider_name IS DISTINCT FROM OLD.provider_name
    OR NEW.billing_family IS DISTINCT FROM OLD.billing_family
    OR NEW.sku IS DISTINCT FROM OLD.sku
    OR NEW.scope_authority IS DISTINCT FROM OLD.scope_authority
    OR NEW.quota_policy_id IS DISTINCT FROM OLD.quota_policy_id
    OR NEW.quota_policy_version IS DISTINCT FROM OLD.quota_policy_version
    OR NEW.quota_policy_hash IS DISTINCT FROM OLD.quota_policy_hash
    OR NEW.free_characters_limit IS DISTINCT FROM OLD.free_characters_limit
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION
      'TTS quota period identity and policy are immutable';
  END IF;

  IF NEW.free_characters_allocated <
      OLD.free_characters_allocated
    OR NEW.updated_at < OLD.updated_at
  THEN
    RAISE EXCEPTION
      'TTS quota consumption and update time cannot move backwards';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tts_quota_period_counters_protected
  BEFORE UPDATE OR DELETE
  ON tts_quota_period_counters
  FOR EACH ROW
  EXECUTE FUNCTION protect_tts_quota_period_counter();

CREATE TABLE tts_quota_allocations (
  provider_run_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  production_run_id uuid NOT NULL,
  audio_master_generation_id uuid NOT NULL,
  cost_ledger_entry_id uuid NOT NULL,
  quota_scope_key text NOT NULL,
  quota_period date NOT NULL,
  provider_name text NOT NULL,
  billing_family text NOT NULL,
  sku text NOT NULL,
  scope_authority text NOT NULL,
  counting_policy_id text NOT NULL,
  counting_policy_version text NOT NULL,
  counting_policy_hash text NOT NULL,
  pricing_policy_id text NOT NULL,
  pricing_policy_version text NOT NULL,
  pricing_policy_hash text NOT NULL,
  quota_policy_id text NOT NULL,
  quota_policy_version text NOT NULL,
  quota_policy_hash text NOT NULL,
  free_characters_limit bigint NOT NULL,
  billable_characters bigint NOT NULL,
  free_characters bigint NOT NULL,
  paid_characters bigint NOT NULL,
  quota_remaining_before bigint NOT NULL,
  quota_remaining_after bigint NOT NULL,
  amount_minor bigint NOT NULL,
  currency char(3) NOT NULL,
  status text NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT tts_quota_allocations_pkey
    PRIMARY KEY (provider_run_id),
  CONSTRAINT tts_quota_allocations_provider_workspace_fk
    FOREIGN KEY (provider_run_id, workspace_id)
    REFERENCES provider_runs (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT tts_quota_allocations_production_workspace_fk
    FOREIGN KEY (production_run_id, workspace_id)
    REFERENCES production_runs (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT tts_quota_allocations_generation_workspace_fk
    FOREIGN KEY (audio_master_generation_id, workspace_id)
    REFERENCES audio_master_generations (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT tts_quota_allocations_cost_workspace_fk
    FOREIGN KEY (cost_ledger_entry_id, workspace_id)
    REFERENCES cost_ledger_entries (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT tts_quota_allocations_period_fk
    FOREIGN KEY (
      quota_scope_key,
      quota_period,
      provider_name,
      billing_family,
      sku
    )
    REFERENCES tts_quota_period_counters (
      quota_scope_key,
      quota_period,
      provider_name,
      billing_family,
      sku
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT tts_quota_allocations_cost_unique
    UNIQUE (cost_ledger_entry_id),
  CONSTRAINT tts_quota_allocations_authority_valid
    CHECK (
      scope_authority IN ('DEDICATED', 'SHARED', 'UNKNOWN')
    ),
  CONSTRAINT tts_quota_allocations_policies_valid
    CHECK (
      btrim(counting_policy_id) <> ''
      AND btrim(counting_policy_version) <> ''
      AND counting_policy_hash ~ '^[0-9a-f]{64}$'
      AND btrim(pricing_policy_id) <> ''
      AND btrim(pricing_policy_version) <> ''
      AND pricing_policy_hash ~ '^[0-9a-f]{64}$'
      AND btrim(quota_policy_id) <> ''
      AND btrim(quota_policy_version) <> ''
      AND quota_policy_hash ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT tts_quota_allocations_arithmetic_valid
    CHECK (
      free_characters_limit > 0
      AND billable_characters >= 0
      AND free_characters >= 0
      AND paid_characters >= 0
      AND quota_remaining_before >= 0
      AND quota_remaining_after >= 0
      AND billable_characters =
        free_characters + paid_characters
      AND quota_remaining_before -
        quota_remaining_after = free_characters
      AND quota_remaining_after <= quota_remaining_before
      AND quota_remaining_before <= free_characters_limit
      AND quota_remaining_after <= free_characters_limit
      AND amount_minor >= 0
    ),
  CONSTRAINT tts_quota_allocations_currency_valid
    CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT tts_quota_allocations_status_valid
    CHECK (status IN ('CONFIRMED', 'ESTIMATED')),
  CONSTRAINT tts_quota_allocations_authoritative_status_valid
    CHECK (
      status <> 'CONFIRMED'
      OR scope_authority = 'DEDICATED'
    )
);

CREATE INDEX tts_quota_allocations_workspace_occurred_idx
  ON tts_quota_allocations (
    workspace_id,
    occurred_at DESC
  );

CREATE INDEX tts_quota_allocations_production_occurred_idx
  ON tts_quota_allocations (
    production_run_id,
    occurred_at DESC
  );

CREATE FUNCTION enforce_tts_quota_allocation_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM provider_runs AS provider_run
    INNER JOIN cost_ledger_entries AS cost
      ON cost.id = NEW.cost_ledger_entry_id
      AND cost.workspace_id = provider_run.workspace_id
      AND cost.provider_run_id = provider_run.id
      AND cost.production_run_id =
        provider_run.production_run_id
    INNER JOIN tts_quota_period_counters AS counter
      ON counter.quota_scope_key = NEW.quota_scope_key
      AND counter.quota_period = NEW.quota_period
      AND counter.provider_name = NEW.provider_name
      AND counter.billing_family = NEW.billing_family
      AND counter.sku = NEW.sku
    WHERE provider_run.id = NEW.provider_run_id
      AND provider_run.workspace_id = NEW.workspace_id
      AND provider_run.provider_type = 'TTS'
      AND provider_run.status IN ('SUCCEEDED', 'FAILED', 'UNKNOWN')
      AND provider_run.production_run_id = NEW.production_run_id
      AND provider_run.audio_master_generation_id =
        NEW.audio_master_generation_id
      AND provider_run.cost_estimate_minor = NEW.amount_minor
      AND provider_run.finished_at = NEW.occurred_at
      AND NEW.billable_characters = coalesce(
        provider_run.billable_characters,
        (provider_run.metadata ->> 'billableCharacters')::bigint
      )
      AND provider_run.provider_name = NEW.provider_name
      AND provider_run.metadata ->> 'family' = NEW.billing_family
      AND provider_run.metadata ->> 'sku' = NEW.sku
      AND provider_run.metadata ->> 'countingPolicyId' =
        NEW.counting_policy_id
      AND provider_run.metadata ->> 'countingPolicyVersion' =
        NEW.counting_policy_version
      AND provider_run.metadata ->> 'countingPolicyHash' =
        NEW.counting_policy_hash
      AND provider_run.metadata ->> 'pricingPolicyId' =
        NEW.pricing_policy_id
      AND provider_run.metadata ->> 'pricingPolicyVersion' =
        NEW.pricing_policy_version
      AND provider_run.metadata ->> 'pricingPolicyHash' =
        NEW.pricing_policy_hash
      AND provider_run.metadata ->> 'quotaPolicyId' =
        NEW.quota_policy_id
      AND provider_run.metadata ->> 'quotaPolicyVersion' =
        NEW.quota_policy_version
      AND provider_run.metadata ->> 'quotaPolicyHash' =
        NEW.quota_policy_hash
      AND cost.cost_type = 'TTS'
      AND cost.unit = 'CHARACTER'
      AND cost.status = NEW.status
      AND cost.amount_minor = NEW.amount_minor
      AND cost.quantity = NEW.billable_characters
      AND cost.currency = NEW.currency
      AND cost.pricing_version = NEW.pricing_policy_id
      AND counter.scope_authority = NEW.scope_authority
      AND counter.quota_policy_id = NEW.quota_policy_id
      AND counter.quota_policy_version = NEW.quota_policy_version
      AND counter.quota_policy_hash = NEW.quota_policy_hash
      AND counter.free_characters_limit =
        NEW.free_characters_limit
      AND counter.free_characters_allocated =
        NEW.free_characters_limit -
          NEW.quota_remaining_after
  ) THEN
    RAISE EXCEPTION
      'TTS quota allocation must match its terminal ProviderRun, cost, policies, and period counter';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tts_quota_allocations_relations_consistent
  BEFORE INSERT
  ON tts_quota_allocations
  FOR EACH ROW
  EXECUTE FUNCTION enforce_tts_quota_allocation_relations();

CREATE FUNCTION protect_tts_quota_allocation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'TTS quota allocations are immutable';
END;
$$;

CREATE TRIGGER tts_quota_allocations_immutable
  BEFORE UPDATE OR DELETE
  ON tts_quota_allocations
  FOR EACH ROW
  EXECUTE FUNCTION protect_tts_quota_allocation();

CREATE FUNCTION assert_tts_financial_evidence_complete(
  checked_provider_run_id uuid,
  checked_workspace_id uuid
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  matching_evidence_count bigint;
BEGIN
  SELECT count(*)
  INTO matching_evidence_count
  FROM provider_runs AS provider_run
  INNER JOIN cost_ledger_entries AS cost
    ON cost.provider_run_id = provider_run.id
    AND cost.workspace_id = provider_run.workspace_id
    AND cost.production_run_id = provider_run.production_run_id
    AND cost.cost_type = 'TTS'
    AND cost.status IN ('ESTIMATED', 'CONFIRMED')
    AND cost.unit = 'CHARACTER'
    AND cost.quantity IS NOT NULL
    AND cost.pricing_version IS NOT NULL
    AND btrim(cost.pricing_version) <> ''
  INNER JOIN tts_quota_allocations AS allocation
    ON allocation.provider_run_id = provider_run.id
    AND allocation.workspace_id = provider_run.workspace_id
    AND allocation.production_run_id =
      provider_run.production_run_id
    AND allocation.cost_ledger_entry_id = cost.id
    AND allocation.status = cost.status
    AND allocation.amount_minor = cost.amount_minor
    AND allocation.billable_characters = cost.quantity
    AND allocation.currency = cost.currency
    AND allocation.pricing_policy_id = cost.pricing_version
  WHERE provider_run.id = checked_provider_run_id
    AND provider_run.workspace_id = checked_workspace_id
    AND provider_run.provider_type = 'TTS'
    AND provider_run.status IN ('SUCCEEDED', 'FAILED', 'UNKNOWN')
    AND provider_run.cost_estimate_minor = cost.amount_minor
    AND coalesce(
      provider_run.billable_characters,
      (provider_run.metadata ->> 'billableCharacters')::bigint
    ) = cost.quantity;

  IF matching_evidence_count <> 1 THEN
    RAISE EXCEPTION
      'A terminal TTS ProviderRun requires exactly one matching base cost and quota allocation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM provider_runs AS provider_run
    WHERE provider_run.id = checked_provider_run_id
      AND provider_run.workspace_id = checked_workspace_id
      AND provider_run.provider_type = 'TTS'
      AND provider_run.status = 'SUCCEEDED'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM provider_runs AS provider_run
    INNER JOIN audio_master_generations AS generation
      ON generation.id = provider_run.audio_master_generation_id
      AND generation.workspace_id = provider_run.workspace_id
      AND generation.production_run_id = provider_run.production_run_id
      AND generation.provider_run_id = provider_run.id
    WHERE provider_run.id = checked_provider_run_id
      AND provider_run.workspace_id = checked_workspace_id
      AND provider_run.provider_type = 'TTS'
      AND provider_run.status = 'SUCCEEDED'
  ) THEN
    RAISE EXCEPTION
      'A successful TTS ProviderRun must be linked as the winning Audio Master ProviderRun';
  END IF;
END;
$$;

CREATE FUNCTION enforce_terminal_tts_financial_evidence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.provider_type = 'TTS'
    AND NEW.status IN ('SUCCEEDED', 'FAILED', 'UNKNOWN')
  THEN
    PERFORM assert_tts_financial_evidence_complete(
      NEW.id,
      NEW.workspace_id
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION enforce_tts_base_cost_financial_evidence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.cost_type = 'TTS'
    AND NEW.provider_run_id IS NOT NULL
    AND NEW.status IN ('ESTIMATED', 'CONFIRMED')
  THEN
    PERFORM assert_tts_financial_evidence_complete(
      NEW.provider_run_id,
      NEW.workspace_id
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER
  provider_runs_tts_financial_evidence_complete_0015
  AFTER INSERT OR UPDATE
  ON provider_runs
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION enforce_terminal_tts_financial_evidence();

CREATE CONSTRAINT TRIGGER
  cost_ledger_entries_tts_financial_evidence_complete_0015
  AFTER INSERT OR UPDATE
  ON cost_ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION enforce_tts_base_cost_financial_evidence();

ALTER TABLE audio_master_generations
  ADD COLUMN provider_run_id uuid,
  ADD CONSTRAINT audio_master_generations_provider_workspace_fk_0015
    FOREIGN KEY (provider_run_id, workspace_id)
    REFERENCES provider_runs (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT;

CREATE UNIQUE INDEX audio_master_generations_provider_run_unique_0015
  ON audio_master_generations (provider_run_id)
  WHERE provider_run_id IS NOT NULL;

CREATE FUNCTION enforce_audio_master_provider_run_link()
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

CREATE TRIGGER audio_master_generations_provider_run_consistent
  BEFORE INSERT OR UPDATE OF
    provider_run_id,
    workspace_id,
    production_run_id
  ON audio_master_generations
  FOR EACH ROW
  EXECUTE FUNCTION enforce_audio_master_provider_run_link();

CREATE FUNCTION protect_audio_master_provider_run_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.provider_run_id IS NOT NULL THEN
      RAISE EXCEPTION
        'Audio Master generation must be inserted without a ProviderRun winner';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.provider_run_id IS DISTINCT FROM OLD.provider_run_id THEN
    IF OLD.provider_run_id IS NULL
      AND NEW.provider_run_id IS NOT NULL
      AND OLD.status = 'CREATING'
      AND NEW.status = 'CREATING'
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION
      'Audio Master ProviderRun winner can be linked once while CREATING';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_master_generations_provider_run_protected
  BEFORE INSERT OR UPDATE OF provider_run_id
  ON audio_master_generations
  FOR EACH ROW
  EXECUTE FUNCTION protect_audio_master_provider_run_link();
