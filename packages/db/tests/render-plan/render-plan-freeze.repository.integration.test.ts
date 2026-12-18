import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "pg";

import { ValidateRenderPlan } from "@mediapilot/application";

import {
  approvedVarietyPolicyV1,
  createAsset,
  createAssetDerivativeV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  evaluateAssetRightsV1,
  evaluateVarietyV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type Asset,
} from "@mediapilot/domain";

import {
  createDatabasePool,
  PostgresAssetUsageLedgerRepository,
  PostgresRenderPlanFreezeRepository,
} from "../../src/index.js";
import { runMigrations } from "../../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" || process.env.MEDIAPILOT_DB_SEED !== "1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("RenderPlan freeze integration tests require disposable seeded PostgreSQL.");
}

const dedicatedDatabaseName = `render_plan_freeze_${process.pid}_test`;

function databaseUrlFor(name: string): string {
  const url = new URL(databaseUrl!);
  url.pathname = `/${name}`;
  return url.toString();
}

async function withAdminClient<T>(operation: (client: Client) => Promise<T>): Promise<T> {
  const url = new URL(databaseUrl!);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.toString() });
  try { await client.connect(); return await operation(client); } finally { await client.end(); }
}

async function dropDedicatedDatabase(): Promise<void> {
  await withAdminClient(async (client) => {
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [dedicatedDatabaseName]);
    await client.query(`DROP DATABASE IF EXISTS "${dedicatedDatabaseName}"`);
  });
}

async function createDedicatedDatabase(): Promise<string> {
  await dropDedicatedDatabase();
  await withAdminClient((client) => client.query(`CREATE DATABASE "${dedicatedDatabaseName}"`));
  return databaseUrlFor(dedicatedDatabaseName);
}
const workspaceId = PILOT_FIXTURES.workspace.id;
const foreignWorkspaceId = "82000000-0000-4000-8000-000000000099";
const channelProfileId = PILOT_FIXTURES.channelProfile.id;
const storyId = PILOT_FIXTURES.story.id;
const productionRunId = "81000000-0000-4000-8000-000000000004";
const frozenAt = "2099-08-04T10:00:02.000Z";

function databaseAsset(id: string, sha256: string, width: number, height: number): Asset {
  return createAsset({
    id, workspaceId, assetType: "IMAGE", title: `Freeze DB ${id}`,
    metadata: { objectKey: `workspaces/${workspaceId}/assets/${id}`, mimeType: "image/png", sizeBytes: 1024, sha256, dimensions: { width, height }, durationMs: null },
    provenance: { source: { status: "KNOWN", value: "Licensed" }, sourceUrl: { status: "KNOWN", value: "https://assets.example.test/freeze" }, sourceIdentifier: { status: "KNOWN", value: id }, occurredAt: { status: "KNOWN", value: new Date("2099-08-01T00:00:00.000Z") }, author: { status: "KNOWN", value: "Author" } },
    createdAt: new Date("2099-08-01T00:00:00.000Z"),
  });
}

function decision(asset: Asset, assetVersionId: string, decisionId: string, transformations: readonly string[] = []) {
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1", profileId: `${decisionId}-profile`, profileVersion: "1.0.0", workspaceId, scope: "WORKSPACE", channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: "ALLOW", requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source"], restrictions: [], validatedBy: "owner", validatedAt: "2099-08-01T00:00:00.000Z", validFrom: "2099-08-01T00:00:00.000Z", validUntil: null,
  });
  const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: `${decisionId}-policy`, policyVersion: "1.0.0", workspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: "owner", publishedAt: "2099-08-01T00:00:00.000Z" });
  return evaluateAssetRightsV1({
    decisionId, assetVersionId, asset, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null,
    evidence: [{ evidenceId: `${decisionId}-evidence`, assetVersionId, evidenceKind: "LICENSE_MANIFEST", contentHash: "b".repeat(64), evidenceObjectKey: `workspaces/${workspaceId}/rights/${decisionId}`, status: "VERIFIED", verifiedAt: "2099-08-01T00:00:00.000Z", validFrom: "2099-08-01T00:00:00.000Z", validUntil: null }],
    humanDecision: null, parentDecisions: [], context: { workspaceId, channelProfileId, usePurpose: "RENDER_PLAN_FREEZE", useContext: { platform: "YOUTUBE", territory: "EU", transformations, attributionApplied: true }, evaluatedAt: frozenAt },
  });
}

