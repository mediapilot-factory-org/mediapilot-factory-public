-- S10BIS-019: rollback only while the extra manual retry budget remains unused.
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

  IF EXISTS (
    SELECT 1 FROM step_runs
    WHERE id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
      AND max_manual_retries = 1
      AND manual_retry_count <= 1
  ) THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM step_runs step
    WHERE step.id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
      AND step.max_manual_retries = 2
      AND step.manual_retry_count = 1
      AND step.attempt_count = 5
      AND NOT EXISTS (
        SELECT 1 FROM job_attempts a
        WHERE a.step_run_id = step.id
          AND a.attempt_number >= 6
      )
  ) THEN
    RAISE EXCEPTION 'Cannot roll back S10BIS-019 final manual retry budget after it has been consumed or diverged';
  END IF;

  UPDATE step_runs
  SET max_manual_retries = 1
  WHERE id = 'e21a7372-000f-53b0-865a-ef96051c2ae4'::uuid
    AND max_manual_retries = 2
    AND manual_retry_count = 1;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count <> 1 THEN
    RAISE EXCEPTION 'S10BIS-019 final manual retry budget rollback was not applied exactly once';
  END IF;
END;
$$;
