import assert from "node:assert/strict";
import test from "node:test";

import { Client } from "pg";

import { RenderVideoArtifactReconciliationError, type ReadyRenderVideoArtifact } from "@mediapilot/application";

import { createDatabasePool, PostgresRenderVideoArtifactRepository } from "../../src/index.js";
import { runMigrations } from "../../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" || process.env.MEDIAPILOT_DB_SEED !== "1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("Render Video artifact integration tests require disposable seeded PostgreSQL.");
}

const databaseName = `render_video_artifact_${process.pid}_test`;
const productionRunId = "8d000000-0000-4000-8000-000000000001";

function urlFor(name: string): string {
  const url = new URL(databaseUrl!);
  url.pathname = `/${name}`;
  return url.toString();
}

async function admin<T>(operation: (client: Client) => Promise<T>): Promise<T> {
  const url = new URL(databaseUrl!);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.toString() });
  try { await client.connect(); return await operation(client); } finally { await client.end(); }
}

async function dropDatabase(): Promise<void> {
  await admin(async (client) => {
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [databaseName]);
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}

async function createDatabase(): Promise<string> {
  await dropDatabase();
  await admin((client) => client.query(`CREATE DATABASE "${databaseName}"`));
  return urlFor(databaseName);
}

function artifact(): ReadyRenderVideoArtifact {
  return Object.freeze({
    artifactId: "8d000000-0000-8000-8000-000000000002",
    generationKey: `render-video.v1:${"1".repeat(64)}`,
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId: "8d000000-0000-4000-8000-000000000003",
    stepRunId: "8d000000-0000-4000-8000-000000000004",
    scriptVersionId: "8d000000-0000-4000-8000-000000000005",
    voiceConfigVersion: "voice-v1",
    renderPlanId: "render-plan-v1:database-integration",
    frozenRenderPlanContentHash: "2".repeat(64),
    freezeIdentity: "3".repeat(64),
    freezeContentHash: "4".repeat(64),
    validationReportContentHash: "5".repeat(64),
    runtimeReportHash: "6".repeat(64),
    objectKey: "workspaces/v1/render-video-artifact/master.mp4",
    sizeBytes: 4_096,
    sha256: "7".repeat(64),
    durationMs: 3_000,
    manifestObjectKey: "workspaces/v1/render-video-artifact/final-media-manifest.json",
    finalMediaIdentity: `final-media.v1:${"a".repeat(64)}`,
    finalMediaManifestContentHash: "b".repeat(64),
    videoMasterIdentity: `video-master.v1:${"8".repeat(64)}`,
    videoMasterManifestContentHash: "9".repeat(64),
    videoMasterObjectKey: "workspaces/v1/render-video-artifact/silent-master.mp4",
    videoMasterManifestObjectKey: "workspaces/v1/render-video-artifact/silent-master-manifest.json",
    videoMasterSha256: "c".repeat(64),
    videoMasterSizeBytes: 3_000,
    subtitleBurnIdentity: `subtitle-burn.v1:${"d".repeat(64)}`,
    subtitleBurnManifestContentHash: "e".repeat(64),
    subtitleBurnObjectKey: "workspaces/v1/render-video-artifact/subtitle.mp4",
    subtitleBurnManifestObjectKey: "workspaces/v1/render-video-artifact/subtitle-manifest.json",
    subtitleBurnSha256: "f".repeat(64),
    subtitleBurnSizeBytes: 3_100,
    audioMixIdentity: `audio-mix.v1:${"1".repeat(64)}`,
    audioMixManifestContentHash: "2".repeat(64),
    audioMixObjectKey: "workspaces/v1/render-video-artifact/mix.wav",
    audioMixManifestObjectKey: "workspaces/v1/render-video-artifact/mix-manifest.json",
    audioMixSha256: "3".repeat(64),
    audioMixSizeBytes: 3_200,
    audioMixQualityAssessmentHash: "4".repeat(64),
    audioMixQualityDecision: "PASS",
    audioMixEntirelySilent: false,
    storageArtifactId: "final-media-video-v1",
    createdAt: "2099-08-23T10:00:00.000Z",
    readyAt: "2099-08-23T10:00:00.000Z",
  });
}

test("PostgreSQL persists one immutable READY render artifact and deterministically replays it", async () => {
  const connectionString = await createDatabase();
  const pool = createDatabasePool({ connectionString, maxConnections: 4 });
  const repository = new PostgresRenderVideoArtifactRepository(pool);
  try {
    await runMigrations({ connectionString, direction: "up" });
    await seedPilotProfile({ connectionString });
    await pool.query(
      `INSERT INTO production_runs (
         id, workspace_id, channel_profile_id, story_id, format_type, status,
         strategy_version_id, template_version_id, requested_by, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING', $5, $6, $7, $8, $8)`,
      [productionRunId, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.channelProfile.id, PILOT_FIXTURES.story.id, "8d000000-0000-4000-8000-000000000006", "8d000000-0000-4000-8000-000000000007", PILOT_FIXTURES.owner.id, "2099-08-23T09:00:00.000Z"],
    );
    const expected = artifact();
    const [left, right] = await Promise.all([repository.persistReady(expected), repository.persistReady(expected)]);
    assert.deepEqual(new Set([left.outcome, right.outcome]), new Set(["CREATED", "REPLAYED"]));
    assert.deepEqual(await repository.findReady(expected), expected);
    const count = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM artifacts WHERE production_run_id = $1 AND artifact_type = 'VIDEO_MASTER'",
      [productionRunId],
    );
    assert.equal(count.rows[0]?.count, "1");
    const semantics = await pool.query<{
      object_key: string;
      schema_version: string;
      storage_artifact_id: string;
      final_media_identity: string;
      silent_master_object_key: string;
    }>(
      `SELECT object_key, metadata ->> 'schemaVersion' AS schema_version,
          metadata ->> 'storageArtifactId' AS storage_artifact_id,
          metadata ->> 'finalMediaIdentity' AS final_media_identity,
          metadata ->> 'videoMasterObjectKey' AS silent_master_object_key
       FROM artifacts WHERE production_run_id = $1 AND artifact_type = 'VIDEO_MASTER'`,
      [productionRunId],
    );
    assert.deepEqual(semantics.rows, [{
      object_key: expected.objectKey,
      schema_version: "render-video-artifact.v1",
      storage_artifact_id: "final-media-video-v1",
      final_media_identity: expected.finalMediaIdentity,
      silent_master_object_key: expected.videoMasterObjectKey,
    }]);
    assert.notEqual(semantics.rows[0]?.object_key, semantics.rows[0]?.silent_master_object_key);

    await assert.rejects(
      () => repository.persistReady(Object.freeze({ ...expected, sha256: "a".repeat(64) })),
      (error: unknown) => error instanceof RenderVideoArtifactReconciliationError,
    );
  } finally {
    await pool.end();
    await dropDatabase();
  }
});
