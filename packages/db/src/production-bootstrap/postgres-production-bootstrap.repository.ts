import { assertProductionStartForBootstrap } from "./postgres-production-start.repository.js";
import { S11_PRIVATE_WORKFLOW_AUTHORITY,S11_UPLOAD_WORKFLOW_AUTHORITY_V2 } from "@mediapilot/application";
import type {
  BootstrappedProductionRuntime,
  BootstrappedStepJobV1,
  BootstrappedStepRun,
  BootstrapProductionRuntimeRecord,
  ListPendingProductionBootstrapInput,
  ProductionBootstrapRepository,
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

interface KickoffReceiptRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  channel_profile_id: string;
  story_id: string;
  correlation_id: string;
  approved_by: string;
  strategy_version_id: string;
  template_version_id: string;
  previous_kickoff_receipt_id: string | null;
}

interface ProductionRuntimeRow extends QueryResultRow {
  production_run_id: string;
  kickoff_receipt_id: string;
  workspace_id: string;
  channel_profile_id: string;
  story_id: string;
  strategy_version_id: string;
  template_version_id: string;
  workflow_run_id: string;
  workflow_definition_id: string;
  correlation_id: string;
  production_status: string;
  workflow_status: string;
}

interface StepRunRow extends QueryResultRow {
  id: string;
  step_key: string;
  status: BootstrappedStepRun["status"];
  max_attempts: number;
}

interface InitialJobRow extends QueryResultRow {
  queue_name: string;
  job_payload: BootstrappedStepJobV1;
}

function invalid(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "PRODUCTION_BOOTSTRAP_INVALID",
    message,
    details,
  );
}

function conflict(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "PRODUCTION_BOOTSTRAP_CONFLICT",
    message,
    details,
  );
}

function validateInput(
  input: BootstrapProductionRuntimeRecord,
): void {
  const graphSteps = input.workflowGraph.steps;

  if (
    graphSteps.length !== ([S11_PRIVATE_WORKFLOW_AUTHORITY,S11_UPLOAD_WORKFLOW_AUTHORITY_V2].some(authority=>
      input.workflowDefinitionId===authority.definitionId && input.workflowKey===authority.key
      &&input.workflowVersion===authority.version &&input.workflowContentHash===authority.contentHash
      &&JSON.stringify(input.workflowGraph)===JSON.stringify(authority.graph)) ? 11 : 10) ||
    input.stepRuns.length !== graphSteps.length
  ) {
    return invalid(
      "PRE-S11 bootstrap requires exactly ten StepRuns.",
    );
  }

  for (const [index, step] of graphSteps.entries()) {
    const requested = input.stepRuns[index];

    if (
      requested === undefined ||
      requested.stepKey !== step.key ||
      requested.maxAttempts !== step.maxAttempts
    ) {
      return invalid(
        "PRE-S11 StepRun materialization must match the immutable workflow graph.",
        { stepKey: step.key },
      );
    }
  }
}

function createInitialJob(
  input: BootstrapProductionRuntimeRecord,
  receipt: KickoffReceiptRow,
): BootstrappedStepJobV1 {
  const firstStep = input.stepRuns[0];

  if (!firstStep) {
    return invalid(
      "PRE-S11 bootstrap has no initial step.",
    );
  }

  const attemptNumber = 1;
  const idempotencyKey =
    `workflow:${input.workflowRunId}:step:${firstStep.stepKey}`;
  const jobId = JobIdentityV1.derive({
    queueName: input.stepQueueName,
    jobType: firstStep.stepKey,
    stepRunId: firstStep.id,
    idempotencyKey,
    attemptNumber,
  });

  return {
    contractVersion: 1,
    jobType: firstStep.stepKey,
    stepKey: firstStep.stepKey,
    workspaceId: receipt.workspace_id,
    workflowRunId: input.workflowRunId,
    stepRunId: firstStep.id,
    resourceId: receipt.story_id,
    attemptNumber,
    correlationId: receipt.correlation_id,
    idempotencyKey,
    jobId,
  };
}

