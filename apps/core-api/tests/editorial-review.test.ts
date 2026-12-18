import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { FakeApiActorRepository, testAuthorization, testActorId } from "./fake-api-actor.js";
import { createEditorialReviewDecision, editorialReviewHash, parseEditorialReviewSet } from "@mediapilot/domain";
import type { EditorialReviewRepository } from "@mediapilot/application";
const id="22222222-2222-4222-8222-222222222222",channelProfileId="44444444-4444-4444-8444-444444444444";
const set=parseEditorialReviewSet({id,workspaceId:id,channelProfileId,dossierHash:"a".repeat(64),storyboardHash:"b".repeat(64),proposals:[{id:"p1",kind:"RETOUCH",title:"<img src=x onerror=alert(1)>",detail:"Readable detail",advice:"FAVORABLE",adviceSource:"Prepared evidence"}]});
const scope={workspaceId:id,channelProfileId},query=new URLSearchParams(scope),headers={authorization:testAuthorization,"x-correlation-id":id};
function fixture(role:"OWNER"|"EDITOR"="OWNER",foreignChannel=false){
 let calls=0;
 const actors=new FakeApiActorRepository(role);if(foreignChannel) actors.findChannelRole=async()=>null as never;
 const repository:EditorialReviewRepository={async prepare(){calls++;return "CREATED";},async read(){calls++;return {set,setHash:editorialReviewHash(set),history:[],head:null,count:0};},async decide(_scope,command,actor){calls++;return createEditorialReviewDecision(set,[],command,actor.actorId,"2026-11-04T12:00:00.000Z");}};
 const app=buildApp({logger:false,apiActorRepository:actors,editorialReviewRepository:repository});return {app,calls:()=>calls};
}
test("dedicated review routes require OWNER in both workspace and channel before repository access",async()=>{
 for(const [role,foreign,status] of [["EDITOR",false,403],["OWNER",true,403],["OWNER",false,200]] as const){
 const {app,calls}=fixture(role,foreign);
 const unauthorized=await app.inject({method:"GET",url:`/api/v1/editorial-review-sets/${id}?${query}`});assert.equal(unauthorized.statusCode,401);
 const response=await app.inject({method:"GET",url:`/api/v1/editorial-review-sets/${id}?${query}`,headers});assert.equal(response.statusCode,status);assert.equal(calls(),status===200?1:0);
 if(status===200){assert.equal(response.json().validationStatus,"PENDING_REVIEW");assert.equal(response.json().history.length,0);assert.equal(response.headers["cache-control"],"no-store");}
 await app.close();
 }
});
test("preparation approves nothing and decisions use authenticated actor with strict command fields",async()=>{
 const {app}=fixture();const prepared=await app.inject({method:"POST",url:"/api/v1/editorial-review-sets",headers,payload:set});assert.equal(prepared.statusCode,201);assert.equal(prepared.json().executionStarted,false);
 const command={commandId:id,proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Explicit individual decision"};
 const accepted=await app.inject({method:"POST",url:`/api/v1/editorial-review-sets/${id}/decisions`,headers,payload:{...scope,command}});assert.equal(accepted.statusCode,201);assert.equal(accepted.json().actorId,testActorId);
 for(const bad of [{...command,actorId:id},{...command,decision:"PASS"},{...command,reason:""}]){const response=await app.inject({method:"POST",url:`/api/v1/editorial-review-sets/${id}/decisions`,headers,payload:{...scope,command:bad}});assert.equal(response.statusCode,422);}
 await app.close();
});
test("review page is no-store with restrictive CSP and no injected user content",async()=>{
 const {app}=fixture();const response=await app.inject({method:"GET",url:`/editorial-review?${query}&reviewSetId=${id}`});assert.equal(response.statusCode,200);assert.equal(response.headers["cache-control"],"no-store");assert.match(String(response.headers["content-security-policy"]),/default-src 'none'/);assert.doesNotMatch(response.body,/<img src=x/);assert.doesNotMatch(response.body,/type="password"|Credential OWNER/);assert.match(response.body,/Se connecter avec GitHub/);await app.close();
});
