CREATE TABLE render_plan_freeze_snapshots (
  workspace_id uuid NOT NULL,
  channel_profile_id uuid NOT NULL,
  story_id uuid NOT NULL,
  render_plan_id text NOT NULL,
  production_run_id uuid NOT NULL,
  render_plan_version_number integer NOT NULL,
  source_render_plan_content_hash text NOT NULL,
  frozen_render_plan_content_hash text NOT NULL,
  variety_report_content_hash text NOT NULL,
  freeze_identity text NOT NULL,
  freeze_content_hash text NOT NULL,
  frozen_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT render_plan_freeze_snapshots_pkey
    PRIMARY KEY (workspace_id, render_plan_id),
  CONSTRAINT render_plan_freeze_identity_unique
    UNIQUE (workspace_id, freeze_identity),
  CONSTRAINT render_plan_freeze_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT render_plan_freeze_channel_scope_fk
    FOREIGN KEY (channel_profile_id, workspace_id)
    REFERENCES channel_profiles (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT render_plan_freeze_story_scope_fk
    FOREIGN KEY (story_id, workspace_id, channel_profile_id)
    REFERENCES stories (id, workspace_id, channel_profile_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT render_plan_freeze_production_scope_fk
    FOREIGN KEY (production_run_id, workspace_id, channel_profile_id, story_id)
    REFERENCES production_runs (id, workspace_id, channel_profile_id, story_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT render_plan_freeze_version_valid
    CHECK (render_plan_version_number >= 1),
  CONSTRAINT render_plan_freeze_hashes_valid
    CHECK (
      source_render_plan_content_hash ~ '^[0-9a-f]{64}$'
      AND frozen_render_plan_content_hash ~ '^[0-9a-f]{64}$'
      AND variety_report_content_hash ~ '^[0-9a-f]{64}$'
      AND freeze_identity ~ '^[0-9a-f]{64}$'
      AND freeze_content_hash ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT render_plan_freeze_snapshot_valid
    CHECK (
      jsonb_typeof(snapshot) = 'object'
      AND octet_length(snapshot::text) <= 1048576
      AND snapshot ?& ARRAY[
        'schemaVersion', 'workspaceId', 'channelProfileId', 'storyId',
        'renderPlanId', 'productionRunId', 'renderPlanVersionNumber',
        'sourceRenderPlanContentHash', 'frozenRenderPlanContentHash',
        'varietyReportContentHash', 'freezeIdentity', 'freezeContentHash',
        'frozenAt', 'sourceRenderPlan', 'frozenRenderPlan', 'varietyReport',
        'sceneSelections', 'historicalCorpus', 'assets', 'expectedUsageLedgerEntries'
      ]
      AND snapshot ->> 'schemaVersion' = 'render-plan-freeze.v1'
      AND snapshot ->> 'workspaceId' = workspace_id::text
      AND snapshot ->> 'channelProfileId' = channel_profile_id::text
      AND snapshot ->> 'storyId' = story_id::text
      AND snapshot ->> 'renderPlanId' = render_plan_id
      AND snapshot ->> 'productionRunId' = production_run_id::text
      AND (snapshot ->> 'renderPlanVersionNumber')::integer = render_plan_version_number
      AND snapshot ->> 'sourceRenderPlanContentHash' = source_render_plan_content_hash
      AND snapshot ->> 'frozenRenderPlanContentHash' = frozen_render_plan_content_hash
      AND snapshot ->> 'varietyReportContentHash' = variety_report_content_hash
      AND snapshot ->> 'freezeIdentity' = freeze_identity
      AND snapshot ->> 'freezeContentHash' = freeze_content_hash
      AND (snapshot ->> 'frozenAt')::timestamptz = frozen_at
    )
);

CREATE INDEX render_plan_freeze_channel_frozen_idx
  ON render_plan_freeze_snapshots (workspace_id, channel_profile_id, frozen_at DESC, render_plan_id);

CREATE FUNCTION reject_render_plan_freeze_mutation_0018()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' AND pg_relation_size(TG_RELID) = 0 THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'RenderPlan freeze snapshots are immutable';
END;
$$;

CREATE TRIGGER render_plan_freeze_rows_immutable
BEFORE UPDATE OR DELETE ON render_plan_freeze_snapshots
FOR EACH ROW EXECUTE FUNCTION reject_render_plan_freeze_mutation_0018();

CREATE TRIGGER render_plan_freeze_truncate_forbidden
BEFORE TRUNCATE ON render_plan_freeze_snapshots
FOR EACH STATEMENT EXECUTE FUNCTION reject_render_plan_freeze_mutation_0018();
