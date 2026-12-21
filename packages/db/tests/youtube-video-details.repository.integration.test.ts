import { pinLegacyThumbnailMigrationFixture } from "./helpers/thumbnail-profile-migration-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "pg";
import {
  youtubeMetadataApprovalHashV1, type YoutubeMetadataApprovalV1, type YoutubeVideoDetailsAuthority,
} from "@mediapilot/application";
import {
  createDatabasePool, PostgresPublicationAttemptStore, PostgresYoutubeMetadataApprovalRepository,
  PostgresYoutubeVideoDetailsStore,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import { seedCurrentAuthorityPair } from "./helpers/story-authority-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" || process.env.MEDIAPILOT_DB_SEED !== "1"
  || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("YouTube details integration requires disposable seeded PostgreSQL.");
}
const databaseName = `youtube_details_${process.pid}_test`;
const workspaceId = PILOT_FIXTURES.workspace.id;
const storyId = PILOT_FIXTURES.story.id;
const channelProfileId = PILOT_FIXTURES.channelProfile.id;
const actorId = PILOT_FIXTURES.owner.id;
const id = (n: number): string => `96000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const productionRunId = id(1), artifactId = id(2), platformConnectionId = id(3);
const publicationId = id(4), uploadAttemptId = id(5), workflowRunId = id(6), scriptVersionId = id(7);
const sha = "a".repeat(64), selectionHash = "b".repeat(64), rightsHash = "c".repeat(64);
const externalChannelId = "UCyeALrKVuzlN_O-sPZV6HjQ", videoId = "abcdefghijk";
const occurredAt = new Date("2099-10-15T10:00:00.000Z");
const operationKey = `youtube-video-details.v1:${"d".repeat(64)}`;
const context = { platform: "YOUTUBE", territory: "WORLDWIDE", transformations: [], attributionApplied: false };
const approvalBase = {
  schemaVersion: "youtube-metadata-approval.v1" as const, id: id(8), workspaceId, productionRunId, storyId,
  scriptVersionId, scriptOutputHash: sha, approvedBy: actorId, approvedAt: occurredAt.toISOString(),
  metadata: { title: "Explicit approved title", description: "Explicit approved description", tags: ["Media"], chapters: [], categoryId: null },
};
const approval: YoutubeMetadataApprovalV1 = { ...approvalBase, contentHash: youtubeMetadataApprovalHashV1(approvalBase) };
const authority = {
  workspaceId, productionRunId, artifactId, platformConnectionId, storyId, channelProfileId, externalChannelId,
  storyTitle: "Legacy immutable title", objectKey: `workspaces/${workspaceId}/production/${productionRunId}/final-media.mp4`,
  artifactSha256: sha, totalBytes: 1_000, publicationId, uploadAttemptId, videoId,
  scriptVersionId, scriptOutputHash: sha, durationSeconds: 60, approval,
  thumbnail: { selection: { selectionHash }, publicationRights: { decisionId: "publication-rights", decisionHash: rightsHash } },
} as unknown as YoutubeVideoDetailsAuthority;

function urlFor(name: string): string { const url = new URL(databaseUrl!); url.pathname = `/${name}`; return url.toString(); }
async function admin(operation: (client: Client) => Promise<unknown>): Promise<void> {
  const client = new Client({ connectionString: urlFor("postgres") });
  try { await client.connect(); await operation(client); } finally { await client.end(); }
}
async function dropDatabase(): Promise<void> {
  await admin(async (client) => {
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()", [databaseName]);
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}
await dropDatabase();
await admin((client) => client.query(`CREATE DATABASE "${databaseName}"`));
const connectionString = urlFor(databaseName);
const pool = createDatabasePool({ connectionString, maxConnections: 6 });
const store = new PostgresYoutubeVideoDetailsStore(pool);

test.before(async () => { await runMigrations({ connectionString, direction: "up" }); await seedPilotProfile({ connectionString }); });
test.after(async () => { await pool.end(); await dropDatabase(); });

test("0046 empty rollback/re-upgrade preserves all pre-existing data and migration checksums", async () => {
  const before = (await pool.query("SELECT to_jsonb(workspace) AS row FROM workspaces workspace ORDER BY id")).rows;
  const oldLedger = (await pool.query("SELECT * FROM schema_migrations WHERE name<'0046_youtube_video_details' ORDER BY name")).rows;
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
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0046_youtube_video_details");
  assert.equal((await pool.query("SELECT to_regclass('youtube_metadata_approvals') AS table_name")).rows[0]?.table_name, null);
  assert.deepEqual((await runMigrations({ connectionString, direction: "up" })).applied, ["0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure","0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
  assert.deepEqual((await pool.query("SELECT to_jsonb(workspace) AS row FROM workspaces workspace ORDER BY id")).rows, before);
  assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE name<'0046_youtube_video_details' ORDER BY name")).rows, oldLedger);
});

test("approval boundary rejects unknown production and non-editorial authenticated users", async () => {
  const repository = new PostgresYoutubeMetadataApprovalRepository(pool);
  await assert.rejects(repository.approve({ workspaceId, productionRunId, scriptVersionId, actorId,
    metadata: approval.metadata, occurredAt }), { code: "YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID" });
  await assert.rejects(repository.approve({ workspaceId, productionRunId, scriptVersionId, actorId: id(90),
    metadata: approval.metadata, occurredAt }), { code: "YOUTUBE_METADATA_APPROVAL_FORBIDDEN" });
  assert.equal(Number((await pool.query("SELECT count(*) FROM youtube_metadata_approvals")).rows[0]?.count), 0);
});

/** Only upstream historical records are synthetic. Every 0046 authority write uses normal triggers. */
test("confirmed checkpoint fixtures retain the previous immutable publication title/description", async () => {
  const frozen = await seedCurrentAuthorityPair(pool, {
    workspaceId, channelProfileId, actorId,
    strategyVersionId: id(10), templateVersionId: id(11), versionNumber: 1,
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(`UPDATE stories SET status='APPROVED',approved_by=$2,approved_at=$3,updated_at=$3,
      frozen_strategy_version_id=$4,frozen_template_version_id=$5 WHERE id=$1`,
      [storyId, actorId, occurredAt, frozen.strategy.strategyVersionId, frozen.template.templateVersionId]);
    await client.query(`INSERT INTO production_runs
      (id,workspace_id,story_id,channel_profile_id,format_type,status,strategy_version_id,template_version_id,requested_by,workflow_run_id,created_at,updated_at)
      VALUES ($1,$2,$3,$4,'YOUTUBE_LONG','COMPLETED',$5,$6,$7,$8,$9,$9)`,
      [productionRunId, workspaceId, storyId, channelProfileId, frozen.strategy.strategyVersionId, frozen.template.templateVersionId, actorId, workflowRunId, occurredAt]);
    await pinLegacyThumbnailMigrationFixture(client, productionRunId);
    await client.query(`INSERT INTO workflow_runs
      (id,workspace_id,workflow_definition_id,production_run_id,status,current_stage,correlation_id,started_at,finished_at,created_at)
      VALUES ($1,$2,$3,$4,'SUCCEEDED','platform.upload',$5,$6,$6,$6)`,
      [workflowRunId, workspaceId, PILOT_FIXTURES.workflowDefinition.id, productionRunId, id(13), occurredAt]);
    await client.query(`INSERT INTO script_versions
      (id,story_id,version_number,format_key,prompt_version_id,language,story_version,facts_version,output_schema_id,input_hash,output_hash,
       structured_output,title_candidate,script_text,word_count,estimated_duration_ms,fact_map,status,approved_by,approved_at,created_at)
      VALUES ($1,$2,1,'YOUTUBE_LONG',$3,'fr',1,1,'mediapilot://prompts/script/output/v1',$4,$4,
        '{}','Approved script title','Approved script text',3,60000,'{}','APPROVED',$5,$6,$6)`,
      [scriptVersionId, storyId, id(14), sha, actorId, occurredAt]);
    await client.query(`INSERT INTO step_runs
      (id,workflow_run_id,step_key,status,attempt_count,max_attempts,output_ref,started_at,finished_at,created_at)
      VALUES ($1,$2,'review.script','SUCCEEDED',1,1,$3,$4,$4,$4)`,
      [id(15), workflowRunId, { scriptVersionId, outputHash: sha }, occurredAt]);
    await client.query(`INSERT INTO artifacts
      (id,workspace_id,production_run_id,artifact_type,object_key,mime_type,size_bytes,sha256,duration_ms,metadata,status,created_at,ready_at)
      VALUES ($1,$2,$3,'VIDEO_MASTER',$4,'video/mp4',1000,$5,60000,$7,'READY',$6,$6)`,
      [artifactId, workspaceId, productionRunId, authority.objectKey, sha, occurredAt,
        { artifactId, generationKey: "render-video.v1:synthetic", scriptVersionId,
          voiceConfigVersion: "voice-v1", storageArtifactId: "final-media-video-v1" }]);
    await client.query(`INSERT INTO platform_connections
      (id,workspace_id,channel_profile_id,platform,external_channel_id,access_token_ciphertext,scopes,status,created_at,updated_at)
      VALUES ($1,$2,$3,'YOUTUBE',$4,$5,'[]','ACTIVE',$6,$6)`,
      [platformConnectionId, workspaceId, channelProfileId, externalChannelId, Buffer.from("synthetic-ciphertext"), occurredAt]);
    await client.query(`INSERT INTO publications
      (id,workspace_id,production_run_id,story_id,channel_profile_id,platform_connection_id,artifact_id,external_channel_id,title,description,external_video_id,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Legacy immutable title','Legacy immutable description',$9,$10,$10)`,
      [publicationId, workspaceId, productionRunId, storyId, channelProfileId, platformConnectionId, artifactId, externalChannelId, videoId, occurredAt]);
    await client.query(`INSERT INTO publication_attempts
      (id,publication_id,step_run_id,idempotency_key,status,external_video_id,confirmed_channel_id,confirmed_privacy_status,started_at,finished_at,updated_at)
      VALUES ($1,$2,$3,$4,'CONFIRMED',$5,$6,'private',$7,$7,$7)`,
      [uploadAttemptId, publicationId, id(12), `youtube-upload.v1:${sha}`, videoId, externalChannelId, occurredAt]);
    const provenance = { assetId: "visual", assetVersionId: "visual.v1", assetSha256: sha, useContext: context };
    const review = { schemaVersion: "production-review-decision.v1", decisionId: "review-details", workspaceId, productionRunId,
      workflowRunId, reviewerId: actorId, decision: "APPROVE", qualityControlInputHash: sha,
      thumbnailSelection: { selectionHash, selectedVariantId: "thumbnail-a", selectedVariantIdentity: "thumbnail-a-identity",
        candidates: [{ variantId: "thumbnail-a", variantIdentity: "thumbnail-a-identity", provenance }] } };
    await client.query(`INSERT INTO production_review_decisions
      (id,workspace_id,production_run_id,workflow_run_id,reviewer_id,decision,decision_snapshot,quality_control_report)
      VALUES ('review-details',$1,$2,$3,$4,'APPROVE',$5,'{}')`, [workspaceId, productionRunId, workflowRunId, actorId, review]);
    const rights = { decisionId: "publication-rights", decisionHash: rightsHash, assetVersionId: "visual.v1", assetId: "visual",
      assetSha256: sha, workspaceId, channelProfileId, usePurpose: "PUBLICATION", useContext: context,
      evaluatedAt: occurredAt.toISOString(), decision: "ALLOW" };
    await client.query(`INSERT INTO asset_catalog_rights_decisions
      (decision_id,asset_version_id,workspace_id,channel_profile_id,use_purpose,use_context_snapshot,decision_hash,decision_snapshot,evaluated_at)
      VALUES ('publication-rights','visual.v1',$1,$2,'PUBLICATION',$3,$4,$5,$6)`,
      [workspaceId, channelProfileId, context, rightsHash, rights, occurredAt]);
    await client.query("SET LOCAL session_replication_role = origin");
    // Exercise the real 0046 membership/script/workflow/production scope guard and audit.
    await client.query(`INSERT INTO youtube_metadata_approvals
      (id,workspace_id,production_run_id,story_id,script_version_id,script_output_hash,approved_by,approved_at,content_hash,approval_snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [approval.id, workspaceId, productionRunId, storyId, scriptVersionId, sha, actorId, occurredAt, approval.contentHash, approval]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
  const frozenStory = (await pool.query(`SELECT story.frozen_strategy_version_id,story.frozen_template_version_id
    FROM stories story JOIN production_runs production ON production.story_id=story.id
    WHERE production.id=$1 AND story.frozen_strategy_version_id=production.strategy_version_id
      AND story.frozen_template_version_id=production.template_version_id`, [productionRunId])).rows;
  assert.deepEqual(frozenStory, [{ frozen_strategy_version_id: id(10), frozen_template_version_id: id(11) }]);
  const original = (await pool.query("SELECT title,description FROM publications WHERE id=$1", [publicationId])).rows[0];
  assert.deepEqual(original, { title: "Legacy immutable title", description: "Legacy immutable description" });
  const other = { ...approvalBase, id: id(99), scriptVersionId: id(98) };
  const alternate = { ...other, contentHash: youtubeMetadataApprovalHashV1(other) };
  await assert.rejects(pool.query(`INSERT INTO youtube_metadata_approvals
    (id,workspace_id,production_run_id,story_id,script_version_id,script_output_hash,approved_by,approved_at,content_hash,approval_snapshot)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [alternate.id, workspaceId, productionRunId, storyId, alternate.scriptVersionId, sha, actorId, occurredAt, alternate.contentHash, alternate]), /approval scope is invalid/u);
  const approvalAudit = (await pool.query("SELECT after_summary FROM audit_logs WHERE resource_type='YoutubeMetadataApproval' AND resource_id=$1", [approval.id])).rows;
  assert.equal(approvalAudit.length, 1);
  assert.equal(JSON.stringify(approvalAudit).includes(approval.metadata.description), false);
  await assert.rejects(pool.query("UPDATE youtube_metadata_approvals SET content_hash=$2 WHERE id=$1", [approval.id, sha]), /immutable/u);
  await assert.rejects(pool.query("DELETE FROM youtube_metadata_approvals WHERE id=$1", [approval.id]), /immutable/u);
  await assert.rejects(pool.query("TRUNCATE youtube_metadata_approvals CASCADE"), /immutable/u);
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
  try { await assert.rejects(runMigrations({ connectionString, direction: "down" }), /Cannot roll back 0046/u); }
  finally { await runMigrations({ connectionString, direction: "up" }); }
});

