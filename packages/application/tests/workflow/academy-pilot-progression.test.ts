import assert from "node:assert/strict";
import test from "node:test";
import {
  academyPilotRequestFingerprint, academyPilotWorkflowV1, computeWorkflowContentHash,
  prepareAcademyPilotAdmission, decideAcademyPilotAfterCompletion, academyPilotStepQueue,
  type AcademyPilotAdmissionRequest, type AcademyPilotAdmissionAuthority,
  type AcademyPilotProgressionSnapshot, type AcademyPilotProgressionStep,
} from "../../src/index.js";
import { JobIdentityV1 } from "@mediapilot/domain";

const id=(n:number)=>"93000000-0000-4000-8000-"+String(n).padStart(12,"0");
const now=new Date("2026-12-14T18:00:00.000Z");
function fixture(offset=0,fixtureCase:"A"|"B"="A") {
  const request:AcademyPilotAdmissionRequest={requestId:id(offset+1),workspaceId:id(2),
    channelProfileId:id(offset+3),requestedBy:id(4),correlationId:id(offset+5),
    fixtureCase,inputSha256:(fixtureCase==="A"?"a":"b").repeat(64)};
  const authority:AcademyPilotAdmissionAuthority={
    requestFingerprint:academyPilotRequestFingerprint(request),workspaceId:request.workspaceId,
    channelProfileId:request.channelProfileId,ownerUserId:request.requestedBy,ownerAuthorized:true,
    isolatedPedagogicalContext:true,channelActive:true,workflowPublished:true,
    workflowContentHash:computeWorkflowContentHash(academyPilotWorkflowV1.graph),
    inputSha256:request.inputSha256,fixtureCase,mandateVersion:"mp-agent-mandates-v1",
    inputVersion:"pilot-m0-v1",authorizationRef:"fixture:auth",expiresAt:"2026-12-14T18:05:00.000Z",
    executors:[{roleId:"PENELOPE",executorId:"fixture:writer",authorizationRef:"fixture:writer:auth",
      billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false},
      {roleId:"OSCAR",executorId:"fixture:reviewer",authorizationRef:"fixture:reviewer:auth",
      billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false}],
  };
  const plan=prepareAcademyPilotAdmission(request,authority,now);
  function snapshot(current:number,verdict:"APPROVE"|"REJECT"="REJECT",recheck:"APPROVE"|"REJECT"="APPROVE"):AcademyPilotProgressionSnapshot {
    const artifact=(i:number)=>({missionId:plan.stepRuns[i]!.id,roleId:plan.stepRuns[i]!.roleId,
      executorId:plan.stepRuns[i]!.executorId,executionId:"fixture:"+offset+":"+i,
      artifactRef:"fixture/artifact/"+offset+"/"+i,artifactSha256:String(i+1).repeat(64)});
    const steps:AcademyPilotProgressionStep[]=plan.stepRuns.map((step,i)=>{
      if(i>current) return {stepRunId:step.id,stepKey:step.stepKey,status:"BLOCKED",version:1,
        attemptCount:0,completedAttempt:null,outputRef:null};
      const attemptId=id(offset+20+i),workerId="fixture-worker",artifactSha256=String(i+1).repeat(64);
      const jobId=JobIdentityV1.derive({queueName:academyPilotStepQueue,jobType:step.stepKey,
        stepRunId:step.id,idempotencyKey:"workflow:"+plan.workflowRunId+":step:"+step.stepKey,attemptNumber:1});
      const target=i%2===1?plan.stepRuns[i-1]:undefined;
      return {stepRunId:step.id,stepKey:step.stepKey,status:"SUCCEEDED",version:3,attemptCount:1,
        completedAttempt:{id:attemptId,jobId,queueName:academyPilotStepQueue,workerId,
          status:"COMPLETED",attemptNumber:1},
        outputRef:{schemaVersion:"specialist-step-receipt.v1",missionId:step.id,stepRunId:step.id,
          workflowRunId:plan.workflowRunId,workspaceId:request.workspaceId,channelId:request.channelProfileId,
          attemptId,claimVersion:2,leaseOwner:workerId,roleId:step.roleId,executorId:step.executorId,
          mandateVersion:"mp-agent-mandates-v1",inputVersion:"pilot-m0-v1",
          executionId:"fixture:"+offset+":"+i,artifactRef:"fixture/artifact/"+offset+"/"+i,artifactSha256,
          reviewVerdict:i===1?verdict:i===3?recheck:null,
          ...(i===2?{correctionTarget:{workflowRunId:plan.workflowRunId,workspaceId:request.workspaceId,
            channelId:request.channelProfileId,source:artifact(0),rejectedReview:artifact(1)}}:{}),
          ...(target?{reviewedMissionId:target.id,reviewedRoleId:target.roleId,
            reviewedExecutorId:target.executorId,reviewedArtifactSha256:String(i).repeat(64)}:{}),
        }};
    });
    return {workflowRunId:plan.workflowRunId,workspaceId:request.workspaceId,channelId:request.channelProfileId,
      workflowContentHash:plan.workflowContentHash,scope:"SPECIALIST_MISSION",workflowStatus:"RUNNING",
      currentStage:plan.stepRuns[current]!.stepKey,steps};
  }
  return {plan,snapshot};
}

