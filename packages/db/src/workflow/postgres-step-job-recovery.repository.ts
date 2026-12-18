import type {
  ListReconstructibleStepJobsInput,
  PersistedJobAttemptStatus,
  PersistQueuedStepJobInput,
  PersistQueuedStepJobResult,
  ReconstructibleStepJob,
  StepJobPayloadJson,
  StepJobRecoveryPolicy,
  StepJobRecoveryReason,
  StepJobRecoveryRepository,
} from "@mediapilot/application";
import {
  JobIdentityV1,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

interface PersistedJobAttemptRow
  extends QueryResultRow {
  id: string;
  step_run_id: string;
  job_id: string;
  queue_name: string;
  attempt_number: number;
  status: PersistedJobAttemptStatus;
  recovery_policy: StepJobRecoveryPolicy;
  payload_matches: boolean;
}

interface ReconstructibleStepJobRow
  extends QueryResultRow {
  id: string;
  job_id: string;
  queue_name: string;
  job_payload: StepJobPayloadJson;
  reason: StepJobRecoveryReason;
}

interface DueRetryCandidateRow
  extends QueryResultRow {
  step_run_id: string;
  next_attempt_number: number;
  queue_name: string;
  recovery_policy: StepJobRecoveryPolicy;
  job_payload: StepJobPayloadJson;
}

function assertNonBlank(
  name: string,
  value: string,
): void {
  if (value.trim() === "") {
    throw new Error(
      `${name} must not be blank`,
    );
  }
}

function assertPositiveInteger(
  name: string,
  value: number,
): void {
  if (
    !Number.isInteger(value) ||
    value < 1
  ) {
    throw new Error(
      `${name} must be a positive integer`,
    );
  }
}

function assertValidDate(
  name: string,
  value: Date,
): void {
  if (
    !(value instanceof Date) ||
    Number.isNaN(value.getTime())
  ) {
    throw new Error(
      `${name} must be a valid Date`,
    );
  }
}

function validatePersistInput(
  input: PersistQueuedStepJobInput,
): void {
  assertNonBlank(
    "stepRunId",
    input.stepRunId,
  );

  assertNonBlank(
    "jobId",
    input.jobId,
  );

  assertNonBlank(
    "queueName",
    input.queueName,
  );

  assertPositiveInteger(
    "attemptNumber",
    input.attemptNumber,
  );

  if (
    input.jobPayload === null ||
    Array.isArray(input.jobPayload) ||
    typeof input.jobPayload !== "object"
  ) {
    throw new Error(
      "jobPayload must be a JSON object",
    );
  }

  if (
    input.recoveryPolicy !== undefined &&
    input.recoveryPolicy !== "AUTOMATIC" &&
    input.recoveryPolicy !==
      "RECONCILE_BEFORE_REPLAY"
  ) {
    throw new Error(
      "recoveryPolicy is invalid",
    );
  }
}

function resolveRecoveryPolicy(
  input: PersistQueuedStepJobInput,
): StepJobRecoveryPolicy {
  return (
    input.recoveryPolicy ??
    "AUTOMATIC"
  );
}

function readRequiredString(
  payload: StepJobPayloadJson,
  property: string,
): string {
  const value = payload[property];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(
      `Stored StepJob property ${property} ` +
        "must be a non-blank string.",
    );
  }

  return value;
}

function readRequiredPositiveInteger(
  payload: StepJobPayloadJson,
  property: string,
): number {
  const value = payload[property];

  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1
  ) {
    throw new Error(
      `Stored StepJob property ${property} ` +
        "must be a positive integer.",
    );
  }

  return value;
}

function createDueRetryPayload(
  candidate: DueRetryCandidateRow,
): StepJobPayloadJson {
  const previous =
    candidate.job_payload;

  if (previous.contractVersion !== 1) {
    throw new Error(
      "Only StepJobV1 can be retried.",
    );
  }

  const jobType =
    readRequiredString(
      previous,
      "jobType",
    );

  const stepKey =
    readRequiredString(
      previous,
      "stepKey",
    );

  const workspaceId =
    readRequiredString(
      previous,
      "workspaceId",
    );

  const workflowRunId =
    readRequiredString(
      previous,
      "workflowRunId",
    );

  const stepRunId =
    readRequiredString(
      previous,
      "stepRunId",
    );

  const resourceId =
    readRequiredString(
      previous,
      "resourceId",
    );

  const correlationId =
    readRequiredString(
      previous,
      "correlationId",
    );

  const idempotencyKey =
    readRequiredString(
      previous,
      "idempotencyKey",
    );

  const previousAttemptNumber =
    readRequiredPositiveInteger(
      previous,
      "attemptNumber",
    );

  if (
    stepRunId !== candidate.step_run_id
  ) {
    throw new Error(
      "Stored StepJob stepRunId does not match " +
        "its JobAttempt.",
    );
  }

  if (
    previousAttemptNumber + 1 !==
    candidate.next_attempt_number
  ) {
    throw new Error(
      "Stored StepJob attemptNumber is not " +
        "the predecessor of the due retry.",
    );
  }

  const jobId =
    JobIdentityV1.derive({
      queueName:
        candidate.queue_name,
      jobType,
      stepRunId,
      idempotencyKey,
      attemptNumber:
        candidate.next_attempt_number,
    });

  return {
    contractVersion: 1,
    jobType,
    stepKey,
    workspaceId,
    workflowRunId,
    stepRunId,
    resourceId,
    attemptNumber:
      candidate.next_attempt_number,
    correlationId,
    idempotencyKey,
    jobId,
  };
}

