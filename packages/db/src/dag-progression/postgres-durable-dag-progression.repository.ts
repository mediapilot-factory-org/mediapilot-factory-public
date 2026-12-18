import type {
  DurableDagProgressionRepository,
  DurableDagProgressionResult,
  DurableDagQueuedJobV1,
  DurableDagStepState,
  DurableStepRunStatus,
  ListProgressablePreS11WorkflowsInput,
  ProgressPreS11WorkflowRecord,
} from "@mediapilot/application";
import {
  DomainError,
  JobIdentityV1,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

interface RuntimeRow extends QueryResultRow {
  workflow_run_id: string;
  workflow_definition_id: string;
  workflow_status:
    | "RUNNING"
    | "WAITING_REVIEW"
    | "SUCCEEDED";
  production_run_id: string;
  production_status:
    | "RUNNING"
    | "READY_FOR_REVIEW"
    | "APPROVED"
    | "REJECTED"
    | "COMPLETED";
  workspace_id: string;
  story_id: string;
  correlation_id: string;
}

interface StepRow extends QueryResultRow {
  id: string;
  step_key: string;
  status: DurableStepRunStatus;
  attempt_count: number;
  max_attempts: number;
  manual_retry_count: number;
  reconciled_replay_count: number;
}

function invalid(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "DAG_PROGRESSION_INVALID",
    message,
    details,
  );
}

function conflict(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "DAG_PROGRESSION_CONFLICT",
    message,
    details,
  );
}

async function rollbackQuietly(
  client: PoolClient,
): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the transaction failure that caused rollback.
  }
}

function createStepJob(
  input: ProgressPreS11WorkflowRecord,
  runtime: RuntimeRow,
  step: StepRow,
): DurableDagQueuedJobV1 {
  const attemptNumber = 1;
  const idempotencyKey =
    `workflow:${runtime.workflow_run_id}:step:${step.step_key}`;
  const jobId = JobIdentityV1.derive({
    queueName: input.stepQueueName,
    jobType: step.step_key,
    stepRunId: step.id,
    idempotencyKey,
    attemptNumber,
  });

  return {
    contractVersion: 1,
    jobType: step.step_key,
    stepKey: step.step_key,
    workspaceId: runtime.workspace_id,
    workflowRunId: runtime.workflow_run_id,
    stepRunId: step.id,
    resourceId: runtime.story_id,
    attemptNumber,
    correlationId: runtime.correlation_id,
    idempotencyKey,
    jobId,
  };
}

function buildStepStates(
  input: ProgressPreS11WorkflowRecord,
  stepByKey: ReadonlyMap<string, StepRow>,
): readonly DurableDagStepState[] {
  return input.workflowGraph.steps.map((definition) => {
    const step = stepByKey.get(definition.key);

    if (!step) {
      return conflict(
        "The WorkflowRun is missing a PRE-S11 StepRun.",
        { stepKey: definition.key },
      );
    }

    return {
      stepRunId: step.id,
      stepKey: step.step_key,
      status: step.status,
      missingDependencies: definition.dependencies.filter(
        (dependency) =>
          stepByKey.get(dependency)?.status !== "SUCCEEDED",
      ),
    };
  });
}

function validateSteps(
  input: ProgressPreS11WorkflowRecord,
  steps: readonly StepRow[],
): Map<string, StepRow> {
  if (
    input.workflowGraph.steps.length !== 10 ||
    steps.length !== input.workflowGraph.steps.length
  ) {
    return conflict(
      "Durable DAG progression requires exactly ten PRE-S11 StepRuns.",
    );
  }

  const stepByKey = new Map(
    steps.map((step) => [step.step_key, step]),
  );

  for (const definition of input.workflowGraph.steps) {
    const step = stepByKey.get(definition.key);

    if (
      !step ||
      definition.maxAttempts === undefined ||
      step.max_attempts !== definition.maxAttempts ||
      step.attempt_count >
        step.max_attempts + step.manual_retry_count + step.reconciled_replay_count
    ) {
      return conflict(
        "The durable StepRun set conflicts with the immutable PRE-S11 graph.",
        { stepKey: definition.key },
      );
    }
  }

  return stepByKey;
}

