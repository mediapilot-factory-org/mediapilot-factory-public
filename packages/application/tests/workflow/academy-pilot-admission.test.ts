import assert from "node:assert/strict";
import test from "node:test";
import { JobIdentityV1 } from "@mediapilot/domain";
import { computeWorkflowContentHash, academyPilotWorkflowV1, academyPilotRequestFingerprint,
  academyPilotStepQueue, prepareAcademyPilotAdmission,
  type AcademyPilotAdmissionAuthority, type AcademyPilotAdmissionRequest } from "../../src/index.js";

const id=(n:number)=>"92000000-0000-4000-8000-"+String(n).padStart(12,"0");
const now=new Date("2026-12-14T18:00:00.000Z");
const request:AcademyPilotAdmissionRequest={requestId:id(1),workspaceId:id(2),channelProfileId:id(3),
  requestedBy:id(4),correlationId:id(5),fixtureCase:"A",inputSha256:"a".repeat(64)};
function authority(r=request):AcademyPilotAdmissionAuthority {
  return {requestFingerprint:academyPilotRequestFingerprint(r),workspaceId:r.workspaceId,
    channelProfileId:r.channelProfileId,ownerUserId:r.requestedBy,ownerAuthorized:true,
    isolatedPedagogicalContext:true,channelActive:true,workflowPublished:true,
    workflowContentHash:computeWorkflowContentHash(academyPilotWorkflowV1.graph),
    inputSha256:r.inputSha256,fixtureCase:r.fixtureCase,mandateVersion:"mp-agent-mandates-v1",
    inputVersion:"pilot-m0-v1",authorizationRef:"fixture:authorization",expiresAt:"2026-12-14T18:05:00.000Z",
    executors:[{roleId:"PENELOPE",executorId:"fixture:writer",authorizationRef:"fixture:writer:auth",
      billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false},
      {roleId:"OSCAR",executorId:"fixture:reviewer",authorizationRef:"fixture:reviewer:auth",
      billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false}]};
}
test("M0 plan uses existing deterministic step job identity, no audiovisual job and one bounded correction",()=>{
  const plan=prepareAcademyPilotAdmission(request,authority(),now);
  assert.deepEqual(plan,prepareAcademyPilotAdmission(request,authority(),now));
  assert.equal(plan.scope,"SPECIALIST_MISSION");
  assert.equal(plan.workflowRunId,request.requestId);
  assert.equal(plan.additionalBudgetMicros,0);
  assert.deepEqual(plan.stepRuns.map(s=>[s.stepKey,s.roleId,s.status,s.maxAttempts]),[
    ["specialist.execute","PENELOPE","QUEUED",1],["specialist.review","OSCAR","BLOCKED",1],
    ["specialist.correct","PENELOPE","BLOCKED",1],["specialist.recheck","OSCAR","BLOCKED",1]]);
  assert.equal(new Set(plan.stepRuns.map(s=>s.id)).size,4);
  assert.equal(plan.initialJob.resourceId,request.requestId);
  assert.ok(JobIdentityV1.matches(plan.initialJob.jobId,{queueName:academyPilotStepQueue,
    jobType:plan.initialJob.jobType,stepRunId:plan.initialJob.stepRunId,
    idempotencyKey:plan.initialJob.idempotencyKey,attemptNumber:1}));
  assert.ok(Object.isFrozen(plan.workflow.graph.steps));
});
test("no plan without exact owner authority, isolated context, frozen input and published definition",()=>{
  const good=authority();
  for(const a of [null,{...good,ownerAuthorized:false},{...good,isolatedPedagogicalContext:false},
    {...good,channelActive:false},{...good,workflowPublished:false},{...good,workflowContentHash:"c".repeat(64)},
    {...good,inputSha256:"b".repeat(64)},{...good,mandateVersion:"wrong"},{...good,authorizationRef:""},
    {...good,ownerUserId:id(10)}]){
    assert.throws(()=>prepareAcademyPilotAdmission(request,a as AcademyPilotAdmissionAuthority|null,now),/AUTHORITY_MISMATCH/);
  }
  assert.throws(()=>prepareAcademyPilotAdmission({...request,requestId:"malformed"},good,now),/INVALID_REQUEST/);
  assert.throws(()=>prepareAcademyPilotAdmission(request,{...good,expiresAt:now.toISOString()},now),/AUTHORITY_EXPIRED/);
});
test("two channels and workspaces cannot reuse another scope's authority or fixture",()=>{
  for(const r of [{...request,channelProfileId:id(6)},{...request,workspaceId:id(7)},
    {...request,fixtureCase:"B" as const},{...request,inputSha256:"b".repeat(64)}]){
    assert.throws(()=>prepareAcademyPilotAdmission(r,authority(),now),/AUTHORITY_MISMATCH/);
    assert.notEqual(academyPilotRequestFingerprint(r),academyPilotRequestFingerprint(request));
  }
  const b={...request,requestId:id(8),channelProfileId:id(6),fixtureCase:"B" as const};
  const aPlan=prepareAcademyPilotAdmission(request,authority(),now);
  const bPlan=prepareAcademyPilotAdmission(b,authority(b),now);
  assert.notEqual(aPlan.initialJob.jobId,bPlan.initialJob.jobId);
  assert.notEqual(aPlan.fingerprint,bPlan.fingerprint);
});
test("unknown quota, cost, paid fallback and self-review are refused",()=>{
  const good=authority(), writer=good.executors[0]!, reviewer=good.executors[1]!;
  for(const e of [{...writer,quotaAvailable:false},{...writer,additionalBudgetMicros:1},
    {...writer,paidFallbackAllowed:true},{...writer,billingMode:"API"},{...writer,authorizationRef:""}]){
    assert.throws(()=>prepareAcademyPilotAdmission(request,{...good,
      executors:[e,reviewer]} as AcademyPilotAdmissionAuthority,now),/EXECUTOR_QUOTA_UNVERIFIED/);
  }
  assert.throws(()=>prepareAcademyPilotAdmission(request,{...good,executors:[writer,{...reviewer,
    executorId:writer.executorId}]},now),/INDEPENDENT_EXECUTORS_REQUIRED/);
  assert.throws(()=>prepareAcademyPilotAdmission(request,{...good,executors:[writer,{...reviewer,
    authorizationRef:writer.authorizationRef}]},now),/INDEPENDENT_EXECUTORS_REQUIRED/);
});
