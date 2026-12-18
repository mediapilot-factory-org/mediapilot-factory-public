import assert from "node:assert/strict";
import test from "node:test";
import {WithdrawYoutubeAuthorizedData} from "../../src/youtube/youtube-authorized-data.js";
test("uncertain revocation still erases locally and never claims backup erasure",async()=>{
 const order:string[]=[];
 const job=new WithdrawYoutubeAuthorizedData({
  async request(){order.push("fenced");return {requestId:"request",localErased:false,revocation:"PENDING" as const};},
  async recordRevocation(_scope,status){assert.equal(status,"UNKNOWN");order.push("unknown");return "UNKNOWN" as const;},
  async erase(){order.push("erased");}
 },{async revoke(){order.push("revoke");throw new Error("do not retain token/provider error");}});
 const result=await job.execute({workspaceId:"w",channelProfileId:"c",platformConnectionId:"p",actorId:"a",reason:"USER_WITHDRAWAL",effectiveAt:new Date()},new AbortController().signal);
 assert.deepEqual(order,["fenced","revoke","unknown","erased"]);
 assert.deepEqual(result,{requestId:"request",localErased:true,revocation:"UNKNOWN",backupsVerified:false});
});

test("replay of local erasure preserves uncertain history without another revocation",async()=>{
 let calls=0;
 const job=new WithdrawYoutubeAuthorizedData({
  async request(){return {requestId:"internal-receipt",localErased:true,revocation:"UNKNOWN" as const};},
  async recordRevocation(){throw new Error("forbidden rewrite");},
  async erase(){throw new Error("forbidden repeat mutation");}
 },{async revoke(){calls++;return "CONFIRMED";}});
 const result=await job.execute({workspaceId:"w",channelProfileId:"c",platformConnectionId:"p",actorId:"a",reason:"USER_WITHDRAWAL",effectiveAt:new Date()},new AbortController().signal);
 assert.equal(calls,0);assert.equal(result.revocation,"UNKNOWN");assert.equal(result.backupsVerified,false);
});
test("a data deletion request never revokes OAuth implicitly",async()=>{
 let erased=0;
 const job=new WithdrawYoutubeAuthorizedData({
  async request(){return {requestId:"internal-receipt",localErased:false,revocation:"NOT_REQUIRED" as const};},
  async recordRevocation(){throw new Error("unexpected revocation");},
  async erase(){erased++;}
 },{async revoke(){throw new Error("forbidden Google call");}});
 assert.equal((await job.execute({workspaceId:"w",channelProfileId:"c",platformConnectionId:"p",actorId:"a",reason:"USER_DELETION",effectiveAt:new Date()},new AbortController().signal)).revocation,"NOT_REQUIRED");
 assert.equal(erased,1);
});

test("a durably confirmed revocation is not sent again after a local erasure failure",async()=>{
 let erased=0;
 const job=new WithdrawYoutubeAuthorizedData({
  async request(){return {requestId:"internal-receipt",localErased:false,revocation:"CONFIRMED" as const};},
  async recordRevocation(){throw Error("forbidden repeat acknowledgement");},async erase(){erased++;}
 },{async revoke(){throw Error("forbidden second request");}});
 const result=await job.execute({workspaceId:"w",channelProfileId:"c",platformConnectionId:"p",actorId:"a",reason:"USER_WITHDRAWAL",effectiveAt:new Date()},new AbortController().signal);
 assert.equal(result.revocation,"CONFIRMED");assert.equal(erased,1);
});

import {observeAuthorizedYoutubeRequest} from "../../src/youtube/youtube-authorized-data.js";
import {YoutubeQuotaMeter,parseYoutubeQuotaConfiguration} from "../../src/youtube/youtube-quota.js";
test("slow quota reservation cannot bypass consent invalidated or expired before dispatch",async()=>{
 for(const reason of ["invalidated","expired"]){
  let release!:()=>void;const reserved=new Promise<void>(resolve=>{release=resolve;});
  let allowed=true,sent=0,checks=0,started!:()=>void;const entered=new Promise<void>(resolve=>{started=resolve;});
  const meter=new YoutubeQuotaMeter({async reserve(){started();await reserved;return "RESERVED";},async finish(){}},
   parseYoutubeQuotaConfiguration(JSON.stringify({projectId:"synthetic-project",budgets:{}})));
  const pending=observeAuthorizedYoutubeRequest({async withAccess(_scope,_operation){
   checks++;assert.equal(allowed,false,reason);throw Error("consent blocked");
  }},meter,{workspaceId:"00000000-0000-4000-8000-000000000001",channelProfileId:"00000000-0000-4000-8000-000000000002",
   platformConnectionId:"00000000-0000-4000-8000-000000000003",analyticsPublicationId:"00000000-0000-4000-8000-000000000004"},
   "analytics.reports.query",async()=>{sent++;return {status:200};});
  await entered;allowed=false;release();await assert.rejects(pending,/consent blocked/);
  assert.equal(sent,0);assert.equal(checks,1);
 }
});
