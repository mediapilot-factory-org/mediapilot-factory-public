import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { buildApp } from "../src/app.js";
import { EditorialBrowserAuth } from "../src/security/editorial-browser-auth.js";
import { MemoryBrowserAuthRepository,browserConfig,browserScope } from "./helpers/browser-auth.js";
import { FakeApiActorRepository,testAuthorization } from "./fake-api-actor.js";
import { createEditorialReviewDecision,editorialReviewHash,parseEditorialReviewSet,type EditorialReviewDecision } from "@mediapilot/domain";
import type { EditorialReviewRepository } from "@mediapilot/application";
const query=new URLSearchParams(browserScope).toString();
const endpoint="/api/v1/editorial-review-sets/"+browserScope.reviewSetId;
test("provider denial and malformed callbacks produce sanitized durable refusal events without issuing a session",async()=>{
 const h=fixture();try{
  const start=await h.app.inject({url:"/editorial-review/auth/github/start?"+query,headers:{"sec-fetch-site":"same-origin"}}),state=new URL(start.headers.location!).searchParams.get("state")!;
  const result=await h.app.inject({url:"/editorial-review/auth/github/callback?"+new URLSearchParams({error:"access_denied",state,error_description:"PRIVATE_PROVIDER_SENTINEL"}),headers:{cookie:String(start.headers["set-cookie"]).split(";")[0]!}});
  assert.equal(result.statusCode,403);assert.ok(!result.body.includes("PRIVATE_PROVIDER_SENTINEL"));assert.deepEqual(h.repository.events,["DENIED"]);
  assert.equal((await h.app.inject({url:"/editorial-review/auth/github/callback?unknown=PRIVATE_SENTINEL"})).statusCode,422);
  assert.deepEqual(h.repository.events,["DENIED","DENIED"]);assert.equal(h.repository.sessions.size,0);
 }finally{await h.app.close();}
});
function fixture(role:"OWNER"|"EDITOR"="OWNER"){
 const repository=new MemoryBrowserAuthRepository();let time=new Date("2026-11-05T10:00:00Z");
 const auth=new EditorialBrowserAuth({config:browserConfig,repository,now:()=>time,provider:{async identify(){return {githubUserId:"123456789",twoFactorEnabled:true};}}});
 const set=parseEditorialReviewSet({id:browserScope.reviewSetId,workspaceId:browserScope.workspaceId,channelProfileId:browserScope.channelProfileId,dossierHash:"a".repeat(64),storyboardHash:"b".repeat(64),proposals:Array.from({length:17},(_,i)=>({id:"p"+(i+1),kind:"RETOUCH",title:"Fixture "+(i+1),detail:"Fixture detail",advice:"FAVORABLE",adviceSource:"Fixture"}))});
 let history:readonly EditorialReviewDecision[]=[];let reads=0;
 const reviews:EditorialReviewRepository={async prepare(){return "EXISTING";},async read(){reads++;return {set,setHash:editorialReviewHash(set),history,head:history.at(-1)?.hash??null,count:history.length};},async decide(_scope,command,actor){const previous=history.find(d=>d.commandId===command.commandId);if(previous)return previous;const d=createEditorialReviewDecision(set,history,command,actor.actorId,"2026-11-05T10:00:00.000Z");history=[...history,d];return d;}};
 const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository(role),editorialReviewRepository:reviews,editorialBrowserAuth:auth});
 return {app,repository,set,get history(){return history;},get reads(){return reads;},expire(){time=new Date("2026-11-05T10:30:00Z");}};
}
async function signIn(h:ReturnType<typeof fixture>,issuer?:string){
 const start=await h.app.inject({url:"/editorial-review/auth/github/start?"+query,headers:{"sec-fetch-site":"same-origin"}});
 assert.equal(start.statusCode,303);const state=new URL(start.headers.location!).searchParams.get("state")!;
 const login=String(start.headers["set-cookie"]).split(";")[0]!;
 const callback=await h.app.inject({url:"/editorial-review/auth/github/callback?"+new URLSearchParams({code:"fixture-code",state,...(issuer===undefined?{}:{iss:issuer})}),headers:{cookie:login}});
 assert.equal(callback.statusCode,303);assert.equal(callback.headers.location,"/editorial-review?"+query);
 const cookies=[callback.headers["set-cookie"]].flat().map(String);const cookie=cookies.find(c=>c.startsWith("__Host-mpf-editorial-session="))!.split(";")[0]!;
 const status=await h.app.inject({url:"/editorial-review/auth/session?"+query,headers:{cookie,"sec-fetch-site":"same-origin"}});
 assert.equal(status.statusCode,200);return {cookie,csrf:status.json().csrfToken};
}
test("browser login returns to the same 17-proposal review and records exact fixture decisions under the real principal",async()=>{
 const h=fixture();try{
  const s=await signIn(h),read=await h.app.inject({url:endpoint+"?"+new URLSearchParams({workspaceId:browserScope.workspaceId,channelProfileId:browserScope.channelProfileId}),headers:{cookie:s.cookie}});
  assert.equal(read.statusCode,200);assert.equal(read.json().set.proposals.length,17);assert.equal(read.json().count,0);assert.equal(read.json().validationStatus,"PENDING_REVIEW");assert.equal(read.json().executionStarted,false);
  const command={commandId:randomUUID(),proposalId:"p1",dossierHash:h.set.dossierHash,storyboardHash:h.set.storyboardHash,expectedHead:null,decision:"CORRECT",reason:"Fixture explicit human decision"};
  const input={method:"POST" as const,url:endpoint+"/decisions",headers:{cookie:s.cookie,origin:browserConfig.origin.origin,"sec-fetch-site":"same-origin","x-csrf-token":s.csrf,"x-correlation-id":randomUUID()},payload:{workspaceId:browserScope.workspaceId,channelProfileId:browserScope.channelProfileId,command}};
  const first=await h.app.inject(input),replay=await h.app.inject(input);assert.equal(first.statusCode,201);assert.deepEqual(replay.json(),first.json());assert.equal(h.history.length,1);assert.equal(first.json().actorId,browserConfig.ownerId);
  assert.equal(first.json().dossierHash,h.set.dossierHash);assert.equal(first.json().storyboardHash,h.set.storyboardHash);
 }finally{await h.app.close();}
});
test("anonymous, expired, wrong-role and ambiguous browser/technical identities cannot read or decide",async()=>{
 const h=fixture();try{
  const target=endpoint+"?"+new URLSearchParams({workspaceId:browserScope.workspaceId,channelProfileId:browserScope.channelProfileId});
  assert.equal((await h.app.inject({url:target})).statusCode,401);assert.equal(h.reads,0);
  const s=await signIn(h);
  assert.equal((await h.app.inject({url:target,headers:{cookie:s.cookie,authorization:testAuthorization}})).statusCode,403);
  assert.equal((await h.app.inject({url:"/health/authenticated",headers:{cookie:s.cookie}})).statusCode,401);
  assert.equal((await h.app.inject({method:"POST",url:"/api/v1/editorial-review-sets",headers:{cookie:s.cookie},payload:h.set})).statusCode,401);
  assert.equal((await h.app.inject({method:"POST",url:"/api/v1/editorial-review-sets",headers:{cookie:s.cookie,authorization:testAuthorization,"x-correlation-id":randomUUID()},payload:h.set})).statusCode,403);
  h.expire();assert.equal((await h.app.inject({url:target,headers:{cookie:s.cookie}})).statusCode,401);
 }finally{await h.app.close();}
 const editor=fixture("EDITOR");try{const s=await signIn(editor);const r=await editor.app.inject({url:endpoint+"?"+new URLSearchParams({workspaceId:browserScope.workspaceId,channelProfileId:browserScope.channelProfileId}),headers:{cookie:s.cookie}});assert.equal(r.statusCode,403);assert.equal(editor.reads,0);}finally{await editor.app.close();}
});
test("CSRF, cross-origin and changed scope fail before decisions; logout revokes access",async()=>{
 const h=fixture();try{
  const s=await signIn(h),base={method:"POST" as const,url:endpoint+"/decisions",headers:{cookie:s.cookie,origin:browserConfig.origin.origin,"sec-fetch-site":"same-origin","x-csrf-token":s.csrf,"x-correlation-id":randomUUID()},payload:{workspaceId:browserScope.workspaceId,channelProfileId:browserScope.channelProfileId,command:{commandId:randomUUID(),proposalId:"p1",dossierHash:h.set.dossierHash,storyboardHash:h.set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Fixture"}}};
  for(const headers of [{...base.headers,"x-csrf-token":""},{...base.headers,origin:"https://evil.example"},{...base.headers,"sec-fetch-site":"same-site"}])assert.equal((await h.app.inject({...base,headers})).statusCode,403);
  assert.equal((await h.app.inject({...base,url:"/api/v1/editorial-review-sets/11111111-1111-4111-8111-111111111111/decisions"})).statusCode,403);assert.equal(h.history.length,0);
  const out=await h.app.inject({method:"POST",url:"/editorial-review/auth/logout",headers:base.headers,payload:{}});assert.equal(out.statusCode,200);assert.match(String(out.headers["set-cookie"]),/Max-Age=0/u);
  assert.equal((await h.app.inject({url:"/editorial-review/auth/session?"+query,headers:{cookie:s.cookie,"sec-fetch-site":"same-origin"}})).statusCode,401);
 }finally{await h.app.close();}
});
test("disabled login and hostile callback/start parameters never offer an anonymous alternative",async()=>{
 const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository(),editorialReviewRepository:{async prepare(){return "EXISTING";},async read(){return null;},async decide(){throw new Error("must not execute");}}});
 try{assert.equal((await app.inject({url:"/editorial-review/auth/session?"+query})).statusCode,503);}finally{await app.close();}
 const h=fixture();try{
  assert.equal((await h.app.inject({url:"/editorial-review/auth/github/start?"+query,headers:{"sec-fetch-site":"cross-site"}})).statusCode,403);
  assert.equal((await h.app.inject({url:"/editorial-review/auth/github/start?"+query+"&returnTo=https://evil.example",headers:{"sec-fetch-site":"same-origin"}})).statusCode,422);
  assert.equal((await h.app.inject({url:"/editorial-review/auth/github/callback?code=fixture-code&state=invalid&returnTo=https://evil.example"})).statusCode,422);
  assert.equal(h.repository.sessions.size,0);
 }finally{await h.app.close();}
});
test("unavailable session authority reports a safe unavailable result, not invalid user input",async()=>{
 const h=fixture();try{const s=await signIn(h);h.repository.findSession=async()=>{throw Error("PRIVATE_DATABASE_SENTINEL");};const result=await h.app.inject({url:"/editorial-review/auth/session?"+query,headers:{cookie:s.cookie,"sec-fetch-site":"same-origin"}});assert.equal(result.statusCode,503);assert.ok(!result.body.includes("PRIVATE_DATABASE_SENTINEL"));}finally{await h.app.close();}
});

const githubIssuer="https://github.com/login/oauth";
test("GitHub issuer callback opens the same OWNER review without recording decisions",async()=>{
 const h=fixture();try{
  const s=await signIn(h,githubIssuer);
  const result=await h.app.inject({url:endpoint+"?"+new URLSearchParams({workspaceId:browserScope.workspaceId,channelProfileId:browserScope.channelProfileId}),headers:{cookie:s.cookie}});
  assert.equal(result.statusCode,200);assert.equal(result.json().set.proposals.length,17);
  assert.equal(result.json().count,0);assert.equal(result.json().validationStatus,"PENDING_REVIEW");assert.equal(result.json().executionStarted,false);
  assert.equal([...h.repository.sessions.values()][0]?.binding.ownerId,browserConfig.ownerId);
  assert.equal(h.history.length,0);assert.deepEqual(h.repository.events,["LOGIN"]);
 }finally{await h.app.close();}
});
test("GitHub issuer on provider denial preserves a sanitized audited refusal",async()=>{
 const h=fixture();try{
  const start=await h.app.inject({url:"/editorial-review/auth/github/start?"+query,headers:{"sec-fetch-site":"same-origin"}});
  const state=new URL(start.headers.location!).searchParams.get("state")!;
  const result=await h.app.inject({url:"/editorial-review/auth/github/callback?"+new URLSearchParams({error:"access_denied",state,iss:githubIssuer,error_description:"PRIVATE_PROVIDER_SENTINEL"}),headers:{cookie:String(start.headers["set-cookie"]).split(";")[0]!}});
  assert.equal(result.statusCode,403);assert.ok(!result.body.includes("PRIVATE_PROVIDER_SENTINEL"));
  assert.equal(h.repository.sessions.size,0);assert.equal(h.history.length,0);assert.deepEqual(h.repository.events,["DENIED"]);
 }finally{await h.app.close();}
});
test("foreign malformed and duplicate issuers are rejected on success and error callbacks",async()=>{
 const issuers=[["https://evil.example/login/oauth"],[""],["http://github.com/login/oauth"],[githubIssuer+"/"],[githubIssuer,githubIssuer],[githubIssuer,"https://evil.example"]];
 for(const values of issuers)for(const denied of [false,true]){
  const h=fixture();try{
   const start=await h.app.inject({url:"/editorial-review/auth/github/start?"+query,headers:{"sec-fetch-site":"same-origin"}});
   const state=new URL(start.headers.location!).searchParams.get("state")!;
   const parameters=new URLSearchParams({state});parameters.set(denied?"error":"code",denied?"access_denied":"fixture-code");
   for(const issuer of values)parameters.append("iss",issuer);
   const result=await h.app.inject({url:"/editorial-review/auth/github/callback?"+parameters,headers:{cookie:String(start.headers["set-cookie"]).split(";")[0]!}});
   assert.equal(result.statusCode,422);assert.equal(result.json().error.code,"EDITORIAL_BROWSER_AUTH_INVALID");
   assert.equal(h.repository.sessions.size,0);assert.equal(h.repository.attempts.size,1);assert.deepEqual(h.repository.events,["DENIED"]);
  }finally{await h.app.close();}
 }
});
test("a valid GitHub issuer does not admit other unknown callback parameters",async()=>{
 for(const denied of [false,true]){
  const h=fixture();try{
   const start=await h.app.inject({url:"/editorial-review/auth/github/start?"+query,headers:{"sec-fetch-site":"same-origin"}});
   const state=new URL(start.headers.location!).searchParams.get("state")!;
   const parameters=new URLSearchParams({state});parameters.set(denied?"error":"code",denied?"access_denied":"fixture-code");
   parameters.set("iss",githubIssuer);parameters.set("returnTo","https://evil.example");
   const result=await h.app.inject({url:"/editorial-review/auth/github/callback?"+parameters,headers:{cookie:String(start.headers["set-cookie"]).split(";")[0]!}});
   assert.equal(result.statusCode,422);assert.equal(h.repository.sessions.size,0);assert.deepEqual(h.repository.events,["DENIED"]);
  }finally{await h.app.close();}
 }
});
test("a valid GitHub issuer never replaces state verification",async()=>{
 const h=fixture();try{
  const start=await h.app.inject({url:"/editorial-review/auth/github/start?"+query,headers:{"sec-fetch-site":"same-origin"}});
  const result=await h.app.inject({url:"/editorial-review/auth/github/callback?"+new URLSearchParams({code:"fixture-code",state:"A".repeat(43),iss:githubIssuer}),headers:{cookie:String(start.headers["set-cookie"]).split(";")[0]!}});
  assert.equal(result.statusCode,403);assert.equal(h.repository.sessions.size,0);assert.deepEqual(h.repository.events,["DENIED"]);
 }finally{await h.app.close();}
});
