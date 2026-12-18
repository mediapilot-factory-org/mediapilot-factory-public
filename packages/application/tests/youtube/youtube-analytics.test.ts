import { StepExecutionError } from "../../src/workflow/step-retry-policy.js";
import assert from "node:assert/strict";
import test from "node:test";
import { CollectYoutubeAnalytics, normalizeAnalyticsMetrics, analyticsPeriod, YOUTUBE_ANALYTICS_REQUIRED_SCOPES } from "../../src/youtube/youtube-analytics.js";

test("zero remains zero, unavailable metrics remain null, supported partial data is explicit", () => {
  const zero=normalizeAnalyticsMetrics({views:0,estimatedMinutesWatched:0});
  assert.equal(zero.views,0); assert.equal(zero.watchTimeMinutes,0);
  assert.equal(zero.averageViewDurationSeconds,null); assert.equal(zero.impressions,null);
  assert.equal(zero.ctr,null); assert.equal(zero.estimatedRevenueMinor,null);
  for(const value of [-1,NaN,Infinity,"0",Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>normalizeAnalyticsMetrics({views:value} as never));
});
test("daily windows use completed Pacific dates including DST and remain deterministic",()=>{
  assert.deepEqual(analyticsPeriod("2026-03-09",new Date("2026-03-01T03:00:00Z")),
    {startDate:"2026-02-28",endDate:"2026-03-07"});
  assert.throws(()=>analyticsPeriod("2026-02-30",new Date()));
  assert.ok(YOUTUBE_ANALYTICS_REQUIRED_SCOPES.includes("https://www.googleapis.com/auth/yt-analytics.readonly"));
});
test("collector uses exact authority, encrypted token interface and safe normalized output",async()=>{
  const target={workspaceId:"11111111-1111-4111-8111-111111111111",channelProfileId:"22222222-2222-4222-8222-222222222222",publicationId:"33333333-3333-4333-8333-333333333333",
    platformConnectionId:"44444444-4444-4444-8444-444444444444",externalChannelId:"UC"+"a".repeat(22),videoId:"abcdefghijk",
    confirmedAt:new Date("2026-10-01T12:00:00Z")};
  let calls=0;
  const store={async withCollection(_input:unknown,collect:(t:typeof target)=>Promise<unknown>){return collect(target);}};
  const tokens={async findActive(input:unknown){assert.equal((input as {expectedExternalChannelId:string}).expectedExternalChannelId,target.externalChannelId);
    return {platformConnectionId:"44444444-4444-4444-8444-444444444444",encryptedAccessToken:{},tokenExpiresAt:new Date("2099-01-01")};}};
  const cipher={decrypt(){return "synthetic-test-token";}};
  const provider={async collect(input:unknown){calls++;const p=input as {videoId:string;externalChannelId:string};
    assert.equal(p.videoId,target.videoId);assert.equal(p.externalChannelId,target.externalChannelId);
    return {views:0,likes:2};}};
  const collector=new CollectYoutubeAnalytics(store as never,tokens as never,cipher as never,provider,
    ()=>new Date("2026-10-17T12:00:00Z"));
  const result=await collector.execute({workspaceId:"11111111-1111-4111-8111-111111111111",channelProfileId:"22222222-2222-4222-8222-222222222222",publicationId:"33333333-3333-4333-8333-333333333333",
    captureDate:"2026-10-17",signal:new AbortController().signal}) as unknown as {availability:string;metrics:{views:number;comments:null}};
  assert.equal(calls,1);assert.equal(result.availability,"PARTIAL");assert.equal(result.metrics.views,0);assert.equal(result.metrics.comments,null);
});
test("insufficient or expired authorization stops before provider with stable redacted error",async()=>{
  let calls=0;
  const target={workspaceId:"11111111-1111-4111-8111-111111111111",channelProfileId:"22222222-2222-4222-8222-222222222222",publicationId:"33333333-3333-4333-8333-333333333333",platformConnectionId:"44444444-4444-4444-8444-444444444444",
    externalChannelId:"UC"+"a".repeat(22),videoId:"abcdefghijk",confirmedAt:new Date("2026-10-01")};
  const store={async withCollection(_i:unknown,f:(t:typeof target)=>Promise<unknown>){return f(target);}};
  const collector=new CollectYoutubeAnalytics(store as never,{async findActive(){return null;}} as never,
    {decrypt(){throw new Error("must not decrypt");}} as never,{async collect(){calls++;return null;}},
    ()=>new Date("2026-10-17T12:00:00Z"));
  await assert.rejects(collector.execute({workspaceId:"11111111-1111-4111-8111-111111111111",channelProfileId:"22222222-2222-4222-8222-222222222222",publicationId:"33333333-3333-4333-8333-333333333333",captureDate:"2026-10-17",
    signal:new AbortController().signal}),{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED"});assert.equal(calls,0);
});

test("401 Analytics marks the exact credential for durable reauthentication and makes no retry",async()=>{
 const target={workspaceId:"11111111-1111-4111-8111-111111111111",channelProfileId:"22222222-2222-4222-8222-222222222222",
  publicationId:"33333333-3333-4333-8333-333333333333",platformConnectionId:"44444444-4444-4444-8444-444444444444",
  externalChannelId:"UC"+"a".repeat(22),videoId:"abcdefghijk",confirmedAt:new Date("2026-10-01")};
 let calls=0,marked=0;
 const envelope={schemaVersion:"youtube-access-token-envelope.v1" as const,keyVersion:"test",ciphertext:"synthetic",iv:"synthetic",authTag:"synthetic"};
 const tokens={async findActive(){return {platformConnectionId:target.platformConnectionId,encryptedAccessToken:envelope,tokenExpiresAt:new Date("2099-01-01")};},
  async markReauthRequired(input:{workspaceId:string;encryptedAccessToken:unknown}){assert.equal(input.workspaceId,target.workspaceId);assert.equal(input.encryptedAccessToken,envelope);marked++;}};
 const store={async withCollection(_input:unknown,fn:(t:typeof target)=>Promise<unknown>){return fn(target);}};
 const collector=new CollectYoutubeAnalytics(store as never,tokens,{decrypt(){return "synthetic-access";}} as never,
  {async collect(){calls++;throw new StepExecutionError({code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",classification:"PERMANENT",message:"Reauthenticate."});}},
  ()=>new Date("2026-10-17T12:00:00Z"));
 await assert.rejects(collector.execute({...target,captureDate:"2026-10-17",signal:new AbortController().signal}),{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED"});
 assert.equal(calls,1);assert.equal(marked,1);
});
