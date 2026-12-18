-- S10BIS-019: allow one final existing generic manual retry after bounded subtitle stderr fix.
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

  -- 0038 may be recorded before Attempt 8 exists in disposable or historical
  -- migration flows. In that pre-0038 state it must not mutate the StepRun.
  IF EXISTS (
    SELECT 1 FROM step_runs
    WHERE id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
      AND attempt_count < 8
      AND max_manual_retries <= 4
      AND manual_retry_count <= max_manual_retries
  ) THEN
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
      AND step.status = 'FAILED'
      AND step.attempt_count = 8
      AND step.max_attempts = 1
      AND step.manual_retry_count = 4
      AND step.max_manual_retries = 4
      AND step.reconciled_replay_count = 3
      AND step.error_code = 'SUBTITLE_BURN_PROCESS_FAILED'
      AND step.error_details->>'retryable' = 'false'
      AND step.error_details->>'classification' = 'TRANSIENT'
      AND step.error_details #>> '{details,cause}' = 'Pinned video process could not be executed safely.'
      AND step.error_details->>'reconciliationRequired' IS DISTINCT FROM 'true'
      AND step.output_ref IS NULL
      AND workflow.status = 'RUNNING'
      AND production.status = 'RUNNING'
      AND (SELECT count(*) FROM job_attempts a WHERE a.step_run_id = step.id) = 8
      AND EXISTS (
        SELECT 1 FROM job_attempts a
        WHERE a.step_run_id = step.id
          AND a.attempt_number = 8
          AND a.status = 'FAILED'
          AND a.recovery_policy = 'AUTOMATIC'
          AND a.error_code = 'SUBTITLE_BURN_PROCESS_FAILED'
      )
      AND NOT EXISTS (
        SELECT 1 FROM job_attempts a
        WHERE a.step_run_id = step.id
          AND a.attempt_number >= 9
      )
      AND NOT EXISTS (
        SELECT 1 FROM artifacts artifact
        WHERE artifact.workspace_id = workflow.workspace_id
          AND artifact.production_run_id = production.id
          AND artifact.artifact_type = 'VIDEO_MASTER'
          AND artifact.status = 'READY'
      )
  ) THEN
    RAISE EXCEPTION 'S10BIS-019 subtitle-stderr retry budget requires the exact failed Attempt 8 state';
  END IF;

  UPDATE step_runs
  SET max_manual_retries = 5
  WHERE id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
    AND max_manual_retries = 4
    AND manual_retry_count = 4;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count <> 1 THEN
    RAISE EXCEPTION 'S10BIS-019 subtitle-stderr retry budget was not established exactly once';
  END IF;
END;
$$;