function snapshot(freezeAt = frozenAt, reverseEvidence = false) {
  const original = databaseAsset("freeze-db-original", "a".repeat(64), 1920, 1080);
  const derivativeAsset = databaseAsset("freeze-db-derivative", "8".repeat(64), 1280, 720);
  const originalDecision = decision(original, "freeze-db-original-version", "freeze-db-original-rights", ["RESIZE"]);
  const derivative = createAssetDerivativeV1({ derivativeId: "freeze-db-derivative-proof", parentAssetVersionId: "freeze-db-original-version", parentAsset: original, derivativeAsset, transformation: { kind: "RESIZE", width: 1280, height: 720 }, parentRightsDecision: originalDecision, createdAt: frozenAt });
  const derivativeDecision = decision(derivativeAsset, "freeze-db-derivative-version", "freeze-db-derivative-rights");
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "freeze-db-plan", workspaceId, channelProfileId, productionRunId, versionNumber: 1, status: "VALIDATED", scriptVersionId: "freeze-db-script", scriptContentHash: "c".repeat(64),
    audioMaster: { generationId: "freeze-db-generation", artifactId: "freeze-db-artifact", artifactSha256: "d".repeat(64), durationMs: 1_000 },
    narrativeTiming: { timingId: "freeze-db-timing", timingHash: "e".repeat(64), scriptVersionId: "freeze-db-script", generationId: "freeze-db-generation", artifactId: "freeze-db-artifact", durationMs: 1_000, units: [{ scriptUnitId: "freeze-db-unit", position: 1, startMs: 0, endMs: 1_000 }] },
    templateVersion: { templateVersionId: "freeze-db-template", templateVersion: "1.0.0", contentHash: "f".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [{ sceneId: "freeze-db-scene", position: 1, startMs: 0, endMs: 1_000, durationMs: 1_000, narrativeUnitIds: ["freeze-db-unit"], layoutId: null, assets: [
      { usageSlot: "primary", assetVersionId: "freeze-db-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash },
      { usageSlot: "background", assetVersionId: "freeze-db-original-version", assetSha256: original.metadata.sha256, rightsDecisionId: originalDecision.decisionId, rightsDecisionHash: originalDecision.decisionHash },
    ] }],
    createdAt: "2099-08-04T10:00:00.000Z", validatedAt: "2099-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = [{ sceneId: "freeze-db-scene", outcome: "ASSET" as const, reasonCode: null, asset: { assetId: derivativeAsset.id, assetVersionId: "freeze-db-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash, derivativeParent: { parentAssetId: original.id, parentAssetVersionId: "freeze-db-original-version", parentAssetSha256: original.metadata.sha256 } } }];
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  const assets = [
    { sceneId: "freeze-db-scene", usageSlot: "background", assetId: original.id, assetVersionId: "freeze-db-original-version", assetSha256: original.metadata.sha256, rightsDecision: originalDecision, derivative: null },
    { sceneId: "freeze-db-scene", usageSlot: "primary", assetId: derivativeAsset.id, assetVersionId: "freeze-db-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecision: derivativeDecision, derivative },
  ];
  return createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], storyId, frozenAt: freezeAt, assets: reverseEvidence ? [...assets].reverse() : assets });
}

function templateOnlySnapshot() {
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "freeze-db-template-plan", workspaceId, channelProfileId, productionRunId, versionNumber: 1, status: "VALIDATED",
    scriptVersionId: "freeze-db-template-script", scriptContentHash: "1".repeat(64),
    audioMaster: { generationId: "freeze-db-template-generation", artifactId: "freeze-db-template-artifact", artifactSha256: "2".repeat(64), durationMs: 1_000 },
    narrativeTiming: { timingId: "freeze-db-template-timing", timingHash: "3".repeat(64), scriptVersionId: "freeze-db-template-script", generationId: "freeze-db-template-generation", artifactId: "freeze-db-template-artifact", durationMs: 1_000, units: [{ scriptUnitId: "freeze-db-template-unit", position: 1, startMs: 0, endMs: 1_000 }] },
    templateVersion: { templateVersionId: "freeze-db-template-only", templateVersion: "1.0.0", contentHash: "4".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [{ sceneId: "freeze-db-template-scene", position: 1, startMs: 0, endMs: 1_000, durationMs: 1_000, narrativeUnitIds: ["freeze-db-template-unit"], layoutId: null, assets: [] }],
    createdAt: "2099-08-04T10:00:00.000Z", validatedAt: "2099-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = [{ sceneId: "freeze-db-template-scene", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }];
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  return createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], storyId, frozenAt, assets: [] });
}

