import assert from "node:assert/strict";
import test from "node:test";
import * as application from "../../src/index.js";

const scope={
  workspaceId:"ac6d24a5-31d7-5a66-825c-6e9e8524b2a2",
  channelProfileId:"cc7deab2-22d3-5dc8-acab-33809a79dfd0",
  productionRunId:"3d891c59-797f-560c-917d-8a81f542a9a2",
  workflowRunId:"308d10af-e388-5632-b56d-1a443e3fcfaa",
  stepRunId:"05e425dc-b1c6-50b5-b098-5a3d97c171ee",
  scriptVersionId:"1fe85820-15a2-5f35-817b-de1b9d1f0396",
  scriptHash:"277a552f414deb497ad1cd4eec55c3d7ed616ebbb0f0fbc13afa7f2ee28005ef",
  requiredFixRevision:"74f95bc5deb85efed8a2b2e347e3a93a066ae77b",
};
test("scientific final mux continuation admits only the exact one-use pilot contract",()=>{
  const exports=application as unknown as Record<string,unknown>;
  const authority=exports["scientificPilotFinalMuxContinuationAuthorityV1"] as typeof scope & {expectedVersion:number;maxUses:number};
  const validate=exports["assertScientificPilotFinalMuxContinuationRequestV1"] as (value:Record<string,unknown>)=>void;
  assert.ok(authority,"The separately scoped scientific pilot continuation must exist.");
  for(const key of Object.keys(scope) as (keyof typeof scope)[])assert.equal(authority[key],scope[key]);
  assert.equal(authority.expectedVersion,7);assert.equal(authority.maxUses,1);
  const input={workspaceId:scope.workspaceId,workflowRunId:scope.workflowRunId,stepRunId:scope.stepRunId,
    expectedVersion:7,requestedBy:"77000000-0000-4000-8000-000000000001",
    correlationId:"77000000-0000-4000-8000-000000000002",reason:"One explicit continuation after the qualified final mux fix.",
    sourceRevision:scope.requiredFixRevision,deploymentRevision:"c".repeat(40),now:new Date("2026-10-17T00:00:00.000Z")};
  assert.doesNotThrow(()=>validate(input));
  for(const changed of [{workspaceId:"77000000-0000-4000-8000-000000000099"},
    {workflowRunId:"77000000-0000-4000-8000-000000000099"},{stepRunId:"77000000-0000-4000-8000-000000000099"},
    {expectedVersion:8},{expectedVersion:0},{sourceRevision:"0".repeat(40)},{deploymentRevision:"HEAD"},
    {requestedBy:""},{correlationId:""},{reason:" "},{reason:"x".repeat(1025)},{now:new Date(NaN)}]){
    assert.throws(()=>validate({...input,...changed}),{code:"RENDER_VIDEO_CONTINUATION_INVALID"});
  }
});
