import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { SpecialistStepAuthority, SpecialistStepBinding, SpecialistExecutionReceipt, StepHandlerInput } from "@mediapilot/application";
import { createDatabasePool } from "../src/database.js";
import { PostgresSpecialistStepAuthority } from "../src/workflow/postgres-specialist-step-authority.js";

const url = process.env.DATABASE_URL;
if (!url || process.env.MEDIAPILOT_DB_TESTS !== "1" || !new URL(url).pathname.endsWith("_test")) {
  throw new Error("Specialist claim integrations require a disposable _test database.");
}

function input(b: SpecialistStepBinding): StepHandlerInput {
  return {signal:new AbortController().signal,stepRun:{
    id:b.stepRunId,workflowRunId:b.workflowRunId,stepKey:"academy.fixture",
    status:"RUNNING",attemptCount:1,maxAttempts:1,manualRetryCount:0,manualRetry:false,
    leaseOwner:b.leaseOwner,leaseExpiresAt:new Date(Date.now()+60_000),
    inputRef:null,version:b.claimVersion,jobAttemptId:b.attemptId,
  }};
}
function receipt(b: SpecialistStepBinding): SpecialistExecutionReceipt {
  return {...b,executionId:"synthetic-receipt",artifactRef:"synthetic-artifact",artifactSha256:"a".repeat(64)};
}

