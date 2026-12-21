-- Rollback must preserve admitted missions and all audit evidence.
LOCK TABLE workflow_runs, step_runs IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM workflow_runs WHERE workflow_scope='SPECIALIST_MISSION'
    AND (status<>'PENDING' OR current_stage IS NOT NULL OR started_at IS NOT NULL OR finished_at IS NOT NULL))
    OR EXISTS(SELECT 1 FROM step_runs step JOIN workflow_runs workflow ON workflow.id=step.workflow_run_id
      WHERE workflow.workflow_scope='SPECIALIST_MISSION') THEN
    RAISE EXCEPTION 'Cannot roll back 0074 while admitted specialist missions exist';
  END IF;
END $$;
DROP TRIGGER academy_unused_step_skip_0074 ON step_runs;
DROP FUNCTION guard_academy_unused_step_skip_0074();
DROP TRIGGER step_runs_transition_valid ON step_runs;
CREATE TRIGGER step_runs_transition_valid
BEFORE UPDATE OF status,attempt_count,manual_retry_count,reconciled_replay_count,
 lease_owner,lease_expires_at,error_code,error_details ON step_runs
FOR EACH ROW EXECUTE FUNCTION enforce_step_run_transition();
DROP TRIGGER specialist_workflow_activation_0074 ON workflow_runs;
DROP FUNCTION guard_specialist_workflow_activation_0074();
ALTER TABLE workflow_runs ADD CONSTRAINT workflow_runs_mission_inactive_b5a CHECK (
  workflow_scope <> 'SPECIALIST_MISSION' OR
  (status='PENDING' AND current_stage IS NULL AND started_at IS NULL AND finished_at IS NULL));
DROP TRIGGER specialist_step_admission_verified_0074 ON step_runs;
DROP FUNCTION guard_specialist_step_admission_0074();
CREATE TRIGGER specialist_step_admission_closed_0069
BEFORE INSERT ON step_runs FOR EACH ROW EXECUTE FUNCTION prevent_specialist_step_admission_0069();
DROP FUNCTION academy_codex_verified_grant_0074(uuid,uuid,uuid,uuid,uuid);