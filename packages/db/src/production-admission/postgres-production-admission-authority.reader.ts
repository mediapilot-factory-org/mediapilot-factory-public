import { readProductionStartAuthorization } from "../production-bootstrap/postgres-production-start.repository.js";
import type {
  ProductionAdmissionAuthorityQuery,
  ProductionAdmissionAuthorityReader,
  ProductionAdmissionAuthoritySnapshot,
} from "@mediapilot/application";
import {
  rehydrateThumbnailPresentationProfileV1,
} from "@mediapilot/domain";
import type {
  Pool,
  QueryResultRow,
} from "pg";

interface AuthorityRow extends QueryResultRow {
  readonly kickoff_receipt_id: string;
  readonly workspace_id: string;
  readonly channel_profile_id: string;
  readonly strategy_version_id: string;
  readonly template_version_id: string;
  readonly channel_status: string | null;
  readonly current_strategy_version_id: string | null;
  readonly current_template_version_id: string | null;
  readonly strategy_status: string | null;
  readonly template_status: string | null;
  readonly exact_published_workflow_count: number;
  readonly exact_published_script_prompt_count: number;
}

interface ProfileRow extends QueryResultRow {
  readonly workspace_id: string;
  readonly channel_profile_id: string;
  readonly profile_id: string;
  readonly profile_version: string;
  readonly content_hash: string;
  readonly status: string;
  readonly published_at: Date;
  readonly profile_snapshot: unknown;
}

function boundedCount(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 2) {
    throw new Error(`${field} is outside the exact authority bound.`);
  }
  return value as number;
}

export class PostgresProductionAdmissionAuthorityReader
  implements ProductionAdmissionAuthorityReader {
  public constructor(private readonly pool: Pool) {}

  public async load(
    input: ProductionAdmissionAuthorityQuery,
  ): Promise<ProductionAdmissionAuthoritySnapshot | null> {
    const result = await this.pool.query<AuthorityRow>(
      `
        SELECT
          receipt.id AS kickoff_receipt_id,
          receipt.workspace_id,
          receipt.channel_profile_id,
          receipt.strategy_version_id,
          receipt.template_version_id,
          channel.status AS channel_status,
          channel.current_strategy_version_id,
          channel.current_template_version_id,
          strategy.status AS strategy_status,
          template.status AS template_status,
          (
            SELECT count(*)::integer
            FROM workflow_definitions AS workflow
            WHERE workflow.id = $2
              AND workflow.key = $3
              AND workflow.version_number = $4
              AND workflow.status = 'PUBLISHED'
              AND workflow.content_hash = $5
              AND workflow.graph = $6::jsonb
          ) AS exact_published_workflow_count,
          (
            SELECT count(*)::integer
            FROM prompt_versions AS version
            INNER JOIN prompt_definitions AS definition
              ON definition.id = version.prompt_definition_id
            WHERE definition.workspace_id = receipt.workspace_id
              AND definition.key = $7
              AND definition.status = 'ACTIVE'
              AND version.version_number = $8
              AND version.status = 'PUBLISHED'
          ) AS exact_published_script_prompt_count
        FROM story_approved_kickoff_receipts AS receipt
        LEFT JOIN channel_profiles AS channel
          ON channel.id = receipt.channel_profile_id
          AND channel.workspace_id = receipt.workspace_id
        LEFT JOIN strategy_versions AS strategy
          ON strategy.id = receipt.strategy_version_id
          AND strategy.workspace_id = receipt.workspace_id
          AND strategy.channel_profile_id = receipt.channel_profile_id
        LEFT JOIN template_versions AS template
          ON template.id = receipt.template_version_id
          AND template.workspace_id = receipt.workspace_id
          AND template.channel_profile_id = receipt.channel_profile_id
        WHERE receipt.id = $1
      `,
      [
        input.kickoffReceiptId,
        input.workflow.definitionId,
        input.workflow.key,
        input.workflow.version,
        input.workflow.contentHash,
        JSON.stringify(input.workflow.graph),
        input.scriptPrompt.key,
        input.scriptPrompt.version,
      ],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("Production admission kickoff authority is ambiguous.");
    }
    const row = result.rows[0];
    // A stored production reference wins. An unselected production never borrows
    // a newer authorization or a scope-wide current profile.
    const existing = await this.pool.query<{ thumbnail_presentation_profile_hash: string | null }>(
      "SELECT thumbnail_presentation_profile_hash FROM production_runs WHERE kickoff_receipt_id=$1 AND workspace_id=$2 AND channel_profile_id=$3",
      [row.kickoff_receipt_id, row.workspace_id, row.channel_profile_id],
    );
    let selectedHash: string | null = null;
    if (existing.rowCount === 1) selectedHash = existing.rows[0]!.thumbnail_presentation_profile_hash;
    else if (existing.rowCount !== 0) throw new Error("Production profile selection is ambiguous.");
    else {
      const authorization = (await this.pool.query("SELECT * FROM production_start_authorizations WHERE kickoff_receipt_id=$1", [row.kickoff_receipt_id])).rows[0];
      if (authorization) {
        const stored = readProductionStartAuthorization(authorization);
        if (stored.command.workspaceId !== row.workspace_id || stored.command.channelProfileId !== row.channel_profile_id) throw new Error("Production profile selection escapes its scope.");
        selectedHash = stored.command.thumbnailPresentationProfile?.contentHash ?? null;
      }
    }
    const profiles = await this.pool.query<ProfileRow>(
      `
        SELECT workspace_id, channel_profile_id, profile_id,
          profile_version, content_hash, status, published_at,
          profile_snapshot
        FROM thumbnail_presentation_profiles
        WHERE workspace_id = $1
          AND channel_profile_id = $2
          AND status = 'PUBLISHED'
          AND content_hash = $3
        ORDER BY published_at, id
        LIMIT 2
      `,
      [row.workspace_id, row.channel_profile_id, selectedHash],
    );
    const presentationProfiles = profiles.rows.map((profileRow) => {
      const profile = rehydrateThumbnailPresentationProfileV1(
        profileRow.profile_snapshot,
      );
      if (
        profile.workspaceId !== profileRow.workspace_id ||
        profile.channelProfileId !== profileRow.channel_profile_id ||
        profile.profileId !== profileRow.profile_id ||
        profile.profileVersion !== profileRow.profile_version ||
        profile.contentHash !== profileRow.content_hash ||
        profile.status !== profileRow.status ||
        profile.publishedAt !== profileRow.published_at.toISOString()
      ) throw new Error("Production admission presentation profile envelope diverges.");
      return Object.freeze({
        workspaceId: profile.workspaceId,
        channelProfileId: profile.channelProfileId,
        status: profile.status,
        rightsUseContext: profile.rightsUseContext,
      });
    });
    return Object.freeze({
      kickoffReceiptId: row.kickoff_receipt_id,
      workspaceId: row.workspace_id,
      channelProfileId: row.channel_profile_id,
      strategyVersionId: row.strategy_version_id,
      templateVersionId: row.template_version_id,
      channelStatus: row.channel_status ?? "MISSING",
      currentStrategyVersionId: row.current_strategy_version_id,
      currentTemplateVersionId: row.current_template_version_id,
      strategyStatus: row.strategy_status,
      templateStatus: row.template_status,
      exactPublishedWorkflowCount: boundedCount(
        row.exact_published_workflow_count,
        "Workflow count",
      ),
      exactPublishedScriptPromptCount: boundedCount(
        row.exact_published_script_prompt_count,
        "Prompt count",
      ),
      presentationProfiles: Object.freeze(presentationProfiles),
    });
  }
}
