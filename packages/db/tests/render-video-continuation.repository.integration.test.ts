import { pinLegacyThumbnailMigrationFixture } from "./helpers/thumbnail-profile-migration-fixture.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { Client } from "pg";
import { JobIdentityV1 } from "@mediapilot/domain";
import { RetryWorkflowStep } from "@mediapilot/application";
import { createDatabasePool } from "../src/index.js";
import { PostgresWorkflowDeadLetterRepository } from "../src/workflow/postgres-workflow-dead-letter.repository.js";
import { PostgresRenderVideoContinuationRepository } from "../src/workflow/postgres-render-video-continuation.repository.js";
import { PostgresStepWorkerRepository } from "../src/workflow/postgres-step-worker.repository.js";
import { defaultMigrationsDirectory, runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl=process.env.DATABASE_URL;
if(!databaseUrl || process.env.MEDIAPILOT_DB_TESTS!=="1" || process.env.MEDIAPILOT_DB_SEED!=="1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("Render video continuation integration tests require disposable seeded PostgreSQL.");
}
const databaseName=`render_video_continuation_${process.pid}_test`;
const ids=Object.freeze({
  production:"959326a4-a9bc-5ec4-ab8d-2c23e24e870f",
  workflow:"6fa931fd-3f7d-5d94-a535-4f18153fe2be",
  step:"e21a7372-000f-53b0-865a-ef96051c2ae4",
  correlation:"9f000000-0000-4000-8000-000000000014",
  definition:"9f000000-0000-4000-8000-000000000015",
  strategy:"9f000000-0000-4000-8000-000000000016",
  template:"9f000000-0000-4000-8000-000000000017",
});
const queueName="mediapilot-steps",idempotencyKey="s10bis019-render-video-continuation";
function urlFor(name:string):string { const url=new URL(databaseUrl!); url.pathname=`/${name}`; return url.toString(); }
async function admin<T>(operation:(client:Client)=>Promise<T>):Promise<T> {
  const url=new URL(databaseUrl!); url.pathname="/postgres";
  const client=new Client({connectionString:url.toString()});
  try { await client.connect(); return await operation(client); } finally { await client.end(); }
}
async function dropDatabase():Promise<void> {
  await admin(async client=>{
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()",[databaseName]);
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}
async function createDatabase():Promise<string> {
  await dropDatabase(); await admin(client=>client.query(`CREATE DATABASE "${databaseName}"`)); return urlFor(databaseName);
}
function payload(attemptNumber:number) {
  const jobId=JobIdentityV1.derive({queueName,jobType:"render.video",stepRunId:ids.step,idempotencyKey,attemptNumber});
  return {contractVersion:1,jobType:"render.video",stepKey:"render.video",workspaceId:PILOT_FIXTURES.workspace.id,
    workflowRunId:ids.workflow,stepRunId:ids.step,resourceId:PILOT_FIXTURES.story.id,attemptNumber,correlationId:ids.correlation,
    idempotencyKey,jobId};
}
async function applyRecordedMigrationBody(pool:ReturnType<typeof createDatabasePool>,name:string):Promise<void> {
  const sql=await readFile(join(defaultMigrationsDirectory,`${name}.up.sql`),"utf8");
  await pool.query(sql);
}
async function seedFixture(connectionString:string,pool:ReturnType<typeof createDatabasePool>):Promise<void> {
  await runMigrations({connectionString,direction:"up"});
  await seedPilotProfile({connectionString});
  const client=await pool.connect();
  try {
    await client.query("SET session_replication_role=replica");
    await client.query(`INSERT INTO production_runs(id,workspace_id,story_id,channel_profile_id,format_type,status,strategy_version_id,template_version_id,requested_by,created_at,updated_at)
      VALUES($1,$2,$3,$4,'YOUTUBE_LONG','RUNNING',$5,$6,$7,$8,$8)`,[ids.production,PILOT_FIXTURES.workspace.id,PILOT_FIXTURES.story.id,
      PILOT_FIXTURES.channelProfile.id,ids.strategy,ids.template,PILOT_FIXTURES.owner.id,"2026-09-09T08:00:00.000Z"]);
    await pinLegacyThumbnailMigrationFixture(client, ids.production);
    await client.query(`INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,current_stage,correlation_id,started_at,created_at)
      VALUES($1,$2,$3,$4,'RUNNING','render.video',$5,$6,$6)`,[ids.workflow,PILOT_FIXTURES.workspace.id,ids.definition,ids.production,ids.correlation,"2026-09-09T08:01:00.000Z"]);
    await client.query("UPDATE production_runs SET workflow_run_id=$2 WHERE id=$1",[ids.production,ids.workflow]);
    await client.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,attempt_count,max_attempts,manual_retry_count,max_manual_retries,reconciled_replay_count,input_ref,error_code,error_details,started_at,finished_at,created_at,version)
      VALUES($1,$2,'render.video','BLOCKED',3,1,1,1,1,$3::jsonb,'AUDIO_MIX_NARRATION_INVALID',$4::jsonb,$5,$6,$7,9)`,[ids.step,ids.workflow,
      {workspaceId:PILOT_FIXTURES.workspace.id,productionRunId:ids.production,storyId:PILOT_FIXTURES.story.id,correlationId:ids.correlation},
      {message:"Narration is not the exact READY assessed Audio Master referenced by the immutable RenderPlan.",classification:"PERMANENT",retryable:false},
      "2026-09-09T08:10:00.000Z","2026-09-09T08:20:00.000Z","2026-09-09T08:02:00.000Z"]);
    for(const attemptNumber of [1,2,3]) {
      const job=payload(attemptNumber);
      const errorCode=attemptNumber===1?"SEGMENT_RENDER_OUTPUT_INVALID":attemptNumber===2?"VIDEO_CONCAT_OUTPUT_INVALID":"AUDIO_MIX_NARRATION_INVALID";
      await client.query(`INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload,error_code,created_at,finished_at)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,'FAILED','AUTOMATIC',$5::jsonb,$6,$7,$8)`,
        [ids.step,job.jobId,queueName,attemptNumber,job,errorCode,`2026-09-09T08:0${attemptNumber}:00.000Z`,`2026-09-09T08:1${attemptNumber}:00.000Z`]);
    }
    const recoveryHash="a".repeat(64);
    const recoveryApprovedAt="2026-09-09T08:30:00.000Z";
    const recoveryEvidence={schemaVersion:"render-video-recovery.v1",scope:"S10BIS_019_RENDER_VIDEO_RECOVERY",
      stepRunId:ids.step,workspaceId:PILOT_FIXTURES.workspace.id,workflowRunId:ids.workflow,productionRunId:ids.production,
      approvedBy:PILOT_FIXTURES.owner.id,approvedAt:recoveryApprovedAt,evidenceHash:recoveryHash,nextAttemptNumber:3,
      nextReconciledReplayCount:1,originalStepVersion:7,correlationId:ids.correlation};
    await client.query(`INSERT INTO render_video_recoveries(step_run_id,workspace_id,workflow_run_id,production_run_id,approved_by,approved_at,evidence_hash,evidence)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,[ids.step,PILOT_FIXTURES.workspace.id,ids.workflow,ids.production,
      PILOT_FIXTURES.owner.id,recoveryApprovedAt,recoveryHash,recoveryEvidence]);
  } finally {
    await client.query("SET session_replication_role=origin");
    client.release();
  }
}

