import {
  RenderPlanFreezeReconciliationError,
  type RenderPlanFreezePersistResult,
  type RenderPlanFreezeRepository,
} from "@mediapilot/application";
import {
  rehydrateRenderPlanFreezeV1,
  serializeRenderPlanFreezeV1,
  type RenderPlanFreezeV1,
} from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

import { assertDurableVarietyReview } from "../editorial/postgres-editorial-review.repository.js";
import { PostgresAssetUsageLedgerRepository } from "../asset-usage/postgres-asset-usage-ledger.repository.js";

interface RenderPlanFreezeRow extends QueryResultRow {
  workspace_id: string;
  channel_profile_id: string;
  story_id: string;
  render_plan_id: string;
  production_run_id: string;
  render_plan_version_number: number;
  source_render_plan_content_hash: string;
  frozen_render_plan_content_hash: string;
  variety_report_content_hash: string;
  freeze_identity: string;
  freeze_content_hash: string;
  frozen_at: Date;
  snapshot: unknown;
}

function reconciliation(message: string, cause?: unknown): never {
  throw new RenderPlanFreezeReconciliationError(message, cause);
}

async function rollback(client: PoolClient | undefined): Promise<void> {
  if (client === undefined) return;
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original persistence failure.
  }
}

function rehydrate(snapshot: unknown): RenderPlanFreezeV1 {
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return reconciliation("Persisted RenderPlan freeze snapshot is not an object.");
  }
  const value = snapshot as Record<string, unknown>;
  try {
    const freeze = rehydrateRenderPlanFreezeV1(value);
    if (freeze.freezeContentHash !== value.freezeContentHash || freeze.freezeIdentity !== value.freezeIdentity) {
      return reconciliation("Persisted RenderPlan freeze snapshot hashes are invalid.");
    }
    return freeze;
  } catch (error) {
    return reconciliation("Persisted RenderPlan freeze snapshot failed Domain revalidation.", error);
  }
}

function mapRow(row: RenderPlanFreezeRow): RenderPlanFreezeV1 {
  const freeze = rehydrate(row.snapshot);
  if (
    freeze.workspaceId !== row.workspace_id ||
    freeze.channelProfileId !== row.channel_profile_id ||
    freeze.storyId !== row.story_id ||
    freeze.renderPlanId !== row.render_plan_id ||
    freeze.productionRunId !== row.production_run_id ||
    freeze.renderPlanVersionNumber !== row.render_plan_version_number ||
    freeze.sourceRenderPlanContentHash !== row.source_render_plan_content_hash ||
    freeze.frozenRenderPlanContentHash !== row.frozen_render_plan_content_hash ||
    freeze.varietyReportContentHash !== row.variety_report_content_hash ||
    freeze.freezeIdentity !== row.freeze_identity ||
    freeze.freezeContentHash !== row.freeze_content_hash ||
    freeze.frozenAt !== row.frozen_at.toISOString()
  ) return reconciliation("Persisted RenderPlan freeze columns do not match immutable snapshot evidence.");
  return freeze;
}

function sameFreeze(left: RenderPlanFreezeV1, right: RenderPlanFreezeV1): boolean {
  return left.freezeIdentity === right.freezeIdentity && left.freezeContentHash === right.freezeContentHash;
}

export class PostgresRenderPlanFreezeRepository implements RenderPlanFreezeRepository {
  private readonly ledger: PostgresAssetUsageLedgerRepository;

  public constructor(private readonly pool: Pool) {
    this.ledger = new PostgresAssetUsageLedgerRepository(pool);
  }

