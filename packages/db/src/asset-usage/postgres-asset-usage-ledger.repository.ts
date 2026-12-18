import {
  AssetUsageLedgerReconciliationError,
  type AssetUsageLedgerCursor,
  type AssetUsageLedgerPage,
  type AssetUsageLedgerQuery,
  type AssetUsageLedgerRecordResult,
  type AssetUsageLedgerRepository,
} from "@mediapilot/application";
import {
  createAssetUsageLedgerEntryV1,
  type AssetUsageKind,
  type AssetUsageLedgerEntryV1,
  type RightsDecisionV1,
} from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface AssetUsageLedgerRow extends QueryResultRow {
  workspace_id: string;
  usage_identity: string;
  content_hash: string;
  schema_version: "asset-usage-ledger-entry.v1";
  channel_profile_id: string;
  usage_kind: AssetUsageKind;
  asset_id: string;
  asset_version_id: string;
  asset_sha256: string;
  derivative_id: string | null;
  derivative_identity: string | null;
  derivative_content_hash: string | null;
  story_id: string | null;
  scene_id: string | null;
  usage_slot: string;
  render_plan_id: string | null;
  render_plan_version: string | null;
  render_plan_hash: string | null;
  production_run_id: string | null;
  publication_id: string | null;
  publication_version: string | null;
  publication_hash: string | null;
  rights_decision_snapshot: RightsDecisionV1;
  occurred_at: Date;
}

function reconciliation(message: string, cause?: unknown): never {
  throw new AssetUsageLedgerReconciliationError(message, cause);
}

async function rollback(client: PoolClient | undefined): Promise<void> {
  if (client === undefined) return;
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original reconciliation failure.
  }
}

function normalize(entry: AssetUsageLedgerEntryV1): AssetUsageLedgerEntryV1 {
  const normalized = createAssetUsageLedgerEntryV1(entry);
  if (
    normalized.usageIdentity !== entry.usageIdentity ||
    normalized.contentHash !== entry.contentHash
  ) {
    return reconciliation("Asset Usage Ledger entry identity or content hash is invalid.");
  }
  return normalized;
}

function mapRow(row: AssetUsageLedgerRow): AssetUsageLedgerEntryV1 {
  const entry = createAssetUsageLedgerEntryV1({
    workspaceId: row.workspace_id,
    channelProfileId: row.channel_profile_id,
    usageKind: row.usage_kind,
    assetId: row.asset_id,
    assetVersionId: row.asset_version_id,
    assetSha256: row.asset_sha256,
    derivative: row.derivative_id === null
      ? null
      : {
          derivativeId: row.derivative_id,
          derivativeIdentity: row.derivative_identity!,
          derivativeContentHash: row.derivative_content_hash!,
        },
    context: {
      storyId: row.story_id,
      sceneId: row.scene_id,
      usageSlot: row.usage_slot,
      renderPlanId: row.render_plan_id,
      renderPlanVersion: row.render_plan_version,
      renderPlanHash: row.render_plan_hash,
      productionRunId: row.production_run_id,
      publicationId: row.publication_id,
      publicationVersion: row.publication_version,
      publicationHash: row.publication_hash,
    },
    rightsDecision: row.rights_decision_snapshot,
    occurredAt: row.occurred_at.toISOString(),
  });
  if (entry.usageIdentity !== row.usage_identity || entry.contentHash !== row.content_hash) {
    return reconciliation("Persisted Asset Usage Ledger evidence failed immutable verification.");
  }
  return entry;
}

