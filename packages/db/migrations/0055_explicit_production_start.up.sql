-- New reviewed freezes retain complete lossless evidence within the unchanged JSONB cap.
ALTER TABLE render_plan_freeze_snapshots DROP CONSTRAINT render_plan_freeze_snapshot_valid;
ALTER TABLE render_plan_freeze_snapshots ADD CONSTRAINT render_plan_freeze_snapshot_valid CHECK (coalesce(

      jsonb_typeof(snapshot) = 'object'
      AND octet_length(snapshot::text) <= 1048576
      AND (snapshot ?& ARRAY[
        'schemaVersion', 'workspaceId', 'channelProfileId', 'storyId',
        'renderPlanId', 'productionRunId', 'renderPlanVersionNumber',
        'sourceRenderPlanContentHash', 'frozenRenderPlanContentHash',
        'varietyReportContentHash', 'freezeIdentity', 'freezeContentHash',
        'frozenAt', 'sourceRenderPlan', 'frozenRenderPlan', 'varietyReport',
        'sceneSelections', 'historicalCorpus', 'assets', 'expectedUsageLedgerEntries'
      ] OR (snapshot ?& ARRAY['evidenceEncoding','evidenceBytes','evidenceHash','evidence']
        AND snapshot->>'evidenceEncoding'='deflate-raw-json.v1'
        AND jsonb_typeof(snapshot->'evidence')='string'
        AND snapshot->>'evidenceHash' ~ '^[0-9a-f]{64}$'
        AND jsonb_typeof(snapshot->'evidenceBytes')='number'
        AND (snapshot->>'evidenceBytes')::integer BETWEEN 1 AND 4194304))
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
    ,false));

-- ADR-032: additive authority, no historical production rewrite.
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
    AND (evidence#>>'{derivedReport,decision}' IN ('PASS','PENALTY') OR (evidence ? 'varietyReview' AND evidence#>>'{varietyReview,set,variety,schemaVersion}'='variety-editorial-target.v1' AND evidence#>>'{derivedReport,decision}'='BLOCK' AND evidence->'downgradedSceneIds'='[]'::jsonb)),false));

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
      AND (NOT (NEW.evidence ? 'varietyReview') OR member.role='OWNER')
      AND NOT EXISTS(SELECT 1 FROM render_plan_freeze_snapshots frozen
        WHERE frozen.workspace_id=NEW.workspace_id AND frozen.production_run_id=NEW.production_run_id)
  ) THEN
    RAISE EXCEPTION 'Render Variety recovery requires exact blocked-run operator authority';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE production_start_authorizations (
 kickoff_receipt_id uuid PRIMARY KEY REFERENCES story_approved_kickoff_receipts(id) ON DELETE RESTRICT,
 command_id uuid NOT NULL UNIQUE,
 authorized_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 authorized_at timestamptz NOT NULL,
 authorization_hash text NOT NULL CHECK(authorization_hash ~ '^[0-9a-f]{64}$'),
 evidence jsonb NOT NULL CHECK(COALESCE(jsonb_typeof(evidence)='object' AND octet_length(evidence::text)<=262144
  AND evidence->>'schemaVersion'='production-start.v1'
  AND evidence->>'kickoffReceiptId'=kickoff_receipt_id::text
  AND evidence->>'actorId'=authorized_by::text
  AND (evidence->>'authorizedAt')::timestamptz=authorized_at
  AND evidence#>>'{command,commandId}'=command_id::text
  AND (evidence#>>'{command,maximumMinor}')::bigint>0
  AND evidence#>>'{command,currency}' ~ '^[A-Z]{3}$'
  AND evidence#>>'{command,editorialDossierContentHash}' ~ '^[0-9a-f]{64}$'
  AND evidence#>>'{command,sourceDossier,contentHash}'=evidence#>>'{command,dossierHash}',false))
);
CREATE TRIGGER production_start_immutable BEFORE UPDATE OR DELETE ON production_start_authorizations
 FOR EACH ROW EXECUTE FUNCTION prevent_editorial_review_evidence_mutation();
CREATE TRIGGER production_start_nonempty_truncate_guard BEFORE TRUNCATE ON production_start_authorizations
 FOR EACH STATEMENT EXECUTE FUNCTION reject_nonempty_editorial_review_truncate_0053();
