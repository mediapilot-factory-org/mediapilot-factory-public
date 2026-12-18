import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { Resvg } from "@resvg/resvg-js";
import { YoutubeQuotaMeter,parseYoutubeQuotaConfiguration,type YoutubeQuotaReservation,type YoutubeQuotaCompletion } from "@mediapilot/application";
import { createConfiguredYoutubeQuotaMeter } from "@mediapilot/db";
import { GoogleYoutubeResumableUploadProvider } from "../../src/youtube/google-youtube-resumable-upload-provider.js";
import { GoogleYoutubePrivateVideoVerifier } from "../../src/youtube/google-youtube-private-video-verifier.js";
import { GoogleYoutubeVideoDetailsProvider } from "../../src/youtube/google-youtube-video-details-provider.js";
import { GoogleYoutubeAnalytics } from "../../src/youtube/google-youtube-analytics.js";
import { runYoutubeQuotaCommand } from "../../src/cli/youtube-quota.js";
const quotaScope={workspaceId:"00000000-0000-4000-8000-000000000001",channelProfileId:"00000000-0000-4000-8000-000000000002"};
const videoId="abc123_DEF-",channelId="UC"+"a".repeat(22),accessToken="synthetic-quota-test-token";
const signal=new AbortController().signal;
function observation(){
 const requests:YoutubeQuotaReservation[]=[],completed:YoutubeQuotaCompletion[]=[];
 const meter=new YoutubeQuotaMeter({async reserve(input){requests.push(input);return "RESERVED";},async finish(input){completed.push(input);}},
 parseYoutubeQuotaConfiguration('{"projectId":"project-test-123"}'));
 return {meter,requests,completed};
}
test("resumable initialization, chunk and probe count separate physical attempts without duplicating insert quota",async()=>{
 const o=observation();let index=0;
 const provider=new GoogleYoutubeResumableUploadProvider((async(_url,init)=>{
  assert.equal(o.requests.length,index+1);assert.equal(init?.redirect,"error");index++;
  if(index===1)return new Response(null,{status:200,headers:{location:"https://www.googleapis.com/upload/youtube/v3/videos?upload_id=synthetic"}});
  if(index===2)return Response.json({id:videoId});
  return new Response(null,{status:308,headers:{range:"bytes=0-1"}});
 }) as typeof fetch,o.meter);
 const active=await provider.initialize({description:"",accessToken,totalBytes:3,title:"Quota test",privacyStatus:"private",containsSyntheticMedia:false,signal,quotaScope});
 await provider.uploadChunk({accessToken,sessionUri:active.sessionUri,totalBytes:3,startByte:0,endByte:2,contentLength:3,body:Readable.from("abc"),signal,quotaScope});
 await provider.probe({accessToken,sessionUri:active.sessionUri,totalBytes:3,signal,quotaScope});
 assert.deepEqual(o.requests.map(x=>x.operation),["videos.insert","upload.chunk","upload.probe"]);
 assert.deepEqual(o.requests.map(x=>x.bucket),["VIDEOS_INSERT","UPLOAD_TRANSPORT","UPLOAD_TRANSPORT"]);
 assert.equal(new Set(o.requests.map(x=>x.requestId)).size,3);
 assert.ok(o.completed.every(x=>x.outcome==="HTTP_RESPONSE"));
 assert.equal(JSON.stringify(o).includes(accessToken),false);
});
test("video identity, metadata and thumbnail requests are metered while CDN readback is not a Data API call",async()=>{
 const o=observation(),png=new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="blue"/></svg>').render().asPng();
 const thumbnail={url:"https://i.ytimg.com/vi/"+videoId+"/maxresdefault.png",width:1280,height:720};
 const remote={id:videoId,etag:'"quota-etag"',snippet:{channelId,title:"Original",description:"Original",tags:[],categoryId:"22",thumbnails:{maxres:thumbnail}},status:{privacyStatus:"private"}};
 const implementation=(async(url,init)=>{
  const parsed=new URL(String(url));
  if(parsed.hostname==="i.ytimg.com")return new Response(new Uint8Array(png),{headers:{"content-type":"image/png"}});
  if(parsed.pathname.endsWith("/thumbnails/set"))return Response.json({items:[{maxres:thumbnail}]});
  if(init?.method==="PUT")return Response.json({id:videoId});
  return Response.json({items:[remote]});
 }) as typeof fetch;
 await new GoogleYoutubePrivateVideoVerifier(implementation,o.meter).verify({accessToken,videoId,signal,quotaScope});
 const provider=new GoogleYoutubeVideoDetailsProvider(implementation,o.meter),command={accessToken,videoId,signal,quotaScope};
 const video=await provider.read(command);
 await provider.updateMetadata({...command,video,metadata:{title:"Approved",description:"Approved",tags:[],chapters:[],categoryId:null}});
 const receipt=await provider.setThumbnail({...command,png});
 const before=o.requests.length;await provider.verifyThumbnail({...command,png,urls:receipt.urls});
 assert.equal(o.requests.length,before);
 assert.deepEqual(o.requests.map(x=>x.operation),["videos.list","videos.list","videos.update","thumbnails.set"]);
 assert.equal(o.requests.reduce((sum,x)=>sum+x.units,0),102);
});
test("Analytics uses its own request bucket; HTTP failures and malformed successful bodies retain observed cost",async()=>{
 const o=observation(),input={externalChannelId:channelId,videoId,accessToken,startDate:"2026-06-01",endDate:"2026-06-02",signal,quotaScope};
 for(const status of [403,429])await assert.rejects(new GoogleYoutubeAnalytics((async()=>new Response(null,{status})) as typeof fetch,o.meter).collect(input));
 await assert.rejects(new GoogleYoutubeAnalytics((async()=>Response.json({invalid:true})) as typeof fetch,o.meter).collect(input));
 assert.ok(o.requests.every(x=>x.bucket==="ANALYTICS_REQUESTS"&&x.units===1));
 assert.deepEqual(o.completed.map(x=>x.httpStatus),[403,429,200]);
});
test("transport uncertainty is retained and local validation/cancellation consumes no observed request",async()=>{
 const o=observation();let calls=0;
 const provider=new GoogleYoutubeResumableUploadProvider((async()=>{calls++;throw Error(accessToken);}) as typeof fetch,o.meter);
 await assert.rejects(provider.initialize({description:"",accessToken,totalBytes:3,title:"Valid",privacyStatus:"private",containsSyntheticMedia:false,signal,quotaScope}));
 assert.equal(o.requests.length,1);assert.equal(o.completed[0]?.outcome,"UNKNOWN");
 await assert.rejects(provider.initialize({description:"",accessToken:"",totalBytes:3,title:"Valid",privacyStatus:"private",containsSyntheticMedia:false,signal,quotaScope}));
 const abort=new AbortController();abort.abort();
 await assert.rejects(provider.initialize({description:"",accessToken,totalBytes:3,title:"Valid",privacyStatus:"private",containsSyntheticMedia:false,signal:abort.signal,quotaScope}));
 assert.equal(calls,1);assert.equal(o.requests.length,1);
});
test("factory is disabled by default and opt-in construction does not open a connection or dispatch",()=>{
 assert.equal(createConfiguredYoutubeQuotaMeter({} as never,{}),undefined);
 const meter=createConfiguredYoutubeQuotaMeter({} as never,{MEDIAPILOT_YOUTUBE_QUOTA_ENABLED:"1",MEDIAPILOT_YOUTUBE_QUOTA_CONFIG:'{"projectId":"project-test-123"}'});
 assert.ok(meter instanceof YoutubeQuotaMeter);
});
test("operator report validates scope/day before opening, uses Pacific date and always closes without provider calls",async()=>{
 let opens=0,closed=0,seen:unknown;
 const create=async()=>{opens++;return {async report(input:unknown){seen=input;return {googleCloudUsage:null};},async close(){closed++;}};};
 for(const args of [[],["bad",quotaScope.channelProfileId],[quotaScope.workspaceId,quotaScope.channelProfileId,"2026-02-30"]])
 assert.equal((await runYoutubeQuotaCommand(args,create)).status,"FAILED");
 assert.equal(opens,0);
 const result=await runYoutubeQuotaCommand([quotaScope.workspaceId,quotaScope.channelProfileId],create,()=>new Date("2026-06-01T06:59:59Z"));
 assert.equal(result.status,"COMPLETED");assert.deepEqual(seen,{scope:quotaScope,quotaDay:"2026-05-31"});assert.equal(closed,1);
 assert.equal((await runYoutubeQuotaCommand([quotaScope.workspaceId,quotaScope.channelProfileId],async()=>({async report(){throw Error("safe failure");},async close(){closed++;}}))).status,"FAILED");
 assert.equal(closed,2);
});
