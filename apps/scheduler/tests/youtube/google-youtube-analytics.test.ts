import assert from "node:assert/strict";
import test from "node:test";
import { GoogleYoutubeAnalytics } from "../../src/youtube/google-youtube-analytics.js";
const input={externalChannelId:"UC"+"a".repeat(22),videoId:"abcdefghijk",accessToken:"synthetic-test-token",
  startDate:"2026-10-01",endDate:"2026-10-15",signal:new AbortController().signal};
const header=(name:string,dataType="INTEGER")=>({name,columnType:"METRIC",dataType});
test("analytics uses a bounded exact-channel/video GET with explicit period and minimal metrics",async()=>{
 const provider=new GoogleYoutubeAnalytics((async(url,init)=>{
  const u=new URL(String(url));assert.equal(u.origin,"https://youtubeanalytics.googleapis.com");
  assert.equal(u.pathname,"/v2/reports");assert.equal(u.searchParams.get("ids"),"channel=="+input.externalChannelId);
  assert.equal(u.searchParams.get("filters"),"video=="+input.videoId);
  assert.equal(u.searchParams.get("startDate"),input.startDate);assert.equal(u.searchParams.get("endDate"),input.endDate);
  assert.equal(init?.method,"GET");assert.equal(init?.redirect,"error");
  assert.equal(new Headers(init?.headers).get("authorization"),"Bearer "+input.accessToken);
  assert.ok(!u.toString().includes(input.accessToken));assert.ok(!u.searchParams.has("dimensions"));
  return Response.json({kind:"youtubeAnalytics#resultTable",columnHeaders:[header("views"),header("averageViewDuration","FLOAT")],rows:[[0,12.5]]});
 }) as typeof fetch);
 assert.deepEqual(await provider.collect(input),{views:0,averageViewDuration:12.5});
});
test("empty/omitted rows differs from zeros; partial headers/cells stay unavailable",async()=>{
 for(const rows of [undefined,[]])assert.equal(await new GoogleYoutubeAnalytics((async()=>Response.json({
  kind:"youtubeAnalytics#resultTable",columnHeaders:[header("views")],...(rows?{rows}:{})})) as typeof fetch).collect(input),null);
 for(const row of [[0,null],[0]])assert.deepEqual(await new GoogleYoutubeAnalytics((async()=>Response.json({kind:"youtubeAnalytics#resultTable",
  columnHeaders:[header("views"),header("likes")],rows:[row]})) as typeof fetch).collect(input),{views:0,likes:null});
});
test("malformed, duplicate, unsafe and dimension-bearing responses fail closed",async()=>{
 for(const body of [{},{columnHeaders:[],rows:[[1]]},{columnHeaders:[header("views"),header("views")],rows:[[1,2]]},
  {columnHeaders:[header("views")],rows:[[1],[2]]},{columnHeaders:[header("views")],rows:[["0"]]},
  {columnHeaders:[header("views")],rows:[[-1]]},{columnHeaders:[header("views")],rows:[[1,2]]},
  {columnHeaders:[header("unknown")],rows:[[1]]},{columnHeaders:[{name:"views",columnType:"DIMENSION",dataType:"INTEGER"}],rows:[[1]]}]){
  await assert.rejects(new GoogleYoutubeAnalytics((async()=>Response.json({kind:"youtubeAnalytics#resultTable",...body})) as typeof fetch).collect(input));
 }
});
test("provider/auth/rate-limit failures are redacted and never retried",async()=>{
 for(const [status,code] of [[401,"YOUTUBE_OAUTH_REAUTH_REQUIRED"],[403,"YOUTUBE_ANALYTICS_FORBIDDEN"],
  [429,"YOUTUBE_ANALYTICS_RATE_LIMIT"],[503,"YOUTUBE_ANALYTICS_UNAVAILABLE"]] as const){
  let calls=0;const p=new GoogleYoutubeAnalytics((async()=>{calls++;return new Response(input.accessToken,{status});}) as typeof fetch);
  await assert.rejects(p.collect(input),(e:unknown)=>e instanceof Error&&"code" in e&&e.code===code&&!e.message.includes(input.accessToken));
  assert.equal(calls,1);
 }
 for(const fetcher of [(async()=>{throw new Error(input.accessToken);}) as typeof fetch,
  (async()=>new Response("x".repeat(65537))) as typeof fetch])
  await assert.rejects(new GoogleYoutubeAnalytics(fetcher).collect(input),(e:unknown)=>e instanceof Error&&!e.message.includes(input.accessToken));
});
test("invalid scope identifiers, dates, tokens and cancellation dispatch no request",async()=>{
 let calls=0;const p=new GoogleYoutubeAnalytics((async()=>{calls++;throw new Error("must not call");}) as typeof fetch);
 for(const bad of [{videoId:"../bad"},{externalChannelId:"bad"},{startDate:"2026-02-30"},{accessToken:"with spaces"},
  {signal:AbortSignal.abort()}])await assert.rejects(p.collect({...input,...bad}));
 assert.equal(calls,0);
});
