import { pinLegacyThumbnailMigrationFixture } from "./helpers/thumbnail-profile-migration-fixture.js";
import {withSyntheticDisclosure} from "../../domain/tests/synthetic-disclosure-fixture.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { AssetGarbageCollector, YoutubeResumableSessionUriCipher, YoutubeAccessTokenCipher, publicationUploadKey, type YoutubePublicationAuthority, StepExecutionError } from "@mediapilot/application";
import { Client, type PoolClient } from "pg";

import {
  PostgresAssetGcRepository,
  PostgresYoutubeResumableUploadSessionRepository,
  PostgresPublicationAttemptStore,
  PostgresYoutubeAccessTokenEnvelopeReader,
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
  throw new Error("YouTube resumable session integration requires disposable seeded PostgreSQL.");
}

const databaseName = `youtube_resumable_${process.pid}_test`;
const ids = Object.freeze({
  production: "94000000-0000-4000-8000-000000000001",
  workflow: "94000000-0000-4000-8000-000000000002",
  step: "94000000-0000-4000-8000-000000000003",
  artifact: "94000000-0000-4000-8000-000000000004",
  connection: "94000000-0000-4000-8000-000000000005",
});
const objectKey = `workspaces/${PILOT_FIXTURES.workspace.id}/production/${ids.production}/final-media.mp4`;
const artifactSha256 = "d".repeat(64);
const totalBytes = 20_000_000;
const occurredAt = new Date("2099-10-07T10:00:00.000Z");
const keyRing = {
  activeKeyVersion: "v1",
  keys: { v1: Buffer.alloc(32, 83).toString("base64url") },
} as const;
const sessionCipher = new YoutubeResumableSessionUriCipher(keyRing);
const sessionUri = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=secret";

function urlFor(name: string): string {
  const url = new URL(databaseUrl!);
  url.pathname = `/${name}`;
  return url.toString();
}

