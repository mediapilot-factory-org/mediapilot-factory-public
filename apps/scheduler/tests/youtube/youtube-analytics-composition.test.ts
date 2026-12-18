import assert from "node:assert/strict";
import test from "node:test";
import {createYoutubeAnalyticsDailyJob} from "../../src/youtube/youtube-analytics-composition.js";
const scope={workspaceId:"11111111-1111-4111-8111-111111111111",channelProfileId:"22222222-2222-4222-8222-222222222222",batchSize:1};
const tokenKeyRing={activeKeyVersion:"test",keys:{test:Buffer.alloc(32,65).toString("base64url")}};
test("integrated Analytics keeps access predicates while maintenance is OFF",async()=>{
 for(const authorized of [undefined,false]){
  const queries:string[]=[];let providers=0;
  const pool={async query(sql:string){queries.push(sql);return {rows:[],rowCount:0};},
   async connect(){throw Error("No eligible provider or maintenance operation");}} as never;
  const job=createYoutubeAnalyticsDailyJob({pool,tokenKeyRing,
   options:{...scope,...(authorized===undefined?{}:{maintenanceExecutionAuthorized:authorized})},
   fetchImplementation:async()=>{providers++;throw Error("No provider effect authorized");}});
  assert.equal(queries.length,0);
  assert.deepEqual(await job.execute(new AbortController().signal),[]);
  assert.equal(queries.length,1);
  assert.match(queries[0]!,/youtube_analytics_is_authorized/u);
  assert.match(queries[0]!,/youtube_data_erasure_due/u);
  assert.equal(queries.some(sql=>/DELETE|expire_youtube_analytics|erase_youtube_authorized_data|request_youtube_data_erasure/u.test(sql)),false);
  assert.equal(providers,0);
 }
});
test("integrated maintenance is callable only with explicit synthetic authorization and does not collect in maintenance-only mode",async()=>{
 const queries:string[]=[];let providers=0;
 const pool={async query(sql:string){queries.push(sql);return {rows:[],rowCount:0};},
  async connect(){throw Error("Empty synthetic scope must not connect for a provider");}} as never;
 const job=createYoutubeAnalyticsDailyJob({pool,tokenKeyRing,
  options:{...scope,collectEnabled:false,maintenanceExecutionAuthorized:true},
  fetchImplementation:async()=>{providers++;throw Error("Empty synthetic scope has no provider target");}});
 assert.equal(queries.length,0);
 assert.deepEqual(await job.execute(new AbortController().signal),[]);
 assert.equal(queries.length,4);
 assert.match(queries[0]!,/SELECT expire_youtube_analytics/u);
 assert.equal(queries.filter(sql=>sql.includes("SELECT c.id FROM platform_connections c")).length,2);
 assert.equal(queries.filter(sql=>sql.includes('AS "videoId"')).length,1);
 assert.equal(providers,0);
});
