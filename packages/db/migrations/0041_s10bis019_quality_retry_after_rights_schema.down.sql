-- S10BIS-019: rollback only while the restored quality.run retry remains unused.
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

  IF EXISTS (
    SELECT 1
    FROM step_runs
    WHERE id = 'a80e2665-5027-5819-84dc-6c6685345891'::uuid
      AND max_manual_retries = 1
      AND manual_retry_count <= 1
  ) THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM step_runs step
    WHERE step.id = 'a80e2665-5027-5819-84dc-6c6685345891'::uuid
      AND step.max_manual_retries = 2
      AND step.manual_retry_count = 1
      AND step.attempt_count = 2
      AND NOT EXISTS (
        SELECT 1
        FROM job_attempts attempt
        WHERE attempt.step_run_id = step.id
          AND attempt.attempt_number >= 3
      )
  ) THEN
    RAISE EXCEPTION 'Cannot roll back S10BIS-019 quality retry restoration after it has been consumed or diverged';
  END IF;

  UPDATE step_runs
  SET max_manual_retries = 1
  WHERE id = 'a80e2665-5027-5819-84dc-6c6685345891'::uuid
    AND max_manual_retries = 2
    AND manual_retry_count = 1;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count <> 1 THEN
    RAISE EXCEPTION 'S10BIS-019 quality retry restoration rollback was not applied exactly once';
  END IF;
END;
$$;