function assertStoredJobMatches(
  stored: BootstrappedStepJobV1,
  input: BootstrapProductionRuntimeRecord,
  runtime: ProductionRuntimeRow,
  firstStep: BootstrappedStepRun,
): void {
  const expectedIdempotencyKey =
    `workflow:${runtime.workflow_run_id}:step:${firstStep.stepKey}`;

  if (
    stored.contractVersion !== 1 ||
    stored.jobType !== firstStep.stepKey ||
    stored.stepKey !== firstStep.stepKey ||
    stored.workspaceId !== runtime.workspace_id ||
    stored.workflowRunId !== runtime.workflow_run_id ||
    stored.stepRunId !== firstStep.id ||
    stored.resourceId !== runtime.story_id ||
    stored.attemptNumber !== 1 ||
    stored.correlationId !== runtime.correlation_id ||
    stored.idempotencyKey !== expectedIdempotencyKey ||
    !JobIdentityV1.matches(stored.jobId, {
      queueName: input.stepQueueName,
      jobType: stored.jobType,
      stepRunId: stored.stepRunId,
      idempotencyKey: stored.idempotencyKey,
      attemptNumber: stored.attemptNumber,
    })
  ) {
    return conflict(
      "The persisted initial StepJobV1 conflicts with the bootstrap authority.",
      { productionRunId: runtime.production_run_id },
    );
  }
}

async function rollbackQuietly(
  client: PoolClient,
): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the transaction failure that caused the rollback.
  }
}

