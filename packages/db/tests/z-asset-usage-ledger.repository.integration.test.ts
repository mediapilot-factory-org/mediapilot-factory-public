import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "pg";

import {
  AssetUsageLedgerReconciliationError,
} from "@mediapilot/application";
import {
  createAsset,
  createAssetGcObjectV1,
  createAssetUsageLedgerEntryV1,
  evaluateAssetRightsV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type AssetUsageKind,
} from "@mediapilot/domain";

import {
  PostgresAssetCatalogRepository,
  PostgresAssetGcRepository,
  PostgresAssetUsageLedgerRepository,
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
  throw new Error("Asset Usage Ledger integration tests require disposable test PostgreSQL.");
}

const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 6 });
const repository = new PostgresAssetUsageLedgerRepository(pool);
const workspaceId = PILOT_FIXTURES.workspace.id;
const channelProfileId = PILOT_FIXTURES.channelProfile.id;
const storyId = PILOT_FIXTURES.story.id;
const assetId = "s7-007-asset";
const assetVersionId = "s7-007-asset-version";
const assetSha256 = "a".repeat(64);
const occurredAt = "2099-08-03T10:00:00.000Z";

function fixtureAsset() {
  return createAsset({
    id: assetId,
    workspaceId,
    assetType: "IMAGE",
    title: "Ledger integration asset",
    metadata: {
      objectKey: `workspaces/${workspaceId}/assets/s7-007`,
      mimeType: "image/png",
      sizeBytes: 1024,
      sha256: assetSha256,
      dimensions: { width: 1920, height: 1080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Licensed source" },
      sourceUrl: { status: "KNOWN", value: "https://assets.example.test/s7-007" },
      sourceIdentifier: { status: "KNOWN", value: "s7-007" },
      occurredAt: { status: "KNOWN", value: new Date("2099-08-01T10:00:00.000Z") },
      author: { status: "KNOWN", value: "Creator" },
    },
    createdAt: new Date("2099-08-02T10:00:00.000Z"),
  });
}

function rightsDecision(kind: AssetUsageKind) {
  const asset = fixtureAsset();
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: "s7-007-profile",
    profileVersion: "1.0.0",
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: "ALLOW",
    requiredEvidenceKinds: ["LICENSE_MANIFEST"],
    requiredProvenanceFields: ["source"],
    restrictions: [],
    validatedBy: "rights-owner",
    validatedAt: "2099-08-01T08:00:00.000Z",
    validFrom: "2099-08-01T08:00:00.000Z",
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "s7-007-policy",
    policyVersion: "1.0.0",
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2099-08-02T08:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: `s7-007-rights-${kind.toLowerCase()}`,
    assetVersionId,
    asset,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: `s7-007-evidence-${kind.toLowerCase()}`,
      assetVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "b".repeat(64),
      evidenceObjectKey: `workspaces/${workspaceId}/rights/s7-007`,
      status: "VERIFIED",
      verifiedAt: "2099-08-01T08:00:00.000Z",
      validFrom: "2099-08-01T08:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId,
      usePurpose: kind === "PUBLICATION" ? "PUBLICATION" : "RENDER_PLAN_FREEZE",
      useContext: { platform: "YOUTUBE", territory: "EU", transformations: [], attributionApplied: true },
      evaluatedAt: occurredAt,
    },
  });
}

function entry(sceneId: string, at = occurredAt) {
  return createAssetUsageLedgerEntryV1({
    workspaceId,
    channelProfileId,
    usageKind: "SCENE",
    assetId,
    assetVersionId,
    assetSha256,
    derivative: null,
    context: {
      storyId,
      sceneId,
      usageSlot: "primary-visual",
      renderPlanId: null,
      renderPlanVersion: null,
      renderPlanHash: null,
      productionRunId: null,
      publicationId: null,
      publicationVersion: null,
      publicationHash: null,
    },
    rightsDecision: rightsDecision("SCENE"),
    occurredAt: at,
  });
}

test.before(async () => {
  await runMigrations({ connectionString: databaseUrl, direction: "up" });
  await seedPilotProfile({ connectionString: databaseUrl });
});