async function rollbackQuietly(
  client: PoolClient,
): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction failure.
  }
}

async function selectReconstructible(
  client: PoolClient,
  input: ListReconstructibleStepJobsInput,
): Promise<ReconstructibleStepJobRow[]> {
  const result =
    await client.query<ReconstructibleStepJobRow>(
      `
        SELECT
          job_attempts.id,
          job_attempts.job_id,
          job_attempts.queue_name,
          job_attempts.job_payload,
          CASE
            WHEN
              job_attempts.status = 'QUEUED'
              AND step_runs.status = 'FAILED'
            THEN 'DUE_RETRY'
            WHEN job_attempts.status = 'QUEUED'
            THEN 'QUEUED_ATTEMPT'
            ELSE 'EXPIRED_ACTIVE_ATTEMPT'
          END AS reason
        FROM job_attempts
        JOIN step_runs
          ON step_runs.id =
            job_attempts.step_run_id
        WHERE job_attempts.job_payload IS NOT NULL
          AND (
            (
              job_attempts.status = 'QUEUED'
              AND step_runs.status = 'QUEUED'
            )
            OR
            (
              job_attempts.status = 'ACTIVE'
              AND step_runs.status = 'RUNNING'
              AND step_runs.lease_expires_at
                IS NOT NULL
              AND step_runs.lease_expires_at <= $1
              AND (
                job_attempts.recovery_policy =
                  'AUTOMATIC'
                OR (
                  job_attempts.recovery_policy =
                    'RECONCILE_BEFORE_REPLAY'
                  AND job_attempts.replay_authorized_at
                    IS NOT NULL
                )
              )
            )
            OR
            (
              job_attempts.status = 'QUEUED'
              AND step_runs.status = 'FAILED'
              AND step_runs.error_details
                ->> 'retryable' = 'true'
              AND step_runs.error_details
                ->> 'retryAt' IS NOT NULL
              AND (
                step_runs.error_details
                  ->> 'retryAt'
              )::timestamptz <= $1
              AND step_runs.attempt_count <
                step_runs.max_attempts +
                step_runs.manual_retry_count +
                step_runs.reconciled_replay_count
              AND job_attempts.attempt_number =
                step_runs.attempt_count + 1
            )
          )
        ORDER BY
          job_attempts.created_at,
          job_attempts.id
        LIMIT $2
      `,
      [
        input.now,
        input.batchSize,
      ],
    );

  return result.rows;
}