test("actual PostgreSQL claim fence isolates two channels and another workspace and rejects recovered or expired claims", async () => {
  const pool = createDatabasePool({connectionString:url,maxConnections:1});
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role=replica");
    const workspace=randomUUID(), other=randomUUID();
    for (const id of [workspace,other]) await client.query(
      "INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Fixture',$2,'ACTIVE','Europe/Paris')",
      [id,"fixture-"+id]);
    const bindings: SpecialistStepBinding[] = [];
    for (const workspaceId of [workspace,workspace,other]) {
      const channelId=randomUUID(),story=randomUUID(),production=randomUUID(),
        workflowRunId=randomUUID(),stepRunId=randomUUID(),attemptId=randomUUID();
      const b: SpecialistStepBinding = {
        missionId:randomUUID(),workspaceId,channelId,workflowRunId,stepRunId,attemptId,
        claimVersion:1,leaseOwner:"fixture-worker",roleId:"PENELOPE",
        mandateVersion:"mp-agent-mandates-v1",inputVersion:"fixture-v1",executorId:"fixture-executor",
      };
      bindings.push(b);
      await client.query(`INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status,automation_level)
        VALUES($1,$2,'Fixture',$3,'science','fr','Europe/Paris','ACTIVE',1)`,[channelId,workspaceId,"fixture-"+channelId]);
      await client.query(`INSERT INTO stories(id,workspace_id,channel_profile_id,title,angle,audience,summary,status,risk_level)
        VALUES($1,$2,$3,'Fixture','Angle','Public','Résumé','DRAFT','LOW')`,[story,workspaceId,channelId]);
      await client.query(`INSERT INTO production_runs(id,workspace_id,story_id,channel_profile_id,format_type,status,strategy_version_id,template_version_id,workflow_run_id)
        VALUES($1,$2,$3,$4,'YOUTUBE_LONG','RUNNING',$5,$6,$7)`,[production,workspaceId,story,channelId,randomUUID(),randomUUID(),workflowRunId]);
      await client.query(`INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,correlation_id,started_at)
        VALUES($1,$2,$3,$4,'RUNNING',$5,now())`,[workflowRunId,workspaceId,randomUUID(),production,randomUUID()]);
      await client.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,attempt_count,max_attempts,lease_owner,lease_expires_at,started_at,version)
        VALUES($1,$2,'academy.fixture','RUNNING',1,1,$3,clock_timestamp()+interval '10 minutes',now(),1)`,[stepRunId,workflowRunId,b.leaseOwner]);
      await client.query(`INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,worker_id,status,started_at)
        VALUES($1,$2,$3,'fixture',1,$4,'ACTIVE',now())`,[attemptId,stepRunId,"fixture-"+attemptId,b.leaseOwner]);
    }
    const a=bindings[0]!, b=bindings[1]!, foreign=bindings[2]!;
    let selected: SpecialistStepBinding | null = a;
    let verifyCalls=0, expireDuringVerify=false;
    // Synthetic delegate only. Real mission identity and artifact attestation
    // are not qualified by this integration; the PostgreSQL fence is real.
    const fixtureAuthority: SpecialistStepAuthority = {
      async resolve(){return selected;},
      async verify(binding){
        verifyCalls++;
        if(expireDuringVerify) await client.query(
          "UPDATE step_runs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[binding.stepRunId]);
        return true;
      },
    };
    const authority=new PostgresSpecialistStepAuthority(client,fixtureAuthority);
    for(const valid of bindings){
      selected=valid;
      assert.deepEqual(await authority.resolve(input(valid)),valid);
      assert.equal(await authority.verify(valid,receipt(valid)),true);
    }
    for(const invalid of [{...a,channelId:b.channelId},{...a,workspaceId:foreign.workspaceId},
      {...a,attemptId:b.attemptId},{...a,leaseOwner:"wrong-worker"},{...a,claimVersion:2},
      {...a,channelId:"not-a-uuid"}]){
      selected=invalid;
      assert.equal(await authority.resolve(input(invalid)),null);
      const before=verifyCalls;
      assert.equal(await authority.verify(invalid,receipt(invalid)),false);
      assert.equal(verifyCalls,before);
    }
    // A reviewer cannot nominate a nonexistent delivery, even if the
    // external delegate would accept it. All data here are synthetic.
    const deliveryId=randomUUID(), deliveryAttempt=randomUUID(), deliveryMission=randomUUID();
    const target={missionId:deliveryMission,workspaceId:a.workspaceId,channelId:a.channelId,
      roleId:"PENELOPE",executorId:"fixture-writer",artifactSha256:"b".repeat(64)};
    const review={...a,roleId:"OSCAR",executorId:"fixture-reviewer",reviewTarget:target};
    selected=review;
    assert.equal(await authority.resolve(input(review)),null);
    const beforeMissing=verifyCalls;
    assert.equal(await authority.verify(review,receipt(review)),false);
    assert.equal(verifyCalls,beforeMissing);
    const delivered={schemaVersion:"specialist-step-receipt.v1",
      missionId:target.missionId,workspaceId:target.workspaceId,channelId:target.channelId,
      workflowRunId:a.workflowRunId,stepRunId:deliveryId,attemptId:deliveryAttempt,
      claimVersion:2,leaseOwner:"fixture-delivery-worker",roleId:target.roleId,
      mandateVersion:a.mandateVersion,inputVersion:"v1",executorId:target.executorId,
      executionId:"fixture-delivery",artifactRef:"fixture:delivery",artifactSha256:target.artifactSha256,
      reviewVerdict:null};
    await client.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,attempt_count,max_attempts,started_at,finished_at,output_ref)
      VALUES($1,$2,'academy.fixture.delivery','SUCCEEDED',1,1,now(),now(),$3)`,
      [deliveryId,a.workflowRunId,delivered]);
    await client.query(`INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,worker_id,status,started_at,finished_at)
      VALUES($1,$2,$3,'fixture',1,'fixture-delivery-worker','COMPLETED',now(),now())`,
      [deliveryAttempt,deliveryId,"fixture-"+deliveryAttempt]);
    assert.deepEqual(await authority.resolve(input(review)),review);
    assert.equal(await authority.verify(review,receipt(review)),true);
    for(const invalid of [
      {...review,reviewTarget:{...target,missionId:randomUUID()}},
      {...review,reviewTarget:{...target,artifactSha256:"c".repeat(64)}},
      {...review,reviewTarget:{...target,executorId:"unknown"}},
      {...review,reviewTarget:{...target,roleId:"STELLA"}},
      {...b,roleId:"OSCAR",executorId:"fixture-reviewer",
        reviewTarget:{...target,workspaceId:b.workspaceId,channelId:b.channelId}},
    ]){
      selected=invalid;
      assert.equal(await authority.resolve(input(invalid)),null);
      const before=verifyCalls;
      assert.equal(await authority.verify(invalid,receipt(invalid)),false);
      assert.equal(verifyCalls,before);
    }
    selected=review;
    // A stale or inconsistent durable attempt cannot authorize a reviewer.
    await client.query("UPDATE job_attempts SET status='ACTIVE',finished_at=NULL WHERE id=$1",[deliveryAttempt]);
    assert.equal(await authority.resolve(input(review)),null);
    const beforeIncomplete=verifyCalls;
    assert.equal(await authority.verify(review,receipt(review)),false);
    assert.equal(verifyCalls,beforeIncomplete);
    await client.query("UPDATE job_attempts SET status='COMPLETED',finished_at=now() WHERE id=$1",[deliveryAttempt]);
    assert.deepEqual(await authority.resolve(input(review)),review);
    // Same durable attempt id, new claim version and owner after recovery.
    const recovered={...a,leaseOwner:"recovered-worker",claimVersion:2};
    await client.query("UPDATE step_runs SET lease_owner=$2,version=2 WHERE id=$1",[a.stepRunId,recovered.leaseOwner]);
    await client.query("UPDATE job_attempts SET worker_id=$2 WHERE id=$1",[a.attemptId,recovered.leaseOwner]);
    selected=a;
    assert.equal(await authority.resolve(input(a)),null);
    assert.equal(await authority.verify(a,receipt(a)),false);
    selected=recovered;
    assert.deepEqual(await authority.resolve(input(recovered)),recovered);
    expireDuringVerify=true;
    assert.equal(await authority.verify(recovered,receipt(recovered)),false);
    assert.equal(await authority.resolve(input(recovered)),null);
    selected=b;
    assert.deepEqual(await authority.resolve(input(b)),b);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
