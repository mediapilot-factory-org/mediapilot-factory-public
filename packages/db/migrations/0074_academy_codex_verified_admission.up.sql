-- B5: only an admission independently verified by the Codex Cloud authority
-- may instantiate the exact pedagogical steps. 0069 remains immutable.
LOCK TABLE workflow_runs, step_runs IN ACCESS EXCLUSIVE MODE;

CREATE FUNCTION academy_codex_verified_grant_0074(
  workflow_id uuid, workspace uuid, channel uuid, correlation uuid, definition_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE grant_value jsonb;
BEGIN
  SELECT CASE WHEN count(*)=1 THEN (array_agg(audit.after_summary))[1] ELSE NULL END INTO grant_value
    FROM audit_logs audit JOIN workflow_definitions definition ON definition.id=definition_id
    WHERE audit.workspace_id=workspace AND audit.resource_id=workflow_id::text
      AND audit.correlation_id=correlation AND audit.resource_type='WORKFLOW_RUN'
      AND audit.actor_type='SYSTEM' AND audit.actor_id='codex-cloud-attestor'
      AND audit.action='ACADEMY_M0_CODEX_ADMISSION_VERIFIED'
      AND audit.after_summary->>'schemaVersion'='codex-cloud.academy-verified.v1'
      AND audit.after_summary->>'workflowContentHash'=definition.content_hash
      AND definition.key='specialist-mission' AND definition.version_number=1 AND definition.status='PUBLISHED'
      AND audit.after_summary->'request' @> jsonb_build_object(
        'requestId',workflow_id::text,'workspaceId',workspace::text,
        'channelProfileId',channel::text,'correlationId',correlation::text)
      AND jsonb_array_length(audit.after_summary->'steps')=4
    ;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN grant_value;
END;
$$;

CREATE FUNCTION guard_specialist_step_admission_0074()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE workflow workflow_runs%ROWTYPE; verified jsonb;
BEGIN
  SELECT * INTO STRICT workflow FROM workflow_runs WHERE id=NEW.workflow_run_id;
  IF workflow.workflow_scope <> 'SPECIALIST_MISSION' THEN RETURN NEW; END IF;
  verified := academy_codex_verified_grant_0074(workflow.id,workflow.workspace_id,
    workflow.mission_channel_profile_id,workflow.correlation_id,workflow.workflow_definition_id);
  IF verified IS NULL OR NOT coalesce((verified->>'expiresAt')::timestamptz>clock_timestamp(),false)
      OR workflow.status<>'PENDING' OR NEW.attempt_count<>0 OR NEW.manual_retry_count<>0
      OR NEW.reconciled_replay_count<>0 OR NEW.max_manual_retries<>0 OR NEW.max_attempts<>1
      OR NEW.version<>1 OR NEW.started_at IS NOT NULL OR NEW.finished_at IS NOT NULL
      OR NEW.lease_owner IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
      OR NEW.output_ref IS NOT NULL OR NEW.error_code IS NOT NULL
      OR NOT coalesce(verified->'steps' @> jsonb_build_array(jsonb_build_object(
        'id',NEW.id::text,'stepKey',NEW.step_key,'status',NEW.status,
        'maxAttempts',NEW.max_attempts,'inputRef',NEW.input_ref)),false) THEN
    RAISE EXCEPTION 'Specialist step admission is not qualified (B5a)';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER specialist_step_admission_closed_0069 ON step_runs;
CREATE TRIGGER specialist_step_admission_verified_0074
BEFORE INSERT ON step_runs FOR EACH ROW EXECUTE FUNCTION guard_specialist_step_admission_0074();

ALTER TABLE workflow_runs DROP CONSTRAINT workflow_runs_mission_inactive_b5a;
CREATE FUNCTION guard_specialist_workflow_activation_0074()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE verified jsonb;
BEGIN
  IF NEW.workflow_scope<>'SPECIALIST_MISSION' OR
      (NEW.status='PENDING' AND NEW.current_stage IS NULL AND NEW.started_at IS NULL AND NEW.finished_at IS NULL) THEN
    RETURN NEW;
  END IF;
  verified := academy_codex_verified_grant_0074(NEW.id,NEW.workspace_id,
    NEW.mission_channel_profile_id,NEW.correlation_id,NEW.workflow_definition_id);
  IF verified IS NULL OR NOT EXISTS(
    SELECT 1 FROM audit_logs audit WHERE audit.workspace_id=NEW.workspace_id
      AND audit.resource_id=NEW.id::text AND audit.correlation_id=NEW.correlation_id
      AND audit.actor_type='USER' AND audit.actor_id=verified->'request'->>'requestedBy'
      AND audit.resource_type='WORKFLOW_RUN' AND audit.action='ACADEMY_M0_ADMITTED'
      AND audit.after_summary->>'fingerprint'=verified->>'fingerprint'
      AND audit.after_summary->>'authorityRef'=verified->>'authorityRef'
      AND audit.after_summary->>'expiresAt'=verified->>'expiresAt'
      AND audit.after_summary->'request'=verified->'request')
    OR (NEW.status='RUNNING' AND NOT coalesce((verified->>'expiresAt')::timestamptz>clock_timestamp(),false)) THEN
    RAISE EXCEPTION 'workflow_runs_mission_inactive_b5a: no qualified Codex admission';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER specialist_workflow_activation_0074
BEFORE INSERT OR UPDATE OF status,current_stage,started_at,finished_at ON workflow_runs
FOR EACH ROW EXECUTE FUNCTION guard_specialist_workflow_activation_0074();

-- Only the unused pedagogical correction/recheck can be skipped, following
-- the exact independent approved review and durable Core progression decision.
CREATE FUNCTION guard_academy_unused_step_skip_0074()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.attempt_count<>0 OR OLD.started_at IS NOT NULL OR OLD.finished_at IS NOT NULL
      OR OLD.lease_owner IS NOT NULL OR OLD.lease_expires_at IS NOT NULL OR OLD.output_ref IS NOT NULL
      OR OLD.error_code IS NOT NULL OR NEW.finished_at IS NULL OR NEW.version<>OLD.version+1
      OR (to_jsonb(NEW)-ARRAY['status','finished_at','version']) IS DISTINCT FROM
         (to_jsonb(OLD)-ARRAY['status','finished_at','version'])
      OR EXISTS(SELECT 1 FROM job_attempts WHERE step_run_id=OLD.id)
      OR NOT EXISTS(
        SELECT 1 FROM workflow_runs workflow
          JOIN step_runs review ON review.workflow_run_id=workflow.id AND review.step_key='specialist.review'
          JOIN job_attempts attempt ON attempt.step_run_id=review.id AND attempt.id::text=review.output_ref->>'attemptId'
          JOIN audit_logs audit ON audit.workspace_id=workflow.workspace_id AND audit.resource_id=workflow.id::text
            AND audit.correlation_id=workflow.correlation_id
        WHERE workflow.id=OLD.workflow_run_id AND workflow.workflow_scope='SPECIALIST_MISSION'
          AND workflow.status='RUNNING' AND workflow.current_stage='specialist.review'
          AND review.status='SUCCEEDED' AND attempt.status='COMPLETED'
          AND review.output_ref->>'reviewVerdict'='APPROVE'
          AND audit.actor_type='SYSTEM' AND audit.actor_id='scheduler'
          AND audit.action='ACADEMY_M0_PROGRESSED' AND audit.resource_type='WORKFLOW_RUN'
          AND audit.after_summary->>'requestFingerprint'=OLD.input_ref->>'requestFingerprint'
          AND audit.after_summary->>'fromStage'='specialist.review'
          AND audit.after_summary->'decision'->>'outcome'='FINISH'
          AND audit.after_summary->'decision'->>'workflowStatus'='SUCCEEDED'
          AND audit.after_summary->'decision'->'skipStepRunIds' @> jsonb_build_array(OLD.id::text)
          AND audit.after_summary->'decision'->'finalReview' @> jsonb_build_object(
            'missionId',review.id::text,'roleId','OSCAR','executorId',review.output_ref->>'executorId',
            'executionId',review.output_ref->>'executionId','artifactRef',review.output_ref->>'artifactRef',
            'artifactSha256',review.output_ref->>'artifactSha256')
      ) THEN RAISE EXCEPTION 'Academy unused step skip requires durable independent approval'; END IF;
  RETURN NEW;
END;
$$;

-- Retain the complete existing transition validator for every other transition.
DROP TRIGGER step_runs_transition_valid ON step_runs;
CREATE TRIGGER step_runs_transition_valid
BEFORE UPDATE OF status,attempt_count,manual_retry_count,reconciled_replay_count,
  lease_owner,lease_expires_at,error_code,error_details ON step_runs
FOR EACH ROW WHEN (NOT (OLD.status='BLOCKED' AND NEW.status='SKIPPED'
  AND OLD.step_key IN ('specialist.correct','specialist.recheck')))
EXECUTE FUNCTION enforce_step_run_transition();
CREATE TRIGGER academy_unused_step_skip_0074
BEFORE UPDATE OF status ON step_runs FOR EACH ROW
WHEN (OLD.status='BLOCKED' AND NEW.status='SKIPPED'
  AND OLD.step_key IN ('specialist.correct','specialist.recheck'))
EXECUTE FUNCTION guard_academy_unused_step_skip_0074();