test("Core progression queues independent review with exact source and deterministic existing job identity",()=>{
  const {plan,snapshot}=fixture();
  const s=snapshot(0),d=decideAcademyPilotAfterCompletion(plan,s);
  assert.deepEqual(d,decideAcademyPilotAfterCompletion(plan,s));
  assert.equal(d.outcome,"QUEUE_NEXT");
  if(d.outcome!=="QUEUE_NEXT") return assert.fail();
  assert.equal(d.job.stepKey,"specialist.review");
  assert.equal(d.job.resourceId,plan.workflowRunId);
  assert.equal(d.source.missionId,plan.stepRuns[0]!.id);
  assert.equal(d.rejectedReview,null);
  assert.ok(JobIdentityV1.matches(d.job.jobId,{queueName:academyPilotStepQueue,
    jobType:d.job.jobType,stepRunId:d.job.stepRunId,idempotencyKey:d.job.idempotencyKey,attemptNumber:1}));
});

test("approval ends M0 without correction; rejection requests exactly one bounded correction and recheck",()=>{
  const {plan,snapshot}=fixture();
  const approved=decideAcademyPilotAfterCompletion(plan,snapshot(1,"APPROVE"));
  assert.deepEqual(approved,{outcome:"FINISH",workflowStatus:"SUCCEEDED",
    skipStepRunIds:[plan.stepRuns[2]!.id,plan.stepRuns[3]!.id],
    finalReview:{missionId:plan.stepRuns[1]!.id,roleId:"OSCAR",executorId:"fixture:reviewer",
      executionId:"fixture:0:1",artifactRef:"fixture/artifact/0/1",artifactSha256:"2".repeat(64)}});
  const correction=decideAcademyPilotAfterCompletion(plan,snapshot(1));
  assert.equal(correction.outcome,"QUEUE_NEXT");
  if(correction.outcome!=="QUEUE_NEXT") return assert.fail();
  assert.equal(correction.job.stepKey,"specialist.correct");
  assert.equal(correction.source.missionId,plan.stepRuns[0]!.id);
  assert.equal(correction.rejectedReview?.missionId,plan.stepRuns[1]!.id);
  const review=decideAcademyPilotAfterCompletion(plan,snapshot(2));
  if(review.outcome!=="QUEUE_NEXT") return assert.fail();
  assert.equal(review.job.stepKey,"specialist.recheck");
  assert.equal(review.source.missionId,plan.stepRuns[2]!.id);
  for(const [verdict,status] of [["APPROVE","SUCCEEDED"],["REJECT","FAILED"]] as const){
    const decision=decideAcademyPilotAfterCompletion(plan,snapshot(3,"REJECT",verdict));
    assert.equal(decision.outcome,"FINISH");
    if(decision.outcome!=="FINISH") return assert.fail();
    assert.equal(decision.workflowStatus,status);
    assert.deepEqual(decision.skipStepRunIds,[]);
  }
  assert.throws(()=>decideAcademyPilotAfterCompletion(plan,snapshot(2,"APPROVE")),/CORRECTION_AFTER_APPROVAL/);
});

test("stale, incomplete, duplicate, self-review and cross-channel data never produce a next job",()=>{
  const a=fixture(),b=fixture(100,"B");
  const s=a.snapshot(1);
  function patch(index:number,change:Partial<AcademyPilotProgressionStep>):AcademyPilotProgressionSnapshot {
    return {...s,steps:s.steps.map((step,i)=>i===index?{...step,...change}:step)};
  }
  assert.throws(()=>decideAcademyPilotAfterCompletion(a.plan,b.snapshot(1)),/SCOPE_OR_GRAPH_MISMATCH/);
  const d=decideAcademyPilotAfterCompletion(b.plan,b.snapshot(1));
  assert.equal(d.outcome,"QUEUE_NEXT");
  const da=decideAcademyPilotAfterCompletion(a.plan,s);
  if(d.outcome!=="QUEUE_NEXT"||da.outcome!=="QUEUE_NEXT") return assert.fail();
  assert.notEqual(d.job.jobId,da.job.jobId);
  for(const candidate of [
    {...s,currentStage:"specialist.correct"},
    {...s,scope:"PRODUCTION"},
    {...s,steps:s.steps.slice(0,3)},
    patch(0,{version:4}),
    patch(0,{status:"RUNNING"}),
    patch(1,{completedAttempt:null}),
    patch(1,{completedAttempt:{...s.steps[1]!.completedAttempt!,status:"ACTIVE"}}),
    patch(1,{outputRef:b.snapshot(1).steps[1]!.outputRef}),
    patch(1,{outputRef:{...s.steps[1]!.outputRef,executorId:"fixture:writer"}}),
    patch(1,{outputRef:{...s.steps[1]!.outputRef,reviewedArtifactSha256:"f".repeat(64)}}),
    patch(1,{outputRef:{...s.steps[1]!.outputRef,executionId:s.steps[0]!.outputRef?.executionId}}),
    patch(2,{status:"QUEUED"}),
  ]) assert.throws(()=>decideAcademyPilotAfterCompletion(a.plan,candidate),/ACADEMY_M0_PROGRESSION_DENIED/);
  const c=a.snapshot(2);
  assert.throws(()=>decideAcademyPilotAfterCompletion(a.plan,{...c,steps:c.steps.map((step,i)=>
    i===2?{...step,outputRef:{...step.outputRef,correctionTarget:b.snapshot(2).steps[2]!.outputRef?.correctionTarget}}:step
  )}),/CORRECTION_INPUT_MISMATCH/);
  assert.throws(()=>decideAcademyPilotAfterCompletion(a.plan,{...c,steps:c.steps.map((step,i)=>
    i===2?{...step,outputRef:{...step.outputRef,artifactSha256:c.steps[0]!.outputRef?.artifactSha256}}:step
  )}),/CORRECTION_NOT_DISTINCT/);
});