async function seedRun(pool: ReturnType<typeof createDatabasePool>, connectionString: string): Promise<void> {
  await seedPilotProfile({ connectionString });
  await pool.query(
    `INSERT INTO production_runs (
      id, workspace_id, channel_profile_id, story_id, format_type, status,
      strategy_version_id, template_version_id, requested_by, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'COMPLETED', $5, $6, $7, $8, $8)`,
    [productionRunId, workspaceId, channelProfileId, storyId,
      "81000000-0000-4000-8000-000000000005", "81000000-0000-4000-8000-000000000006",
      PILOT_FIXTURES.owner.id, frozenAt],
  );
}

test("persists and replays TEMPLATE_ONLY with one snapshot and zero Ledger rows", async () => {
  const dedicatedUrl = await createDedicatedDatabase();
  const pool = createDatabasePool({ connectionString: dedicatedUrl, maxConnections: 2 });
  const repository = new PostgresRenderPlanFreezeRepository(pool);
  try {
    await runMigrations({ connectionString: dedicatedUrl, direction: "up" });
    await seedRun(pool, dedicatedUrl);
    const expected = templateOnlySnapshot();
    assert.equal((await repository.freeze(expected)).outcome, "FROZEN");
    assert.equal((await repository.freeze(expected)).outcome, "REPLAYED");
    assert.deepEqual(await repository.findByRenderPlan({ workspaceId, renderPlanId: expected.renderPlanId }), expected);
    const durable = await pool.query<{ snapshots: string; ledgers: string }>(`
      SELECT
        (SELECT count(*) FROM render_plan_freeze_snapshots WHERE workspace_id = $1 AND render_plan_id = $2)::text AS snapshots,
        (SELECT count(*) FROM asset_usage_ledger_entries WHERE workspace_id = $1 AND render_plan_id = $2)::text AS ledgers
    `, [workspaceId, expected.renderPlanId]);
    assert.deepEqual(durable.rows[0], { snapshots: "1", ledgers: "0" });
  } finally {
    await pool.end();
    await dropDedicatedDatabase();
  }
});