async function prepareDueRetries(
  client: PoolClient,
  input: ListReconstructibleStepJobsInput,
  limit: number,
): Promise<void> {
  if (limit < 1) {
    return;
  }

  const candidates =
    await client.query<DueRetryCandidateRow>(
      `
        SELECT
          step_runs.id AS step_run_id,
          step_runs.attempt_count + 1
            AS next_attempt_number,
          previous_attempt.queue_name,
          previous_attempt.recovery_policy,
          previous_attempt.job_payload
        FROM step_runs
        JOIN LATERAL (
          SELECT
            job_attempts.queue_name,
            job_attempts.recovery_policy,
            job_attempts.job_payload,
            job_attempts.attempt_number
          FROM job_attempts
          WHERE job_attempts.step_run_id =
            step_runs.id
            AND job_attempts.status = 'FAILED'
            AND job_attempts.job_payload
              IS NOT NULL
          ORDER BY
            job_attempts.attempt_number DESC
          LIMIT 1
        ) AS previous_attempt
          ON true
        WHERE step_runs.status = 'FAILED'
          AND step_runs.error_details
            ->> 'retryable' = 'true'
          AND step_runs.error_details
            ->> 'retryAt' IS NOT NULL
          AND (
            step_runs.error_details
              ->> 'retryAt'
          )::timestamptz <= $1
          AND step_runs.attempt_count <
            step_runs.max_attempts +
            step_runs.manual_retry_count +
            step_runs.reconciled_replay_count
          AND previous_attempt.attempt_number =
            step_runs.attempt_count
          AND NOT EXISTS (
            SELECT 1
            FROM job_attempts AS prepared_attempt
            WHERE prepared_attempt.step_run_id =
              step_runs.id
              AND prepared_attempt.attempt_number =
                step_runs.attempt_count + 1
          )
        ORDER BY step_runs.id
        LIMIT $2
        FOR UPDATE OF step_runs SKIP LOCKED
      `,
      [
        input.now,
        limit,
      ],
    );

  for (const candidate of candidates.rows) {
    assertNonBlank(
      "queueName",
      candidate.queue_name,
    );

    assertPositiveInteger(
      "nextAttemptNumber",
      candidate.next_attempt_number,
    );

    const payload =
      createDueRetryPayload(candidate);

    const jobId =
      readRequiredString(
        payload,
        "jobId",
      );

    await client.query(
      `
        INSERT INTO job_attempts (
          id,
          step_run_id,
          job_id,
          queue_name,
          attempt_number,
          status,
          recovery_policy,
          job_payload
        )
        VALUES (
          gen_random_uuid(),
          $1,
          $2,
          $3,
          $4,
          'QUEUED',
          $5,
          $6::jsonb
        )
        ON CONFLICT (job_id)
        DO NOTHING
      `,
      [
        candidate.step_run_id,
        jobId,
        candidate.queue_name,
        candidate.next_attempt_number,
        candidate.recovery_policy,
        payload,
      ],
    );
  }
}

export class PostgresStepJobRecoveryRepository
  implements StepJobRecoveryRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async persistQueued(
    input: PersistQueuedStepJobInput,
  ): Promise<PersistQueuedStepJobResult> {
    validatePersistInput(input);

    const recoveryPolicy =
      resolveRecoveryPolicy(input);

    const client =
      await this.pool.connect();

    try {
      await client.query("BEGIN");

      const inserted =
        await client.query<{
          id: string;
        }>(
          `
            INSERT INTO job_attempts (
              id,
              step_run_id,
              job_id,
              queue_name,
              attempt_number,
              status,
              recovery_policy,
              job_payload
            )
            VALUES (
              gen_random_uuid(),
              $1,
              $2,
              $3,
              $4,
              'QUEUED',
              $5,
              $6::jsonb
            )
            ON CONFLICT (job_id)
            DO NOTHING
            RETURNING id
          `,
          [
            input.stepRunId,
            input.jobId,
            input.queueName,
            input.attemptNumber,
            recoveryPolicy,
            input.jobPayload,
          ],
        );

      const selected =
        await client.query<PersistedJobAttemptRow>(
          `
            SELECT
              id,
              step_run_id,
              job_id,
              queue_name,
              attempt_number,
              status,
              recovery_policy,
              job_payload = $2::jsonb
                AS payload_matches
            FROM job_attempts
            WHERE job_id = $1
            FOR UPDATE
          `,
          [
            input.jobId,
            input.jobPayload,
          ],
        );

      const row =
        selected.rows[0];

      if (!row) {
        throw new Error(
          `JobAttempt ${input.jobId} was not persisted.`,
        );
      }

      if (
        row.step_run_id !==
          input.stepRunId ||
        row.queue_name !==
          input.queueName ||
        row.attempt_number !==
          input.attemptNumber ||
        row.recovery_policy !==
          recoveryPolicy ||
        !row.payload_matches
      ) {
        throw new Error(
          `JobAttempt ${input.jobId} conflicts with an existing immutable identity or payload.`,
        );
      }

      await client.query("COMMIT");

      return {
        jobAttemptId: row.id,
        status: row.status,
        created:
          inserted.rowCount === 1,
      };
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async listReconstructible(
    input: ListReconstructibleStepJobsInput,
  ): Promise<readonly ReconstructibleStepJob[]> {
    assertPositiveInteger(
      "batchSize",
      input.batchSize,
    );

    assertValidDate(
      "now",
      input.now,
    );

    const client =
      await this.pool.connect();

    try {
      await client.query("BEGIN");

      const initiallySelected =
        await selectReconstructible(
          client,
          input,
        );

      const remaining =
        input.batchSize -
        initiallySelected.length;

      await prepareDueRetries(
        client,
        input,
        remaining,
      );

      const selected =
        remaining > 0
          ? await selectReconstructible(
              client,
              input,
            )
          : initiallySelected;

      await client.query("COMMIT");

      return selected.map((row) => ({
        jobAttemptId: row.id,
        jobId: row.job_id,
        queueName: row.queue_name,
        jobPayload: row.job_payload,
        reason: row.reason,
      }));
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
