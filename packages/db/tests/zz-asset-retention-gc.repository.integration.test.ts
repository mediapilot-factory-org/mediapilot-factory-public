import assert from "node:assert/strict";
import test from "node:test";

import {
  AssetGarbageCollector,
  AssetGcError,
  type AssetGcObjectStore,
  type AssetGcStorageDeleteResult,
  type AssetGcStorageHeadResult,
} from "@mediapilot/application";
import {
  createAssetGcObjectV1,
  type AssetGcObjectKind,
  type AssetGcObjectV1,
} from "@mediapilot/domain";

import {
  PostgresAssetGcRepository,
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
  throw new Error("Asset retention GC integration tests require disposable test PostgreSQL.");
}

const workspaceId = PILOT_FIXTURES.workspace.id;
const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 6 });
const repository = new PostgresAssetGcRepository(pool);
const terminalAt = "2025-01-01T00:00:00.000Z";
const cutoffAt = "2026-08-03T12:00:00.000Z";

function object(input: Readonly<{
  objectId: string;
  kind: AssetGcObjectKind;
  suffix: string;
  parentObjectId?: string | null;
  canonicalObjectId?: string | null;
  derivativeId?: string | null;
  assetId?: string | null;
  assetVersionId?: string | null;
  reproducible?: boolean;
  sizeBytes?: number;
}>): AssetGcObjectV1 {
  return createAssetGcObjectV1({
    schemaVersion: "asset-gc-object.v1",
    objectId: input.objectId,
    workspaceId,
    kind: input.kind,
    status: "TERMINAL",
    assetId: input.assetId ?? null,
    assetVersionId: input.assetVersionId ?? null,
    derivativeId: input.derivativeId ?? null,
    parentObjectId: input.parentObjectId ?? null,
    canonicalObjectId: input.canonicalObjectId ?? null,
    objectKey: `workspaces/${workspaceId}/gc-integration/${input.suffix}`,
    sha256: input.suffix.charCodeAt(0).toString(16).padStart(2, "0").repeat(32),
    sizeBytes: input.sizeBytes ?? 1_024,
    reproducible: input.reproducible ?? false,
    registeredAt: "2024-12-01T00:00:00.000Z",
    terminalAt,
    deletedAt: null,
  });
}

class DisposableObjectStore implements AssetGcObjectStore {
  public readonly deletedKeys: string[] = [];
  public readonly headKeys: string[] = [];

  public constructor(
    private readonly objects: Map<string, Readonly<{ sha256: string; sizeBytes: number }>>,
    private readonly unknownHead = false,
  ) {}

  public async headExact(input: Readonly<{ workspaceId: string; objectKey: string }>): Promise<AssetGcStorageHeadResult> {
    assert.equal(input.workspaceId, workspaceId);
    this.headKeys.push(input.objectKey);
    if (this.unknownHead) return { status: "UNKNOWN" };
    const found = this.objects.get(input.objectKey);
    return found === undefined ? { status: "NOT_FOUND" } : { status: "FOUND", ...found };
  }

  public async deleteExact(input: Readonly<{ workspaceId: string; objectKey: string; expectedSha256: string; expectedSizeBytes: number }>): Promise<AssetGcStorageDeleteResult> {
    assert.equal(input.workspaceId, workspaceId);
    const found = this.objects.get(input.objectKey);
    if (found === undefined) return { status: "NOT_FOUND" };
    assert.equal(input.expectedSha256, found.sha256);
    assert.equal(input.expectedSizeBytes, found.sizeBytes);
    this.deletedKeys.push(input.objectKey);
    this.objects.delete(input.objectKey);
    return { status: "DELETED" };
  }
}

