import {createYoutubeAuthorizedDataMaintenance} from "../../src/youtube/youtube-authorized-data-maintenance.js";
import assert from "node:assert/strict";
import test from "node:test";
import {Readable} from "node:stream";
import {Resvg} from "@resvg/resvg-js";
import {YoutubeAccessTokenCipher,StepExecutionError,type YoutubeAuthorizedDataAccess} from "@mediapilot/application";
import {GoogleYoutubeResumableUploadProvider} from "../../src/youtube/google-youtube-resumable-upload-provider.js";
import {GoogleYoutubePrivateVideoVerifier} from "../../src/youtube/google-youtube-private-video-verifier.js";
import {GoogleYoutubeVideoDetailsProvider} from "../../src/youtube/google-youtube-video-details-provider.js";
import {GoogleYoutubeAnalytics} from "../../src/youtube/google-youtube-analytics.js";
import {createYoutubeDataErasure} from "../../src/youtube/youtube-data-erasure-composition.js";
const scope={workspaceId:"00000000-0000-4000-8000-000000000001",channelProfileId:"00000000-0000-4000-8000-000000000002",platformConnectionId:"00000000-0000-4000-8000-000000000003",analyticsPublicationId:"00000000-0000-4000-8000-000000000005"};
test("withdrawal fence covers every transport and CDN readback independently of quota configuration",async()=>{
 let calls=0,checks=0;
 const access:YoutubeAuthorizedDataAccess={async withAccess(seen){assert.deepEqual(seen,scope);checks++;throw new StepExecutionError({code:"YOUTUBE_DATA_ACCESS_BLOCKED",classification:"PERMANENT",message:"Blocked"});}};
 const fakeFetch=(async()=>{calls++;throw Error("network must not dispatch");}) as typeof fetch;
 const png=new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="blue"/></svg>').render().asPng();
 const command={accessToken:"synthetic-test-token",videoId:"abc123_DEF-",signal:new AbortController().signal,quotaScope:scope};
 const upload=new GoogleYoutubeResumableUploadProvider(fakeFetch,undefined,access);
 const details=new GoogleYoutubeVideoDetailsProvider(fakeFetch,undefined,access);
 const session={...command,sessionUri:"https://www.googleapis.com/upload/youtube/v3/videos?upload_id=synthetic",totalBytes:3};
 const video={videoId:command.videoId,channelId:"UC"+"a".repeat(22),privacyStatus:"private" as const,etag:'"synthetic"',
 snippet:{title:"Own metadata",description:"Own description",tags:[],categoryId:"22"},thumbnailUrls:[]};
 for(const operation of [
  ()=>upload.initialize({description:"",...command,totalBytes:3,title:"Own title",privacyStatus:"private",containsSyntheticMedia:false}),
  ()=>upload.probe(session),
  ()=>upload.uploadChunk({...session,startByte:0,endByte:2,contentLength:3,body:Readable.from("abc")}),
  ()=>new GoogleYoutubePrivateVideoVerifier(fakeFetch,undefined,access).verify(command),
  ()=>new GoogleYoutubeAnalytics(fakeFetch,undefined,access).collect({...command,externalChannelId:video.channelId,startDate:"2026-10-01",endDate:"2026-10-02"}),
  ()=>details.read(command),
  ()=>details.updateMetadata({...command,video,metadata:{...video.snippet,chapters:[],categoryId:null}}),
  ()=>details.setThumbnail({...command,png}),
  ()=>details.verifyThumbnail({...command,png,urls:["https://i.ytimg.com/vi/"+command.videoId+"/maxresdefault.png"]})
 ])await assert.rejects(operation());
 assert.equal(checks,9);assert.equal(calls,0);
});

test("controlled revocation uses only the injected transport after the durable fence and never replays after erasure",async()=>{
 const keys={activeKeyVersion:"test",keys:{test:Buffer.alloc(32,61).toString("base64url")}};
 const plaintext="synthetic-revocation-only-token",encrypted=new YoutubeAccessTokenCipher(keys).encrypt(plaintext);
 for(const outcome of [200,503,"UNKNOWN"] as const){
  const order:string[]=[];let revocation="PENDING",erased=false,calls=0;
  const pool={async query(sql:string,values?:readonly unknown[]){
   if(sql.includes("SELECT request_youtube_data_erasure(")){order.push("fence");return {rowCount:1,rows:[]};}
   if(sql.includes("SELECT id,local_erased_at"))return {rowCount:1,rows:[{id:scope.platformConnectionId,local_erased_at:erased?new Date():null,revocation_status:revocation}]};
   if(sql.includes("SELECT c.*"))return {rowCount:1,rows:[{
    refresh_token_ciphertext:null,access_token_ciphertext:Buffer.from(encrypted.ciphertext,"base64url"),
    access_token_key_version:encrypted.keyVersion,access_token_iv:Buffer.from(encrypted.iv,"base64url"),access_token_auth_tag:Buffer.from(encrypted.authTag,"base64url")
   }]};
   if(sql.includes("WITH changed AS")){revocation=String(values?.[3]);order.push("record:"+revocation);return {rowCount:1,rows:[]};}
   if(sql.includes("SELECT revocation_status"))return {rowCount:1,rows:[{revocation_status:revocation}]};
   if(sql.includes("SELECT erase_youtube_authorized_data(")){order.push("erase");erased=true;return {rowCount:1,rows:[]};}
   throw Error("Unexpected synthetic database operation");
  }} as never;
  const job=createYoutubeDataErasure({pool,tokenKeyRing:keys,fetchImplementation:(async(url,init)=>{
   calls++;order.push("revoke");assert.equal(erased,false);assert.equal(order[0],"fence");
   assert.equal(String(url),"https://oauth2.googleapis.com/revoke");assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error");
   assert.equal(new URLSearchParams(String(init?.body)).get("token"),plaintext);
   if(outcome==="UNKNOWN")throw Error(plaintext);
   return new Response(null,{status:outcome});
  }) as typeof fetch});
  assert.deepEqual(order,[]);
  const command={...scope,actorId:"00000000-0000-4000-8000-000000000004",reason:"USER_WITHDRAWAL" as const,effectiveAt:new Date()};
  const result=await job.execute(command,new AbortController().signal);
  assert.deepEqual(order,["fence","revoke","record:"+(outcome===200?"CONFIRMED":"UNKNOWN"),"erase"]);
  assert.equal(result.backupsVerified,false);assert.equal(result.localErased,true);
  assert.equal(JSON.stringify(result).includes(plaintext),false);
  await job.execute(command,new AbortController().signal);assert.equal(calls,1);
 }
});

