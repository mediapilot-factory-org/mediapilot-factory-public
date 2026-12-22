import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { Client, type Pool } from "pg";

import {
  InitialProductionAuthorityBootstrapError,
  PostgresApiActorRepository,
  bootstrapInitialProductionAuthority,
  createDatabasePool,
  type InitialProductionAuthorityBootstrapInput,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1") {
  throw new Error("Initial production bootstrap integration requires the disposable test database.");
}
const connectionString = databaseUrl;
const sourceDatabaseName = new URL(connectionString).pathname.slice(1);
if (!sourceDatabaseName.endsWith("_test")) {
  throw new Error("Initial production bootstrap integration requires a database name ending in _test.");
}

const dedicatedDatabase = "mediapilot_initial_production_bootstrap_test";
const nonemptyDatabase = "mediapilot_initial_production_nonempty_test";
const token = createHash("sha256").update("disposable-bootstrap-test-fixture").digest("base64url");

function databaseUrlFor(name: string): string {
  if (!/^[a-z0-9_]+$/u.test(name)) throw new Error(`Unsafe database name: ${name}`);
  const value = new URL(connectionString);
  value.pathname = `/${name}`;
  return value.toString();
}

async function withAdminClient<T>(operation: (client: Client) => Promise<T>): Promise<T> {
  const url = new URL(connectionString);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.toString() });
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function dropDatabase(name: string): Promise<void> {
  if (!/^[a-z0-9_]+$/u.test(name)) throw new Error(`Unsafe database name: ${name}`);
  await withAdminClient(async (client) => {
    await client.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [name],
    );
    await client.query(`DROP DATABASE IF EXISTS "${name}"`);
  });
}

async function createDatabase(name: string): Promise<void> {
  await dropDatabase(name);
  await withAdminClient(async (client) => {
    await client.query(`CREATE DATABASE "${name}"`);
  });
}

function input(expectedDatabaseName = dedicatedDatabase): InitialProductionAuthorityBootstrapInput {
  return {
    expectedDatabaseName,
    occurredAt: "2026-08-28T08:00:00.000Z",
    workspace: {
      id: "82000000-0000-4000-8000-000000000001",
      name: "Production Authority Workspace",
      slug: "production-authority-workspace",
      defaultTimezone: "Europe/Paris",
    },
    user: {
      id: "82000000-0000-4000-8000-000000000002",
      email: "production-owner@example.test",
      displayName: "Production Owner",
    },
    channel: {
      id: "82000000-0000-4000-8000-000000000003",
      name: "Production Authority Channel",
      slug: "production-authority-channel",
      niche: "Verified explainers",
      language: "fr-FR",
      country: "FR",
      timezone: "Europe/Paris",
      automationLevel: 0,
    },
    strategy: {
      id: "82000000-0000-4000-8000-000000000004",
      versionNumber: 1,
      content: {
        editorialLanguage: "fr-FR",
        targetAudience: "Adultes recherchant une information vérifiée.",
        editorialPromise: "Expliquer clairement sans spéculation.",
        contentPillars: ["Faits vérifiés", "Contexte utile"],
        editorialStyle: "Clair, sobre et précis.",
        editorialConstraints: ["Distinguer les faits des hypothèses."],
      },
    },
    template: {
      id: "82000000-0000-4000-8000-000000000005",
      versionNumber: 1,
      content: {
        templateVersion: "1.0.0",
        canvas: { width: 1920, height: 1080, aspectRatio: "16:9" },
        duration: {
          formatClass: "STANDARD",
          minimumDesiredMs: 510_000,
          targetMs: 555_000,
          maximumDesiredMs: 600_000,
          audioMasterAuthoritative: true,
        },
        maximumConcurrentAssets: 8,
        zones: [
          { name: "INTRO", layoutId: "layout-intro", typographyId: "type-intro", minimumDurationMs: 5_000, maximumDurationMs: 30_000 },
          { name: "BODY", layoutId: "layout-body", typographyId: "type-body", minimumDurationMs: 500_000, maximumDurationMs: 570_000 },
          { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 5_000, maximumDurationMs: 30_000 },
        ],
      },
    },
    credential: {
      id: "82000000-0000-4000-8000-000000000006",
      label: "S10BIS-019 acceptance operator",
      expiresAt: null,
      rawBearerToken: token,
    },
  };
}

function isBootstrapError(cause: unknown, code: string): boolean {
  return cause instanceof InitialProductionAuthorityBootstrapError && cause.code === code;
}

