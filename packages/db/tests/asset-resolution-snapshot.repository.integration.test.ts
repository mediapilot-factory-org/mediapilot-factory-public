import assert from "node:assert/strict";
import test from "node:test";

import {
  createResolvedAssetsOutputV1,
  rehydrateResolvedAssetsOutputV1,
  type ResolvedAssetsOutputV1,
} from "@mediapilot/application";
import { Client } from "pg";

import {
  PostgresAssetResolutionSnapshotRepository,
  createDatabasePool,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (
  !databaseUrl ||
  process.env.MEDIAPILOT_DB_TESTS !== "1" ||
  process.env.MEDIAPILOT_DB_SEED !== "1" ||
  !new URL(databaseUrl).pathname.slice(1).endsWith("_test")
) {
  throw new Error(
    "Asset resolution snapshot integration tests require disposable seeded PostgreSQL.",
  );
}

const databaseName = `asset_resolution_snapshot_${process.pid}_test`;
const productionRunAId = "8c000000-0000-4000-8000-000000000001";
const workflowRunAId = "8c000000-0000-4000-8000-000000000002";
const correlationAId = "8c000000-0000-4000-8000-000000000003";
const foreignStepRunId = "8c000000-0000-4000-8000-000000000004";
const scopedStepRunId = "8c000000-0000-4000-8000-000000000005";
const concurrentStepRunId = "8c000000-0000-4000-8000-000000000006";
const productionRunBId = "8c000000-0000-4000-8000-000000000009";
const workflowRunBId = "8c000000-0000-4000-8000-000000000010";
const correlationBId = "8c000000-0000-4000-8000-000000000011";
const storyBId = "8c000000-0000-4000-8000-000000000012";

interface RuntimeScope {
  readonly productionRunId: string;
  readonly workflowRunId: string;
}

const runtimeA: RuntimeScope = Object.freeze({
  productionRunId: productionRunAId,
  workflowRunId: workflowRunAId,
});
const runtimeB: RuntimeScope = Object.freeze({
  productionRunId: productionRunBId,
  workflowRunId: workflowRunBId,
});

function databaseUrlFor(name: string): string {
  const url = new URL(databaseUrl!);
  url.pathname = `/${name}`;
  return url.toString();
}

async function withAdmin<T>(
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  const url = new URL(databaseUrl!);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.toString() });
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function dropDatabase(): Promise<void> {
  await withAdmin(async (client) => {
    await client.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [databaseName],
    );
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}

function candidate(
  runtime: RuntimeScope,
  stepRunId: string,
  variant: "A" | "B",
): ResolvedAssetsOutputV1 {
  const isA = variant === "A";
  return createResolvedAssetsOutputV1({
    stepRunId,
    workflowRunId: runtime.workflowRunId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId: runtime.productionRunId,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    scriptVersionId: `s10bis-012-script-${variant.toLowerCase()}`,
    scriptOutputHash: (isA ? "a" : "b").repeat(64),
    evaluatedAt: isA
      ? "2026-08-23T14:00:00.000Z"
      : "2026-08-23T14:00:01.000Z",
    rightsUseContext: {
      platform: "YOUTUBE",
      territory: "EU",
      transformations: [],
      attributionApplied: true,
    },
    selections: [{
      association: {
        kind: "SCRIPT_UNIT",
        scriptUnitId: `unit-${variant.toLowerCase()}`,
        position: 1,
        selectionAuthorityId: "scene-v1-000001",
        usageSlot: "primary",
        visualIntentHash: (isA ? "c" : "d").repeat(64),
      },
      outcome: "TEMPLATE_ONLY",
      reasonCode: "NO_ELIGIBLE_ASSET",
      searchAuthority: null,
      asset: null,
    }],
  });
}

let pool: ReturnType<typeof createDatabasePool>;
let repository: PostgresAssetResolutionSnapshotRepository;

test.before(async () => {
  await dropDatabase();
  await withAdmin((client) =>
    client.query(`CREATE DATABASE "${databaseName}"`));
  const connectionString = databaseUrlFor(databaseName);
  await runMigrations({ connectionString, direction: "up" });
  await seedPilotProfile({ connectionString });
  pool = createDatabasePool({ connectionString, maxConnections: 4 });
  repository = new PostgresAssetResolutionSnapshotRepository(pool);

  await pool.query(
    `
      INSERT INTO stories (
        id, workspace_id, channel_profile_id, topic_candidate_id,
        title, angle, promise, why_now, viewer_value,
        editorial_opportunity_ref, differentiation_statement,
        audience, summary, status, risk_level, facts_version,
        created_at, updated_at, version
      )
      SELECT
        $1, workspace_id, channel_profile_id, NULL,
        title || ' — concurrent runtime', angle, promise, why_now, viewer_value,
        editorial_opportunity_ref, differentiation_statement,
        audience, summary, 'DRAFT', risk_level, facts_version,
        created_at, updated_at, 1
      FROM stories
      WHERE id = $2
    `,
    [storyBId, PILOT_FIXTURES.story.id],
  );
  await pool.query(
    `
      INSERT INTO production_runs (
        id, workspace_id, story_id, channel_profile_id,
        format_type, status, strategy_version_id,
        template_version_id, requested_by
      ) VALUES
        ($1, $3, $4, $5, 'YOUTUBE_LONG', 'RUNNING', $7, $8, $9),
        ($2, $3, $6, $5, 'YOUTUBE_LONG', 'RUNNING', $7, $8, $9)
    `,
    [
      productionRunAId,
      productionRunBId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.story.id,
      PILOT_FIXTURES.channelProfile.id,
      storyBId,
      "8c000000-0000-4000-8000-000000000007",
      "8c000000-0000-4000-8000-000000000008",
      PILOT_FIXTURES.owner.id,
    ],
  );
  await pool.query(
    `
      INSERT INTO workflow_runs (
        id, workspace_id, workflow_definition_id,
        production_run_id, status, current_stage,
        correlation_id, started_at
      ) VALUES
        ($1, $3, $4, $5, 'RUNNING', 'media', $7, now()),
        ($2, $3, $4, $6, 'RUNNING', 'media', $8, now())
    `,
    [
      workflowRunAId,
      workflowRunBId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.workflowDefinition.id,
      productionRunAId,
      productionRunBId,
      correlationAId,
      correlationBId,
    ],
  );
  await pool.query(
    `
      UPDATE production_runs
      SET workflow_run_id = CASE id
        WHEN $1 THEN $2::uuid
        WHEN $3 THEN $4::uuid
      END
      WHERE id IN ($1, $3)
    `,
    [productionRunAId, workflowRunAId, productionRunBId, workflowRunBId],
  );
  await pool.query(
    `
      INSERT INTO step_runs (
        id, workflow_run_id, step_key, status, max_attempts
      ) VALUES
        ($1, $4, 'editorial.ensure_story', 'BLOCKED', 1),
        ($2, $4, 'media.resolve_assets', 'BLOCKED', 1),
        ($3, $5, 'media.resolve_assets', 'BLOCKED', 1)
    `,
    [
      foreignStepRunId,
      scopedStepRunId,
      concurrentStepRunId,
      workflowRunAId,
      workflowRunBId,
    ],
  );
});

test.after(async () => {
  if (pool !== undefined) await pool.end();
  await dropDatabase();
});

test("snapshot authority is scoped only to media.resolve_assets and its first winner is immutable", async () => {
  const foreign = candidate(runtimeA, foreignStepRunId, "A");
  await assert.rejects(
    pool.query(
      `
        UPDATE step_runs
        SET asset_resolution_snapshot = $2,
            asset_resolution_content_hash = $3,
            asset_resolution_evaluated_at = $4
        WHERE id = $1
      `,
      [foreignStepRunId, foreign, foreign.contentHash, foreign.evaluatedAt],
    ),
    /step_runs_asset_resolution_group_valid/,
  );
  assert.equal(
    await repository.findByStepRun({ stepRunId: foreignStepRunId }),
    null,
  );
  await assert.rejects(
    repository.record(foreign),
    /requires an exact media\.resolve_assets StepRun/,
  );

  const first = candidate(runtimeA, scopedStepRunId, "A");
  const divergent = candidate(runtimeA, scopedStepRunId, "B");
  assert.deepEqual(await repository.record(first), first);
  assert.deepEqual(await repository.record(divergent), first);
  await assert.rejects(
    pool.query(
      `
        UPDATE step_runs
        SET asset_resolution_snapshot = $2,
            asset_resolution_content_hash = $3,
            asset_resolution_evaluated_at = $4
        WHERE id = $1
      `,
      [
        scopedStepRunId,
        divergent,
        divergent.contentHash,
        divergent.evaluatedAt,
      ],
    ),
    /StepRun Asset resolution snapshot is immutable/,
  );
  assert.deepEqual(
    await repository.findByStepRun({ stepRunId: scopedStepRunId }),
    first,
  );
});

test("concurrent PostgreSQL records converge on one complete coherent first winner", async () => {
  const left = candidate(runtimeB, concurrentStepRunId, "A");
  const right = candidate(runtimeB, concurrentStepRunId, "B");
  assert.notEqual(left.contentHash, right.contentHash);

  const [leftObserved, rightObserved] = await Promise.all([
    repository.record(left),
    repository.record(right),
  ]);

  assert.deepEqual(leftObserved, rightObserved);
  assert.ok(
    leftObserved.contentHash === left.contentHash ||
      leftObserved.contentHash === right.contentHash,
  );
  const durable = await pool.query<{
    content_hash: string;
    evaluated_at: Date;
    snapshot: unknown;
  }>(
    `
      SELECT
        asset_resolution_content_hash AS content_hash,
        asset_resolution_evaluated_at AS evaluated_at,
        asset_resolution_snapshot AS snapshot
      FROM step_runs
      WHERE id = $1
        AND step_key = 'media.resolve_assets'
        AND asset_resolution_snapshot IS NOT NULL
    `,
    [concurrentStepRunId],
  );
  assert.equal(durable.rowCount, 1);
  const row = durable.rows[0];
  assert.ok(row);
  const snapshot = rehydrateResolvedAssetsOutputV1(row.snapshot);
  assert.equal(row.content_hash, snapshot.contentHash);
  assert.equal(row.evaluated_at.toISOString(), snapshot.evaluatedAt);
  assert.deepEqual(snapshot, leftObserved);
  assert.deepEqual(
    await repository.findByStepRun({ stepRunId: concurrentStepRunId }),
    snapshot,
  );
});
