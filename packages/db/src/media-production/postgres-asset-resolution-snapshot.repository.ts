import {
  rehydrateResolvedAssetsOutputV1,
  type AssetResolutionSnapshotRepository,
  type ResolvedAssetsOutputV1,
} from "@mediapilot/application";
import type { Pool, QueryResultRow } from "pg";

interface AssetResolutionSnapshotRow extends QueryResultRow {
  readonly step_run_id: string;
  readonly content_hash: string;
  readonly snapshot: unknown;
}

function parseRow(row: AssetResolutionSnapshotRow): ResolvedAssetsOutputV1 {
  const snapshot = rehydrateResolvedAssetsOutputV1(row.snapshot);
  if (
    snapshot.stepRunId !== row.step_run_id ||
    snapshot.contentHash !== row.content_hash
  ) {
    throw new Error(
      "Asset resolution snapshot identity diverges from its PostgreSQL envelope.",
    );
  }
  return snapshot;
}

export class PostgresAssetResolutionSnapshotRepository
  implements AssetResolutionSnapshotRepository {
  public constructor(private readonly pool: Pool) {}

  public async findByStepRun(
    input: Readonly<{ stepRunId: string }>,
  ): Promise<ResolvedAssetsOutputV1 | null> {
    if (input.stepRunId.trim() === "") {
      throw new Error("stepRunId must not be blank.");
    }
    const result = await this.pool.query<AssetResolutionSnapshotRow>(
      `
        SELECT step_run_id, content_hash, snapshot
        FROM (
          SELECT
            id AS step_run_id,
            asset_resolution_content_hash AS content_hash,
            asset_resolution_snapshot AS snapshot
          FROM step_runs
          WHERE id = $1
            AND step_key = 'media.resolve_assets'
            AND asset_resolution_snapshot IS NOT NULL
        ) AS durable_snapshot
      `,
      [input.stepRunId],
    );
    return result.rows[0] === undefined ? null : parseRow(result.rows[0]);
  }

  public async record(
    candidate: ResolvedAssetsOutputV1,
  ): Promise<ResolvedAssetsOutputV1> {
    const snapshot = rehydrateResolvedAssetsOutputV1(candidate);
    await this.pool.query(
      `
        UPDATE step_runs
        SET
          asset_resolution_snapshot = $2,
          asset_resolution_content_hash = $3,
          asset_resolution_evaluated_at = $4
        WHERE id = $1
          AND step_key = 'media.resolve_assets'
          AND asset_resolution_snapshot IS NULL
      `,
      [
        snapshot.stepRunId,
        snapshot,
        snapshot.contentHash,
        snapshot.evaluatedAt,
      ],
    );
    const winner = await this.findByStepRun({
      stepRunId: snapshot.stepRunId,
    });
    if (winner === null) {
      throw new Error(
        "Asset resolution snapshot requires an exact media.resolve_assets StepRun and produced no durable winner.",
      );
    }
    return winner;
  }
}