test.after(async () => {
  await pool.end();
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0063_channel_private_test_receipts");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0061_channel_provisioning_drafts");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0060_cockpit_browser_auth");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0059_youtube_oauth_audit_expiry");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0058_editorial_dossier_revisions");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0057_production_start_successors");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0056_thumbnail_profile_versions");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0055_explicit_production_start");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0054_editorial_browser_auth");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0053_editorial_review_decisions");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0052_editorial_dossiers");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0051_google_readiness_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0050_youtube_approved_upload_v2");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0049_youtube_authorized_data_erasure");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0048_youtube_quota");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0047_youtube_analytics");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0046_youtube_video_details");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0045_publication_attempts");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0044_youtube_resumable_upload_sessions");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0043_youtube_channel_verification");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0042_platform_connections_oauth_tokens");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0041_s10bis019_quality_retry_after_rights_schema");
assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0040_template_only_rights_evidence");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0039_s10bis019_subtitle_fontselect_retry_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0038_s10bis019_subtitle_stderr_retry_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0037_s10bis019_subtitle_timeout_retry_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0036_s10bis019_warning_acceptance_retry_budget");
    assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0035_s10bis019_final_manual_retry_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0034_render_video_subtitle_continuation");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0033_render_video_continuation");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0032_render_video_recovery");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0031_render_variety_recovery");
  assert.equal((await runMigrations({ connectionString: databaseUrl, direction: "down" })).rolledBack, "0030_bounded_fourth_voice_recovery");
  const silenceBoundsRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(silenceBoundsRollback.rolledBack, "0029_audio_quality_silence_bounds");
  const boundedRecoveryRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(boundedRecoveryRollback.rolledBack, "0028_bounded_second_voice_recovery");
  const partialReplayRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(partialReplayRollback.rolledBack, "0027_partial_tts_reconciliation");
  const replayRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(replayRollback.rolledBack, "0026_reconciled_voice_replay");
  const runtimeRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(runtimeRollback.rolledBack, "0025_runtime_hardening");
  const qcRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(qcRollback.rolledBack, "0024_qc_thumbnail_production_review");
  const mediaRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(mediaRollback.rolledBack, "0023_voice_asset_runtime");
  const bootstrapRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(bootstrapRollback.rolledBack, "0022_production_bootstrap");
  const kickoffRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(kickoffRollback.rolledBack, "0021_story_approved_kickoff");
  const storyFreezeRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(storyFreezeRollback.rolledBack, "0020_story_authority_freeze");
  const authorityRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(authorityRollback.rolledBack, "0019_authority_versions");
  const freezeRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(freezeRollback.rolledBack, "0018_render_plan_freeze");
  const gcRollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(gcRollback.rolledBack, "0017_asset_retention_gc");
  const rollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(rollback.rolledBack, "0016_asset_usage_ledger");
  const reupgrade = await runMigrations({ connectionString: databaseUrl, direction: "up" });
  assert.deepEqual(reupgrade.applied, [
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
    "0044_youtube_resumable_upload_sessions", "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
  ]);
});

test("records concurrent retries once and reconciles immutable conflicts", async () => {
  const candidate = entry("s7-007-concurrent-scene");
  const outcomes = await Promise.all(Array.from({ length: 8 }, () => repository.record(candidate)));
  assert.equal(outcomes.filter((result) => result.outcome === "RECORDED").length, 1);
  assert.equal(outcomes.filter((result) => result.outcome === "REPLAYED").length, 7);

  await assert.rejects(
    repository.record(entry("s7-007-concurrent-scene", "2099-08-03T10:00:01.000Z")),
    AssetUsageLedgerReconciliationError,
  );
  const count = await pool.query<{ count: string }>(
    "SELECT count(*) FROM asset_usage_ledger_entries WHERE workspace_id = $1 AND usage_identity = $2",
    [workspaceId, candidate.usageIdentity],
  );
  assert.equal(count.rows[0]?.count, "1");
});

test("is queryable by workspace and rejects UPDATE, DELETE and TRUNCATE", async () => {
  const first = entry("s7-007-query-scene-1", "2099-08-03T11:00:00.000Z");
  const second = entry("s7-007-query-scene-2", "2099-08-03T12:00:00.000Z");
  await repository.record(first);
  await repository.record(second);
  const page = await repository.list({ workspaceId, channelProfileId, assetId, limit: 1 });
  assert.equal(page.items.length, 1);
  assert.ok(page.nextCursor);
  const next = await repository.list({ workspaceId, channelProfileId, assetId, limit: 10, cursor: page.nextCursor! });
  assert.ok(next.items.some((item) => item.usageIdentity === first.usageIdentity));

  await assert.rejects(pool.query(
    "UPDATE asset_usage_ledger_entries SET occurred_at = now() WHERE workspace_id = $1",
    [workspaceId],
  ));
  await assert.rejects(pool.query(
    "DELETE FROM asset_usage_ledger_entries WHERE workspace_id = $1",
    [workspaceId],
  ));
  await assert.rejects(pool.query("TRUNCATE asset_usage_ledger_entries"));
  const preserved = await repository.list({ workspaceId, channelProfileId, assetId, limit: 100 });
  assert.ok(preserved.items.length >= 3);
});

