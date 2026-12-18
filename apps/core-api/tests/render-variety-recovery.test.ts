import assert from "node:assert/strict";
import test from "node:test";
import { DomainError } from "@mediapilot/domain";
import type { AuthorizeRenderVarietyRecoveryInput, RenderVarietyRecoveryEvidenceV1 } from "@mediapilot/application";
import { buildApp } from "../src/app.js";
import { FakeApiActorRepository,testActorId } from "./fake-api-actor.js";
const workspaceId="11111111-1111-4111-8111-111111111111",workflowRunId="22222222-2222-4222-8222-222222222222";
const stepRunId="33333333-3333-4333-8333-333333333333",correlationId="55555555-5555-4555-8555-555555555555";
const url=`/api/v1/workflows/${workflowRunId}/steps/${stepRunId}/variety-recovery`;
const headers={authorization:`Bearer ${"operator-test-token-".padEnd(43,"x")}`,"x-correlation-id":correlationId};
const payload={workspaceId,expectedVersion:4,sourceSnapshotHash:"a".repeat(64),reason:"Approved current-run recovery"};
class Repository {
  inputs:AuthorizeRenderVarietyRecoveryInput[]=[];
  async authorize(input:AuthorizeRenderVarietyRecoveryInput):Promise<Readonly<RenderVarietyRecoveryEvidenceV1>> {
    this.inputs.push(input);
    throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","Retained approval differs.");
  }
}
test("Variety endpoint authenticates and binds actor/correlation before durable conflict response",async context=>{
  const repository=new Repository();
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("OPERATOR"),renderVarietyRecoveryRepository:repository});
  context.after(()=>app.close());
  const response=await app.inject({method:"POST",url,headers,payload});
  assert.equal(response.statusCode,409);
  assert.equal(repository.inputs.length,1);
  assert.equal(repository.inputs[0]?.requestedBy,testActorId);
  assert.equal(repository.inputs[0]?.correlationId,correlationId);
  assert.equal(repository.inputs[0]?.stepRunId,stepRunId);
  assert.equal(repository.inputs[0]?.sourceSnapshotHash,payload.sourceSnapshotHash);
});
test("Variety endpoint denies missing token and viewer before repository access",async context=>{
  const repository=new Repository();
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("VIEWER"),renderVarietyRecoveryRepository:repository});
  context.after(()=>app.close());
  assert.equal((await app.inject({method:"POST",url,payload})).statusCode,401);
  assert.equal((await app.inject({method:"POST",url,headers,payload})).statusCode,403);
  assert.equal(repository.inputs.length,0);
});
test("Variety endpoint rejects caller scenes, policy, actor and malformed identity/version",async context=>{
  const repository=new Repository();
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("OWNER"),renderVarietyRecoveryRepository:repository});
  context.after(()=>app.close());
  for(const patch of [{scenes:[]},{policy:{}},{requestedBy:testActorId},{sourceSnapshotHash:"bad"},{expectedVersion:0},
    {expectedVersion:1.1},{reason:" "},{workspaceId:"not-a-uuid"},
    {sourceSnapshotHash:["a".repeat(64)]},{sourceSnapshotHash:null},{sourceSnapshotHash:{}}]) {
    assert.equal((await app.inject({method:"POST",url,headers,payload:{...payload,...patch}})).statusCode,422);
  }
  assert.equal(repository.inputs.length,0);
});

test("Variety HTTP success exposes only recovery metadata and remains non-enqueuing on identical replay",async context=>{
  class SuccessfulRepository extends Repository {
    override async authorize(input:AuthorizeRenderVarietyRecoveryInput):Promise<Readonly<RenderVarietyRecoveryEvidenceV1>> {
      this.inputs.push(input);
      if(input.reason!==payload.reason) throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","Conflicting request.");
      // HTTP-boundary fixture: the real evidence constructor, immutable storage and
      // idempotence are tested separately on PostgreSQL. Internal reports are not exposed.
      return Object.freeze({schemaVersion:"render-variety-recovery.v1",workspaceId,workflowRunId,
        buildStepRunId:stepRunId,sourceSnapshotHash:payload.sourceSnapshotHash,evidenceHash:"b".repeat(64),
        downgradedSceneIds:["scene-v1-000018"],expectedFreezeHash:"c".repeat(64),nextAttemptNumber:2,
        approvedAt:"2026-09-07T12:00:00.000Z"}) as unknown as Readonly<RenderVarietyRecoveryEvidenceV1>;
    }
  }
  const repository=new SuccessfulRepository();
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("OWNER"),renderVarietyRecoveryRepository:repository});
  context.after(()=>app.close());
  const first=await app.inject({method:"POST",url,headers,payload});
  const second=await app.inject({method:"POST",url,headers,payload});
  assert.equal(first.statusCode,200);assert.equal(second.statusCode,200);
  const expected={schemaVersion:"render-variety-recovery.v1",workspaceId,workflowRunId,stepRunId,
    sourceSnapshotHash:payload.sourceSnapshotHash,evidenceHash:"b".repeat(64),downgradedSceneIds:["scene-v1-000018"],
    expectedFreezeHash:"c".repeat(64),nextAttemptNumber:2,approvedAt:"2026-09-07T12:00:00.000Z",retryTriggered:false};
  assert.deepEqual(first.json(),expected);assert.deepEqual(second.json(),expected);
  assert.equal(repository.inputs.length,2);
  assert.equal((await app.inject({method:"POST",url,headers,payload:{...payload,reason:"Contradictory reason"}})).statusCode,409);
});

test("same Core variety endpoint prepares a review without granting recovery, and only OWNER may do so",async()=>{
 let prepared=0;
 const reviewSetId="60000000-0000-4000-8000-000000000001";
 const repository={async authorize(){assert.fail("preparation must not authorize recovery");},async prepareReview(input:any){prepared++;assert.equal(input.reviewSetId,reviewSetId);return {status:"CREATED" as const,set:{id:reviewSetId,workspaceId,channelProfileId:"60000000-0000-4000-8000-000000000002"} as any};}};
 const body={...payload,prepareReview:{reviewSetId,dossierHash:"1".repeat(64),storyboardHash:"2".repeat(64)}};
 for(const role of ["OPERATOR","OWNER"] as const){
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository(role),renderVarietyRecoveryRepository:repository});
  try {const r=await app.inject({method:"POST",url,headers,payload:body});assert.equal(r.statusCode,role==="OWNER"?201:403);if(role==="OWNER"){assert.equal(r.json().validationStatus,"PENDING_REVIEW");assert.equal(r.json().executionStarted,false);assert.equal(r.json().retryTriggered,false);assert.match(r.json().reviewUrl,/editorial-review/);}}
  finally{await app.close();}
 }
 assert.equal(prepared,1);
});
