import assert from "node:assert/strict";
import test from "node:test";
import { Client, type Pool } from "pg";
import { JobIdentityV1 } from "@mediapilot/domain";
import * as db from "../src/index.js";
import { createDatabasePool } from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl=process.env.DATABASE_URL;
if(!databaseUrl || process.env.MEDIAPILOT_DB_TESTS!=="1" || process.env.MEDIAPILOT_DB_SEED!=="1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("Render video recovery integration tests require disposable seeded PostgreSQL.");
}
const databaseName=`render_video_recovery_${process.pid}_test`;
const ids=Object.freeze({
  production:"959326a4-a9bc-5ec4-ab8d-2c23e24e870f",
  workflow:"6fa931fd-3f7d-5d94-a535-4f18153fe2be",
  step:"e21a7372-000f-53b0-865a-ef96051c2ae4",
  correlation:"9f000000-0000-4000-8000-000000000004",
  definition:"9f000000-0000-4000-8000-000000000005",
  strategy:"9f000000-0000-4000-8000-000000000006",
  template:"9f000000-0000-4000-8000-000000000007",
});
const queueName="mediapilot-steps",idempotencyKey="s10bis019-render-video-recovery";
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
async function seedFixture(connectionString:string,pool:ReturnType<typeof createDatabasePool>):Promise<void> {
  await runMigrations({connectionString,direction:"up"});
  await seedPilotProfile({connectionString});
  const client=await pool.connect();
  try {
    await client.query("SET session_replication_role=replica");
    await client.query(`INSERT INTO production_runs(id,workspace_id,story_id,channel_profile_id,format_type,status,strategy_version_id,template_version_id,requested_by,created_at,updated_at)
      VALUES($1,$2,$3,$4,'YOUTUBE_LONG','RUNNING',$5,$6,$7,$8,$8)`,[ids.production,PILOT_FIXTURES.workspace.id,PILOT_FIXTURES.story.id,
      PILOT_FIXTURES.channelProfile.id,ids.strategy,ids.template,PILOT_FIXTURES.owner.id,"2026-09-08T17:00:00.000Z"]);
    await client.query(`INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,current_stage,correlation_id,started_at,created_at)
      VALUES($1,$2,$3,$4,'RUNNING','render.video',$5,$6,$6)`,[ids.workflow,PILOT_FIXTURES.workspace.id,ids.definition,ids.production,ids.correlation,"2026-09-08T17:01:00.000Z"]);
    await client.query("UPDATE production_runs SET workflow_run_id=$2 WHERE id=$1",[ids.production,ids.workflow]);
    await client.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,attempt_count,max_attempts,manual_retry_count,max_manual_retries,reconciled_replay_count,input_ref,error_code,error_details,started_at,finished_at,created_at,version)
      VALUES($1,$2,'render.video','BLOCKED',2,1,1,1,0,$3::jsonb,'VIDEO_CONCAT_OUTPUT_INVALID',$4::jsonb,$5,$6,$7,7)`,[ids.step,ids.workflow,
      {workspaceId:PILOT_FIXTURES.workspace.id,productionRunId:ids.production,storyId:PILOT_FIXTURES.story.id,correlationId:ids.correlation},
      {message:"Master media duration diverges from exact AudioMaster authority.",classification:"PERMANENT",retryable:false},
      "2026-09-08T17:10:00.000Z","2026-09-08T17:20:00.000Z","2026-09-08T17:02:00.000Z"]);
    for(const attemptNumber of [1,2]) {
      const job=payload(attemptNumber);
      const errorCode=attemptNumber===1?"SEGMENT_RENDER_OUTPUT_INVALID":"VIDEO_CONCAT_OUTPUT_INVALID";
      await client.query(`INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload,error_code,created_at,finished_at)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,'FAILED','AUTOMATIC',$5::jsonb,$6,$7,$8)`,
        [ids.step,job.jobId,queueName,attemptNumber,job,errorCode,`2026-09-08T17:0${attemptNumber}:00.000Z`,`2026-09-08T17:1${attemptNumber}:00.000Z`]);
    }
  } finally {
    await client.query("SET session_replication_role=origin");
    client.release();
  }
}

test("exact exhausted render.video recovery persists authority and queues attempt three without a manual retry",async()=>{
  const connectionString=await createDatabase();
  const pool=createDatabasePool({connectionString,maxConnections:4});
  try {
    await seedFixture(connectionString,pool);
    const constraintClient=await pool.connect();
    try {
      await constraintClient.query("SET session_replication_role=replica");
      await assert.rejects(
        constraintClient.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,attempt_count,max_attempts,reconciled_replay_count)
          VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','render.video','QUEUED',0,1,1)`),
        /step_runs_reconciled_replay_voice_only/u,
      );
    } finally {
      await constraintClient.query("SET session_replication_role=origin");
      constraintClient.release();
    }
    const Repository=(db as Record<string,unknown>)["PostgresRenderVideoRecoveryRepository"];
    assert.equal(typeof Repository,"function","Durable render.video recovery authority is missing");
    const repository=new (Repository as new(pool:Pool)=>{recover(input:Record<string,unknown>):Promise<Record<string,unknown>>})(pool);
    const request={workspaceId:PILOT_FIXTURES.workspace.id,workflowRunId:ids.workflow,stepRunId:ids.step,expectedVersion:7,
      requestedBy:PILOT_FIXTURES.owner.id,correlationId:ids.correlation,reason:"Recover exact exhausted render.video after corrected runtime deploy",
      now:new Date("2026-09-08T18:00:00.000Z")};
    for(const patch of [{expectedVersion:999},{requestedBy:ids.production},{correlationId:ids.production},{workflowRunId:ids.production}]) {
      await assert.rejects(repository.recover({...request,...patch}));
      const state=(await pool.query("SELECT status,attempt_count,manual_retry_count,reconciled_replay_count,version FROM step_runs WHERE id=$1",[ids.step])).rows[0];
      assert.deepEqual(state,{status:"BLOCKED",attempt_count:2,manual_retry_count:1,reconciled_replay_count:0,version:7});
    }
    const first=await repository.recover(request);
    assert.deepEqual(first,{schemaVersion:"render-video-recovery.v1",workspaceId:request.workspaceId,workflowRunId:ids.workflow,
      stepRunId:ids.step,evidenceHash:first.evidenceHash,nextAttemptNumber:3,nextReconciledReplayCount:1,approvedAt:request.now.toISOString()});
    assert.match(String(first.evidenceHash),/^[0-9a-f]{64}$/u);
    const step=(await pool.query("SELECT status,attempt_count,max_attempts,manual_retry_count,max_manual_retries,reconciled_replay_count,error_code,error_details,version FROM step_runs WHERE id=$1",[ids.step])).rows[0];
    assert.equal(step.status,"QUEUED"); assert.equal(step.attempt_count,2); assert.equal(step.max_attempts,1);
    assert.equal(step.manual_retry_count,1); assert.equal(step.max_manual_retries,1); assert.equal(step.reconciled_replay_count,1);
    assert.equal(step.error_code,null); assert.equal(step.error_details.reconciledReplayPending,true); assert.equal(step.version,8);
    const attempts=(await pool.query("SELECT attempt_number,status,recovery_policy,job_payload FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number",[ids.step])).rows;
    assert.equal(attempts.length,3); assert.equal(attempts[2].attempt_number,3); assert.equal(attempts[2].status,"QUEUED");
    assert.equal(attempts[2].recovery_policy,"AUTOMATIC"); assert.equal(attempts[2].job_payload.attemptNumber,3);
    assert.equal(attempts[2].job_payload.jobId,payload(3).jobId);
    await assert.rejects(pool.query("UPDATE render_video_recoveries SET evidence_hash=$2 WHERE step_run_id=$1",[ids.step,"0".repeat(64)]),/immutable/i);
    await assert.rejects(pool.query("DELETE FROM render_video_recoveries WHERE step_run_id=$1",[ids.step]),/immutable/i);
    await assert.rejects(pool.query("TRUNCATE render_video_recoveries"),/immutable/i);
    const claim=await new db.PostgresStepWorkerRepository(pool).claim({workspaceId:request.workspaceId,workflowRunId:ids.workflow,
      stepRunId:ids.step,stepKey:"render.video",jobId:payload(3).jobId,queueName,attemptNumber:3,
      workerId:"render-video-recovery-worker",leaseDurationMs:300000});
    assert.equal(claim.outcome,"CLAIMED");
    if(claim.outcome==="CLAIMED") {
      assert.equal(claim.stepRun.attemptCount,3);
      assert.equal(claim.stepRun.manualRetryCount,1);
      assert.equal(claim.stepRun.reconciledReplayCount,1);
    }
    assert.equal((await pool.query("SELECT count(*)::int n FROM render_video_recoveries WHERE step_run_id=$1",[ids.step])).rows[0].n,1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='RENDER_VIDEO_RECOVERY_AUTHORIZED'",[ids.step])).rows[0].n,1);
    const second=await repository.recover(request);
    assert.deepEqual(second,first);
    assert.equal((await pool.query("SELECT count(*)::int n FROM job_attempts WHERE step_run_id=$1",[ids.step])).rows[0].n,3);
    assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='RENDER_VIDEO_RECOVERY_AUTHORIZED'",[ids.step])).rows[0].n,1);
    await assert.rejects(repository.recover({...request,reason:"Contradictory recovery authority"}));
  } finally {
    await pool.end();
    await dropDatabase();
  }
});
