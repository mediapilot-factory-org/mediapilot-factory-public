import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  academyPilotWorkflowV1, academyPilotRequestFingerprint, computeWorkflowContentHash, prepareAcademyPilotAdmission,
  type AcademyPilotAdmissionRequest, type AcademyPilotAdmissionAuthority,
  type SpecialistStepBinding, type SpecialistStepAuthority, type StepHandlerInput,
} from "@mediapilot/application";
import { createDatabasePool } from "../src/database.js";
import { admitAcademyPilotWithinTransaction, type AcademyPilotTransactionAuthority } from "../src/workflow/postgres-academy-pilot-admission.repository.js";
import { listAcademyPilotProgressable, progressAcademyPilotWithinTransaction } from "../src/workflow/postgres-academy-pilot-progression.repository.js";
import { PostgresSpecialistStepAuthority } from "../src/workflow/postgres-specialist-step-authority.js";
const url=process.env.DATABASE_URL;
if(!url||process.env.MEDIAPILOT_DB_TESTS!=="1"||!new URL(url).pathname.endsWith("_test")) {
  throw new Error("Academy admission integrations require a disposable _test database.");
}

test("B5b transaction checks real owner, channel and published definition; B5a still rejects all dispatch atomically",async()=>{
  const pool=createDatabasePool({connectionString:url,maxConnections:1});
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const workspace=randomUUID(),foreign=randomUUID(),owner=randomUUID(),viewer=randomUUID();
    for(const id of [workspace,foreign]) await client.query(
      "INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Academy fixture',$2,'ACTIVE','Europe/Paris')",
      [id,"academy-"+id]);
    for(const id of [owner,viewer]) await client.query(
      "INSERT INTO users(id,email,display_name,status) VALUES($1,$2,'Academy fixture','ACTIVE')",[id,id+"@example.invalid"]);
    await client.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER'),($1,$3,'VIEWER')",[workspace,owner,viewer]);
    const a=randomUUID(),b=randomUUID(),c=randomUUID();
    for(const [id,w] of [[a,workspace],[b,workspace],[c,foreign]]) await client.query(
      `INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status,automation_level)
       VALUES($1,$2,'Academy fixture',$3,'science','fr','Europe/Paris','ACTIVE',0)`,[id,w,"academy-"+id]);
    const def=randomUUID(),hash=computeWorkflowContentHash(academyPilotWorkflowV1.graph);
    const input:AcademyPilotAdmissionRequest={requestId:randomUUID(),workspaceId:workspace,
      channelProfileId:a,requestedBy:owner,correlationId:randomUUID(),fixtureCase:"A",inputSha256:"a".repeat(64)};
    let override:Partial<AcademyPilotAdmissionAuthority>={},loads=0;
    // Synthetic authority only; never qualified as an actual executor.
    const authority:AcademyPilotTransactionAuthority={
      async load(_client,r) {
        loads++;
        return {requestFingerprint:academyPilotRequestFingerprint(r),workspaceId:r.workspaceId,
          channelProfileId:r.channelProfileId,ownerUserId:r.requestedBy,ownerAuthorized:true,
          isolatedPedagogicalContext:true,channelActive:true,workflowPublished:true,
          workflowContentHash:hash,inputSha256:r.inputSha256,fixtureCase:r.fixtureCase,
          mandateVersion:"mp-agent-mandates-v1",inputVersion:"pilot-m0-v1",
          authorizationRef:"fixture:academy",expiresAt:new Date(Date.now()+300000).toISOString(),
          executors:[{roleId:"PENELOPE",executorId:"fixture:writer",authorizationRef:"fixture:writer:auth",
            billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false},
            {roleId:"OSCAR",executorId:"fixture:reviewer",authorizationRef:"fixture:reviewer:auth",
            billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false}],
          ...override};
      }
    };
    async function rejects(r:AcademyPilotAdmissionRequest,pattern:RegExp) {
      // The enclosing test transaction owns its rollback. A savepoint
      // reproduces the repository's full rollback boundary without leaving
      // any fixtures or modifying the existing schema/production guards.
      await client.query("SAVEPOINT candidate");
      try { await assert.rejects(admitAcademyPilotWithinTransaction(client,authority,r),pattern); }
      finally { await client.query("ROLLBACK TO SAVEPOINT candidate"); await client.query("RELEASE SAVEPOINT candidate"); }
      assert.equal((await client.query("SELECT id FROM workflow_runs WHERE id=$1",[r.requestId])).rowCount,0);
      assert.equal((await client.query("SELECT id FROM step_runs WHERE workflow_run_id=$1",[r.requestId])).rowCount,0);
      assert.equal((await client.query("SELECT id FROM audit_logs WHERE resource_id=$1",[r.requestId])).rowCount,0);
      assert.equal((await client.query("SELECT id FROM job_attempts WHERE job_payload->>'workflowRunId'=$1",[r.requestId])).rowCount,0);
    }
    await rejects({...input,requestedBy:viewer},/SCOPE_UNAVAILABLE/);
    await rejects({...input,channelProfileId:c},/SCOPE_UNAVAILABLE/);
    assert.equal(loads,0);
    await rejects(input,/DEFINITION_UNAVAILABLE/);
    await client.query(
      `INSERT INTO workflow_definitions(id,key,version_number,status,graph,content_hash)
       VALUES($1,$2,$3,'PUBLISHED',$4::jsonb,$5)`,[def,academyPilotWorkflowV1.key,academyPilotWorkflowV1.versionNumber,academyPilotWorkflowV1.graph,hash]);
    override={channelProfileId:b};
    await rejects(input,/AUTHORITY_MISMATCH/);
    override={expiresAt:"2000-01-01T00:00:00.000Z"};
    await rejects(input,/AUTHORITY_EXPIRED/);
    override={};
    const before=(await client.query("SELECT count(*)::int AS n FROM production_runs")).rows[0]?.n;
    await rejects(input,/Specialist step admission is not qualified/);
    await rejects({...input,requestId:randomUUID(),channelProfileId:b,fixtureCase:"B",inputSha256:"b".repeat(64)},
      /Specialist step admission is not qualified/);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM production_runs")).rows[0]?.n,before);
  } finally { await client.query("ROLLBACK");client.release();await pool.end(); }
});


