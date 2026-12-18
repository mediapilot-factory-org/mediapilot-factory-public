CREATE TABLE asset_catalog_versions (
  asset_version_id text NOT NULL,
  asset_id text NOT NULL,
  workspace_id uuid NOT NULL,
  asset_snapshot jsonb NOT NULL,
  tags jsonb NOT NULL,
  entities jsonb NOT NULL,
  provenance_complete boolean NOT NULL,
  ingestion_decision_snapshot jsonb,
  derivative_snapshot jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT asset_catalog_versions_pkey
    PRIMARY KEY (asset_version_id),
  CONSTRAINT asset_catalog_versions_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_catalog_versions_identity_unique
    UNIQUE (asset_version_id, workspace_id),
  CONSTRAINT asset_catalog_versions_identity_valid CHECK (
    btrim(asset_version_id) <> ''
    AND length(asset_version_id) <= 256
    AND btrim(asset_id) <> ''
    AND length(asset_id) <= 256
  ),
  CONSTRAINT asset_catalog_versions_snapshot_object CHECK (
    jsonb_typeof(asset_snapshot) = 'object'
    AND asset_snapshot ->> 'id' = asset_id
    AND asset_snapshot ->> 'workspaceId' = workspace_id::text
    -- Asset v1 has bounded identifiers, title, object key and provenance
    -- scalars. 128 KiB is more than twice its worst canonical authority while
    -- remaining a hard per-row JSONB/read-memory ceiling.
    AND octet_length(asset_snapshot::text) <= 131072
  ),
  CONSTRAINT asset_catalog_versions_labels_arrays CHECK (
    jsonb_typeof(tags) = 'array'
    AND jsonb_typeof(entities) = 'array'
    AND jsonb_array_length(tags) <= 32
    AND jsonb_array_length(entities) <= 32
    -- Each array has at most 32 labels of 128 UTF-16 code units. Even the
    -- six-byte JSON escape worst case is below this 32 KiB ceiling.
    AND octet_length(tags::text) <= 32768
    AND octet_length(entities::text) <= 32768
  ),
  CONSTRAINT asset_catalog_versions_ingestion_object CHECK (
    ingestion_decision_snapshot IS NULL
    OR (
      jsonb_typeof(ingestion_decision_snapshot) = 'object'
      AND ingestion_decision_snapshot ->> 'assetVersionId' = asset_version_id
      AND ingestion_decision_snapshot ->> 'workspaceId' = workspace_id::text
      -- Ingestion v1 is structurally bounded by its reason-code set, three
      -- redirects and bounded scalar evidence.
      AND octet_length(ingestion_decision_snapshot::text) <= 131072
    )
  ),
  CONSTRAINT asset_catalog_versions_derivative_object CHECK (
    derivative_snapshot IS NULL
    OR (
      jsonb_typeof(derivative_snapshot) = 'object'
      -- Derivative v1 contains one bounded Asset v1 plus bounded identity,
      -- transformation and parent-rights evidence.
      AND octet_length(derivative_snapshot::text) <= 262144
    )
  )
);

CREATE INDEX asset_catalog_versions_workspace_created_idx
  ON asset_catalog_versions (workspace_id, created_at, asset_version_id);

