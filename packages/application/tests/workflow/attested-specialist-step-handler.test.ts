import assert from "node:assert/strict";
import test from "node:test";
import {
  AttestedSpecialistStepHandler,
  type SpecialistStepBinding,
  type SpecialistExecutionReceipt,
  type SpecialistStepAuthority,
} from "../../src/workflow/attested-specialist-step-handler.js";
import type { StepHandlerInput } from "../../src/workflow/execute-step-job.js";
import { StepExecutionError } from "../../src/workflow/step-retry-policy.js";

const digest = "a".repeat(64);
const revisedDigest = "b".repeat(64);
function fixture(scope = "one"): SpecialistStepBinding {
  return {
    missionId: "mission-"+scope, workspaceId: "workspace-"+scope,
    channelId: "channel-"+scope, workflowRunId: "workflow-"+scope,
    stepRunId: "step-"+scope, attemptId: "attempt-"+scope,
    claimVersion: 1, leaseOwner: "fixture-worker",
    roleId: "PENELOPE", mandateVersion: "mp-agent-mandates-v1",
    inputVersion: "v1", executorId: "fixture-writer-"+scope,
  };
}
function input(binding: SpecialistStepBinding): StepHandlerInput {
  return {signal: new AbortController().signal, stepRun: {
    id:binding.stepRunId, workflowRunId:binding.workflowRunId,
    stepKey:"academy.fixture", status:"RUNNING", attemptCount:1,
    maxAttempts:2, manualRetryCount:0, manualRetry:false,
    leaseOwner:binding.leaseOwner, leaseExpiresAt:new Date(2099,0,1),
    inputRef:null, version:binding.claimVersion, jobAttemptId:binding.attemptId,
  }};
}
function receipt(binding: SpecialistStepBinding, overrides: Partial<SpecialistExecutionReceipt> = {}): SpecialistExecutionReceipt {
  return {...binding, executionId:"fixture-execution-"+binding.attemptId,
    artifactRef:"fixture-artifact-"+binding.missionId,
    artifactSha256:digest,...overrides};
}
function handler(binding: SpecialistStepBinding | null, result: SpecialistExecutionReceipt, verified = true) {
  let calls = 0;
  let checks = 0;
  const authority: SpecialistStepAuthority = {
    async resolve() { return binding; },
    async verify() { checks++; return verified; },
  };
  return {
    instance:new AttestedSpecialistStepHandler(authority,{
      async execute() { calls++; return result; },
    }), calls:()=>calls, checks:()=>checks,
  };
}
function code(expected: string) {
  return (error: unknown) => error instanceof StepExecutionError &&
    error.code === expected && error.classification === "PERMANENT";
}

test("synthetic execution is admitted only after exact binding and receipt verification", async () => {
  const b = fixture();
  const h = handler(b,receipt(b));
  const result = await h.instance.execute(input(b));
  assert.equal(h.calls(),1);
  assert.equal(h.checks(),1);
  assert.equal(result.outputRef.executionId,"fixture-execution-attempt-one");
  assert.equal(result.outputRef.roleId,"PENELOPE");
  assert.equal(result.outputRef.reviewVerdict,null);
});

test("no missing or mismatched claim reaches the executor", async () => {
  const b = fixture();
  for (const invalid of [null,{...b,attemptId:"wrong"},{...b,stepRunId:"wrong"},
    {...b,workflowRunId:"wrong"},{...b,executorId:""}]) {
    const h = handler(invalid,receipt(b));
    await assert.rejects(h.instance.execute(input(b)),code("SPECIALIST_BINDING_UNAVAILABLE"));
    assert.equal(h.calls(),0);
  }
});

test("a receipt cannot escape workspace, channel, role, input version or attempt", async () => {
  const b = fixture();
  const other = fixture("two");
  for (const invalid of [receipt(other),receipt(b,{channelId:other.channelId}),
    receipt(b,{roleId:"OSCAR"}),receipt(b,{inputVersion:"v2"}),
    receipt(b,{attemptId:"different"}),receipt(b,{artifactSha256:"invalid"})]) {
    const h=handler(b,invalid);
    await assert.rejects(h.instance.execute(input(b)),code("SPECIALIST_RECEIPT_MISMATCH"));
    assert.equal(h.checks(),0);
  }
  const rejected = handler(b,receipt(b),false);
  await assert.rejects(rejected.instance.execute(input(b)),code("SPECIALIST_ATTESTATION_UNVERIFIED"));
  assert.equal(rejected.checks(),1);
});

test("review rejects self-assessment and cross-channel targets before execution", async () => {
  const b=fixture();
  const target={missionId:b.missionId,workspaceId:b.workspaceId,channelId:b.channelId,
    roleId:b.roleId,executorId:b.executorId,artifactSha256:digest};
  const review={...b,missionId:"review-one",roleId:"OSCAR",executorId:"fixture-reviewer",reviewTarget:target};
  for (const invalid of [
    {...review,roleId:b.roleId},{...review,executorId:b.executorId},
    {...review,reviewTarget:{...target,channelId:"channel-two"}},
    {...review,reviewTarget:{...target,workspaceId:"workspace-two"}},
    {...review,reviewTarget:{...target,missionId:review.missionId}},
  ]) {
    const h=handler(invalid,receipt(invalid));
    await assert.rejects(h.instance.execute(input(invalid)),code("SPECIALIST_REVIEW_SCOPE_INVALID"));
    assert.equal(h.calls(),0);
  }
});

