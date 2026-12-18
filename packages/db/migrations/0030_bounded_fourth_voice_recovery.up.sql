-- S10BIS-019: one final operator-approved recovery after irrecoverable successful TTS bytes.
ALTER TABLE step_runs
  DROP CONSTRAINT step_runs_reconciled_replay_count_valid;

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_reconciled_replay_count_valid
    CHECK (reconciled_replay_count BETWEEN 0 AND 3);

CREATE OR REPLACE FUNCTION enforce_step_run_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE  automatic_retry boolean;
  manual_retry boolean;
  dependency_unblock boolean;
  reconciled_replay boolean;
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
    AND NEW.reconciled_replay_count = OLD.reconciled_replay_count;  reconciled_replay :=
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
    );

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
      'reconciled_replay_count can only increment after a safe voice reconciliation';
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

CREATE OR REPLACE FUNCTION protect_audio_master_provider_run_link()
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

  IF OLD.provider_run_id IS NOT NULL AND NEW.provider_run_id IS NOT NULL
    AND NEW.provider_run_id IS DISTINCT FROM OLD.provider_run_id
    AND OLD.status='CREATING' AND NEW.status='CREATING'
    AND OLD.attempt_number=4 AND NEW.attempt_number=4
    AND OLD.artifact_id IS NULL AND NEW.artifact_id IS NULL
    AND OLD.manifest_json IS NULL AND NEW.manifest_json IS NULL
    AND EXISTS (
      SELECT 1 FROM job_attempts j
      JOIN step_runs s ON s.id=j.step_run_id
      JOIN job_attempts current_job ON current_job.step_run_id=s.id AND current_job.attempt_number=4
      JOIN provider_runs prior ON prior.id=OLD.provider_run_id AND prior.audio_master_generation_id=OLD.id
      JOIN provider_runs winner ON winner.id=NEW.provider_run_id AND winner.audio_master_generation_id=OLD.id
      WHERE j.step_run_id=OLD.step_run_id AND s.workflow_run_id=OLD.workflow_run_id
        AND s.status='RUNNING' AND s.step_key='media.generate_voice'
        AND s.attempt_count=4 AND s.max_attempts=1 AND s.manual_retry_count=0
        AND s.reconciled_replay_count=3 AND s.lease_expires_at>now()
        AND current_job.status='ACTIVE' AND current_job.worker_id=s.lease_owner
        AND j.attempt_number=3 AND j.status='FAILED'
        AND j.replay_authorized_at IS NOT NULL AND j.reconciled_at=j.replay_authorized_at
        AND prior.status='SUCCEEDED' AND prior.provider_type='TTS' AND prior.provider_name='GOOGLE'
        AND prior.metadata->>'attemptNumber'='3' AND prior.metadata->>'maxAttempts'='3'
        AND winner.status='SUCCEEDED' AND winner.provider_type='TTS' AND winner.provider_name='GOOGLE'
        AND winner.metadata->>'attemptNumber'='4' AND winner.metadata->>'maxAttempts'='4'
        AND winner.workspace_id=OLD.workspace_id AND winner.production_run_id=OLD.production_run_id
        AND winner.metadata->>'scriptVersionId'=OLD.script_version_id::text
        AND winner.metadata->>'correlationId'=OLD.correlation_id::text
        AND winner.metadata->>'ssmlHash'=OLD.ssml_hash
        AND winner.metadata->>'voiceConfigHash'=OLD.voice_config_content_hash
        AND j.reconciliation_evidence->>'schemaVersion'='step-reconciliation-evidence.v1'
        AND j.reconciliation_evidence->>'outcome'='PROVIDER_SUCCESS_BYTES_IRRECOVERABLE'
        AND j.reconciliation_evidence->>'workflowRunId'=OLD.workflow_run_id::text
        AND j.reconciliation_evidence->>'stepRunId'=OLD.step_run_id::text
        AND j.reconciliation_evidence->>'jobAttemptId'=j.id::text
        AND j.reconciliation_evidence->>'workspaceId'=OLD.workspace_id::text
        AND j.reconciliation_evidence->>'scriptVersionId'=OLD.script_version_id::text
        AND j.reconciliation_evidence->>'correlationId'=OLD.correlation_id::text
        AND j.reconciliation_evidence#>>'{providerEvidence,providerRunId}'=OLD.provider_run_id::text
        AND j.reconciliation_evidence#>>'{providerEvidence,approval,providerRunId}'=OLD.provider_run_id::text
        AND j.reconciliation_evidence#>>'{providerEvidence,approval,kind}'='IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE'
        AND j.reconciliation_evidence#>>'{providerEvidence,approval,scope}'='S10BIS_019_ATTEMPT4_VOICE_RECOVERY'
        AND j.reconciliation_evidence#>>'{providerEvidence,approval,expectedNextAttempt}'='4'
        AND j.reconciliation_evidence#>>'{providerEvidence,approval,exactlyOneProviderCall}'='true'
    ) THEN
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
