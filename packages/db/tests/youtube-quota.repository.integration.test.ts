import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { createDatabasePool, PostgresYoutubeQuotaStore } from "../src/index.js";
import { parseYoutubeQuotaConfiguration, YoutubeQuotaMeter, youtubeQuotaCharge, pacificQuotaDay, type YoutubeQuotaOperation, type YoutubeQuotaScope } from "@mediapilot/application";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
const source=process.env.DATABASE_URL;
if(!source||process.env.MEDIAPILOT_DB_TESTS!=="1"||process.env.MEDIAPILOT_DB_SEED!=="1"||!new URL(source).pathname.endsWith("_test"))
 throw Error("Quota tests require disposable seeded PostgreSQL.");
const name="youtube_quota_"+process.pid+"_test";
const urlFor=(name:string)=>{const u=new URL(source!);u.pathname="/"+name;return u.toString();};
async function admin(sql:string){const db=new Client({connectionString:urlFor("postgres")});try{await db.connect();await db.query(sql);}finally{await db.end();}}
await admin('DROP DATABASE IF EXISTS "'+name+'"');await admin('CREATE DATABASE "'+name+'"');
const connectionString=urlFor(name),pool=createDatabasePool({connectionString,maxConnections:8});
const a={workspaceId:PILOT_FIXTURES.workspace.id,channelProfileId:PILOT_FIXTURES.channelProfile.id};
const b={workspaceId:randomUUID(),channelProfileId:randomUUID()};
const day="2026-06-01",at=new Date("2026-06-01T12:00:00Z");
const alerts:unknown[]=[];
const store=new PostgresYoutubeQuotaStore(pool,event=>{alerts.push(event);});
const config=()=>parseYoutubeQuotaConfiguration(JSON.stringify({projectId:"quota-"+randomUUID().slice(0,8),budgets:{DATA_API:100}}));
function reservation(conf:ReturnType<typeof config>,scope:YoutubeQuotaScope=a,operation:YoutubeQuotaOperation="videos.update",startedAt=at,requestId=randomUUID()){
 const charge=youtubeQuotaCharge(operation);
 return {...scope,requestId,projectId:conf.projectId,operation,...charge,policyVersion:"youtube-quota-policy.2026-06-03.v1",
 quotaDay:pacificQuotaDay(startedAt),startedAt,budget:conf.budgets[charge.bucket],budgetSource:conf.budgetSources[charge.bucket],thresholds:conf.thresholds};
}
test.before(async()=>{
 await runMigrations({connectionString,direction:"up"});await seedPilotProfile({connectionString});
 await pool.query("INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Synthetic quota workspace',$2,'ACTIVE','UTC')",[b.workspaceId,b.workspaceId]);
 await pool.query(`INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status)
 VALUES($1::uuid,$2::uuid,'Synthetic quota channel',($1::uuid)::text,'Test','fr','UTC','DRAFT')`,[b.channelProfileId,b.workspaceId]);
});
test.after(async()=>{await pool.end();await admin('DROP DATABASE "'+name+'"');});
test("0048 empty rollback/re-upgrade preserves all previous migration checksums and seeded rows",async()=>{
 const before=(await pool.query("SELECT * FROM schema_migrations WHERE name<'0048_youtube_quota' ORDER BY name")).rows;
 const workspaces=(await pool.query("SELECT * FROM workspaces ORDER BY id")).rows;
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0057_production_start_successors");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0056_thumbnail_profile_versions");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0055_explicit_production_start");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0054_editorial_browser_auth");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0053_editorial_review_decisions");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0052_editorial_dossiers");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0051_google_readiness_budget");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0050_youtube_approved_upload_v2");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0049_youtube_authorized_data_erasure");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0048_youtube_quota");
 assert.deepEqual((await runMigrations({connectionString,direction:"up"})).applied,["0048_youtube_quota", "0049_youtube_authorized_data_erasure","0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
 assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE name<'0048_youtube_quota' ORDER BY name")).rows,before);
 assert.deepEqual((await pool.query("SELECT * FROM workspaces ORDER BY id")).rows,workspaces);
});
test("concurrent reservation and replay record a physical attempt exactly once and reject changed identity",async()=>{
 const conf=config(),r=reservation(conf);
 const results=await Promise.all(Array.from({length:12},()=>store.reserve(r)));
 assert.equal(results.filter(x=>x==="RESERVED").length,1);assert.equal(results.filter(x=>x==="EXISTING").length,11);
 assert.equal(Number((await pool.query("SELECT count(*) FROM youtube_quota_requests WHERE request_id=$1",[r.requestId])).rows[0].count),1);
 await assert.rejects(store.reserve({...r,operation:"videos.list",...youtubeQuotaCharge("videos.list")}));
 const report=await store.report({scope:a,configuration:conf,quotaDay:day});
 assert.equal(report.buckets.find(x=>x.bucket==="DATA_API")?.localProjectUnits,50);
});
test("two Workspaces share one project budget and concurrent threshold alerts are durable and unique",async()=>{
 const conf=config(),start=alerts.length;
 const ra=reservation(conf,a),rb=reservation(conf,b),rc=reservation(conf,a);
 await Promise.all([store.reserve(ra),store.reserve(rb),store.reserve(rc)]);
 const report=await store.report({scope:a,configuration:conf,quotaDay:day});
 const usage=report.buckets.find(x=>x.bucket==="DATA_API")!;
 assert.equal(usage.localProjectUnits,150);assert.equal(usage.localScopeUnits,100);assert.equal(usage.budget.status,"EXHAUSTED");
 assert.deepEqual(report.alerts.map(x=>x.threshold).sort((x,y)=>x-y),[80,90,100]);
 assert.equal(alerts.length-start,3);assert.equal(JSON.stringify(report).includes(b.channelProfileId),false);
 assert.equal(JSON.stringify(report).includes(b.workspaceId),false);
 assert.equal(report.googleCloudUsage,null);assert.equal(report.usageBasis,"LOCAL_ESTIMATE");
 const other=await store.report({scope:b,configuration:conf,quotaDay:day});
 assert.equal(other.buckets.find(x=>x.bucket==="DATA_API")?.localScopeUnits,50);
 const again=await store.report({scope:a,configuration:conf,quotaDay:day});assert.deepEqual(again.alerts,report.alerts);
});
test("read-only report separates method costs and counts across shared-project scopes",async()=>{
 const conf=config(),other=config(),mixedDay="2026-06-02",mixedAt=new Date("2026-06-02T12:00:00Z");
 const inputs=[
  reservation(conf,a,"channels.list",mixedAt),reservation(conf,a,"channels.list",mixedAt),
  reservation(conf,a,"videos.update",mixedAt),reservation(conf,b,"videos.list",mixedAt),
  reservation(conf,b,"thumbnails.set",mixedAt),reservation(conf,a,"upload.chunk",mixedAt),
  reservation(conf,a,"upload.probe",mixedAt),reservation(conf,b,"upload.probe",mixedAt),
 ];
 for(const r of inputs)await store.reserve(r);
 await store.reserve(reservation(other,a,"videos.update",mixedAt));
 await store.finish({...a,requestId:inputs[2]!.requestId,outcome:"UNKNOWN",httpStatus:null,finishedAt:mixedAt});
 await store.finish({...b,requestId:inputs[4]!.requestId,outcome:"HTTP_RESPONSE",httpStatus:403,finishedAt:mixedAt});
 type OperationRow={operation:string;bucket:string;costPerRequest:number;unit:string;basis:string;
  localProjectUnits:number|null;localScopeUnits:number;observedProjectRequests:number|null;observedScopeRequests:number;
  reservedRequests:number;unknownRequests:number;httpErrorResponses:number;rateLimitedResponses:number};
 const report=await store.report({scope:a,configuration:conf,quotaDay:mixedDay});
 const operations=(report as unknown as {operations:OperationRow[]}).operations;
 assert.ok(Array.isArray(operations),"Quota report must expose per-operation consumption");
 assert.deepEqual(operations.map(row=>[row.operation,row.costPerRequest,row.localProjectUnits,row.localScopeUnits,
  row.observedProjectRequests,row.observedScopeRequests]),[
  ["channels.list",1,2,2,2,2],["thumbnails.set",50,50,0,1,0],["upload.chunk",1,1,1,1,1],
  ["upload.probe",1,2,1,2,1],["videos.list",1,1,0,1,0],["videos.update",50,50,50,1,1],
 ]);
 const thumbnail=operations.find(row=>row.operation==="thumbnails.set")!;
 assert.equal(thumbnail.bucket,"DATA_API");assert.equal(thumbnail.unit,"QUOTA_UNIT");
 assert.equal(thumbnail.basis,"DOCUMENTED_ESTIMATE");assert.equal(thumbnail.httpErrorResponses,1);
 assert.equal(operations.find(row=>row.operation==="videos.update")?.unknownRequests,1);
 assert.equal(operations.find(row=>row.operation==="upload.probe")?.basis,"TRANSPORT_REQUEST_ONLY");
 assert.equal(report.buckets.find(row=>row.bucket==="DATA_API")?.localProjectUnits,103);
 assert.equal(report.otherProjectRequestsInScope,1);
 assert.equal(JSON.stringify(operations).includes(b.workspaceId),false);
 assert.equal(JSON.stringify(operations).includes(b.channelProfileId),false);
});
test("HTTP errors, uncertain results and abandoned reservations retain conservative consumption without refund",async()=>{
 const conf=config(),one=reservation(conf),two=reservation(conf),three=reservation(conf);
 for(const r of [one,two,three])await store.reserve(r);
 const finishedAt=new Date("2026-06-01T12:01:00Z");
 await store.finish({...a,requestId:one.requestId,outcome:"HTTP_RESPONSE",httpStatus:403,finishedAt});
 await store.finish({...a,requestId:two.requestId,outcome:"UNKNOWN",httpStatus:null,finishedAt});
 await store.finish({...a,requestId:one.requestId,outcome:"HTTP_RESPONSE",httpStatus:403,finishedAt});
 await assert.rejects(store.finish({...a,requestId:one.requestId,outcome:"HTTP_RESPONSE",httpStatus:200,finishedAt}));
 const usage=(await store.report({scope:a,configuration:conf,quotaDay:day})).buckets.find(x=>x.bucket==="DATA_API")!;
 assert.equal(usage.localProjectUnits,150);assert.equal(usage.httpErrorResponses,1);assert.equal(usage.unknownRequests,1);assert.equal(usage.reservedRequests,1);
});
test("a response after Pacific midnight remains charged to its reserved day and the next day has independent thresholds",async()=>{
 const conf=config(),old=reservation(conf,a,"videos.update",new Date("2026-06-01T06:59:59Z"));
 await store.reserve(old);await store.finish({...a,requestId:old.requestId,outcome:"HTTP_RESPONSE",httpStatus:200,finishedAt:new Date("2026-06-01T07:00:01Z")});
 await store.reserve(reservation(conf,a,"videos.update",new Date("2026-06-01T07:00:00Z")));
 const before=await store.report({scope:a,configuration:conf,quotaDay:"2026-05-31"});
 const after=await store.report({scope:a,configuration:conf,quotaDay:day});
 assert.equal(before.buckets.find(x=>x.bucket==="DATA_API")?.localProjectUnits,50);
 assert.equal(after.buckets.find(x=>x.bucket==="DATA_API")?.localProjectUnits,50);
 assert.equal(before.alerts.length,0);assert.equal(after.alerts.length,0);
});
test("foreign Workspace/Channel cannot reserve, finalize or read scoped quota evidence",async()=>{
 const conf=config(),r=reservation(conf);await store.reserve(r);
 const wrong={workspaceId:a.workspaceId,channelProfileId:b.channelProfileId};
 await assert.rejects(store.reserve({...reservation(conf),...wrong}));
 await assert.rejects(store.report({scope:wrong,configuration:conf,quotaDay:day}));
 await assert.rejects(store.finish({...wrong,requestId:r.requestId,outcome:"HTTP_RESPONSE",httpStatus:200,finishedAt:at}));
 assert.equal((await pool.query("SELECT outcome FROM youtube_quota_requests WHERE request_id=$1",[r.requestId])).rows[0].outcome,"RESERVED");
});
test("an unidentified project exposes only unattributed scope estimates, without an invented Google budget",async()=>{
 const conf=parseYoutubeQuotaConfiguration('{"projectId":null}');
 const ra=reservation(conf,a),rb=reservation(conf,b);
 await store.reserve(ra);await store.reserve(rb);
 const report=await store.report({scope:a,configuration:conf,quotaDay:day});
 const usage=report.buckets.find(x=>x.bucket==="DATA_API")!;
 assert.equal(report.projectAssociation,"UNKNOWN");assert.equal(usage.localProjectUnits,null);
 assert.equal(usage.localScopeUnits,50);assert.equal(usage.budget.status,"UNCONFIGURED");assert.equal(report.alerts.length,0);
 assert.deepEqual(report.operations.map(row=>[row.operation,row.localProjectUnits,row.localScopeUnits,
  row.observedProjectRequests,row.observedScopeRequests]),[["videos.update",null,50,null,1]]);
});
test("SQL rejects altered costs, wrong Pacific day and terminal mutation; populated rollback refuses evidence loss",async()=>{
 const conf=config(),r=reservation(conf);await store.reserve(r);
 await assert.rejects(pool.query("UPDATE youtube_quota_requests SET units=0 WHERE request_id=$1",[r.requestId]));
 await assert.rejects(pool.query("DELETE FROM youtube_quota_requests WHERE request_id=$1",[r.requestId]));
 await assert.rejects(pool.query("TRUNCATE youtube_quota_requests"));
 const row=(await pool.query("SELECT * FROM youtube_quota_requests WHERE request_id=$1",[r.requestId])).rows[0];
 for(const change of [{units:1},{quota_day:"2026-05-30"}])
 await assert.rejects(pool.query(`INSERT INTO youtube_quota_requests SELECT (jsonb_populate_record(NULL::youtube_quota_requests,$1::jsonb)).*`,
 [JSON.stringify({...row,request_id:randomUUID(),...change})]));
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0057_production_start_successors");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0056_thumbnail_profile_versions");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0055_explicit_production_start");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0054_editorial_browser_auth");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0053_editorial_review_decisions");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0052_editorial_dossiers");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0051_google_readiness_budget");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0050_youtube_approved_upload_v2");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0049_youtube_authorized_data_erasure");
 await assert.rejects(runMigrations({connectionString,direction:"down"}),/Cannot roll back 0048/);
 await runMigrations({connectionString,direction:"up"});
 assert.equal((await pool.query("SELECT count(*) FROM youtube_quota_requests WHERE request_id=$1",[r.requestId])).rows[0].count,"1");
});
test("real meter plus PostgreSQL does not call the fake provider twice with the same physical request ID",async()=>{
 const conf=config(),requestId=randomUUID();let calls=0;
 const meter=new YoutubeQuotaMeter(store,conf,()=>at,()=>requestId);
 await meter.observe(a,"videos.insert",async()=>{calls++;return {status:429};});
 await assert.rejects(meter.observe(a,"videos.insert",async()=>{calls++;return {status:200};}));
 assert.equal(calls,1);
 const usage=(await store.report({scope:a,configuration:conf,quotaDay:day})).buckets.find(x=>x.bucket==="VIDEOS_INSERT")!;
 assert.equal(usage.localProjectUnits,1);assert.equal(usage.httpErrorResponses,1);
});
