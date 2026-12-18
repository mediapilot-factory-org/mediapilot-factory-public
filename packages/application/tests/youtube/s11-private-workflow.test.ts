import assert from "node:assert/strict";
import test from "node:test";
import { S11PrivateUploadStepHandler, StepExecutionError, type ClaimedStepRun, type S11PrivateUploadAdmissionRepository } from "../../src/index.js";

const claim:ClaimedStepRun={id:"upload-step",workflowRunId:"new-s11",stepKey:"platform.upload",status:"RUNNING",attemptCount:1,maxAttempts:1,
  manualRetryCount:0,manualRetry:false,leaseOwner:"worker",leaseExpiresAt:new Date(Date.now()+60000),inputRef:null,version:1,jobAttemptId:"attempt"};
test("the S11 handler requires durable authorization and propagates uncertain results without success",async()=>{
  let providerCalls=0;
  const repository:S11PrivateUploadAdmissionRepository={
    async admit(){throw new Error("unused");},
    async authorizeExecution(){throw new StepExecutionError({code:"S11_UPLOAD_ADMISSION_INVALID",classification:"PERMANENT",message:"No human GO."});},
  };
  const upload={async execute(){providerCalls++;return {status:"COMPLETED" as const,videoId:"abc123_DEF-0"};}};
  await assert.rejects(new S11PrivateUploadStepHandler(repository,upload).execute({stepRun:claim,signal:new AbortController().signal}),
    {code:"S11_UPLOAD_ADMISSION_INVALID"});
  assert.equal(providerCalls,0);
  for(const changed of [{...claim,stepKey:"platform.publish"},{...claim,attemptCount:2},{...claim,maxAttempts:2}])
    await assert.rejects(new S11PrivateUploadStepHandler(repository,upload).execute({stepRun:changed,signal:new AbortController().signal}),
      {code:"S11_UPLOAD_ADMISSION_INVALID"});
  assert.equal(providerCalls,0);
});
