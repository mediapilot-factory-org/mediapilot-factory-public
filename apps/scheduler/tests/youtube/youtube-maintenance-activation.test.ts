import assert from "node:assert/strict";
import test from "node:test";
import {createYoutubeAuthorizedDataMaintenance} from "../../src/youtube/youtube-authorized-data-maintenance.js";

const scope={workspaceId:"11111111-1111-4111-8111-111111111111",channelProfileId:"22222222-2222-4222-8222-222222222222",batchSize:1};
const target={workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,
 publicationId:"33333333-3333-4333-8333-333333333333",platformConnectionId:"44444444-4444-4444-8444-444444444444",
 externalChannelId:"synthetic-channel",videoId:"synthetic-video",confirmedAt:new Date("2026-10-17T00:00:00Z")};
const keys={activeKeyVersion:"test",keys:{test:Buffer.alloc(32,64).toString("base64url")}};
test("maintenance requires explicit operational authorization before any SQL or provider effect",async()=>{
 const effects={queries:0,erasure:0,providers:0,revocations:0};
 const pool={async query(sql:string){
  effects.queries++;
  if(/DELETE|expire_youtube_analytics|erase_youtube_authorized_data|request_youtube_data_erasure/u.test(sql))effects.erasure++;
  return {rows:[],rowCount:0};
 },async connect(){effects.queries++;throw Error("Unauthorized maintenance connected");}} as never;
 const maintain=createYoutubeAuthorizedDataMaintenance({pool,tokenKeyRing:keys,options:scope,
  fetchImplementation:async url=>{
   effects.providers++;
   if(String(url).includes("/revoke"))effects.revocations++;
   return Response.json({items:[]});
  }});
 assert.deepEqual(effects,{queries:0,erasure:0,providers:0,revocations:0});
 await maintain(new AbortController().signal);
 assert.deepEqual(effects,{queries:0,erasure:0,providers:0,revocations:0});
});

import {YoutubeAnalyticsDailyJob} from "../../src/youtube/youtube-analytics-daily-job.js";
import {loadYoutubeMaintenanceExecutionAuthorization,runYoutubeAnalyticsCommand} from "../../src/cli/youtube-analytics.js";
test("operational flag is OFF by default and accepts only exact true or false",()=>{
 const flag="MEDIAPILOT_S11_G03_MAINTENANCE_EXECUTION_AUTHORIZED";
 assert.equal(loadYoutubeMaintenanceExecutionAuthorization({}),false);
 assert.equal(loadYoutubeMaintenanceExecutionAuthorization({[flag]:"false"}),false);
 assert.equal(loadYoutubeMaintenanceExecutionAuthorization({[flag]:"true"}),true);
 for(const value of ["","1","yes","TRUE","true "," false"])assert.throws(
  ()=>loadYoutubeMaintenanceExecutionAuthorization({[flag]:value}),/must be exactly true or false/u);
});
test("normal Analytics retains discovery and collection while the injected maintenance callback stays OFF",async()=>{
 for(const maintenanceExecutionAuthorized of [undefined,false]){
  let discovered=0,collected=0,maintained=0;
  const job=new YoutubeAnalyticsDailyJob({async listEligible(){discovered++;return [target];}},
   {async execute(){collected++;return {status:"COLLECTED" as const};}},
   {...scope,...(maintenanceExecutionAuthorized===undefined?{}:{maintenanceExecutionAuthorized})},undefined,undefined,
   async()=>{maintained++;throw Error("Unauthorized injected maintenance callback");});
  const result=await job.execute(new AbortController().signal);
  assert.equal(result.length,1);
  assert.deepEqual({discovered,collected,maintained},{discovered:1,collected:1,maintained:0});
 }
});
test("CLI Analytics and maintenance-only modes never authorize maintenance, including watch mode",async()=>{
 for(const flags of [[],["--maintenance-only"],["--watch"],["--watch","--maintenance-only"]]){
  const abort=new AbortController();
  const effects={queries:0,erasure:0,providers:0,revocations:0};
  let discovered=0,collected=0,closed=0;
  const pool={async query(sql:string){
   effects.queries++;
   if(/DELETE|expire_youtube_analytics|erase_youtube_authorized_data|request_youtube_data_erasure/u.test(sql))effects.erasure++;
   return {rows:[],rowCount:0};
  },async connect(){effects.queries++;throw Error("Unauthorized maintenance connected");}} as never;
  const result=await runYoutubeAnalyticsCommand([scope.workspaceId,scope.channelProfileId,...flags],abort.signal,async cliScope=>{
   const options={...scope,...cliScope};
   const maintain=createYoutubeAuthorizedDataMaintenance({pool,tokenKeyRing:keys,options,
    fetchImplementation:async url=>{
     effects.providers++;if(String(url).includes("/revoke"))effects.revocations++;
     return Response.json({items:[]});
    }});
   const job=new YoutubeAnalyticsDailyJob({async listEligible(){discovered++;return [target];}},
    {async execute(){collected++;return {status:"COLLECTED" as const};}},options,undefined,async()=>abort.abort(),maintain);
   return {execute:(signal:AbortSignal)=>job.execute(signal),run:(signal:AbortSignal)=>job.run(signal),async close(){closed++;}};
  });
  assert.equal(result.status,flags.includes("--maintenance-only")?"FAILED":"COMPLETED");
  assert.deepEqual(effects,{queries:0,erasure:0,providers:0,revocations:0});
  assert.deepEqual({discovered,collected,closed},
   {discovered:flags.includes("--maintenance-only")?0:1,collected:flags.includes("--maintenance-only")?0:1,closed:flags.includes("--maintenance-only")?0:1});
 }
});
test("maintenance authorization does not turn maintenance-only into collection",async()=>{
 let maintained=0,discovered=0;
 const job=new YoutubeAnalyticsDailyJob({async listEligible(){discovered++;return [];}},
  {async execute(){throw Error("Collection disabled");}},
  {...scope,collectEnabled:false,maintenanceExecutionAuthorized:true},undefined,undefined,async()=>{maintained++;});
 assert.deepEqual(await job.execute(new AbortController().signal),[]);
 assert.deepEqual({maintained,discovered},{maintained:1,discovered:0});
});

test("invalid maintenance configuration fails before CLI runtime construction",async()=>{
 for(const value of ["","1","TRUE","true "]){
  let constructed=0;
  const result=await runYoutubeAnalyticsCommand([scope.workspaceId,scope.channelProfileId],new AbortController().signal,
   async()=>{constructed++;throw Error("Runtime must not be constructed");},
   {MEDIAPILOT_S11_G03_MAINTENANCE_EXECUTION_AUTHORIZED:value});
  assert.equal(result.status,"FAILED");assert.equal(constructed,0);
 }
});
