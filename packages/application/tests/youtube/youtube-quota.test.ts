import assert from "node:assert/strict";
import test from "node:test";
async function feature() {
  const path = "../../src/youtube/youtube-quota.js";
  const value = await import(path).catch(() => null);
  assert.ok(value, "S11-008 quota policy/observer is not implemented");
  return value;
}
const scope = {workspaceId:"00000000-0000-4000-8000-000000000001",channelProfileId:"00000000-0000-4000-8000-000000000002"};
const id = "00000000-0000-4000-8000-000000000003";
test("June 2026 granular costs separate uploads/search, common Data API, Analytics and uncertain transport",async()=>{
 const q=await feature();
 for(const [op,bucket,units,basis] of [
 ["videos.insert","VIDEOS_INSERT",1,"DOCUMENTED_ESTIMATE"],["search.list","SEARCH_LIST",1,"DOCUMENTED_ESTIMATE"],
 ["videos.list","DATA_API",1,"DOCUMENTED_ESTIMATE"],["channels.list","DATA_API",1,"DOCUMENTED_ESTIMATE"],
 ["videos.update","DATA_API",50,"DOCUMENTED_ESTIMATE"],["thumbnails.set","DATA_API",50,"DOCUMENTED_ESTIMATE"],
 ["analytics.reports.query","ANALYTICS_REQUESTS",1,"DOCUMENTED_ESTIMATE"],
 ["upload.chunk","UPLOAD_TRANSPORT",1,"TRANSPORT_REQUEST_ONLY"],["upload.probe","UPLOAD_TRANSPORT",1,"TRANSPORT_REQUEST_ONLY"]]) {
 const charge=q.youtubeQuotaCharge(op);assert.equal(charge.bucket,bucket);assert.equal(charge.units,units);assert.equal(charge.basis,basis);
 }
 assert.throws(()=>q.youtubeQuotaCharge("unknown"));
});
test("Pacific day handles midnight and both DST changes without a fixed UTC offset",async()=>{
 const q=await feature();
 for(const [at,day] of [
 ["2026-06-01T06:59:59Z","2026-05-31"],["2026-06-01T07:00:00Z","2026-06-01"],
 ["2026-03-08T09:59:59Z","2026-03-08"],["2026-03-08T10:00:00Z","2026-03-08"],
 ["2026-11-01T08:59:59Z","2026-11-01"],["2026-11-01T09:00:00Z","2026-11-01"],
 ["2026-11-02T07:59:59Z","2026-11-01"],["2026-11-02T08:00:00Z","2026-11-02"]])
 assert.equal(q.pacificQuotaDay(new Date(at!)),day);
 assert.throws(()=>q.pacificQuotaDay(new Date("invalid")));
});
test("configuration is explicit opt-in, validates budgets/thresholds and leaves unidentified project budgets unknown",async()=>{
 const q=await feature();assert.equal(q.readYoutubeQuotaConfiguration({}),null);
 const config=q.readYoutubeQuotaConfiguration({MEDIAPILOT_YOUTUBE_QUOTA_ENABLED:"1",MEDIAPILOT_YOUTUBE_QUOTA_CONFIG:JSON.stringify({projectId:"project-test-123"})});
 assert.equal(config.budgets.DATA_API,10000);assert.equal(config.budgets.VIDEOS_INSERT,100);assert.equal(config.budgets.SEARCH_LIST,100);
 assert.equal(config.budgets.ANALYTICS_REQUESTS,null);assert.equal(config.budgets.UPLOAD_TRANSPORT,null);
 assert.deepEqual(config.thresholds,[80,90,100]);
 for(const value of [{projectId:"secret?invalid"},{projectId:"project-test-123",budgets:{DATA_API:0}},
 {projectId:"project-test-123",thresholds:[90,80]},{projectId:"project-test-123",thresholds:[101]},
 {projectId:"project-test-123",thresholds:[80,80]},{unexpected:true}])
 assert.throws(()=>q.readYoutubeQuotaConfiguration({MEDIAPILOT_YOUTUBE_QUOTA_ENABLED:"1",MEDIAPILOT_YOUTUBE_QUOTA_CONFIG:JSON.stringify(value)}));
 const unknown=q.readYoutubeQuotaConfiguration({MEDIAPILOT_YOUTUBE_QUOTA_ENABLED:"1",MEDIAPILOT_YOUTUBE_QUOTA_CONFIG:'{"projectId":null}'});
 assert.ok(Object.values(unknown.budgets).every(x=>x===null));
});
test("budget thresholds are exact, inclusive and never claim Google remaining quota",async()=>{
 const q=await feature();
 assert.deepEqual(q.youtubeQuotaBudget(79,100,[80,90,100]).reachedThresholds,[]);
 assert.deepEqual(q.youtubeQuotaBudget(80,100,[80,90,100]).reachedThresholds,[80]);
 assert.deepEqual(q.youtubeQuotaBudget(90,100,[80,90,100]).reachedThresholds,[80,90]);
 assert.equal(q.youtubeQuotaBudget(100,100,[80,90,100]).status,"EXHAUSTED");
 assert.equal(q.youtubeQuotaBudget(2,null,[80,90,100]).status,"UNCONFIGURED");
 assert.throws(()=>q.youtubeQuotaBudget(-1,100,[80]));
});
test("meter reserves before sending, retains failed/UNKNOWN attempts and never dispatches a duplicate physical request",async()=>{
 const q=await feature(),events:unknown[]=[];let reserved=false,calls=0;
 const store={
 async reserve(input:unknown){events.push(input);if(reserved)return "EXISTING";reserved=true;return "RESERVED";},
 async finish(input:unknown){events.push(input);}
 };
 const config=q.readYoutubeQuotaConfiguration({MEDIAPILOT_YOUTUBE_QUOTA_ENABLED:"1",MEDIAPILOT_YOUTUBE_QUOTA_CONFIG:'{"projectId":"project-test-123"}'});
 const meter=new q.YoutubeQuotaMeter(store,config,()=>new Date("2026-06-01T07:00:00Z"),()=>id);
 const response=await meter.observe(scope,"videos.update",async()=>{calls++;assert.equal(events.length,1);return {status:403};});
 assert.equal(response.status,403);assert.equal(calls,1);
 const first=events[0] as Record<string,unknown>,last=events[1] as Record<string,unknown>;
 assert.equal(first.units,50);assert.equal(first.quotaDay,"2026-06-01");assert.equal(last.outcome,"HTTP_RESPONSE");assert.equal(last.httpStatus,403);
 await assert.rejects(meter.observe(scope,"videos.update",async()=>{calls++;return {status:200};}));assert.equal(calls,1);
 reserved=false;events.length=0;
 await assert.rejects(meter.observe(scope,"videos.insert",async()=>{throw new Error("synthetic transport loss");}));
 assert.equal((events[1] as Record<string,unknown>).outcome,"UNKNOWN");
});
test("missing scope, preflight persistence failure and disabled observation never invent a request",async()=>{
 const q=await feature();let calls=0;
 const config=q.readYoutubeQuotaConfiguration({MEDIAPILOT_YOUTUBE_QUOTA_ENABLED:"1",MEDIAPILOT_YOUTUBE_QUOTA_CONFIG:'{"projectId":"project-test-123"}'});
 const store={async reserve(){throw Error("unavailable");},async finish(){throw Error("must not finalize");}};
 const meter=new q.YoutubeQuotaMeter(store,config,()=>new Date(),()=>id);
 await assert.rejects(meter.observe(undefined,"videos.list",async()=>{calls++;return {status:200};}));
 await assert.rejects(meter.observe(scope,"videos.list",async()=>{calls++;return {status:200};}));assert.equal(calls,0);
 const value=await q.observeYoutubeRequest(undefined,undefined,"videos.list",async()=>{calls++;return {status:200};});
 assert.equal(value.status,200);assert.equal(calls,1);
});
test("completion persistence loss does not resend and never erases the durable reservation",async()=>{
 const q=await feature();let calls=0,finishes=0;
 const config=q.readYoutubeQuotaConfiguration({MEDIAPILOT_YOUTUBE_QUOTA_ENABLED:"1",MEDIAPILOT_YOUTUBE_QUOTA_CONFIG:'{"projectId":"project-test-123"}'});
 const meter=new q.YoutubeQuotaMeter({async reserve(){return "RESERVED";},async finish(){finishes++;throw Error("lost acknowledgement");}},config,()=>new Date(),()=>id);
 await assert.rejects(meter.observe(scope,"videos.insert",async()=>{calls++;return {status:200};}));
 assert.equal(calls,1);assert.equal(finishes,1);
});
