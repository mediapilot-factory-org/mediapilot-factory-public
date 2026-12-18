-- S10BIS-019: grant exactly one replacement manual retry after the first
-- quality.run retry executed before migration 0040 was applied.
DO $$
DECLARE
  target_exists boolean;
  updated_count integer;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM step_runs
    WHERE id = 'a80e2665-5027-5819-84dc-6c6685345891'::uuid
  ) INTO target_exists;

  IF NOT target_exists THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM schema_migrations
    WHERE name = '0040_template_only_rights_evidence'
  ) THEN
    RAISE EXCEPTION 'S10BIS-019 quality retry restoration requires migration 0040';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM step_runs step
    JOIN workflow_runs workflow
      ON workflow.id = step.workflow_run_id
    JOIN production_runs production
      ON production.id = workflow.production_run_id
      AND production.workflow_run_id = workflow.id
      AND production.workspace_id = workflow.workspace_id
    JOIN schema_migrations migration0040
      ON migration0040.name = '0040_template_only_rights_evidence'
    WHERE step.id = 'a80e2665-5027-5819-84dc-6c6685345891'::uuid
      AND workflow.id = '34c36496-b76a-5459-9003-9ef8b23dacaf'::uuid
      AND workflow.workspace_id = 'ac6d24a5-31d7-5a66-825c-6e9e8524b2a2'::uuid
      AND production.id = '56b9ed76-1c81-5372-9722-aa3b7f9597b4'::uuid
      AND step.step_key = 'quality.run'
      AND step.status = 'BLOCKED'
      AND step.attempt_count = 2
      AND step.max_attempts = 1
      AND step.manual_retry_count = 1
      AND step.max_manual_retries = 1
      AND step.reconciled_replay_count = 0
      AND step.error_code = 'QUALITY_RUN_FAILED'
      AND step.error_details->>'retryable' = 'false'
      AND step.error_details->>'reconciliationRequired' IS DISTINCT FROM 'true'
      AND step.output_ref IS NULL
      AND workflow.status = 'RUNNING'
      AND workflow.current_stage = 'quality.run'
      AND production.status = 'RUNNING'
      AND (SELECT count(*) FROM job_attempts attempt WHERE attempt.step_run_id = step.id) = 2
      AND EXISTS (
        SELECT 1
        FROM job_attempts attempt
        WHERE attempt.step_run_id = step.id
          AND attempt.attempt_number = 2
          AND attempt.status = 'FAILED'
          AND attempt.recovery_policy = 'AUTOMATIC'
          AND attempt.error_code = 'QUALITY_RUN_FAILED'
          AND attempt.created_at < migration0040.applied_at
      )
      AND NOT EXISTS (
        SELECT 1
        FROM job_attempts attempt
        WHERE attempt.step_run_id = step.id
          AND attempt.attempt_number >= 3
      )
  ) THEN
    RAISE EXCEPTION 'S10BIS-019 quality retry restoration requires the exact pre-0040 failed Attempt 2 state';
  END IF;

  UPDATE step_runs
  SET max_manual_retries = 2
  WHERE id = 'a80e2665-5027-5819-84dc-6c6685345891'::uuid
    AND max_manual_retries = 1
    AND manual_retry_count = 1;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count <> 1 THEN
    RAISE EXCEPTION 'S10BIS-019 quality retry restoration was not established exactly once';
  END IF;
END;
$$;
