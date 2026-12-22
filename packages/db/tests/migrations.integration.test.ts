import { pinLegacyThumbnailMigrationFixture } from "./helpers/thumbnail-profile-migration-fixture.js";
import { authorizeProductionStartFixture, clearProductionStartFixtures } from "./helpers/production-start-fixture.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdtemp,
  readFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Client } from "pg";

import {
  BootstrapPreS11Production,
  type StoryApprovedKickoffEventV1,
} from "@mediapilot/application";

import {
  PostgresProductionBootstrapRepository,
  PostgresStoryApprovedKickoffRepository,
  PostgresStoryRepository,
  createDatabasePool,
  publishYoutubeLongformPreS11WorkflowV2,
} from "../src/index.js";

import {
  defaultMigrationsDirectory,
  readAppliedMigrations,
  runMigrations,
} from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import {
  seedCurrentAuthorityPair,
} from "./helpers/story-authority-fixture.js";

const allowAdmission = Object.freeze({ async assert() {} });

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const connectionString = databaseUrl;
const databaseName =
  new URL(connectionString).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Migration integration tests require " +
      "MEDIAPILOT_DB_TESTS=1 and a database name ending with _test",
  );
}

const expectedMigrations = [
  "0001_identity",
  "0002_story",
  "0003_workflow",
  "0004_audit_costs",
  "0005_outbox",
  "0006_business_dlq",
  "0007_job_recovery",
  "0008_prompts",
  "0009_story_context",
  "0010_script_versions",
  "0011_provider_runs_costs",
  "0012_audio_master_artifacts",
  "0013_narrative_timing",
  "0014_audio_quality_assessments",
  "0015_tts_cost_ledger_quota",
  "0016_asset_usage_ledger",
  "0017_asset_retention_gc",
  "0018_render_plan_freeze",
  "0019_authority_versions",
  "0020_story_authority_freeze",
  "0021_story_approved_kickoff",
  "0022_production_bootstrap",
  "0023_voice_asset_runtime",
  "0024_qc_thumbnail_production_review",
  "0025_runtime_hardening",
  "0026_reconciled_voice_replay",
  "0027_partial_tts_reconciliation",
  "0028_bounded_second_voice_recovery",
  "0029_audio_quality_silence_bounds",
  "0030_bounded_fourth_voice_recovery",
  "0031_render_variety_recovery",
  "0032_render_video_recovery",
  "0033_render_video_continuation",
  "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
];

function assertSafeDatabaseName(name: string): void {
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Unsafe database name: ${name}`);
  }
}

function createDatabaseUrl(name: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${name}`;

  return url.toString();
}

async function withAdminClient<T>(
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  const adminUrl = new URL(connectionString);
  adminUrl.pathname = "/postgres";

  const client = new Client({
    connectionString: adminUrl.toString(),
  });

  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function dropDatabase(name: string): Promise<void> {
  assertSafeDatabaseName(name);

  await withAdminClient(async (client) => {
    await client.query(
      `
        SELECT pg_terminate_backend(pid)
        FROM pg_stat_activity
        WHERE datname = $1
          AND pid <> pg_backend_pid()
      `,
      [name],
    );

    await client.query(
      `DROP DATABASE IF EXISTS "${name}"`,
    );
  });
}

async function createDatabase(name: string): Promise<void> {
  assertSafeDatabaseName(name);

  await dropDatabase(name);

  await withAdminClient(async (client) => {
    await client.query(`CREATE DATABASE "${name}"`);
  });
}

interface MigrationDurableEventRow {
  id: string;
  workspace_id: string;
  aggregate_id: string;
  correlation_id: string;
  causation_id: string | null;
  created_at: Date;
  payload: StoryApprovedKickoffEventV1["payload"];
}

async function seedMigrationKickoffEvidence(
  targetConnectionString: string,
  bootstrap: boolean,
): Promise<{
  receiptId: string;
  productionRunId: string | null;
}> {
  await seedPilotProfile({
    connectionString: targetConnectionString,
  });
  const pool = createDatabasePool({
    connectionString: targetConnectionString,
    maxConnections: 4,
  });

  try {
    await seedCurrentAuthorityPair(pool, {
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      actorId: PILOT_FIXTURES.owner.id,
      strategyVersionId:
        "89000000-0000-4000-8000-000000000001",
      templateVersionId:
        "89000000-0000-4000-8000-000000000002",
      versionNumber: 1,
    });
    await new PostgresStoryRepository(pool).approve({
      workspaceId: PILOT_FIXTURES.workspace.id,
      storyId: PILOT_FIXTURES.story.id,
      approvedBy: PILOT_FIXTURES.owner.id,
      expectedVersion: PILOT_FIXTURES.story.version,
      correlationId:
        "89000000-0000-4000-8000-000000000003",
    });
    const eventResult =
      await pool.query<MigrationDurableEventRow>(`
        SELECT
          id,
          workspace_id,
          aggregate_id,
          correlation_id,
          causation_id,
          created_at,
          payload
        FROM outbox_events
        WHERE event_type = 'StoryApproved.v1'
      `);
    const row = eventResult.rows[0];
    assert.ok(row);
    const event: StoryApprovedKickoffEventV1 = {
      schemaVersion: 1,
      eventId: row.id,
      eventType: "StoryApproved.v1",
      workspaceId: row.workspace_id,
      aggregateType: "STORY",
      aggregateId: row.aggregate_id,
      correlationId: row.correlation_id,
      causationId: row.causation_id,
      createdAt: row.created_at.toISOString(),
      payload: row.payload,
    };
    const receipt =
      await new PostgresStoryApprovedKickoffRepository(
        pool,
      ).receive(event);

    if (!bootstrap) {
      return { receiptId: receipt.id, productionRunId: null };
    }

    await publishYoutubeLongformPreS11WorkflowV2(pool);
    await authorizeProductionStartFixture(pool,receipt.id);
    const runtime = await new BootstrapPreS11Production(
      new PostgresProductionBootstrapRepository(pool),
      allowAdmission,
    ).execute({ kickoffReceiptId: receipt.id });

    await clearProductionStartFixtures(pool); // Emulate a pre-0055 runtime without modifying its production rows.
    return {
      receiptId: receipt.id,
      productionRunId: runtime.productionRunId,
    };
  } finally {
    await pool.end();
  }
}

async function rollbackPostStoryFreezeMigrations(
  connectionString: string,
): Promise<void> {
  for (const expected of [
    "0079_academy_isolated_business_demo",
    "0078_academy_collective_exam_admission",
    "0077_academy_audiovisual_exam_admission",
    "0076_academy_vps_attestation_provider",
    "0075_academy_official_exam_admission",
    "0074_academy_codex_verified_admission",
    "0069_specialist_workflow_scope",
    "0068_supertonic_f1_voice_receipts",
    "0063z_piper_internal_voice_receipts",
    "0063_channel_private_test_receipts",
    "0061_channel_provisioning_drafts",
    "0060_cockpit_browser_auth",
    "0059_youtube_oauth_audit_expiry",
    "0058_editorial_dossier_revisions",
    "0057_production_start_successors",
    "0056_thumbnail_profile_versions",
    "0055_explicit_production_start",
    "0054_editorial_browser_auth",
    "0053_editorial_review_decisions",
    "0052_editorial_dossiers",
    "0051_google_readiness_budget",
    "0050_youtube_approved_upload_v2",
    "0049_youtube_authorized_data_erasure",
    "0048_youtube_quota",
    "0047_youtube_analytics",
    "0046_youtube_video_details",
    "0045_publication_attempts",
    "0044_youtube_resumable_upload_sessions",
    "0043_youtube_channel_verification",
    "0042_platform_connections_oauth_tokens",
    "0041_s10bis019_quality_retry_after_rights_schema",
    "0040_template_only_rights_evidence",
    "0039_s10bis019_subtitle_fontselect_retry_budget",
    "0038_s10bis019_subtitle_stderr_retry_budget",
    "0037_s10bis019_subtitle_timeout_retry_budget",
    "0036_s10bis019_warning_acceptance_retry_budget",
    "0035_s10bis019_final_manual_retry_budget",
    "0034_render_video_subtitle_continuation",
    "0033_render_video_continuation",
    "0032_render_video_recovery",
    "0031_render_variety_recovery",
    "0030_bounded_fourth_voice_recovery",
    "0029_audio_quality_silence_bounds",
    "0028_bounded_second_voice_recovery",
    "0027_partial_tts_reconciliation",
    "0026_reconciled_voice_replay",
    "0025_runtime_hardening",
    "0024_qc_thumbnail_production_review",
    "0023_voice_asset_runtime",
    "0022_production_bootstrap",
    "0021_story_approved_kickoff",
  ]) {
    const rollback = await runMigrations({
      connectionString,
      direction: "down",
    });

    assert.equal(rollback.rolledBack, expected);
  }
}

async function rollbackPartialTtsReconciliation(
  connectionString: string,
): Promise<void> {
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0063_channel_private_test_receipts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0061_channel_provisioning_drafts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0060_cockpit_browser_auth");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0059_youtube_oauth_audit_expiry");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0058_editorial_dossier_revisions");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0057_production_start_successors");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0056_thumbnail_profile_versions");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0055_explicit_production_start");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0054_editorial_browser_auth");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0053_editorial_review_decisions");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0052_editorial_dossiers");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0051_google_readiness_budget");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0050_youtube_approved_upload_v2");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0049_youtube_authorized_data_erasure");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0048_youtube_quota");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0047_youtube_analytics");
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0046_youtube_video_details",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0045_publication_attempts",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0044_youtube_resumable_upload_sessions",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0043_youtube_channel_verification",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0042_platform_connections_oauth_tokens",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0041_s10bis019_quality_retry_after_rights_schema",
  );
assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0040_template_only_rights_evidence",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0039_s10bis019_subtitle_fontselect_retry_budget",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0038_s10bis019_subtitle_stderr_retry_budget",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0037_s10bis019_subtitle_timeout_retry_budget",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0036_s10bis019_warning_acceptance_retry_budget",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0035_s10bis019_final_manual_retry_budget",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0034_render_video_subtitle_continuation",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0033_render_video_continuation",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0032_render_video_recovery",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0031_render_variety_recovery",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0030_bounded_fourth_voice_recovery",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0029_audio_quality_silence_bounds",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0028_bounded_second_voice_recovery",
  );
  assert.equal(
    (await runMigrations({ connectionString, direction: "down" })).rolledBack,
    "0027_partial_tts_reconciliation",
  );
}

async function readPublicTables(
  targetConnectionString: string,
): Promise<string[]> {
  const client = new Client({
    connectionString: targetConnectionString,
  });

  try {
    await client.connect();

    const result = await client.query<{
      tablename: string;
    }>(`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
      ORDER BY tablename
    `);

    return result.rows.map((row) => row.tablename);
  } finally {
    await client.end();
  }
}

