import type {
  FinalizeProviderRunInput,
  FindProductionScriptProviderRunsInput,
  ProductionScriptProviderRunEvidence,
  ProductionScriptProviderRunReader,
  ProductionScriptProviderRunStatus,
  ProviderRunRepository,
  StartProviderRunInput,
} from "@mediapilot/application";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

interface ProductionScriptProviderRunRow
  extends QueryResultRow {
  id: string;
  workspace_id: string;
  provider_type: string;
  generation_claim_status: string | null;
  operation: string;
  status: ProductionScriptProviderRunStatus;
  error_classification: string | null;
  correlation_id: string | null;
  input_hash: string | null;
  prompt_version: string | null;
}

function productionScriptEvidence(
  row: ProductionScriptProviderRunRow,
): ProductionScriptProviderRunEvidence {
  return Object.freeze({
    id: row.id,
    workspaceId: row.workspace_id,
    providerType: row.provider_type,
    generationClaimStatus: row.generation_claim_status,
    operation: row.operation,
    status: row.status,
    errorClassification: row.error_classification,
    correlationId: row.correlation_id,
    inputHash: row.input_hash,
    promptVersionId: row.prompt_version,
  });
}

async function rollback(
  client: PoolClient,
): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original persistence failure.
  }
}

export class PostgresProviderRunRepository
  implements
    ProviderRunRepository,
    ProductionScriptProviderRunReader {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async start(
    input: StartProviderRunInput,
  ): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO provider_runs (
          id,
          workspace_id,
          provider_type,
          provider_name,
          model_name,
          operation,
          request_fingerprint,
          status,
          metadata,
          started_at
        ) VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          'STARTED',
          $8::jsonb,
          $9
        )
      `,
      [
        input.id,
        input.workspaceId,
        input.providerType,
        input.providerName,
        input.metadata.model,
        input.operation,
        input.requestFingerprint,
        JSON.stringify(input.metadata),
        input.startedAt,
      ],
    );
  }

  public async finalize(
    input: FinalizeProviderRunInput,
  ): Promise<void> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const finalized = await client.query<{
        id: string;
      }>(
        `
          UPDATE provider_runs
          SET
            status = $3,
            external_request_id = $4,
            input_units = $5,
            output_units = $6,
            latency_ms = $7,
            error_classification = $8,
            error_code = $9,
            cost_estimate_minor = $10,
            finished_at = $11
          WHERE id = $1
            AND workspace_id = $2
            AND status = 'STARTED'
          RETURNING id
        `,
        [
          input.id,
          input.workspaceId,
          input.status,
          input.externalRequestId,
          input.inputUnits,
          input.outputUnits,
          input.latencyMs,
          input.errorClassification,
          input.errorCode,
          input.cost.amountMinor,
          input.finishedAt,
        ],
      );

      if (
        finalized.rowCount !== 1 ||
        finalized.rows[0]?.id !== input.id
      ) {
        throw new Error(
          "ProviderRun is missing, belongs to another Workspace, or is already terminal.",
        );
      }

      await client.query(
        `
          INSERT INTO cost_ledger_entries (
            id,
            workspace_id,
            production_run_id,
            provider_run_id,
            cost_type,
            amount_minor,
            currency,
            status,
            quantity,
            unit,
            pricing_version,
            occurred_at
          ) VALUES (
            $1,
            $2,
            NULL,
            $3,
            'LLM',
            $4,
            $5,
            $6,
            $7,
            $8,
            $9,
            $10
          )
        `,
        [
          input.cost.id,
          input.workspaceId,
          input.id,
          input.cost.amountMinor,
          input.cost.currency,
          input.cost.status,
          input.cost.quantity,
          input.cost.unit,
          input.cost.pricingVersion,
          input.finishedAt,
        ],
      );

      await client.query("COMMIT");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async findById(
    providerRunId: string,
  ): Promise<ProductionScriptProviderRunEvidence | null> {
    const result =
      await this.pool.query<ProductionScriptProviderRunRow>(
        `
          SELECT
            id,
            workspace_id,
            provider_type,
            operation,
            status,
            error_classification,
            metadata ->> 'correlationId' AS correlation_id,
            metadata ->> 'inputHash' AS input_hash,
            metadata ->> 'promptVersion' AS prompt_version,
            (SELECT claim.status FROM editorial_generation_claims claim WHERE claim.workspace_id=provider_runs.workspace_id
              AND claim.target->>'correlationId'=provider_runs.metadata->>'correlationId'
              AND claim.target->>'promptVersionId'=provider_runs.metadata->>'promptVersion'
              AND claim.target->>'inputHash'=provider_runs.metadata->>'inputHash' LIMIT 1) AS generation_claim_status
          FROM provider_runs
          WHERE id = $1
        `,
        [providerRunId],
      );
    const row = result.rows[0];
    return row ? productionScriptEvidence(row) : null;
  }

  public async findForGeneration(
    input: FindProductionScriptProviderRunsInput,
  ): Promise<readonly ProductionScriptProviderRunEvidence[]> {
    const result =
      await this.pool.query<ProductionScriptProviderRunRow>(
        `
          SELECT
            id,
            workspace_id,
            provider_type,
            operation,
            status,
            error_classification,
            metadata ->> 'correlationId' AS correlation_id,
            metadata ->> 'inputHash' AS input_hash,
            metadata ->> 'promptVersion' AS prompt_version,
            (SELECT claim.status FROM editorial_generation_claims claim WHERE claim.workspace_id=provider_runs.workspace_id
              AND claim.target->>'correlationId'=provider_runs.metadata->>'correlationId'
              AND claim.target->>'promptVersionId'=provider_runs.metadata->>'promptVersion'
              AND claim.target->>'inputHash'=provider_runs.metadata->>'inputHash' LIMIT 1) AS generation_claim_status
          FROM provider_runs
          WHERE workspace_id = $1
            AND provider_type IN ('LLM','EDITORIAL_IMPORT')
            AND operation = 'script.generate-version'
            AND metadata ->> 'correlationId' = $2
            AND metadata ->> 'promptVersion' = $3
          ORDER BY started_at, id
        `,
        [
          input.workspaceId,
          input.correlationId,
          input.promptVersionId,
        ],
      );

    return Object.freeze(
      result.rows.map(productionScriptEvidence),
    );
  }
}
