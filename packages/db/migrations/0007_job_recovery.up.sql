ALTER TABLE job_attempts
  ADD COLUMN job_payload jsonb,
  ADD COLUMN recovery_policy text NOT NULL
    DEFAULT 'AUTOMATIC',
  ADD COLUMN replay_authorized_at timestamptz;

ALTER TABLE job_attempts
  ADD CONSTRAINT job_attempts_job_payload_valid
    CHECK (
      job_payload IS NULL
      OR (
        jsonb_typeof(job_payload) = 'object'
        AND job_payload ?& ARRAY[
          'contractVersion',
          'jobType',
          'stepKey',
          'workspaceId',
          'workflowRunId',
          'stepRunId',
          'resourceId',
          'attemptNumber',
          'correlationId',
          'idempotencyKey',
          'jobId'
        ]::text[]
        AND (
          job_payload - ARRAY[
            'contractVersion',
            'jobType',
            'stepKey',
            'workspaceId',
            'workflowRunId',
            'stepRunId',
            'resourceId',
            'attemptNumber',
            'correlationId',
            'idempotencyKey',
            'jobId'
          ]::text[]
        ) = '{}'::jsonb
        AND job_payload -> 'contractVersion' = '1'::jsonb
        AND jsonb_typeof(
          job_payload -> 'jobType'
        ) = 'string'
        AND btrim(job_payload ->> 'jobType') <> ''
        AND jsonb_typeof(
          job_payload -> 'stepKey'
        ) = 'string'
        AND btrim(job_payload ->> 'stepKey') <> ''
        AND jsonb_typeof(
          job_payload -> 'workspaceId'
        ) = 'string'
        AND btrim(job_payload ->> 'workspaceId') <> ''
        AND jsonb_typeof(
          job_payload -> 'workflowRunId'
        ) = 'string'
        AND btrim(job_payload ->> 'workflowRunId') <> ''
        AND jsonb_typeof(
          job_payload -> 'stepRunId'
        ) = 'string'
        AND job_payload ->> 'stepRunId' =
          step_run_id::text
        AND jsonb_typeof(
          job_payload -> 'resourceId'
        ) = 'string'
        AND btrim(job_payload ->> 'resourceId') <> ''
        AND jsonb_typeof(
          job_payload -> 'attemptNumber'
        ) = 'number'
        AND job_payload -> 'attemptNumber' =
          to_jsonb(attempt_number)
        AND jsonb_typeof(
          job_payload -> 'correlationId'
        ) = 'string'
        AND btrim(job_payload ->> 'correlationId') <> ''
        AND jsonb_typeof(
          job_payload -> 'idempotencyKey'
        ) = 'string'
        AND btrim(job_payload ->> 'idempotencyKey') <> ''
        AND jsonb_typeof(
          job_payload -> 'jobId'
        ) = 'string'
        AND job_payload ->> 'jobId' = job_id
      )
    ),
  ADD CONSTRAINT job_attempts_recovery_policy_valid
    CHECK (
      recovery_policy IN (
        'AUTOMATIC',
        'RECONCILE_BEFORE_REPLAY'
      )
    ),
  ADD CONSTRAINT job_attempts_replay_authorization_valid
    CHECK (
      recovery_policy = 'RECONCILE_BEFORE_REPLAY'
      OR replay_authorized_at IS NULL
    );

CREATE INDEX job_attempts_reconstructible_idx
  ON job_attempts (
    status,
    created_at,
    id
  )
  WHERE job_payload IS NOT NULL
    AND status IN ('QUEUED', 'ACTIVE');

DROP TRIGGER job_attempts_identity_immutable
  ON job_attempts;

CREATE OR REPLACE FUNCTION
  prevent_job_attempt_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.step_run_id IS DISTINCT FROM OLD.step_run_id
    OR NEW.job_id IS DISTINCT FROM OLD.job_id
    OR NEW.queue_name IS DISTINCT FROM OLD.queue_name
    OR NEW.attempt_number
      IS DISTINCT FROM OLD.attempt_number
    OR NEW.job_payload IS DISTINCT FROM OLD.job_payload
    OR NEW.recovery_policy
      IS DISTINCT FROM OLD.recovery_policy
  THEN
    RAISE EXCEPTION
      'A job attempt identity, payload, and recovery policy cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER job_attempts_identity_immutable
BEFORE UPDATE OF
  step_run_id,
  job_id,
  queue_name,
  attempt_number,
  job_payload,
  recovery_policy
ON job_attempts
FOR EACH ROW
EXECUTE FUNCTION prevent_job_attempt_identity_change();