export class PostgresAssetUsageLedgerRepository
  implements AssetUsageLedgerRepository {
  public constructor(private readonly pool: Pool) {}

  public async record(
    candidate: AssetUsageLedgerEntryV1,
  ): Promise<AssetUsageLedgerRecordResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const result = await this.recordWithClient(client, candidate);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await rollback(client);
      if (error instanceof AssetUsageLedgerReconciliationError) throw error;
      return reconciliation("PostgreSQL rejected Asset Usage Ledger evidence.", error);
    } finally {
      client?.release();
    }
  }

  /** Participates in an outer transaction; the caller owns BEGIN/COMMIT/ROLLBACK. */
  public async recordWithClient(
    client: PoolClient,
    candidate: AssetUsageLedgerEntryV1,
  ): Promise<AssetUsageLedgerRecordResult> {
    const entry = normalize(candidate);
    try {
      const inserted = await client.query<{ usage_identity: string }>(
        `
          INSERT INTO asset_usage_ledger_entries (
            workspace_id, usage_identity, content_hash, schema_version,
            channel_profile_id, usage_kind, asset_id, asset_version_id,
            asset_sha256, derivative_id, derivative_identity,
            derivative_content_hash, story_id, scene_id, usage_slot,
            render_plan_id, render_plan_version, render_plan_hash,
            production_run_id, publication_id, publication_version,
            publication_hash, rights_decision_schema_version,
            rights_decision_id, rights_decision_hash, rights_policy_id,
            rights_policy_version, rights_policy_hash,
            rights_decision_snapshot, occurred_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
            $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
            $21, $22, $23, $24, $25, $26, $27, $28, $29::jsonb, $30
          )
          ON CONFLICT (workspace_id, usage_identity) DO NOTHING
          RETURNING usage_identity
        `,
        [
          entry.workspaceId,
          entry.usageIdentity,
          entry.contentHash,
          entry.schemaVersion,
          entry.channelProfileId,
          entry.usageKind,
          entry.assetId,
          entry.assetVersionId,
          entry.assetSha256,
          entry.derivative?.derivativeId ?? null,
          entry.derivative?.derivativeIdentity ?? null,
          entry.derivative?.derivativeContentHash ?? null,
          entry.context.storyId,
          entry.context.sceneId,
          entry.context.usageSlot,
          entry.context.renderPlanId,
          entry.context.renderPlanVersion,
          entry.context.renderPlanHash,
          entry.context.productionRunId,
          entry.context.publicationId,
          entry.context.publicationVersion,
          entry.context.publicationHash,
          entry.rightsDecision.schemaVersion,
          entry.rightsDecision.decisionId,
          entry.rightsDecision.decisionHash,
          entry.rightsDecision.policyId,
          entry.rightsDecision.policyVersion,
          entry.rightsDecision.policyHash,
          JSON.stringify(entry.rightsDecision),
          entry.occurredAt,
        ],
      );
      let outcome: "RECORDED" | "REPLAYED" = "RECORDED";
      if (inserted.rowCount === 0) {
        const persisted = await client.query<{ content_hash: string }>(
          `
            SELECT content_hash
            FROM asset_usage_ledger_entries
            WHERE workspace_id = $1 AND usage_identity = $2
          `,
          [entry.workspaceId, entry.usageIdentity],
        );
        const existing = persisted.rows[0];
        if (existing === undefined || existing.content_hash !== entry.contentHash) {
          return reconciliation("Asset Usage Ledger idempotency identity conflicts with different immutable content.");
        }
        outcome = "REPLAYED";
      }
      return Object.freeze({ outcome, entry });
    } catch (error) {
      if (error instanceof AssetUsageLedgerReconciliationError) throw error;
      return reconciliation("PostgreSQL rejected Asset Usage Ledger evidence.", error);
    }
  }

  public async list(input: AssetUsageLedgerQuery): Promise<AssetUsageLedgerPage> {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      return reconciliation("Asset Usage Ledger query limit must be between 1 and 100.");
    }
    const filters: string[] = [
      "workspace_id = $1",
      "channel_profile_id = $2",
    ];
    const values: unknown[] = [input.workspaceId, input.channelProfileId];
    const add = (column: string, value: string | undefined): void => {
      if (value === undefined) return;
      values.push(value);
      filters.push(`${column} = $${values.length}`);
    };
    add("asset_id", input.assetId);
    add("asset_version_id", input.assetVersionId);
    add("derivative_id", input.derivativeId);
    add("story_id", input.storyId);
    add("scene_id", input.sceneId);
    add("render_plan_id", input.renderPlanId);
    add("rights_decision_id", input.rightsDecisionId);
    add("production_run_id", input.productionRunId);
    add("publication_id", input.publicationId);
    if (input.cursor !== undefined) {
      values.push(input.cursor.occurredAt, input.cursor.usageIdentity);
      filters.push(`(occurred_at, usage_identity) < ($${values.length - 1}::timestamptz, $${values.length})`);
    }
    values.push(input.limit + 1);
    const result = await this.pool.query<AssetUsageLedgerRow>(
      `
        SELECT *
        FROM asset_usage_ledger_entries
        WHERE ${filters.join(" AND ")}
        ORDER BY occurred_at DESC, usage_identity DESC
        LIMIT $${values.length}
      `,
      values,
    );
    const rows = result.rows.slice(0, input.limit);
    const items = Object.freeze(rows.map(mapRow));
    const last = rows.at(-1);
    const nextCursor: AssetUsageLedgerCursor | null =
      result.rows.length > input.limit && last !== undefined
        ? Object.freeze({
            occurredAt: last.occurred_at.toISOString(),
            usageIdentity: last.usage_identity,
          })
        : null;
    return Object.freeze({ items, nextCursor });
  }
}