function v1Request() {
  return {workspaceId:PILOT_FIXTURES.workspace.id,workflowRunId:ids.workflow,stepRunId:ids.step,expectedVersion:9,
    requestedBy:PILOT_FIXTURES.owner.id,correlationId:ids.correlation,
    reason:"Continue exact S10BIS-019 render.video after canonical PCM fix deployment",
    now:new Date("2026-09-09T09:00:00.000Z")};
}

async function blockFourthAttempt(pool:ReturnType<typeof createDatabasePool>):Promise<number> {
  const repository=new PostgresRenderVideoContinuationRepository(pool);
  await repository.continueAfterFix(v1Request());
  const worker=new PostgresStepWorkerRepository(pool);
  const claim=await worker.claim({workspaceId:PILOT_FIXTURES.workspace.id,workflowRunId:ids.workflow,
    stepRunId:ids.step,stepKey:"render.video",jobId:payload(4).jobId,queueName,attemptNumber:4,
    workerId:"render-video-subtitle-continuation-worker",leaseDurationMs:300000});
  assert.equal(claim.outcome,"CLAIMED");
  if(claim.outcome!=="CLAIMED") throw new Error("Attempt four was not claimed.");
  const failed=await worker.fail({stepRunId:ids.step,jobAttemptId:claim.stepRun.jobAttemptId,
    workerId:"render-video-subtitle-continuation-worker",expectedVersion:claim.stepRun.version,
    errorCode:"SUBTITLE_BURN_EVIDENCE_INVALID",errorDetails:{message:"Subtitle burn evidence is invalid."},
    retryable:false,terminalStatus:"BLOCKED"});
  assert.equal(failed?.status,"BLOCKED");
  return claim.stepRun.version+1;
}

function v2Request(expectedVersion:number) {
  return {workspaceId:PILOT_FIXTURES.workspace.id,workflowRunId:ids.workflow,stepRunId:ids.step,expectedVersion,
    requestedBy:PILOT_FIXTURES.owner.id,correlationId:ids.correlation,
    reason:"Continue the exact subtitle-failed render.video after revision 547fa2b is deployed",
    sourceRevision:"9b5b3c88aa67fc5a85226192779ddcf2873fe124",
    now:new Date("2026-09-10T09:00:00.000Z")};
}

