import type {
  ClaimStepRunInput,
  ClaimedStepRun,
  CompleteStepRunInput,
  FailStepRunInput,
  FailedStepRun,
  HeartbeatStepRunInput,
  StepRunClaimResult,
  StepRunJson,
  StepWorkerRepository,
} from "@mediapilot/application";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

type StepRunStatus =
  | "BLOCKED"
  | "QUEUED"
  | "RUNNING"
  | "WAITING_REVIEW"
  | "SUCCEEDED"
  | "FAILED"
  | "SKIPPED"
  | "CANCELED";

interface StepRunRow extends QueryResultRow {
  id: string;
  workflow_run_id: string;
  step_key: string;
  status: StepRunStatus;
  attempt_count: number;
  max_attempts: number;
  manual_retry_count: number;
  reconciled_replay_count: number;
  lease_owner: string | null;
  lease_expires_at: Date | null;
  input_ref: Record<string, unknown> | null;
  output_ref: Record<string, unknown> | null;
  error_details: Record<string, unknown> | null;
  version: number;
}

interface SelectedStepRunRow extends StepRunRow {
  lease_expired: boolean;
  retry_available: boolean;
}

interface ClaimedStepRunRow extends StepRunRow {
  status: "RUNNING";
  lease_owner: string;
  lease_expires_at: Date;
}

interface ActiveJobAttemptRow extends QueryResultRow {
  id: string;
  job_id: string;
  queue_name: string;
  attempt_number: number;
}