test("Analytics without exact publication consent scope cannot dispatch even on an active connection",async()=>{
 let checks=0,calls=0;
 const access:YoutubeAuthorizedDataAccess={async withAccess(_scope,operation){checks++;return operation(new AbortController().signal);}};
 const analytics=new GoogleYoutubeAnalytics((async()=>{calls++;throw Error("must not dispatch");}) as typeof fetch,undefined,access);
 await assert.rejects(analytics.collect({accessToken:"synthetic-token",videoId:"abc123_DEF-",externalChannelId:"UC"+"a".repeat(22),
  startDate:"2026-10-01",endDate:"2026-10-02",signal:new AbortController().signal,
  quotaScope:{workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,platformConnectionId:scope.platformConnectionId}}));
 assert.equal(checks,0);assert.equal(calls,0);
});

test("periodic maintenance keeps public/unlisted authorization and invalidates only definitive loss",async()=>{
 const keys={activeKeyVersion:"test",keys:{test:Buffer.alloc(32,62).toString("base64url")}};
 const encrypted=new YoutubeAccessTokenCipher(keys).encrypt("synthetic-maintenance-token");
 const target={workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,platformConnectionId:scope.platformConnectionId,publicationId:scope.analyticsPublicationId,videoId:"abc123_DEF-",externalChannelId:"UC"+"a".repeat(22)};
 for(const scenario of ["private","public","unlisted","missing","wrong-owner","unauthorized","transient"] as const){
  const recorded:boolean[]=[];
  const client={on(){},removeListener(){},release(){},async query(sql:string,values?:readonly unknown[]){
   if(sql.includes("UPDATE youtube_analytics_authorizations a"))recorded.push(Boolean(values?.[6]));
   return {rowCount:1,rows:[{}]};
  }};
  const pool={async connect(){return client;},async query(sql:string,values?:readonly unknown[]){
   if(sql.includes("SELECT expire_youtube_analytics("))return {rowCount:1,rows:[]};
   if(sql.includes('AS "videoId"'))return {rowCount:1,rows:[target]};
   if(sql.includes("SELECT id, access_token_ciphertext"))return {rowCount:1,rows:[{id:scope.platformConnectionId,
    access_token_ciphertext:Buffer.from(encrypted.ciphertext,"base64url"),access_token_key_version:encrypted.keyVersion,
    access_token_iv:Buffer.from(encrypted.iv,"base64url"),access_token_auth_tag:Buffer.from(encrypted.authTag,"base64url"),
    scopes:["https://www.googleapis.com/auth/yt-analytics.readonly","https://www.googleapis.com/auth/youtube.readonly"],token_expires_at:new Date("2099-01-01")}]};
   if(sql.includes("UPDATE youtube_analytics_authorizations a")){recorded.push(Boolean(values?.[6]));return {rowCount:1,rows:[]};}
   if(sql.includes("SELECT c.id FROM platform_connections c"))return {rowCount:0,rows:[]};
   throw Error("Unexpected synthetic maintenance query");
  }} as never;
  const maintain=createYoutubeAuthorizedDataMaintenance({pool,tokenKeyRing:keys,options:{workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,batchSize:1,maintenanceExecutionAuthorized:true},
   fetchImplementation:async()=>{
    if(scenario==="unauthorized"||scenario==="transient")return new Response(null,{status:scenario==="unauthorized"?401:503});
    return Response.json({items:scenario==="missing"?[]:[{id:target.videoId,snippet:{channelId:scenario==="wrong-owner"?"UC"+"b".repeat(22):target.externalChannelId},
     status:{privacyStatus:["private","public","unlisted"].includes(scenario)?scenario:"private"}}]});
   }});
  await maintain(new AbortController().signal);
  assert.deepEqual(recorded,scenario==="transient"?[]:[["private","public","unlisted"].includes(scenario)]);
 }
});

test("maintenance processes missed deadlines before any verification can revive old snapshots",async()=>{
 const order:string[]=[];
 const pool={async query(sql:string){
  if(sql.includes("SELECT expire_youtube_analytics(")){order.push("expire");return {rows:[]};}
  if(sql.includes("SELECT c.id FROM platform_connections c")){order.push("erase-due");return {rows:[]};}
  if(sql.includes('AS "videoId"')){order.push("targets");assert.deepEqual(order,["expire","erase-due","targets"]);return {rows:[]};}
  throw Error("Unexpected synthetic maintenance query");
 }} as never;
 const maintain=createYoutubeAuthorizedDataMaintenance({pool,tokenKeyRing:{activeKeyVersion:"test",keys:{test:Buffer.alloc(32,63).toString("base64url")}},
  options:{workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,batchSize:1,maintenanceExecutionAuthorized:true},fetchImplementation:async()=>{throw Error("must not call a provider");}});
 await maintain(new AbortController().signal);
 assert.deepEqual(order,["expire","erase-due","targets","erase-due"]);
});