test("rejects incomplete RightsDecision snapshots at the database boundary", async () => {
  const candidate = entry("s7-007-malformed-snapshot");
  await assert.rejects(pool.query(
    `INSERT INTO asset_usage_ledger_entries (
      workspace_id, usage_identity, content_hash, schema_version,
      channel_profile_id, usage_kind, asset_id, asset_version_id,
      asset_sha256, usage_slot, rights_decision_schema_version,
      rights_decision_id, rights_decision_hash, rights_policy_id,
      rights_policy_version, rights_policy_hash, rights_decision_snapshot,
      occurred_at, scene_id
    ) VALUES ($1,$2,$3,'asset-usage-ledger-entry.v1',$4,'SCENE',$5,$6,$7,
      'slot','rights-decision.v1','decision',$8,'policy','1',$9,'{}'::jsonb,$10,'scene')`,
    [workspaceId, candidate.usageIdentity, candidate.contentHash, channelProfileId,
      assetId, assetVersionId, assetSha256, "b".repeat(64), "c".repeat(64), occurredAt],
  ));
});

test("section 7 uses the latest exact image usage and protects references without completion evidence", async () => {
  // Catalog rows intentionally survive writes and prohibit rollback of their table.
  const name = `section7_image_${process.pid}_test`;
  const fixtureUrl = new URL(databaseUrl!);
  fixtureUrl.pathname = "/postgres";
  const admin = new Client({ connectionString: fixtureUrl.toString() });
  await admin.connect();
  let fixturePool: ReturnType<typeof createDatabasePool> | undefined;
  let databaseCreated = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    databaseCreated = true;
    fixtureUrl.pathname = `/${name}`;
    const connectionString = fixtureUrl.toString();
    await runMigrations({ connectionString, direction: "up" });
    await seedPilotProfile({ connectionString });
    fixturePool = createDatabasePool({ connectionString });
    const asset = fixtureAsset();
    const gc = new PostgresAssetGcRepository(fixturePool);
    const object = createAssetGcObjectV1({
      schemaVersion: "asset-gc-object.v1", objectId: "section7-image", workspaceId,
      kind: "ORIGINAL", status: "TERMINAL", assetId, assetVersionId, derivativeId: null,
      parentObjectId: null, canonicalObjectId: null, objectKey: asset.metadata.objectKey!,
      sha256: assetSha256, sizeBytes: 1024, reproducible: false, registeredAt: asset.createdAt.toISOString(),
      terminalAt: occurredAt, deletedAt: null,
    });
    assert.equal(await gc.registerObject(object), "RECORDED");
    const request = { workspaceId, cutoffAt: "2099-12-01T10:00:00.000Z", limit: 100 } as const;
    const before = await gc.readSection7Snapshots(request);
    assert.equal(before.evidence.some((item) => item.objectId === object.objectId), false);

    const catalog = new PostgresAssetCatalogRepository(fixturePool);
    await catalog.recordKnownVersion({
      assetVersionId, asset, tags: [], entities: [], provenanceComplete: true,
      ingestionDecision: null, derivative: null, rightsDecisions: [rightsDecision("SCENE")],
    });
    const latest = "2099-08-03T13:00:00.000Z";
    const fixtureLedger = new PostgresAssetUsageLedgerRepository(fixturePool);
    await fixtureLedger.record(entry("s7-007-section7-first-use"));
    await fixtureLedger.record(entry("s7-007-section7-last-use", latest));
    const result = await gc.readSection7Snapshots(request);
    assert.deepEqual(result.evidence.find((item) => item.objectId === object.objectId), {
      objectId: object.objectId, objectContentHash: object.contentHash,
      facts: { category: "RETAINED_IMAGE", lastUsedAt: latest },
    });
    assert.equal(result.snapshots.find((item) => item.object.objectId === object.objectId)?.protection.activeReferences, 1);
  } finally {
    await fixturePool?.end();
    try {
      if (databaseCreated) await admin.query(`DROP DATABASE "${name}"`);
    } finally {
      await admin.end();
    }
  }
});
