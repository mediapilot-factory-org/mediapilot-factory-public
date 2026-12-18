import type {
  EditorialRuntimeAuthority,
  EditorialRuntimeAuthorityReader,
  FindEditorialRuntimeAuthorityInput,
} from "@mediapilot/application";
import type {
  Pool,
  QueryResultRow,
} from "pg";

interface EditorialRuntimeAuthorityRow extends QueryResultRow {
  readonly workflow_run_id: string;
  readonly production_run_id: string;
  readonly workspace_id: string;
  readonly story_id: string;
  readonly correlation_id: string;
  readonly strategy_version_id: string;
  readonly template_version_id: string;
  readonly previous_kickoff_receipt_id: string | null;
  readonly previous_editorial_dossier_content_hash: string | null;
}

export class PostgresEditorialRuntimeAuthorityReader
  implements EditorialRuntimeAuthorityReader {
  public constructor(private readonly pool: Pool) {}

  public async findForStep(
    input: FindEditorialRuntimeAuthorityInput,
  ): Promise<EditorialRuntimeAuthority | null> {
    const result = await this.pool.query<EditorialRuntimeAuthorityRow>(
      `
        SELECT
          workflow.id AS workflow_run_id,
          production.id AS production_run_id,
          production.workspace_id,
          production.story_id,
          workflow.correlation_id,
          production.strategy_version_id,
          production.template_version_id,
          receipt.previous_kickoff_receipt_id,
          start.evidence#>>'{command,previousEditorialDossierContentHash}' AS previous_editorial_dossier_content_hash
        FROM workflow_runs AS workflow
        INNER JOIN production_runs AS production
          ON production.id = workflow.production_run_id
          AND production.workflow_run_id = workflow.id
          AND production.workspace_id = workflow.workspace_id
        INNER JOIN step_runs AS step
          ON step.workflow_run_id = workflow.id
          AND step.id = $2
        LEFT JOIN story_approved_kickoff_receipts AS receipt
          ON receipt.id = production.kickoff_receipt_id
        LEFT JOIN production_start_authorizations AS start ON start.kickoff_receipt_id=receipt.id
        WHERE workflow.id = $1
      `,
      [input.workflowRunId, input.stepRunId],
    );
    const row = result.rows[0];

    return row
      ? Object.freeze({
          workflowRunId: row.workflow_run_id,
          productionRunId: row.production_run_id,
          workspaceId: row.workspace_id,
          storyId: row.story_id,
          correlationId: row.correlation_id,
          strategyVersionId: row.strategy_version_id,
          templateVersionId: row.template_version_id,
          ...(row.previous_kickoff_receipt_id == null ? {} : {previousKickoffReceiptId:row.previous_kickoff_receipt_id}),
          ...(row.previous_editorial_dossier_content_hash == null ? {} : {previousEditorialDossierContentHash:row.previous_editorial_dossier_content_hash}),
        })
      : null;
  }
}