async function expectNoUnauthorizedSideEffects(pool: Pool): Promise<void> {
  const tables = [
    "sources",
    "source_subscriptions",
    "source_items",
    "topic_candidates",
    "stories",
    "workflow_definitions",
    "prompt_versions",
    "provider_runs",
    "asset_catalog_versions",
    "asset_catalog_rights_decisions",
  ];
  for (const table of tables) {
    const result = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM "${table}"`);
    assert.equal(result.rows[0]?.count, "0", `${table} must remain empty`);
  }
}

test("initial production authority bootstrap is atomic, serialized, exact and security-safe", async () => {
  let pool: Pool | undefined;
  let nonemptyPool: Pool | undefined;
  try {
    await createDatabase(dedicatedDatabase);
    const url = databaseUrlFor(dedicatedDatabase);
    await runMigrations({ connectionString: url, direction: "up" });
    pool = createDatabasePool({ connectionString: url, maxConnections: 4 });

    const migrationLedger = await pool.query<{ name: string; checksum: string }>("SELECT name,checksum FROM schema_migrations ORDER BY name");
    assert.equal(migrationLedger.rowCount, 71);
    const detailsMigration = migrationLedger.rows.at(-1);
    assert.deepEqual(migrationLedger.rows.slice(-15).map((row) => row.name), [
      "0057_production_start_successors",
      "0058_editorial_dossier_revisions",
      "0059_youtube_oauth_audit_expiry",
      "0060_cockpit_browser_auth",
      "0061_channel_provisioning_drafts",
      "0063_channel_private_test_receipts",
      "0063z_piper_internal_voice_receipts",
      "0068_supertonic_f1_voice_receipts",
      "0069_specialist_workflow_scope",
      "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
    ]);
    assert.ok(detailsMigration?.checksum);
    await pool.query("UPDATE schema_migrations SET checksum=repeat('0',64) WHERE name=$1", [detailsMigration.name]);
    await assert.rejects(
      bootstrapInitialProductionAuthority(pool, input()),
      (cause: unknown) => isBootstrapError(cause, "BOOTSTRAP_MIGRATION_AUTHORITY_INVALID"),
    );
    await pool.query("DELETE FROM schema_migrations WHERE name=$1", [detailsMigration.name]);
    await assert.rejects(
      bootstrapInitialProductionAuthority(pool, input()),
      (cause: unknown) => isBootstrapError(cause, "BOOTSTRAP_MIGRATION_AUTHORITY_INVALID"),
    );
    await pool.query("INSERT INTO schema_migrations (name,checksum) VALUES ($1,$2)", [detailsMigration.name, detailsMigration.checksum]);

    await assert.rejects(
      bootstrapInitialProductionAuthority(pool, input("wrong_production_database")),
      (cause: unknown) => isBootstrapError(cause, "BOOTSTRAP_DATABASE_MISMATCH"),
    );

    await assert.rejects(
      bootstrapInitialProductionAuthority(pool, input(), { failBeforeCommit: true }),
      /Injected bootstrap failure/,
    );
    const rollbackCounts = await pool.query<{ workspace_count: string; audit_count: string }>(
      "SELECT (SELECT count(*) FROM workspaces)::text AS workspace_count, (SELECT count(*) FROM audit_logs)::text AS audit_count",
    );
    assert.deepEqual(rollbackCounts.rows[0], { workspace_count: "0", audit_count: "0" });

    const concurrent = await Promise.all([
      bootstrapInitialProductionAuthority(pool, input()),
      bootstrapInitialProductionAuthority(pool, input()),
    ]);
    assert.deepEqual(
      concurrent.map((value) => value.status).sort(),
      ["ALREADY_BOOTSTRAPPED", "CREATED"],
    );
    assert.equal(concurrent[0]?.correlationId, concurrent[1]?.correlationId);
    assert.ok(concurrent.every((value) => !JSON.stringify(value).includes(token)));

    const replay = await bootstrapInitialProductionAuthority(pool, input());
    assert.equal(replay.status, "ALREADY_BOOTSTRAPPED");
    assert.equal(replay.correlationId, concurrent[0]?.correlationId);

    const roots = await pool.query<{
      owners: string;
      users: string;
      channels: string;
      strategy_status: string;
      template_status: string;
      channel_version: number;
      current_strategy_version_id: string;
      current_template_version_id: string;
    }>(`
      SELECT
        (SELECT count(*) FROM workspace_memberships WHERE role = 'OWNER')::text AS owners,
        (SELECT count(*) FROM users WHERE status = 'ACTIVE')::text AS users,
        (SELECT count(*) FROM channel_profiles WHERE status = 'ACTIVE')::text AS channels,
        (SELECT status FROM strategy_versions) AS strategy_status,
        (SELECT status FROM template_versions) AS template_status,
        (SELECT version FROM channel_profiles) AS channel_version,
        (SELECT current_strategy_version_id::text FROM channel_profiles) AS current_strategy_version_id,
        (SELECT current_template_version_id::text FROM channel_profiles) AS current_template_version_id
    `);
    assert.deepEqual(roots.rows[0], {
      owners: "1",
      users: "1",
      channels: "1",
      strategy_status: "PUBLISHED",
      template_status: "PUBLISHED",
      channel_version: 2,
      current_strategy_version_id: input().strategy.id,
      current_template_version_id: input().template.id,
    });

    const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
    const credential = await pool.query<{ token_hash: string; raw_present: boolean }>(
      "SELECT token_hash, position($2 in coalesce((SELECT after_summary::text FROM audit_logs LIMIT 1), '')) > 0 AS raw_present FROM api_credentials WHERE id = $1",
      [input().credential.id, token],
    );
    assert.equal(credential.rows[0]?.token_hash, tokenHash);
    assert.equal(credential.rows[0]?.raw_present, false);
    assert.notEqual(credential.rows[0]?.token_hash, token);

    const actors = new PostgresApiActorRepository(pool);
    assert.deepEqual(
      await actors.authenticateTokenHash(tokenHash, new Date("2026-08-28T08:01:00.000Z")),
      { credentialId: input().credential.id, userId: input().user.id },
    );
    assert.equal(
      await actors.authenticateTokenHash("not-a-sha256", new Date("2026-08-28T08:01:00.000Z")),
      null,
    );
    assert.equal(
      await actors.findChannelRole({ actorId: input().user.id, workspaceId: input().workspace.id, channelProfileId: input().channel.id }),
      "OWNER",
    );
    await expectNoUnauthorizedSideEffects(pool);

    await assert.rejects(
      bootstrapInitialProductionAuthority(pool, {
        ...input(),
        workspace: { ...input().workspace, name: "Divergent workspace" },
      }),
      (cause: unknown) => isBootstrapError(cause, "BOOTSTRAP_DIVERGENCE"),
    );

    await pool.query("UPDATE api_credentials SET status = 'REVOKED' WHERE id = $1", [input().credential.id]);
    assert.equal(
      await actors.authenticateTokenHash(tokenHash, new Date("2026-08-28T08:01:00.000Z")),
      null,
    );
    await assert.rejects(
      pool.query("UPDATE api_credentials SET status = 'ACTIVE' WHERE id = $1", [input().credential.id]),
      /cannot be reactivated/,
    );

    await createDatabase(nonemptyDatabase);
    const nonemptyUrl = databaseUrlFor(nonemptyDatabase);
    await runMigrations({ connectionString: nonemptyUrl, direction: "up" });
    nonemptyPool = createDatabasePool({ connectionString: nonemptyUrl });
    await nonemptyPool.query(
      "INSERT INTO workspaces (id, name, slug, status, default_timezone) VALUES ($1, 'Existing', 'existing', 'ACTIVE', 'UTC')",
      ["83000000-0000-4000-8000-000000000001"],
    );
    await assert.rejects(
      bootstrapInitialProductionAuthority(nonemptyPool, input(nonemptyDatabase)),
      (cause: unknown) => isBootstrapError(cause, "BOOTSTRAP_DATABASE_NOT_EMPTY"),
    );
    const silenceMigration = await nonemptyPool.query<{ checksum: string }>(
      "SELECT checksum FROM schema_migrations WHERE name = '0029_audio_quality_silence_bounds'",
    );
    const silenceChecksum = silenceMigration.rows[0]?.checksum;
    assert.ok(silenceChecksum);
    await nonemptyPool.query(
      "UPDATE schema_migrations SET checksum = repeat('0', 64) WHERE name = '0029_audio_quality_silence_bounds'",
    );
    await assert.rejects(
      bootstrapInitialProductionAuthority(nonemptyPool, input(nonemptyDatabase)),
      (cause: unknown) => isBootstrapError(cause, "BOOTSTRAP_MIGRATION_AUTHORITY_INVALID"),
    );
    await nonemptyPool.query(
      "UPDATE schema_migrations SET checksum = $1 WHERE name = '0029_audio_quality_silence_bounds'",
      [silenceChecksum],
    );
    await nonemptyPool.query(
      "UPDATE schema_migrations SET checksum = repeat('0', 64) WHERE name = '0025_runtime_hardening'",
    );
    await assert.rejects(
      bootstrapInitialProductionAuthority(nonemptyPool, input(nonemptyDatabase)),
      (cause: unknown) => isBootstrapError(cause, "BOOTSTRAP_MIGRATION_AUTHORITY_INVALID"),
    );
  } finally {
    await pool?.end();
    await nonemptyPool?.end();
    await dropDatabase(dedicatedDatabase);
    await dropDatabase(nonemptyDatabase);
  }
});
