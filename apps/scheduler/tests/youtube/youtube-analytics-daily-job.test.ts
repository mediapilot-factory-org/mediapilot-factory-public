import assert from "node:assert/strict";
import test from "node:test";
import { YoutubeAnalyticsDailyJob } from "../../src/youtube/youtube-analytics-daily-job.js";
test("daily job sends exact UTC date/scope and bounds work without inventing an eligible video",async()=>{
 let date=new Date("2026-10-17T12:00:00Z"),calls=0,eligible=true;
 const reader={async listEligible(input:unknown){assert.equal((input as {captureDate:string}).captureDate,date.toISOString().slice(0,10));return eligible?[{publicationId:"p"}]:[];}};
 const executor={async execute(input:unknown){calls++;assert.equal((input as {workspaceId:string}).workspaceId,"w");return {status:"COLLECTED" as const};}};
 const job=new YoutubeAnalyticsDailyJob(reader as never,executor,{workspaceId:"w",channelProfileId:"c",batchSize:1},()=>date);
 await job.execute(new AbortController().signal);assert.equal(calls,1);
 date=new Date("2026-10-18T12:00:00Z");await job.execute(new AbortController().signal);assert.equal(calls,2);
 eligible=false;await job.execute(new AbortController().signal);assert.equal(calls,2);
 await job.execute(AbortSignal.abort());assert.equal(calls,2);
});
test("polling is explicit, abortable and has no module/startup activation",async()=>{
 const abort=new AbortController();let ticks=0;
 const reader={async listEligible(){ticks++;return [];}};
 const job=new YoutubeAnalyticsDailyJob(reader as never,{async execute(){throw new Error("no eligible video");}},
 {workspaceId:"w",channelProfileId:"c",batchSize:10},()=>new Date("2026-10-17T12:00:00Z"),
 async()=>abort.abort());
 assert.equal(ticks,0);await job.run(abort.signal);assert.equal(ticks,1);
});

import { runYoutubeAnalyticsCommand } from "../../src/cli/youtube-analytics.js";
test("analytics CLI is runnable only by explicit invocation, validates scope and closes runtime",async()=>{
 let made=0,once=0,watch=0,closed=0;
 const factory=async()=>{made++;return {async execute(){once++;return [];},async run(){watch++;},async close(){closed++;}};};
 const ids=["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222"];
 assert.deepEqual(await runYoutubeAnalyticsCommand([],new AbortController().signal,factory),{status:"FAILED"});
 assert.equal(made,0);
 assert.deepEqual(await runYoutubeAnalyticsCommand(ids,new AbortController().signal,factory),{status:"COMPLETED"});
 assert.deepEqual([once,watch,closed],[1,0,1]);
 await runYoutubeAnalyticsCommand([...ids,"--watch"],new AbortController().signal,factory);
 assert.deepEqual([once,watch,closed],[1,1,2]);
});

test("explicitly authorized maintenance-only ticks maintain data while collection is disabled",async()=>{
 let maintained=0;
 const job=new YoutubeAnalyticsDailyJob({async listEligible(){throw Error("collection disabled");}} as never,
 {async execute(){throw Error("collection disabled");}},{workspaceId:"w",channelProfileId:"c",batchSize:1,collectEnabled:false,maintenanceExecutionAuthorized:true},
 undefined,undefined,async()=>{maintained++;});
 assert.deepEqual(await job.execute(new AbortController().signal),[]);assert.equal(maintained,1);
 await job.execute(AbortSignal.abort());assert.equal(maintained,1);
});
test("CLI explicitly runs maintenance-only watch with collection disabled",async()=>{
 let seen:unknown;
 const result=await runYoutubeAnalyticsCommand(["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222","--watch","--maintenance-only"],
 new AbortController().signal,async scope=>{seen=scope;return {async execute(){throw Error("watch");},async run(){},async close(){}};},{"MEDIAPILOT_S11_G03_MAINTENANCE_EXECUTION_AUTHORIZED":"true"});
 assert.equal(result.status,"COMPLETED");assert.deepEqual(seen,{workspaceId:"11111111-1111-4111-8111-111111111111",channelProfileId:"22222222-2222-4222-8222-222222222222",collectEnabled:false,maintenanceExecutionAuthorized:true});
});
