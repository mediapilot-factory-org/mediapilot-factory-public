-- S10BIS-019 Option A: immutable operator evidence; installation changes no business row.
CREATE TABLE render_variety_recoveries (
  build_step_run_id uuid PRIMARY KEY REFERENCES step_runs(id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  workflow_run_id uuid NOT NULL UNIQUE REFERENCES workflow_runs(id),
  production_run_id uuid NOT NULL REFERENCES production_runs(id),
  source_step_run_id uuid NOT NULL REFERENCES step_runs(id),
  source_snapshot_hash text NOT NULL CHECK (source_snapshot_hash ~ '^[0-9a-f]{64}$'),
  approved_by uuid NOT NULL REFERENCES users(id),
  approved_at timestamptz NOT NULL,
  evidence_hash text NOT NULL CHECK (evidence_hash ~ '^[0-9a-f]{64}$'),
  evidence jsonb NOT NULL,
  CONSTRAINT render_variety_recovery_evidence_valid CHECK (coalesce(
    jsonb_typeof(evidence)='object' AND octet_length(evidence::text)<=1048576
    AND evidence->>'schemaVersion'='render-variety-recovery.v1'
    AND evidence->>'scope'='S10BIS_019_RENDER_VARIETY_RECOVERY'
    AND evidence->>'buildStepRunId'=build_step_run_id::text
    AND evidence->>'workspaceId'=workspace_id::text
    AND evidence->>'workflowRunId'=workflow_run_id::text
    AND evidence->>'productionRunId'=production_run_id::text
    AND evidence->>'sourceStepRunId'=source_step_run_id::text
    AND evidence->>'sourceSnapshotHash'=source_snapshot_hash
    AND evidence->>'approvedBy'=approved_by::text
    AND (evidence->>'approvedAt')::timestamptz=approved_at
    AND evidence->>'evidenceHash'=evidence_hash
    AND evidence->>'nextAttemptNumber'='2' AND evidence->>'nextManualRetryCount'='1'
    AND evidence#>>'{originalReport,decision}'='BLOCK'
    AND evidence#>>'{derivedReport,decision}' IN ('PASS','PENALTY'),false))
);
CREATE FUNCTION guard_render_variety_recovery()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Render Variety recovery evidence is immutable';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM step_runs target
    JOIN workflow_runs workflow ON workflow.id=target.workflow_run_id
    JOIN production_runs production ON production.id=workflow.production_run_id
      AND production.workflow_run_id=workflow.id AND production.workspace_id=workflow.workspace_id
    JOIN step_runs source ON source.id=NEW.source_step_run_id AND source.workflow_run_id=workflow.id
    JOIN workspace_memberships member ON member.workspace_id=workflow.workspace_id AND member.user_id=NEW.approved_by
    JOIN users actor ON actor.id=member.user_id AND actor.status='ACTIVE'
    WHERE target.id=NEW.build_step_run_id AND target.step_key='render.build_plan'
      AND target.status='BLOCKED' AND target.attempt_count=1 AND target.manual_retry_count=0
      AND target.max_manual_retries>=1 AND target.reconciled_replay_count=0
      AND target.version=(NEW.evidence->>'originalStepVersion')::integer
      AND target.error_code='RENDER_PLAN_FREEZE_INVALID'
      AND target.error_details->>'message'='A BLOCK VarietyReport prevents RenderPlan freeze.'
      AND target.error_details->>'retryable'='false'
      AND workflow.id=NEW.workflow_run_id AND workflow.workspace_id=NEW.workspace_id
      AND workflow.correlation_id::text=NEW.evidence->>'correlationId'
      AND workflow.status='RUNNING' AND production.status='RUNNING'
      AND production.id=NEW.production_run_id AND production.story_id::text=NEW.evidence->>'storyId'
      AND production.channel_profile_id::text=NEW.evidence->>'channelProfileId'
      AND source.step_key='media.resolve_assets' AND source.status='SUCCEEDED'
      AND source.asset_resolution_content_hash=NEW.source_snapshot_hash
      AND source.asset_resolution_snapshot->>'scriptVersionId'=NEW.evidence->>'scriptVersionId'
      AND member.role IN ('OWNER','OPERATOR')
      AND NOT EXISTS(SELECT 1 FROM render_plan_freeze_snapshots frozen
        WHERE frozen.workspace_id=NEW.workspace_id AND frozen.production_run_id=NEW.production_run_id)
  ) THEN
    RAISE EXCEPTION 'Render Variety recovery requires exact blocked-run operator authority';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER render_variety_recovery_guard
  BEFORE INSERT OR UPDATE OR DELETE ON render_variety_recoveries
  FOR EACH ROW EXECUTE FUNCTION guard_render_variety_recovery();

CREATE FUNCTION guard_render_variety_recovery_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM render_variety_recoveries) THEN
    RAISE EXCEPTION 'Render Variety recovery evidence is immutable';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER render_variety_recovery_truncate_guard
  BEFORE TRUNCATE ON render_variety_recoveries
  FOR EACH STATEMENT EXECUTE FUNCTION guard_render_variety_recovery_truncate();
