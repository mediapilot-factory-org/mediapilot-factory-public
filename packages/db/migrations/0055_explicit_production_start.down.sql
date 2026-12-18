LOCK TABLE production_start_authorizations,render_variety_recoveries,render_plan_freeze_snapshots IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM render_plan_freeze_snapshots WHERE snapshot ? 'varietyReview' OR snapshot ? 'evidenceEncoding') THEN RAISE EXCEPTION '0055 rollback refuses to discard pedagogical freeze evidence'; END IF; IF EXISTS(SELECT 1 FROM production_start_authorizations) THEN RAISE EXCEPTION '0055 rollback refuses to destroy production start evidence'; END IF; END $$;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM render_variety_recoveries WHERE evidence ? 'varietyReview') THEN RAISE EXCEPTION '0055 rollback refuses to discard pedagogical review authority'; END IF; END $$;
ALTER TABLE render_plan_freeze_snapshots DROP CONSTRAINT render_plan_freeze_snapshot_valid;
ALTER TABLE render_plan_freeze_snapshots ADD CONSTRAINT render_plan_freeze_snapshot_valid CHECK (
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
    );
ALTER TABLE render_variety_recoveries DROP CONSTRAINT render_variety_recovery_evidence_valid;
ALTER TABLE render_variety_recoveries ADD CONSTRAINT render_variety_recovery_evidence_valid CHECK (coalesce(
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
    AND evidence#>>'{derivedReport,decision}' IN ('PASS','PENALTY'),false));

CREATE OR REPLACE FUNCTION guard_render_variety_recovery()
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

DROP TABLE production_start_authorizations;