test("serializes parallel multi-slot freezes into one immutable snapshot and two Ledger entries", async () => {
  const dedicatedUrl = await createDedicatedDatabase();
  const pool = createDatabasePool({ connectionString: dedicatedUrl, maxConnections: 4 });
  const repository = new PostgresRenderPlanFreezeRepository(pool);
  try {
  await runMigrations({ connectionString: dedicatedUrl, direction: "up" });
  await seedPilotProfile({ connectionString: dedicatedUrl });
  await pool.query(
    `INSERT INTO production_runs (
      id, workspace_id, channel_profile_id, story_id, format_type, status,
      strategy_version_id, template_version_id, requested_by, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'COMPLETED', $5, $6, $7, $8, $8)
    ON CONFLICT (id) DO NOTHING`,
    [productionRunId, workspaceId, channelProfileId, storyId,
      "81000000-0000-4000-8000-000000000005", "81000000-0000-4000-8000-000000000006",
      PILOT_FIXTURES.owner.id, frozenAt],
  );
  const scopedRun = await pool.query<{ id: string; workspace_id: string; channel_profile_id: string; story_id: string }>(
    "SELECT id, workspace_id, channel_profile_id, story_id FROM production_runs WHERE id = $1",
    [productionRunId],
  );
  assert.deepEqual(scopedRun.rows[0], { id: productionRunId, workspace_id: workspaceId, channel_profile_id: channelProfileId, story_id: storyId });
  const expected = snapshot();
  const outcomes = await Promise.all([repository.freeze(expected), repository.freeze(expected)]);
  assert.deepEqual(outcomes.map((result) => result.outcome).sort(), ["FROZEN", "REPLAYED"]);
  const replay = await repository.freeze(snapshot(frozenAt, true));
  assert.equal(replay.outcome, "REPLAYED");
  const reloaded = await repository.findByRenderPlan({ workspaceId, renderPlanId: expected.renderPlanId });
  assert.equal(reloaded?.freezeContentHash, expected.freezeContentHash);
  assert.equal(reloaded?.assets.length, 2);
  assert.equal(reloaded?.assets.find((asset) => asset.derivative !== null)?.derivative?.contentHash, expected.assets.find((asset) => asset.derivative !== null)?.derivative?.contentHash);
  const count = await pool.query<{ count: string }>("SELECT count(*)::text FROM asset_usage_ledger_entries WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId]);
  assert.equal(count.rows[0]?.count, "2");
  const snapshotCount = await pool.query<{ count: string }>("SELECT count(*)::text FROM render_plan_freeze_snapshots WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId]);
  assert.equal(snapshotCount.rows[0]?.count, "1");
  await assert.rejects(() => repository.freeze(snapshot("2099-08-04T10:00:03.000Z")), /different immutable content/i);
  await assert.rejects(
    () => pool.query("UPDATE render_plan_freeze_snapshots SET frozen_at = frozen_at WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId]),
    /immutable/i,
  );
  await assert.rejects(
    () => pool.query("DELETE FROM render_plan_freeze_snapshots WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId]),
    /immutable/i,
  );
  await assert.rejects(
    () => pool.query("TRUNCATE render_plan_freeze_snapshots"),
    /immutable/i,
  );
  const snapshotConstraint = await pool.query<{ definition: string }>(
    `SELECT pg_get_constraintdef(oid) AS definition
     FROM pg_constraint
     WHERE conrelid = 'render_plan_freeze_snapshots'::regclass
       AND conname = 'render_plan_freeze_snapshot_valid'`,
  );
  assert.ok(snapshotConstraint.rows[0]?.definition);
  await pool.query("ALTER TABLE render_plan_freeze_snapshots DISABLE TRIGGER render_plan_freeze_rows_immutable");
  await pool.query("ALTER TABLE render_plan_freeze_snapshots DROP CONSTRAINT render_plan_freeze_snapshot_valid");
  try {
    await pool.query("UPDATE render_plan_freeze_snapshots SET freeze_content_hash = $3 WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId, "0".repeat(64)]);
    await assert.rejects(
      () => repository.findByRenderPlan({ workspaceId, renderPlanId: expected.renderPlanId }),
      /columns do not match immutable snapshot evidence/i,
    );
    await pool.query("UPDATE render_plan_freeze_snapshots SET freeze_content_hash = $3 WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId, expected.freezeContentHash]);
    const jsonCorruptions = [
      ["{sourceRenderPlanContentHash}", "0".repeat(64)],
      ["{freezeIdentity}", "0".repeat(64)],
      ["{freezeContentHash}", "0".repeat(64)],
      ["{varietyReport,contentHash}", "0".repeat(64)],
      ["{assets,0,rightsDecision,decisionHash}", "0".repeat(64)],
      ["{assets,1,derivative,contentHash}", "0".repeat(64)],
    ] as const;
    for (const [path, corruptValue] of jsonCorruptions) {
      await pool.query("UPDATE render_plan_freeze_snapshots SET snapshot = jsonb_set(snapshot, $3::text[], to_jsonb($4::text)) WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId, path.slice(1, -1).split(","), corruptValue]);
      await assert.rejects(
        () => repository.findByRenderPlan({ workspaceId, renderPlanId: expected.renderPlanId }),
        /failed Domain revalidation|columns do not match immutable snapshot evidence/i,
      );
      await pool.query("UPDATE render_plan_freeze_snapshots SET snapshot = $3::jsonb WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId, JSON.stringify(expected)]);
    }
  } finally {
    await pool.query("UPDATE render_plan_freeze_snapshots SET freeze_content_hash = $3 WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId, expected.freezeContentHash]);
    await pool.query(`ALTER TABLE render_plan_freeze_snapshots ADD CONSTRAINT render_plan_freeze_snapshot_valid ${snapshotConstraint.rows[0]!.definition}`);
    await pool.query("ALTER TABLE render_plan_freeze_snapshots ENABLE TRIGGER render_plan_freeze_rows_immutable");
  }
  } finally {
    await pool.end();
    await dropDedicatedDatabase();
  }
});

test("rejects every divergent freeze without overwriting the durable snapshot", async () => {
  const dedicatedUrl = await createDedicatedDatabase();
  const pool = createDatabasePool({ connectionString: dedicatedUrl, maxConnections: 2 });
  const repository = new PostgresRenderPlanFreezeRepository(pool);
  try {
    await runMigrations({ connectionString: dedicatedUrl, direction: "up" });
    await seedRun(pool, dedicatedUrl);
    const expected = snapshot();
    assert.equal((await repository.freeze(expected)).outcome, "FROZEN");
    const corruptions = [
      snapshot("2099-08-04T10:00:03.000Z"),
      { ...structuredClone(expected), freezeContentHash: "0".repeat(64) },
      (() => { const value: any = structuredClone(expected); value.varietyReport.contentHash = "0".repeat(64); return value; })(),
      (() => { const value: any = structuredClone(expected); value.assets[0]!.rightsDecision.decisionHash = "0".repeat(64); return value; })(),
      (() => { const value: any = structuredClone(expected); value.assets[1]!.derivative!.contentHash = "0".repeat(64); return value; })(),
      (() => { const value: any = structuredClone(expected); value.sourceRenderPlan.contentHash = "0".repeat(64); return value; })(),
    ];
    for (const divergent of corruptions) await assert.rejects(() => repository.freeze(divergent), /different immutable content|failed Domain revalidation|snapshot hashes are invalid/i);
    const reloaded = await repository.findByRenderPlan({ workspaceId, renderPlanId: expected.renderPlanId });
    assert.equal(reloaded?.freezeContentHash, expected.freezeContentHash);
    const durable = await pool.query<{ snapshots: string; ledgers: string }>(`
      SELECT
        (SELECT count(*) FROM render_plan_freeze_snapshots WHERE workspace_id = $1 AND render_plan_id = $2)::text AS snapshots,
        (SELECT count(*) FROM asset_usage_ledger_entries WHERE workspace_id = $1 AND render_plan_id = $2)::text AS ledgers
    `, [workspaceId, expected.renderPlanId]);
    assert.deepEqual(durable.rows[0], { snapshots: "1", ledgers: "2" });
  } finally {
    await pool.end();
    await dropDedicatedDatabase();
  }
});

test("serializes divergent concurrent freezes without deadlock or partial Ledger", async () => {
  const dedicatedUrl = await createDedicatedDatabase();
  const pool = createDatabasePool({ connectionString: dedicatedUrl, maxConnections: 4 });
  const repository = new PostgresRenderPlanFreezeRepository(pool);
  try {
    await runMigrations({ connectionString: dedicatedUrl, direction: "up" });
    await seedRun(pool, dedicatedUrl);
    const first = snapshot();
    const second = snapshot("2099-08-04T10:00:03.000Z");
    const outcomes = await Promise.allSettled([repository.freeze(first), repository.freeze(second)]);
    assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter((result) => result.status === "rejected").length, 1);
    const durable = await pool.query<{ snapshots: string; ledgers: string }>(`
      SELECT
        (SELECT count(*) FROM render_plan_freeze_snapshots WHERE workspace_id = $1 AND render_plan_id = $2)::text AS snapshots,
        (SELECT count(*) FROM asset_usage_ledger_entries WHERE workspace_id = $1 AND render_plan_id = $2)::text AS ledgers
    `, [workspaceId, first.renderPlanId]);
    assert.deepEqual(durable.rows[0], { snapshots: "1", ledgers: "2" });
    const reloaded = await repository.findByRenderPlan({ workspaceId, renderPlanId: first.renderPlanId });
    assert.ok(reloaded?.freezeContentHash === first.freezeContentHash || reloaded?.freezeContentHash === second.freezeContentHash);
  } finally {
    await pool.end();
    await dropDedicatedDatabase();
  }
});

test("rolls back the snapshot and first Ledger when the second Ledger write fails", async () => {
  const dedicatedUrl = await createDedicatedDatabase();
  const pool = createDatabasePool({ connectionString: dedicatedUrl, maxConnections: 2 });
  const repository = new PostgresRenderPlanFreezeRepository(pool);
  try {
    await runMigrations({ connectionString: dedicatedUrl, direction: "up" });
    await seedPilotProfile({ connectionString: dedicatedUrl });
    await pool.query(
      `INSERT INTO production_runs (
        id, workspace_id, channel_profile_id, story_id, format_type, status,
        strategy_version_id, template_version_id, requested_by, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'COMPLETED', $5, $6, $7, $8, $8)`,
      [productionRunId, workspaceId, channelProfileId, storyId,
        "81000000-0000-4000-8000-000000000005", "81000000-0000-4000-8000-000000000006",
        PILOT_FIXTURES.owner.id, frozenAt],
    );
    const expected = snapshot();
    const rejectedIdentity = expected.expectedUsageLedgerEntries[1]?.usageIdentity;
    assert.ok(rejectedIdentity);
    await pool.query(`
      CREATE FUNCTION reject_second_freeze_ledger_test()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.usage_identity = '${rejectedIdentity}' THEN
          RAISE EXCEPTION 'fixture rejects second freeze Ledger';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER reject_second_freeze_ledger_test
      BEFORE INSERT ON asset_usage_ledger_entries
      FOR EACH ROW EXECUTE FUNCTION reject_second_freeze_ledger_test();
    `);
    await assert.rejects(() => repository.freeze(expected), /rejected RenderPlan freeze evidence|fixture rejects second/i);
    const durable = await pool.query<{ snapshots: string; ledgers: string }>(`
      SELECT
        (SELECT count(*) FROM render_plan_freeze_snapshots WHERE workspace_id = $1 AND render_plan_id = $2)::text AS snapshots,
        (SELECT count(*) FROM asset_usage_ledger_entries WHERE workspace_id = $1 AND render_plan_id = $2)::text AS ledgers
    `, [workspaceId, expected.renderPlanId]);
    assert.deepEqual(durable.rows[0], { snapshots: "0", ledgers: "0" });
  } finally {
    await pool.end();
    await dropDedicatedDatabase();
  }
});

test("reconciles a durable snapshot whose second Ledger is missing", async () => {
  const dedicatedUrl = await createDedicatedDatabase();
  const pool = createDatabasePool({ connectionString: dedicatedUrl, maxConnections: 2 });
  const repository = new PostgresRenderPlanFreezeRepository(pool);
  const ledger = new PostgresAssetUsageLedgerRepository(pool);
  try {
    await runMigrations({ connectionString: dedicatedUrl, direction: "up" });
    await seedPilotProfile({ connectionString: dedicatedUrl });
    await pool.query(
      `INSERT INTO production_runs (
        id, workspace_id, channel_profile_id, story_id, format_type, status,
        strategy_version_id, template_version_id, requested_by, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'COMPLETED', $5, $6, $7, $8, $8)`,
      [productionRunId, workspaceId, channelProfileId, storyId,
        "81000000-0000-4000-8000-000000000005", "81000000-0000-4000-8000-000000000006",
        PILOT_FIXTURES.owner.id, frozenAt],
    );
    const expected = snapshot();
    await pool.query(
      `INSERT INTO render_plan_freeze_snapshots (
        workspace_id, channel_profile_id, story_id, render_plan_id, production_run_id,
        render_plan_version_number, source_render_plan_content_hash,
        frozen_render_plan_content_hash, variety_report_content_hash,
        freeze_identity, freeze_content_hash, frozen_at, snapshot
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
      [expected.workspaceId, expected.channelProfileId, expected.storyId, expected.renderPlanId,
        expected.productionRunId, expected.renderPlanVersionNumber, expected.sourceRenderPlanContentHash,
        expected.frozenRenderPlanContentHash, expected.varietyReportContentHash, expected.freezeIdentity,
        expected.freezeContentHash, expected.frozenAt, JSON.stringify(expected)],
    );
    await ledger.record(expected.expectedUsageLedgerEntries[0]!);

    const result = await repository.freeze(expected);
    assert.equal(result.outcome, "REPLAYED");
    const count = await pool.query<{ count: string }>("SELECT count(*)::text FROM asset_usage_ledger_entries WHERE workspace_id = $1 AND render_plan_id = $2", [workspaceId, expected.renderPlanId]);
    assert.equal(count.rows[0]?.count, "2");
    const page = await ledger.list({ workspaceId, channelProfileId, renderPlanId: expected.renderPlanId, limit: 10 });
    assert.deepEqual(page.items.map((entry) => [entry.usageIdentity, entry.contentHash]).sort(), expected.expectedUsageLedgerEntries.map((entry) => [entry.usageIdentity, entry.contentHash]).sort());

    const divergent = expected.expectedUsageLedgerEntries[1]!;
    await pool.query("ALTER TABLE asset_usage_ledger_entries DISABLE TRIGGER asset_usage_ledger_rows_immutable");
    try {
      await pool.query("UPDATE asset_usage_ledger_entries SET content_hash = $3 WHERE workspace_id = $1 AND usage_identity = $2", [workspaceId, divergent.usageIdentity, "0".repeat(64)]);
    } finally {
      await pool.query("ALTER TABLE asset_usage_ledger_entries ENABLE TRIGGER asset_usage_ledger_rows_immutable");
    }
    await assert.rejects(
      () => repository.freeze(expected),
      (error: any) => error?.code === "RENDER_PLAN_FREEZE_RECONCILIATION_REQUIRED"
        && error?.cause?.code === "ASSET_USAGE_LEDGER_RECONCILIATION_REQUIRED"
        && /idempotency identity conflicts/i.test(error.cause.message),
    );
  } finally {
    await pool.end();
    await dropDedicatedDatabase();
  }
});

test("S8-007 validates persisted multi-slot and TEMPLATE_ONLY evidence read-only and deterministically", async () => {
  const dedicatedUrl = await createDedicatedDatabase();
  const pool = createDatabasePool({ connectionString: dedicatedUrl, maxConnections: 4 });
  const freezes = new PostgresRenderPlanFreezeRepository(pool);
  const ledger = new PostgresAssetUsageLedgerRepository(pool);
  try {
    await runMigrations({ connectionString: dedicatedUrl, direction: "up" });
    await seedRun(pool, dedicatedUrl);
    const multiSlot = snapshot();
    const templateOnly = templateOnlySnapshot();
    await freezes.freeze(multiSlot);
    await freezes.freeze(templateOnly);
    const before = await pool.query<{ snapshots: string; ledgers: string }>(`SELECT (SELECT count(*) FROM render_plan_freeze_snapshots)::text AS snapshots, (SELECT count(*) FROM asset_usage_ledger_entries)::text AS ledgers`);
    const validator = new ValidateRenderPlan(freezes, ledger);
    const [first, second, template] = await Promise.all([
      validator.execute({ workspaceId, renderPlanId: multiSlot.renderPlanId }),
      validator.execute({ workspaceId, renderPlanId: multiSlot.renderPlanId }),
      validator.execute({ workspaceId, renderPlanId: templateOnly.renderPlanId }),
    ]);
    assert.equal(first.verdict, "PASS");
    assert.deepEqual(first, second);
    assert.equal(template.verdict, "PASS");
    const after = await pool.query<{ snapshots: string; ledgers: string }>(`SELECT (SELECT count(*) FROM render_plan_freeze_snapshots)::text AS snapshots, (SELECT count(*) FROM asset_usage_ledger_entries)::text AS ledgers`);
    assert.deepEqual(after.rows[0], before.rows[0]);
    assert.notEqual(foreignWorkspaceId, workspaceId);
    assert.equal(await freezes.findByRenderPlan({ workspaceId: foreignWorkspaceId, renderPlanId: multiSlot.renderPlanId }), null);
    await pool.query("ALTER TABLE asset_usage_ledger_entries DISABLE TRIGGER asset_usage_ledger_rows_immutable");
    try {
      await pool.query("DELETE FROM asset_usage_ledger_entries WHERE workspace_id = $1 AND usage_identity = $2", [workspaceId, multiSlot.expectedUsageLedgerEntries[0]!.usageIdentity]);
    } finally {
      await pool.query("ALTER TABLE asset_usage_ledger_entries ENABLE TRIGGER asset_usage_ledger_rows_immutable");
    }
    const missing = await validator.execute({ workspaceId, renderPlanId: multiSlot.renderPlanId });
    assert.equal(missing.verdict, "FAIL");
    assert.ok(missing.findings.some((finding) => finding.code === "USAGE_LEDGER_MISSING"));
  } finally {
    await pool.end();
    await dropDedicatedDatabase();
  }
});