  public async freeze(candidate: RenderPlanFreezeV1): Promise<RenderPlanFreezePersistResult> {
    const snapshot = rehydrate(candidate);
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const inserted = await client.query<{ render_plan_id: string }>(
        `INSERT INTO render_plan_freeze_snapshots (
          workspace_id, channel_profile_id, story_id, render_plan_id, production_run_id,
          render_plan_version_number, source_render_plan_content_hash,
          frozen_render_plan_content_hash, variety_report_content_hash,
          freeze_identity, freeze_content_hash, frozen_at, snapshot
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb
        ) ON CONFLICT DO NOTHING RETURNING render_plan_id`,
        [
          snapshot.workspaceId, snapshot.channelProfileId, snapshot.storyId,
          snapshot.renderPlanId, snapshot.productionRunId,
          snapshot.renderPlanVersionNumber, snapshot.sourceRenderPlanContentHash,
          snapshot.frozenRenderPlanContentHash, snapshot.varietyReportContentHash,
          snapshot.freezeIdentity, snapshot.freezeContentHash, snapshot.frozenAt,
          JSON.stringify(serializeRenderPlanFreezeV1(snapshot)),
        ],
      );
      let outcome: "FROZEN" | "REPLAYED" = "FROZEN";
      if (inserted.rowCount === 0) {
        const existing = await client.query<RenderPlanFreezeRow>(
          `SELECT workspace_id, channel_profile_id, story_id, render_plan_id,
             production_run_id, render_plan_version_number,
             source_render_plan_content_hash, frozen_render_plan_content_hash,
             variety_report_content_hash, freeze_identity, freeze_content_hash,
             frozen_at, snapshot
           FROM render_plan_freeze_snapshots
           WHERE workspace_id = $1 AND (render_plan_id = $2 OR freeze_identity = $3)
           FOR UPDATE`,
          [snapshot.workspaceId, snapshot.renderPlanId, snapshot.freezeIdentity],
        );
        const persisted = existing.rows[0];
        if (persisted === undefined || !sameFreeze(mapRow(persisted), snapshot)) {
          return reconciliation("RenderPlan freeze idempotency identity conflicts with different immutable content.");
        }
        outcome = "REPLAYED";
      }
      if(outcome==="FROZEN" && snapshot.varietyReview) {
        await assertDurableVarietyReview(client,snapshot.varietyReview);
        const start=(await client.query(`SELECT a.evidence FROM production_runs p JOIN production_start_authorizations a ON a.kickoff_receipt_id=p.kickoff_receipt_id WHERE p.id=$1 AND p.workspace_id=$2`,[snapshot.productionRunId,snapshot.workspaceId])).rows[0];
        if(start && (start.evidence.command.storyboardHash!==snapshot.varietyReview.set.storyboardHash || start.evidence.command.dossierHash!==snapshot.varietyReview.set.dossierHash)) return reconciliation("Pedagogical review diverges from the exact authorized production content.");
      }
      for (const entry of snapshot.expectedUsageLedgerEntries) {
        await this.ledger.recordWithClient(client, entry);
      }
      await client.query("COMMIT");
      return Object.freeze({ outcome, freeze: snapshot });
    } catch (error) {
      await rollback(client);
      if (error instanceof RenderPlanFreezeReconciliationError) throw error;
      return reconciliation("PostgreSQL rejected RenderPlan freeze evidence.", error);
    } finally {
      client?.release();
    }
  }

  public async findByRenderPlan(input: Readonly<{ workspaceId: string; renderPlanId: string }>): Promise<RenderPlanFreezeV1 | null> {
    try {
      const result = await this.pool.query<RenderPlanFreezeRow>(
        `SELECT workspace_id, channel_profile_id, story_id, render_plan_id,
           production_run_id, render_plan_version_number,
           source_render_plan_content_hash, frozen_render_plan_content_hash,
           variety_report_content_hash, freeze_identity, freeze_content_hash,
           frozen_at, snapshot
         FROM render_plan_freeze_snapshots
         WHERE workspace_id = $1 AND render_plan_id = $2`,
        [input.workspaceId, input.renderPlanId],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapRow(row);
    } catch (error) {
      if (error instanceof RenderPlanFreezeReconciliationError) throw error;
      return reconciliation("PostgreSQL could not read RenderPlan freeze evidence.", error);
    }
  }
}