CREATE TABLE asset_catalog_rights_decisions (
  decision_id text NOT NULL,
  asset_version_id text NOT NULL,
  workspace_id uuid NOT NULL,
  channel_profile_id uuid,
  use_purpose text NOT NULL,
  use_context_snapshot jsonb NOT NULL,
  decision_hash text NOT NULL,
  decision_snapshot jsonb NOT NULL,
  evaluated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT asset_catalog_rights_decisions_pkey
    PRIMARY KEY (decision_id),
  CONSTRAINT asset_catalog_rights_decisions_version_workspace_fk
    FOREIGN KEY (asset_version_id, workspace_id)
    REFERENCES asset_catalog_versions (asset_version_id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_catalog_rights_decisions_channel_fk
    FOREIGN KEY (channel_profile_id) REFERENCES channel_profiles (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_catalog_rights_decisions_identity_valid CHECK (
    btrim(decision_id) <> ''
    AND length(decision_id) <= 256
    AND decision_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT asset_catalog_rights_decisions_snapshot_valid CHECK (
    jsonb_typeof(decision_snapshot) = 'object'
    AND decision_snapshot ->> 'decisionId' = decision_id
    AND decision_snapshot ->> 'decisionHash' = decision_hash
    AND decision_snapshot ->> 'assetVersionId' = asset_version_id
    AND decision_snapshot ->> 'workspaceId' = workspace_id::text
    AND (decision_snapshot ->> 'channelProfileId')
      IS NOT DISTINCT FROM channel_profile_id::text
    AND decision_snapshot ->> 'usePurpose' = use_purpose
    AND decision_snapshot -> 'useContext' = use_context_snapshot
    AND decision_snapshot ? 'evaluatedAt'
    AND (decision_snapshot ->> 'evaluatedAt')::timestamptz = evaluated_at
    AND use_purpose IN (
      'SEARCH', 'RENDER_PLAN_FREEZE',
      'THUMBNAIL_COMPOSITION', 'PUBLICATION'
    )
    AND jsonb_typeof(use_context_snapshot) = 'object'
    -- RightsUseContext v1 is two bounded strings plus no more than 32 bounded
    -- transformation strings.
    AND octet_length(use_context_snapshot::text) <= 131072
    -- RightsDecision v1 has the largest catalog authority: up to 128 source
    -- profile refs and 32-entry bounded evidence/parent/restriction arrays.
    -- Two MiB follows the repository's established 2x JSONB-text expansion
    -- capacity model and remains above every structurally valid v1 decision.
    AND octet_length(decision_snapshot::text) <= 2097152
  )
);

CREATE INDEX asset_catalog_rights_decisions_exact_scope_idx
  ON asset_catalog_rights_decisions (
    workspace_id,
    asset_version_id,
    channel_profile_id,
    use_purpose,
    evaluated_at DESC,
    decision_id
  );

ALTER TABLE step_runs
  ADD COLUMN asset_resolution_snapshot jsonb,
  ADD COLUMN asset_resolution_content_hash text,
  ADD COLUMN asset_resolution_evaluated_at timestamptz,
  ADD CONSTRAINT step_runs_asset_resolution_group_valid CHECK (
    (
      asset_resolution_snapshot IS NULL
      AND asset_resolution_content_hash IS NULL
      AND asset_resolution_evaluated_at IS NULL
    )
    OR (
      step_key = 'media.resolve_assets'
      AND asset_resolution_snapshot IS NOT NULL
      AND asset_resolution_content_hash IS NOT NULL
      AND asset_resolution_evaluated_at IS NOT NULL
      AND jsonb_typeof(asset_resolution_snapshot) = 'object'
      AND asset_resolution_content_hash ~ '^[0-9a-f]{64}$'
      AND asset_resolution_snapshot ->> 'schemaVersion' = 'resolved-assets.v1'
      AND asset_resolution_snapshot ->> 'stepRunId' = id::text
      AND asset_resolution_snapshot ->> 'workflowRunId' = workflow_run_id::text
      AND asset_resolution_snapshot ->> 'contentHash'
        = asset_resolution_content_hash
      AND (asset_resolution_snapshot ->> 'evaluatedAt')::timestamptz
        = asset_resolution_evaluated_at
      AND octet_length(asset_resolution_snapshot::text) <= 1048576
    )
  );

CREATE FUNCTION protect_asset_catalog_evidence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  table_has_rows boolean;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM %s)',
      TG_RELID::regclass
    ) INTO table_has_rows;
    IF NOT table_has_rows THEN
      RETURN NULL;
    END IF;
  END IF;
  RAISE EXCEPTION 'Asset catalog authority evidence is immutable';
END;
$$;

CREATE TRIGGER asset_catalog_versions_immutable
BEFORE UPDATE OR DELETE ON asset_catalog_versions
FOR EACH ROW EXECUTE FUNCTION protect_asset_catalog_evidence();

CREATE TRIGGER asset_catalog_rights_decisions_immutable
BEFORE UPDATE OR DELETE ON asset_catalog_rights_decisions
FOR EACH ROW EXECUTE FUNCTION protect_asset_catalog_evidence();

CREATE FUNCTION protect_step_run_asset_resolution_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.asset_resolution_snapshot IS NOT NULL
    AND (
      NEW.asset_resolution_snapshot IS DISTINCT FROM OLD.asset_resolution_snapshot
      OR NEW.asset_resolution_content_hash
        IS DISTINCT FROM OLD.asset_resolution_content_hash
      OR NEW.asset_resolution_evaluated_at
        IS DISTINCT FROM OLD.asset_resolution_evaluated_at
    )
  THEN
    RAISE EXCEPTION 'StepRun Asset resolution snapshot is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER step_runs_asset_resolution_snapshot_immutable
BEFORE UPDATE ON step_runs
FOR EACH ROW EXECUTE FUNCTION protect_step_run_asset_resolution_snapshot();

CREATE TRIGGER asset_catalog_versions_truncate_guard
BEFORE TRUNCATE ON asset_catalog_versions
FOR EACH STATEMENT EXECUTE FUNCTION protect_asset_catalog_evidence();

CREATE TRIGGER asset_catalog_rights_decisions_truncate_guard
BEFORE TRUNCATE ON asset_catalog_rights_decisions
FOR EACH STATEMENT EXECUTE FUNCTION protect_asset_catalog_evidence();
