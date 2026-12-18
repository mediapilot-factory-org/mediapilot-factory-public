import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { type ApiActorRepository, type S11PrivateUploadAdmissionRepository, type WorkspaceRole } from "@mediapilot/application";

const id=(n:number)=>"77000000-0000-4000-8000-"+String(n).padStart(12,"0");
const target={workspaceId:id(1),channelProfileId:id(2),storyId:id(3),productionRunId:id(4),workflowRunId:id(5),stepRunId:id(6),
  platformConnectionId:id(7),artifactId:id(8),externalChannelId:"UC"+"a".repeat(22),artifactSha256:"a".repeat(64),privacyStatus:"private" as const};
const token="fixture-"+"x".repeat(40);
const actorId=id(9),correlationId=id(10);
function setup(role:WorkspaceRole|null="OWNER",fail=false) {
  const attested:unknown[]=[];
  const admitted:Parameters<S11PrivateUploadAdmissionRepository["admit"]>[0][]=[];
  const actors:ApiActorRepository={
    async authenticateTokenHash(){return {credentialId:id(11),userId:actorId};},
    async findWorkspaceRole(){return role;},
    async findChannelRole(input){return input.workspaceId===target.workspaceId&&input.channelProfileId===target.channelProfileId?role:null;},
  };
  const repository:S11PrivateUploadAdmissionRepository={
    async admit(input) { admitted.push(input); if(fail) throw new Error("provider-response-must-stay-private");
      const receipt={authorizedBy:input.actorId,authorizedAt:input.occurredAt.toISOString(),correlationId:input.correlationId,jobId:"fixture-job",authorizationHash:"b".repeat(64)};
      return "metadataApprovalId" in input
        ? {...input,schemaVersion:"s11-upload-authorization.v2" as const,...receipt}
        : {...target,schemaVersion:"s11-private-upload-authorization.v1" as const,...receipt}; },
    async authorizeExecution(){throw new Error("HTTP admission cannot execute an upload.");},
  };
  return {app:buildApp({logger:false,apiActorRepository:actors,s11PrivateUploadAdmissionRepository:repository,
    youtubeStudioDisclosureRepository:{async attestStudioDisclosure(input) {
      attested.push(input);
      return {receiptId:id(12),attestedAt:"2026-01-01T00:00:00.000Z"};
    }},
  }),admitted,attested};
}
const headers={authorization:"Bearer "+token,"x-correlation-id":correlationId};
test("a distinct authenticated OWNER command binds the exact private target and actor",async()=>{
  const {app,admitted}=setup();
  try {
    const response=await app.inject({method:"POST",url:"/api/v1/youtube/private-upload-admissions",headers,payload:target});
    assert.equal(response.statusCode,201);assert.equal(response.headers["cache-control"],"no-store");
    assert.equal(response.json().privacyStatus,"private");assert.equal(admitted.length,1);
    assert.deepEqual({...admitted[0],actorId:undefined,correlationId:undefined,occurredAt:undefined},
      {...target,actorId:undefined,correlationId:undefined,occurredAt:undefined});
    assert.equal(admitted[0]?.actorId,actorId);assert.equal(admitted[0]?.correlationId,correlationId);
    assert.ok(admitted[0]?.occurredAt instanceof Date);
  } finally {await app.close();}
});
test("missing authentication or non-OWNER membership never reaches admission",async()=>{
  for(const role of ["VIEWER","OPERATOR","REVIEWER","EDITOR",null] as const) {
    const {app,admitted}=setup(role);
    try {
      const unauth=await app.inject({method:"POST",url:"/api/v1/youtube/private-upload-admissions",payload:target});
      assert.equal(unauth.statusCode,401);
      const forbidden=await app.inject({method:"POST",url:"/api/v1/youtube/private-upload-admissions",headers,payload:target});
      assert.equal(forbidden.statusCode,403);assert.equal(admitted.length,0);
    } finally {await app.close();}
  }
});
test("PUBLIC, UNLISTED, actor injection, missing scope and missing correlation fail before persistence",async()=>{
  const {app,admitted}=setup();
  try {
    for(const payload of [{...target,privacyStatus:"public"},{...target,privacyStatus:"unlisted"},
      {...target,actorId:id(99)},{...target,workspaceId:""},{...target,artifactSha256:""}]) {
      const result=await app.inject({method:"POST",url:"/api/v1/youtube/private-upload-admissions",headers,payload});
      assert.equal(result.statusCode,422);
    }
    const missingCorrelation=await app.inject({method:"POST",url:"/api/v1/youtube/private-upload-admissions",
      headers:{authorization:headers.authorization},payload:target});
    assert.equal(missingCorrelation.statusCode,422);
    assert.equal(missingCorrelation.json().error.code,"API_CORRELATION_ID_REQUIRED");assert.equal(admitted.length,0);
  } finally {await app.close();}
});
test("admission failures never expose provider bodies or credentials",async()=>{
  const {app}=setup("OWNER",true);
  try {const response=await app.inject({method:"POST",url:"/api/v1/youtube/private-upload-admissions",headers,payload:target});
    assert.equal(response.statusCode,503);assert.equal(response.body.includes("provider-response"),false);
  } finally {await app.close();}
});