export class PostgresDurableDagProgressionRepository
  implements DurableDagProgressionRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async progress(
    input: ProgressPreS11WorkflowRecord,
  ): Promise<DurableDagProgressionResult> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const runtimeResult = await client.query<RuntimeRow>(
        `
          SELECT
            workflow.id AS workflow_run_id,
            workflow.workflow_definition_id,
            workflow.status AS workflow_status,
            production.id AS production_run_id,
            production.status AS production_status,
            workflow.workspace_id,
            production.story_id,
            workflow.correlation_id
          FROM workflow_runs AS workflow
          JOIN production_runs AS production
            ON production.id = workflow.production_run_id
            AND production.workflow_run_id = workflow.id
          WHERE workflow.id = $1
            AND workflow.workflow_definition_id = $2
            AND workflow.status IN (
              'RUNNING',
              'WAITING_REVIEW',
              'SUCCEEDED'
            )
            AND production.status IN (
              'RUNNING',
              'READY_FOR_REVIEW',
              'APPROVED',
              'REJECTED',
              'COMPLETED'
            )
          FOR UPDATE OF workflow, production
        `,
        [input.workflowRunId, input.workflowDefinitionId],
      );
      const runtime = runtimeResult.rows[0];

      if (!runtime) {
        return invalid(
          "Durable DAG progression requires an exact PRE-S11 WorkflowRun.",
          { workflowRunId: input.workflowRunId },
        );
      }

      const definition = await client.query(
        `
          SELECT id
          FROM workflow_definitions
          WHERE id = $1
            AND key = $2
            AND version_number = $3
            AND status IN ('PUBLISHED', 'RETIRED')
            AND content_hash = $4
            AND graph = $5::jsonb
          FOR SHARE
        `,
        [
          input.workflowDefinitionId,
          input.workflowKey,
          input.workflowVersion,
          input.workflowContentHash,
          input.workflowGraph,
        ],
      );

      if (definition.rowCount !== 1) {
        return invalid(
          "The exact immutable PRE-S11 workflow definition is unavailable.",
          { workflowRunId: input.workflowRunId },
        );
      }

      const stepResult = await client.query<StepRow>(
        `
          SELECT
            id,
            step_key,
            status,
            attempt_count,
            max_attempts,
            manual_retry_count,
            reconciled_replay_count
          FROM step_runs
          WHERE workflow_run_id = $1
          ORDER BY created_at, id
          FOR UPDATE
        `,
        [runtime.workflow_run_id],
      );
      const stepByKey = validateSteps(input, stepResult.rows);
      const newlyQueuedJobs: DurableDagQueuedJobV1[] = [];

      if (runtime.workflow_status !== "SUCCEEDED") {
        for (const definitionStep of input.workflowGraph.steps) {
          const step = stepByKey.get(definitionStep.key);

          if (
            !step ||
            step.status !== "BLOCKED" ||
            step.attempt_count !== 0
          ) {
            continue;
          }

          // ADR-029 D11: the final review is a durable human barrier. It is
          // deliberately never auto-queued by DAG progression; the explicit
          // human-review command creates its first JobAttempt atomically.
          if (definitionStep.key === "review.production") {
            continue;
          }

          const ready = definitionStep.dependencies.every(
            (dependency) =>
              stepByKey.get(dependency)?.status === "SUCCEEDED",
          );

          if (!ready) {
            continue;
          }

          const transitioned = await client.query(
            `
              UPDATE step_runs
              SET
                status = 'QUEUED',
                version = version + 1
              WHERE id = $1
                AND status = 'BLOCKED'
                AND attempt_count = 0
              RETURNING id
            `,
            [step.id],
          );

          if (transitioned.rowCount !== 1) {
            return conflict(
              "A ready PRE-S11 StepRun could not be durably queued.",
              { stepKey: step.step_key },
            );
          }

          const job = createStepJob(input, runtime, step);
          const inserted = await client.query(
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
                $1, $2, $3, 1,
                'QUEUED',
                CASE
                  WHEN $5 = 'media.generate_voice'
                  THEN 'RECONCILE_BEFORE_REPLAY'
                  ELSE 'AUTOMATIC'
                END,
                $4::jsonb
              )
              ON CONFLICT (job_id) DO NOTHING
              RETURNING id
            `,
            [
              step.id,
              job.jobId,
              input.stepQueueName,
              job,
              step.step_key,
            ],
          );

          if (inserted.rowCount !== 1) {
            return conflict(
              "A ready PRE-S11 step conflicts with an existing durable JobAttempt.",
              { stepKey: step.step_key, jobId: job.jobId },
            );
          }

          step.status = "QUEUED";
          newlyQueuedJobs.push(job);
        }
      }

      let workflowStatus = runtime.workflow_status;
      let productionStatus = runtime.production_status;
      let terminalizedNow = false;
      const allSucceeded = Array.from(stepByKey.values())
        .every((step) => step.status === "SUCCEEDED");

      if (allSucceeded) {
        // review.production owns the terminal ProductionRun transition. A
        // successful worker means either explicit APPROVE -> COMPLETED or
        // explicit REJECT -> REJECTED; scheduler must never auto-approve.
        if (
          productionStatus !== "COMPLETED" &&
          productionStatus !== "REJECTED"
        ) {
          return conflict(
            "review.production did not durably terminalize the ProductionRun.",
            { productionStatus },
          );
        }

        if (workflowStatus !== "SUCCEEDED") {
          const completed = await client.query(
            `
              UPDATE workflow_runs
              SET
                status = 'SUCCEEDED',
                current_stage = 'review.production',
                finished_at = now(),
                version = version + 1
              WHERE id = $1
                AND status IN ('RUNNING', 'WAITING_REVIEW')
              RETURNING id
            `,
            [runtime.workflow_run_id],
          );

          if (completed.rowCount !== 1) {
            return conflict(
              "The successful PRE-S11 WorkflowRun could not be terminalized.",
            );
          }
          workflowStatus = "SUCCEEDED";
          terminalizedNow = true;
        }
      } else if (workflowStatus === "SUCCEEDED") {
        return conflict(
          "A terminal WorkflowRun contains unfinished PRE-S11 steps.",
        );
      } else {
        const thumbnailSucceeded =
          stepByKey.get("media.thumbnail")?.status === "SUCCEEDED";
        const finalReview = stepByKey.get("review.production");
        const allPreReviewSucceeded = Array.from(stepByKey.values())
          .filter((step) => step.step_key !== "review.production")
          .every((step) => step.status === "SUCCEEDED");

        if (
          thumbnailSucceeded &&
          allPreReviewSucceeded &&
          finalReview?.status === "BLOCKED" &&
          finalReview.attempt_count === 0 &&
          productionStatus === "RUNNING"
        ) {
          await this.transitionProduction(
            client,
            runtime.production_run_id,
            "RUNNING",
            "READY_FOR_REVIEW",
          );
          productionStatus = "READY_FOR_REVIEW";

          const waiting = await client.query(
            `
              UPDATE workflow_runs
              SET
                status = 'WAITING_REVIEW',
                current_stage = 'review.production',
                version = version + 1
              WHERE id = $1
                AND status = 'RUNNING'
              RETURNING id
            `,
            [runtime.workflow_run_id],
          );
          if (waiting.rowCount !== 1) {
            return conflict(
              "The final human-review barrier could not be entered.",
            );
          }
          workflowStatus = "WAITING_REVIEW";
        }

        if (newlyQueuedJobs.length > 0) {
          await client.query(
            `
              UPDATE workflow_runs
              SET
                current_stage = $2,
                version = version + 1
              WHERE id = $1
            `,
            [
              runtime.workflow_run_id,
              newlyQueuedJobs[0]?.stepKey,
            ],
          );
        }
      }

      if (
        newlyQueuedJobs.length > 0 ||
        terminalizedNow
      ) {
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
              after_summary
            )
            VALUES (
              gen_random_uuid(),
              $1,
              'SYSTEM',
              'scheduler',
              'WORKFLOW_DAG_PROGRESSED',
              'WORKFLOW_RUN',
              $2,
              $3,
              jsonb_build_object(
                'queuedStepKeys', $4::jsonb,
                'terminal', $5::boolean
              )
            )
          `,
          [
            runtime.workspace_id,
            runtime.workflow_run_id,
            runtime.correlation_id,
            JSON.stringify(
              newlyQueuedJobs.map((job) => job.stepKey),
            ),
            terminalizedNow,
          ],
        );
      }

      const steps = buildStepStates(input, stepByKey);
      await client.query("COMMIT");

      return {
        workflowRunId: runtime.workflow_run_id,
        productionRunId: runtime.production_run_id,
        workflowStatus,
        productionStatus,
        terminal: allSucceeded,
        steps,
        newlyQueuedJobs,
      };
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async listProgressableWorkflowRunIds(
    input: ListProgressablePreS11WorkflowsInput,
  ): Promise<readonly string[]> {
    if (
      !Number.isSafeInteger(input.batchSize) ||
      input.batchSize < 1 ||
      input.batchSize > 1000
    ) {
      return invalid(
        "DAG progression batchSize must be between 1 and 1000.",
      );
    }

    const result = await this.pool.query<{ id: string }>(
      `
        SELECT id
        FROM workflow_runs
        WHERE workflow_definition_id = $1
          AND status IN ('RUNNING', 'WAITING_REVIEW')
        ORDER BY created_at, id
        LIMIT $2
      `,
      [input.workflowDefinitionId, input.batchSize],
    );

    return result.rows.map((row) => row.id);
  }

  private async transitionProduction(
    client: PoolClient,
    productionRunId: string,
    from: RuntimeRow["production_status"],
    to: RuntimeRow["production_status"],
  ): Promise<void> {
    const result = await client.query(
      `
        UPDATE production_runs
        SET
          status = $3,
          updated_at = now(),
          version = version + 1
        WHERE id = $1
          AND status = $2
        RETURNING id
      `,
      [productionRunId, from, to],
    );

    if (result.rowCount !== 1) {
      return conflict(
        "The ProductionRun changed during durable DAG progression.",
        { productionRunId, from, to },
      );
    }
  }
}
