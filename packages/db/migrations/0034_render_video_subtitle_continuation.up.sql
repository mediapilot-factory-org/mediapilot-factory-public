-- S10BIS-019: one bounded continuation after the subtitle authority fix.
CREATE TABLE render_video_subtitle_continuations (
  step_run_id uuid PRIMARY KEY REFERENCES step_runs(id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  workflow_run_id uuid NOT NULL UNIQUE REFERENCES workflow_runs(id),
  production_run_id uuid NOT NULL REFERENCES production_runs(id),
  approved_by uuid NOT NULL REFERENCES users(id),
  approved_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL,
  required_revision text NOT NULL,
  max_uses smallint NOT NULL DEFAULT 1,
  use_count smallint NOT NULL DEFAULT 1,
  prior_continuation_evidence_hash text NOT NULL CHECK (prior_continuation_evidence_hash ~ '^[0-9a-f]{64}$'),
  evidence_hash text NOT NULL CHECK (evidence_hash ~ '^[0-9a-f]{64}$'),
  evidence jsonb NOT NULL,
  CONSTRAINT render_video_subtitle_continuation_single_use CHECK (max_uses = 1 AND use_count = 1),
  CONSTRAINT render_video_subtitle_continuation_revision CHECK (
    required_revision = '9b5b3c88aa67fc5a85226192779ddcf2873fe124'
  ),
  CONSTRAINT render_video_subtitle_continuation_exact_run CHECK (
    workflow_run_id = '6fa931fd-3f7d-5d94-a535-4f18153fe2be'::uuid
    AND production_run_id = '959326a4-a9bc-5ec4-ab8d-2c23e24e870f'::uuid
    AND step_run_id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
  ),
  CONSTRAINT render_video_subtitle_continuation_evidence_valid CHECK (coalesce(
    jsonb_typeof(evidence)='object'
    AND octet_length(evidence::text)<=65536
    AND evidence->>'schemaVersion'='render-video-continuation.v2'
    AND evidence->>'scope'='S10BIS_019_RENDER_VIDEO_SUBTITLE_CONTINUATION'
    AND evidence->>'stepRunId'=step_run_id::text
    AND evidence->>'workspaceId'=workspace_id::text
    AND evidence->>'workflowRunId'=workflow_run_id::text
    AND evidence->>'productionRunId'=production_run_id::text
    AND evidence->>'approvedBy'=approved_by::text
    AND (evidence->>'approvedAt')::timestamptz=approved_at
    AND (evidence->>'consumedAt')::timestamptz=consumed_at
    AND evidence->>'requiredRevision'=required_revision
    AND (evidence->>'maxUses')::smallint=max_uses
    AND (evidence->>'useCount')::smallint=use_count
    AND evidence->>'evidenceHash'=evidence_hash
    AND evidence->>'priorAttemptCount'='4'
    AND evidence->>'manualRetryCount'='1'
    AND evidence->>'maxManualRetries'='1'
    AND evidence->>'priorReconciledReplayCount'='2'
    AND evidence->>'nextAttemptNumber'='5'
    AND evidence->>'nextReconciledReplayCount'='3'
    AND evidence->>'priorContinuationEvidenceHash'=prior_continuation_evidence_hash, false))
);

CREATE FUNCTION guard_render_video_subtitle_continuation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Render video subtitle continuation evidence is immutable';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM step_runs step
    JOIN workflow_runs workflow ON workflow.id=step.workflow_run_id
    JOIN production_runs production ON production.id=workflow.production_run_id
      AND production.workflow_run_id=workflow.id
      AND production.workspace_id=workflow.workspace_id
    JOIN workspace_memberships member ON member.workspace_id=workflow.workspace_id
      AND member.user_id=NEW.approved_by
    JOIN users actor ON actor.id=member.user_id AND actor.status='ACTIVE'
    WHERE step.id=NEW.step_run_id
      AND step.id='e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
      AND workflow.id='6fa931fd-3f7d-5d94-a535-4f18153fe2be'::uuid
      AND production.id='959326a4-a9bc-5ec4-ab8d-2c23e24e870f'::uuid
      AND step.step_key='render.video'
      AND step.status='BLOCKED'
      AND step.attempt_count=4
      AND step.max_attempts=1
      AND step.manual_retry_count=1
      AND step.max_manual_retries=1
      AND step.reconciled_replay_count=2
      AND step.version=(NEW.evidence->>'originalStepVersion')::integer
      AND step.error_code='SUBTITLE_BURN_EVIDENCE_INVALID'
      AND step.error_details->>'retryable'='false'
      AND step.error_details->>'reconciliationRequired' IS DISTINCT FROM 'true'
      AND step.error_details->>'classification' IS DISTINCT FROM 'UNKNOWN_RESULT'
      AND step.output_ref IS NULL
      AND workflow.id=NEW.workflow_run_id
      AND workflow.workspace_id=NEW.workspace_id
      AND workflow.correlation_id::text=NEW.evidence->>'correlationId'
      AND workflow.status='RUNNING'
      AND production.status='RUNNING'
      AND production.id=NEW.production_run_id
      AND member.role IN ('OWNER','OPERATOR')
      AND NEW.required_revision='9b5b3c88aa67fc5a85226192779ddcf2873fe124'
      AND NEW.max_uses=1
      AND NEW.use_count=1
      AND NEW.consumed_at=NEW.approved_at
      AND (SELECT count(*) FROM job_attempts attempt WHERE attempt.step_run_id=step.id)=4
      AND (
        SELECT count(*) FROM job_attempts attempt
        WHERE attempt.step_run_id=step.id
          AND attempt.attempt_number BETWEEN 1 AND 4
          AND attempt.status='FAILED'
          AND attempt.recovery_policy='AUTOMATIC'
      )=4
      AND EXISTS (
        SELECT 1 FROM job_attempts attempt
        WHERE attempt.step_run_id=step.id
          AND attempt.attempt_number=4
          AND attempt.error_code='SUBTITLE_BURN_EVIDENCE_INVALID'
          AND attempt.job_payload->>'jobType'='render.video'
          AND attempt.job_payload->>'stepKey'='render.video'
          AND attempt.job_payload->>'workflowRunId'=workflow.id::text
          AND attempt.job_payload->>'stepRunId'=step.id::text
          AND attempt.job_payload->>'workspaceId'=workflow.workspace_id::text
          AND attempt.job_payload->>'correlationId'=workflow.correlation_id::text
      )
      AND EXISTS (
        SELECT 1 FROM render_video_continuations continuation
        WHERE continuation.step_run_id=step.id
          AND continuation.workflow_run_id=workflow.id
          AND continuation.workspace_id=workflow.workspace_id
          AND continuation.evidence_hash=NEW.prior_continuation_evidence_hash
          AND continuation.evidence->>'schemaVersion'='render-video-continuation.v1'
          AND continuation.evidence->>'scope'='S10BIS_019_RENDER_VIDEO_CONTINUATION'
          AND continuation.evidence->>'nextAttemptNumber'='4'
          AND continuation.evidence->>'nextReconciledReplayCount'='2'
      )
      AND NOT EXISTS (
        SELECT 1 FROM job_attempts next_attempt
        WHERE next_attempt.step_run_id=step.id AND next_attempt.attempt_number>=5
      )
      AND NOT EXISTS (
        SELECT 1 FROM artifacts artifact
        WHERE artifact.workspace_id=workflow.workspace_id
          AND artifact.production_run_id=production.id
          AND artifact.artifact_type='VIDEO_MASTER'
          AND artifact.status='READY'
      )
  ) THEN
    RAISE EXCEPTION 'Render video subtitle continuation requires exact fourth-attempt operator authority';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER render_video_subtitle_continuation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON render_video_subtitle_continuations
  FOR EACH ROW EXECUTE FUNCTION guard_render_video_subtitle_continuation();

