import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import {
  academyPilotWorkflowV1,
  type SpecialistStepBinding,
  type StepHandlerInput,
} from "@mediapilot/application";
import {
  createCandidateAcademyPilotStepRegistry,
  createCodexCloudAcademyPilotStepRegistry,
  type CandidateAcademyPilotRuntimeInput,
} from "../src/handlers/academy-pilot-handler-composition.js";
import { requiredPreS11ProductionStepJobs } from "../src/bullmq/pre-s11-production-step-handler-registry.js";
import { UnsupportedStepJobHandlerError } from "../src/bullmq/bullmq-pre-s11-step-worker.js";
import { loadAcademyRuntimeConfig } from "../src/config.js";

const production = requiredPreS11ProductionStepJobs.map(step => ({
  ...step, handler: {async execute(){throw new Error("not executed in route fixture");}},
}));

function fixture(){
  const id=randomUUID();
  const binding:SpecialistStepBinding={
    missionId:id,stepRunId:id,workflowRunId:randomUUID(),attemptId:randomUUID(),
    workspaceId:randomUUID(),channelId:randomUUID(),claimVersion:1,leaseOwner:"fixture-worker",
    roleId:"PENELOPE",mandateVersion:"mp-agent-mandates-v1",inputVersion:"pilot-m0-v1",
    executorId:"fixture-writer",
  };
  const queries:{sql:string;params:unknown[]}[]=[];
  let authorityCalls=0,executorCalls=0;
  const input:CandidateAcademyPilotRuntimeInput={
    // Synthetic query spy: legacy production would succeed, while M0
    // returns no authorized claim. This is not a real database or provider.
    pool:{async query(sql:string,params:unknown[]){
      queries.push({sql,params});
      return {rowCount:sql.includes("workflow.workflow_scope='PRODUCTION'")?1:0};
    }} as unknown as CandidateAcademyPilotRuntimeInput["pool"],
    authority:{async resolve(){authorityCalls++;return binding;},async verify(){return false;}},
    executor:{async execute(){executorCalls++;throw new Error("unexpected executor invocation");}},
  };
  function handlerInput(stepKey:string):StepHandlerInput {
    return {signal:new AbortController().signal,stepRun:{
      id:binding.stepRunId,workflowRunId:binding.workflowRunId,stepKey,status:"RUNNING",
      attemptCount:1,maxAttempts:1,manualRetryCount:0,manualRetry:false,
      leaseOwner:binding.leaseOwner,leaseExpiresAt:new Date(Date.now()+60_000),
      inputRef:null,version:binding.claimVersion,jobAttemptId:binding.attemptId,
    }};
  }
  return {input,queries,handlerInput,authorityCalls:()=>authorityCalls,executorCalls:()=>executorCalls};
}

test("candidate M0 routes exactly four versioned steps through the existing registry; production is unchanged",()=>{
  const f=fixture();
  const registry=createCandidateAcademyPilotStepRegistry(production,f.input);
  for(const entry of production) assert.equal(registry.resolve(entry.jobType,entry.stepKey),entry.handler);
  for(const s of academyPilotWorkflowV1.graph.steps) {
    assert.equal(typeof registry.resolve(s.key,s.key).execute,"function");
  }
  assert.throws(()=>registry.resolve("specialist.execute","specialist.review"),UnsupportedStepJobHandlerError);
  assert.throws(()=>registry.resolve("specialist.unknown","specialist.unknown"),UnsupportedStepJobHandlerError);
  assert.equal(f.authorityCalls(),0);
  assert.equal(f.executorCalls(),0);
  assert.equal(f.queries.length,0);
  assert.throws(()=>createCandidateAcademyPilotStepRegistry(production.slice(1),f.input));
  assert.throws(()=>createCandidateAcademyPilotStepRegistry([...production,{...production[0]!,jobType:"specialist.execute",stepKey:"specialist.execute"}],f.input));
});

test("M0 route rejects a mismatched step key before authority and never falls back to a production claim",async()=>{
  const f=fixture();
  const registry=createCandidateAcademyPilotStepRegistry(production,f.input);
  const execute=registry.resolve("specialist.execute","specialist.execute");
  await assert.rejects(execute.execute(f.handlerInput("specialist.correct")),(err:unknown)=>
    typeof err==="object" && err!==null && "code" in err && err.code==="SPECIALIST_BINDING_UNAVAILABLE");
  assert.equal(f.authorityCalls(),0);
  assert.equal(f.queries.length,0);
  await assert.rejects(execute.execute(f.handlerInput("specialist.execute")),(err:unknown)=>
    typeof err==="object" && err!==null && "code" in err && err.code==="SPECIALIST_BINDING_UNAVAILABLE");
  assert.equal(f.authorityCalls(),1);
  assert.equal(f.queries.length,1);
  assert.match(f.queries[0]!.sql,/workflow\.workflow_scope='SPECIALIST_MISSION'/);
  assert.equal(f.queries[0]!.params[12],"specialist.execute");
  assert.equal(f.executorCalls(),0);
});

test("permanent runtime is opt-in and requires two separately trusted public keys",()=>{
  const key=()=>generateKeyPairSync("ed25519").publicKey.export({format:"pem",type:"spki"}).toString();
  const cloud=key(),vps=key(),sha="a".repeat(40);
  assert.equal(loadAcademyRuntimeConfig({}),undefined);
  assert.equal(loadAcademyRuntimeConfig({MEDIAPILOT_ACADEMY_RUNTIME_ENABLED:"false"}),undefined);
  const env={MEDIAPILOT_ACADEMY_RUNTIME_ENABLED:"true",MEDIAPILOT_ACADEMY_CODEX_CLOUD_PUBLIC_KEY:cloud,
    MEDIAPILOT_ACADEMY_CODEX_VPS_PUBLIC_KEY:vps,MEDIAPILOT_ACADEMY_REPOSITORY_SHA:sha};
  assert.deepEqual(loadAcademyRuntimeConfig(env),{publicKey:cloud,vpsPublicKey:vps,repositorySha:sha});
  assert.throws(()=>loadAcademyRuntimeConfig({MEDIAPILOT_ACADEMY_RUNTIME_ENABLED:"true"}),/TRUST_CONFIGURATION_INVALID/);
  assert.throws(()=>loadAcademyRuntimeConfig({...env,MEDIAPILOT_ACADEMY_CODEX_VPS_PUBLIC_KEY:cloud}),/TRUST_CONFIGURATION_INVALID/);
  assert.throws(()=>loadAcademyRuntimeConfig({...env,MEDIAPILOT_ACADEMY_REPOSITORY_SHA:"main"}),/TRUST_CONFIGURATION_INVALID/);
  const privateUpload={jobType:"platform.upload",stepKey:"platform.upload",handler:production[0]!.handler};
  const pool={...fixture().input.pool,async connect(){throw new Error("composition must not acquire a connection");}};
  const runtime=createCodexCloudAcademyPilotStepRegistry(production,{pool,publicKey:cloud,vpsPublicKey:vps,repositorySha:sha,privateUpload});
  assert.equal(runtime.registry.resolve("platform.upload","platform.upload"),privateUpload.handler);
  assert.ok(runtime.transactionAuthority&&runtime.vpsExamAuthority);
  assert.throws(()=>createCodexCloudAcademyPilotStepRegistry(production,{pool,publicKey:cloud,vpsPublicKey:vps,repositorySha:sha,
    privateUpload:{...privateUpload,stepKey:"wrong"}}),/PRIVATE_UPLOAD_REGISTRATION_INVALID/);
});