test("exact blocked render.video continuation persists authority and queues attempt four without a manual retry",async()=>{
  const connectionString=await createDatabase();
  const pool=createDatabasePool({connectionString,maxConnections:4});
  try {
    await seedFixture(connectionString,pool);
    const repository=new PostgresRenderVideoContinuationRepository(pool);
    const request=v1Request();
    for(const patch of [{expectedVersion:999},{requestedBy:ids.production},{correlationId:ids.production},{workflowRunId:ids.production}]) {
      await assert.rejects(repository.continueAfterFix({...request,...patch}));
      const state=(await pool.query("SELECT status,attempt_count,manual_retry_count,reconciled_replay_count,version FROM step_runs WHERE id=$1",[ids.step])).rows[0];
      assert.deepEqual(state,{status:"BLOCKED",attempt_count:3,manual_retry_count:1,reconciled_replay_count:1,version:9});
    }
    const first=await repository.continueAfterFix(request);
    assert.deepEqual(first,{schemaVersion:"render-video-continuation.v1",workspaceId:request.workspaceId,workflowRunId:ids.workflow,
      stepRunId:ids.step,evidenceHash:first.evidenceHash,nextAttemptNumber:4,nextReconciledReplayCount:2,approvedAt:request.now.toISOString()});
    assert.match(String(first.evidenceHash),/^[0-9a-f]{64}$/u);
    const step=(await pool.query("SELECT status,attempt_count,max_attempts,manual_retry_count,max_manual_retries,reconciled_replay_count,error_code,error_details,version FROM step_runs WHERE id=$1",[ids.step])).rows[0];
    assert.equal(step.status,"QUEUED"); assert.equal(step.attempt_count,3); assert.equal(step.max_attempts,1);
    assert.equal(step.manual_retry_count,1); assert.equal(step.max_manual_retries,1); assert.equal(step.reconciled_replay_count,2);
    assert.equal(step.error_code,null); assert.equal(step.error_details.reconciledReplayPending,true); assert.equal(step.version,10);
    const attempts=(await pool.query("SELECT attempt_number,status,recovery_policy,job_payload FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number",[ids.step])).rows;
    assert.equal(attempts.length,4); assert.equal(attempts[3].attempt_number,4); assert.equal(attempts[3].status,"QUEUED");
    assert.equal(attempts[3].recovery_policy,"AUTOMATIC"); assert.equal(attempts[3].job_payload.attemptNumber,4);
    assert.equal(attempts[3].job_payload.jobId,payload(4).jobId);
    await assert.rejects(pool.query("UPDATE render_video_continuations SET evidence_hash=$2 WHERE step_run_id=$1",[ids.step,"0".repeat(64)]),/immutable/i);
    await assert.rejects(pool.query("DELETE FROM render_video_continuations WHERE step_run_id=$1",[ids.step]),/immutable/i);
    await assert.rejects(pool.query("TRUNCATE render_video_continuations"),/immutable/i);
    const claim=await new PostgresStepWorkerRepository(pool).claim({workspaceId:request.workspaceId,workflowRunId:ids.workflow,
      stepRunId:ids.step,stepKey:"render.video",jobId:payload(4).jobId,queueName,attemptNumber:4,
      workerId:"render-video-continuation-worker",leaseDurationMs:300000});
    assert.equal(claim.outcome,"CLAIMED");
    if(claim.outcome==="CLAIMED") {
      assert.equal(claim.stepRun.attemptCount,4);
      assert.equal(claim.stepRun.manualRetryCount,1);
      assert.equal(claim.stepRun.reconciledReplayCount,2);
    }
    assert.equal((await pool.query("SELECT count(*)::int n FROM render_video_continuations WHERE step_run_id=$1",[ids.step])).rows[0].n,1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='RENDER_VIDEO_CONTINUATION_AUTHORIZED'",[ids.step])).rows[0].n,1);
    const second=await repository.continueAfterFix(request);
    assert.deepEqual(second,first);
    assert.equal((await pool.query("SELECT count(*)::int n FROM job_attempts WHERE step_run_id=$1",[ids.step])).rows[0].n,4);
    assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='RENDER_VIDEO_CONTINUATION_AUTHORIZED'",[ids.step])).rows[0].n,1);
    await assert.rejects(repository.continueAfterFix({...request,reason:"Contradictory continuation authority"}));
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0079_academy_isolated_business_demo");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0078_academy_collective_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0077_academy_audiovisual_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0076_academy_vps_attestation_provider");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0075_academy_official_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0074_academy_codex_verified_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0069_specialist_workflow_scope");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0068_supertonic_f1_voice_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0063z_piper_internal_voice_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0063_channel_private_test_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0061_channel_provisioning_drafts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0060_cockpit_browser_auth");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0059_youtube_oauth_audit_expiry");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0058_editorial_dossier_revisions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0057_production_start_successors");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0056_thumbnail_profile_versions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0055_explicit_production_start");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0054_editorial_browser_auth");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0053_editorial_review_decisions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0052_editorial_dossiers");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0051_google_readiness_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0050_youtube_approved_upload_v2");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0049_youtube_authorized_data_erasure");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0048_youtube_quota");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0047_youtube_analytics");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0046_youtube_video_details");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0045_publication_attempts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0044_youtube_resumable_upload_sessions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0043_youtube_channel_verification");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0042_platform_connections_oauth_tokens");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0041_s10bis019_quality_retry_after_rights_schema");
assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0040_template_only_rights_evidence");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0039_s10bis019_subtitle_fontselect_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0038_s10bis019_subtitle_stderr_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0037_s10bis019_subtitle_timeout_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0036_s10bis019_warning_acceptance_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0035_s10bis019_final_manual_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0034_render_video_subtitle_continuation");
    await assert.rejects(runMigrations({connectionString,direction:"down"}),/retained render video continuation evidence/i);
  } finally {
    await pool.end();
    await dropDatabase();
  }
});

test("exact subtitle continuation converges under concurrency and queues only attempt five",async()=>{
  const connectionString=await createDatabase();
  const pool=createDatabasePool({connectionString,maxConnections:8});
  try {
    await seedFixture(connectionString,pool);
    const expectedVersion=await blockFourthAttempt(pool);
    const repository=new PostgresRenderVideoContinuationRepository(pool);
    const request=v2Request(expectedVersion);
    const beforeCounts=(await pool.query(`SELECT
      (SELECT count(*)::int FROM workflow_runs) workflow_runs,
      (SELECT count(*)::int FROM production_runs) production_runs,
      (SELECT count(*)::int FROM provider_runs) provider_runs`)).rows[0];
    const [first,second]=await Promise.all([
      repository.continueAfterFix(request),
      repository.continueAfterFix(request),
    ]);
    assert.deepEqual(second,first);
    assert.deepEqual(first,{schemaVersion:"render-video-continuation.v2",workspaceId:request.workspaceId,
      workflowRunId:ids.workflow,stepRunId:ids.step,evidenceHash:first.evidenceHash,nextAttemptNumber:5,
      nextReconciledReplayCount:3,maxUses:1,approvedAt:request.now.toISOString(),consumedAt:request.now.toISOString()});
    assert.match(String(first.evidenceHash),/^[0-9a-f]{64}$/u);
    const step=(await pool.query("SELECT status,attempt_count,max_attempts,manual_retry_count,max_manual_retries,reconciled_replay_count,error_code,error_details,version FROM step_runs WHERE id=$1",[ids.step])).rows[0];
    assert.equal(step.status,"QUEUED"); assert.equal(step.attempt_count,4); assert.equal(step.max_attempts,1);
    assert.equal(step.manual_retry_count,1); assert.equal(step.max_manual_retries,1); assert.equal(step.reconciled_replay_count,3);
    assert.equal(step.error_code,null); assert.equal(step.error_details.reconciledReplayPending,true);
    assert.equal(step.error_details.continuationScope,"S10BIS_019_RENDER_VIDEO_SUBTITLE_CONTINUATION");
    assert.equal(step.version,expectedVersion+1);
    const attempts=(await pool.query("SELECT attempt_number,status,recovery_policy,job_payload FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number",[ids.step])).rows;
    assert.equal(attempts.length,5); assert.equal(attempts[4].attempt_number,5); assert.equal(attempts[4].status,"QUEUED");
    assert.equal(attempts[4].recovery_policy,"AUTOMATIC"); assert.equal(attempts[4].job_payload.attemptNumber,5);
    assert.equal(attempts[4].job_payload.jobId,payload(5).jobId);
    assert.equal((await pool.query("SELECT count(*)::int n FROM render_video_subtitle_continuations WHERE step_run_id=$1",[ids.step])).rows[0].n,1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='RENDER_VIDEO_SUBTITLE_CONTINUATION_AUTHORIZED'",[ids.step])).rows[0].n,1);
    const afterCounts=(await pool.query(`SELECT
      (SELECT count(*)::int FROM workflow_runs) workflow_runs,
      (SELECT count(*)::int FROM production_runs) production_runs,
      (SELECT count(*)::int FROM provider_runs) provider_runs`)).rows[0];
    assert.deepEqual(afterCounts,beforeCounts);
    assert.deepEqual(await repository.continueAfterFix(request),first);
    await assert.rejects(repository.continueAfterFix({...request,reason:"Divergent subtitle continuation"}));
    assert.equal((await pool.query("SELECT count(*)::int n FROM job_attempts WHERE step_run_id=$1",[ids.step])).rows[0].n,5);
    await assert.rejects(pool.query("UPDATE render_video_subtitle_continuations SET use_count=0 WHERE step_run_id=$1",[ids.step]),/immutable/i);
    await assert.rejects(pool.query("DELETE FROM render_video_subtitle_continuations WHERE step_run_id=$1",[ids.step]),/immutable/i);
    await assert.rejects(pool.query("TRUNCATE render_video_subtitle_continuations"),/immutable/i);
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0079_academy_isolated_business_demo");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0078_academy_collective_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0077_academy_audiovisual_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0076_academy_vps_attestation_provider");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0075_academy_official_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0074_academy_codex_verified_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0069_specialist_workflow_scope");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0068_supertonic_f1_voice_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0063z_piper_internal_voice_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0063_channel_private_test_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0061_channel_provisioning_drafts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0060_cockpit_browser_auth");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0059_youtube_oauth_audit_expiry");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0058_editorial_dossier_revisions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0057_production_start_successors");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0056_thumbnail_profile_versions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0055_explicit_production_start");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0054_editorial_browser_auth");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0053_editorial_review_decisions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0052_editorial_dossiers");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0051_google_readiness_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0050_youtube_approved_upload_v2");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0049_youtube_authorized_data_erasure");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0048_youtube_quota");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0047_youtube_analytics");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0046_youtube_video_details");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0045_publication_attempts");
  assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0044_youtube_resumable_upload_sessions",
    );
    assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0043_youtube_channel_verification",
    );
    assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0042_platform_connections_oauth_tokens",
    );
    assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0041_s10bis019_quality_retry_after_rights_schema",
    );
assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0040_template_only_rights_evidence",
    );
    assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0039_s10bis019_subtitle_fontselect_retry_budget",
    );
    assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0038_s10bis019_subtitle_stderr_retry_budget",
    );
    assert.equal(
      (await runMigrations({ connectionString, direction: "down" })).rolledBack,
      "0037_s10bis019_subtitle_timeout_retry_budget",
    );
    assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0036_s10bis019_warning_acceptance_retry_budget",
    );
    assert.equal(
      (await runMigrations({connectionString,direction:"down"})).rolledBack,
      "0035_s10bis019_final_manual_retry_budget",
    );
    await assert.rejects(runMigrations({connectionString,direction:"down"}),/retained render video subtitle continuation evidence/i);
  } finally {
    await pool.end();
    await dropDatabase();
  }
});

test("subtitle continuation rolls back evidence state attempt and audit atomically",async()=>{
  const connectionString=await createDatabase();
  const pool=createDatabasePool({connectionString,maxConnections:4});
  try {
    await seedFixture(connectionString,pool);
    const expectedVersion=await blockFourthAttempt(pool);
    await pool.query(`CREATE FUNCTION reject_subtitle_continuation_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='RENDER_VIDEO_SUBTITLE_CONTINUATION_AUTHORIZED' THEN RAISE EXCEPTION 'forced audit failure'; END IF; RETURN NEW; END $$`);
    await pool.query(`CREATE TRIGGER reject_subtitle_continuation_audit BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION reject_subtitle_continuation_audit()`);
    const repository=new PostgresRenderVideoContinuationRepository(pool);
    await assert.rejects(repository.continueAfterFix(v2Request(expectedVersion)),/forced audit failure/i);
    const step=(await pool.query("SELECT status,attempt_count,reconciled_replay_count,version,error_code FROM step_runs WHERE id=$1",[ids.step])).rows[0];
    assert.deepEqual(step,{status:"BLOCKED",attempt_count:4,reconciled_replay_count:2,version:expectedVersion,error_code:"SUBTITLE_BURN_EVIDENCE_INVALID"});
    assert.equal((await pool.query("SELECT count(*)::int n FROM job_attempts WHERE step_run_id=$1",[ids.step])).rows[0].n,4);
    assert.equal((await pool.query("SELECT count(*)::int n FROM render_video_subtitle_continuations WHERE step_run_id=$1",[ids.step])).rows[0].n,0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='RENDER_VIDEO_SUBTITLE_CONTINUATION_AUTHORIZED'",[ids.step])).rows[0].n,0);
  } finally {
    await pool.end();
    await dropDatabase();
  }
});

test("subtitle continuation refuses reconciliation-required state without creating attempt five",async()=>{
  const connectionString=await createDatabase();
  const pool=createDatabasePool({connectionString,maxConnections:4});
  try {
    await seedFixture(connectionString,pool);
    const expectedVersion=await blockFourthAttempt(pool);
    await pool.query(`UPDATE step_runs SET
      error_details=jsonb_build_object('retryable',false,'reconciliationRequired',true,'classification','UNKNOWN_RESULT'),
      version=version+1
      WHERE id=$1`,[ids.step]);
    const repository=new PostgresRenderVideoContinuationRepository(pool);
    await assert.rejects(repository.continueAfterFix(v2Request(expectedVersion+1)));
    assert.equal((await pool.query("SELECT count(*)::int n FROM job_attempts WHERE step_run_id=$1",[ids.step])).rows[0].n,4);
    assert.equal((await pool.query("SELECT count(*)::int n FROM render_video_subtitle_continuations WHERE step_run_id=$1",[ids.step])).rows[0].n,0);
  } finally {
    await pool.end();
    await dropDatabase();
  }
});


test("0035 grants exactly one final generic manual retry after Attempt 5 AudioMix failure", async () => {
  const connectionString = await createDatabase();
  const pool = createDatabasePool({ connectionString, maxConnections: 6 });
  try {
    await seedFixture(connectionString, pool);

    // 0035/0036/0037/0038 were recorded as no-ops during bootstrap because the exact
    // production StepRun did not yet exist. Exercise the already-recorded 0035
    // body only after the fixture reaches the exact Attempt 5 failure state.

    const expectedVersion = await blockFourthAttempt(pool);
    const continuation = new PostgresRenderVideoContinuationRepository(pool);
    await continuation.continueAfterFix(v2Request(expectedVersion));

    const worker = new PostgresStepWorkerRepository(pool);
    const claim = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId: ids.workflow,
      stepRunId: ids.step,
      stepKey: "render.video",
      jobId: payload(5).jobId,
      queueName,
      attemptNumber: 5,
      workerId: "render-video-attempt-five-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim.outcome, "CLAIMED");
    if (claim.outcome !== "CLAIMED") throw new Error("Attempt five was not claimed.");

    const failed = await worker.fail({
      stepRunId: ids.step,
      jobAttemptId: claim.stepRun.jobAttemptId,
      workerId: "render-video-attempt-five-worker",
      expectedVersion: claim.stepRun.version,
      errorCode: "AUDIO_MIX_OUTPUT_INVALID",
      errorDetails: {
        message: "Ducking proof stems rejected canonical sub-millisecond PCM quantization.",
        classification: "PERMANENT",
      },
      retryable: false,
      terminalStatus: "BLOCKED",
    });
    assert.equal(failed?.status, "BLOCKED");

    const beforeBudget = (await pool.query(
      "SELECT attempt_count,manual_retry_count,max_manual_retries,reconciled_replay_count,version,error_code FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(beforeBudget.attempt_count, 5);
    assert.equal(beforeBudget.manual_retry_count, 1);
    assert.equal(beforeBudget.max_manual_retries, 1);
    assert.equal(beforeBudget.reconciled_replay_count, 3);
    assert.equal(beforeBudget.error_code, "AUDIO_MIX_OUTPUT_INVALID");

    await applyRecordedMigrationBody(pool, "0035_s10bis019_final_manual_retry_budget");

    const budgeted = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(budgeted.manual_retry_count, 1);
    assert.equal(budgeted.max_manual_retries, 2);

    const retried = await new RetryWorkflowStep(
      new PostgresWorkflowDeadLetterRepository(pool),
    ).execute({
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId: ids.workflow,
      stepRunId: ids.step,
      expectedVersion: budgeted.version,
      requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation,
      reason: "Retry exact S10BIS-019 render.video after merged AudioMix quantization fix",
    });

    assert.equal(retried.status, "QUEUED");
    assert.equal(retried.manualRetryCount, 2);
    assert.equal(retried.maxManualRetries, 2);

    const attempts = (await pool.query(
      "SELECT attempt_number,status,recovery_policy FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number",
      [ids.step],
    )).rows;
    assert.equal(attempts.length, 6);
    assert.deepEqual(attempts[5], {
      attempt_number: 6,
      status: "QUEUED",
      recovery_policy: "AUTOMATIC",
    });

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
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0045_publication_attempts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0044_youtube_resumable_upload_sessions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0043_youtube_channel_verification");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0042_platform_connections_oauth_tokens");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0041_s10bis019_quality_retry_after_rights_schema");
assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0040_template_only_rights_evidence");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0039_s10bis019_subtitle_fontselect_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0038_s10bis019_subtitle_stderr_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0037_s10bis019_subtitle_timeout_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0036_s10bis019_warning_acceptance_retry_budget");
    await assert.rejects(
      runMigrations({ connectionString, direction: "down" }),
      /Cannot roll back S10BIS-019 final manual retry budget after it has been consumed or diverged/i,
    );
  } finally {
    await pool.end();
    await dropDatabase();
  }
});

test("0036 grants exactly one final generic retry after Attempt 6 warning-acceptance failure", async () => {
  const connectionString = await createDatabase();
  const pool = createDatabasePool({ connectionString, maxConnections: 6 });
  try {
    await seedFixture(connectionString, pool);

    const expectedVersion = await blockFourthAttempt(pool);
    const continuation = new PostgresRenderVideoContinuationRepository(pool);
    await continuation.continueAfterFix(v2Request(expectedVersion));
    const worker = new PostgresStepWorkerRepository(pool);
    const claim5 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(5).jobId,
      queueName, attemptNumber: 5, workerId: "render-video-attempt-five-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim5.outcome, "CLAIMED");
    if (claim5.outcome !== "CLAIMED") throw new Error("Attempt five was not claimed.");
    await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim5.stepRun.jobAttemptId,
      workerId: "render-video-attempt-five-worker", expectedVersion: claim5.stepRun.version,
      errorCode: "AUDIO_MIX_OUTPUT_INVALID",
      errorDetails: { message: "Attempt five failed before warning acceptance.", classification: "PERMANENT" },
      retryable: false, terminalStatus: "BLOCKED",
    });
    await applyRecordedMigrationBody(pool, "0035_s10bis019_final_manual_retry_budget");

    const budget6 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(budget6.manual_retry_count, 1);
    assert.equal(budget6.max_manual_retries, 2);

    const retry6 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget6.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Create exact Attempt 6 for 0036 integration proof",
    });
    assert.equal(retry6.status, "QUEUED");
    const claim6 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(6).jobId,
      queueName, attemptNumber: 6, workerId: "render-video-attempt-six-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim6.outcome, "CLAIMED");
    if (claim6.outcome !== "CLAIMED") throw new Error("Attempt six was not claimed.");
    const failed6 = await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim6.stepRun.jobAttemptId,
      workerId: "render-video-attempt-six-worker", expectedVersion: claim6.stepRun.version,
      errorCode: "AUDIO_MIX_OUTPUT_INVALID",
      errorDetails: {
        message: "Render video failed closed.", classification: "PERMANENT",
        details: { cause: "Mixed output fails the complete AudioQualityPolicyV1 and mix acceptance policy." },
      },
      retryable: false, terminalStatus: "BLOCKED",
    });
    assert.equal(failed6?.status, "BLOCKED");

    const before0036 = (await pool.query(
      "SELECT attempt_count,manual_retry_count,max_manual_retries,reconciled_replay_count,version,error_code FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(before0036.attempt_count, 6);
    assert.equal(before0036.manual_retry_count, 2);
    assert.equal(before0036.max_manual_retries, 2);
    assert.equal(before0036.reconciled_replay_count, 3);
    assert.equal(before0036.error_code, "AUDIO_MIX_OUTPUT_INVALID");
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
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0045_publication_attempts");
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
    assert.deepEqual(
      (await runMigrations({ connectionString, direction: "up" })).applied,
      ["0036_s10bis019_warning_acceptance_retry_budget", "0037_s10bis019_subtitle_timeout_retry_budget", "0038_s10bis019_subtitle_stderr_retry_budget", "0039_s10bis019_subtitle_fontselect_retry_budget", "0040_template_only_rights_evidence", "0041_s10bis019_quality_retry_after_rights_schema", "0042_platform_connections_oauth_tokens", "0043_youtube_channel_verification", "0044_youtube_resumable_upload_sessions", "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"],
    );
    const budget7 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(budget7.manual_retry_count, 2);
    assert.equal(budget7.max_manual_retries, 3);

    const retry7 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget7.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Retry exact S10BIS-019 render.video after warning acceptance fix",
    });
    assert.equal(retry7.status, "QUEUED");
    assert.equal(retry7.manualRetryCount, 3);
    assert.equal(retry7.maxManualRetries, 3);
    const attempt7 = (await pool.query(
      "SELECT attempt_number,status,recovery_policy FROM job_attempts WHERE step_run_id=$1 AND attempt_number=7",
      [ids.step],
    )).rows[0];
    assert.deepEqual(attempt7, { attempt_number: 7, status: "QUEUED", recovery_policy: "AUTOMATIC" });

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
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0045_publication_attempts");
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
    await assert.rejects(
      runMigrations({ connectionString, direction: "down" }),
      /Cannot roll back S10BIS-019 final warning-acceptance retry budget after it has been consumed or diverged/i,
    );
  } finally {
    await pool.end();
    await dropDatabase();
  }
});

