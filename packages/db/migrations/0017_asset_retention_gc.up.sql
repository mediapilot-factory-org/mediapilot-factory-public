CREATE TABLE asset_gc_objects (
  workspace_id uuid NOT NULL,
  object_id text NOT NULL,
  schema_version text NOT NULL,
  object_kind text NOT NULL,
  lifecycle_status text NOT NULL,
  asset_id text,
  asset_version_id text,
  derivative_id text,
  parent_object_id text,
  canonical_object_id text,
  object_key text NOT NULL,
  sha256 text NOT NULL,
  size_bytes bigint NOT NULL,
  reproducible boolean NOT NULL,
  registered_at timestamptz NOT NULL,
  terminal_at timestamptz,
  deleted_at timestamptz,
  content_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT asset_gc_objects_pkey PRIMARY KEY (workspace_id, object_id),
  CONSTRAINT asset_gc_objects_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_gc_objects_parent_fk
    FOREIGN KEY (workspace_id, parent_object_id)
    REFERENCES asset_gc_objects (workspace_id, object_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_gc_objects_canonical_fk
    FOREIGN KEY (workspace_id, canonical_object_id)
    REFERENCES asset_gc_objects (workspace_id, object_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_gc_objects_key_unique UNIQUE (workspace_id, object_key),
  CONSTRAINT asset_gc_objects_schema_valid CHECK (schema_version = 'asset-gc-object.v1'),
  CONSTRAINT asset_gc_objects_kind_valid CHECK (object_kind IN (
    'INGESTION_STAGING', 'DEDUPLICATE_COPY', 'QUARANTINE',
    'DERIVATIVE', 'ORIGINAL', 'RIGHTS_EVIDENCE'
  )),
  CONSTRAINT asset_gc_objects_status_valid CHECK (lifecycle_status IN (
    'ACTIVE', 'TERMINAL', 'DELETE_PREPARED',
    'BLOB_DELETED', 'RECONCILIATION_REQUIRED'
  )),
  CONSTRAINT asset_gc_objects_hashes_valid CHECK (
    sha256 ~ '^[0-9a-f]{64}$' AND content_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT asset_gc_objects_values_valid CHECK (
    btrim(object_id) <> '' AND length(object_id) <= 256
    AND btrim(object_key) <> '' AND length(object_key) <= 1024
    AND object_key NOT LIKE '%://%' AND object_key NOT LIKE '%?%' AND object_key NOT LIKE '%#%'
    AND size_bytes > 0
    AND (asset_id IS NULL OR (btrim(asset_id) <> '' AND length(asset_id) <= 256))
    AND (asset_version_id IS NULL OR (btrim(asset_version_id) <> '' AND length(asset_version_id) <= 256))
    AND (derivative_id IS NULL OR (btrim(derivative_id) <> '' AND length(derivative_id) <= 256))
  ),
  CONSTRAINT asset_gc_objects_identity_groups_valid CHECK (
    (object_kind <> 'DERIVATIVE' OR (
      derivative_id IS NOT NULL AND parent_object_id IS NOT NULL
      AND asset_id IS NOT NULL AND asset_version_id IS NOT NULL
    ))
    AND (object_kind <> 'ORIGINAL' OR (asset_id IS NOT NULL AND asset_version_id IS NOT NULL))
    AND (object_kind <> 'DEDUPLICATE_COPY' OR canonical_object_id IS NOT NULL)
  ),
  CONSTRAINT asset_gc_objects_lifecycle_times_valid CHECK (
    (lifecycle_status = 'ACTIVE' AND terminal_at IS NULL AND deleted_at IS NULL)
    OR
    (lifecycle_status <> 'ACTIVE' AND terminal_at IS NOT NULL
      AND ((lifecycle_status = 'BLOB_DELETED') = (deleted_at IS NOT NULL)))
  ),
  CONSTRAINT asset_gc_objects_time_order_valid CHECK (
    terminal_at IS NULL OR (terminal_at >= registered_at AND (deleted_at IS NULL OR deleted_at >= terminal_at))
  )
);

CREATE TABLE asset_gc_holds (
  workspace_id uuid NOT NULL,
  hold_id text NOT NULL,
  object_id text NOT NULL,
  hold_kind text NOT NULL,
  status text NOT NULL,
  reason text NOT NULL,
  placed_by text NOT NULL,
  placed_at timestamptz NOT NULL,
  released_by text,
  released_at timestamptz,

  CONSTRAINT asset_gc_holds_pkey PRIMARY KEY (workspace_id, hold_id),
  CONSTRAINT asset_gc_holds_object_fk
    FOREIGN KEY (workspace_id, object_id)
    REFERENCES asset_gc_objects (workspace_id, object_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_gc_holds_kind_valid CHECK (hold_kind IN ('HUMAN', 'INCIDENT', 'LEGAL')),
  CONSTRAINT asset_gc_holds_status_valid CHECK (status IN ('ACTIVE', 'RELEASED')),
  CONSTRAINT asset_gc_holds_text_valid CHECK (
    btrim(hold_id) <> '' AND length(hold_id) <= 256
    AND btrim(reason) <> '' AND length(reason) <= 1024
    AND btrim(placed_by) <> '' AND length(placed_by) <= 256
    AND (released_by IS NULL OR (btrim(released_by) <> '' AND length(released_by) <= 256))
  ),
  CONSTRAINT asset_gc_holds_release_valid CHECK (
    (status = 'ACTIVE' AND released_by IS NULL AND released_at IS NULL)
    OR
    (status = 'RELEASED' AND released_by IS NOT NULL AND released_at IS NOT NULL AND released_at >= placed_at)
  )
);

CREATE TABLE asset_gc_runs (
  workspace_id uuid NOT NULL,
  run_id text NOT NULL,
  schema_version text NOT NULL,
  mode text NOT NULL,
  status text NOT NULL,
  policy_id text NOT NULL,
  policy_version text NOT NULL,
  policy_hash text NOT NULL,
  cutoff_at timestamptz NOT NULL,
  report_hash text NOT NULL,
  report_snapshot jsonb NOT NULL,
  eligible_count integer NOT NULL,
  protected_count integer NOT NULL,
  review_count integer NOT NULL,
  eligible_bytes bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,

  CONSTRAINT asset_gc_runs_pkey PRIMARY KEY (workspace_id, run_id),
  CONSTRAINT asset_gc_runs_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_gc_runs_schema_valid CHECK (schema_version = 'asset-gc-dry-run.v1'),
  CONSTRAINT asset_gc_runs_mode_valid CHECK (mode = 'DRY_RUN'),
  CONSTRAINT asset_gc_runs_status_valid CHECK (status IN (
    'DRY_RUN_RECORDED', 'APPLY_STARTED', 'COMPLETED',
    'STOPPED_INTEGRITY_CONFLICT', 'RECONCILIATION_REQUIRED'
  )),
  CONSTRAINT asset_gc_runs_hashes_valid CHECK (
    policy_hash ~ '^[0-9a-f]{64}$' AND report_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT asset_gc_runs_bounds_valid CHECK (
    eligible_count BETWEEN 0 AND 100
    AND protected_count BETWEEN 0 AND 100
    AND review_count BETWEEN 0 AND 100
    AND eligible_count + protected_count + review_count <= 100
    AND eligible_bytes BETWEEN 0 AND 5368709120
    AND jsonb_typeof(report_snapshot) = 'object'
    AND octet_length(report_snapshot::text) <= 2097152
  ),
  CONSTRAINT asset_gc_runs_completion_valid CHECK (
    (status IN ('DRY_RUN_RECORDED', 'APPLY_STARTED') AND completed_at IS NULL)
    OR
    (status IN ('COMPLETED', 'STOPPED_INTEGRITY_CONFLICT', 'RECONCILIATION_REQUIRED') AND completed_at IS NOT NULL)
  )
);

CREATE TABLE asset_gc_candidates (
  workspace_id uuid NOT NULL,
  run_id text NOT NULL,
  candidate_identity text NOT NULL,
  content_hash text NOT NULL,
  object_id text NOT NULL,
  object_content_hash text NOT NULL,
  object_kind text NOT NULL,
  decision text NOT NULL,
  reasons jsonb NOT NULL,
  blockers jsonb NOT NULL,
  size_bytes bigint NOT NULL,
  earliest_action_at timestamptz,
  evaluated_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'DISCOVERED',
  prepared_at timestamptz,
  deleted_at timestamptz,
  reconciled boolean NOT NULL DEFAULT false,

  CONSTRAINT asset_gc_candidates_pkey PRIMARY KEY (workspace_id, run_id, candidate_identity),
  CONSTRAINT asset_gc_candidates_run_fk
    FOREIGN KEY (workspace_id, run_id)
    REFERENCES asset_gc_runs (workspace_id, run_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_gc_candidates_object_fk
    FOREIGN KEY (workspace_id, object_id)
    REFERENCES asset_gc_objects (workspace_id, object_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_gc_candidates_identity_unique UNIQUE (workspace_id, candidate_identity),
  CONSTRAINT asset_gc_candidates_hashes_valid CHECK (
    candidate_identity ~ '^[0-9a-f]{64}$'
    AND content_hash ~ '^[0-9a-f]{64}$'
    AND object_content_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT asset_gc_candidates_kind_valid CHECK (object_kind IN (
    'INGESTION_STAGING', 'DEDUPLICATE_COPY', 'QUARANTINE',
    'DERIVATIVE', 'ORIGINAL', 'RIGHTS_EVIDENCE'
  )),
  CONSTRAINT asset_gc_candidates_decision_valid CHECK (decision IN ('ELIGIBLE', 'PROTECTED', 'REVIEW')),
  CONSTRAINT asset_gc_candidates_status_valid CHECK (status IN (
    'DISCOVERED', 'DELETE_PREPARED', 'BLOB_DELETED',
    'RECONCILIATION_REQUIRED', 'BLOCKED_INTEGRITY_CONFLICT', 'SKIPPED_PROTECTED'
  )),
  CONSTRAINT asset_gc_candidates_payload_valid CHECK (
    size_bytes > 0
    AND jsonb_typeof(reasons) = 'array'
    AND jsonb_typeof(blockers) = 'array'
    AND octet_length(reasons::text) <= 65536
    AND octet_length(blockers::text) <= 65536
  ),
  CONSTRAINT asset_gc_candidates_lifecycle_valid CHECK (
    (status = 'DISCOVERED' AND prepared_at IS NULL AND deleted_at IS NULL)
    OR (status IN ('DELETE_PREPARED', 'RECONCILIATION_REQUIRED', 'BLOCKED_INTEGRITY_CONFLICT', 'SKIPPED_PROTECTED') AND prepared_at IS NOT NULL AND deleted_at IS NULL)
    OR (status = 'BLOB_DELETED' AND prepared_at IS NOT NULL AND deleted_at IS NOT NULL AND deleted_at >= prepared_at)
  )
);

CREATE INDEX asset_gc_objects_selection_idx
  ON asset_gc_objects (workspace_id, lifecycle_status, object_kind, terminal_at, object_id)
  WHERE lifecycle_status <> 'BLOB_DELETED';

CREATE INDEX asset_gc_objects_asset_version_idx
  ON asset_gc_objects (workspace_id, asset_version_id, lifecycle_status)
  WHERE asset_version_id IS NOT NULL;

CREATE INDEX asset_gc_objects_derivative_idx
  ON asset_gc_objects (workspace_id, derivative_id, lifecycle_status)
  WHERE derivative_id IS NOT NULL;

CREATE INDEX asset_gc_objects_parent_idx
  ON asset_gc_objects (workspace_id, parent_object_id, lifecycle_status)
  WHERE parent_object_id IS NOT NULL;

CREATE INDEX asset_gc_holds_active_idx
  ON asset_gc_holds (workspace_id, object_id)
  WHERE status = 'ACTIVE';

CREATE INDEX asset_gc_runs_recent_idx
  ON asset_gc_runs (workspace_id, cutoff_at DESC, run_id);

CREATE INDEX asset_gc_candidates_apply_idx
  ON asset_gc_candidates (workspace_id, run_id, decision, status, earliest_action_at, candidate_identity);

CREATE FUNCTION enforce_asset_gc_object_update_0017()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    OLD.workspace_id, OLD.object_id, OLD.schema_version, OLD.object_kind,
    OLD.asset_id, OLD.asset_version_id, OLD.derivative_id,
    OLD.parent_object_id, OLD.canonical_object_id, OLD.object_key,
    OLD.sha256, OLD.size_bytes, OLD.reproducible, OLD.registered_at,
    OLD.content_hash
  ) IS DISTINCT FROM ROW(
    NEW.workspace_id, NEW.object_id, NEW.schema_version, NEW.object_kind,
    NEW.asset_id, NEW.asset_version_id, NEW.derivative_id,
    NEW.parent_object_id, NEW.canonical_object_id, NEW.object_key,
    NEW.sha256, NEW.size_bytes, NEW.reproducible, NEW.registered_at,
    NEW.content_hash
  ) THEN
    RAISE EXCEPTION 'Asset GC object identity and evidence are immutable';
  END IF;
  IF NOT (
    (OLD.lifecycle_status = 'ACTIVE' AND NEW.lifecycle_status = 'TERMINAL')
    OR (OLD.lifecycle_status = 'TERMINAL' AND NEW.lifecycle_status IN ('DELETE_PREPARED', 'RECONCILIATION_REQUIRED'))
    OR (OLD.lifecycle_status = 'DELETE_PREPARED' AND NEW.lifecycle_status IN ('BLOB_DELETED', 'RECONCILIATION_REQUIRED'))
    OR (OLD.lifecycle_status = 'RECONCILIATION_REQUIRED' AND NEW.lifecycle_status = 'DELETE_PREPARED')
    OR (OLD.lifecycle_status = NEW.lifecycle_status)
  ) THEN
    RAISE EXCEPTION 'Invalid Asset GC object lifecycle transition';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION reject_asset_gc_delete_0017()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' AND pg_relation_size(TG_RELID) = 0 THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'Asset GC registry, holds, runs, candidates and tombstones are retained indefinitely';
END;
$$;

CREATE FUNCTION enforce_asset_gc_hold_update_0017()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(OLD.workspace_id, OLD.hold_id, OLD.object_id, OLD.hold_kind, OLD.reason, OLD.placed_by, OLD.placed_at)
    IS DISTINCT FROM
    ROW(NEW.workspace_id, NEW.hold_id, NEW.object_id, NEW.hold_kind, NEW.reason, NEW.placed_by, NEW.placed_at)
  THEN
    RAISE EXCEPTION 'Asset GC hold evidence is immutable';
  END IF;
  IF NOT (
    OLD.status = NEW.status
    OR (OLD.status = 'ACTIVE' AND NEW.status = 'RELEASED')
  ) THEN
    RAISE EXCEPTION 'Invalid Asset GC hold lifecycle transition';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION enforce_asset_gc_run_update_0017()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    OLD.workspace_id, OLD.run_id, OLD.schema_version, OLD.mode,
    OLD.policy_id, OLD.policy_version, OLD.policy_hash, OLD.cutoff_at,
    OLD.report_hash, OLD.report_snapshot, OLD.eligible_count,
    OLD.protected_count, OLD.review_count, OLD.eligible_bytes, OLD.created_at
  ) IS DISTINCT FROM ROW(
    NEW.workspace_id, NEW.run_id, NEW.schema_version, NEW.mode,
    NEW.policy_id, NEW.policy_version, NEW.policy_hash, NEW.cutoff_at,
    NEW.report_hash, NEW.report_snapshot, NEW.eligible_count,
    NEW.protected_count, NEW.review_count, NEW.eligible_bytes, NEW.created_at
  ) THEN
    RAISE EXCEPTION 'Asset GC dry-run report is immutable';
  END IF;
  IF NOT (
    OLD.status = NEW.status
    OR (OLD.status = 'DRY_RUN_RECORDED' AND NEW.status IN (
      'APPLY_STARTED', 'COMPLETED', 'STOPPED_INTEGRITY_CONFLICT', 'RECONCILIATION_REQUIRED'
    ))
    OR (OLD.status = 'APPLY_STARTED' AND NEW.status IN (
      'COMPLETED', 'STOPPED_INTEGRITY_CONFLICT', 'RECONCILIATION_REQUIRED'
    ))
  ) THEN
    RAISE EXCEPTION 'Invalid Asset GC run lifecycle transition';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION enforce_asset_gc_candidate_update_0017()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    OLD.workspace_id, OLD.run_id, OLD.candidate_identity, OLD.content_hash,
    OLD.object_id, OLD.object_content_hash, OLD.object_kind, OLD.decision,
    OLD.reasons, OLD.size_bytes, OLD.earliest_action_at, OLD.evaluated_at
  ) IS DISTINCT FROM ROW(
    NEW.workspace_id, NEW.run_id, NEW.candidate_identity, NEW.content_hash,
    NEW.object_id, NEW.object_content_hash, NEW.object_kind, NEW.decision,
    NEW.reasons, NEW.size_bytes, NEW.earliest_action_at, NEW.evaluated_at
  ) THEN
    RAISE EXCEPTION 'Asset GC candidate evidence is immutable';
  END IF;
  IF NOT (
    OLD.status = NEW.status
    OR (OLD.status = 'DISCOVERED' AND NEW.status IN (
      'DELETE_PREPARED', 'BLOCKED_INTEGRITY_CONFLICT', 'SKIPPED_PROTECTED'
    ))
    OR (OLD.status = 'DELETE_PREPARED' AND NEW.status IN (
      'BLOB_DELETED', 'RECONCILIATION_REQUIRED', 'BLOCKED_INTEGRITY_CONFLICT'
    ))
  ) THEN
    RAISE EXCEPTION 'Invalid Asset GC candidate lifecycle transition';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER asset_gc_objects_update_guard
BEFORE UPDATE ON asset_gc_objects
FOR EACH ROW EXECUTE FUNCTION enforce_asset_gc_object_update_0017();

CREATE TRIGGER asset_gc_objects_delete_guard
BEFORE DELETE ON asset_gc_objects
FOR EACH ROW EXECUTE FUNCTION reject_asset_gc_delete_0017();
CREATE TRIGGER asset_gc_objects_truncate_guard
BEFORE TRUNCATE ON asset_gc_objects
FOR EACH STATEMENT EXECUTE FUNCTION reject_asset_gc_delete_0017();

CREATE TRIGGER asset_gc_holds_delete_guard
BEFORE DELETE ON asset_gc_holds
FOR EACH ROW EXECUTE FUNCTION reject_asset_gc_delete_0017();
CREATE TRIGGER asset_gc_holds_truncate_guard
BEFORE TRUNCATE ON asset_gc_holds
FOR EACH STATEMENT EXECUTE FUNCTION reject_asset_gc_delete_0017();
CREATE TRIGGER asset_gc_holds_update_guard
BEFORE UPDATE ON asset_gc_holds
FOR EACH ROW EXECUTE FUNCTION enforce_asset_gc_hold_update_0017();

CREATE TRIGGER asset_gc_runs_delete_guard
BEFORE DELETE ON asset_gc_runs
FOR EACH ROW EXECUTE FUNCTION reject_asset_gc_delete_0017();
CREATE TRIGGER asset_gc_runs_truncate_guard
BEFORE TRUNCATE ON asset_gc_runs
FOR EACH STATEMENT EXECUTE FUNCTION reject_asset_gc_delete_0017();
CREATE TRIGGER asset_gc_runs_update_guard
BEFORE UPDATE ON asset_gc_runs
FOR EACH ROW EXECUTE FUNCTION enforce_asset_gc_run_update_0017();

CREATE TRIGGER asset_gc_candidates_delete_guard
BEFORE DELETE ON asset_gc_candidates
FOR EACH ROW EXECUTE FUNCTION reject_asset_gc_delete_0017();
CREATE TRIGGER asset_gc_candidates_truncate_guard
BEFORE TRUNCATE ON asset_gc_candidates
FOR EACH STATEMENT EXECUTE FUNCTION reject_asset_gc_delete_0017();
CREATE TRIGGER asset_gc_candidates_update_guard
BEFORE UPDATE ON asset_gc_candidates
FOR EACH ROW EXECUTE FUNCTION enforce_asset_gc_candidate_update_0017();