CREATE FUNCTION guard_render_video_subtitle_continuation_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM render_video_subtitle_continuations) THEN
    RAISE EXCEPTION 'Render video subtitle continuation evidence is immutable';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER render_video_subtitle_continuation_truncate_guard
  BEFORE TRUNCATE ON render_video_subtitle_continuations
  FOR EACH STATEMENT EXECUTE FUNCTION guard_render_video_subtitle_continuation_truncate();

CREATE OR REPLACE FUNCTION enforce_step_run_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE  automatic_retry boolean;
  manual_retry boolean;
  dependency_unblock boolean;
  reconciled_replay boolean;
  render_video_recovery boolean;
  render_video_continuation boolean;
  render_video_subtitle_continuation boolean;
BEGIN
  IF NEW.reconciled_replay_count = 3 AND OLD.reconciled_replay_count <> 3 THEN
    IF NOT coalesce(
      OLD.step_key='media.generate_voice' AND OLD.status='BLOCKED'
      AND NEW.status='QUEUED' AND OLD.attempt_count=3 AND OLD.max_attempts=1
      AND NEW.max_attempts=1 AND OLD.manual_retry_count=0 AND NEW.manual_retry_count=0
      AND OLD.reconciled_replay_count=2 AND OLD.error_code='MEDIA_PRODUCTION_UNEXPECTED_ERROR'
      AND OLD.error_details->>'retryable'='false'
      AND NEW.error_details->>'reconciledReplayPending'='true'
      AND NEW.error_details->>'reconciliationOutcome'='PROVIDER_SUCCESS_BYTES_IRRECOVERABLE'
      AND EXISTS (
        SELECT 1 FROM job_attempts j
        JOIN audio_master_generations g ON g.step_run_id=OLD.id AND g.workflow_run_id=OLD.workflow_run_id
        JOIN workspace_memberships m ON m.workspace_id=g.workspace_id AND m.user_id=j.reconciled_by
        JOIN users actor ON actor.id=m.user_id AND actor.status='ACTIVE'
        WHERE j.step_run_id=OLD.id AND j.attempt_number=3 AND j.status='FAILED'
          AND j.error_code='MEDIA_PRODUCTION_UNEXPECTED_ERROR'
          AND j.replay_authorized_at IS NOT NULL AND j.reconciled_at=j.replay_authorized_at
          AND m.role IN ('OWNER','OPERATOR') AND g.status='CREATING' AND g.attempt_number=3
          AND g.artifact_id IS NULL AND g.manifest_json IS NULL AND g.provider_request_id IS NULL
          AND j.reconciliation_evidence->>'outcome'='PROVIDER_SUCCESS_BYTES_IRRECOVERABLE'
          AND j.reconciliation_evidence->>'evidenceHash'=NEW.error_details->>'reconciliationEvidenceHash'
          AND j.reconciliation_evidence->>'workflowRunId'=OLD.workflow_run_id::text
          AND j.reconciliation_evidence->>'stepRunId'=OLD.id::text
          AND j.reconciliation_evidence->>'jobAttemptId'=j.id::text
          AND j.reconciliation_evidence->>'workspaceId'=g.workspace_id::text
          AND j.reconciliation_evidence->>'scriptVersionId'=g.script_version_id::text
          AND j.reconciliation_evidence->>'correlationId'=g.correlation_id::text
          AND j.reconciliation_evidence#>>'{providerEvidence,providerRunId}'=g.provider_run_id::text
          AND j.reconciliation_evidence#>>'{providerEvidence,approval,providerRunId}'=g.provider_run_id::text
          AND j.reconciliation_evidence#>>'{providerEvidence,approval,kind}'='IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE'
          AND j.reconciliation_evidence#>>'{providerEvidence,approval,scope}'='S10BIS_019_ATTEMPT4_VOICE_RECOVERY'
          AND j.reconciliation_evidence#>>'{providerEvidence,approval,expectedNextAttempt}'='4'
          AND j.reconciliation_evidence#>>'{providerEvidence,approval,exactlyOneProviderCall}'='true'
      )
      OR (
        OLD.step_key='render.video' AND OLD.status='BLOCKED'
        AND OLD.id='e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
        AND NEW.status='QUEUED' AND OLD.attempt_count=4 AND OLD.max_attempts=1
        AND NEW.max_attempts=1 AND OLD.manual_retry_count=1 AND NEW.manual_retry_count=1
        AND OLD.reconciled_replay_count=2 AND NEW.reconciled_replay_count=3
        AND OLD.error_code='SUBTITLE_BURN_EVIDENCE_INVALID'
        AND OLD.error_details->>'retryable'='false'
        AND OLD.error_details->>'reconciliationRequired' IS DISTINCT FROM 'true'
        AND OLD.error_details->>'classification' IS DISTINCT FROM 'UNKNOWN_RESULT'
        AND NEW.error_details->>'reconciledReplayPending'='true'
        AND NEW.error_details->>'continuationScope'='S10BIS_019_RENDER_VIDEO_SUBTITLE_CONTINUATION'
        AND EXISTS (
          SELECT 1 FROM render_video_subtitle_continuations continuation
          WHERE continuation.step_run_id=OLD.id
            AND continuation.workflow_run_id=OLD.workflow_run_id
            AND continuation.evidence_hash=NEW.error_details->>'continuationEvidenceHash'
            AND continuation.evidence->>'originalStepVersion'=OLD.version::text
            AND continuation.evidence->>'nextAttemptNumber'='5'
            AND continuation.evidence->>'nextReconciledReplayCount'='3'
            AND continuation.required_revision='9b5b3c88aa67fc5a85226192779ddcf2873fe124'
            AND continuation.max_uses=1
            AND continuation.use_count=1
        )
      ), false) THEN
      RAISE EXCEPTION 'Fourth voice recovery requires exact retained operator evidence';
    END IF;
  END IF;

  automatic_retry :=
    OLD.status = 'FAILED'
    AND NEW.status = 'QUEUED'
    AND OLD.error_details ->> 'retryable' = 'true'
    AND OLD.attempt_count < OLD.max_attempts
    AND NEW.manual_retry_count = OLD.manual_retry_count
    AND NEW.reconciled_replay_count = OLD.reconciled_replay_count;

  manual_retry :=
    OLD.status IN ('FAILED', 'BLOCKED')
    AND NEW.status = 'QUEUED'
    AND OLD.error_code IS NOT NULL
    AND OLD.error_details ->> 'retryable' = 'false'
    AND NEW.manual_retry_count = OLD.manual_retry_count + 1
    AND NEW.reconciled_replay_count = OLD.reconciled_replay_count
    AND NEW.error_details ->> 'manualRetryPending' = 'true';

  dependency_unblock :=
    OLD.status = 'BLOCKED'
    AND NEW.status = 'QUEUED'
    AND OLD.error_code IS NULL
    AND NEW.manual_retry_count = OLD.manual_retry_count
    AND NEW.reconciled_replay_count = OLD.reconciled_replay_count;

  render_video_recovery :=
    OLD.status = 'BLOCKED'
    AND NEW.status = 'QUEUED'
    AND OLD.step_key = 'render.video'
    AND OLD.attempt_count = 2
    AND OLD.max_attempts = 1
    AND NEW.max_attempts = 1
    AND OLD.manual_retry_count = 1
    AND NEW.manual_retry_count = 1
    AND OLD.max_manual_retries = 1
    AND NEW.max_manual_retries = 1
    AND OLD.reconciled_replay_count = 0
    AND NEW.reconciled_replay_count = 1
    AND OLD.error_code = 'VIDEO_CONCAT_OUTPUT_INVALID'
    AND OLD.error_details ->> 'retryable' = 'false'
    AND NEW.error_details ->> 'reconciledReplayPending' = 'true'
    AND NEW.error_details ->> 'recoveryScope' = 'S10BIS_019_RENDER_VIDEO_RECOVERY'
    AND EXISTS (
      SELECT 1
      FROM render_video_recoveries recovery
      WHERE recovery.step_run_id = OLD.id
        AND recovery.workflow_run_id = OLD.workflow_run_id
        AND recovery.evidence_hash = NEW.error_details ->> 'recoveryEvidenceHash'
        AND recovery.evidence ->> 'scope' = 'S10BIS_019_RENDER_VIDEO_RECOVERY'
        AND recovery.evidence ->> 'originalStepVersion' = OLD.version::text
        AND recovery.evidence ->> 'nextAttemptNumber' = '3'
        AND recovery.evidence ->> 'nextReconciledReplayCount' = '1'
    );

  render_video_continuation :=
    OLD.status = 'BLOCKED'
    AND NEW.status = 'QUEUED'
    AND OLD.step_key = 'render.video'
    AND OLD.id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
    AND OLD.attempt_count = 3
    AND OLD.max_attempts = 1
    AND NEW.max_attempts = 1
    AND OLD.manual_retry_count = 1
    AND NEW.manual_retry_count = 1
    AND OLD.max_manual_retries = 1
    AND NEW.max_manual_retries = 1
    AND OLD.reconciled_replay_count = 1
    AND NEW.reconciled_replay_count = 2
    AND OLD.error_code = 'AUDIO_MIX_NARRATION_INVALID'
    AND OLD.error_details ->> 'retryable' = 'false'
    AND NEW.error_details ->> 'reconciledReplayPending' = 'true'
    AND NEW.error_details ->> 'continuationScope' = 'S10BIS_019_RENDER_VIDEO_CONTINUATION'
    AND EXISTS (
      SELECT 1 FROM render_video_continuations continuation
      WHERE continuation.step_run_id = OLD.id
        AND continuation.workflow_run_id = OLD.workflow_run_id
        AND continuation.evidence_hash = NEW.error_details ->> 'continuationEvidenceHash'
        AND continuation.evidence ->> 'scope' = 'S10BIS_019_RENDER_VIDEO_CONTINUATION'
        AND continuation.evidence ->> 'originalStepVersion' = OLD.version::text
        AND continuation.evidence ->> 'nextAttemptNumber' = '4'
        AND continuation.evidence ->> 'nextReconciledReplayCount' = '2'
    );

  render_video_subtitle_continuation :=
    OLD.status = 'BLOCKED'
    AND NEW.status = 'QUEUED'
    AND OLD.step_key = 'render.video'
    AND OLD.id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
    AND OLD.attempt_count = 4
    AND OLD.max_attempts = 1
    AND NEW.max_attempts = 1
    AND OLD.manual_retry_count = 1
    AND NEW.manual_retry_count = 1
    AND OLD.max_manual_retries = 1
    AND NEW.max_manual_retries = 1
    AND OLD.reconciled_replay_count = 2
    AND NEW.reconciled_replay_count = 3
    AND OLD.error_code = 'SUBTITLE_BURN_EVIDENCE_INVALID'
    AND OLD.error_details ->> 'retryable' = 'false'
    AND OLD.error_details ->> 'reconciliationRequired' IS DISTINCT FROM 'true'
    AND OLD.error_details ->> 'classification' IS DISTINCT FROM 'UNKNOWN_RESULT'
    AND NEW.error_details ->> 'reconciledReplayPending' = 'true'
    AND NEW.error_details ->> 'continuationScope' = 'S10BIS_019_RENDER_VIDEO_SUBTITLE_CONTINUATION'
    AND EXISTS (
      SELECT 1 FROM render_video_subtitle_continuations continuation
      WHERE continuation.step_run_id = OLD.id
        AND continuation.workflow_run_id = OLD.workflow_run_id
        AND continuation.evidence_hash = NEW.error_details ->> 'continuationEvidenceHash'
        AND continuation.evidence ->> 'scope' = 'S10BIS_019_RENDER_VIDEO_SUBTITLE_CONTINUATION'
        AND continuation.evidence ->> 'originalStepVersion' = OLD.version::text
        AND continuation.evidence ->> 'nextAttemptNumber' = '5'
        AND continuation.evidence ->> 'nextReconciledReplayCount' = '3'
        AND continuation.required_revision = '9b5b3c88aa67fc5a85226192779ddcf2873fe124'
        AND continuation.max_uses = 1
        AND continuation.use_count = 1
    );

  reconciled_replay :=
    (
  OLD.status = 'BLOCKED'
      AND NEW.status = 'QUEUED'
      AND OLD.step_key = 'media.generate_voice'
      AND NEW.reconciled_replay_count = OLD.reconciled_replay_count + 1
      AND NEW.manual_retry_count = OLD.manual_retry_count
      AND NEW.error_details ->> 'reconciledReplayPending' = 'true'
      AND (
        (
          OLD.error_code = 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
          AND OLD.error_details ->> 'retryable' = 'false'
          AND OLD.reconciled_replay_count BETWEEN 0 AND 1
          AND OLD.attempt_count = OLD.reconciled_replay_count + 1
        )
        OR (
          OLD.error_code = 'MEDIA_PRODUCTION_UNEXPECTED_ERROR'
          AND OLD.attempt_count = 3
          AND OLD.max_attempts = 1
          AND OLD.manual_retry_count = 0
          AND OLD.reconciled_replay_count = 2
          AND NEW.reconciled_replay_count = 3
          AND NEW.error_details ->> 'reconciliationOutcome' =
            'PROVIDER_SUCCESS_BYTES_IRRECOVERABLE'
        )
      )
    )
    OR render_video_recovery
    OR render_video_continuation
    OR render_video_subtitle_continuation;

  IF OLD.status = 'QUEUED'
    AND NEW.status = 'RUNNING'
  THEN
    IF NEW.attempt_count <> OLD.attempt_count + 1 THEN
      RAISE EXCEPTION
        'Starting a step must increment attempt_count by one';
    END IF;

    IF NEW.lease_expires_at <= now() THEN
      RAISE EXCEPTION
        'A new step lease must expire in the future';
    END IF;
  ELSIF NEW.attempt_count IS DISTINCT FROM OLD.attempt_count THEN
    RAISE EXCEPTION
      'attempt_count can only change when QUEUED becomes RUNNING';
  END IF;  IF NEW.manual_retry_count IS DISTINCT FROM OLD.manual_retry_count
    AND NOT manual_retry
  THEN
    RAISE EXCEPTION
      'manual_retry_count can only increment during a targeted retry';
  END IF;

  IF NEW.reconciled_replay_count IS DISTINCT FROM OLD.reconciled_replay_count
    AND NOT reconciled_replay
  THEN
    RAISE EXCEPTION
      'reconciled_replay_count can only increment after a safe governed reconciliation';
  END IF;

  IF NEW.status = OLD.status THEN
    IF OLD.status = 'RUNNING'
      AND NEW.lease_owner IS DISTINCT FROM OLD.lease_owner
    THEN
      IF OLD.lease_expires_at > now() THEN
        RAISE EXCEPTION
          'A running step lease owner cannot change before expiry';
      END IF;

      IF NEW.lease_owner IS NULL
        OR NEW.lease_expires_at <= now()
      THEN
        RAISE EXCEPTION
          'An expired step recovery requires a valid new lease';
      END IF;
    END IF;

    RETURN NEW;
  END IF;  IF NOT (
    dependency_unblock
    OR automatic_retry
    OR manual_retry
    OR reconciled_replay
    OR (
      OLD.status = 'QUEUED'
      AND NEW.status IN ('RUNNING', 'CANCELED')
    )
    OR (
      OLD.status = 'RUNNING'
      AND NEW.status IN (
        'SUCCEEDED',
        'FAILED',
        'BLOCKED',
        'WAITING_REVIEW',
        'QUEUED'
      )
    )
    OR (
      OLD.status = 'WAITING_REVIEW'
      AND NEW.status IN ('SUCCEEDED', 'FAILED', 'CANCELED')
    )
    OR (
      OLD.status = 'FAILED'
      AND NEW.status = 'CANCELED'
    )
  )
  THEN
    RAISE EXCEPTION
      'Invalid step run transition: % -> %', OLD.status, NEW.status;
  END IF;  IF OLD.status = 'RUNNING'
    AND NEW.status = 'QUEUED'
    AND OLD.lease_expires_at > now()
  THEN
    RAISE EXCEPTION
      'A running step can only be requeued after lease expiry';
  END IF;

  IF OLD.status = 'RUNNING'
    AND NEW.status IN (
      'SUCCEEDED', 'FAILED', 'BLOCKED', 'WAITING_REVIEW'
    )
    AND OLD.lease_expires_at <= now()
  THEN
    RAISE EXCEPTION
      'A step cannot be finalized with an expired lease';
  END IF;

  RETURN NEW;
END;
$$;
