import type {
  ListWorkflowDeadLettersRepositoryInput,
  RetryWorkflowStepInput,
  WorkflowDeadLetterEntry,
  WorkflowDeadLetterPage,
  WorkflowDeadLetterRepository,
  WorkflowStepRetryResult,
} from "@mediapilot/application";
import {
  JobIdentityV1,
  isOperableStepRun,
  type OperableStepRunStatus,
  type WorkflowStepRunStatus,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

interface DeadLetterRow extends QueryResultRow {
  workspace_id: string;
  workflow_run_id: string;
  step_run_id: string;
  step_key: string;
  status: OperableStepRunStatus;
  attempt_count: number;
  max_attempts: number;
  manual_retry_count: number;
  max_manual_retries: number;
  version: number;
  error_code: string;
  error_details: Record<string, unknown>;
  input_ref: Record<string, unknown> | null;
  output_ref: Record<string, unknown> | null;
  started_at: Date | null;
  finished_at: Date;
  last_job_attempt_id: string | null;
  last_job_attempt_status: string | null;
}

interface RetryCandidateRow extends QueryResultRow {
  workspace_id: string;
  workflow_run_id: string;
  workflow_correlation_id: string;
  production_run_id: string;
  step_run_id: string;
  step_key: string;
  status: WorkflowStepRunStatus;
  attempt_count: number;
  max_attempts: number;
  manual_retry_count: number;
  max_manual_retries: number;
  version: number;
  error_code: string | null;
  error_details: Record<string, unknown> | null;
  input_ref: Record<string, unknown> | null;
}

interface RetriedRow extends QueryResultRow {
  manual_retry_count: number;
  max_manual_retries: number;
  version: number;
  input_ref: Record<string, unknown> | null;
}

interface PreviousAttemptRow extends QueryResultRow {
  queue_name: string;
  attempt_number: number;
  recovery_policy: "AUTOMATIC" | "RECONCILE_BEFORE_REPLAY";
  job_payload: Record<string, unknown>;
}

function assertNonBlank(name: string, value: string): void {
  if (value.trim() === "") {
    throw new Error(`${name} must not be blank`);
  }
}

function optionalDate(value: unknown): Date | null {
  if (typeof value !== "string") {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function operatorErrorMessage(
  errorDetails: Record<string, unknown>,
): string {
  return errorDetails["classification"] === "PERMANENT"
    ? "The step requires operator intervention."
    : errorDetails["classification"] === "TRANSIENT"
      ? "The step exhausted its automatic retries."
      : "The step execution failed.";
}

function mapDeadLetter(row: DeadLetterRow): WorkflowDeadLetterEntry {
  return {
    workspaceId: row.workspace_id,
    workflowRunId: row.workflow_run_id,
    stepRunId: row.step_run_id,
    stepKey: row.step_key,
    status: row.status,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    manualRetryCount: row.manual_retry_count,
    maxManualRetries: row.max_manual_retries,
    version: row.version,
    errorCode: row.error_code,
    errorClassification: optionalString(
      row.error_details["classification"],
    ),
    errorMessage: operatorErrorMessage(row.error_details),
    retryAt: optionalDate(row.error_details["retryAt"]),
    inputRef: row.input_ref,
    outputRef: row.output_ref,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    lastJobAttemptId: row.last_job_attempt_id,
    lastJobAttemptStatus: row.last_job_attempt_status,
  };
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction failure.
  }
}

export class PostgresWorkflowDeadLetterRepository
  implements WorkflowDeadLetterRepository {
  public constructor(private readonly pool: Pool) {}

  public async list(
    input: ListWorkflowDeadLettersRepositoryInput,
  ): Promise<WorkflowDeadLetterPage> {
    assertNonBlank("workspaceId", input.workspaceId);

    const result = await this.pool.query<DeadLetterRow>(
      `
        SELECT
          workflow_runs.workspace_id,
          step_runs.workflow_run_id,
          step_runs.id AS step_run_id,
          step_runs.step_key,
          step_runs.status,
          step_runs.attempt_count,
          step_runs.max_attempts,
          step_runs.manual_retry_count,
          step_runs.max_manual_retries,
          step_runs.version,
          step_runs.error_code,
          step_runs.error_details,
          step_runs.input_ref,
          step_runs.output_ref,
          step_runs.started_at,
          step_runs.finished_at,
          last_attempt.id AS last_job_attempt_id,
          last_attempt.status AS last_job_attempt_status
        FROM step_runs
        JOIN workflow_runs
          ON workflow_runs.id = step_runs.workflow_run_id
        LEFT JOIN LATERAL (
          SELECT id, status
          FROM job_attempts
          WHERE step_run_id = step_runs.id
          ORDER BY
            attempt_number DESC,
            created_at DESC,
            id DESC
          LIMIT 1
        ) AS last_attempt ON true
        WHERE workflow_runs.workspace_id = $1
          AND ($2::uuid IS NULL
            OR step_runs.workflow_run_id = $2)
          AND ($3::text IS NULL
            OR step_runs.status = $3)
          AND step_runs.status IN ('FAILED', 'BLOCKED')
          AND step_runs.error_code IS NOT NULL
          AND step_runs.error_details ->> 'retryable' = 'false'
          AND (
            $4::timestamptz IS NULL
            OR (step_runs.finished_at, step_runs.id)
              < ($4, $5::uuid)
          )
        ORDER BY step_runs.finished_at DESC, step_runs.id DESC
        LIMIT $6
      `,
      [
        input.workspaceId,
        input.workflowRunId ?? null,
        input.status ?? null,
        input.cursor?.finishedAt ?? null,
        input.cursor?.stepRunId ?? null,
        input.limit + 1,
      ],
    );

    const hasNextPage = result.rows.length > input.limit;
    const rows = hasNextPage
      ? result.rows.slice(0, input.limit)
      : result.rows;
    const last = rows.at(-1);

    return {
      items: rows.map(mapDeadLetter),
      nextCursor:
        hasNextPage && last
          ? {
              finishedAt: last.finished_at,
              stepRunId: last.step_run_id,
            }
          : null,
    };
  }

  public async retry(
    input: RetryWorkflowStepInput,
  ): Promise<WorkflowStepRetryResult> {
    assertNonBlank("workspaceId", input.workspaceId);
    assertNonBlank("workflowRunId", input.workflowRunId);
    assertNonBlank("stepRunId", input.stepRunId);
    assertNonBlank("requestedBy", input.requestedBy);
    assertNonBlank("correlationId", input.correlationId);
    assertNonBlank("reason", input.reason);

    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const operator = await client.query(
        `
          SELECT 1
          FROM workspace_memberships
          JOIN users
            ON users.id = workspace_memberships.user_id
          WHERE workspace_memberships.workspace_id = $1
            AND workspace_memberships.user_id = $2
            AND users.status = 'ACTIVE'
            AND workspace_memberships.role IN ('OWNER', 'OPERATOR')
        `,
        [input.workspaceId, input.requestedBy],
      );

      if (operator.rowCount !== 1) {
        await client.query("COMMIT");
        return { outcome: "RETRY_NOT_ALLOWED" };
      }

      const selected = await client.query<RetryCandidateRow>(
        `
          SELECT
            workflow_runs.workspace_id,
            step_runs.workflow_run_id,
            workflow_runs.correlation_id AS workflow_correlation_id,
            workflow_runs.production_run_id,
            step_runs.id AS step_run_id,
            step_runs.step_key,
            step_runs.status,
            step_runs.attempt_count,
            step_runs.max_attempts,
            step_runs.manual_retry_count,
            step_runs.max_manual_retries,
            step_runs.version,
            step_runs.error_code,
            step_runs.error_details,
            step_runs.input_ref
          FROM step_runs
          JOIN workflow_runs
            ON workflow_runs.id = step_runs.workflow_run_id
          WHERE workflow_runs.workspace_id = $1
            AND workflow_runs.id = $2
            AND step_runs.id = $3
          FOR UPDATE OF step_runs
        `,
        [input.workspaceId, input.workflowRunId, input.stepRunId],
      );

      const row = selected.rows[0];

      if (!row) {
        await client.query("COMMIT");
        return { outcome: "NOT_FOUND" };
      }

      if (row.version !== input.expectedVersion) {
        await client.query("COMMIT");
        return {
          outcome: "VERSION_CONFLICT",
          actualVersion: row.version,
        };
      }

      if (!isOperableStepRun({
        status: row.status,
        errorCode: row.error_code,
        errorDetails: row.error_details,
      })) {
        await client.query("COMMIT");
        return { outcome: "NOT_OPERABLE" };
      }

      if (
        row.manual_retry_count >= row.max_manual_retries ||
        row.error_details?.["reconciliationRequired"] === true ||
        row.workflow_correlation_id !== input.correlationId
      ) {
        await client.query("COMMIT");
        return { outcome: "RETRY_NOT_ALLOWED" };
      }

      const previousAttempt = await client.query<PreviousAttemptRow>(
        `
          SELECT
            queue_name,
            attempt_number,
            recovery_policy,
            job_payload
          FROM job_attempts
          WHERE step_run_id = $1
            AND job_payload IS NOT NULL
          ORDER BY attempt_number DESC
          LIMIT 1
          FOR UPDATE
        `,
        [input.stepRunId],
      );
      const previous = previousAttempt.rows[0];

      if (
        previous === undefined ||
        previous.attempt_number !== row.attempt_count ||
        previous.recovery_policy !== "AUTOMATIC"
      ) {
        await client.query("COMMIT");
        return { outcome: "RETRY_NOT_ALLOWED" };
      }

      const jobType = previous.job_payload["jobType"];
      const stepRunId = previous.job_payload["stepRunId"];
      const idempotencyKey = previous.job_payload["idempotencyKey"];
      if (
        previous.job_payload["contractVersion"] !== 1 ||
        typeof jobType !== "string" ||
        jobType.trim() === "" ||
        previous.job_payload["stepKey"] !== row.step_key ||
        previous.job_payload["workspaceId"] !== input.workspaceId ||
        previous.job_payload["workflowRunId"] !== input.workflowRunId ||
        stepRunId !== input.stepRunId ||
        previous.job_payload["correlationId"] !== row.workflow_correlation_id ||
        typeof idempotencyKey !== "string" ||
        idempotencyKey.trim() === ""
      ) {
        throw new Error(
          "The durable predecessor StepJob identity is invalid.",
        );
      }

      const nextAttemptNumber = row.attempt_count + 1;
      const nextJobId = JobIdentityV1.derive({
        queueName: previous.queue_name,
        jobType,
        stepRunId,
        idempotencyKey,
        attemptNumber: nextAttemptNumber,
      });
      const nextPayload = {
        ...previous.job_payload,
        attemptNumber: nextAttemptNumber,
        jobId: nextJobId,
      };

      const beforeSummary = {
        status: row.status,
        attemptCount: row.attempt_count,
        maxAttempts: row.max_attempts,
        manualRetryCount: row.manual_retry_count,
        maxManualRetries: row.max_manual_retries,
        version: row.version,
        errorCode: row.error_code,
        errorClassification: optionalString(
          row.error_details?.["classification"],
        ),
        errorMessage:
          row.error_details === null
            ? null
            : operatorErrorMessage(row.error_details),
        inputRef: row.input_ref,
      };

      const retried = await client.query<RetriedRow>(
        `
          UPDATE step_runs
          SET
            status = 'QUEUED',
            manual_retry_count = manual_retry_count + 1,
            lease_owner = NULL,
            lease_expires_at = NULL,
            error_code = NULL,
            error_details = jsonb_build_object(
              'manualRetryPending', true
            ),
            started_at = NULL,
            finished_at = NULL,
            version = version + 1
          WHERE id = $1
            AND workflow_run_id = $2
            AND version = $3
          RETURNING
            manual_retry_count,
            max_manual_retries,
            version,
            input_ref
        `,
        [
          input.stepRunId,
          input.workflowRunId,
          input.expectedVersion,
        ],
      );

      const retriedRow = retried.rows[0];

      if (!retriedRow) {
        throw new Error(
          `StepRun ${input.stepRunId} changed during its locked retry.`,
        );
      }

      const insertedAttempt = await client.query(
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
            gen_random_uuid(), $1, $2, $3, $4,
            'QUEUED', 'AUTOMATIC', $5::jsonb
          )
          ON CONFLICT (job_id) DO NOTHING
          RETURNING id
        `,
        [
          input.stepRunId,
          nextJobId,
          previous.queue_name,
          nextAttemptNumber,
          nextPayload,
        ],
      );

      if (insertedAttempt.rowCount !== 1) {
        throw new Error(
          "The manual retry JobAttempt identity already exists.",
        );
      }

      const afterSummary = {
        status: "QUEUED",
        manualRetryCount: retriedRow.manual_retry_count,
        maxManualRetries: retriedRow.max_manual_retries,
        version: retriedRow.version,
        inputRef: retriedRow.input_ref,
        reason: input.reason,
      };

      await client.query(
        `
          INSERT INTO audit_logs (
            id,
            workspace_id,
            actor_type,
            actor_id,
            action,
            resource_type,
            resource_id,
            correlation_id,
            before_summary,
            after_summary
          )
          VALUES (
            gen_random_uuid(),
            $1,
            'USER',
            $2,
            'STEP_RETRY_REQUESTED',
            'STEP_RUN',
            $3,
            $4,
            $5,
            $6
          )
        `,
        [
          input.workspaceId,
          input.requestedBy,
          input.stepRunId,
          input.correlationId,
          beforeSummary,
          afterSummary,
        ],
      );

      await client.query("COMMIT");

      return {
        outcome: "RETRIED",
        stepRun: {
          workspaceId: input.workspaceId,
          workflowRunId: input.workflowRunId,
          stepRunId: input.stepRunId,
          status: "QUEUED",
          manualRetryCount: retriedRow.manual_retry_count,
          maxManualRetries: retriedRow.max_manual_retries,
          version: retriedRow.version,
          inputRef: retriedRow.input_ref,
        },
      };
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
