import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "pg";

import {
  approvedVarietyPolicyV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  evaluateVarietyV1,
  renderPlanFreezeMaxSnapshotBytesV1,
} from "@mediapilot/domain";
import { createDatabasePool, PostgresRenderPlanFreezeRepository } from "../../src/index.js";
import { runMigrations } from "../../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" || process.env.MEDIAPILOT_DB_SEED !== "1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("RenderPlan freeze size integration tests require disposable seeded PostgreSQL.");
}

const databaseName = `render_plan_freeze_size_${process.pid}_test`;
const productionRunId = "81000000-0000-4000-8000-000000000004";

function databaseUrlFor(name: string): string {
  const url = new URL(databaseUrl!);
  url.pathname = `/${name}`;
  return url.toString();
}

async function withAdmin<T>(operation: (client: Client) => Promise<T>): Promise<T> {
  const url = new URL(databaseUrl!);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.toString() });
  try { await client.connect(); return await operation(client); } finally { await client.end(); }
}

async function dropDatabase(): Promise<void> {
  await withAdmin(async (client) => {
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [databaseName]);
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}

type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

function canonical(value: JsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function canonicalBytes(value: unknown): number {
  return Buffer.byteLength(canonical(JSON.parse(JSON.stringify(value)) as JsonValue), "utf8");
}

function sizeInput(sceneCount: number, renderPlanLength: number, layoutLength: number, scriptLength: number) {
  const workspaceId = PILOT_FIXTURES.workspace.id;
  const channelProfileId = PILOT_FIXTURES.channelProfile.id;
  const scriptVersionId = "s".repeat(scriptLength);
  const units = Array.from({ length: sceneCount }, (_, index) => ({ scriptUnitId: `u${index}`, position: index + 1, startMs: index, endMs: index + 1 }));
  const scenes = units.map((unit, index) => ({ sceneId: `z${index}`, position: index + 1, startMs: index, endMs: index + 1, durationMs: 1, narrativeUnitIds: [unit.scriptUnitId], layoutId: index === 0 ? "l".repeat(layoutLength) : null, assets: [] }));
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "r".repeat(renderPlanLength), workspaceId, channelProfileId, productionRunId, versionNumber: 1, status: "VALIDATED", scriptVersionId, scriptContentHash: "1".repeat(64),
    audioMaster: { generationId: "size-generation", artifactId: "size-artifact", artifactSha256: "2".repeat(64), durationMs: sceneCount },
    narrativeTiming: { timingId: "size-timing", timingHash: "3".repeat(64), scriptVersionId, generationId: "size-generation", artifactId: "size-artifact", durationMs: sceneCount, units },
    templateVersion: { templateVersionId: "size-template", templateVersion: "1.0.0", contentHash: "4".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes, createdAt: "2099-08-04T10:00:00.000Z", validatedAt: "2099-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = scenes.map((scene) => ({ sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }));
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  return { sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets: [], storyId: PILOT_FIXTURES.story.id, frozenAt: "2099-08-04T10:00:02.000Z" };
}

function maximumFreeze() {
  let lower = 1;
  let upper = 1_000;
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2);
    try { createRenderPlanFreezeV1(sizeInput(middle, 1, 1, 1)); lower = middle; } catch { upper = middle - 1; }
  }
  for (let scenes = lower; scenes >= Math.max(1, lower - 16); scenes -= 1) {
    const base = createRenderPlanFreezeV1(sizeInput(scenes, 1, 1, 1));
    const baseBytes = canonicalBytes(base);
    const renderPlanStep = canonicalBytes(createRenderPlanFreezeV1(sizeInput(scenes, 2, 1, 1))) - baseBytes;
    const layoutStep = canonicalBytes(createRenderPlanFreezeV1(sizeInput(scenes, 1, 2, 1))) - baseBytes;
    const scriptStep = canonicalBytes(createRenderPlanFreezeV1(sizeInput(scenes, 1, 1, 2))) - baseBytes;
    for (let scriptLength = 1; scriptLength <= 256; scriptLength += 1) {
      for (let renderPlanLength = 1; renderPlanLength <= 256; renderPlanLength += 1) {
        const remaining = renderPlanFreezeMaxSnapshotBytesV1 - baseBytes - ((scriptLength - 1) * scriptStep) - ((renderPlanLength - 1) * renderPlanStep);
        if (remaining < 0 || remaining % layoutStep !== 0) continue;
        const layoutLength = (remaining / layoutStep) + 1;
        if (layoutLength < 1 || layoutLength > 256) continue;
        const freeze = createRenderPlanFreezeV1(sizeInput(scenes, renderPlanLength, layoutLength, scriptLength));
        if (canonicalBytes(freeze) === renderPlanFreezeMaxSnapshotBytesV1) return freeze;
      }
    }
  }
  throw new Error("Unable to create the exact maximum Domain snapshot.");
}

test("persists the exact 524288-byte Domain maximum below PostgreSQL's 1048576-byte limit", async () => {
  await dropDatabase();
  await withAdmin((client) => client.query(`CREATE DATABASE "${databaseName}"`));
  const connectionString = databaseUrlFor(databaseName);
  const pool = createDatabasePool({ connectionString, maxConnections: 2 });
  try {
    await runMigrations({ connectionString, direction: "up" });
    await seedPilotProfile({ connectionString });
    await pool.query(
      `INSERT INTO production_runs (id, workspace_id, channel_profile_id, story_id, format_type, status, strategy_version_id, template_version_id, requested_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,'YOUTUBE_LONG','COMPLETED',$5,$6,$7,$8,$8)`,
      [productionRunId, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.channelProfile.id, PILOT_FIXTURES.story.id, "81000000-0000-4000-8000-000000000005", "81000000-0000-4000-8000-000000000006", PILOT_FIXTURES.owner.id, "2099-08-04T10:00:02.000Z"],
    );
    const freeze = maximumFreeze();
    assert.equal(canonicalBytes(freeze), 524_288);
    assert.equal((await new PostgresRenderPlanFreezeRepository(pool).freeze(freeze)).outcome, "FROZEN");
    const measured = await pool.query<{ bytes: number }>("SELECT octet_length(snapshot::text) AS bytes FROM render_plan_freeze_snapshots WHERE workspace_id = $1 AND render_plan_id = $2", [freeze.workspaceId, freeze.renderPlanId]);
    assert.ok(measured.rows[0]!.bytes >= 524_288);
    assert.ok(measured.rows[0]!.bytes <= 1_048_576);
  } finally {
    await pool.end();
    await dropDatabase();
  }
});