test("upload and details share one exclusive publication lock", async () => {
  await store.withExclusive(authority, async () => {
    await assert.rejects(new PostgresPublicationAttemptStore(pool).withExclusive(authority, async () => undefined), { code: "YOUTUBE_PUBLICATION_BUSY" });
    await assert.rejects(store.withExclusive(authority, async () => undefined), { code: "YOUTUBE_PUBLICATION_BUSY" });
  });
});

test("reservation is stable, changed approval/PNG replay conflicts, CAS transitions audit atomically", async () => {
  const reserve = { authority, operationKey, pngSha256: sha, renderer: "r".repeat(256), occurredAt };
  await store.withExclusive(authority, async (repository) => {
    for (const renderer of ["", "r".repeat(257), "renderer/invalid"]) {
      await assert.rejects(repository.reserve({ ...reserve, renderer }), /check constraint.*renderer/iu);
    }
    assert.deepEqual(await repository.reserve(reserve), { phase: "RESERVED", operationKey });
    assert.deepEqual(await repository.reserve(reserve), { phase: "RESERVED", operationKey });
    await assert.rejects(repository.reserve({ ...reserve, pngSha256: rightsHash }), /conflicts/u);
    await assert.rejects(repository.reserve({ ...reserve, renderer: "other-v1" }), /conflicts/u);
    await repository.transition({ publicationId, operationKey, from: "RESERVED", to: "METADATA_DISPATCHED", errorCode: null, occurredAt });
    await assert.rejects(repository.transition({ publicationId, operationKey, from: "RESERVED", to: "METADATA_DISPATCHED", errorCode: null, occurredAt }), /conflicts/u);
    await assert.rejects(repository.transition({ publicationId, operationKey, from: "METADATA_DISPATCHED", to: "RESERVED", errorCode: null, occurredAt }), /transition is invalid/u);
    assert.deepEqual(await repository.reserve(reserve), { phase: "METADATA_DISPATCHED", operationKey });
    await repository.transition({ publicationId, operationKey, from: "METADATA_DISPATCHED", to: "METADATA_VERIFIED", errorCode: null, occurredAt });
    await repository.transition({ publicationId, operationKey, from: "METADATA_VERIFIED", to: "THUMBNAIL_DISPATCHED", errorCode: null, occurredAt });
    await repository.transition({ publicationId, operationKey, from: "THUMBNAIL_DISPATCHED", to: "CONFIRMED", errorCode: null, occurredAt });
    assert.deepEqual(await repository.reserve(reserve), { phase: "CONFIRMED", operationKey });
    await assert.rejects(repository.transition({ publicationId, operationKey, from: "CONFIRMED", to: "BLOCKED", errorCode: "YOUTUBE_METADATA_UPDATE_FAILED", occurredAt }), /immutable/u);
  });
  const audit = await pool.query("SELECT after_summary FROM audit_logs WHERE resource_type='YoutubeVideoDetails' AND resource_id=$1 ORDER BY after_summary->>'version'", [publicationId]);
  assert.equal(audit.rowCount, 5);
  assert.equal(JSON.stringify(audit.rows).includes(approval.metadata.description), false);
  assert.equal(JSON.stringify(audit.rows).includes("Legacy immutable description"), false);
  await assert.rejects(pool.query("DELETE FROM youtube_video_details_checkpoints WHERE publication_id=$1", [publicationId]), /cannot be deleted/u);
  await assert.rejects(pool.query("TRUNCATE youtube_video_details_checkpoints"), /immutable/u);
  const original = (await pool.query("SELECT title,description FROM publications WHERE id=$1", [publicationId])).rows[0];
  assert.deepEqual(original, { title: "Legacy immutable title", description: "Legacy immutable description" });
});

test("forged approval content cannot reserve against a durable existing approval ID", async () => {
  const forged = { ...authority, approval: { ...approval, metadata: { ...approval.metadata, title: "Unapproved" } } };
  await new PostgresYoutubeVideoDetailsStore(pool).withExclusive(forged, async (repository) => {
    await assert.rejects(repository.reserve({ authority: forged, operationKey, pngSha256: sha, renderer: "resvg-v1", occurredAt }), /conflicts/u);
  });
});