function assertNonBlank(
  name: string,
  value: string,
): void {
  if (value.trim() === "") {
    throw new Error(`${name} must not be blank`);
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

function validateClaimInput(
  input: ClaimStepRunInput,
): void {
  assertNonBlank("workspaceId", input.workspaceId);
  assertNonBlank("workflowRunId", input.workflowRunId);
  assertNonBlank("stepRunId", input.stepRunId);
  assertNonBlank("stepKey", input.stepKey);
  assertNonBlank("jobId", input.jobId);
  assertNonBlank("queueName", input.queueName);
  assertNonBlank("workerId", input.workerId);
  assertPositiveInteger(
    "attemptNumber",
    input.attemptNumber,
  );
  assertPositiveInteger(
    "leaseDurationMs",
    input.leaseDurationMs,
  );
}

function mapClaimedStepRun(
  row: ClaimedStepRunRow,
  jobAttemptId: string,
  manualRetry: boolean,
): ClaimedStepRun {
  return {
    id: row.id,
    workflowRunId: row.workflow_run_id,
    stepKey: row.step_key,
    status: row.status,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    manualRetryCount: row.manual_retry_count,
    reconciledReplayCount: row.reconciled_replay_count,
    manualRetry,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    inputRef: row.input_ref,
    version: row.version,
    jobAttemptId,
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

export class PostgresStepWorkerRepository
  implements StepWorkerRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async claim(
    input: ClaimStepRunInput,
  ): Promise<StepRunClaimResult> {
    validateClaimInput(input);

    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const selected =
        await client.query<SelectedStepRunRow>(
          `
            SELECT
              step_runs.*,
              workflow_runs.workspace_id,
              step_runs.lease_expires_at <= now()
                AS lease_expired,
              CASE
                WHEN
                  step_runs.status = 'FAILED'
                  AND step_runs.error_details
                    ->> 'retryAt' IS NOT NULL
                THEN
                  (
                    step_runs.error_details
                      ->> 'retryAt'
                  )::timestamptz <= now()
                ELSE false
              END AS retry_available
            FROM step_runs
            JOIN workflow_runs
              ON workflow_runs.id =
                step_runs.workflow_run_id
            WHERE step_runs.id = $1
              AND step_runs.workflow_run_id = $2
              AND workflow_runs.workspace_id = $3
              AND step_runs.step_key = $4
            FOR UPDATE OF step_runs
          `,
          [
            input.stepRunId,
            input.workflowRunId,
            input.workspaceId,
            input.stepKey,
          ],
        );

      const selectedRow = selected.rows[0];

      if (!selectedRow) {
        throw new Error(
          `StepRun ${input.stepRunId} was not found in the requested workflow scope.`,
        );
      }

      let row: StepRunRow = selectedRow;
      let recoveredExpiredLease = false;

      if (row.status === "SUCCEEDED") {
        await client.query("COMMIT");

        return {
          outcome: "ALREADY_SUCCEEDED",
          outputRef: row.output_ref,
        };
      }

      if (row.status === "FAILED") {
        const retryable =
          row.error_details?.["retryable"] === true;

        if (
          !retryable ||
          !selectedRow.retry_available ||
          row.attempt_count >=
            row.max_attempts + row.manual_retry_count + row.reconciled_replay_count
        ) {
          await client.query("COMMIT");
          return { outcome: "NOT_CLAIMABLE" };
        }

        if (
          input.attemptNumber !==
            row.attempt_count + 1
        ) {
          await client.query("COMMIT");
          return { outcome: "NOT_CLAIMABLE" };
        }

        const requeued =
          await client.query<StepRunRow>(
            `
              UPDATE step_runs
              SET
                status = 'QUEUED',
                error_code = NULL,
                error_details = NULL,
                started_at = NULL,
                finished_at = NULL,
                version = version + 1
              WHERE id = $1
                AND status = 'FAILED'
              RETURNING *
            `,
            [row.id],
          );

        const requeuedRow = requeued.rows[0];

        if (!requeuedRow) {
          throw new Error(
            `Retryable StepRun ${row.id} could not be requeued.`,
          );
        }

        row = requeuedRow;
      }

      if (row.status === "RUNNING") {
        if (!selectedRow.lease_expired) {
          await client.query("COMMIT");
          return { outcome: "NOT_CLAIMABLE" };
        }

        if (
          input.attemptNumber !== row.attempt_count
        ) {
          await client.query("COMMIT");
          return { outcome: "NOT_CLAIMABLE" };
        }

        const activeAttempt =
          await client.query<ActiveJobAttemptRow>(
          `
            SELECT
              id,
              job_id,
              queue_name,
              attempt_number
            FROM job_attempts
            WHERE step_run_id = $1
              AND status = 'ACTIVE'
            FOR UPDATE
          `,
          [row.id],
        );

        if (activeAttempt.rowCount !== 1) {
          throw new Error(
            `Expected one active JobAttempt while recovering expired StepRun ${row.id}, found ${activeAttempt.rowCount ?? 0}.`,
          );
        }

        const activeAttemptRow =
          activeAttempt.rows[0];

        if (
          !activeAttemptRow ||
          activeAttemptRow.job_id !== input.jobId ||
          activeAttemptRow.queue_name !==
            input.queueName ||
          activeAttemptRow.attempt_number !==
            input.attemptNumber
        ) {
          await client.query("COMMIT");
          return { outcome: "NOT_CLAIMABLE" };
        }

        const recovered =
          await client.query<ClaimedStepRunRow>(
            `
              UPDATE step_runs
              SET
                lease_owner = $2,
                lease_expires_at =
                  now() +
                  $3::double precision *
                    interval '1 millisecond',
                started_at = now(),
                finished_at = NULL,
                version = version + 1
              WHERE id = $1
                AND status = 'RUNNING'
                AND lease_expires_at <= now()
              RETURNING *
            `,
            [
              row.id,
              input.workerId,
              input.leaseDurationMs,
            ],
          );

        const recoveredRow = recovered.rows[0];

        if (!recoveredRow) {
          throw new Error(
            `Expired StepRun ${row.id} could not be recovered.`,
          );
        }

        row = recoveredRow;
        recoveredExpiredLease = true;

        const reassignedAttempt = await client.query(
          `
            UPDATE job_attempts
            SET
              worker_id = $2,
              started_at = now()
            WHERE id = $1
              AND status = 'ACTIVE'
            RETURNING id
          `,
          [activeAttemptRow.id, input.workerId],
        );

        if (reassignedAttempt.rowCount !== 1) {
          throw new Error(
            `Active JobAttempt ${activeAttemptRow.id} could not be reassigned while recovering StepRun ${row.id}.`,
          );
        }
      }

      const manualRetry =
        row.error_details?.["manualRetryPending"] === true ||
        row.attempt_count >
          row.max_attempts + row.reconciled_replay_count;

      let claimedRow: ClaimedStepRunRow;

      if (recoveredExpiredLease) {
        claimedRow = row as ClaimedStepRunRow;
      } else {
        if (
          row.status !== "QUEUED" ||
          row.attempt_count >=
            row.max_attempts + row.manual_retry_count + row.reconciled_replay_count
        ) {
          await client.query("COMMIT");
          return { outcome: "NOT_CLAIMABLE" };
        }

        if (
          input.attemptNumber !==
            row.attempt_count + 1
        ) {
          await client.query("COMMIT");
          return { outcome: "NOT_CLAIMABLE" };
        }

        const claimed =
          await client.query<ClaimedStepRunRow>(
            `
              UPDATE step_runs
              SET
                status = 'RUNNING',
                attempt_count = attempt_count + 1,
                lease_owner = $2,
                lease_expires_at =
                  now() +
                  $3::double precision *
                    interval '1 millisecond',
                started_at = now(),
                finished_at = NULL,
                error_code = NULL,
                error_details = NULL,
                version = version + 1
              WHERE id = $1
                AND status = 'QUEUED'
                AND attempt_count <
                  max_attempts + manual_retry_count + reconciled_replay_count
              RETURNING *
            `,
            [
              row.id,
              input.workerId,
              input.leaseDurationMs,
            ],
          );

        const newlyClaimedRow = claimed.rows[0];

        if (!newlyClaimedRow) {
          await client.query("COMMIT");
          return { outcome: "NOT_CLAIMABLE" };
        }

        claimedRow = newlyClaimedRow;
      }

      let jobAttemptId: string | undefined;

      if (recoveredExpiredLease) {
        const recoveredAttempt =
          await client.query<{ id: string }>(
            `
              SELECT id
              FROM job_attempts
              WHERE step_run_id = $1
                AND job_id = $2
                AND worker_id = $3
                AND status = 'ACTIVE'
            `,
            [
              claimedRow.id,
              input.jobId,
              input.workerId,
            ],
          );

        jobAttemptId = recoveredAttempt.rows[0]?.id;
      } else {
        const activatedAttempt =
          await client.query<{
            id: string;
          }>(
            `
              UPDATE job_attempts
              SET
                worker_id = $5,
                status = 'ACTIVE',
                started_at = now()
              WHERE step_run_id = $1
                AND job_id = $2
                AND queue_name = $3
                AND attempt_number = $4
                AND status = 'QUEUED'
              RETURNING id
            `,
            [
              claimedRow.id,
              input.jobId,
              input.queueName,
              input.attemptNumber,
              input.workerId,
            ],
          );

        jobAttemptId =
          activatedAttempt.rows[0]?.id;

        if (!jobAttemptId) {
          const legacyAttempt =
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
                  worker_id,
                  status,
                  started_at
                )
                VALUES (
                  gen_random_uuid(),
                  $1,
                  $2,
                  $3,
                  $4,
                  $5,
                  'ACTIVE',
                  now()
                )
                RETURNING id
              `,
              [
                claimedRow.id,
                input.jobId,
                input.queueName,
                input.attemptNumber,
                input.workerId,
              ],
            );

          jobAttemptId =
            legacyAttempt.rows[0]?.id;
        }
      }

      if (!jobAttemptId) {
        throw new Error(
          "JobAttempt activation or creation returned no row",
        );
      }

      await client.query("COMMIT");

      return {
        outcome: "CLAIMED",
        stepRun: mapClaimedStepRun(
          claimedRow,
          jobAttemptId,
          manualRetry,
        ),
      };
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async heartbeat(
    input: HeartbeatStepRunInput,
  ): Promise<Date | null> {
    assertNonBlank("stepRunId", input.stepRunId);
    assertNonBlank("workerId", input.workerId);
    assertPositiveInteger(
      "expectedVersion",
      input.expectedVersion,
    );
    assertPositiveInteger(
      "leaseDurationMs",
      input.leaseDurationMs,
    );

    const result = await this.pool.query<{
      lease_expires_at: Date;
    }>(
      `
        UPDATE step_runs
        SET lease_expires_at = GREATEST(
          lease_expires_at,
          now() +
            $4::double precision *
              interval '1 millisecond'
        )
        WHERE id = $1
          AND status = 'RUNNING'
          AND lease_owner = $2
          AND version = $3
          AND lease_expires_at > now()
        RETURNING lease_expires_at
      `,
      [
        input.stepRunId,
        input.workerId,
        input.expectedVersion,
        input.leaseDurationMs,
      ],
    );

    return result.rows[0]?.lease_expires_at ?? null;
  }

  public async complete(
    input: CompleteStepRunInput,
  ): Promise<boolean> {
    assertNonBlank("stepRunId", input.stepRunId);
    assertNonBlank(
      "jobAttemptId",
      input.jobAttemptId,
    );
    assertNonBlank("workerId", input.workerId);
    assertPositiveInteger(
      "expectedVersion",
      input.expectedVersion,
    );

    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const completedStep = await client.query(
        `
          UPDATE step_runs
          SET
            status = 'SUCCEEDED',
            lease_owner = NULL,
            lease_expires_at = NULL,
            output_ref = $4,
            error_code = NULL,
            error_details = NULL,
            finished_at = now(),
            version = version + 1
          WHERE id = $1
            AND status = 'RUNNING'
            AND lease_owner = $2
            AND version = $3
            AND lease_expires_at > now()
          RETURNING id
        `,
        [
          input.stepRunId,
          input.workerId,
          input.expectedVersion,
          input.outputRef,
        ],
      );

      if (completedStep.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }

      const completedAttempt = await client.query(
        `
          UPDATE job_attempts
          SET
            status = 'COMPLETED',
            finished_at = now(),
            metrics = $4
          WHERE id = $1
            AND step_run_id = $2
            AND worker_id = $3
            AND status = 'ACTIVE'
          RETURNING id
        `,
        [
          input.jobAttemptId,
          input.stepRunId,
          input.workerId,
          input.metrics ?? null,
        ],
      );

      if (completedAttempt.rowCount !== 1) {
        throw new Error(
          `Active JobAttempt ${input.jobAttemptId} was not found while completing StepRun ${input.stepRunId}.`,
        );
      }

      await client.query("COMMIT");
      return true;
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async fail(
    input: FailStepRunInput,
  ): Promise<FailedStepRun | null> {
    assertNonBlank("stepRunId", input.stepRunId);
    assertNonBlank(
      "jobAttemptId",
      input.jobAttemptId,
    );
    assertNonBlank("workerId", input.workerId);
    assertNonBlank("errorCode", input.errorCode);
    assertPositiveInteger(
      "expectedVersion",
      input.expectedVersion,
    );

    if (
      input.retryable &&
      input.retryDelayMs === undefined
    ) {
      throw new Error(
        "retryDelayMs is required for a retryable failure",
      );
    }

    if (
      !input.retryable &&
      input.retryDelayMs !== undefined
    ) {
      throw new Error(
        "retryDelayMs is only allowed for a retryable failure",
      );
    }

    if (
      input.retryDelayMs !== undefined &&
      (
        !Number.isInteger(input.retryDelayMs) ||
        input.retryDelayMs < 0
      )
    ) {
      throw new Error(
        "retryDelayMs must be a non-negative integer",
      );
    }

    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const failedStep = await client.query<{
        retry_at: Date | null;
      }>(
        `
          UPDATE step_runs
          SET
            status = $8,
            lease_owner = NULL,
            lease_expires_at = NULL,
            error_code = $4,
            error_details =
              $5::jsonb || jsonb_build_object(
                'retryable', $6::boolean,
                'retryAt',
                CASE
                  WHEN $6::boolean
                  THEN
                    now() +
                    $7::double precision *
                      interval '1 millisecond'
                  ELSE NULL
                END
              ),
            finished_at = now(),
            version = version + 1
          WHERE id = $1
            AND status = 'RUNNING'
            AND lease_owner = $2
            AND version = $3
            AND lease_expires_at > now()
          RETURNING
            (
              error_details ->> 'retryAt'
            )::timestamptz AS retry_at
        `,
        [
          input.stepRunId,
          input.workerId,
          input.expectedVersion,
          input.errorCode,
          input.errorDetails,
          input.retryable,
          input.retryDelayMs ?? null,
          input.retryable
            ? "FAILED"
            : input.terminalStatus,
        ],
      );

      const failedStepRow = failedStep.rows[0];

      if (!failedStepRow) {
        await client.query("ROLLBACK");
        return null;
      }

      const failedAttempt = await client.query(
        `
          UPDATE job_attempts
          SET
            status = 'FAILED',
            finished_at = now(),
            error_code = $4
          WHERE id = $1
            AND step_run_id = $2
            AND worker_id = $3
            AND status = 'ACTIVE'
          RETURNING id
        `,
        [
          input.jobAttemptId,
          input.stepRunId,
          input.workerId,
          input.errorCode,
        ],
      );

      if (failedAttempt.rowCount !== 1) {
        throw new Error(
          `Active JobAttempt ${input.jobAttemptId} was not found while failing StepRun ${input.stepRunId}.`,
        );
      }

      await client.query("COMMIT");

      return {
        status: input.retryable
          ? "FAILED"
          : input.terminalStatus,
        retryable: input.retryable,
        retryAt: failedStepRow.retry_at,
      };
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