test(
  "fresh database supports upgrade, idempotence, rollback and re-upgrade",
  async () => {
    const targetDatabase =
      "mediapilot_migrations_fresh_test";

    await createDatabase(targetDatabase);

    const targetConnectionString =
      createDatabaseUrl(targetDatabase);

    try {
      const firstUpgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });

      assert.deepEqual(
        firstUpgrade.applied,
        expectedMigrations,
      );

      const qualityClient = new Client({
        connectionString: targetConnectionString,
      });
      try {
        await qualityClient.connect();
        const malformed = await qualityClient.query<{
          valid: boolean;
        }>(
          "SELECT audio_quality_measurements_valid('{}'::jsonb) AS valid",
        );
        assert.equal(malformed.rows[0]?.valid, false);
      } finally {
        await qualityClient.end();
      }

      const secondUpgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });

      assert.deepEqual(secondUpgrade.applied, []);

      const rolledBack: Array<string | null> = [];

      for (
        let index = 0;
        index < expectedMigrations.length;
        index += 1
      ) {
        const result = await runMigrations({
          connectionString: targetConnectionString,
          direction: "down",
        });

        rolledBack.push(result.rolledBack);
      }

      assert.deepEqual(rolledBack, [
        "0079_academy_isolated_business_demo",
        "0078_academy_collective_exam_admission",
        "0077_academy_audiovisual_exam_admission",
        "0076_academy_vps_attestation_provider",
        "0075_academy_official_exam_admission",
        "0074_academy_codex_verified_admission",
        "0069_specialist_workflow_scope",
        "0068_supertonic_f1_voice_receipts",
        "0063z_piper_internal_voice_receipts",
        "0063_channel_private_test_receipts",
        "0061_channel_provisioning_drafts",
        "0060_cockpit_browser_auth",
        "0059_youtube_oauth_audit_expiry",
        "0058_editorial_dossier_revisions",
        "0057_production_start_successors",
        "0056_thumbnail_profile_versions",
        "0055_explicit_production_start",
        "0054_editorial_browser_auth",
        "0053_editorial_review_decisions",
        "0052_editorial_dossiers",
        "0051_google_readiness_budget",
        "0050_youtube_approved_upload_v2",
        "0049_youtube_authorized_data_erasure",
        "0048_youtube_quota",
        "0047_youtube_analytics",
        "0046_youtube_video_details",
        "0045_publication_attempts",
        "0044_youtube_resumable_upload_sessions",
        "0043_youtube_channel_verification",
        "0042_platform_connections_oauth_tokens",
        "0041_s10bis019_quality_retry_after_rights_schema",
        "0040_template_only_rights_evidence",
        "0039_s10bis019_subtitle_fontselect_retry_budget",
        "0038_s10bis019_subtitle_stderr_retry_budget",
        "0037_s10bis019_subtitle_timeout_retry_budget",
        "0036_s10bis019_warning_acceptance_retry_budget",
        "0035_s10bis019_final_manual_retry_budget",
        "0034_render_video_subtitle_continuation",
        "0033_render_video_continuation",
        "0032_render_video_recovery",
        "0031_render_variety_recovery",
        "0030_bounded_fourth_voice_recovery",
        "0029_audio_quality_silence_bounds",
        "0028_bounded_second_voice_recovery",
        "0027_partial_tts_reconciliation",
        "0026_reconciled_voice_replay",
        "0025_runtime_hardening",
        "0024_qc_thumbnail_production_review",
        "0023_voice_asset_runtime",
        "0022_production_bootstrap",
        "0021_story_approved_kickoff",
        "0020_story_authority_freeze",
        "0019_authority_versions",
        "0018_render_plan_freeze",
        "0017_asset_retention_gc",
        "0016_asset_usage_ledger",
        "0015_tts_cost_ledger_quota",
        "0014_audio_quality_assessments",
        "0013_narrative_timing",
        "0012_audio_master_artifacts",
        "0011_provider_runs_costs",
        "0010_script_versions",
        "0009_story_context",
        "0008_prompts",
        "0007_job_recovery",
        "0006_business_dlq",
        "0005_outbox",
        "0004_audit_costs",
        "0003_workflow",
        "0002_story",
        "0001_identity",
      ]);

      const emptyRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });

      assert.equal(emptyRollback.rolledBack, null);

      assert.deepEqual(
        await readPublicTables(targetConnectionString),
        ["schema_migrations"],
      );

      const finalUpgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });

      assert.deepEqual(
        finalUpgrade.applied,
        expectedMigrations,
      );

      const checksumClient = new Client({
        connectionString: targetConnectionString,
      });
      try {
        await checksumClient.connect();
        const checksums = new Map<string, string>();
        for (const name of expectedMigrations) {
          const sql = await readFile(
            join(defaultMigrationsDirectory, `${name}.up.sql`),
            "utf8",
          );
          checksums.set(
            name,
            createHash("sha256").update(sql, "utf8").digest("hex"),
          );
        }
        const ledger = await checksumClient.query<{
          name: string;
          checksum: string;
        }>(`
          SELECT name, checksum
          FROM schema_migrations
          ORDER BY name
        `);
        assert.deepEqual(
          ledger.rows,
          expectedMigrations.map((name) => ({
            name,
            checksum: checksums.get(name),
          })),
        );

        await checksumClient.query(`
          ALTER TABLE schema_migrations
            ALTER COLUMN checksum DROP NOT NULL;
          UPDATE schema_migrations
          SET checksum = NULL
          WHERE name = '0001_identity';
        `);
        assert.deepEqual(
          (await runMigrations({
            connectionString: targetConnectionString,
            direction: "up",
          })).applied,
          [],
        );
        const backfilled = await checksumClient.query<{
          checksum: string;
          checksum_not_null: boolean;
        }>(`
          SELECT
            migration.checksum,
            attribute.attnotnull AS checksum_not_null
          FROM schema_migrations AS migration
          CROSS JOIN pg_attribute AS attribute
          WHERE migration.name = '0001_identity'
            AND attribute.attrelid = 'schema_migrations'::regclass
            AND attribute.attname = 'checksum'
        `);
        assert.deepEqual(backfilled.rows[0], {
          checksum: checksums.get("0001_identity"),
          checksum_not_null: true,
        });

        await checksumClient.query(
          "UPDATE schema_migrations SET checksum = repeat('0', 64) WHERE name = '0025_runtime_hardening'",
        );
        await assert.rejects(
          runMigrations({
            connectionString: targetConnectionString,
            direction: "up",
          }),
          /Migration checksum mismatch for immutable migration 0025_runtime_hardening/,
        );
        await checksumClient.query(
          "UPDATE schema_migrations SET checksum = $2 WHERE name = $1",
          ["0025_runtime_hardening", checksums.get("0025_runtime_hardening")],
        );
        await checksumClient.query(
          "DELETE FROM schema_migrations WHERE name = '0010_script_versions'",
        );
        await assert.rejects(
          runMigrations({
            connectionString: targetConnectionString,
            direction: "up",
          }),
          /exact ordered prefix/,
        );
      } finally {
        await checksumClient.end();
      }
    } finally {
      await dropDatabase(targetDatabase);
    }
  },
);

test(
  "migration 0021 rolls back when empty and refuses to destroy kickoff evidence",
  async () => {
    const database = "mediapilot_0021_rollback_guard_test";
    const target = createDatabaseUrl(database);
    await createDatabase(database);

    try {
      await runMigrations({
        connectionString: target,
        direction: "up",
      });
      await rollbackPartialTtsReconciliation(target);
      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0026_reconciled_voice_replay",

      );

      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0025_runtime_hardening",

      );
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0024_qc_thumbnail_production_review",
      );
      assert.equal((await runMigrations({ connectionString: target, direction: "down" })).rolledBack, "0023_voice_asset_runtime");
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0022_production_bootstrap",
      );
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0021_story_approved_kickoff",
      );
      assert.deepEqual(
        (await runMigrations({
          connectionString: target,
          direction: "up",
        })).applied,
        [
          "0021_story_approved_kickoff",
          "0022_production_bootstrap",
          "0023_voice_asset_runtime",
          "0024_qc_thumbnail_production_review",
          "0025_runtime_hardening",
          "0026_reconciled_voice_replay",
          "0027_partial_tts_reconciliation",
          "0028_bounded_second_voice_recovery",
          "0029_audio_quality_silence_bounds",
          "0030_bounded_fourth_voice_recovery",
          "0031_render_variety_recovery",
          "0032_render_video_recovery",
          "0033_render_video_continuation",
          "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
        ],
      );

      const evidence = await seedMigrationKickoffEvidence(
        target,
        false,
      );
      await rollbackPartialTtsReconciliation(target);
      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0026_reconciled_voice_replay",

      );

      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0025_runtime_hardening",

      );
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0024_qc_thumbnail_production_review",
      );
      assert.equal((await runMigrations({ connectionString: target, direction: "down" })).rolledBack, "0023_voice_asset_runtime");
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0022_production_bootstrap",
      );
      await assert.rejects(
        runMigrations({
          connectionString: target,
          direction: "down",
        }),
        /0021 rollback would destroy durable StoryApproved kickoff evidence/,
      );

      const client = new Client({ connectionString: target });
      try {
        await client.connect();
        assert.ok(
          (await readAppliedMigrations(client)).includes(
            "0021_story_approved_kickoff",
          ),
        );
        const receipt = await client.query<{ id: string }>(
          `SELECT id FROM story_approved_kickoff_receipts WHERE id = $1`,
          [evidence.receiptId],
        );
        assert.equal(receipt.rows[0]?.id, evidence.receiptId);
      } finally {
        await client.end();
      }
    } finally {
      await dropDatabase(database);
    }
  },
);

test(
  "migration 0025 rejects contradictory legacy JobAttempt identities before mutation",
  async () => {
    const database = "mediapilot_0025_legacy_preflight_test";
    const target = createDatabaseUrl(database);
    const preRuntimeDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-pre-runtime-"),
    );
    await createDatabase(database);

    try {
      for (const name of expectedMigrations.slice(0, expectedMigrations.indexOf("0025_runtime_hardening"))) {
        for (const direction of ["up", "down"] as const) {
          const fileName = `${name}.${direction}.sql`;
          await copyFile(
            join(defaultMigrationsDirectory, fileName),
            join(preRuntimeDirectory, fileName),
          );
        }
      }
      await runMigrations({
        connectionString: target,
        direction: "up",
        migrationsDirectory: preRuntimeDirectory,
      });
      await seedPilotProfile({ connectionString: target });

      const client = new Client({ connectionString: target });
      try {
        await client.connect();
        await client.query(`
          INSERT INTO production_runs (
            id, workspace_id, story_id, channel_profile_id,
            format_type, status, strategy_version_id,
            template_version_id, requested_by
          ) VALUES (
            '9b000000-0000-4000-8000-000000000001',
            '${PILOT_FIXTURES.workspace.id}',
            '${PILOT_FIXTURES.story.id}',
            '${PILOT_FIXTURES.channelProfile.id}',
            'YOUTUBE_LONG', 'RUNNING',
            '9b000000-0000-4000-8000-000000000011',
            '9b000000-0000-4000-8000-000000000012',
            '${PILOT_FIXTURES.owner.id}'
          );
          INSERT INTO workflow_runs (
            id, workspace_id, workflow_definition_id, production_run_id,
            status, current_stage, correlation_id, started_at
          ) VALUES (
            '9b000000-0000-4000-8000-000000000002',
            '${PILOT_FIXTURES.workspace.id}',
            '${PILOT_FIXTURES.workflowDefinition.id}',
            '9b000000-0000-4000-8000-000000000001',
            'RUNNING', 'editorial.ensure_story',
            '9b000000-0000-4000-8000-000000000003', now()
          );
          UPDATE production_runs
          SET workflow_run_id = '9b000000-0000-4000-8000-000000000002'
          WHERE id = '9b000000-0000-4000-8000-000000000001';
          INSERT INTO step_runs (
            id, workflow_run_id, step_key, status, max_attempts
          ) VALUES (
            '9b000000-0000-4000-8000-000000000004',
            '9b000000-0000-4000-8000-000000000002',
            'editorial.ensure_story', 'QUEUED', 1
          );
          INSERT INTO job_attempts (
            id, step_run_id, job_id, queue_name,
            attempt_number, status, recovery_policy
          ) VALUES
          (
            '9b000000-0000-4000-8000-000000000005',
            '9b000000-0000-4000-8000-000000000004',
            'legacy-duplicate-attempt-a', 'editorial', 1,
            'QUEUED', 'AUTOMATIC'
          ),
          (
            '9b000000-0000-4000-8000-000000000006',
            '9b000000-0000-4000-8000-000000000004',
            'legacy-duplicate-attempt-b', 'editorial', 1,
            'QUEUED', 'AUTOMATIC'
          );
        `);
      } finally {
        await client.end();
      }

      await assert.rejects(
        runMigrations({ connectionString: target, direction: "up" }),
        /Legacy JobAttempt evidence contains duplicate StepRun attempt identities/,
      );
      const preserved = new Client({ connectionString: target });
      try {
        await preserved.connect();
        assert.deepEqual(
          await readAppliedMigrations(preserved),
          expectedMigrations.slice(0, expectedMigrations.indexOf("0025_runtime_hardening")),
        );
        assert.equal(
          (await preserved.query<{ count: string }>(`
            SELECT count(*)::text AS count
            FROM job_attempts
            WHERE step_run_id = '9b000000-0000-4000-8000-000000000004'
          `)).rows[0]?.count,
          "2",
        );
      } finally {
        await preserved.end();
      }
    } finally {
      await rm(preRuntimeDirectory, { recursive: true, force: true });
      await dropDatabase(database);
    }
  },
);

test(
  "migration 0023 rolls back empty, re-upgrades, and protects Asset authority evidence",
  async () => {
    const database = "mediapilot_0023_asset_authority_test";
    const target = createDatabaseUrl(database);
    await createDatabase(database);

    try {
      await runMigrations({ connectionString: target, direction: "up" });
      await rollbackPartialTtsReconciliation(target);
      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0026_reconciled_voice_replay",

      );

      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0025_runtime_hardening",

      );
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0024_qc_thumbnail_production_review",
      );
      assert.equal((await runMigrations({ connectionString: target, direction: "down" })).rolledBack, "0023_voice_asset_runtime");
      assert.deepEqual(
        (await runMigrations({
          connectionString: target,
          direction: "up",
        })).applied,
        [
          "0023_voice_asset_runtime",
          "0024_qc_thumbnail_production_review",
          "0025_runtime_hardening",
          "0026_reconciled_voice_replay",
          "0027_partial_tts_reconciliation",
          "0028_bounded_second_voice_recovery",
          "0029_audio_quality_silence_bounds",
          "0030_bounded_fourth_voice_recovery",
          "0031_render_variety_recovery",
          "0032_render_video_recovery",
          "0033_render_video_continuation",
          "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
        ],
      );
      await seedPilotProfile({ connectionString: target });

      const client = new Client({ connectionString: target });
      try {
        await client.connect();
        await client.query(
          `
            INSERT INTO asset_catalog_versions (
              asset_version_id, asset_id, workspace_id,
              asset_snapshot, tags, entities,
              provenance_complete
            ) VALUES ($1, $2, $3, $4, '[]'::jsonb, '[]'::jsonb, true)
          `,
          [
            "migration-asset-version-1",
            "migration-asset-1",
            PILOT_FIXTURES.workspace.id,
            {
              id: "migration-asset-1",
              workspaceId: PILOT_FIXTURES.workspace.id,
            },
          ],
        );
        const decisionId = "migration-rights-decision-1";
        const decisionHash = "9".repeat(64);
        const useContext = {
          platform: "YOUTUBE",
          territory: "EU",
          transformations: [],
          attributionApplied: true,
        };
        const decisionSnapshot = {
          decisionId,
          decisionHash,
          assetVersionId: "migration-asset-version-1",
          workspaceId: PILOT_FIXTURES.workspace.id,
          channelProfileId: PILOT_FIXTURES.channelProfile.id,
          usePurpose: "RENDER_PLAN_FREEZE",
          useContext,
          evaluatedAt: "2026-08-23T12:00:00.000Z",
        };
        await client.query(
          `
            INSERT INTO asset_catalog_rights_decisions (
              decision_id, asset_version_id, workspace_id,
              channel_profile_id, use_purpose, use_context_snapshot,
              decision_hash, decision_snapshot, evaluated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          `,
          [
            decisionId,
            "migration-asset-version-1",
            PILOT_FIXTURES.workspace.id,
            PILOT_FIXTURES.channelProfile.id,
            "RENDER_PLAN_FREEZE",
            useContext,
            decisionHash,
            decisionSnapshot,
            decisionSnapshot.evaluatedAt,
          ],
        );
        await assert.rejects(
          client.query(
            `UPDATE asset_catalog_versions
             SET provenance_complete = false
             WHERE asset_version_id = $1`,
            ["migration-asset-version-1"],
          ),
          /Asset catalog authority evidence is immutable/,
        );
        await assert.rejects(
          client.query(
            `DELETE FROM asset_catalog_versions
             WHERE asset_version_id = $1`,
            ["migration-asset-version-1"],
          ),
          /Asset catalog authority evidence is immutable/,
        );
        await assert.rejects(
          client.query(
            `UPDATE asset_catalog_rights_decisions
             SET decision_hash = $2
             WHERE decision_id = $1`,
            [decisionId, "8".repeat(64)],
          ),
          /Asset catalog authority evidence is immutable/,
        );
        await assert.rejects(
          client.query(
            `DELETE FROM asset_catalog_rights_decisions
             WHERE decision_id = $1`,
            [decisionId],
          ),
          /Asset catalog authority evidence is immutable/,
        );
        await assert.rejects(
          client.query("TRUNCATE asset_catalog_rights_decisions"),
          /cannot truncate a table referenced in a foreign key constraint/,
        );
        await assert.rejects(
          client.query("TRUNCATE asset_catalog_rights_decisions CASCADE"),
          /Asset catalog authority evidence is immutable/,
        );
        await assert.rejects(
          client.query("TRUNCATE asset_catalog_versions CASCADE"),
          /Asset catalog authority evidence is immutable/,
        );
        const intact = await client.query<{
          versions: string;
          rights: string;
        }>(`
          SELECT
            (SELECT count(*) FROM asset_catalog_versions)::text AS versions,
            (SELECT count(*) FROM asset_catalog_rights_decisions)::text AS rights
        `);
        assert.deepEqual(intact.rows[0], {
          versions: "1",
          rights: "1",
        });
      } finally {
        await client.end();
      }

      await rollbackPartialTtsReconciliation(target);
      assert.equal(
        (await runMigrations({ connectionString: target, direction: "down" })).rolledBack,
        "0026_reconciled_voice_replay",
      );
      assert.equal(
        (await runMigrations({ connectionString: target, direction: "down" })).rolledBack,
        "0025_runtime_hardening",
      );
      assert.equal(
        (await runMigrations({ connectionString: target, direction: "down" })).rolledBack,
        "0024_qc_thumbnail_production_review",
      );
      await assert.rejects(
        runMigrations({ connectionString: target, direction: "down" }),
        /0023 rollback would destroy durable Asset catalog authority evidence/,
      );

      const preserved = new Client({ connectionString: target });
      try {
        await preserved.connect();
        assert.equal(
          (await preserved.query<{ count: string }>(
            "SELECT count(*)::text AS count FROM asset_catalog_versions",
          )).rows[0]?.count,
          "1",
        );
        assert.equal(
          (await preserved.query<{ count: string }>(
            "SELECT count(*)::text AS count FROM asset_catalog_rights_decisions",
          )).rows[0]?.count,
          "1",
        );
        assert.deepEqual(
          await readAppliedMigrations(preserved),
          expectedMigrations.slice(0, expectedMigrations.indexOf("0024_qc_thumbnail_production_review")),
        );
      } finally {
        await preserved.end();
      }
    } finally {
      await dropDatabase(database);
    }
  },
);