test("0037 grants exactly one final generic retry after Attempt 7 subtitle burn timeout", async () => {
  const connectionString = await createDatabase();
  const pool = createDatabasePool({ connectionString, maxConnections: 6 });
  try {
    await seedFixture(connectionString, pool);

    const expectedVersion = await blockFourthAttempt(pool);
    const continuation = new PostgresRenderVideoContinuationRepository(pool);
    await continuation.continueAfterFix(v2Request(expectedVersion));
    const worker = new PostgresStepWorkerRepository(pool);

    const claim5 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(5).jobId,
      queueName, attemptNumber: 5, workerId: "render-video-attempt-five-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim5.outcome, "CLAIMED");
    if (claim5.outcome !== "CLAIMED") throw new Error("Attempt five was not claimed.");
    await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim5.stepRun.jobAttemptId,
      workerId: "render-video-attempt-five-worker", expectedVersion: claim5.stepRun.version,
      errorCode: "AUDIO_MIX_OUTPUT_INVALID",
      errorDetails: { message: "Attempt five failed before warning acceptance.", classification: "PERMANENT" },
      retryable: false, terminalStatus: "BLOCKED",
    });

    await applyRecordedMigrationBody(pool, "0035_s10bis019_final_manual_retry_budget");
    const budget6 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    const retry6 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget6.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Create Attempt 6 for 0037 integration proof",
    });
    assert.equal(retry6.status, "QUEUED");

    const claim6 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(6).jobId,
      queueName, attemptNumber: 6, workerId: "render-video-attempt-six-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim6.outcome, "CLAIMED");
    if (claim6.outcome !== "CLAIMED") throw new Error("Attempt six was not claimed.");
    await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim6.stepRun.jobAttemptId,
      workerId: "render-video-attempt-six-worker", expectedVersion: claim6.stepRun.version,
      errorCode: "AUDIO_MIX_OUTPUT_INVALID",
      errorDetails: {
        message: "Render video failed closed.", classification: "PERMANENT",
        details: { cause: "Mixed output fails the complete AudioQualityPolicyV1 and mix acceptance policy." },
      },
      retryable: false, terminalStatus: "BLOCKED",
    });

    await applyRecordedMigrationBody(pool, "0036_s10bis019_warning_acceptance_retry_budget");
    const budget7 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    const retry7 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget7.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Create Attempt 7 for 0037 integration proof",
    });
    assert.equal(retry7.status, "QUEUED");

    const claim7 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(7).jobId,
      queueName, attemptNumber: 7, workerId: "render-video-attempt-seven-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim7.outcome, "CLAIMED");
    if (claim7.outcome !== "CLAIMED") throw new Error("Attempt seven was not claimed.");
    const failed7 = await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim7.stepRun.jobAttemptId,
      workerId: "render-video-attempt-seven-worker", expectedVersion: claim7.stepRun.version,
      errorCode: "SUBTITLE_BURN_PROCESS_TIMEOUT",
      errorDetails: {
        message: "FFmpeg subtitle burn timed out.", classification: "TRANSIENT",
        details: { cause: "FFmpeg subtitle burn timed out." },
      },
      retryable: false, terminalStatus: "FAILED",
    });
    assert.equal(failed7?.status, "FAILED");

    const before0037 = (await pool.query(
      "SELECT status,attempt_count,manual_retry_count,max_manual_retries,reconciled_replay_count,version,error_code FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(before0037.status, "FAILED");
    assert.equal(before0037.attempt_count, 7);
    assert.equal(before0037.manual_retry_count, 3);
    assert.equal(before0037.max_manual_retries, 3);
    assert.equal(before0037.reconciled_replay_count, 3);
    assert.equal(before0037.version, 21);
    assert.equal(before0037.error_code, "SUBTITLE_BURN_PROCESS_TIMEOUT");

    await applyRecordedMigrationBody(pool, "0037_s10bis019_subtitle_timeout_retry_budget");
    const budget8 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(budget8.manual_retry_count, 3);
    assert.equal(budget8.max_manual_retries, 4);
    assert.equal(budget8.version, 21);

    const retry8 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget8.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Retry exact S10BIS-019 render.video after duration-aware subtitle timeout fix",
    });
    assert.equal(retry8.status, "QUEUED");
    assert.equal(retry8.manualRetryCount, 4);
    assert.equal(retry8.maxManualRetries, 4);

    const attempt8 = (await pool.query(
      "SELECT attempt_number,status,recovery_policy FROM job_attempts WHERE step_run_id=$1 AND attempt_number=8",
      [ids.step],
    )).rows[0];
    assert.deepEqual(attempt8, { attempt_number: 8, status: "QUEUED", recovery_policy: "AUTOMATIC" });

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
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0045_publication_attempts");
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
    await assert.rejects(
      runMigrations({ connectionString, direction: "down" }),
      /Cannot roll back S10BIS-019 subtitle-timeout retry budget after it has been consumed or diverged/i,
    );
  } finally {
    await pool.end();
    await dropDatabase();
  }
});