export class PostgresProductionBootstrapRepository
  implements ProductionBootstrapRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async bootstrap(
    input: BootstrapProductionRuntimeRecord,
  ): Promise<BootstrappedProductionRuntime> {
    validateInput(input);

    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const receiptResult =
        await client.query<KickoffReceiptRow>(
          `
            SELECT
              id,
              workspace_id,
              channel_profile_id,
              story_id,
              correlation_id,
              approved_by,
              strategy_version_id,
              template_version_id,
              previous_kickoff_receipt_id
            FROM story_approved_kickoff_receipts
            WHERE id = $1
            FOR UPDATE
          `,
          [input.kickoffReceiptId],
        );
      const receipt = receiptResult.rows[0];

      if (!receipt) {
        return invalid(
          "Production bootstrap requires an existing durable kickoff receipt.",
          { kickoffReceiptId: input.kickoffReceiptId },
        );
      }
      if (receipt.previous_kickoff_receipt_id != null && input.workflowDefinitionId !== S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId) {
        return invalid("A successor kickoff receipt requires the S11 v2 workflow.");
      }

      const definition = await client.query(
        `
          SELECT id
          FROM workflow_definitions
          WHERE id = $1
            AND key = $2
            AND version_number = $3
            AND status = 'PUBLISHED'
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
          "The exact immutable PRE-S11 workflow definition is not published.",
          {
            workflowDefinitionId:
              input.workflowDefinitionId,
            workflowVersion: input.workflowVersion,
          },
        );
      }

      const existing =
        await this.readRuntimeByReceipt(
          client,
          input.kickoffReceiptId,
        );

      let created = false;
      let requestedBy=receipt.approved_by;

      if (!existing) {
        requestedBy=await assertProductionStartForBootstrap(client,this.pool,receipt);
        const selectedProfile=(await client.query("SELECT evidence#>>\'{command,thumbnailPresentationProfile,contentHash}\' AS hash FROM production_start_authorizations WHERE kickoff_receipt_id=$1", [receipt.id])).rows[0]?.hash ?? null;
        await client.query(
          `
            INSERT INTO production_runs (
              id,
              workspace_id,
              story_id,
              channel_profile_id,
              format_type,
              status,
              strategy_version_id,
              template_version_id,
              kickoff_receipt_id,
              requested_by,
              thumbnail_presentation_profile_hash,
              previous_kickoff_receipt_id
            )
            VALUES (
              $1, $2, $3, $4,
              'YOUTUBE_LONG', 'RUNNING',
              $5, $6, $7, $8, $9, $10
            )
          `,
          [
            input.productionRunId,
            receipt.workspace_id,
            receipt.story_id,
            receipt.channel_profile_id,
            receipt.strategy_version_id,
            receipt.template_version_id,
            receipt.id,
            requestedBy,
            selectedProfile,
            receipt.previous_kickoff_receipt_id ?? null,
          ],
        );

        const firstStep = input.stepRuns[0];

        if (!firstStep) {
          return invalid(
            "PRE-S11 bootstrap has no initial step.",
          );
        }

        await client.query(
          `
            INSERT INTO workflow_runs (
              id,
              workspace_id,
              workflow_definition_id,
              production_run_id,
              status,
              current_stage,
              correlation_id,
              started_at
            )
            VALUES (
              $1, $2, $3, $4,
              'RUNNING', $5, $6, now()
            )
          `,
          [
            input.workflowRunId,
            receipt.workspace_id,
            input.workflowDefinitionId,
            input.productionRunId,
            firstStep.stepKey,
            receipt.correlation_id,
          ],
        );

        await client.query(
          `
            UPDATE production_runs
            SET
              workflow_run_id = $2,
              updated_at = now(),
              version = version + 1
            WHERE id = $1
          `,
          [input.productionRunId, input.workflowRunId],
        );

        for (const [index, step] of input.stepRuns.entries()) {
          await client.query(
            `
              INSERT INTO step_runs (
                id,
                workflow_run_id,
                step_key,
                status,
                max_attempts,
                max_manual_retries,
                input_ref
              )
              VALUES (
                $1, $2, $3, $4, $5,
                CASE WHEN $3 = 'media.generate_voice' THEN 0 ELSE 1 END,
                jsonb_build_object(
                  'storyId', $6::text,
                  'productionRunId', $7::text,
                  'workspaceId', $8::text,
                  'correlationId', $9::text,
                  'frozenStrategyVersionId', $10::text,
                  'frozenTemplateVersionId', $11::text
                )
              )
            `,
            [
              step.id,
              input.workflowRunId,
              step.stepKey,
              index === 0 ? "QUEUED" : "BLOCKED",
              step.maxAttempts,
              receipt.story_id,
              input.productionRunId,
              receipt.workspace_id,
              receipt.correlation_id,
              receipt.strategy_version_id,
              receipt.template_version_id,
            ],
          );
        }

        const initialJob =
          createInitialJob(input, receipt);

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
              $1, $2, $3, 1,
              'QUEUED', 'AUTOMATIC', $4::jsonb
            )
          `,
          [
            initialJob.stepRunId,
            initialJob.jobId,
            input.stepQueueName,
            initialJob,
          ],
        );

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
              'PRODUCTION_BOOTSTRAPPED',
              'PRODUCTION_RUN',
              $2,
              $3,
              jsonb_build_object(
                'kickoffReceiptId', $4::text,
                'workflowRunId', $5::text,
                'workflowDefinitionId', $6::text,
                'stepCount', $7::integer
              )
            )
          `,
          [
            receipt.workspace_id,
            input.productionRunId,
            receipt.correlation_id,
            receipt.id,
            input.workflowRunId,
            input.workflowDefinitionId,
            input.stepRuns.length,
          ],
        );

        created = true;
      }

      const runtime =
        await this.readRuntimeByReceipt(
          client,
          input.kickoffReceiptId,
        );

      if (!runtime) {
        throw new Error(
          `Production runtime for kickoff ${input.kickoffReceiptId} was not persisted.`,
        );
      }

      if (
        runtime.workflow_definition_id !==
          input.workflowDefinitionId
      ) {
        return conflict(
          "The durable kickoff is already linked to an incompatible ProductionRun.",
          { kickoffReceiptId: input.kickoffReceiptId },
        );
      }

      const steps = await client.query<StepRunRow>(
        `
          SELECT id, step_key, status, max_attempts
          FROM step_runs
          WHERE workflow_run_id = $1
          ORDER BY created_at, id
        `,
        [runtime.workflow_run_id],
      );

      if (steps.rows.length !== input.stepRuns.length) {
        return conflict(
          "The bootstrapped WorkflowRun has an incomplete StepRun set.",
          { workflowRunId: runtime.workflow_run_id },
        );
      }

      const stepByKey = new Map(
        steps.rows.map((step) => [step.step_key, step]),
      );
      const orderedSteps: BootstrappedStepRun[] =
        input.stepRuns.map((expected, index) => {
          const actual = stepByKey.get(expected.stepKey);
          const expectedStatus =
            index === 0 ? "QUEUED" : "BLOCKED";

          if (
            !actual ||
            actual.max_attempts !== expected.maxAttempts ||
            (
              created &&
              actual.status !== expectedStatus
            )
          ) {
            return conflict(
              "The bootstrapped StepRun set conflicts with PRE-S11.",
              { stepKey: expected.stepKey },
            );
          }

          return {
            id: actual.id,
            stepKey: actual.step_key,
            status: actual.status,
            maxAttempts: actual.max_attempts,
          };
        });

      const firstStep = orderedSteps[0];

      if (!firstStep) {
        return conflict(
          "The bootstrapped WorkflowRun has no initial StepRun.",
        );
      }

      const jobResult = await client.query<InitialJobRow>(
        `
          SELECT queue_name, job_payload
          FROM job_attempts
          WHERE step_run_id = $1
            AND attempt_number = 1
        `,
        [firstStep.id],
      );
      const job = jobResult.rows[0];

      if (
        jobResult.rowCount !== 1 ||
        !job ||
        job.queue_name !== input.stepQueueName
      ) {
        return conflict(
          "The bootstrapped WorkflowRun has no unique initial StepJobV1.",
          { workflowRunId: runtime.workflow_run_id },
        );
      }

      assertStoredJobMatches(
        job.job_payload,
        input,
        runtime,
        firstStep,
      );

      await client.query("COMMIT");

      return {
        created,
        kickoffReceiptId: runtime.kickoff_receipt_id,
        productionRunId: runtime.production_run_id,
        workflowRunId: runtime.workflow_run_id,
        workflowDefinitionId:
          runtime.workflow_definition_id,
        workspaceId: runtime.workspace_id,
        channelProfileId: runtime.channel_profile_id,
        storyId: runtime.story_id,
        strategyVersionId: runtime.strategy_version_id,
        templateVersionId: runtime.template_version_id,
        correlationId: runtime.correlation_id,
        stepRuns: orderedSteps,
        initialJob: job.job_payload,
      };
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async listPendingReceiptIds(
    input: ListPendingProductionBootstrapInput,
  ): Promise<readonly string[]> {
    const result = await this.pool.query<{ id: string }>(
      `
        SELECT receipt.id
        FROM story_approved_kickoff_receipts AS receipt
        JOIN production_start_authorizations AS evidence ON evidence.kickoff_receipt_id=receipt.id
        LEFT JOIN production_runs AS production
          ON production.kickoff_receipt_id = receipt.id
        WHERE production.id IS NULL
          AND ($2 OR receipt.previous_kickoff_receipt_id IS NULL)
        ORDER BY receipt.received_at, receipt.id
        LIMIT $1
      `,
      [input.batchSize,input.includeSuccessors??false],
    );

    return result.rows.map((row) => row.id);
  }

  private async readRuntimeByReceipt(
    client: PoolClient,
    kickoffReceiptId: string,
  ): Promise<ProductionRuntimeRow | null> {
    const result = await client.query<ProductionRuntimeRow>(
      `
        SELECT
          production.id AS production_run_id,
          production.kickoff_receipt_id,
          production.workspace_id,
          production.channel_profile_id,
          production.story_id,
          production.strategy_version_id,
          production.template_version_id,
          production.status AS production_status,
          workflow.id AS workflow_run_id,
          workflow.workflow_definition_id,
          workflow.correlation_id,
          workflow.status AS workflow_status
        FROM production_runs AS production
        JOIN workflow_runs AS workflow
          ON workflow.id = production.workflow_run_id
          AND workflow.production_run_id = production.id
        WHERE production.kickoff_receipt_id = $1
        FOR SHARE OF production, workflow
      `,
      [kickoffReceiptId],
    );

    return result.rows[0] ?? null;
  }
}
