import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { FakeApiActorRepository, testActorId } from "./fake-api-actor.js";

const workspaceId="11111111-1111-4111-8111-111111111111";
const workflowRunId="6fa931fd-3f7d-5d94-a535-4f18153fe2be";
const stepRunId="e21a7372-000f-53b0-865a-ef96051c2ae4";
const correlationId="55555555-5555-4555-8555-555555555555";
const url=`/api/v1/workflows/${workflowRunId}/steps/${stepRunId}/video-recovery`;
const headers={authorization:`Bearer ${"operator-test-token-".padEnd(43,"x")}`,"x-correlation-id":correlationId};

class Repository {
  inputs: unknown[]=[];
  async recover(input: unknown) { this.inputs.push(input); return {schemaVersion:"render-video-recovery.v1",workspaceId,workflowRunId,stepRunId,evidenceHash:"a".repeat(64),nextAttemptNumber:3,nextReconciledReplayCount:1,approvedAt:"2026-09-08T18:00:00.000Z"} as const; }
}

test("video recovery authenticates and requeues through the governed repository",async context=>{
  const repository=new Repository();
  const options={logger:false,apiActorRepository:new FakeApiActorRepository("OPERATOR"),renderVideoRecoveryRepository:repository} as Parameters<typeof buildApp>[0] & {renderVideoRecoveryRepository:Repository};
  const app=buildApp(options); context.after(()=>app.close());
  const response=await app.inject({method:"POST",url,headers,payload:{workspaceId,expectedVersion:7,reason:"Recover exact S10BIS-019 render.video after corrected runtime deploy"}});
  assert.equal(response.statusCode,200); assert.equal(repository.inputs.length,1);
  assert.equal((repository.inputs[0] as {requestedBy:string}).requestedBy,testActorId);
  assert.equal((repository.inputs[0] as {correlationId:string}).correlationId,correlationId);
  assert.deepEqual(response.json(),{schemaVersion:"render-video-recovery.v1",workspaceId,workflowRunId,stepRunId,evidenceHash:"a".repeat(64),nextAttemptNumber:3,nextReconciledReplayCount:1,approvedAt:"2026-09-08T18:00:00.000Z",retryTriggered:true});
});
test("video recovery denies unauthenticated or viewer actors before repository access",async context=>{
  const repository=new Repository();
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("VIEWER"),renderVideoRecoveryRepository:repository});
  context.after(()=>app.close());
  const payload={workspaceId,expectedVersion:7,reason:"Recover exact S10BIS-019 render.video after corrected runtime deploy"};
  assert.equal((await app.inject({method:"POST",url,payload})).statusCode,401);
  assert.equal((await app.inject({method:"POST",url,headers,payload})).statusCode,403);
  assert.equal(repository.inputs.length,0);
});

test("video recovery rejects caller authority fields and malformed version before repository access",async context=>{
  const repository=new Repository();
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("OWNER"),renderVideoRecoveryRepository:repository});
  context.after(()=>app.close());
  const base={workspaceId,expectedVersion:7,reason:"Recover exact S10BIS-019 render.video after corrected runtime deploy"};
  for(const patch of [{requestedBy:testActorId},{correlationId},{expectedVersion:0},{expectedVersion:1.5},{reason:" "},{workspaceId:"bad"}]) {
    assert.equal((await app.inject({method:"POST",url,headers,payload:{...base,...patch}})).statusCode,422);
  }
  assert.equal(repository.inputs.length,0);
});

test("video recovery is scoped to the one S10BIS-019 acceptance WorkflowRun and StepRun",async context=>{
  const repository=new Repository();
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("OWNER"),renderVideoRecoveryRepository:repository});
  context.after(()=>app.close());
  const payload={workspaceId,expectedVersion:7,reason:"Recover exact S10BIS-019 render.video after corrected runtime deploy"};
  const foreignWorkflow=`/api/v1/workflows/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/steps/${stepRunId}/video-recovery`;
  const foreignStep=`/api/v1/workflows/${workflowRunId}/steps/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/video-recovery`;
  assert.equal((await app.inject({method:"POST",url:foreignWorkflow,headers,payload})).statusCode,422);
  assert.equal((await app.inject({method:"POST",url:foreignStep,headers,payload})).statusCode,422);
  assert.equal(repository.inputs.length,0);
});