// Exercise the exact candidate admission and fence SQL against PostgreSQL
// using private, session-local structural copies. These copies deliberately
// do not install the migration's hard gate or other constraints. The test
// above exercises the REAL migrated schema and must still reject admission.
// This is a future-state synthetic query/transaction test, not permission
// to unlock B5a, a qualified end-to-end admission, or provider evidence.
test("B5b candidate admission replay and current claim fence on isolated PostgreSQL temporary tables",async()=>{
  const pool=createDatabasePool({connectionString:url,maxConnections:1});
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    for(const table of ["workspaces","users","workspace_memberships","channel_profiles","workflow_definitions",
      "workflow_runs","step_runs","job_attempts","audit_logs","production_runs","stories"]) {
      // Fixed identifiers, not caller input. No permanent table is altered.
      await client.query(`CREATE TEMP TABLE ${table} (LIKE ${table} INCLUDING DEFAULTS) ON COMMIT DROP`);
    }
    const workspace=randomUUID(),foreign=randomUUID(),owner=randomUUID();
    for(const id of [workspace,foreign]) await client.query(
      "INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Academy fence',$2,'ACTIVE','Europe/Paris')",
      [id,"academy-"+id]);
    await client.query("INSERT INTO users(id,email,display_name,status) VALUES($1,$2,'Academy fence','ACTIVE')",[owner,owner+"@example.invalid"]);
    for(const id of [workspace,foreign]) await client.query(
      "INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[id,owner]);
    const a=randomUUID(),b=randomUUID(),c=randomUUID();
    for(const [id,w] of [[a,workspace],[b,workspace],[c,foreign]]) await client.query(
      `INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status,automation_level)
       VALUES($1,$2,'Academy fence',$3,'science','fr','Europe/Paris','ACTIVE',0)`,[id,w,"academy-"+id]);
    const hash=computeWorkflowContentHash(academyPilotWorkflowV1.graph),expiry=new Date(Date.now()+300000).toISOString();
    await client.query(
      `INSERT INTO workflow_definitions(id,key,version_number,status,graph,content_hash)
       VALUES($1,$2,$3,'PUBLISHED',$4::jsonb,$5)`,[randomUUID(),academyPilotWorkflowV1.key,academyPilotWorkflowV1.versionNumber,academyPilotWorkflowV1.graph,hash]);
    function snapshot(r: AcademyPilotAdmissionRequest):AcademyPilotAdmissionAuthority {
      return {requestFingerprint:academyPilotRequestFingerprint(r),workspaceId:r.workspaceId,
        channelProfileId:r.channelProfileId,ownerUserId:r.requestedBy,ownerAuthorized:true,
        isolatedPedagogicalContext:true,channelActive:true,workflowPublished:true,
        workflowContentHash:hash,inputSha256:r.inputSha256,fixtureCase:r.fixtureCase,
        mandateVersion:"mp-agent-mandates-v1",inputVersion:"pilot-m0-v1",
        authorizationRef:"fixture:academy",expiresAt:expiry,
        executors:[{roleId:"PENELOPE",executorId:"fixture:writer",authorizationRef:"fixture:writer:auth",
          billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false},
          {roleId:"OSCAR",executorId:"fixture:reviewer",authorizationRef:"fixture:reviewer:auth",
          billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false}]};
    }
    const admissionAuthority:AcademyPilotTransactionAuthority={async load(_client,r){return snapshot(r);}};
    const bindings:SpecialistStepBinding[]=[];
    for(const [workspaceId,channelProfileId,fixtureCase] of [[workspace,a,"A"],[workspace,b,"B"],[foreign,c,"B"]] as const){
      const request:AcademyPilotAdmissionRequest={requestId:randomUUID(),workspaceId,channelProfileId,
        requestedBy:owner,correlationId:randomUUID(),fixtureCase,inputSha256:(fixtureCase==="A"?"a":"b").repeat(64)};
      const plan=prepareAcademyPilotAdmission(request,snapshot(request),new Date());
      assert.deepEqual(await admitAcademyPilotWithinTransaction(client,admissionAuthority,request),
        {workflowRunId:request.requestId,created:true});
      assert.deepEqual(await admitAcademyPilotWithinTransaction(client,admissionAuthority,request),
        {workflowRunId:request.requestId,created:false});
      const job=plan.initialJob;
      const attemptResult=await client.query<{id:string}>(
        "SELECT id FROM job_attempts WHERE job_id=$1",[job.jobId]);
      const attemptId=attemptResult.rows[0]!.id;
      await client.query(`UPDATE step_runs SET status='RUNNING',attempt_count=1,lease_owner='fixture-worker',
        lease_expires_at=clock_timestamp()+interval '60 seconds',started_at=now(),version=1 WHERE id=$1`,[job.stepRunId]);
      await client.query("UPDATE job_attempts SET status='ACTIVE',worker_id='fixture-worker',started_at=now() WHERE id=$1",[attemptId]);
      bindings.push({missionId:job.stepRunId,stepRunId:job.stepRunId,workflowRunId:request.requestId,
        attemptId,workspaceId,channelId:channelProfileId,claimVersion:1,leaseOwner:"fixture-worker",
        roleId:"PENELOPE",mandateVersion:"mp-agent-mandates-v1",inputVersion:"pilot-m0-v1",executorId:"fixture:writer"});
    }

    // Exercise candidate progression on the same isolated structural copies.
    // These are synthetic receipts, not an actual executor or a real-schema pass.
    for(const [channelProfileId,fixtureCase] of [[a,"A"],[b,"B"]] as const){
      const request:AcademyPilotAdmissionRequest={requestId:randomUUID(),workspaceId:workspace,
        channelProfileId,requestedBy:owner,correlationId:randomUUID(),fixtureCase,
        inputSha256:(fixtureCase==="A"?"a":"b").repeat(64)};
      const plan=prepareAcademyPilotAdmission(request,snapshot(request),new Date());
      await admitAcademyPilotWithinTransaction(client,admissionAuthority,request);
      const artifact=(i:number)=>({missionId:plan.stepRuns[i]!.id,roleId:plan.stepRuns[i]!.roleId,
        executorId:plan.stepRuns[i]!.executorId,executionId:"fixture:"+plan.stepRuns[i]!.id,
        artifactRef:"fixture:"+plan.stepRuns[i]!.id,artifactSha256:String(i+1).repeat(64)});
      const correctionTarget={workflowRunId:request.requestId,workspaceId:workspace,channelId:channelProfileId,
        source:artifact(0),rejectedReview:artifact(1)};
      async function complete(i:number, verdict:"APPROVE"|"REJECT"|null){
        const step=plan.stepRuns[i]!;
        const r=await client.query<{id:string;version:number}>(`SELECT attempt.id,step.version FROM job_attempts attempt JOIN step_runs step ON step.id=attempt.step_run_id WHERE step.id=$1 AND attempt.status='QUEUED' AND step.status='QUEUED'`,[step.id]);
        assert.equal(r.rowCount,1);
        const attemptId=r.rows[0]!.id,claimVersion=r.rows[0]!.version+1,target=i%2===1?plan.stepRuns[i-1]:undefined;
        await client.query(`UPDATE step_runs SET status='SUCCEEDED',attempt_count=1,version=version+2,
          started_at=now(),finished_at=now(),output_ref=$2::jsonb WHERE id=$1`,[step.id,{
          schemaVersion:"specialist-step-receipt.v1",missionId:step.id,stepRunId:step.id,
          workflowRunId:request.requestId,workspaceId:workspace,channelId:channelProfileId,
          attemptId,claimVersion,leaseOwner:"fixture-worker",roleId:step.roleId,executorId:step.executorId,
          inputVersion:"pilot-m0-v1",mandateVersion:"mp-agent-mandates-v1",
          executionId:"fixture:"+step.id,artifactRef:"fixture:"+step.id,artifactSha256:String(i+1).repeat(64),
          reviewVerdict:verdict,...(i===2?{correctionTarget}:{}),...(target?{reviewedMissionId:target.id,reviewedRoleId:target.roleId,
            reviewedExecutorId:target.executorId,reviewedArtifactSha256:String(i).repeat(64)}:{}),
        }]);
        await client.query("UPDATE job_attempts SET status='COMPLETED',worker_id='fixture-worker',started_at=now(),finished_at=now() WHERE id=$1",[attemptId]);
      }
      const progress=()=>progressAcademyPilotWithinTransaction(client,admissionAuthority,request);
      await assert.rejects(progress(),/STEP_NOT_FINAL_OR_BLOCKED/);
      assert.deepEqual(await listAcademyPilotProgressable(client,10),[]);
      await assert.rejects(listAcademyPilotProgressable(client,0),/RECOVERY_BATCH_SIZE_INVALID/);
      await assert.rejects(listAcademyPilotProgressable(client,101),/RECOVERY_BATCH_SIZE_INVALID/);
      await complete(0,null);
      assert.deepEqual(await listAcademyPilotProgressable(client,1),[request]);
      // Discovery never treats an altered scope or missing admission as a
      // recoverable completion and does not manufacture another job.
      await client.query("SAVEPOINT discovery_fence");
      await client.query("UPDATE step_runs SET output_ref=jsonb_set(output_ref,'{channelId}',to_jsonb($2::text)) WHERE id=$1",
        [plan.stepRuns[0]!.id,channelProfileId===a?b:a]);
      assert.deepEqual(await listAcademyPilotProgressable(client,10),[]);
      await client.query("ROLLBACK TO SAVEPOINT discovery_fence");
      await client.query("DELETE FROM audit_logs WHERE resource_id=$1 AND action='ACADEMY_M0_ADMITTED'",[request.requestId]);
      assert.deepEqual(await listAcademyPilotProgressable(client,10),[]);
      await client.query("ROLLBACK TO SAVEPOINT discovery_fence");
      await client.query("RELEASE SAVEPOINT discovery_fence");
      assert.deepEqual(await listAcademyPilotProgressable(client,10),[request]);
      assert.equal((await client.query("SELECT id FROM job_attempts WHERE job_payload->>'workflowRunId'=$1",[request.requestId])).rowCount,1);
      await assert.rejects(progressAcademyPilotWithinTransaction(client,admissionAuthority,
        {...request,channelProfileId:channelProfileId===a?b:a}),/RUN_UNAVAILABLE/);
      const review=await progress();
      assert.equal(review.outcome,"QUEUE_NEXT");
      if(review.outcome!=="QUEUE_NEXT") return assert.fail();
      assert.equal(review.job.stepKey,"specialist.review");
      assert.deepEqual(await listAcademyPilotProgressable(client,10),[]);
      await assert.rejects(progress(),/STEP_NOT_FINAL_OR_BLOCKED/);
      await complete(1,fixtureCase==="A"?"APPROVE":"REJECT");
      assert.deepEqual(await listAcademyPilotProgressable(client,10),[request]);
      // A completed review with an altered durable payload cannot progress.
      await client.query("UPDATE job_attempts SET job_payload=jsonb_set(job_payload,'{resourceId}',to_jsonb($2::text)) WHERE step_run_id=$1",[plan.stepRuns[1]!.id,randomUUID()]);
      await assert.rejects(progress(),/ATTEMPT_PAYLOAD_MISMATCH/);
      assert.deepEqual(await listAcademyPilotProgressable(client,10),[]);
      assert.equal((await client.query("SELECT id FROM job_attempts WHERE job_payload->>'workflowRunId'=$1",[request.requestId])).rowCount,2);
      await client.query("UPDATE job_attempts SET job_payload=jsonb_set(job_payload,'{resourceId}',to_jsonb($2::text)) WHERE step_run_id=$1",[plan.stepRuns[1]!.id,request.requestId]);
      const decision=await progress();
      if(fixtureCase==="A"){
        assert.equal(decision.outcome,"FINISH");
        assert.equal((await client.query("SELECT id FROM step_runs WHERE workflow_run_id=$1 AND status='SKIPPED'",[request.requestId])).rowCount,2);
      }else{
        assert.equal(decision.outcome,"QUEUE_NEXT");
        if(decision.outcome!=="QUEUE_NEXT") return assert.fail();
        assert.equal(decision.job.stepKey,"specialist.correct");
        assert.equal(decision.source.missionId,plan.stepRuns[0]!.id);
        assert.equal(decision.rejectedReview?.missionId,plan.stepRuns[1]!.id);
        const binding=await client.query("SELECT id FROM audit_logs WHERE resource_id=$1 AND action='ACADEMY_M0_PROGRESSED' AND after_summary->'decision'=$2::jsonb",[request.requestId,decision]);
        assert.equal(binding.rowCount,1);
        // Qualify the exact correction claim against Core audit and prior
        // durable receipts. Roll back the synthetic lease to reuse the
        // existing completion fixture; no real executor is invoked.
        await client.query("SAVEPOINT correction_fence");
        const correction=plan.stepRuns[2]!;
        const claimed=await client.query<{id:string;version:number}>(
          `UPDATE step_runs SET status='RUNNING',attempt_count=1,version=version+1,lease_owner='fixture-worker',
             lease_expires_at=clock_timestamp()+interval '60 seconds',started_at=now()
             WHERE id=$1 RETURNING id,version`,[correction.id]);
        const attempt=await client.query<{id:string}>(
          "UPDATE job_attempts SET status='ACTIVE',worker_id='fixture-worker',started_at=now() WHERE step_run_id=$1 RETURNING id",
          [correction.id]);
        const good:SpecialistStepBinding={missionId:correction.id,stepRunId:correction.id,
          workflowRunId:request.requestId,workspaceId:workspace,channelId:channelProfileId,
          attemptId:attempt.rows[0]!.id,claimVersion:claimed.rows[0]!.version,leaseOwner:"fixture-worker",
          roleId:"PENELOPE",executorId:correction.executorId,mandateVersion:"mp-agent-mandates-v1",
          inputVersion:"pilot-m0-v1",correctionTarget};
        const claimInput:StepHandlerInput={signal:new AbortController().signal,stepRun:{
          id:good.stepRunId,workflowRunId:good.workflowRunId,stepKey:"specialist.correct",status:"RUNNING",
          attemptCount:1,maxAttempts:1,manualRetryCount:0,manualRetry:false,leaseOwner:good.leaseOwner,
          leaseExpiresAt:new Date(Date.now()+60_000),inputRef:null,version:good.claimVersion,jobAttemptId:good.attemptId}};
        let selectedCorrection=good,checked=0;
        const correctionFence=new PostgresSpecialistStepAuthority(client,{
          async resolve(){return selectedCorrection;},async verify(){checked++;return true;},
        },"specialist.correct");
        assert.deepEqual(await correctionFence.resolve(claimInput),good);
        const correctedReceipt={...good,executionId:"fixture:correction",artifactRef:"fixture:corrected",
          artifactSha256:"3".repeat(64)};
        assert.equal(await correctionFence.verify(good,correctedReceipt),true);
        const {correctionTarget:omittedTarget,...missingTarget}=good;
        void omittedTarget;
        for(const invalid of [missingTarget,
          {...good,correctionTarget:{...correctionTarget,channelId:a}},
          {...good,correctionTarget:{...correctionTarget,rejectedReview:{...correctionTarget.rejectedReview,missionId:randomUUID()}}},
          {...good,correctionTarget:{...correctionTarget,source:{...correctionTarget.source,artifactSha256:"f".repeat(64)}}}]){
          selectedCorrection=invalid;
          assert.equal(await correctionFence.resolve(claimInput),null);
        }
        selectedCorrection=good;
        const before=checked;
        const {correctionTarget:omittedReceipt,...missingReceipt}=correctedReceipt;
        void omittedReceipt;
        assert.equal(await correctionFence.verify(good,missingReceipt),false);
        assert.equal(checked,before);
        await client.query("DELETE FROM audit_logs WHERE resource_id=$1 AND id IN (SELECT id FROM audit_logs WHERE action='ACADEMY_M0_PROGRESSED' AND after_summary->>'fromStage'='specialist.review')",[request.requestId]);
        assert.equal(await correctionFence.resolve(claimInput),null);
        assert.equal(await correctionFence.verify(good,correctedReceipt),false);
        assert.equal(checked,before);
        await client.query("ROLLBACK TO SAVEPOINT correction_fence");
        await complete(2,null);
        assert.deepEqual(await listAcademyPilotProgressable(client,10),[request]);
        const recheck=await progress();
        assert.equal(recheck.outcome,"QUEUE_NEXT");
        if(recheck.outcome!=="QUEUE_NEXT") return assert.fail();
        assert.equal(recheck.job.stepKey,"specialist.recheck");
        await complete(3,"APPROVE");
        assert.deepEqual(await listAcademyPilotProgressable(client,10),[request]);
        assert.equal((await progress()).outcome,"FINISH");
      }
      assert.equal((await client.query("SELECT id FROM workflow_runs WHERE id=$1 AND status='SUCCEEDED'",[request.requestId])).rowCount,1);
      const count=fixtureCase==="A"?2:4;
      assert.equal((await client.query("SELECT id FROM job_attempts WHERE job_payload->>'workflowRunId'=$1",[request.requestId])).rowCount,count);
      await assert.rejects(progress(),/RUN_UNAVAILABLE/);
      assert.deepEqual(await listAcademyPilotProgressable(client,10),[]);
      assert.equal((await client.query("SELECT id FROM job_attempts WHERE job_payload->>'workflowRunId'=$1",[request.requestId])).rowCount,count);
    }

    assert.equal((await client.query("SELECT id FROM production_runs")).rowCount,0);
    const first=bindings[0]!,second=bindings[1]!,other=bindings[2]!;
    let selected=first,verifications=0;
    const external:SpecialistStepAuthority={async resolve(){return selected;},async verify(){verifications++;return true;}};
    const fence=new PostgresSpecialistStepAuthority(client,external);
    function input(binding:SpecialistStepBinding):StepHandlerInput {
      return {signal:new AbortController().signal,stepRun:{id:binding.stepRunId,workflowRunId:binding.workflowRunId,
        stepKey:"specialist.execute",status:"RUNNING",attemptCount:1,maxAttempts:1,manualRetryCount:0,manualRetry:false,
        leaseOwner:binding.leaseOwner,leaseExpiresAt:new Date(Date.now()+60_000),inputRef:null,
        version:binding.claimVersion,jobAttemptId:binding.attemptId}};
    }
    async function rejected(binding:SpecialistStepBinding) {
      selected=binding;
      assert.equal(await fence.resolve(input(binding)),null);
      const before=verifications;
      assert.equal(await fence.verify(binding,{...binding,executionId:"fixture",artifactRef:"fixture",artifactSha256:"a".repeat(64)}),false);
      assert.equal(verifications,before);
    }
    // Scheduler composition supplies an exact route key. Exercise that
    // narrower SQL path against the same disposable PostgreSQL fixtures,
    // including the same writer identity on a different step key.
    const strictExecute=new PostgresSpecialistStepAuthority(client,external,"specialist.execute");
    const strictCorrect=new PostgresSpecialistStepAuthority(client,external,"specialist.correct");
    for(const binding of bindings) {
      selected=binding;
      assert.deepEqual(await fence.resolve(input(binding)),binding);
      assert.deepEqual(await strictExecute.resolve(input(binding)),binding);
      assert.equal(await strictCorrect.resolve(input(binding)),null);
      const spoofed=input(binding);
      assert.equal(await strictCorrect.resolve({
        ...spoofed,stepRun:{...spoofed.stepRun,stepKey:"specialist.correct"},
      }),null);
      // Verify also rechecks the exact durable route, not merely the
      // external delegate's approved identity.
      const syntheticReceipt={...binding,executionId:"fixture",artifactRef:"fixture",artifactSha256:"a".repeat(64)};
      assert.equal(await strictExecute.verify(binding,syntheticReceipt),true);
      const before=verifications;
      assert.equal(await strictCorrect.verify(binding,syntheticReceipt),false);
      assert.equal(verifications,before);
    }
    for(const invalid of [{...first,channelId:second.channelId},{...first,workspaceId:other.workspaceId},
      {...first,attemptId:second.attemptId},{...first,executorId:"fixture:reviewer"},
      {...first,roleId:"OSCAR"},{...first,mandateVersion:"foreign"},{...first,claimVersion:2},
      {...first,missionId:randomUUID()}]) await rejected(invalid);
    await client.query("UPDATE step_runs SET input_ref=jsonb_set(input_ref,'{executorId}',to_jsonb('tampered'::text)) WHERE id=$1",[first.stepRunId]);
    await rejected(first);
    await client.query("UPDATE step_runs SET input_ref=jsonb_set(input_ref,'{executorId}',to_jsonb('fixture:writer'::text)) WHERE id=$1",[first.stepRunId]);
    selected=first;
    assert.deepEqual(await fence.resolve(input(first)),first);
    await client.query("UPDATE job_attempts SET job_payload=jsonb_set(job_payload,'{resourceId}',to_jsonb($2::text)) WHERE id=$1",[first.attemptId,second.workflowRunId]);
    await rejected(first);
    // Other channel remains eligible in the candidate fixture.
    selected=second;
    assert.deepEqual(await fence.resolve(input(second)),second);
    await client.query("UPDATE workflow_runs SET status='PENDING' WHERE id=$1",[second.workflowRunId]);
    await rejected(second);
    // The full initial admission record is required in addition to the claim.
    await client.query("DELETE FROM audit_logs WHERE resource_id=$1",[other.workflowRunId]);
    await rejected(other);
  } finally {await client.query("ROLLBACK");client.release();await pool.end();}
});
