import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { scientificPilotFinalMuxContinuationAuthorityV1 as a, type ApiActorRepository, type ScientificPilotFinalMuxContinuationRepository, type WorkspaceRole } from "@mediapilot/application";
const actorId="77000000-0000-4000-8000-000000000001",correlationId="77000000-0000-4000-8000-000000000002";
const token="fixture-"+ "x".repeat(40),headers={authorization:"Bearer "+token,"x-correlation-id":correlationId};
const url=`/api/v1/workflows/${a.workflowRunId}/steps/${a.stepRunId}/scientific-final-mux-continuation`;
const body={workspaceId:a.workspaceId,expectedVersion:7,reason:"Explicit one-use scientific pilot continuation.",
  sourceRevision:a.requiredFixRevision,deploymentRevision:"c".repeat(40)};
function setup(role:WorkspaceRole|null="OWNER",fail=false){
  const admitted:Parameters<ScientificPilotFinalMuxContinuationRepository["admit"]>[0][]=[];
  const actors:ApiActorRepository={async authenticateTokenHash(){return {credentialId:correlationId,userId:actorId};},
    async findWorkspaceRole(){return role;},async findChannelRole(){return role;}};
  const repository:ScientificPilotFinalMuxContinuationRepository={async admit(input){admitted.push(input);if(fail)throw new Error("sensitive-provider-response");
    return {schemaVersion:"scientific-pilot-final-mux-continuation.v1",workspaceId:a.workspaceId,workflowRunId:a.workflowRunId,
      stepRunId:a.stepRunId,receiptId:a.receiptId,evidenceHash:"a".repeat(64),jobId:"fixture-job",nextAttemptNumber:3,maxUses:1,approvedAt:input.now.toISOString()};}};
  return {repository,admitted,app:buildApp({logger:false,apiActorRepository:actors,scientificPilotFinalMuxContinuationRepository:repository})};
}
test("only authenticated OWNER can request the exact third attempt; actor comes from authentication",async()=>{
  const {app,admitted}=setup();
  try {
    assert.equal((await app.inject({method:"POST",url,payload:body})).statusCode,401);
    const response=await app.inject({method:"POST",url,headers,payload:body});
    assert.equal(response.statusCode,201);assert.equal(response.headers["cache-control"],"no-store");
    assert.equal(response.json().nextAttemptNumber,3);assert.equal(response.json().maxUses,1);
    assert.equal(admitted.length,1);assert.equal(admitted[0]?.requestedBy,actorId);assert.equal(admitted[0]?.correlationId,correlationId);
    assert.equal(admitted[0]?.sourceRevision,a.requiredFixRevision);
  }finally{await app.close();}
  for(const role of ["OPERATOR","EDITOR","REVIEWER","VIEWER",null] as const){
    const f=setup(role);try{assert.equal((await f.app.inject({method:"POST",url,headers,payload:body})).statusCode,403);
      assert.equal(f.admitted.length,0);}finally{await f.app.close();}
  }
});
test("foreign scope, version, actor injection and absent correlation are rejected before persistence",async()=>{
  const {app,admitted}=setup();try{
    for(const changed of [{expectedVersion:8},{workspaceId:actorId},{requestedBy:actorId},
      {sourceRevision:"0".repeat(40)},{deploymentRevision:"HEAD"},{reason:""}]){
      assert.equal((await app.inject({method:"POST",url,headers,payload:{...body,...changed}})).statusCode,422);
    }
    assert.equal((await app.inject({method:"POST",url:url.replace(a.stepRunId,actorId),headers,payload:body})).statusCode,422);
    assert.equal((await app.inject({method:"POST",url,headers:{authorization:headers.authorization},payload:body})).statusCode,422);
    assert.equal(admitted.length,0);
  }finally{await app.close();}
});
test("unexpected continuation errors are redacted and business routes require authentication configuration",async()=>{
  const {app,repository}=setup("OWNER",true);try{
    const response=await app.inject({method:"POST",url,headers,payload:body});
    assert.equal(response.statusCode,503);assert.equal(response.body.includes("sensitive-provider-response"),false);
  }finally{await app.close();}
  assert.throws(()=>buildApp({logger:false,scientificPilotFinalMuxContinuationRepository:repository}),/ApiActorRepository/);
});