async function admin<T>(operation: (client: Client) => Promise<T>): Promise<T> {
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
  await admin(async (client) => {
    await client.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [databaseName],
    );
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}

async function createDatabase(): Promise<string> {
  await dropDatabase();
  await admin((client) => client.query(`CREATE DATABASE "${databaseName}"`));
  return urlFor(databaseName);
}

const connectionString = await createDatabase();
const pool = createDatabasePool({ connectionString, maxConnections: 4 });
const repository = new PostgresYoutubeResumableUploadSessionRepository(pool);

test.before(async () => {
  await runMigrations({ connectionString, direction: "up" });
  await seedPilotProfile({ connectionString });
});

test.after(async () => {
  await pool.end();
  await dropDatabase();
});

test("migration 0044 rolls back and re-applies without touching 0043", async () => {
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
  const publicationDown = await runMigrations({ connectionString, direction: "down" });
  assert.equal(publicationDown.rolledBack, "0045_publication_attempts");
  const down = await runMigrations({ connectionString, direction: "down" });
  assert.equal(down.rolledBack, "0044_youtube_resumable_upload_sessions");
  const absent = await pool.query<{ table_name: string | null }>(
    "SELECT to_regclass('public.youtube_resumable_upload_sessions')::text AS table_name",
  );
  assert.equal(absent.rows[0]?.table_name, null);

  const up = await runMigrations({ connectionString, direction: "up" });
  assert.deepEqual(up.applied, ["0044_youtube_resumable_upload_sessions", "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure","0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
  const ledger = await pool.query<{ name: string }>(
    "SELECT name FROM schema_migrations WHERE name IN ('0043_youtube_channel_verification', '0044_youtube_resumable_upload_sessions') ORDER BY name",
  );
  assert.deepEqual(ledger.rows.map((row) => row.name), [
    "0043_youtube_channel_verification",
    "0044_youtube_resumable_upload_sessions",
  ]);
});

test("reserves once, checkpoints confirmed progress, and clears the URI on terminal state", async () => {
  const client = await pool.connect();
  try {
    await client.query("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO production_runs (
         id, workspace_id, story_id, channel_profile_id, format_type, status,
         strategy_version_id, template_version_id, requested_by, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'COMPLETED', $5, $6, $7, $8, $8)`,
      [ids.production, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.story.id, PILOT_FIXTURES.channelProfile.id, "94000000-0000-4000-8000-000000000006", "94000000-0000-4000-8000-000000000007", PILOT_FIXTURES.owner.id, occurredAt],
    );
    await pinLegacyThumbnailMigrationFixture(client, ids.production);
    await client.query(
      `INSERT INTO workflow_runs (
         id, workspace_id, workflow_definition_id, production_run_id, status,
         current_stage, correlation_id, started_at, finished_at, created_at
       ) VALUES ($1, $2, $3, $4, 'SUCCEEDED', 'platform.upload', $5, $6, $6, $6)`,
      [ids.workflow, PILOT_FIXTURES.workspace.id, "94000000-0000-4000-8000-000000000008", ids.production, "94000000-0000-4000-8000-000000000009", occurredAt],
    );
    await client.query("UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1", [ids.production, ids.workflow]);
    await client.query(
      `INSERT INTO step_runs (
         id, workflow_run_id, step_key, status, attempt_count, max_attempts,
         created_at
       ) VALUES ($1, $2, 'platform.upload', 'QUEUED', 0, 3, $3)`,
      [ids.step, ids.workflow, occurredAt],
    );
    await client.query(
      `INSERT INTO artifacts (
         id, workspace_id, production_run_id, artifact_type, object_key,
         mime_type, size_bytes, sha256, duration_ms, metadata, status,
         created_at, ready_at
       ) VALUES ($1, $2, $3, 'VIDEO_MASTER', $4, 'video/mp4', $5, $6,
         60000, jsonb_build_object(
           'artifactId', ($1::uuid)::text,
           'generationKey', 'render-video.v1:' || repeat('4', 64),
           'scriptVersionId', '94000000-0000-4000-8000-000000000011',
           'voiceConfigVersion', 'voice-v1',
           'storageArtifactId', 'final-media-video-v1',
           'finalMediaIdentity', 'final-media.v1:test'
         ),
         'READY', $7, $7)`,
      [ids.artifact, PILOT_FIXTURES.workspace.id, ids.production, objectKey, totalBytes, artifactSha256, occurredAt],
    );
    await client.query(
      `INSERT INTO platform_connections (
         id, workspace_id, channel_profile_id, platform, external_channel_id,
         access_token_ciphertext, scopes, status, created_at, updated_at
       ) VALUES ($1, $2, $3, 'YOUTUBE', 'UCyeALrKVuzlN_O-sPZV6HjQ', $4,
         '["https://www.googleapis.com/auth/youtube.readonly","https://www.googleapis.com/auth/youtube.upload"]'::jsonb,
         'ACTIVE', $5, $5)`,
      [ids.connection, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.channelProfile.id, Buffer.from("synthetic-ciphertext"), occurredAt],
    );
  } finally {
    await client.query("SET session_replication_role = origin");
    client.release();
  }

  const input = Object.freeze({
    stepRunId: ids.step,
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId: ids.production,
    artifactId: ids.artifact,
    platformConnectionId: ids.connection,
    objectKey,
    artifactSha256,
    totalBytes,
    occurredAt,
  });
  const first = await repository.reserve(input);
  assert.equal(first.outcome, "CREATED");
  assert.equal(first.session.status, "RESERVED");
  assert.equal(first.session.version, 1);

  const replay = await repository.reserve(input);
  assert.equal(replay.outcome, "EXISTING");
  assert.equal(replay.session.id, first.session.id);
  await assert.rejects(repository.reserve({ ...input, totalBytes: totalBytes + 1 }));

  await assert.rejects(pool.query(
    "UPDATE youtube_resumable_upload_sessions SET status = 'ACTIVE', session_uri_key_version = 'v1', version = version + 1 WHERE id = $1",
    [first.session.id],
  ));
  await assert.rejects(pool.query(
    "UPDATE youtube_resumable_upload_sessions SET next_byte_offset = total_bytes + 1, version = version + 1 WHERE id = $1",
    [first.session.id],
  ));
  await assert.rejects(pool.query(
    "UPDATE youtube_resumable_upload_sessions SET status = 'NOT_ALLOWED', version = version + 1 WHERE id = $1",
    [first.session.id],
  ));
  await assert.rejects(pool.query(
    `INSERT INTO youtube_resumable_upload_sessions (
       id, step_run_id, workspace_id, production_run_id, artifact_id,
       platform_connection_id, object_key, artifact_sha256, total_bytes, status
     ) VALUES ('94000000-0000-4000-8000-000000000010', $1, $2, $3, $4, $5, $6, $7, $8, 'RESERVED')`,
    [ids.step, PILOT_FIXTURES.workspace.id, ids.production, ids.artifact, ids.connection, objectKey, artifactSha256, totalBytes],
  ));

  const active = await repository.activate({
    sessionId: first.session.id,
    expectedVersion: 1,
    encryptedSessionUri: sessionCipher.encrypt(sessionUri),
    occurredAt: new Date("2099-10-07T10:00:01.000Z"),
  });
  assert.equal(active.status, "ACTIVE");
  assert.equal(active.version, 2);
  assert.equal(sessionCipher.decrypt(active.encryptedSessionUri!), sessionUri);

  const confirmed = await repository.confirmOffset({
    sessionId: active.id,
    expectedVersion: active.version,
    nextByteOffset: 8 * 1024 * 1024,
    occurredAt: new Date("2099-10-07T10:00:02.000Z"),
  });
  assert.equal(confirmed.nextByteOffset, 8 * 1024 * 1024);

  const completed = await repository.complete({
    sessionId: confirmed.id,
    expectedVersion: confirmed.version,
    externalVideoId: "abc123_DEF-",
    occurredAt: new Date("2099-10-07T10:00:03.000Z"),
  });
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.nextByteOffset, totalBytes);
  assert.equal(completed.encryptedSessionUri, null);
  assert.equal(completed.externalVideoId, "abc123_DEF-");
  assert.equal(completed.terminalAt?.toISOString(), "2099-10-07T10:00:03.000Z");

  const persisted = await pool.query<{
    session_uri_ciphertext: Buffer | null;
    session_uri_key_version: string | null;
    session_uri_iv: Buffer | null;
    session_uri_auth_tag: Buffer | null;
  }>("SELECT session_uri_ciphertext, session_uri_key_version, session_uri_iv, session_uri_auth_tag FROM youtube_resumable_upload_sessions WHERE id = $1", [completed.id]);
  assert.deepEqual(persisted.rows[0], {
    session_uri_ciphertext: null,
    session_uri_key_version: null,
    session_uri_iv: null,
    session_uri_auth_tag: null,
  });
  assert.equal(JSON.stringify(persisted.rows[0]).includes(sessionUri), false);
  await assert.rejects(repository.confirmOffset({
    sessionId: completed.id,
    expectedVersion: completed.version,
    nextByteOffset: totalBytes,
    occurredAt: new Date("2099-10-07T10:00:04.000Z"),
  }));
});

test("foreign keys reject a session outside the exact durable scope", async () => {
  await assert.rejects(pool.query(
    "INSERT INTO youtube_resumable_upload_sessions (id, step_run_id, workspace_id, production_run_id, artifact_id, platform_connection_id, object_key, artifact_sha256, total_bytes, status) VALUES ('94000000-0000-4000-8000-000000000011', '94000000-0000-4000-8000-000000000012', $1, $2, $3, $4, $5, $6, $7, 'RESERVED')",
    [PILOT_FIXTURES.workspace.id, ids.production, ids.artifact, ids.connection, objectKey, artifactSha256, totalBytes],
  ));
});

test("S11-005 adopts exact completed transport, serializes commands, audits and protects rollback", async () => {
  const store = new PostgresPublicationAttemptStore(pool);
  const authority = withSyntheticDisclosure({
    workspaceId: PILOT_FIXTURES.workspace.id, productionRunId: ids.production, artifactId: ids.artifact,
    platformConnectionId: ids.connection, storyId: PILOT_FIXTURES.story.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id, externalChannelId: "UCyeALrKVuzlN_O-sPZV6HjQ",
    storyTitle: "Synthetic approved title", objectKey, artifactSha256, totalBytes,
    reviewerId:PILOT_FIXTURES.owner.id,productionReviewDecisionId:"synthetic-review-"+ids.production,finalMediaIdentity:"final-media.v1:test",
  });
  await seedDisclosureReview(authority);
  const input = { authority, stepRunId: ids.step, idempotencyKey: publicationUploadKey(authority), occurredAt };
  const other = { production:"94000000-0000-4000-8000-000000000021",workflow:"94000000-0000-4000-8000-000000000022",step:"94000000-0000-4000-8000-000000000023" };
  // Synthetic second production/step. No production service or real workflow is activated.
  const fixtureClient=await pool.connect();
  try {
    await fixtureClient.query("SET session_replication_role=replica");
    await fixtureClient.query(`INSERT INTO production_runs SELECT (jsonb_populate_record(NULL::production_runs,
      to_jsonb(p)||jsonb_build_object('id',$2::text,'workflow_run_id',$3::text))).*
      FROM production_runs p WHERE id=$1`,[ids.production,other.production,other.workflow]);
    await fixtureClient.query(`INSERT INTO workflow_runs SELECT (jsonb_populate_record(NULL::workflow_runs,
      to_jsonb(w)||jsonb_build_object('id',$2::text,'production_run_id',$3::text))).*
      FROM workflow_runs w WHERE id=$1`,[ids.workflow,other.workflow,other.production]);
    await fixtureClient.query(`INSERT INTO step_runs SELECT (jsonb_populate_record(NULL::step_runs,
      to_jsonb(s)||jsonb_build_object('id',$2::text,'workflow_run_id',$3::text))).*
      FROM step_runs s WHERE id=$1`,[ids.step,other.step,other.workflow]);
  } finally { await fixtureClient.query("SET session_replication_role=origin"); fixtureClient.release(); }
  const competingAuthority=withSyntheticDisclosure({...authority,productionRunId:other.production});
  await assert.rejects(store.withExclusive(competingAuthority,async attempts=>attempts.reserve({
    ...input,authority:competingAuthority,stepRunId:other.step,
  })),(error:unknown)=>error instanceof StepExecutionError&&error.code==="YOUTUBE_PUBLICATION_IDENTITY_CONFLICT");
  assert.equal((await pool.query("SELECT count(*)::integer n FROM publications")).rows[0].n,0);

  // A frozen expected channel is part of the credential lookup, before mutation.
  const envelope=new YoutubeAccessTokenCipher(keyRing).encrypt("synthetic-bound-access-token");
  await pool.query(`UPDATE platform_connections SET access_token_ciphertext=$2,access_token_key_version=$3,
    access_token_iv=$4,access_token_auth_tag=$5,token_expires_at=$6 WHERE id=$1`,
    [ids.connection,Buffer.from(envelope.ciphertext,"base64url"),envelope.keyVersion,Buffer.from(envelope.iv,"base64url"),Buffer.from(envelope.authTag,"base64url"),new Date("2099-10-08")]);
  const tokens=new PostgresYoutubeAccessTokenEnvelopeReader(pool);
  assert.ok(await tokens.findActive({workspaceId:authority.workspaceId,platformConnectionId:ids.connection,occurredAt,expectedExternalChannelId:authority.externalChannelId}));
  assert.equal(await tokens.findActive({workspaceId:authority.workspaceId,platformConnectionId:ids.connection,occurredAt,expectedExternalChannelId:"UC"+"z".repeat(22)}),null);

  let attemptId = "";
  await store.withExclusive(authority, async attempts => {
    const reserved = await attempts.reserve(input);
    assert.equal(reserved.outcome, "CREATED");
    assert.equal(reserved.attempt.status, "UPLOADED");
    assert.equal(reserved.attempt.transportScopeVerified, false);
    attemptId = reserved.attempt.id;
    const replay = await attempts.reserve(input);
    assert.equal(replay.outcome, "EXISTING");
    assert.equal(replay.attempt.id, attemptId);
    await assert.rejects(attempts.reserve({ ...input, stepRunId: "94000000-0000-4000-8000-000000000099" }));
    await assert.rejects(attempts.confirm({ attemptId, videoId: "abc123_DEF-", channelId: "UC" + "x".repeat(22), privacyStatus: "private", syntheticDisclosure:authority.syntheticDisclosure!,apiContainsSyntheticMedia:authority.syntheticDisclosure!.containsSyntheticMedia,occurredAt }));
    await attempts.recordUnknown({ attemptId, code: "YOUTUBE_PUBLICATION_VERIFICATION_FAILED", occurredAt });
  });
  // A second connection must fail before performing any logical command.
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>(r => { release = r; });
  const ready = new Promise<void>(r => { entered = r; });
  const first = store.withExclusive(authority, async () => { entered(); await held; });
  await ready;
  await assert.rejects(store.withExclusive(authority, async () => {
    assert.fail("competing operation must not run");
  }), (e: unknown) => e instanceof StepExecutionError && e.code === "YOUTUBE_PUBLICATION_BUSY");
  release();
  await first;
  await store.withExclusive(authority,async (_attempts,signal)=>{
    const abort=new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
    const backend=await pool.query<{pid:number}>(`SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND pid<>pg_backend_pid() AND state='idle'
        AND query LIKE 'SELECT pg_try_advisory_lock%' LIMIT 1`);
    assert.ok(backend.rows[0]);
    await pool.query("SELECT pg_terminate_backend($1)",[backend.rows[0].pid]);
    await abort;
    assert.equal(signal.aborted,true);
  });

  await store.withExclusive(authority, async attempts => {
    const replay = await attempts.reserve(input);
    assert.equal(replay.attempt.externalVideoId, "abc123_DEF-");
    await attempts.confirm({ attemptId, videoId: "abc123_DEF-", channelId: authority.externalChannelId, privacyStatus: "private", syntheticDisclosure:authority.syntheticDisclosure!,apiContainsSyntheticMedia:authority.syntheticDisclosure!.containsSyntheticMedia,occurredAt });
    assert.equal((await attempts.reserve(input)).attempt.status, "CONFIRMED");
    await assert.rejects(attempts.recordUnknown({ attemptId, code: "YOUTUBE_UPLOAD_RESULT_UNKNOWN", occurredAt }));
  });
  await assert.rejects(store.withExclusive({ ...authority, externalChannelId: "UC" + "z".repeat(22) }, async attempts =>
    attempts.reserve({ ...input, authority: { ...authority, externalChannelId: "UC" + "z".repeat(22) },
      idempotencyKey: publicationUploadKey({ ...authority, externalChannelId: "UC" + "z".repeat(22) }) })));
  const before = await pool.query("SELECT id,status,external_video_id FROM publication_attempts WHERE id=$1", [attemptId]);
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
  await assert.rejects(runMigrations({ connectionString, direction: "down" }), /Cannot roll back 0045/);
  assert.deepEqual((await pool.query("SELECT id,status,external_video_id FROM publication_attempts WHERE id=$1", [attemptId])).rows, before.rows);
  assert.deepEqual((await runMigrations({ connectionString, direction: "up" })).applied, ["0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure","0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
  const audit = await pool.query("SELECT before_summary,after_summary FROM audit_logs WHERE resource_id=$1 ORDER BY created_at", [attemptId]);
  assert.ok(audit.rowCount! >= 4);
  assert.equal(JSON.stringify(audit.rows).includes(sessionUri), false);
  assert.equal(JSON.stringify(audit.rows).includes("ciphertext"), false);
  assert.equal(JSON.stringify(audit.rows).includes("authorization"), false);
  assert.equal((await pool.query("SELECT count(*)::integer n FROM publication_attempts")).rows[0].n, 1);
});

async function seedRetouchFixture(client: PoolClient, input: {
  story: string; production: string; workflow: string; step: string; artifact: string; sequence: number;
}): Promise<Readonly<Record<string, unknown>>> {
  const { story, production, workflow, step, artifact, sequence } = input;
  const workspaceId = PILOT_FIXTURES.workspace.id;
  const channelProfileId = PILOT_FIXTURES.channelProfile.id;
  const namespace = createHash("sha256").update(JSON.stringify({ channelProfileId, workspaceId })).digest("hex");
  const scriptVersionId = randomUUID();
  const audioId = randomUUID();
  const generationId = randomUUID();
  const providerId = randomUUID();
  const correlationId = randomUUID();
  const generationKey = `fixture-audio-${generationId}`;
  const configVersion = "voice-config-fr-supertonic-f1-v1";
  const modelSha256 = "82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427";
  const checkpoint = {
    objectKey: `workspaces/${workspaceId}/productions/${production}/native-voice-checkpoints/${providerId}.wav`,
    sizeBytes: 1200, timepoints: [{ markName: "opening", timeMs: 0 }],
  };
  const audio = { workspaceId, productionRunId: production, artifactId: audioId, generationKey,
    objectKey: `workspaces/${workspaceId}/production/${production}/narration.wav`, sha256: "3".repeat(64), sizeBytes: 1200, durationMs: 60000 };
  await client.query(`INSERT INTO artifacts (id,workspace_id,production_run_id,artifact_type,object_key,mime_type,
    size_bytes,sha256,duration_ms,metadata,status,created_at,ready_at)
    VALUES ($1,$2,$3,'AUDIO',$4,'audio/wav',$5,$6,$7,$8::jsonb,'READY',$9,$9)`,
  [audioId, workspaceId, production, audio.objectKey, audio.sizeBytes, audio.sha256, audio.durationMs,
    JSON.stringify({ artifactId: audioId, generationKey, scriptVersionId, voiceConfigVersion: "fixture" }), occurredAt]);
  await client.query(`INSERT INTO audio_master_generations (id,workspace_id,production_run_id,workflow_run_id,step_run_id,
    script_version_id,artifact_id,generation_key,status,voice_config_version,voice_config_content_hash,voice_profile_key,
    ssml_builder_version,ssml_hash,input_characters,billable_characters,manifest_schema_version,manifest_json,manifest_sha256,
    correlation_id,attempt_number,created_at,updated_at,ready_at,provider_run_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'READY',$13,$9,'supertonic-f1-fr-v1','fixture',$9,1,0,'audio-master-manifest-v2',$10::jsonb,
    $9,$11,1,$12,$12,$12,$14)`,
  [generationId, workspaceId, production, workflow, step, scriptVersionId, audioId, generationKey, "4".repeat(64),
    JSON.stringify({ ...audio, workflowRunId: workflow, scriptVersionId,
      providerAudioSha256: (sequence === 2 ? "7" : "6").repeat(64) }), correlationId, occurredAt, configVersion, providerId]);
  await client.query(`INSERT INTO provider_runs (id,workspace_id,provider_type,provider_name,model_name,operation,
    request_fingerprint,status,metadata,production_run_id,audio_master_generation_id,started_at,finished_at,
    input_characters,billable_characters,cost_estimate_minor,latency_ms,local_audio_sha256,local_audio_duration_ms,local_audio_checkpoint)
    VALUES ($1,$2,'TTS_NATIVE','supertonic-f1','supertonic-3-f1','media.generate_voice',$3,'SUCCEEDED',$4,
      $5,$6,$7,$7,1,0,0,0,$8,60000,$9)`, [
    providerId, workspaceId, createHash("sha256").update(providerId).digest("hex"),
    { correlationId, scriptVersionId, generationId, voiceConfigVersion: configVersion, voiceConfigHash: "4".repeat(64),
      ssmlHash: "4".repeat(64), startAuthorizationHash: "5".repeat(64), engineVersion: "2.0.3", modelSha256,
      inputCharacters: 1, attemptNumber: 1, maxAttempts: 1 },
    production, generationId, occurredAt, "6".repeat(64), checkpoint,
  ]);

  const hash = (label: string) => createHash("sha256").update(`${label}:${production}`).digest("hex");
  const renderPlanId = `retouch-${production}`;
  const frozenRenderPlanContentHash = hash("frozen");
  const freezeIdentity = hash("identity");
  const freezeContentHash = hash("freeze");
  const sourceRenderPlanContentHash = hash("source");
  const varietyReportContentHash = hash("variety");
  const freeze = {
    schemaVersion: "render-plan-freeze.v1", workspaceId, channelProfileId, storyId: story, renderPlanId,
    productionRunId: production, renderPlanVersionNumber: 1, sourceRenderPlanContentHash, frozenRenderPlanContentHash,
    varietyReportContentHash, freezeIdentity, freezeContentHash, frozenAt: occurredAt.toISOString(),
    sourceRenderPlan: {}, frozenRenderPlan: { audioMaster: { generationId, artifactId: audioId,
      artifactSha256: sequence === 3 ? "0".repeat(64) : audio.sha256, durationMs: audio.durationMs } },
    varietyReport: {}, sceneSelections: [], historicalCorpus: [], assets: [], expectedUsageLedgerEntries: [],
  };
  await client.query(`INSERT INTO render_plan_freeze_snapshots (workspace_id,channel_profile_id,story_id,render_plan_id,
    production_run_id,render_plan_version_number,source_render_plan_content_hash,frozen_render_plan_content_hash,
    variety_report_content_hash,freeze_identity,freeze_content_hash,frozen_at,snapshot)
    VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
  [workspaceId, channelProfileId, story, renderPlanId, production, sourceRenderPlanContentHash, frozenRenderPlanContentHash,
    varietyReportContentHash, freezeIdentity, freezeContentHash, occurredAt, JSON.stringify(freeze)]);
  return {
    schemaVersion: "render-video-artifact.v1", artifactId: artifact, workflowRunId: workflow, scriptVersionId,
    renderPlanId, frozenRenderPlanContentHash, freezeIdentity, freezeContentHash,
    videoMasterIdentity: `video-master.v1:${hash("silent")}`, videoMasterSha256: hash("silent-bytes"),
    videoMasterObjectKey: `workspaces/v1/${namespace}/video-masters/v1/${hash("silent")}/master.mp4`,
    videoMasterSizeBytes: 4096, videoMasterManifestContentHash: hash("silent-manifest"),
    subtitleBurnIdentity: `subtitle-burn.v1:${hash("subtitles")}`, subtitleBurnSha256: hash("subtitle-bytes"),
    subtitleBurnObjectKey: `workspaces/v1/${namespace}/subtitle-burns/v1/${hash("subtitles")}/master.mp4`,
    subtitleBurnSizeBytes: 4500, subtitleBurnManifestContentHash: hash("subtitle-manifest"),
    audioMixIdentity: `audio-mix.v1:${hash("mix")}`, audioMixSha256: hash("mix-bytes"),
    audioMixObjectKey: `workspaces/v1/${namespace}/audio-mixes/v1/${hash(sequence === 2 ? "bad-mix" : "mix")}/mix.wav`,
    audioMixSizeBytes: 4600, audioMixManifestContentHash: hash("mix-manifest"),
  };
}

async function freshPublicationFixture(sequence:number):Promise<YoutubePublicationAuthority & {stepRunId:string}> {
  const fixtureIds=Array.from({length:5},(_,i)=>"94000000-0000-4000-8000-"+String(100+sequence*10+i).padStart(12,"0"));
  const [story,production,workflow,step,artifact]=fixtureIds as [string,string,string,string,string];
  const client=await pool.connect();
  const key=objectKey+"-"+sequence;
  try {
    // Isolated synthetic repository fixtures, never an operational ProductionRun.
    await client.query("SET session_replication_role=replica");
    await client.query(`INSERT INTO stories SELECT (jsonb_populate_record(NULL::stories,to_jsonb(s)||jsonb_build_object('id',$2::text,'topic_candidate_id',NULL))).*
      FROM stories s WHERE id=$1`,[PILOT_FIXTURES.story.id,story]);
    await client.query(`INSERT INTO production_runs SELECT (jsonb_populate_record(NULL::production_runs,
      to_jsonb(p)||jsonb_build_object('id',$2::text,'story_id',$3::text,'workflow_run_id',$4::text,'status',$5::text))).*
      FROM production_runs p WHERE id=$1`,[ids.production,production,story,workflow,sequence === 2 ? "RUNNING" : "COMPLETED"]);
    await client.query(`INSERT INTO workflow_runs SELECT (jsonb_populate_record(NULL::workflow_runs,
      to_jsonb(w)||jsonb_build_object('id',$2::text,'production_run_id',$3::text))).*
      FROM workflow_runs w WHERE id=$1`,[ids.workflow,workflow,production]);
    await client.query(`INSERT INTO step_runs SELECT (jsonb_populate_record(NULL::step_runs,
      to_jsonb(s)||jsonb_build_object('id',$2::text,'workflow_run_id',$3::text))).*
      FROM step_runs s WHERE id=$1`,[ids.step,step,workflow]);
    const retouch = await seedRetouchFixture(client, { story, production, workflow, step, artifact, sequence });
    await client.query(`INSERT INTO artifacts SELECT (jsonb_populate_record(NULL::artifacts,
      to_jsonb(a)||jsonb_build_object('id',$2::text,'production_run_id',$3::text,'object_key',$4::text,
        'metadata',a.metadata||$5::jsonb))).*
      FROM artifacts a WHERE id=$1`,[ids.artifact,artifact,production,key,JSON.stringify(retouch)]);
  } finally { await client.query("SET session_replication_role=origin");client.release(); }
  const authority=withSyntheticDisclosure({workspaceId:PILOT_FIXTURES.workspace.id,productionRunId:production,artifactId:artifact,stepRunId:step,
    platformConnectionId:ids.connection,storyId:story,channelProfileId:PILOT_FIXTURES.channelProfile.id,
    externalChannelId:"UCyeALrKVuzlN_O-sPZV6HjQ",storyTitle:"Synthetic fresh publication",objectKey:key,artifactSha256,totalBytes,
    reviewerId:PILOT_FIXTURES.owner.id,productionReviewDecisionId:"synthetic-review-"+production,finalMediaIdentity:"final-media.v1:test"});
  await seedDisclosureReview(authority);
  return authority;
}
test("fresh PublicationAttempt checkpoints unknown/recovery and distinguishes certain init failure",async()=>{
  const gc = new PostgresAssetGcRepository(pool);
  const store=new PostgresPublicationAttemptStore(pool);
  for(const [sequence,outcome] of [[1,"COMPLETED"],[2,"FAILED"],[3,"EXPIRED"]] as const) {
    const authority=await freshPublicationFixture(sequence);
    const request = { workspaceId: authority.workspaceId, cutoffAt: "2099-10-14T10:00:00.000Z", limit: 100 } as const;
    const objectId = `video-master-${authority.artifactId}`;
    const before = await gc.readSection7Snapshots(request);
    assert.deepEqual(before.evidence.find((item) => item.objectId === objectId)?.facts,
      { category: "PRODUCTION_RETOUCH_MEDIA", verifiedPublicationAt: null });
    await store.withExclusive(authority,async attempts=>{
      const reserved=await attempts.reserve({authority,stepRunId:authority.stepRunId,idempotencyKey:publicationUploadKey(authority),occurredAt});
      assert.equal(reserved.attempt.status,"STARTED");
      assert.equal(reserved.attempt.transportScopeVerified,true);
      let transport=(await repository.reserve({
        ...authority,occurredAt,
      })).session;
      if(outcome==="FAILED"){
        await repository.fail({sessionId:transport.id,expectedVersion:transport.version,occurredAt});
        assert.equal(await attempts.recordUnknown({attemptId:reserved.attempt.id,code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN",occurredAt}),"FAILED");
        assert.equal((await attempts.reserve({authority,stepRunId:authority.stepRunId,idempotencyKey:publicationUploadKey(authority),occurredAt})).attempt.status,"FAILED");
        return;
      }
      transport=await repository.activate({sessionId:transport.id,expectedVersion:transport.version,encryptedSessionUri:sessionCipher.encrypt(sessionUri),occurredAt});
      transport=await repository.markResultUnknown({sessionId:transport.id,expectedVersion:transport.version,occurredAt});
      assert.equal((await attempts.reserve({authority,stepRunId:authority.stepRunId,idempotencyKey:publicationUploadKey(authority),occurredAt})).attempt.status,"UNKNOWN");
      if(outcome==="EXPIRED"){
        await repository.expire({sessionId:transport.id,expectedVersion:transport.version,occurredAt});
        assert.equal((await attempts.reserve({authority,stepRunId:authority.stepRunId,idempotencyKey:publicationUploadKey(authority),occurredAt})).attempt.status,"UNKNOWN");
        return;
      }
      transport=await repository.confirmOffset({sessionId:transport.id,expectedVersion:transport.version,nextByteOffset:0,occurredAt});
      assert.equal(transport.status,"ACTIVE");
      const externalId="testVid_01-";
      transport=await repository.complete({sessionId:transport.id,expectedVersion:transport.version,externalVideoId:externalId,occurredAt});
      const uploaded=(await attempts.reserve({authority,stepRunId:authority.stepRunId,idempotencyKey:publicationUploadKey(authority),occurredAt})).attempt;
      assert.equal(uploaded.status,"UPLOADED");
      assert.equal(uploaded.externalVideoId,externalId);
      await attempts.confirm({attemptId:uploaded.id,videoId:externalId,channelId:authority.externalChannelId,privacyStatus:"private",syntheticDisclosure:authority.syntheticDisclosure!,apiContainsSyntheticMedia:authority.syntheticDisclosure!.containsSyntheticMedia,occurredAt});
      assert.equal((await attempts.reserve({authority,stepRunId:authority.stepRunId,idempotencyKey:publicationUploadKey(authority),occurredAt})).attempt.status,"CONFIRMED");
    });
    const after = await gc.readSection7Snapshots(request);
    const master = after.masters.find((item) => item.objectId === objectId);
    const proof = after.evidence.find((item) => item.objectId === objectId);
    assert.ok(master);
    assert.equal(proof?.objectContentHash, master.objectContentHash);
    assert.deepEqual(proof?.facts, { category: "PRODUCTION_RETOUCH_MEDIA",
      verifiedPublicationAt: outcome === "COMPLETED" ? occurredAt.toISOString() : null });
    const roles = ["silent-master", "subtitled-video", "audio-mix", "narration", "native-voice-checkpoint"];
    for (const role of roles) {
      const expectedId = `${role}-${authority.artifactId}`;
      const item = after.masters.find((candidate) => candidate.objectId === expectedId);
      const retouch = after.evidence.find((evidence) => evidence.objectId === expectedId);
      if ((sequence === 2 && (role === "audio-mix" || role === "native-voice-checkpoint")) ||
          (sequence === 3 && (role === "narration" || role === "native-voice-checkpoint"))) {
        assert.equal(item, undefined);
        assert.equal(retouch, undefined);
        continue;
      }
      assert.ok(item, `missing ${role}`);
      assert.equal(retouch?.objectContentHash, item.objectContentHash);
      assert.deepEqual(retouch?.facts, { category: "PRODUCTION_RETOUCH_MEDIA",
        verifiedPublicationAt: outcome === "COMPLETED" ? occurredAt.toISOString() : null });
      assert.equal(item.protectionReason, "GC_ACTIVE_REFERENCE_PROTECTED");
    }
    if (outcome === "COMPLETED") {
      // The upload receipt exists while the Scheduler step is still queued in this fixture.
      // Verify the exact same proof after the fixture's step finishes.
      const fixtureClient = await pool.connect();
      try {
        await fixtureClient.query("SET session_replication_role=replica");
        await fixtureClient.query("UPDATE step_runs SET status='SUCCEEDED', finished_at=$2 WHERE id=$1", [authority.stepRunId, occurredAt]);
      } finally {
        await fixtureClient.query("SET session_replication_role=origin");
        fixtureClient.release();
      }
      const collector = new AssetGarbageCollector(gc, {
        async headExact() { return assert.fail("Object Storage must not be read"); },
        async deleteExact() { return assert.fail("Object Storage must not be written"); },
      });
      const preview = await collector.previewSection7Retention(request);
      for (const role of roles) {
        const candidate = preview.candidates.find((item) => item.objectId === role + "-" + authority.artifactId);
        assert.equal(candidate?.disposition, "DEADLINE_REACHED");
        assert.equal(candidate?.earliestReviewAt, request.cutoffAt);
      }
    }
  }
});

/** Storage-only synthetic fixture. End-to-end QC/APPROVE authority is tested in s11-private-workflow.repository.integration. */
async function seedDisclosureReview(authority:YoutubePublicationAuthority){
 const d=authority.syntheticDisclosure!;
 await pool.query(`INSERT INTO production_review_decisions(id,workspace_id,production_run_id,workflow_run_id,reviewer_id,decision,decision_snapshot,quality_control_report)
  SELECT $1,p.workspace_id,p.id,p.workflow_run_id,$3::uuid,'APPROVE',
   jsonb_build_object('schemaVersion','production-review-decision.v1','decisionId',$1::text,'workspaceId',p.workspace_id::text,
    'productionRunId',p.id::text,'workflowRunId',p.workflow_run_id::text,'reviewerId',($3::uuid)::text,'decision','APPROVE',
    'qualityControlInputHash',repeat('a',64),'thumbnailSelection',jsonb_build_object('fixture','storage-only'),
    'syntheticDisclosure',$4::jsonb),'{}'::jsonb
  FROM production_runs p WHERE p.id=$2`,
 [d.productionReviewDecisionId,authority.productionRunId,PILOT_FIXTURES.owner.id,JSON.stringify(d)]);
}
