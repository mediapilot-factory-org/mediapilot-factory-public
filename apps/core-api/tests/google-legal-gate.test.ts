import assert from "node:assert/strict";
import test from "node:test";
import { legalTextHash, parseApprovedGoogleLegalNotice, type GoogleLegalGate, type GoogleLegalAcceptance, type GoogleLegalScope } from "@mediapilot/application";
import { buildApp } from "../src/app.js";
import { YOUTUBE_OAUTH_REDIRECT_URI_V1 } from "../src/youtube-oauth-config.js";
import { FakeApiActorRepository, testAuthorization, testBearerToken } from "./fake-api-actor.js";

const workspaceId="22222222-2222-4222-8222-222222111111",channelProfileId="33333333-3333-4333-8333-333333111111",platformConnectionId="44444444-4444-4444-8444-444444111111";
const config={clientId:"synthetic.apps.googleusercontent.com",clientSecret:"synthetic-legal-gate-secret",redirectUri:YOUTUBE_OAUTH_REDIRECT_URI_V1} as const;
const notice=parseApprovedGoogleLegalNotice({privacyVersion:"privacy-test-1",privacyText:"Confidentialité <script>invalid</script>",privacyHash:legalTextHash("Confidentialité <script>invalid</script>"),termsVersion:"terms-test-1",termsText:"Conditions de test",termsHash:legalTextHash("Conditions de test"),ownerApprovalReference:"SYNTHETIC-TEST-ONLY"});
class Gate implements GoogleLegalGate {
  public notice=notice; public accepted=false; public requireCalls=0; public withdrawn=false;
  public async accept(_scope:GoogleLegalScope,value:GoogleLegalAcceptance){
    if(value.accepted!==true||value.privacyVersion!==notice.privacyVersion||value.termsVersion!==notice.termsVersion)throw new Error("GOOGLE_LEGAL_ACCEPTANCE_REQUIRED");
    this.accepted=true;
  }
  public async require(){this.requireCalls++;if(!this.accepted)throw new Error("GOOGLE_LEGAL_ACCEPTANCE_REQUIRED");}
  public async withdraw(){this.accepted=false;this.withdrawn=true;}
}
function setup(gate?:GoogleLegalGate){
  let completed=0,renewed=0;
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository(),youtubeOAuth:{config,
    ...(gate?{legal:gate}:{}), completion:{async complete(){completed++;}},
    renewal:{async execute(){renewed++;return {status:"ACTIVE",oauthState:"VALID",refreshed:true} as never;}}}});
  return {app,completed:()=>completed,renewed:()=>renewed};
}
test("unapproved notices cannot publish candidate content or start Google",async()=>{
  const s=setup();
  for(const path of ["/privacy","/terms"]){const r=await s.app.inject({method:"GET",url:path});assert.equal(r.statusCode,503);}
  const start=await s.app.inject({method:"GET",url:`/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,headers:{authorization:testAuthorization}});
  assert.equal(start.statusCode,403);assert.equal(start.headers.location,undefined);assert.equal(s.completed(),0);await s.app.close();
});
test("approved public notices escape content and expose withdrawal access",async()=>{
  const s=setup(new Gate());const page=await s.app.inject({method:"GET",url:"/privacy"});
  assert.equal(page.statusCode,200);assert.match(page.body,/&lt;script&gt;/);assert.doesNotMatch(page.body,/<script>/);assert.match(page.body,/myaccount.google.com\/permissions/);
  await s.app.close();
});
test("API GET and browser POST cannot bypass missing durable acceptance",async()=>{
  const s=setup(new Gate());
  const get=await s.app.inject({method:"GET",url:`/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,headers:{authorization:testAuthorization}});
  assert.equal(get.statusCode,403);
  const post=await s.app.inject({method:"POST",url:"/api/v1/connections/youtube/start-browser",headers:{origin:new URL(config.redirectUri).origin},payload:{workspaceId,channelProfileId,bearer:testBearerToken}});
  assert.equal(post.statusCode,403);assert.equal(post.headers["set-cookie"],undefined);await s.app.close();
});
test("explicit current-version acceptance is required and callback checks proof again",async()=>{
  const gate=new Gate(),s=setup(gate);
  const start=await s.app.inject({method:"POST",url:"/api/v1/connections/youtube/start-browser",headers:{origin:new URL(config.redirectUri).origin},payload:{workspaceId,channelProfileId,bearer:testBearerToken,acceptance:{accepted:true,privacyVersion:notice.privacyVersion,termsVersion:notice.termsVersion}}});
  assert.equal(start.statusCode,200);const state=new URL(start.json().authorizationUrl).searchParams.get("state")!;
  const cookie=String(start.headers["set-cookie"]).split(";")[0]!;
  gate.accepted=false;
  const callback=await s.app.inject({method:"GET",url:`/api/v1/connections/youtube/callback?state=${encodeURIComponent(state)}&code=synthetic-code`,headers:{cookie}});
  assert.equal(callback.statusCode,403);assert.equal(s.completed(),0);assert.ok(gate.requireCalls>=2);await s.app.close();
});
test("refresh is fenced and withdrawal remains accessible without current consent",async()=>{
  const gate=new Gate(),s=setup(gate);
  const refresh=await s.app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:testAuthorization},payload:{workspaceId,channelProfileId,platformConnectionId}});
  assert.equal(refresh.statusCode,403);assert.equal(s.renewed(),0);
  const withdrawal=await s.app.inject({method:"POST",url:"/api/v1/connections/youtube/withdraw",headers:{authorization:testAuthorization},payload:{workspaceId,channelProfileId,platformConnectionId}});
  assert.equal(withdrawal.statusCode,202);assert.equal(gate.withdrawn,true);assert.equal(withdrawal.json().remoteDeletionVerified,false);await s.app.close();
});
test("hash mismatches cannot configure an approved notice",()=>{
  assert.throws(()=>parseApprovedGoogleLegalNotice({...notice,privacyText:"altered"}));
});