test("0038 and 0039 each grant only their exact S10BIS-019 subtitle retry budget", async () => {
  const connectionString = await createDatabase();
  const pool = createDatabasePool({ connectionString, maxConnections: 6 });
  try {
    await seedFixture(connectionString, pool);

    const expectedVersion = await blockFourthAttempt(pool);
    const continuation = new PostgresRenderVideoContinuationRepository(pool);
    await continuation.continueAfterFix(v2Request(expectedVersion));
    const worker = new PostgresStepWorkerRepository(pool);

    const claim5 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(5).jobId,
      queueName, attemptNumber: 5, workerId: "render-video-attempt-five-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim5.outcome, "CLAIMED");
    if (claim5.outcome !== "CLAIMED") throw new Error("Attempt five was not claimed.");
    await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim5.stepRun.jobAttemptId,
      workerId: "render-video-attempt-five-worker", expectedVersion: claim5.stepRun.version,
      errorCode: "AUDIO_MIX_OUTPUT_INVALID",
      errorDetails: { message: "Attempt five failed before warning acceptance.", classification: "PERMANENT" },
      retryable: false, terminalStatus: "BLOCKED",
    });

    await applyRecordedMigrationBody(pool, "0035_s10bis019_final_manual_retry_budget");
    const budget6 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    const retry6 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget6.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Create Attempt 6 for 0038 integration proof",
    });
    assert.equal(retry6.status, "QUEUED");

    const claim6 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(6).jobId,
      queueName, attemptNumber: 6, workerId: "render-video-attempt-six-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim6.outcome, "CLAIMED");
    if (claim6.outcome !== "CLAIMED") throw new Error("Attempt six was not claimed.");
    await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim6.stepRun.jobAttemptId,
      workerId: "render-video-attempt-six-worker", expectedVersion: claim6.stepRun.version,
      errorCode: "AUDIO_MIX_OUTPUT_INVALID",
      errorDetails: {
        message: "Render video failed closed.", classification: "PERMANENT",
        details: { cause: "Mixed output fails the complete AudioQualityPolicyV1 and mix acceptance policy." },
      },
      retryable: false, terminalStatus: "BLOCKED",
    });

    await applyRecordedMigrationBody(pool, "0036_s10bis019_warning_acceptance_retry_budget");
    const budget7 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    const retry7 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget7.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Create Attempt 7 for 0038 integration proof",
    });
    assert.equal(retry7.status, "QUEUED");

    const claim7 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(7).jobId,
      queueName, attemptNumber: 7, workerId: "render-video-attempt-seven-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim7.outcome, "CLAIMED");
    if (claim7.outcome !== "CLAIMED") throw new Error("Attempt seven was not claimed.");
    await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim7.stepRun.jobAttemptId,
      workerId: "render-video-attempt-seven-worker", expectedVersion: claim7.stepRun.version,
      errorCode: "SUBTITLE_BURN_PROCESS_TIMEOUT",
      errorDetails: {
        message: "FFmpeg subtitle burn timed out.", classification: "TRANSIENT",
        details: { cause: "FFmpeg subtitle burn timed out." },
      },
      retryable: false, terminalStatus: "FAILED",
    });

    await applyRecordedMigrationBody(pool, "0037_s10bis019_subtitle_timeout_retry_budget");
    const budget8 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    const retry8 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget8.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Create Attempt 8 for 0038 integration proof",
    });
    assert.equal(retry8.status, "QUEUED");

    const claim8 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(8).jobId,
      queueName, attemptNumber: 8, workerId: "render-video-attempt-eight-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim8.outcome, "CLAIMED");
    if (claim8.outcome !== "CLAIMED") throw new Error("Attempt eight was not claimed.");
    const failed8 = await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim8.stepRun.jobAttemptId,
      workerId: "render-video-attempt-eight-worker", expectedVersion: claim8.stepRun.version,
      errorCode: "SUBTITLE_BURN_PROCESS_FAILED",
      errorDetails: {
        message: "Pinned video process could not be executed safely.", classification: "TRANSIENT",
        details: { cause: "Pinned video process could not be executed safely." },
      },
      retryable: false, terminalStatus: "FAILED",
    });
    assert.equal(failed8?.status, "FAILED");

    const before0038 = (await pool.query(
      "SELECT status,attempt_count,manual_retry_count,max_manual_retries,reconciled_replay_count,version,error_code FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(before0038.status, "FAILED");
    assert.equal(before0038.attempt_count, 8);
    assert.equal(before0038.manual_retry_count, 4);
    assert.equal(before0038.max_manual_retries, 4);
    assert.equal(before0038.reconciled_replay_count, 3);
    assert.equal(before0038.error_code, "SUBTITLE_BURN_PROCESS_FAILED");

    await applyRecordedMigrationBody(pool, "0038_s10bis019_subtitle_stderr_retry_budget");
    const budget9 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(budget9.manual_retry_count, 4);
    assert.equal(budget9.max_manual_retries, 5);

    const retry9 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget9.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Retry exact S10BIS-019 render.video after bounded subtitle stderr fix",
    });
    assert.equal(retry9.status, "QUEUED");
    assert.equal(retry9.manualRetryCount, 5);
    assert.equal(retry9.maxManualRetries, 5);

    const attempt9 = (await pool.query(
      "SELECT attempt_number,status,recovery_policy FROM job_attempts WHERE step_run_id=$1 AND attempt_number=9",
      [ids.step],
    )).rows[0];
    assert.deepEqual(attempt9, { attempt_number: 9, status: "QUEUED", recovery_policy: "AUTOMATIC" });

    const claim9 = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow,
      stepRunId: ids.step, stepKey: "render.video", jobId: payload(9).jobId,
      queueName, attemptNumber: 9, workerId: "render-video-attempt-nine-worker",
      leaseDurationMs: 300000,
    });
    assert.equal(claim9.outcome, "CLAIMED");
    if (claim9.outcome !== "CLAIMED") throw new Error("Attempt nine was not claimed.");
    const failed9 = await worker.fail({
      stepRunId: ids.step, jobAttemptId: claim9.stepRun.jobAttemptId,
      workerId: "render-video-attempt-nine-worker", expectedVersion: claim9.stepRun.version,
      errorCode: "SUBTITLE_BURN_OUTPUT_INVALID",
      errorDetails: {
        message: "Subtitle burn output is invalid.", classification: "PERMANENT",
        details: { cause: "An unrelated subtitle validation failure." },
      },
      retryable: false, terminalStatus: "BLOCKED",
    });
    assert.equal(failed9?.status, "BLOCKED");

    await assert.rejects(
      applyRecordedMigrationBody(pool, "0039_s10bis019_subtitle_fontselect_retry_budget"),
      /exact failed Attempt 9 state/i,
    );
    const rejectedBudget = (await pool.query(
      "SELECT attempt_count,manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.equal(rejectedBudget.attempt_count, 9);
    assert.equal(rejectedBudget.manual_retry_count, 5);
    assert.equal(rejectedBudget.max_manual_retries, 5);
    const versionBeforeBudget = rejectedBudget.version;

    await pool.query(
      "UPDATE step_runs SET error_details=$2::jsonb WHERE id=$1",
      [ids.step, {
        message: "Subtitle burn output is invalid.", classification: "PERMANENT",
        retryable: false,
        details: {
          cause: "libass did not select only the pinned subtitle font; system fallback is forbidden. Observed: [Parsed_ass_0] fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans, 0, DejaVuSans | [Parsed_ass_0 @ 0x2] fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans, 0, DejaVuSans | [Parsed_ass_1] fontselect: (DejaVu Sans, 400, 0) -> /usr/share/fonts/foreign.ttf",
        },
      }],
    );
    await assert.rejects(
      applyRecordedMigrationBody(pool, "0039_s10bis019_subtitle_fontselect_retry_budget"),
      /exact failed Attempt 9 state/i,
    );
    assert.equal(
      (await pool.query("SELECT max_manual_retries FROM step_runs WHERE id=$1", [ids.step])).rows[0].max_manual_retries,
      5,
    );

    await pool.query(
      "UPDATE step_runs SET error_details=$2::jsonb WHERE id=$1",
      [ids.step, {
        message: "Subtitle burn output is invalid.", classification: "PERMANENT",
        retryable: false,
        details: {
          cause: "libass did not select only the pinned subtitle font; system fallback is forbidden. Observed: [Parsed_ass_0] fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans, 0, DejaVuSans | [Parsed_ass_0 @ 0x2] fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans, 0, DejaVuSans",
        },
      }],
    );
    await applyRecordedMigrationBody(pool, "0039_s10bis019_subtitle_fontselect_retry_budget");
    const budget10 = (await pool.query(
      "SELECT manual_retry_count,max_manual_retries,version FROM step_runs WHERE id=$1",
      [ids.step],
    )).rows[0];
    assert.deepEqual(budget10, {
      manual_retry_count: 5,
      max_manual_retries: 6,
      version: versionBeforeBudget,
    });

    await pool.query(
      "UPDATE workflow_runs SET status='SUCCEEDED', finished_at=now() WHERE id=$1",
      [ids.workflow],
    );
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
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0045_publication_attempts");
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
    await assert.rejects(
      runMigrations({ connectionString, direction: "down" }),
      /Cannot roll back S10BIS-019 subtitle-fontselect retry budget after it has been consumed or diverged/i,
    );
    await pool.query(
      "UPDATE workflow_runs SET status='RUNNING', finished_at=NULL WHERE id=$1",
      [ids.workflow],
    );

    const retry10 = await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
      workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
      expectedVersion: budget10.version, requestedBy: PILOT_FIXTURES.owner.id,
      correlationId: ids.correlation, reason: "Retry exact S10BIS-019 render.video after pinned fontselect duplicate proof fix",
    });
    assert.equal(retry10.status, "QUEUED");
    assert.equal(retry10.manualRetryCount, 6);
    assert.equal(retry10.maxManualRetries, 6);
    const attempt10 = (await pool.query(
      "SELECT attempt_number,status,recovery_policy FROM job_attempts WHERE step_run_id=$1 AND attempt_number=10",
      [ids.step],
    )).rows[0];
    assert.deepEqual(attempt10, { attempt_number: 10, status: "QUEUED", recovery_policy: "AUTOMATIC" });
    await assert.rejects(
      new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({
        workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId: ids.workflow, stepRunId: ids.step,
        expectedVersion: retry10.version, requestedBy: PILOT_FIXTURES.owner.id,
        correlationId: ids.correlation, reason: "Forbidden second S10BIS-019 retry",
      }),
    );
    assert.equal(
      (await pool.query("SELECT count(*)::int n FROM job_attempts WHERE step_run_id=$1", [ids.step])).rows[0].n,
      10,
    );

    await assert.rejects(
      runMigrations({ connectionString, direction: "down" }),
      /Cannot roll back S10BIS-019 subtitle-fontselect retry budget after it has been consumed or diverged/i,
    );
  } finally {
    await pool.end();
    await dropDatabase();
  }
});