test("synthetic rejection and corrected review remain distinct exact artifacts", async () => {
  const b=fixture();
  const review={...b,missionId:"review-one",roleId:"OSCAR",executorId:"fixture-reviewer",
    reviewTarget:{missionId:b.missionId,workspaceId:b.workspaceId,channelId:b.channelId,
      roleId:b.roleId,executorId:b.executorId,artifactSha256:digest}};
  const reject=handler(review,receipt(review,{review:{targetMissionId:b.missionId,targetSha256:digest,verdict:"REJECT",rationale:"missing evidence"}}));
  const first=await reject.instance.execute(input(review));
  assert.equal(first.outputRef.reviewVerdict,"REJECT");
  assert.equal(first.outputRef.reviewedArtifactSha256,digest);
  assert.equal(first.outputRef.reviewedMissionId,b.missionId);
  assert.equal(first.outputRef.reviewedRoleId,b.roleId);
  assert.equal(first.outputRef.reviewedExecutorId,b.executorId);
  const correction={...b,attemptId:"attempt-correction",inputVersion:"v2"};
  const corrected=await handler(correction,receipt(correction,{artifactSha256:revisedDigest})).instance.execute(input(correction));
  assert.equal(corrected.outputRef.artifactSha256,revisedDigest);
  const second={...review,attemptId:"attempt-review-2",inputVersion:"v2",
    reviewTarget:{...review.reviewTarget,artifactSha256:revisedDigest}};
  const wrongMission=handler(second,receipt(second,{review:{targetMissionId:"other-mission",targetSha256:revisedDigest,verdict:"APPROVE",rationale:"same digest, wrong mission"}}));
  await assert.rejects(wrongMission.instance.execute(input(second)),code("SPECIALIST_REVIEW_EVIDENCE_INVALID"));
  const stale=handler(second,receipt(second,{review:{targetMissionId:b.missionId,targetSha256:digest,verdict:"APPROVE",rationale:"stale"}}));
  await assert.rejects(stale.instance.execute(input(second)),code("SPECIALIST_REVIEW_EVIDENCE_INVALID"));
  const approval=await handler(second,receipt(second,{review:{targetMissionId:b.missionId,targetSha256:revisedDigest,verdict:"APPROVE",rationale:"fixture corrected"}})).instance.execute(input(second));
  assert.equal(approval.outputRef.reviewVerdict,"APPROVE");
  assert.equal(approval.outputRef.reviewedArtifactSha256,revisedDigest);
});

test("an aborted attempt never calls the executor", async () => {
  const b=fixture();
  const h=handler(b,receipt(b));
  const controller=new AbortController();
  controller.abort(new Error("lost lease"));
  await assert.rejects(h.instance.execute({...input(b),signal:controller.signal}),/lost lease/);
  assert.equal(h.calls(),0);
});


test("a recovered attempt cannot reuse the previous lease owner's receipt or claim version", async () => {
  const b = fixture();
  const recovered = {...b, leaseOwner:"recovered-worker", claimVersion:2};
  const staleBinding = handler(b,receipt(b));
  await assert.rejects(staleBinding.instance.execute(input(recovered)),code("SPECIALIST_BINDING_UNAVAILABLE"));
  assert.equal(staleBinding.calls(),0);
  for (const stale of [receipt(b),receipt(recovered,{leaseOwner:b.leaseOwner}),receipt(recovered,{claimVersion:b.claimVersion})]) {
    const h = handler(recovered,stale);
    await assert.rejects(h.instance.execute(input(recovered)),code("SPECIALIST_RECEIPT_MISMATCH"));
    assert.equal(h.checks(),0);
  }
  const h = handler(recovered,receipt(recovered));
  const result = await h.instance.execute(input(recovered));
  assert.equal(result.outputRef.claimVersion,2);
  assert.equal(result.outputRef.leaseOwner,"recovered-worker");
});

test("specialist.correct requires the exact source and independently rejected review",async()=>{
  const base=fixture();
  const target={workflowRunId:base.workflowRunId,workspaceId:base.workspaceId,channelId:base.channelId,
    source:{missionId:"original",roleId:"PENELOPE",executorId:base.executorId,
      executionId:"original-execution",artifactRef:"original-ref",artifactSha256:digest},
    rejectedReview:{missionId:"rejection",roleId:"OSCAR",executorId:"fixture-reviewer",
      executionId:"review-execution",artifactRef:"review-ref",artifactSha256:"c".repeat(64)}};
  const b={...base,correctionTarget:target};
  const correctionInput={...input(b),stepRun:{...input(b).stepRun,stepKey:"specialist.correct"}};
  const result=receipt(b,{artifactSha256:revisedDigest});
  for(const invalid of [base,{...b,correctionTarget:{...target,channelId:"foreign"}},
    {...b,correctionTarget:{...target,rejectedReview:{...target.rejectedReview,executorId:b.executorId}}}]){
    const h=handler(invalid,result);
    await assert.rejects(h.instance.execute(correctionInput),code("SPECIALIST_CORRECTION_SCOPE_INVALID"));
    assert.equal(h.calls(),0);
  }
  for(const invalid of [receipt(base,{artifactSha256:revisedDigest}),
    receipt(b,{correctionTarget:{...target,source:{...target.source,artifactSha256:"f".repeat(64)}}}),
    receipt(b,{artifactSha256:digest})]){
    const h=handler(b,invalid);
    await assert.rejects(h.instance.execute(correctionInput),code("SPECIALIST_CORRECTION_EVIDENCE_INVALID"));
    assert.equal(h.checks(),0);
  }
  const success=await handler(b,result).instance.execute(correctionInput);
  assert.deepEqual(success.outputRef.correctionTarget,target);
  assert.equal(success.outputRef.artifactSha256,revisedDigest);
});
