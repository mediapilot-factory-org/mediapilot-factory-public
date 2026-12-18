import {
  parseApprovedStoryboardV1,
  type FindProductionApprovedScriptInput,
  type ProductionApprovedScriptAuthority,
  type ProductionApprovedScriptAuthorityReader,
  type ProductionScriptUnitAuthority,
} from "@mediapilot/application";
import type {
  Pool,
  QueryResultRow,
} from "pg";

interface ProductionScriptAuthorityRow extends QueryResultRow {
  readonly script_id: string;
  readonly story_id: string;
  readonly story_version: number;
  readonly facts_version: number;
  readonly prompt_version_id: string;
  readonly input_hash: string;
  readonly output_hash: string;
  readonly provider_run_id: string;
  readonly approved_by: string;
  readonly approved_at: Date;
  readonly script_status: string;
  readonly review_output_ref: unknown;
  readonly provider_workspace_id: string;
  readonly provider_operation: string;
  readonly provider_status: string;
  readonly provider_metadata: unknown;
  readonly generation_claim_status: string | null;
  readonly provider_type: string;
  readonly units_json: unknown;
  readonly storyboard_json?: string | null;
  readonly storyboard_hash?: string | null;
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} is invalid.`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  field: string,
): void {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  if (
    actual.length !== sorted.length ||
    actual.some((key, index) => key !== sorted[index])
  ) {
    throw new Error(`${field} is not exact durable evidence.`);
  }
}

function units(value: unknown): readonly ProductionScriptUnitAuthority[] {
  if (!Array.isArray(value) || value.length < 1) {
    throw new Error("Approved Script units are unavailable.");
  }
  return Object.freeze(value.map((candidate, index) => {
    const unit = record(candidate, `Script unit ${index}`);
    exactKeys(
      unit,
      ["id", "position", "visualIntent", "factIds", ...(Object.hasOwn(unit, "text") ? ["text"] : [])],
      `Script unit ${index}`,
    );
    if (
      typeof unit.id !== "string" ||
      unit.id.trim() === "" ||
      unit.position !== index + 1 ||
      typeof unit.visualIntent !== "string" ||
      unit.visualIntent.trim() === "" ||
      (Object.hasOwn(unit, "text") && typeof unit.text !== "string") ||
      !Array.isArray(unit.factIds) ||
      !unit.factIds.every((item) => typeof item === "string")
    ) {
      throw new Error("Approved Script unit evidence is invalid.");
    }
    return Object.freeze({
      id: unit.id,
      position: unit.position as number,
      visualIntent: unit.visualIntent,
      ...(typeof unit.text === "string" ? { text: unit.text } : {}),
      factIds: Object.freeze([...unit.factIds] as string[]),
    });
  }));
}

export class PostgresProductionApprovedScriptAuthorityReader
  implements ProductionApprovedScriptAuthorityReader {
  public constructor(private readonly pool: Pick<Pool, "query">) {}

  public async findForWorkflow(
    input: FindProductionApprovedScriptInput,
  ): Promise<ProductionApprovedScriptAuthority | null> {
    const result = await this.pool.query<ProductionScriptAuthorityRow>(
      `
        SELECT
          script.id AS script_id,
          script.story_id,
          script.story_version,
          script.facts_version,
          script.prompt_version_id,
          script.input_hash,
          script.output_hash,
          script.provider_run_id,
          script.approved_by,
          script.approved_at,
          script.status AS script_status,
          review.output_ref AS review_output_ref,
          provider.workspace_id AS provider_workspace_id,
          provider.operation AS provider_operation,
          provider.status AS provider_status,
          provider.metadata AS provider_metadata,
          provider.provider_type,
          claim.status AS generation_claim_status,
          start_authority.evidence #>> '{command,storyboardJson}' AS storyboard_json,
          start_authority.evidence #>> '{command,storyboardHash}' AS storyboard_hash,
          COALESCE(
            jsonb_agg(
              jsonb_build_object(
                'id', unit.id::text,
                'position', unit.position,
                'visualIntent', unit.visual_intent,
                'text', unit.text,
                'factIds', unit.fact_ids
              ) ORDER BY unit.position
            ) FILTER (WHERE unit.id IS NOT NULL),
            '[]'::jsonb
          ) AS units_json
        FROM workflow_runs AS workflow
        INNER JOIN production_runs AS production
          ON production.id = workflow.production_run_id
          AND production.workflow_run_id = workflow.id
          AND production.workspace_id = workflow.workspace_id
        LEFT JOIN production_start_authorizations AS start_authority
          ON start_authority.kickoff_receipt_id = production.kickoff_receipt_id
        INNER JOIN step_runs AS review
          ON review.workflow_run_id = workflow.id
          AND review.step_key = 'review.script'
          AND review.status = 'SUCCEEDED'
        INNER JOIN script_versions AS script
          ON script.id::text = review.output_ref ->> 'scriptVersionId'
          AND script.story_id = production.story_id
        INNER JOIN stories AS story
          ON story.id = script.story_id
          AND story.workspace_id = production.workspace_id
        INNER JOIN provider_runs AS provider
          ON provider.id = script.provider_run_id
          AND provider.workspace_id = production.workspace_id
        LEFT JOIN editorial_generation_claims claim ON claim.workspace_id=production.workspace_id
          AND claim.target->>'correlationId'=workflow.correlation_id::text
          AND claim.target->>'inputHash'=script.input_hash
          AND claim.target->>'promptVersionId'=script.prompt_version_id::text
        LEFT JOIN script_units AS unit
          ON unit.script_version_id = script.id
        WHERE workflow.id = $1
          AND production.story_id = $2
          AND workflow.correlation_id = $3
        GROUP BY
          script.id,
          review.output_ref,
          provider.workspace_id,
          provider.operation,
          provider.status,
          provider.metadata, provider.provider_type, claim.status,
          start_authority.kickoff_receipt_id
      `,
      [input.workflowRunId, input.storyId, input.correlationId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1) {
      throw new Error("Approved Script authority is ambiguous.");
    }
    const row = result.rows[0]!;
    const output = record(row.review_output_ref, "review.script output_ref");
    exactKeys(output, [
      "schemaVersion",
      "scriptVersionId",
      "storyId",
      "storyVersion",
      "factsVersion",
      "promptVersionId",
      "inputHash",
      "outputHash",
      "approvedBy",
      "approvedAt",
      "status",
    ], "review.script output_ref");
    const providerMetadata = record(
      row.provider_metadata,
      "Script ProviderRun metadata",
    );
    if (
      output.schemaVersion !== "approved-script-version-ref.v1" ||
      output.scriptVersionId !== row.script_id ||
      output.storyId !== row.story_id ||
      output.storyVersion !== row.story_version ||
      output.factsVersion !== row.facts_version ||
      output.promptVersionId !== row.prompt_version_id ||
      output.inputHash !== row.input_hash ||
      output.outputHash !== row.output_hash ||
      output.approvedBy !== row.approved_by ||
      output.approvedAt !== row.approved_at.toISOString() ||
      output.status !== "APPROVED" ||
      row.script_status !== "APPROVED" ||
      row.provider_workspace_id === "" ||
      row.provider_operation !== "script.generate-version" ||
      row.provider_status !== "SUCCEEDED" ||
      (row.generation_claim_status != null && row.generation_claim_status !== "COMPLETE") ||
      (row.provider_type === "EDITORIAL_IMPORT" && row.generation_claim_status !== "COMPLETE") ||
      providerMetadata.correlationId !== input.correlationId ||
      providerMetadata.promptVersion !== row.prompt_version_id ||
      providerMetadata.inputHash !== row.input_hash ||
      typeof row.provider_run_id !== "string" ||
      typeof row.approved_by !== "string" ||
      !Number.isFinite(row.approved_at.getTime())
    ) {
      throw new Error("Approved Script authority evidence diverges.");
    }
    return Object.freeze({
      id: row.script_id,
      storyId: row.story_id,
      storyVersion: row.story_version,
      factsVersion: row.facts_version,
      outputHash: row.output_hash,
      providerRunId: row.provider_run_id,
      approvedBy: row.approved_by,
      approvedAt: new Date(row.approved_at.getTime()),
      units: units(row.units_json),
      ...(row.storyboard_json == null ? {} : {
        storyboard: parseApprovedStoryboardV1(row.storyboard_json, row.storyboard_hash ?? ""),
      }),
    });
  }
}
