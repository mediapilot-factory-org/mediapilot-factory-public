ALTER TABLE channel_profiles
  ADD CONSTRAINT channel_profiles_id_workspace_unique_0016
  UNIQUE (id, workspace_id);

ALTER TABLE stories
  ADD CONSTRAINT stories_id_workspace_channel_unique_0016
  UNIQUE (id, workspace_id, channel_profile_id);

ALTER TABLE production_runs
  ADD CONSTRAINT production_runs_scope_unique_0016
  UNIQUE (id, workspace_id, channel_profile_id, story_id);

CREATE TABLE asset_usage_ledger_entries (
  workspace_id uuid NOT NULL,
  usage_identity text NOT NULL,
  content_hash text NOT NULL,
  schema_version text NOT NULL,
  channel_profile_id uuid NOT NULL,
  usage_kind text NOT NULL,
  asset_id text NOT NULL,
  asset_version_id text NOT NULL,
  asset_sha256 text NOT NULL,
  derivative_id text,
  derivative_identity text,
  derivative_content_hash text,
  story_id uuid,
  scene_id text,
  usage_slot text NOT NULL,
  render_plan_id text,
  render_plan_version text,
  render_plan_hash text,
  production_run_id uuid,
  publication_id text,
  publication_version text,
  publication_hash text,
  rights_decision_schema_version text NOT NULL,
  rights_decision_id text NOT NULL,
  rights_decision_hash text NOT NULL,
  rights_policy_id text NOT NULL,
  rights_policy_version text NOT NULL,
  rights_policy_hash text NOT NULL,
  rights_decision_snapshot jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT asset_usage_ledger_entries_pkey
    PRIMARY KEY (workspace_id, usage_identity),

  CONSTRAINT asset_usage_ledger_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,

  CONSTRAINT asset_usage_ledger_channel_scope_fk
    FOREIGN KEY (channel_profile_id, workspace_id)
    REFERENCES channel_profiles (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,

  CONSTRAINT asset_usage_ledger_story_scope_fk
    FOREIGN KEY (story_id, workspace_id, channel_profile_id)
    REFERENCES stories (id, workspace_id, channel_profile_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,

  CONSTRAINT asset_usage_ledger_production_scope_fk
    FOREIGN KEY (
      production_run_id, workspace_id, channel_profile_id, story_id
    )
    REFERENCES production_runs (
      id, workspace_id, channel_profile_id, story_id
    )
    ON UPDATE RESTRICT ON DELETE RESTRICT,

  CONSTRAINT asset_usage_ledger_schema_version_valid
    CHECK (schema_version = 'asset-usage-ledger-entry.v1'),

  CONSTRAINT asset_usage_ledger_usage_kind_valid
    CHECK (usage_kind IN ('SCENE', 'RENDER_PLAN', 'PUBLICATION')),

  CONSTRAINT asset_usage_ledger_hashes_valid
    CHECK (
      usage_identity ~ '^[0-9a-f]{64}$'
      AND content_hash ~ '^[0-9a-f]{64}$'
      AND asset_sha256 ~ '^[0-9a-f]{64}$'
      AND rights_decision_hash ~ '^[0-9a-f]{64}$'
      AND rights_policy_hash ~ '^[0-9a-f]{64}$'
      AND (
        derivative_content_hash IS NULL
        OR derivative_content_hash ~ '^[0-9a-f]{64}$'
      )
      AND (
        render_plan_hash IS NULL
        OR render_plan_hash ~ '^[0-9a-f]{64}$'
      )
      AND (
        publication_hash IS NULL
        OR publication_hash ~ '^[0-9a-f]{64}$'
      )
    ),

  CONSTRAINT asset_usage_ledger_texts_bounded
    CHECK (
      btrim(asset_id) <> '' AND length(asset_id) <= 256
      AND btrim(asset_version_id) <> '' AND length(asset_version_id) <= 256
      AND btrim(usage_slot) <> '' AND length(usage_slot) <= 256
      AND btrim(rights_decision_id) <> '' AND length(rights_decision_id) <= 256
      AND btrim(rights_policy_id) <> '' AND length(rights_policy_id) <= 256
      AND btrim(rights_policy_version) <> '' AND length(rights_policy_version) <= 256
      AND (scene_id IS NULL OR (btrim(scene_id) <> '' AND length(scene_id) <= 256))
      AND (render_plan_id IS NULL OR (btrim(render_plan_id) <> '' AND length(render_plan_id) <= 256))
      AND (render_plan_version IS NULL OR (btrim(render_plan_version) <> '' AND length(render_plan_version) <= 256))
      AND (publication_id IS NULL OR (btrim(publication_id) <> '' AND length(publication_id) <= 256))
      AND (publication_version IS NULL OR (btrim(publication_version) <> '' AND length(publication_version) <= 256))
      AND (derivative_id IS NULL OR (btrim(derivative_id) <> '' AND length(derivative_id) <= 256))
      AND (derivative_identity IS NULL OR (btrim(derivative_identity) <> '' AND length(derivative_identity) <= 256))
    ),

  CONSTRAINT asset_usage_ledger_derivative_group_valid
    CHECK (
      (derivative_id IS NULL AND derivative_identity IS NULL AND derivative_content_hash IS NULL)
      OR
      (derivative_id IS NOT NULL AND derivative_identity IS NOT NULL AND derivative_content_hash IS NOT NULL)
    ),

  CONSTRAINT asset_usage_ledger_render_plan_group_valid
    CHECK (
      (render_plan_id IS NULL AND render_plan_version IS NULL AND render_plan_hash IS NULL)
      OR
      (render_plan_id IS NOT NULL AND render_plan_version IS NOT NULL AND render_plan_hash IS NOT NULL)
    ),

  CONSTRAINT asset_usage_ledger_publication_group_valid
    CHECK (
      (publication_id IS NULL AND publication_version IS NULL AND publication_hash IS NULL)
      OR
      (publication_id IS NOT NULL AND publication_version IS NOT NULL AND publication_hash IS NOT NULL)
    ),

  CONSTRAINT asset_usage_ledger_context_valid
    CHECK (
      (production_run_id IS NULL OR story_id IS NOT NULL)
      AND (usage_kind <> 'SCENE' OR scene_id IS NOT NULL)
      AND (usage_kind <> 'RENDER_PLAN' OR render_plan_id IS NOT NULL)
      AND (usage_kind <> 'PUBLICATION' OR publication_id IS NOT NULL)
    ),

  CONSTRAINT asset_usage_ledger_rights_snapshot_valid
    CHECK (
      rights_decision_schema_version = 'rights-decision.v1'
      AND rights_decision_snapshot ?& ARRAY[
        'schemaVersion', 'decisionId', 'decisionHash', 'policyId',
        'policyVersion', 'policyHash', 'workspaceId', 'channelProfileId',
        'assetId', 'assetVersionId', 'assetSha256', 'decision', 'usePurpose'
      ]
      AND (
      jsonb_typeof(rights_decision_snapshot) = 'object'
      AND octet_length(rights_decision_snapshot::text) <= 65536
      AND rights_decision_snapshot ->> 'schemaVersion' = rights_decision_schema_version
      AND rights_decision_snapshot ->> 'decisionId' = rights_decision_id
      AND rights_decision_snapshot ->> 'decisionHash' = rights_decision_hash
      AND rights_decision_snapshot ->> 'policyId' = rights_policy_id
      AND rights_decision_snapshot ->> 'policyVersion' = rights_policy_version
      AND rights_decision_snapshot ->> 'policyHash' = rights_policy_hash
      AND rights_decision_snapshot ->> 'workspaceId' = workspace_id::text
      AND rights_decision_snapshot ->> 'channelProfileId' = channel_profile_id::text
      AND rights_decision_snapshot ->> 'assetId' = asset_id
      AND rights_decision_snapshot ->> 'assetVersionId' = asset_version_id
      AND rights_decision_snapshot ->> 'assetSha256' = asset_sha256
      AND rights_decision_snapshot ->> 'decision' = 'ALLOW'
      AND rights_decision_snapshot ->> 'usePurpose' = CASE usage_kind
        WHEN 'SCENE' THEN 'RENDER_PLAN_FREEZE'
        WHEN 'RENDER_PLAN' THEN 'RENDER_PLAN_FREEZE'
        WHEN 'PUBLICATION' THEN 'PUBLICATION'
      END
      ) IS TRUE
    )
);

CREATE INDEX asset_usage_ledger_channel_occurred_idx
  ON asset_usage_ledger_entries (
    workspace_id, channel_profile_id, occurred_at DESC, usage_identity
  );

CREATE INDEX asset_usage_ledger_asset_version_idx
  ON asset_usage_ledger_entries (
    workspace_id, asset_version_id, occurred_at DESC, usage_identity
  );

CREATE INDEX asset_usage_ledger_asset_idx
  ON asset_usage_ledger_entries (
    workspace_id, asset_id, occurred_at DESC, usage_identity
  );

CREATE INDEX asset_usage_ledger_derivative_idx
  ON asset_usage_ledger_entries (
    workspace_id, derivative_id, occurred_at DESC, usage_identity
  ) WHERE derivative_id IS NOT NULL;

CREATE INDEX asset_usage_ledger_story_idx
  ON asset_usage_ledger_entries (
    workspace_id, story_id, occurred_at DESC, usage_identity
  ) WHERE story_id IS NOT NULL;

CREATE INDEX asset_usage_ledger_render_plan_idx
  ON asset_usage_ledger_entries (
    workspace_id, render_plan_id, render_plan_version,
    occurred_at DESC, usage_identity
  ) WHERE render_plan_id IS NOT NULL;

CREATE INDEX asset_usage_ledger_production_run_idx
  ON asset_usage_ledger_entries (
    workspace_id, production_run_id, occurred_at DESC, usage_identity
  ) WHERE production_run_id IS NOT NULL;

CREATE INDEX asset_usage_ledger_publication_idx
  ON asset_usage_ledger_entries (
    workspace_id, publication_id, publication_version,
    occurred_at DESC, usage_identity
  ) WHERE publication_id IS NOT NULL;

CREATE INDEX asset_usage_ledger_rights_decision_idx
  ON asset_usage_ledger_entries (
    workspace_id, rights_decision_id, rights_decision_hash,
    occurred_at DESC, usage_identity
  );

CREATE FUNCTION reject_asset_usage_ledger_mutation_0016()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' AND pg_relation_size(TG_RELID) = 0 THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION
    'Asset Usage Ledger is append-only and retained indefinitely';
END;
$$;

CREATE TRIGGER asset_usage_ledger_rows_immutable
BEFORE UPDATE OR DELETE ON asset_usage_ledger_entries
FOR EACH ROW
EXECUTE FUNCTION reject_asset_usage_ledger_mutation_0016();

CREATE TRIGGER asset_usage_ledger_truncate_forbidden
BEFORE TRUNCATE ON asset_usage_ledger_entries
FOR EACH STATEMENT
EXECUTE FUNCTION reject_asset_usage_ledger_mutation_0016();