test(
  "migration 0022 rolls back when empty and refuses to destroy bootstrap evidence",
  async () => {
    const database = "mediapilot_0022_rollback_guard_test";
    const target = createDatabaseUrl(database);
    await createDatabase(database);

    try {
      await runMigrations({
        connectionString: target,
        direction: "up",
      });
      await rollbackPartialTtsReconciliation(target);
      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0026_reconciled_voice_replay",

      );

      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0025_runtime_hardening",

      );
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0024_qc_thumbnail_production_review",
      );
      assert.equal((await runMigrations({ connectionString: target, direction: "down" })).rolledBack, "0023_voice_asset_runtime");
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0022_production_bootstrap",
      );
      assert.deepEqual(
        (await runMigrations({
          connectionString: target,
          direction: "up",
        })).applied,
        [
          "0022_production_bootstrap",
          "0023_voice_asset_runtime",
          "0024_qc_thumbnail_production_review",
          "0025_runtime_hardening",
          "0026_reconciled_voice_replay",
          "0027_partial_tts_reconciliation",
          "0028_bounded_second_voice_recovery",
          "0029_audio_quality_silence_bounds",
          "0030_bounded_fourth_voice_recovery",
          "0031_render_variety_recovery",
          "0032_render_video_recovery",
          "0033_render_video_continuation",
          "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
        ],
      );

      const evidence = await seedMigrationKickoffEvidence(
        target,
        true,
      );
      assert.ok(evidence.productionRunId);
      await rollbackPartialTtsReconciliation(target);
      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0026_reconciled_voice_replay",

      );

      assert.equal(

        (await runMigrations({

          connectionString: target,

          direction: "down",

        })).rolledBack,

        "0025_runtime_hardening",

      );
      assert.equal(
        (await runMigrations({
          connectionString: target,
          direction: "down",
        })).rolledBack,
        "0024_qc_thumbnail_production_review",
      );
      assert.equal((await runMigrations({ connectionString: target, direction: "down" })).rolledBack, "0023_voice_asset_runtime");
      await assert.rejects(
        runMigrations({
          connectionString: target,
          direction: "down",
        }),
        /0022 rollback would destroy durable production bootstrap evidence/,
      );

      const client = new Client({ connectionString: target });
      try {
        await client.connect();
        assert.ok(
          (await readAppliedMigrations(client)).includes(
            "0022_production_bootstrap",
          ),
        );
        const production = await client.query<{
          kickoff_receipt_id: string;
        }>(
          `
            SELECT kickoff_receipt_id
            FROM production_runs
            WHERE id = $1
          `,
          [evidence.productionRunId],
        );
        assert.equal(
          production.rows[0]?.kickoff_receipt_id,
          evidence.receiptId,
        );
      } finally {
        await client.end();
      }
    } finally {
      await dropDatabase(database);
    }
  },
);

test(
  "migration 0020 preserves truthful history, enforces new freezes and protects rollback evidence",
  async () => {
    const database = "mediapilot_0020_story_freeze_test";
    const preFreezeDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-pre-story-freeze-"),
    );
    const target = createDatabaseUrl(database);
    await createDatabase(database);

    try {
      const preFreezeMigrations = expectedMigrations.slice(
        0,
        expectedMigrations.indexOf("0020_story_authority_freeze"),
      );
      for (const migration of preFreezeMigrations) {
        for (const direction of ["up", "down"] as const) {
          const fileName = `${migration}.${direction}.sql`;
          await copyFile(
            join(defaultMigrationsDirectory, fileName),
            join(preFreezeDirectory, fileName),
          );
        }
      }
      const partial = await runMigrations({
        connectionString: target,
        direction: "up",
        migrationsDirectory: preFreezeDirectory,
      });
      assert.deepEqual(partial.applied, preFreezeMigrations);
      await seedPilotProfile({ connectionString: target });

      const legacy = new Client({ connectionString: target });
      try {
        await legacy.connect();
        await legacy.query(
          `
            UPDATE stories
            SET
              status = 'APPROVED',
              approved_by = $2,
              approved_at = now(),
              version = version + 1
            WHERE id = $1
          `,
          [PILOT_FIXTURES.story.id, PILOT_FIXTURES.owner.id],
        );
      } finally {
        await legacy.end();
      }

      const upgraded = await runMigrations({
        connectionString: target,
        direction: "up",
      });
      assert.deepEqual(upgraded.applied, [
        "0020_story_authority_freeze",
        "0021_story_approved_kickoff",
        "0022_production_bootstrap",
        "0023_voice_asset_runtime",
        "0024_qc_thumbnail_production_review",
        "0025_runtime_hardening",
        "0026_reconciled_voice_replay",
        "0027_partial_tts_reconciliation",
        "0028_bounded_second_voice_recovery",
        "0029_audio_quality_silence_bounds",
        "0030_bounded_fourth_voice_recovery",
        "0031_render_variety_recovery",
        "0032_render_video_recovery",
        "0033_render_video_continuation",
        "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
      ]);
      assert.deepEqual(
        (await runMigrations({
          connectionString: target,
          direction: "up",
        })).applied,
        [],
      );

      const pool = createDatabasePool({
        connectionString: target,
        maxConnections: 4,
      });
      try {
        const stories = new PostgresStoryRepository(pool);
        const historical = await stories.findById(
          PILOT_FIXTURES.workspace.id,
          PILOT_FIXTURES.story.id,
        );
        assert.equal(historical?.status, "APPROVED");
        assert.equal(historical?.frozenStrategyVersionId, null);
        assert.equal(historical?.frozenTemplateVersionId, null);
        await assert.rejects(
          pool.query(
            "UPDATE stories SET updated_at = updated_at WHERE id = $1",
            [PILOT_FIXTURES.story.id],
          ),
          /stories_approval_authority_freeze_valid/i,
        );

        const constraints = await pool.query<{
          conname: string;
          convalidated: boolean;
        }>(
          `
            SELECT conname, convalidated
            FROM pg_constraint
            WHERE conname IN (
              'stories_approval_authority_freeze_valid',
              'stories_frozen_strategy_scope_fk',
              'stories_frozen_template_scope_fk'
            )
            ORDER BY conname
          `,
        );
        assert.deepEqual(constraints.rows, [
          {
            conname: "stories_approval_authority_freeze_valid",
            convalidated: false,
          },
          {
            conname: "stories_frozen_strategy_scope_fk",
            convalidated: true,
          },
          {
            conname: "stories_frozen_template_scope_fk",
            convalidated: true,
          },
        ]);
      } finally {
        await pool.end();
      }

      await rollbackPostStoryFreezeMigrations(target);

      const safeRollback = await runMigrations({
        connectionString: target,
        direction: "down",
      });
      assert.equal(
        safeRollback.rolledBack,
        "0020_story_authority_freeze",
      );
      const reupgrade = await runMigrations({
        connectionString: target,
        direction: "up",
      });
      assert.deepEqual(reupgrade.applied, [
        "0020_story_authority_freeze",
        "0021_story_approved_kickoff",
        "0022_production_bootstrap",
        "0023_voice_asset_runtime",
        "0024_qc_thumbnail_production_review",
        "0025_runtime_hardening",
        "0026_reconciled_voice_replay",
        "0027_partial_tts_reconciliation",
        "0028_bounded_second_voice_recovery",
        "0029_audio_quality_silence_bounds",
        "0030_bounded_fourth_voice_recovery",
        "0031_render_variety_recovery",
        "0032_render_video_recovery",
        "0033_render_video_continuation",
        "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
      ]);

      const evidencePool = createDatabasePool({
        connectionString: target,
        maxConnections: 4,
      });
      try {
        await seedCurrentAuthorityPair(evidencePool, {
          workspaceId: PILOT_FIXTURES.workspace.id,
          channelProfileId: PILOT_FIXTURES.channelProfile.id,
          actorId: PILOT_FIXTURES.owner.id,
          strategyVersionId:
            "84000000-0000-4000-8000-000000000001",
          templateVersionId:
            "84000000-0000-4000-8000-000000000002",
          versionNumber: 1,
        });
        const newStoryId =
          "84000000-0000-4000-8000-000000000003";
        await evidencePool.query(
          `
            INSERT INTO stories (
              id, workspace_id, channel_profile_id, title, angle,
              promise, why_now, viewer_value, audience, summary,
              status, risk_level
            )
            SELECT
              $1, workspace_id, channel_profile_id, title, angle,
              promise, why_now, viewer_value, audience, summary,
              'READY_FOR_REVIEW', risk_level
            FROM stories
            WHERE id = $2
          `,
          [newStoryId, PILOT_FIXTURES.story.id],
        );
        await evidencePool.query(
          `
            INSERT INTO story_sources (
              story_id, source_item_id, role, verified_at, verified_by
            )
            SELECT $1, source_item_id, role, verified_at, verified_by
            FROM story_sources
            WHERE story_id = $2
          `,
          [newStoryId, PILOT_FIXTURES.story.id],
        );
        await evidencePool.query(
          `
            INSERT INTO story_facts (
              id, story_id, statement, fact_type, confidence,
              status, source_refs
            )
            SELECT
              gen_random_uuid(), $1, statement, fact_type,
              confidence, status, source_refs
            FROM story_facts
            WHERE story_id = $2
          `,
          [newStoryId, PILOT_FIXTURES.story.id],
        );
        const approved = await new PostgresStoryRepository(
          evidencePool,
        ).approve({
          storyId: newStoryId,
          workspaceId: PILOT_FIXTURES.workspace.id,
          approvedBy: PILOT_FIXTURES.owner.id,
          expectedVersion: 1,
          correlationId:
            "84000000-0000-4000-8000-000000000004",
        });
        assert.equal(
          approved.frozenStrategyVersionId,
          "84000000-0000-4000-8000-000000000001",
        );
        assert.equal(
          approved.frozenTemplateVersionId,
          "84000000-0000-4000-8000-000000000002",
        );
      } finally {
        await evidencePool.end();
      }

      await rollbackPostStoryFreezeMigrations(target);

      await assert.rejects(
        runMigrations({
          connectionString: target,
          direction: "down",
        }),
        /would destroy Story authority freeze evidence/i,
      );
      const preserved = new Client({ connectionString: target });
      try {
        await preserved.connect();
        assert.deepEqual(
          await readAppliedMigrations(preserved),
          expectedMigrations.slice(0, expectedMigrations.indexOf("0021_story_approved_kickoff")),
        );
      } finally {
        await preserved.end();
      }
    } finally {
      await rm(preFreezeDirectory, { recursive: true, force: true });
      await dropDatabase(database);
    }
  },
);