test("G05 v2 transmits all three explicit authorized choices without changing private v1",async()=>{
  const {app,admitted}=setup();
  try{
    for(const privacyStatus of ["private","unlisted","public"] as const){
      const payload={...target,privacyStatus,metadataApprovalId:id(20),metadataApprovalHash:"c".repeat(64),
        operationConsent:"UPLOAD_EXACT_APPROVED_VIDEO",nonPrivateAuthorization:privacyStatus!=="private"};
      const response=await app.inject({method:"POST",url:"/api/v2/youtube/upload-admissions",headers,payload});
      assert.equal(response.statusCode,201);assert.equal(response.json().privacyStatus,privacyStatus);
      assert.equal(admitted.at(-1)?.privacyStatus,privacyStatus);
      assert.equal(admitted.at(-1)?.actorId,actorId);
    }
  }finally{await app.close();}
});
test("G05 v2 refuses absent or contradictory consent and approval before persistence",async()=>{
  const {app,admitted}=setup();
  const valid={...target,metadataApprovalId:id(20),metadataApprovalHash:"c".repeat(64),
    operationConsent:"UPLOAD_EXACT_APPROVED_VIDEO",nonPrivateAuthorization:false};
  try{
    for(const payload of [
      {...valid,privacyStatus:"public"},{...valid,privacyStatus:"unlisted"},
      {...valid,privacyStatus:undefined},{...valid,operationConsent:undefined},
      {...valid,metadataApprovalId:undefined},{...valid,metadataApprovalHash:"bad"},
      {...valid,actorId:id(99)},{...valid,nonPrivateAuthorization:true},
    ]){
      const response=await app.inject({method:"POST",url:"/api/v2/youtube/upload-admissions",headers,payload});
      assert.equal(response.statusCode,422);
    }
    assert.equal(admitted.length,0);
  }finally{await app.close();}
});

test("only the authenticated channel OWNER can attest the exact Studio declaration",async()=>{
  const url="/api/v1/youtube/studio-disclosure-attestations";
  const payload={workspaceId:target.workspaceId,channelProfileId:target.channelProfileId,productionRunId:target.productionRunId,
    platformConnectionId:target.platformConnectionId,videoId:"abc123_DEF-",containsSyntheticMedia:true};
  for(const role of ["OWNER","EDITOR"] as const) {
    const {app,admitted,attested}=setup(role);
    try {
      assert.equal((await app.inject({method:"POST",url,payload})).statusCode,401);
      assert.equal((await app.inject({method:"POST",url,headers,payload:{...payload,attestedAt:"2026-01-01",actorId}})).statusCode,422);
      const reply=await app.inject({method:"POST",url,headers,payload});
      assert.equal(reply.statusCode,role==="OWNER"?201:403);
      if(role==="OWNER") assert.deepEqual(reply.json(),{source:"YOUTUBE_STUDIO",receiptId:id(12),attestedAt:"2026-01-01T00:00:00.000Z"});
      assert.deepEqual(attested,role==="OWNER"?[{...payload,actorId,correlationId}]:[]);
      assert.deepEqual(admitted,[]);
    } finally {await app.close();}
  }
});
