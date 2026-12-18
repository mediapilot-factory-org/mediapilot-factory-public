import assert from "node:assert/strict";
import test from "node:test";
import { YoutubeQuotaMeter,parseYoutubeQuotaConfiguration,type YoutubeQuotaReservation,type YoutubeQuotaCompletion } from "@mediapilot/application";
import { GoogleYoutubeChannelVerifier } from "../src/modules/youtube/youtube-channel-verifier.js";
const scope={workspaceId:"00000000-0000-4000-8000-000000000001",channelProfileId:"00000000-0000-4000-8000-000000000002"};
test("channel identity GET reserves in the shared Data API bucket with only non-secret scope",async()=>{
 const records:YoutubeQuotaReservation[]=[],completed:YoutubeQuotaCompletion[]=[];
 const meter=new YoutubeQuotaMeter({async reserve(input){records.push(input);return "RESERVED";},async finish(input){completed.push(input);}},
 parseYoutubeQuotaConfiguration('{"projectId":"project-test-123"}'));
 const verifier=new GoogleYoutubeChannelVerifier((async(_url,init)=>{
  assert.equal(records.length,1);assert.equal(init?.redirect,"error");return Response.json({items:[{id:"UC"+"a".repeat(22)}]});
 }) as typeof fetch,meter);
 assert.equal(await verifier.verify("synthetic-quota-token",scope),"UC"+"a".repeat(22));
 assert.equal(records[0]?.operation,"channels.list");assert.equal(records[0]?.units,1);
 assert.equal(completed[0]?.outcome,"HTTP_RESPONSE");assert.equal(JSON.stringify(records).includes("synthetic-quota-token"),false);
});
test("enabled identity observation with missing scope or invalid local token never dispatches",async()=>{
 let calls=0,reservations=0;
 const meter=new YoutubeQuotaMeter({async reserve(){reservations++;return "RESERVED";},async finish(){}},
 parseYoutubeQuotaConfiguration('{"projectId":"project-test-123"}'));
 const verifier=new GoogleYoutubeChannelVerifier((async()=>{calls++;return new Response(null);}) as typeof fetch,meter);
 await assert.rejects(verifier.verify("synthetic-token"));
 await assert.rejects(verifier.verify("",scope));assert.equal(calls,0);assert.equal(reservations,0);
});