test("migration 0018 has an idempotent upgrade, complete rollback, and repeatable re-upgrade", async () => {
  const database = "mediapilot_0018_matrix_test";
  await createDatabase(database);
  const target = createDatabaseUrl(database);
  try {
    const initial = await runMigrations({ connectionString: target, direction: "up" });
    assert.deepEqual(initial.applied, expectedMigrations);
    await rollbackPostStoryFreezeMigrations(target);

    const storyFreezeRollback = await runMigrations({
      connectionString: target,
      direction: "down",
    });
    assert.equal(
      storyFreezeRollback.rolledBack,
      "0020_story_authority_freeze",
    );
    const authorityRollback = await runMigrations({
      connectionString: target,
      direction: "down",
    });
    assert.equal(
      authorityRollback.rolledBack,
      "0019_authority_versions",
    );
    const rollback = await runMigrations({ connectionString: target, direction: "down" });
    assert.equal(rollback.rolledBack, "0018_render_plan_freeze");

    const client = new Client({ connectionString: target });
    try {
      await client.connect();
      const absent = await client.query<{ table_name: string | null; function_name: string | null }>(`
        SELECT
          to_regclass('public.render_plan_freeze_snapshots')::text AS table_name,
          to_regprocedure('public.reject_render_plan_freeze_mutation_0018()')::text AS function_name
      `);
      assert.deepEqual(absent.rows[0], { table_name: null, function_name: null });
    } finally {
      await client.end();
    }

    const reupgrade = await runMigrations({ connectionString: target, direction: "up" });
    assert.deepEqual(
      reupgrade.applied,
      expectedMigrations.slice(
        expectedMigrations.indexOf("0018_render_plan_freeze"),
      ),
    );
    const idempotent = await runMigrations({ connectionString: target, direction: "up" });
    assert.deepEqual(idempotent.applied, []);
    await seedPilotProfile({ connectionString: target });

    const upgraded = new Client({ connectionString: target });
    try {
      await upgraded.connect();
      const present = await upgraded.query<{ table_name: string | null; function_name: string | null }>(`
        SELECT
          to_regclass('public.render_plan_freeze_snapshots')::text AS table_name,
          to_regprocedure('public.reject_render_plan_freeze_mutation_0018()')::text AS function_name
      `);
      assert.deepEqual(present.rows[0], {
        table_name: "render_plan_freeze_snapshots",
        function_name: "reject_render_plan_freeze_mutation_0018()",
      });
      const runId = "81000000-0000-4000-8000-000000000004";
      await upgraded.query(
        `INSERT INTO production_runs (
          id, workspace_id, channel_profile_id, story_id, format_type, status,
          strategy_version_id, template_version_id, requested_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,'YOUTUBE_LONG','COMPLETED',$5,$6,$7,$8,$8)`,
        [runId, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.channelProfile.id, PILOT_FIXTURES.story.id,
          "81000000-0000-4000-8000-000000000005", "81000000-0000-4000-8000-000000000006", PILOT_FIXTURES.owner.id, "2099-08-04T10:00:02.000Z"],
      );
      type FreezeRow = Readonly<{ workspaceId: string; channelProfileId: string; storyId: string; renderPlanId: string; productionRunId: string; freezeIdentity: string; sourceHash: string; frozenHash: string; varietyHash: string; freezeHash: string; snapshot?: Record<string, unknown> }>;
      const base: FreezeRow = {
        workspaceId: PILOT_FIXTURES.workspace.id, channelProfileId: PILOT_FIXTURES.channelProfile.id, storyId: PILOT_FIXTURES.story.id,
        renderPlanId: "migration-0018-plan", productionRunId: runId, freezeIdentity: "1".repeat(64), sourceHash: "2".repeat(64),
        frozenHash: "3".repeat(64), varietyHash: "4".repeat(64), freezeHash: "5".repeat(64),
      };
      const insertFreeze = async (overrides: Partial<FreezeRow> = {}, snapshotOverrides: Record<string, unknown> = {}): Promise<void> => {
        const row = { ...base, ...overrides };
        const snapshot = row.snapshot ?? {
          schemaVersion: "render-plan-freeze.v1", workspaceId: row.workspaceId, channelProfileId: row.channelProfileId, storyId: row.storyId,
          renderPlanId: row.renderPlanId, productionRunId: row.productionRunId, renderPlanVersionNumber: 1,
          sourceRenderPlanContentHash: row.sourceHash, frozenRenderPlanContentHash: row.frozenHash, varietyReportContentHash: row.varietyHash,
          freezeIdentity: row.freezeIdentity, freezeContentHash: row.freezeHash, frozenAt: "2099-08-04T10:00:02.000Z",
          sourceRenderPlan: {}, frozenRenderPlan: {}, varietyReport: {}, sceneSelections: [], historicalCorpus: [], assets: [], expectedUsageLedgerEntries: [],
          ...snapshotOverrides,
        };
        await upgraded.query(
          `INSERT INTO render_plan_freeze_snapshots (
            workspace_id, channel_profile_id, story_id, render_plan_id, production_run_id, render_plan_version_number,
            source_render_plan_content_hash, frozen_render_plan_content_hash, variety_report_content_hash,
            freeze_identity, freeze_content_hash, frozen_at, snapshot
          ) VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
          [row.workspaceId, row.channelProfileId, row.storyId, row.renderPlanId, row.productionRunId, row.sourceHash, row.frozenHash, row.varietyHash, row.freezeIdentity, row.freezeHash, "2099-08-04T10:00:02.000Z", JSON.stringify(snapshot)],
        );
      };
      await insertFreeze();
      await assert.rejects(() => insertFreeze({ freezeIdentity: "6".repeat(64), freezeHash: "7".repeat(64) }), /render_plan_freeze_snapshots_pkey/i);
      await assert.rejects(() => insertFreeze({ renderPlanId: "migration-0018-plan-2", freezeHash: "7".repeat(64) }), /render_plan_freeze_identity_unique/i);
      await assert.rejects(() => insertFreeze({ renderPlanId: "scope-channel", freezeIdentity: "6".repeat(64), freezeHash: "7".repeat(64), channelProfileId: "00000000-0000-4000-8000-000000000099" }), /render_plan_freeze_channel_scope_fk/i);
      await assert.rejects(() => insertFreeze({ renderPlanId: "scope-story", freezeIdentity: "6".repeat(64), freezeHash: "7".repeat(64), storyId: "00000000-0000-4000-8000-000000000099" }), /render_plan_freeze_story_scope_fk/i);
      await assert.rejects(() => insertFreeze({ renderPlanId: "scope-run", freezeIdentity: "6".repeat(64), freezeHash: "7".repeat(64), productionRunId: "00000000-0000-4000-8000-000000000099" }), /render_plan_freeze_production_scope_fk/i);
      await assert.rejects(() => insertFreeze({ renderPlanId: "bad-hash", freezeIdentity: "6".repeat(64), sourceHash: "bad", freezeHash: "7".repeat(64) }), /render_plan_freeze_hashes_valid/i);
      const missing = { schemaVersion: "render-plan-freeze.v1" };
      await assert.rejects(() => insertFreeze({ renderPlanId: "missing-key", freezeIdentity: "6".repeat(64), freezeHash: "7".repeat(64), snapshot: missing }), /render_plan_freeze_snapshot_valid/i);
      await assert.rejects(() => insertFreeze({ renderPlanId: "divergent-snapshot", freezeIdentity: "6".repeat(64), freezeHash: "7".repeat(64) }, { workspaceId: "00000000-0000-4000-8000-000000000099" }), /render_plan_freeze_snapshot_valid/i);
      await assert.rejects(() => upgraded.query("UPDATE render_plan_freeze_snapshots SET frozen_at = frozen_at"), /immutable/i);
      await assert.rejects(() => upgraded.query("DELETE FROM render_plan_freeze_snapshots"), /immutable/i);
      await assert.rejects(() => upgraded.query("TRUNCATE render_plan_freeze_snapshots"), /immutable/i);
    } finally {
      await upgraded.end();
    }
  } finally {
    await dropDatabase(database);
  }
});

test(
  "migration 0019 enforces authority lifecycle, current publication and non-destructive rollback",
  async () => {
    const database = "mediapilot_0019_matrix_test";
    await createDatabase(database);
    const target = createDatabaseUrl(database);

    const strategyVersionId =
      "82000000-0000-4000-8000-000000000001";
    const secondStrategyVersionId =
      "82000000-0000-4000-8000-000000000002";
    const templateVersionId =
      "82000000-0000-4000-8000-000000000003";
    const strategyHash = "a".repeat(64);
    const templateHash = "b".repeat(64);
    const createdAt = "2099-08-05T08:00:00.000Z";
    const publishedAt = "2099-08-05T09:00:00.000Z";

    const strategySnapshot = (
      id: string,
      versionNumber: number,
      status: "DRAFT" | "PUBLISHED" | "RETIRED",
    ): Record<string, unknown> => ({
      schemaVersion: "strategy-version.v1",
      strategyVersionId: id,
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      versionNumber,
      status,
      content: {
        editorialLanguage: "fr-FR",
        targetAudience: "Supporters francophones",
        editorialPromise: "Une analyse sourcÃƒÆ’Ã‚Â©e et originale.",
        contentPillars: ["Analyse"],
        editorialStyle: "Clair et factuel",
        editorialConstraints: ["Citer les sources"],
      },
      contentHash: strategyHash,
      createdAt,
      createdBy: "editorial-owner",
      publishedAt: status === "DRAFT" ? null : publishedAt,
      publishedBy: status === "DRAFT" ? null : "human-reviewer",
    });

    const templateContent = (
      status: "DRAFT" | "PUBLISHED" | "RETIRED",
    ): Record<string, unknown> => ({
      schemaVersion: "template-version.v1",
      templateVersionId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      versionNumber: 1,
      templateVersion: "1.0.0",
      status,
      canvas: {
        width: 1920,
        height: 1080,
        aspectRatio: "16:9",
      },
      duration: {
        formatClass: "STANDARD",
        minimumDesiredMs: 510_000,
        targetMs: 555_000,
        maximumDesiredMs: 600_000,
        audioMasterAuthoritative: true,
      },
      maximumConcurrentAssets: 4,
      zones: [],
      contentHash: templateHash,
      createdAt,
      publishedAt: status === "DRAFT" ? null : publishedAt,
      publishedBy: status === "DRAFT" ? null : "human-reviewer",
    });

    const templateSnapshot = (
      status: "DRAFT" | "PUBLISHED" | "RETIRED",
    ): Record<string, unknown> => ({
      schemaVersion: "template-version-authority.v1",
      templateVersionId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      versionNumber: 1,
      status,
      content: templateContent(status),
      contentHash: templateHash,
      createdAt,
      createdBy: "template-owner",
      publishedAt: status === "DRAFT" ? null : publishedAt,
      publishedBy: status === "DRAFT" ? null : "human-reviewer",
    });

    try {
      const initial = await runMigrations({
        connectionString: target,
        direction: "up",
      });
      assert.deepEqual(initial.applied, expectedMigrations);

      const structural = new Client({ connectionString: target });
      try {
        await structural.connect();
        const state = await structural.query<{
          strategy_table: string | null;
          template_table: string | null;
          generated_columns: string;
        }>(`
          SELECT
            to_regclass('public.strategy_versions')::text
              AS strategy_table,
            to_regclass('public.template_versions')::text
              AS template_table,
            (
              SELECT count(*)::text
              FROM information_schema.columns
              WHERE table_schema = 'public'
                AND table_name = 'channel_profiles'
                AND column_name IN (
                  'current_strategy_version_status',
                  'current_template_version_status'
                )
                AND is_generated = 'ALWAYS'
            ) AS generated_columns
        `);
        assert.deepEqual(state.rows[0], {
          strategy_table: "strategy_versions",
          template_table: "template_versions",
          generated_columns: "2",
        });
      } finally {
        await structural.end();
      }

      await rollbackPostStoryFreezeMigrations(target);

      const storyFreezeRollback = await runMigrations({
        connectionString: target,
        direction: "down",
      });
      assert.equal(
        storyFreezeRollback.rolledBack,
        "0020_story_authority_freeze",
      );
      const rollback = await runMigrations({
        connectionString: target,
        direction: "down",
      });
      assert.equal(rollback.rolledBack, "0019_authority_versions");

      const rolledBack = new Client({ connectionString: target });
      try {
        await rolledBack.connect();
        const state = await rolledBack.query<{
          strategy_table: string | null;
          template_table: string | null;
          generated_columns: string;
          original_columns: string;
        }>(`
          SELECT
            to_regclass('public.strategy_versions')::text
              AS strategy_table,
            to_regclass('public.template_versions')::text
              AS template_table,
            (
              SELECT count(*)::text
              FROM information_schema.columns
              WHERE table_schema = 'public'
                AND table_name = 'channel_profiles'
                AND column_name IN (
                  'current_strategy_version_status',
                  'current_template_version_status'
                )
            ) AS generated_columns,
            (
              SELECT count(*)::text
              FROM information_schema.columns
              WHERE table_schema = 'public'
                AND table_name = 'channel_profiles'
                AND column_name IN (
                  'current_strategy_version_id',
                  'current_template_version_id'
                )
            ) AS original_columns
        `);
        assert.deepEqual(state.rows[0], {
          strategy_table: null,
          template_table: null,
          generated_columns: "0",
          original_columns: "2",
        });
        assert.deepEqual(
          await readAppliedMigrations(rolledBack),
          expectedMigrations.slice(0, expectedMigrations.indexOf("0019_authority_versions")),
        );
      } finally {
        await rolledBack.end();
      }

      const reupgrade = await runMigrations({
        connectionString: target,
        direction: "up",
      });
      assert.deepEqual(reupgrade.applied, [
        "0019_authority_versions",
        "0020_story_authority_freeze",
        "0021_story_approved_kickoff",
        "0022_production_bootstrap",
        "0023_voice_asset_runtime",
        "0024_qc_thumbnail_production_review",
        "0025_runtime_hardening",
        "0026_reconciled_voice_replay",
        "0027_partial_tts_reconciliation",
        "0028_bounded_second_voice_recovery",
        "0029_audio_quality_silence_bounds",
        "0030_bounded_fourth_voice_recovery",
        "0031_render_variety_recovery",
        "0032_render_video_recovery",
        "0033_render_video_continuation",
        "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
      ]);
      const idempotent = await runMigrations({
        connectionString: target,
        direction: "up",
      });
      assert.deepEqual(idempotent.applied, []);

      const emptyTruncate = new Client({ connectionString: target });
      try {
        await emptyTruncate.connect();
        await emptyTruncate.query(
          "TRUNCATE strategy_versions, template_versions CASCADE",
        );
        await emptyTruncate.query(`
          CREATE TEMP TABLE authority_truncate_probe_0019 (
            id integer NOT NULL
          );
          CREATE TRIGGER authority_truncate_probe_guard_0019
          BEFORE TRUNCATE ON authority_truncate_probe_0019
          FOR EACH STATEMENT
          EXECUTE FUNCTION reject_nonempty_authority_truncate_0019();
          INSERT INTO authority_truncate_probe_0019 (id) VALUES (1);
          DELETE FROM authority_truncate_probe_0019;
        `);
        await emptyTruncate.query("TRUNCATE authority_truncate_probe_0019");
      } finally {
        await emptyTruncate.end();
      }

      await seedPilotProfile({ connectionString: target });

      const authority = new Client({ connectionString: target });
      try {
        await authority.connect();
        await authority.query(
          `
            INSERT INTO strategy_versions (
              id, workspace_id, channel_profile_id, version_number,
              status, schema_version, content_hash, snapshot,
              created_at, created_by, published_at, published_by
            ) VALUES (
              $1, $2, $3, 1, 'DRAFT', 'strategy-version.v1',
              $4, $5::jsonb, $6, 'editorial-owner', NULL, NULL
            )
          `,
          [
            strategyVersionId,
            PILOT_FIXTURES.workspace.id,
            PILOT_FIXTURES.channelProfile.id,
            strategyHash,
            JSON.stringify(
              strategySnapshot(strategyVersionId, 1, "DRAFT"),
            ),
            createdAt,
          ],
        );

        await assert.rejects(
          authority.query(
            `
              INSERT INTO strategy_versions (
                id, workspace_id, channel_profile_id, version_number,
                status, schema_version, content_hash, snapshot,
                created_at, created_by, published_at, published_by
              ) VALUES (
                $1, $2, $3, 2, 'DRAFT', 'strategy-version.v1',
                $4, $5::jsonb, $6, 'editorial-owner', NULL, NULL
              )
            `,
            [
              secondStrategyVersionId,
              PILOT_FIXTURES.workspace.id,
              PILOT_FIXTURES.channelProfile.id,
              strategyHash,
              JSON.stringify({
                ...strategySnapshot(
                  secondStrategyVersionId,
                  2,
                  "DRAFT",
                ),
                unexpected: true,
              }),
              createdAt,
            ],
          ),
          /strategy_versions_snapshot_valid/i,
        );

        await authority.query(
          `
            INSERT INTO strategy_versions (
              id, workspace_id, channel_profile_id, version_number,
              status, schema_version, content_hash, snapshot,
              created_at, created_by, published_at, published_by
            ) VALUES (
              $1, $2, $3, 2, 'DRAFT', 'strategy-version.v1',
              $4, $5::jsonb, $6, 'editorial-owner', NULL, NULL
            )
          `,
          [
            secondStrategyVersionId,
            PILOT_FIXTURES.workspace.id,
            PILOT_FIXTURES.channelProfile.id,
            strategyHash,
            JSON.stringify(
              strategySnapshot(secondStrategyVersionId, 2, "DRAFT"),
            ),
            createdAt,
          ],
        );
        await authority.query(
          "DELETE FROM strategy_versions WHERE id = $1",
          [secondStrategyVersionId],
        );

        await authority.query(
          `
            UPDATE strategy_versions
            SET status = 'PUBLISHED',
              snapshot = $2::jsonb,
              published_at = $3,
              published_by = 'human-reviewer'
            WHERE id = $1
          `,
          [
            strategyVersionId,
            JSON.stringify(
              strategySnapshot(strategyVersionId, 1, "PUBLISHED"),
            ),
            publishedAt,
          ],
        );
        await authority.query(
          `
            UPDATE channel_profiles
            SET current_strategy_version_id = $2
            WHERE id = $1
          `,
          [PILOT_FIXTURES.channelProfile.id, strategyVersionId],
        );

        await assert.rejects(
          authority.query(
            `
              UPDATE strategy_versions
              SET status = 'RETIRED', snapshot = $2::jsonb
              WHERE id = $1
            `,
            [
              strategyVersionId,
              JSON.stringify(
                strategySnapshot(strategyVersionId, 1, "RETIRED"),
              ),
            ],
          ),
          /channel_profiles_current_strategy_version_fk_0019/i,
        );

        await authority.query(
          `
            UPDATE channel_profiles
            SET current_strategy_version_id = NULL
            WHERE id = $1
          `,
          [PILOT_FIXTURES.channelProfile.id],
        );
        await authority.query(
          `
            UPDATE strategy_versions
            SET status = 'RETIRED', snapshot = $2::jsonb
            WHERE id = $1
          `,
          [
            strategyVersionId,
            JSON.stringify(
              strategySnapshot(strategyVersionId, 1, "RETIRED"),
            ),
          ],
        );
        await assert.rejects(
          authority.query(
            "DELETE FROM strategy_versions WHERE id = $1",
            [strategyVersionId],
          ),
          /cannot be deleted/i,
        );

        await authority.query(
          `
            INSERT INTO template_versions (
              id, workspace_id, channel_profile_id, version_number,
              status, schema_version, content_hash, snapshot,
              created_at, created_by, published_at, published_by
            ) VALUES (
              $1, $2, $3, 1, 'DRAFT',
              'template-version-authority.v1', $4, $5::jsonb,
              $6, 'template-owner', NULL, NULL
            )
          `,
          [
            templateVersionId,
            PILOT_FIXTURES.workspace.id,
            PILOT_FIXTURES.channelProfile.id,
            templateHash,
            JSON.stringify(templateSnapshot("DRAFT")),
            createdAt,
          ],
        );

        await assert.rejects(
          authority.query(
            `
              UPDATE channel_profiles
              SET current_template_version_id = $2
              WHERE id = $1
            `,
            [PILOT_FIXTURES.channelProfile.id, templateVersionId],
          ),
          /channel_profiles_current_template_version_fk_0019/i,
        );

        await authority.query(
          `
            UPDATE template_versions
            SET status = 'PUBLISHED',
              snapshot = $2::jsonb,
              published_at = $3,
              published_by = 'human-reviewer'
            WHERE id = $1
          `,
          [
            templateVersionId,
            JSON.stringify(templateSnapshot("PUBLISHED")),
            publishedAt,
          ],
        );
        await authority.query(
          `
            UPDATE channel_profiles
            SET current_template_version_id = $2
            WHERE id = $1
          `,
          [PILOT_FIXTURES.channelProfile.id, templateVersionId],
        );

        await assert.rejects(
          authority.query("TRUNCATE strategy_versions CASCADE"),
          /cannot be truncated/i,
        );
        await assert.rejects(
          authority.query("TRUNCATE template_versions CASCADE"),
          /cannot be truncated/i,
        );
      } finally {
        await authority.end();
      }

      await rollbackPostStoryFreezeMigrations(target);

      const storyFreezeRollbackWithAuthorityData = await runMigrations({
        connectionString: target,
        direction: "down",
      });
      assert.equal(
        storyFreezeRollbackWithAuthorityData.rolledBack,
        "0020_story_authority_freeze",
      );
      await assert.rejects(
        runMigrations({
          connectionString: target,
          direction: "down",
        }),
        /Cannot roll back migration 0019 while authority data or current pointers exist/i,
      );
      const storyFreezeReupgrade = await runMigrations({
        connectionString: target,
        direction: "up",
      });
      assert.deepEqual(storyFreezeReupgrade.applied, [
        "0020_story_authority_freeze",
        "0021_story_approved_kickoff",
        "0022_production_bootstrap",
        "0023_voice_asset_runtime",
        "0024_qc_thumbnail_production_review",
        "0025_runtime_hardening",
        "0026_reconciled_voice_replay",
        "0027_partial_tts_reconciliation",
        "0028_bounded_second_voice_recovery",
        "0029_audio_quality_silence_bounds",
        "0030_bounded_fourth_voice_recovery",
        "0031_render_variety_recovery",
        "0032_render_video_recovery",
        "0033_render_video_continuation",
        "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
      ]);

      const preserved = new Client({ connectionString: target });
      try {
        await preserved.connect();
        assert.deepEqual(
          await readAppliedMigrations(preserved),
          expectedMigrations,
        );
        const state = await preserved.query<{
          strategy_count: string;
          template_count: string;
          current_template_version_id: string | null;
        }>(`
          SELECT
            (SELECT count(*) FROM strategy_versions)::text
              AS strategy_count,
            (SELECT count(*) FROM template_versions)::text
              AS template_count,
            current_template_version_id::text
              AS current_template_version_id
          FROM channel_profiles
          WHERE id = '${PILOT_FIXTURES.channelProfile.id}'
        `);
        assert.deepEqual(state.rows[0], {
          strategy_count: "1",
          template_count: "1",
          current_template_version_id: templateVersionId,
        });
      } finally {
        await preserved.end();
      }
    } finally {
      await dropDatabase(database);
    }
  },
);

test(
  "migration 0019 rejects legacy current pointers atomically",
  async () => {
    const database = "mediapilot_0019_legacy_pointer_test";
    const preAuthorityDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-pre-authorities-"),
    );
    await createDatabase(database);
    const target = createDatabaseUrl(database);

    try {
      const preAuthorityMigrations = expectedMigrations.slice(
        0,
        expectedMigrations.indexOf("0019_authority_versions"),
      );
      for (const migration of preAuthorityMigrations) {
        for (const direction of ["up", "down"] as const) {
          const fileName = `${migration}.${direction}.sql`;
          await copyFile(
            join(defaultMigrationsDirectory, fileName),
            join(preAuthorityDirectory, fileName),
          );
        }
      }

      const partial = await runMigrations({
        connectionString: target,
        direction: "up",
        migrationsDirectory: preAuthorityDirectory,
      });
      assert.deepEqual(partial.applied, preAuthorityMigrations);

      const legacy = new Client({ connectionString: target });
      try {
        await legacy.connect();
        await legacy.query(`
          INSERT INTO workspaces (
            id, name, slug, status, default_timezone
          ) VALUES (
            '83000000-0000-4000-8000-000000000001',
            'Legacy authority workspace',
            'legacy-authority-workspace', 'ACTIVE', 'UTC'
          );

          INSERT INTO channel_profiles (
            id, workspace_id, name, slug, niche, language,
            timezone, status, current_strategy_version_id,
            current_template_version_id
          ) VALUES (
            '83000000-0000-4000-8000-000000000002',
            '83000000-0000-4000-8000-000000000001',
            'Legacy authority channel', 'legacy-authority-channel',
            'Test', 'fr', 'UTC', 'ACTIVE',
            '83000000-0000-4000-8000-000000000003',
            '83000000-0000-4000-8000-000000000004'
          );
        `);
      } finally {
        await legacy.end();
      }

      await assert.rejects(
        runMigrations({ connectionString: target, direction: "up" }),
        /legacy current authority pointers to be NULL/i,
      );

      const verification = new Client({ connectionString: target });
      try {
        await verification.connect();
        assert.deepEqual(
          await readAppliedMigrations(verification),
          preAuthorityMigrations,
        );
        const state = await verification.query<{
          strategy_table: string | null;
          template_table: string | null;
          generated_columns: string;
          current_strategy_version_id: string | null;
          current_template_version_id: string | null;
        }>(`
          SELECT
            to_regclass('public.strategy_versions')::text
              AS strategy_table,
            to_regclass('public.template_versions')::text
              AS template_table,
            (
              SELECT count(*)::text
              FROM information_schema.columns
              WHERE table_schema = 'public'
                AND table_name = 'channel_profiles'
                AND column_name IN (
                  'current_strategy_version_status',
                  'current_template_version_status'
                )
            ) AS generated_columns,
            current_strategy_version_id::text,
            current_template_version_id::text
          FROM channel_profiles
          WHERE id = '83000000-0000-4000-8000-000000000002'
        `);
        assert.deepEqual(state.rows[0], {
          strategy_table: null,
          template_table: null,
          generated_columns: "0",
          current_strategy_version_id:
            "83000000-0000-4000-8000-000000000003",
          current_template_version_id:
            "83000000-0000-4000-8000-000000000004",
        });
      } finally {
        await verification.end();
      }
    } finally {
      await rm(preAuthorityDirectory, {
        recursive: true,
        force: true,
      });
      await dropDatabase(database);
    }
  },
);

test(
  "business DLQ rollback preserves S4-006 rows and audit history",
  async () => {
    const targetDatabase =
      "mediapilot_migrations_dlq_data_test";

    await createDatabase(targetDatabase);

    const targetConnectionString =
      createDatabaseUrl(targetDatabase);

    try {
      await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      await seedPilotProfile({
        connectionString: targetConnectionString,
      });

      const client = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await client.connect();
        await client.query(`
          INSERT INTO production_runs (
            id, workspace_id, story_id, channel_profile_id,
            format_type, status, strategy_version_id,
            template_version_id, requested_by
          ) VALUES (
            '81000000-0000-4000-8000-000000000001',
            '${PILOT_FIXTURES.workspace.id}',
            '${PILOT_FIXTURES.story.id}',
            '${PILOT_FIXTURES.channelProfile.id}',
            'YOUTUBE_LONG', 'RUNNING',
            '81000000-0000-4000-8000-000000000002',
            '81000000-0000-4000-8000-000000000003',
            '${PILOT_FIXTURES.owner.id}'
          );

          INSERT INTO workflow_runs (
            id, workspace_id, workflow_definition_id,
            production_run_id, status, current_stage,
            correlation_id, started_at
          ) VALUES (
            '81000000-0000-4000-8000-000000000004',
            '${PILOT_FIXTURES.workspace.id}',
            '${PILOT_FIXTURES.workflowDefinition.id}',
            '81000000-0000-4000-8000-000000000001',
            'RUNNING', 'render.video',
            '81000000-0000-4000-8000-000000000005',
            now()
          );

          UPDATE production_runs
          SET workflow_run_id =
            '81000000-0000-4000-8000-000000000004'
          WHERE id =
            '81000000-0000-4000-8000-000000000001';

          INSERT INTO step_runs (
            id, workflow_run_id, step_key, status,
            attempt_count, max_attempts, manual_retry_count,
            max_manual_retries,
            error_code, error_details, started_at,
            finished_at
          ) VALUES
          (
            '81000000-0000-4000-8000-000000000006',
            '81000000-0000-4000-8000-000000000004',
            'render.failed', 'FAILED', 3, 3, 2, 2,
            'MPF-RENDER-001',
            '{"classification":"TRANSIENT","retryable":false}'::jsonb,
            now(), now()
          ),
          (
            '81000000-0000-4000-8000-000000000007',
            '81000000-0000-4000-8000-000000000004',
            'render.blocked', 'BLOCKED', 1, 3, 1, 1,
            'MPF-RENDER-002',
            '{"classification":"PERMANENT","retryable":false}'::jsonb,
            now(), now()
          ),
          (
            '81000000-0000-4000-8000-000000000008',
            '81000000-0000-4000-8000-000000000004',
            'render.pending_manual', 'QUEUED', 3, 3, 1, 1,
            NULL, '{"manualRetryPending":true}'::jsonb,
            NULL, NULL
          );

          INSERT INTO audit_logs (
            id, workspace_id, actor_type, actor_id,
            action, resource_type, resource_id,
            correlation_id, before_summary, after_summary
          ) VALUES (
            '81000000-0000-4000-8000-000000000009',
            '${PILOT_FIXTURES.workspace.id}',
            'USER', '${PILOT_FIXTURES.owner.id}',
            'STEP_RETRY_REQUESTED', 'STEP_RUN',
            '81000000-0000-4000-8000-000000000008',
            '81000000-0000-4000-8000-000000000005',
            '{"status":"FAILED"}'::jsonb,
            '{"status":"QUEUED"}'::jsonb
          );
        `);
        await pinLegacyThumbnailMigrationFixture(client, "81000000-0000-4000-8000-000000000001");
      } finally {
        await client.end();
      }

      await rollbackPostStoryFreezeMigrations(
        targetConnectionString,
      );

      const storyFreezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        storyFreezeRollback.rolledBack,
        "0020_story_authority_freeze",
      );
      const authorityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        authorityRollback.rolledBack,
        "0019_authority_versions",
      );

      const freezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(freezeRollback.rolledBack, "0018_render_plan_freeze");

      const gcRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(gcRollback.rolledBack, "0017_asset_retention_gc");
      const usageRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(usageRollback.rolledBack, "0016_asset_usage_ledger");
      const ttsRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        ttsRollback.rolledBack,
        "0015_tts_cost_ledger_quota",
      );

      const qualityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        qualityRollback.rolledBack,
        "0014_audio_quality_assessments",
      );

      const timingRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        timingRollback.rolledBack,
        "0013_narrative_timing",
      );

      const audioMasterRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        audioMasterRollback.rolledBack,
        "0012_audio_master_artifacts",
      );

      const providerRunsRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        providerRunsRollback.rolledBack,
        "0011_provider_runs_costs",
      );

      const scriptRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(scriptRollback.rolledBack, "0010_script_versions");

      const contextRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        contextRollback.rolledBack,
        "0009_story_context",
      );

      const promptsRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        promptsRollback.rolledBack,
        "0008_prompts",
      );

      const recoveryRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        recoveryRollback.rolledBack,
        "0007_job_recovery",
      );

      const rollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(rollback.rolledBack, "0006_business_dlq");

      const verification = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await verification.connect();

        const rows = await verification.query<{
          step_key: string;
          status: string;
          attempt_count: number;
          max_attempts: number;
          error_code: string | null;
        }>(`
          SELECT step_key, status, attempt_count,
            max_attempts, error_code
          FROM step_runs
          WHERE workflow_run_id =
            '81000000-0000-4000-8000-000000000004'
          ORDER BY step_key
        `);

        assert.deepEqual(rows.rows, [
          {
            step_key: "render.blocked",
            status: "FAILED",
            attempt_count: 1,
            max_attempts: 3,
            error_code: "MPF-RENDER-002",
          },
          {
            step_key: "render.failed",
            status: "FAILED",
            attempt_count: 3,
            max_attempts: 3,
            error_code: "MPF-RENDER-001",
          },
          {
            step_key: "render.pending_manual",
            status: "QUEUED",
            attempt_count: 3,
            max_attempts: 4,
            error_code: null,
          },
        ]);

        const audit = await verification.query<{
          count: string;
        }>(`
          SELECT count(*)::text AS count
          FROM audit_logs
          WHERE action = 'STEP_RETRY_REQUESTED'
        `);
        assert.equal(audit.rows[0]?.count, "1");
      } finally {
        await verification.end();
      }

      const reupgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      assert.deepEqual(
        reupgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0006_business_dlq"),
        ),
      );

      const reupgraded = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await reupgraded.connect();
        const state = await reupgraded.query<{
          count: string;
          manual_retry_total: string;
        }>(`
          SELECT
            count(*)::text AS count,
            sum(manual_retry_count)::text AS manual_retry_total
          FROM step_runs
          WHERE workflow_run_id =
            '81000000-0000-4000-8000-000000000004'
        `);

        assert.deepEqual(state.rows[0], {
          count: "3",
          manual_retry_total: "0",
        });
      } finally {
        await reupgraded.end();
      }
    } finally {
      await dropDatabase(targetDatabase);
    }
  },
);

test(
  "existing partially migrated database preserves its data during upgrade",
  async () => {
    const targetDatabase =
      "mediapilot_migrations_existing_test";
    const partialDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-migrations-"),
    );

    await createDatabase(targetDatabase);

    const targetConnectionString =
      createDatabaseUrl(targetDatabase);

    try {
      for (
        const migration of expectedMigrations.slice(0, 2)
      ) {
        for (const direction of ["up", "down"]) {
          const fileName =
            `${migration}.${direction}.sql`;

          await copyFile(
            join(defaultMigrationsDirectory, fileName),
            join(partialDirectory, fileName),
          );
        }
      }

      const partialUpgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
        migrationsDirectory: partialDirectory,
      });

      assert.deepEqual(partialUpgrade.applied, [
        "0001_identity",
        "0002_story",
      ]);

      const client = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await client.connect();

        await client.query(`
          INSERT INTO workspaces (
            id,
            name,
            slug,
            status,
            default_timezone
          )
          VALUES (
            '80000000-0000-4000-8000-000000000001',
            'Existing Workspace',
            'existing-workspace',
            'ACTIVE',
            'Europe/Paris'
          );

          INSERT INTO users (
            id,
            email,
            display_name,
            status
          )
          VALUES (
            '80000000-0000-4000-8000-000000000002',
            'existing@example.com',
            'Existing User',
            'ACTIVE'
          );

          INSERT INTO workspace_memberships (
            workspace_id,
            user_id,
            role
          )
          VALUES (
            '80000000-0000-4000-8000-000000000001',
            '80000000-0000-4000-8000-000000000002',
            'OWNER'
          );

          INSERT INTO channel_profiles (
            id,
            workspace_id,
            name,
            slug,
            niche,
            language,
            country,
            timezone,
            status
          )
          VALUES (
            '80000000-0000-4000-8000-000000000003',
            '80000000-0000-4000-8000-000000000001',
            'Existing Channel',
            'existing-channel',
            'Technology',
            'fr',
            'FR',
            'Europe/Paris',
            'ACTIVE'
          );

          INSERT INTO stories (
            id,
            workspace_id,
            channel_profile_id,
            title,
            angle,
            audience,
            summary,
            status,
            risk_level
          )
          VALUES (
            '80000000-0000-4000-8000-000000000004',
            '80000000-0000-4000-8000-000000000001',
            '80000000-0000-4000-8000-000000000003',
            'Existing Story',
            'Preserve this Story during upgrade',
            'French technology viewers',
            'Existing data before workflow migration',
            'DRAFT',
            'LOW'
          );
        `);
      } finally {
        await client.end();
      }

      const fullUpgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });

      assert.deepEqual(
        fullUpgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0003_workflow"),
        ),
      );

      const verificationClient = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await verificationClient.connect();

        assert.deepEqual(
          await readAppliedMigrations(verificationClient),
          expectedMigrations,
        );

        const existingData =
          await verificationClient.query<{
            workspace_name: string;
            story_title: string;
          }>(`
            SELECT
              workspaces.name AS workspace_name,
              stories.title AS story_title
            FROM stories
            JOIN workspaces
              ON workspaces.id = stories.workspace_id
            WHERE stories.id =
              '80000000-0000-4000-8000-000000000004'
          `);

        assert.equal(existingData.rowCount, 1);
        assert.equal(
          existingData.rows[0]?.workspace_name,
          "Existing Workspace",
        );
        assert.equal(
          existingData.rows[0]?.story_title,
          "Existing Story",
        );

        const newTables =
          await verificationClient.query<{
            workflow_definitions: string | null;
            audit_logs: string | null;
            outbox_events: string | null;
          }>(`
            SELECT
              to_regclass(
                'public.workflow_definitions'
              )::text AS workflow_definitions,
              to_regclass(
                'public.audit_logs'
              )::text AS audit_logs,
              to_regclass(
                'public.outbox_events'
              )::text AS outbox_events
          `);

        assert.equal(
          newTables.rows[0]?.workflow_definitions,
          "workflow_definitions",
        );
        assert.equal(
          newTables.rows[0]?.audit_logs,
          "audit_logs",
        );
        assert.equal(
          newTables.rows[0]?.outbox_events,
          "outbox_events",
        );
      } finally {
        await verificationClient.end();
      }
    } finally {
      await rm(partialDirectory, {
        recursive: true,
        force: true,
      });

      await dropDatabase(targetDatabase);
    }
  },
);

test(
  "prompt migration upgrades from 0007, rolls back cleanly and preserves prior data",
  async () => {
    const targetDatabase =
      "mediapilot_migrations_prompts_test";
    const prePromptDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-pre-prompts-"),
    );

    await createDatabase(targetDatabase);
    const targetConnectionString =
      createDatabaseUrl(targetDatabase);

    try {
      for (const migration of expectedMigrations.slice(0, 7)) {
        for (const direction of ["up", "down"]) {
          const fileName = `${migration}.${direction}.sql`;
          await copyFile(
            join(defaultMigrationsDirectory, fileName),
            join(prePromptDirectory, fileName),
          );
        }
      }

      const prePromptUpgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
        migrationsDirectory: prePromptDirectory,
      });
      assert.deepEqual(
        prePromptUpgrade.applied,
        expectedMigrations.slice(0, 7),
      );

      await seedPilotProfile({
        connectionString: targetConnectionString,
      });

      const promptUpgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      assert.deepEqual(
        promptUpgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0008_prompts"),
        ),
      );

      const upgraded = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await upgraded.connect();
        const state = await upgraded.query<{
          definitions_table: string | null;
          versions_table: string | null;
          story_count: string;
        }>(`
          SELECT
            to_regclass('public.prompt_definitions')::text
              AS definitions_table,
            to_regclass('public.prompt_versions')::text
              AS versions_table,
            (SELECT count(*) FROM stories)::text
              AS story_count
        `);
        assert.deepEqual(state.rows[0], {
          definitions_table: "prompt_definitions",
          versions_table: "prompt_versions",
          story_count: "1",
        });
      } finally {
        await upgraded.end();
      }

      await rollbackPostStoryFreezeMigrations(
        targetConnectionString,
      );

      const storyFreezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        storyFreezeRollback.rolledBack,
        "0020_story_authority_freeze",
      );
      const authorityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        authorityRollback.rolledBack,
        "0019_authority_versions",
      );

      const freezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(freezeRollback.rolledBack, "0018_render_plan_freeze");

      const gcRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(gcRollback.rolledBack, "0017_asset_retention_gc");
      const usageRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(usageRollback.rolledBack, "0016_asset_usage_ledger");
      const ttsRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        ttsRollback.rolledBack,
        "0015_tts_cost_ledger_quota",
      );

      const qualityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        qualityRollback.rolledBack,
        "0014_audio_quality_assessments",
      );

      const timingRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        timingRollback.rolledBack,
        "0013_narrative_timing",
      );

      const audioMasterRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        audioMasterRollback.rolledBack,
        "0012_audio_master_artifacts",
      );

      const providerRunsRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        providerRunsRollback.rolledBack,
        "0011_provider_runs_costs",
      );

      const scriptRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(scriptRollback.rolledBack, "0010_script_versions");

      const contextRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        contextRollback.rolledBack,
        "0009_story_context",
      );

      const rollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(rollback.rolledBack, "0008_prompts");

      const rolledBack = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await rolledBack.connect();
        const state = await rolledBack.query<{
          definitions_table: string | null;
          versions_table: string | null;
          story_count: string;
        }>(`
          SELECT
            to_regclass('public.prompt_definitions')::text
              AS definitions_table,
            to_regclass('public.prompt_versions')::text
              AS versions_table,
            (SELECT count(*) FROM stories)::text
              AS story_count
        `);
        assert.deepEqual(state.rows[0], {
          definitions_table: null,
          versions_table: null,
          story_count: "1",
        });
      } finally {
        await rolledBack.end();
      }

      const reupgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      assert.deepEqual(
        reupgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0008_prompts"),
        ),
      );

      const finalClient = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await finalClient.connect();
        const storyCount = await finalClient.query<{
          count: string;
        }>(`SELECT count(*)::text AS count FROM stories`);
        assert.equal(storyCount.rows[0]?.count, "1");
      } finally {
        await finalClient.end();
      }
    } finally {
      await rm(prePromptDirectory, {
        recursive: true,
        force: true,
      });
      await dropDatabase(targetDatabase);
    }
  },
);

test(
  "story context migration preserves history, rolls back and re-upgrades",
  async () => {
    const targetDatabase =
      "mediapilot_migrations_story_context_test";
    const preContextDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-pre-story-context-"),
    );

    await createDatabase(targetDatabase);
    const targetConnectionString =
      createDatabaseUrl(targetDatabase);

    try {
      for (const migration of expectedMigrations.slice(0, 8)) {
        for (const direction of ["up", "down"]) {
          const fileName = `${migration}.${direction}.sql`;
          await copyFile(
            join(defaultMigrationsDirectory, fileName),
            join(preContextDirectory, fileName),
          );
        }
      }

      await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
        migrationsDirectory: preContextDirectory,
      });
      await seedPilotProfile({
        connectionString: targetConnectionString,
      });

      const upgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      assert.deepEqual(
        upgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0009_story_context"),
        ),
      );

      const upgraded = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await upgraded.connect();
        const historical = await upgraded.query<{
          promise: string | null;
          why_now: string | null;
          viewer_value: string | null;
          editorial_opportunity_ref: string | null;
          differentiation_statement: string | null;
        }>(
          `
            SELECT
              promise,
              why_now,
              viewer_value,
              editorial_opportunity_ref,
              differentiation_statement
            FROM stories
            WHERE id = $1
          `,
          [PILOT_FIXTURES.story.id],
        );
        assert.deepEqual(historical.rows[0], {
          promise: null,
          why_now: null,
          viewer_value: null,
          editorial_opportunity_ref: null,
          differentiation_statement: null,
        });

        await assert.rejects(
          upgraded.query(
            `
              INSERT INTO stories (
                id,
                workspace_id,
                channel_profile_id,
                title,
                angle,
                audience,
                summary,
                status,
                risk_level
              )
              VALUES (
                '70000000-0000-4000-8000-000000000090',
                $1,
                $2,
                'Incomplete new Story',
                'Missing required context',
                'Test audience',
                'Migration invariant test',
                'DRAFT',
                'LOW'
              )
            `,
            [
              PILOT_FIXTURES.workspace.id,
              PILOT_FIXTURES.channelProfile.id,
            ],
          ),
          /new story requires complete editorial context/,
        );

        await assert.rejects(
          upgraded.query(
            `UPDATE stories SET promise = '   ' WHERE id = $1`,
            [PILOT_FIXTURES.story.id],
          ),
          /stories_promise_valid/,
        );
        await assert.rejects(
          upgraded.query(
            `
              UPDATE stories
              SET
                status = 'APPROVED',
                approved_by = $2,
                approved_at = now()
              WHERE id = $1
            `,
            [
              PILOT_FIXTURES.story.id,
              PILOT_FIXTURES.owner.id,
            ],
          ),
          /complete editorial context/,
        );
      } finally {
        await upgraded.end();
      }

      await rollbackPostStoryFreezeMigrations(
        targetConnectionString,
      );

      const storyFreezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        storyFreezeRollback.rolledBack,
        "0020_story_authority_freeze",
      );
      const authorityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        authorityRollback.rolledBack,
        "0019_authority_versions",
      );

      const freezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(freezeRollback.rolledBack, "0018_render_plan_freeze");

      const gcRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(gcRollback.rolledBack, "0017_asset_retention_gc");
      const usageRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(usageRollback.rolledBack, "0016_asset_usage_ledger");
      const ttsRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        ttsRollback.rolledBack,
        "0015_tts_cost_ledger_quota",
      );

      const qualityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        qualityRollback.rolledBack,
        "0014_audio_quality_assessments",
      );

      const timingRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        timingRollback.rolledBack,
        "0013_narrative_timing",
      );

      const audioMasterRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        audioMasterRollback.rolledBack,
        "0012_audio_master_artifacts",
      );

      const providerRunsRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        providerRunsRollback.rolledBack,
        "0011_provider_runs_costs",
      );

      const scriptRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(scriptRollback.rolledBack, "0010_script_versions");

      const rollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        rollback.rolledBack,
        "0009_story_context",
      );

      const rolledBack = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await rolledBack.connect();
        const state = await rolledBack.query<{
          promise_column: string | null;
          story_count: string;
        }>(`
          SELECT
            (
              SELECT column_name
              FROM information_schema.columns
              WHERE table_schema = 'public'
                AND table_name = 'stories'
                AND column_name = 'promise'
            ) AS promise_column,
            (SELECT count(*) FROM stories)::text AS story_count
        `);
        assert.deepEqual(state.rows[0], {
          promise_column: null,
          story_count: "1",
        });
      } finally {
        await rolledBack.end();
      }

      const reupgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      assert.deepEqual(
        reupgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0009_story_context"),
        ),
      );

      const finalClient = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await finalClient.connect();
        const finalState = await finalClient.query<{
          promise: string | null;
        }>(
          `SELECT promise FROM stories WHERE id = $1`,
          [PILOT_FIXTURES.story.id],
        );
        assert.deepEqual(finalState.rows[0], {
          promise: null,
        });
      } finally {
        await finalClient.end();
      }
    } finally {
      await rm(preContextDirectory, {
        recursive: true,
        force: true,
      });
      await dropDatabase(targetDatabase);
    }
  },
);

test(
  "Audio Master migration rolls back and re-upgrades without changing prior data",
  async () => {
    const targetDatabase =
      "mediapilot_migrations_audio_master_test";

    await createDatabase(targetDatabase);

    const targetConnectionString =
      createDatabaseUrl(targetDatabase);

    try {
      await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      await seedPilotProfile({
        connectionString: targetConnectionString,
      });

      await rollbackPostStoryFreezeMigrations(
        targetConnectionString,
      );

      const storyFreezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        storyFreezeRollback.rolledBack,
        "0020_story_authority_freeze",
      );
      const authorityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        authorityRollback.rolledBack,
        "0019_authority_versions",
      );

      const freezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(freezeRollback.rolledBack, "0018_render_plan_freeze");

      const gcRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(gcRollback.rolledBack, "0017_asset_retention_gc");
      const usageRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(usageRollback.rolledBack, "0016_asset_usage_ledger");
      const ttsRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        ttsRollback.rolledBack,
        "0015_tts_cost_ledger_quota",
      );

      const qualityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        qualityRollback.rolledBack,
        "0014_audio_quality_assessments",
      );

      const timingRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        timingRollback.rolledBack,
        "0013_narrative_timing",
      );

      const rollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });

      assert.equal(
        rollback.rolledBack,
        "0012_audio_master_artifacts",
      );

      const rolledBack = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await rolledBack.connect();
        const state = await rolledBack.query<{
          artifact_table: string | null;
          generation_table: string | null;
          workspace_count: string;
          story_count: string;
        }>(`
          SELECT
            to_regclass('public.artifacts')::text
              AS artifact_table,
            to_regclass(
              'public.audio_master_generations'
            )::text AS generation_table,
            (SELECT count(*) FROM workspaces)::text
              AS workspace_count,
            (SELECT count(*) FROM stories)::text
              AS story_count
        `);

        assert.deepEqual(state.rows[0], {
          artifact_table: null,
          generation_table: null,
          workspace_count: "1",
          story_count: "1",
        });
      } finally {
        await rolledBack.end();
      }

      const reupgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });

      assert.deepEqual(
        reupgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0012_audio_master_artifacts"),
        ),
      );

      const reupgraded = new Client({
        connectionString: targetConnectionString,
      });

      try {
        await reupgraded.connect();
        const state = await reupgraded.query<{
          artifact_table: string | null;
          generation_table: string | null;
          workspace_count: string;
          story_count: string;
        }>(`
          SELECT
            to_regclass('public.artifacts')::text
              AS artifact_table,
            to_regclass(
              'public.audio_master_generations'
            )::text AS generation_table,
            (SELECT count(*) FROM workspaces)::text
              AS workspace_count,
            (SELECT count(*) FROM stories)::text
              AS story_count
        `);

        assert.deepEqual(state.rows[0], {
          artifact_table: "artifacts",
          generation_table: "audio_master_generations",
          workspace_count: "1",
          story_count: "1",
        });
      } finally {
        await reupgraded.end();
      }
    } finally {
      await dropDatabase(targetDatabase);
    }
  },
);

test(
  "0015 rollback removes managed TTS evidence and preserves historical costs and LLM data",
  async () => {
    const targetDatabase =
      "mediapilot_migrations_tts_financial_test";
    const preTtsDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-pre-tts-"),
    );

    await createDatabase(targetDatabase);

    const targetConnectionString =
      createDatabaseUrl(targetDatabase);

    try {
      for (
        const migration of expectedMigrations.slice(
          0,
          expectedMigrations.indexOf("0015_tts_cost_ledger_quota"),
        )
      ) {
        for (const direction of ["up", "down"] as const) {
          const fileName =
            `${migration}.${direction}.sql`;
          await copyFile(
            join(defaultMigrationsDirectory, fileName),
            join(preTtsDirectory, fileName),
          );
        }
      }

      await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
        migrationsDirectory: preTtsDirectory,
      });
      await seedPilotProfile({
        connectionString: targetConnectionString,
      });

      const client = new Client({
        connectionString: targetConnectionString,
      });

      const llmProviderRunId =
        "98000000-0000-4000-8000-000000000001";
      const llmCostId =
        "98000000-0000-4000-8000-000000000002";
      const scriptVersionId =
        "98000000-0000-4000-8000-000000000003";
      const productionRunId =
        "98000000-0000-4000-8000-000000000004";
      const generationId =
        "98000000-0000-4000-8000-000000000005";
      const ttsProviderRunId =
        "98000000-0000-4000-8000-000000000006";
      const ttsCostId =
        "98000000-0000-4000-8000-000000000007";
      const correlationId =
        "98000000-0000-4000-8000-000000000008";
      const legacyTtsCostId =
        "98000000-0000-4000-8000-000000000014";
      const rejectedLegacyEquivalentId =
        "98000000-0000-4000-8000-000000000015";
      const hashA = "a".repeat(64);
      const hashB = "b".repeat(64);
      const hashC = "c".repeat(64);
      const hashD = "d".repeat(64);
      const hashE = "e".repeat(64);

      try {
        await client.connect();
        await client.query(
          "SET session_replication_role = replica",
        );

        await client.query(
          `
            INSERT INTO provider_runs (
              id, workspace_id, provider_type, provider_name,
              model_name, operation, request_fingerprint,
              status, external_request_id, input_units,
              output_units, latency_ms, cost_estimate_minor,
              metadata, started_at, finished_at
            ) VALUES (
              $1, $2, 'LLM', 'scripted', 'scripted-v1',
              'script.generate', $3, 'SUCCEEDED',
              'llm-request', 100, 200, 250, 1,
              '{}'::jsonb,
              '2099-07-30T09:00:00.000Z',
              '2099-07-30T09:00:00.250Z'
            )
          `,
          [
            llmProviderRunId,
            PILOT_FIXTURES.workspace.id,
            hashA,
          ],
        );

        await client.query(
          `
            INSERT INTO cost_ledger_entries (
              id, workspace_id, provider_run_id,
              cost_type, amount_minor, currency, status,
              quantity, unit, pricing_version, occurred_at
            ) VALUES (
              $1, $2, $3, 'LLM', 1, 'USD',
              'CONFIRMED', 300, 'TOKEN',
              'scripted-v1',
              '2099-07-30T09:00:00.250Z'
            )
          `,
          [
            llmCostId,
            PILOT_FIXTURES.workspace.id,
            llmProviderRunId,
          ],
        );

        await client.query(
          `
            INSERT INTO cost_ledger_entries (
              id, workspace_id, cost_type, amount_minor,
              currency, status, occurred_at
            ) VALUES (
              $1, $2, 'TTS', 17, 'USD', 'ESTIMATED',
              '2099-07-30T09:00:00.300Z'
            )
          `,
          [
            legacyTtsCostId,
            PILOT_FIXTURES.workspace.id,
          ],
        );

        await client.query(
          `
            INSERT INTO script_versions (
              id, story_id, version_number, format_key,
              prompt_version_id, provider_run_id, language,
              story_version, facts_version, output_schema_id,
              input_hash, output_hash, structured_output,
              title_candidate, script_text, word_count,
              estimated_duration_ms, fact_map, status
            ) VALUES (
              $1, $2, 1, 'youtube-long',
              '98000000-0000-4000-8000-000000000009',
              $3, 'fr-FR', 1, 1,
              'mediapilot://prompts/script/output/v1',
              $4, $5, '{}'::jsonb, 'Historical LLM',
              'Historical LLM script.', 3, 3000,
              '{}'::jsonb, 'DRAFT'
            )
          `,
          [
            scriptVersionId,
            PILOT_FIXTURES.story.id,
            llmProviderRunId,
            hashB,
            hashC,
          ],
        );

        await client.query(
          `
            INSERT INTO production_runs (
              id, workspace_id, story_id, channel_profile_id,
              format_type, status, strategy_version_id,
              template_version_id
            ) VALUES (
              $1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING',
              '98000000-0000-4000-8000-000000000010',
              '98000000-0000-4000-8000-000000000011'
            )
          `,
          [
            productionRunId,
            PILOT_FIXTURES.workspace.id,
            PILOT_FIXTURES.story.id,
            PILOT_FIXTURES.channelProfile.id,
          ],
        );

        await client.query(
          `
            INSERT INTO audio_master_generations (
              id, workspace_id, production_run_id,
              workflow_run_id, step_run_id, script_version_id,
              generation_key, status, voice_config_version,
              voice_config_content_hash, voice_profile_key,
              ssml_builder_version, ssml_hash, input_characters,
              lease_owner, lease_expires_at, correlation_id,
              attempt_number, created_at, updated_at
            ) VALUES (
              $1, $2, $3,
              '98000000-0000-4000-8000-000000000012',
              '98000000-0000-4000-8000-000000000013',
              $4, 'historical-audio-master', 'CREATING',
              'voice-config-v1', $5, 'french-mvp-v1',
              'audio-master-ssml-v2', $6, 120,
              'migration-test',
              '2099-07-30T10:10:00.000Z', $7, 1,
              '2099-07-30T09:50:00.000Z',
              '2099-07-30T09:50:00.000Z'
            )
          `,
          [
            generationId,
            PILOT_FIXTURES.workspace.id,
            productionRunId,
            scriptVersionId,
            hashA,
            hashB,
            correlationId,
          ],
        );

        await client.query(
          "SET session_replication_role = origin",
        );
      } finally {
        await client.end();
      }

      const upgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      assert.deepEqual(
        upgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0015_tts_cost_ledger_quota"),
        ),
      );

      const ttsClient = new Client({
        connectionString: targetConnectionString,
      });
      try {
        await ttsClient.connect();
      await pinLegacyThumbnailMigrationFixture(ttsClient, productionRunId);
        const state = await ttsClient.query<{
          llm_runs: string;
          llm_costs: string;
          legacy_tts_costs: string;
          legacy_provider_run_id: string | null;
          legacy_production_run_id: string | null;
          legacy_quantity: string | null;
          legacy_unit: string | null;
          legacy_pricing_version: string | null;
          linked_scripts: string;
          historical_provider_run_id: string | null;
          counter_table: string | null;
          allocation_table: string | null;
          tts_scope_constraint_validated: boolean;
        }>(
          `
            SELECT
              (SELECT count(*) FROM provider_runs
                WHERE provider_type = 'LLM')::text AS llm_runs,
              (SELECT count(*) FROM cost_ledger_entries
                WHERE cost_type = 'LLM')::text AS llm_costs,
              (SELECT count(*) FROM cost_ledger_entries
                WHERE id = $3)::text AS legacy_tts_costs,
              (SELECT provider_run_id::text
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_provider_run_id,
              (SELECT production_run_id::text
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_production_run_id,
              (SELECT quantity::text
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_quantity,
              (SELECT unit
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_unit,
              (SELECT pricing_version
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_pricing_version,
              (SELECT count(*) FROM script_versions
                WHERE provider_run_id = $1)::text AS linked_scripts,
              (SELECT provider_run_id::text
                FROM audio_master_generations
                WHERE id = $2) AS historical_provider_run_id,
              to_regclass(
                'public.tts_quota_period_counters'
              )::text AS counter_table,
              to_regclass(
                'public.tts_quota_allocations'
              )::text AS allocation_table,
              (
                SELECT convalidated
                FROM pg_constraint
                WHERE conname =
                  'cost_ledger_entries_tts_scope_valid_0015'
              ) AS tts_scope_constraint_validated
          `,
          [
            llmProviderRunId,
            generationId,
            legacyTtsCostId,
          ],
        );
        assert.deepEqual(state.rows[0], {
          llm_runs: "1",
          llm_costs: "1",
          legacy_tts_costs: "1",
          legacy_provider_run_id: null,
          legacy_production_run_id: null,
          legacy_quantity: null,
          legacy_unit: null,
          legacy_pricing_version: null,
          linked_scripts: "1",
          historical_provider_run_id: null,
          counter_table: "tts_quota_period_counters",
          allocation_table: "tts_quota_allocations",
          tts_scope_constraint_validated: false,
        });

        await assert.rejects(
          ttsClient.query(
            `
              INSERT INTO cost_ledger_entries (
                id, workspace_id, cost_type, amount_minor,
                currency, status, occurred_at
              ) VALUES (
                $1, $2, 'TTS', 17, 'USD', 'ESTIMATED',
                '2099-07-30T09:00:00.300Z'
              )
            `,
            [
              rejectedLegacyEquivalentId,
              PILOT_FIXTURES.workspace.id,
            ],
          ),
        );

        await ttsClient.query(
          "SET session_replication_role = replica",
        );
        await ttsClient.query(
          `
            INSERT INTO provider_runs (
              id, workspace_id, provider_type, provider_name,
              model_name, operation, request_fingerprint,
              status, external_request_id, input_characters,
              billable_characters, latency_ms,
              cost_estimate_minor, metadata, started_at,
              finished_at, production_run_id,
              audio_master_generation_id
            ) VALUES (
              $1, $2, 'TTS', 'GOOGLE', NULL,
              'audio-master.synthesize', $3, 'SUCCEEDED',
              'tts-request', 120, 100, 250, 0,
              $4::jsonb, '2099-07-30T10:00:00.000Z',
              '2099-07-30T10:00:00.250Z', $5, $6
            )
          `,
          [
            ttsProviderRunId,
            PILOT_FIXTURES.workspace.id,
            hashC,
            JSON.stringify({
              version: 1,
              family: "NEURAL2",
              sku: "FEBD-04B6-769B",
              attemptNumber: 1,
              maxAttempts: 3,
              correlationId,
              generationId,
              scriptVersionId,
              voiceConfigVersion: "voice-config-v1",
              voiceConfigHash: hashA,
              ssmlHash: hashB,
              countingPolicyId:
                "google-ssml-billing-v1",
              countingPolicyVersion: "1",
              countingPolicyHash: hashC,
              pricingPolicyId:
                "google-neural2-pricing-v1",
              pricingPolicyVersion: "1",
              pricingPolicyHash: hashD,
              quotaPolicyId:
                "google-neural2-monthly-quota-v1",
              quotaPolicyVersion: "1",
              quotaPolicyHash: hashE,
              inputCharacters: 120,
              billableCharacters: 100,
            }),
            productionRunId,
            generationId,
          ],
        );
        await ttsClient.query(
          `
            INSERT INTO cost_ledger_entries (
              id, workspace_id, production_run_id,
              provider_run_id, cost_type, amount_minor,
              currency, status, quantity, unit,
              pricing_version, occurred_at
            ) VALUES (
              $1, $2, $3, $4, 'TTS', 0, 'USD',
              'CONFIRMED', 100, 'CHARACTER',
              'google-neural2-pricing-v1',
              '2099-07-30T10:00:00.250Z'
            )
          `,
          [
            ttsCostId,
            PILOT_FIXTURES.workspace.id,
            productionRunId,
            ttsProviderRunId,
          ],
        );
        await ttsClient.query(
          `
            INSERT INTO tts_quota_period_counters (
              quota_scope_key, quota_period, provider_name,
              billing_family, sku, scope_authority,
              quota_policy_id, quota_policy_version,
              quota_policy_hash, free_characters_limit,
              free_characters_allocated, created_at, updated_at
            ) VALUES (
              'rollback-scope', '2099-07-01',
              'GOOGLE', 'NEURAL2', 'FEBD-04B6-769B',
              'DEDICATED',
              'google-neural2-monthly-quota-v1',
              '1', $1, 1000000, 100,
              '2099-07-01T00:00:00.000Z',
              '2099-07-30T10:00:00.250Z'
            )
          `,
          [hashE],
        );
        await ttsClient.query(
          `
            INSERT INTO tts_quota_allocations (
              provider_run_id, workspace_id, production_run_id,
              audio_master_generation_id, cost_ledger_entry_id,
              quota_scope_key, quota_period, provider_name,
              billing_family, sku, scope_authority,
              counting_policy_id, counting_policy_version,
              counting_policy_hash, pricing_policy_id,
              pricing_policy_version, pricing_policy_hash,
              quota_policy_id, quota_policy_version,
              quota_policy_hash, free_characters_limit,
              billable_characters, free_characters,
              paid_characters, quota_remaining_before,
              quota_remaining_after, amount_minor, currency,
              status, occurred_at, created_at
            ) VALUES (
              $1, $2, $3, $4, $5,
              'rollback-scope', '2099-07-01',
              'GOOGLE', 'NEURAL2', 'FEBD-04B6-769B',
              'DEDICATED',
              'google-ssml-billing-v1', '1', $6,
              'google-neural2-pricing-v1', '1', $7,
              'google-neural2-monthly-quota-v1', '1', $8,
              1000000, 100, 100, 0, 1000000, 999900,
              0, 'USD', 'CONFIRMED',
              '2099-07-30T10:00:00.250Z',
              '2099-07-30T10:00:00.250Z'
            )
          `,
          [
            ttsProviderRunId,
            PILOT_FIXTURES.workspace.id,
            productionRunId,
            generationId,
            ttsCostId,
            hashC,
            hashD,
            hashE,
          ],
        );
        await ttsClient.query(
          `
            UPDATE audio_master_generations
            SET provider_run_id = $2
            WHERE id = $1
          `,
          [generationId, ttsProviderRunId],
        );
        await ttsClient.query(
          "SET session_replication_role = origin",
        );
      } finally {
        await ttsClient.end();
      }

      await rollbackPostStoryFreezeMigrations(
        targetConnectionString,
      );

      const storyFreezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        storyFreezeRollback.rolledBack,
        "0020_story_authority_freeze",
      );
      const authorityRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        authorityRollback.rolledBack,
        "0019_authority_versions",
      );

      const freezeRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(freezeRollback.rolledBack, "0018_render_plan_freeze");

      const gcRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(gcRollback.rolledBack, "0017_asset_retention_gc");
      const usageRollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(usageRollback.rolledBack, "0016_asset_usage_ledger");
      const rollback = await runMigrations({
        connectionString: targetConnectionString,
        direction: "down",
      });
      assert.equal(
        rollback.rolledBack,
        "0015_tts_cost_ledger_quota",
      );

      const rolledBack = new Client({
        connectionString: targetConnectionString,
      });
      try {
        await rolledBack.connect();
        const state = await rolledBack.query<{
          llm_runs: string;
          tts_runs: string;
          llm_costs: string;
          tts_costs: string;
          linked_scripts: string;
          provider_column: string | null;
          counter_table: string | null;
          allocation_table: string | null;
          legacy_provider_run_id: string | null;
          legacy_production_run_id: string | null;
          legacy_quantity: string | null;
          legacy_unit: string | null;
          legacy_pricing_version: string | null;
        }>(
          `
            SELECT
              (SELECT count(*) FROM provider_runs
                WHERE provider_type = 'LLM')::text AS llm_runs,
              (SELECT count(*) FROM provider_runs
                WHERE provider_type = 'TTS')::text AS tts_runs,
              (SELECT count(*) FROM cost_ledger_entries
                WHERE cost_type = 'LLM')::text AS llm_costs,
              (SELECT count(*) FROM cost_ledger_entries
                WHERE cost_type = 'TTS')::text AS tts_costs,
              (SELECT count(*) FROM script_versions
                WHERE provider_run_id = $1)::text AS linked_scripts,
              (
                SELECT column_name
                FROM information_schema.columns
                WHERE table_name = 'audio_master_generations'
                  AND column_name = 'provider_run_id'
              ) AS provider_column,
              to_regclass(
                'public.tts_quota_period_counters'
              )::text AS counter_table,
              to_regclass(
                'public.tts_quota_allocations'
              )::text AS allocation_table,
              (SELECT provider_run_id::text
                FROM cost_ledger_entries
                WHERE id = $2) AS legacy_provider_run_id,
              (SELECT production_run_id::text
                FROM cost_ledger_entries
                WHERE id = $2) AS legacy_production_run_id,
              (SELECT quantity::text
                FROM cost_ledger_entries
                WHERE id = $2) AS legacy_quantity,
              (SELECT unit
                FROM cost_ledger_entries
                WHERE id = $2) AS legacy_unit,
              (SELECT pricing_version
                FROM cost_ledger_entries
                WHERE id = $2) AS legacy_pricing_version
          `,
          [llmProviderRunId, legacyTtsCostId],
        );
        assert.deepEqual(state.rows[0], {
          llm_runs: "1",
          tts_runs: "0",
          llm_costs: "1",
          tts_costs: "1",
          linked_scripts: "1",
          provider_column: null,
          counter_table: null,
          allocation_table: null,
          legacy_provider_run_id: null,
          legacy_production_run_id: null,
          legacy_quantity: null,
          legacy_unit: null,
          legacy_pricing_version: null,
        });
      } finally {
        await rolledBack.end();
      }

      const reupgrade = await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      assert.deepEqual(
        reupgrade.applied,
        expectedMigrations.slice(
          expectedMigrations.indexOf("0015_tts_cost_ledger_quota"),
        ),
      );

      const reupgraded = new Client({
        connectionString: targetConnectionString,
      });
      try {
        await reupgraded.connect();
        const state = await reupgraded.query<{
          llm_runs: string;
          llm_costs: string;
          tts_costs: string;
          linked_scripts: string;
          historical_provider_run_id: string | null;
          legacy_provider_run_id: string | null;
          legacy_production_run_id: string | null;
          legacy_quantity: string | null;
          legacy_unit: string | null;
          legacy_pricing_version: string | null;
          tts_scope_constraint_validated: boolean;
        }>(
          `
            SELECT
              (SELECT count(*) FROM provider_runs
                WHERE provider_type = 'LLM')::text AS llm_runs,
              (SELECT count(*) FROM cost_ledger_entries
                WHERE cost_type = 'LLM')::text AS llm_costs,
              (SELECT count(*) FROM cost_ledger_entries
                WHERE cost_type = 'TTS')::text AS tts_costs,
              (SELECT count(*) FROM script_versions
                WHERE provider_run_id = $1)::text AS linked_scripts,
              (SELECT provider_run_id::text
                FROM audio_master_generations
                WHERE id = $2) AS historical_provider_run_id,
              (SELECT provider_run_id::text
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_provider_run_id,
              (SELECT production_run_id::text
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_production_run_id,
              (SELECT quantity::text
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_quantity,
              (SELECT unit
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_unit,
              (SELECT pricing_version
                FROM cost_ledger_entries
                WHERE id = $3) AS legacy_pricing_version,
              (
                SELECT convalidated
                FROM pg_constraint
                WHERE conname =
                  'cost_ledger_entries_tts_scope_valid_0015'
              ) AS tts_scope_constraint_validated
          `,
          [
            llmProviderRunId,
            generationId,
            legacyTtsCostId,
          ],
        );
        assert.deepEqual(state.rows[0], {
          llm_runs: "1",
          llm_costs: "1",
          tts_costs: "1",
          linked_scripts: "1",
          historical_provider_run_id: null,
          legacy_provider_run_id: null,
          legacy_production_run_id: null,
          legacy_quantity: null,
          legacy_unit: null,
          legacy_pricing_version: null,
          tts_scope_constraint_validated: false,
        });
      } finally {
        await reupgraded.end();
      }
    } finally {
      await rm(preTtsDirectory, {
        recursive: true,
        force: true,
      });
      await dropDatabase(targetDatabase);
    }
  },
);
