-- S10BIS-019: allow one final existing generic manual retry after warning-level AudioMix acceptance is fixed.
DO $$
DECLARE
  target_exists boolean;
  updated_count integer;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM step_runs
    WHERE id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
  ) INTO target_exists;

  IF NOT target_exists THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM step_runs step
    JOIN workflow_runs workflow ON workflow.id = step.workflow_run_id
    JOIN production_runs production ON production.id = workflow.production_run_id
      AND production.workflow_run_id = workflow.id
      AND production.workspace_id = workflow.workspace_id
    WHERE step.id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
      AND workflow.id = '6fa931fd-3f7d-5d94-a535-4f18153fe2be'::uuid
      AND production.id = '959326a4-a9bc-5ec4-ab8d-2c23e24e870f'::uuid
      AND step.step_key = 'render.video'
      AND step.status = 'BLOCKED'
      AND step.attempt_count = 6
      AND step.max_attempts = 1
      AND step.manual_retry_count = 2
      AND step.max_manual_retries = 2
      AND step.reconciled_replay_count = 3
      AND step.error_code = 'AUDIO_MIX_OUTPUT_INVALID'
      AND step.error_details->>'retryable' = 'false'
      AND step.error_details->>'classification' = 'PERMANENT'
      AND step.error_details #>> '{details,cause}' = 'Mixed output fails the complete AudioQualityPolicyV1 and mix acceptance policy.'
      AND step.error_details->>'reconciliationRequired' IS DISTINCT FROM 'true'
      AND step.output_ref IS NULL
      AND workflow.status = 'RUNNING'
      AND production.status = 'RUNNING'
      AND (SELECT count(*) FROM job_attempts a WHERE a.step_run_id = step.id) = 6
      AND EXISTS (
        SELECT 1 FROM job_attempts a
        WHERE a.step_run_id = step.id
          AND a.attempt_number = 6
          AND a.status = 'FAILED'
          AND a.recovery_policy = 'AUTOMATIC'
          AND a.error_code = 'AUDIO_MIX_OUTPUT_INVALID'
      )
      AND NOT EXISTS (
        SELECT 1 FROM job_attempts a
        WHERE a.step_run_id = step.id
          AND a.attempt_number >= 7
      )
      AND NOT EXISTS (
        SELECT 1 FROM artifacts artifact
        WHERE artifact.workspace_id = workflow.workspace_id
          AND artifact.production_run_id = production.id
          AND artifact.artifact_type = 'VIDEO_MASTER'
          AND artifact.status = 'READY'
      )
  ) THEN
    RAISE EXCEPTION 'S10BIS-019 final warning-acceptance retry budget requires the exact failed Attempt 6 state';
  END IF;

  UPDATE step_runs
  SET max_manual_retries = 3
  WHERE id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
    AND max_manual_retries = 2
    AND manual_retry_count = 2;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count <> 1 THEN
    RAISE EXCEPTION 'S10BIS-019 final warning-acceptance retry budget was not established exactly once';
  END IF;
END;
$$;
