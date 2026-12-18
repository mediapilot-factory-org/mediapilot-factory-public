CREATE TABLE cost_ledger_entries (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  production_run_id uuid,
  provider_run_id uuid,
  cost_type text NOT NULL,
  amount_minor bigint NOT NULL,
  currency char(3) NOT NULL,
  status text NOT NULL,
  quantity numeric,
  unit text,
  pricing_version text,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT cost_ledger_entries_pkey
    PRIMARY KEY (id),

  CONSTRAINT cost_ledger_entries_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT cost_ledger_entries_production_run_fk
    FOREIGN KEY (production_run_id)
    REFERENCES production_runs (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT cost_ledger_entries_cost_type_valid
    CHECK (
      cost_type IN (
        'LLM',
        'TTS',
        'STORAGE',
        'SEARCH',
        'PLATFORM',
        'FIXED_ALLOCATION'
      )
    ),

  CONSTRAINT cost_ledger_entries_amount_valid
    CHECK (
      status = 'ADJUSTMENT'
      OR amount_minor >= 0
    ),

  CONSTRAINT cost_ledger_entries_currency_valid
    CHECK (currency ~ '^[A-Z]{3}$'),

  CONSTRAINT cost_ledger_entries_status_valid
    CHECK (
      status IN (
        'ESTIMATED',
        'CONFIRMED',
        'ADJUSTMENT'
      )
    ),

  CONSTRAINT cost_ledger_entries_quantity_valid
    CHECK (quantity IS NULL OR quantity >= 0),

  CONSTRAINT cost_ledger_entries_unit_not_blank
    CHECK (unit IS NULL OR btrim(unit) <> ''),

  CONSTRAINT cost_ledger_entries_pricing_version_not_blank
    CHECK (
      pricing_version IS NULL
      OR btrim(pricing_version) <> ''
    )
);

CREATE INDEX cost_ledger_entries_production_run_idx
  ON cost_ledger_entries (production_run_id);

CREATE INDEX cost_ledger_entries_cost_type_occurred_idx
  ON cost_ledger_entries (cost_type, occurred_at);

CREATE INDEX cost_ledger_entries_status_idx
  ON cost_ledger_entries (status);

CREATE TABLE audit_logs (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  actor_type text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  correlation_id uuid,
  before_summary jsonb,
  after_summary jsonb,
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT audit_logs_pkey
    PRIMARY KEY (id),

  CONSTRAINT audit_logs_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT audit_logs_actor_type_valid
    CHECK (
      actor_type IN (
        'USER',
        'SERVICE',
        'SYSTEM'
      )
    ),

  CONSTRAINT audit_logs_actor_id_not_blank
    CHECK (btrim(actor_id) <> ''),

  CONSTRAINT audit_logs_action_not_blank
    CHECK (btrim(action) <> ''),

  CONSTRAINT audit_logs_resource_type_not_blank
    CHECK (btrim(resource_type) <> ''),

  CONSTRAINT audit_logs_resource_id_not_blank
    CHECK (btrim(resource_id) <> ''),

  CONSTRAINT audit_logs_ip_hash_not_blank
    CHECK (
      ip_hash IS NULL
      OR btrim(ip_hash) <> ''
    )
);

CREATE INDEX audit_logs_workspace_created_idx
  ON audit_logs (workspace_id, created_at DESC);

CREATE INDEX audit_logs_resource_idx
  ON audit_logs (resource_type, resource_id);

CREATE INDEX audit_logs_correlation_idx
  ON audit_logs (correlation_id);

CREATE FUNCTION enforce_cost_ledger_entry_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.production_run_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM production_runs
       WHERE id = NEW.production_run_id
         AND workspace_id = NEW.workspace_id
     ) THEN
    RAISE EXCEPTION
      'Cost ledger entry and production run must belong to the same workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER cost_ledger_entries_relations_consistent
  BEFORE INSERT OR UPDATE OF workspace_id, production_run_id
  ON cost_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION enforce_cost_ledger_entry_relations();

CREATE FUNCTION protect_confirmed_cost_ledger_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'CONFIRMED' THEN
    RAISE EXCEPTION
      'A confirmed cost ledger entry cannot be modified or deleted; create an ADJUSTMENT entry instead';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER cost_ledger_entries_confirmed_protected
  BEFORE UPDATE OR DELETE
  ON cost_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION protect_confirmed_cost_ledger_entry();