test.before(async () => {
  await runMigrations({ connectionString: databaseUrl, direction: "up" });
  await seedPilotProfile({ connectionString: databaseUrl });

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
  const rollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(rollback.rolledBack, "0017_asset_retention_gc");
  const reupgrade = await runMigrations({ connectionString: databaseUrl, direction: "up" });
  assert.deepEqual(reupgrade.applied, [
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
  const rollback = await runMigrations({ connectionString: databaseUrl, direction: "down" });
  assert.equal(rollback.rolledBack, "0017_asset_retention_gc");
  const reupgrade = await runMigrations({ connectionString: databaseUrl, direction: "up" });
  assert.deepEqual(reupgrade.applied, [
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

test("DRY_RUN persists exact blockers and APPLY deletes only through an explicitly enabled disposable store", async () => {
  const original = object({
    objectId: "gc-original",
    kind: "ORIGINAL",
    suffix: "original",
    assetId: "gc-asset",
    assetVersionId: "gc-asset-version",
  });
  const derivative = object({
    objectId: "gc-derivative",
    kind: "DERIVATIVE",
    suffix: "derivative",
    parentObjectId: original.objectId,
    derivativeId: "gc-derivative-id",
    assetId: "gc-asset",
    assetVersionId: "gc-asset-version",
    reproducible: true,
  });
  const duplicate = object({
    objectId: "gc-duplicate",
    kind: "DEDUPLICATE_COPY",
    suffix: "duplicate",
    canonicalObjectId: original.objectId,
  });
  const quarantine = object({ objectId: "gc-quarantine", kind: "QUARANTINE", suffix: "quarantine" });
  const evidence = object({ objectId: "gc-rights-evidence", kind: "RIGHTS_EVIDENCE", suffix: "evidence" });
  for (const entry of [original, derivative, duplicate, quarantine, evidence]) {
    assert.equal(await repository.registerObject(entry), "RECORDED");
    assert.equal(await repository.registerObject(entry), "REPLAYED");
  }
  for (const entry of [original, evidence]) {
    for (const divergent of [
      createAssetGcObjectV1({ ...entry, sha256: "f".repeat(64) }),
      createAssetGcObjectV1({ ...entry, objectId: `${entry.objectId}-different-identity` }),
    ]) {
      await assert.rejects(repository.registerObject(divergent), (error: unknown) =>
        error instanceof AssetGcError && error.code === "ASSET_GC_INTEGRITY_CONFLICT");
    }
    assert.equal(await repository.registerObject(entry), "REPLAYED");
    assert.deepEqual(await repository.findRegisteredObject({ workspaceId, objectId: entry.objectId }), entry);
  }
  assert.deepEqual(
    await repository.findRegisteredObject({ workspaceId, objectId: original.objectId }),
    original,
  );
  assert.deepEqual(
    await repository.findRegisteredObject({ workspaceId, objectId: evidence.objectId }),
    evidence,
  );
  assert.equal(
    await repository.findRegisteredObject({ workspaceId, objectId: "absent-object" }),
    null,
  );
  await repository.placeHold({
    workspaceId,
    holdId: "gc-hold-quarantine",
    objectId: quarantine.objectId,
    holdKind: "HUMAN",
    reason: "Human review remains open.",
    placedBy: "integration-test",
    placedAt: "2026-08-03T10:00:00.000Z",
  });

  const objects = new Map([
    [derivative.objectKey, { sha256: derivative.sha256, sizeBytes: derivative.sizeBytes }],
    [duplicate.objectKey, { sha256: duplicate.sha256, sizeBytes: duplicate.sizeBytes }],
  ]);
  const store = new DisposableObjectStore(objects);
  const disabled = new AssetGarbageCollector(repository, store);
  const report = await disabled.dryRun({ workspaceId, cutoffAt });
  assert.deepEqual(report.counts, { ELIGIBLE: 2, PROTECTED: 3, REVIEW: 0 });
  assert.equal(report.eligibleBytes, derivative.sizeBytes + duplicate.sizeBytes);
  assert.equal(store.headKeys.length, 0);
  assert.equal(store.deletedKeys.length, 0);
  assert.match(report.candidates.find((item) => item.objectId === original.objectId)?.reasons[0]?.code ?? "", /GC_PARENT_REQUIRED_BY_DERIVATIVE/);
  assert.match(report.candidates.find((item) => item.objectId === quarantine.objectId)?.reasons[0]?.code ?? "", /GC_HOLD_PROTECTED/);
  assert.match(report.candidates.find((item) => item.objectId === evidence.objectId)?.reasons[0]?.code ?? "", /GC_RIGHTS_EVIDENCE_PROTECTED/);

  await assert.rejects(
    disabled.apply({ workspaceId, runId: report.runId, reportHash: report.reportHash, activation: "S7_008_EXPLICIT_APPLY", occurredAt: cutoffAt }),
    (error: unknown) => error instanceof AssetGcError && error.code === "ASSET_GC_APPLY_DISABLED",
  );

  const enabled = new AssetGarbageCollector(repository, store, { applyEnabled: true });
  const applied = await enabled.apply({
    workspaceId,
    runId: report.runId,
    reportHash: report.reportHash,
    activation: "S7_008_EXPLICIT_APPLY",
    occurredAt: cutoffAt,
  });
  assert.deepEqual(applied, {
    outcome: "COMPLETED",
    deleted: 2,
    reconciled: 0,
    skipped: 0,
    stoppedAtCandidateIdentity: null,
  });
  assert.deepEqual(store.deletedKeys.sort(), [derivative.objectKey, duplicate.objectKey].sort());

  const tombstones = await pool.query<{ object_id: string; lifecycle_status: string; deleted_at: Date | null }>(`
    SELECT object_id, lifecycle_status, deleted_at FROM asset_gc_objects
    WHERE workspace_id = $1 AND object_id IN ($2, $3) ORDER BY object_id
  `, [workspaceId, derivative.objectId, duplicate.objectId]);
  assert.equal(tombstones.rows.length, 2);
  assert.ok(tombstones.rows.every((row) => row.lifecycle_status === "BLOB_DELETED" && row.deleted_at !== null));
});

test("uncertain storage results stop the batch and require reconciliation without blind retry", async () => {
  const uncertain = object({
    objectId: "gc-uncertain-derivative",
    kind: "DERIVATIVE",
    suffix: "uncertain",
    parentObjectId: "gc-original",
    derivativeId: "gc-uncertain-derivative-id",
    assetId: "gc-asset",
    assetVersionId: "gc-asset-version",
    reproducible: true,
  });
  await repository.registerObject(uncertain);
  const store = new DisposableObjectStore(new Map(), true);
  const collector = new AssetGarbageCollector(repository, store, { applyEnabled: true });
  const report = await collector.dryRun({ workspaceId, cutoffAt: "2026-08-03T13:00:00.000Z" });
  const result = await collector.apply({
    workspaceId,
    runId: report.runId,
    reportHash: report.reportHash,
    activation: "S7_008_EXPLICIT_APPLY",
    occurredAt: "2026-08-03T13:00:00.000Z",
  });
  assert.equal(result.outcome, "RECONCILIATION_REQUIRED");
  assert.equal(store.headKeys.length, 1);
  assert.equal(store.deletedKeys.length, 0);
  const state = await pool.query<{ lifecycle_status: string }>(`
    SELECT lifecycle_status FROM asset_gc_objects WHERE workspace_id = $1 AND object_id = $2
  `, [workspaceId, uncertain.objectId]);
  assert.equal(state.rows[0]?.lifecycle_status, "RECONCILIATION_REQUIRED");
  await assert.rejects(
    collector.apply({ workspaceId, runId: report.runId, reportHash: report.reportHash, activation: "S7_008_EXPLICIT_APPLY", occurredAt: "2026-08-03T13:01:00.000Z" }),
    (error: unknown) => error instanceof AssetGcError && error.code === "ASSET_GC_RUN_MISMATCH",
  );
  assert.equal(store.headKeys.length, 1);
});

test("GC reports and tombstones reject mutation, hard delete, truncate and cascading FKs", async () => {
  await assert.rejects(pool.query(`UPDATE asset_gc_runs SET report_snapshot = '{}'::jsonb WHERE workspace_id = $1`, [workspaceId]));
  await assert.rejects(pool.query("DELETE FROM asset_gc_candidates WHERE workspace_id = $1", [workspaceId]));
  await assert.rejects(pool.query("DELETE FROM asset_gc_objects WHERE workspace_id = $1", [workspaceId]));
  await assert.rejects(pool.query("TRUNCATE asset_gc_runs"));
  const cascades = await pool.query<{ count: string }>(`
    SELECT count(*)::text AS count
    FROM pg_constraint
    WHERE connamespace = 'public'::regnamespace
      AND conrelid IN (
        'asset_gc_objects'::regclass, 'asset_gc_holds'::regclass,
        'asset_gc_runs'::regclass, 'asset_gc_candidates'::regclass
      )
      AND confdeltype = 'c'
  `);
  assert.equal(cascades.rows[0]?.count, "0");
});
