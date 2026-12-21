import { pinLegacyThumbnailMigrationFixture } from "./helpers/thumbnail-profile-migration-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { CollectYoutubeAnalytics, YoutubeAccessTokenCipher, YOUTUBE_ANALYTICS_REQUIRED_SCOPES } from "@mediapilot/application";
import { createDatabasePool, PostgresYoutubeAnalyticsStore, PostgresYoutubeAccessTokenEnvelopeReader, PostgresYoutubeAuthorizedDataAccess, PostgresYoutubeDataPrivacyRepository } from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import { seedCurrentAuthorityPair } from "./helpers/story-authority-fixture.js";
const source=process.env.DATABASE_URL;
if(!source||process.env.MEDIAPILOT_DB_TESTS!=="1"||process.env.MEDIAPILOT_DB_SEED!=="1"||!new URL(source).pathname.endsWith("_test"))
 throw new Error("Analytics tests require disposable seeded PostgreSQL.");
const name="youtube_analytics_"+process.pid+"_test";
const urlFor=(name:string)=>{const u=new URL(source!);u.pathname="/"+name;return u.toString();};
async function admin(sql:string){const c=new Client({connectionString:urlFor("postgres")});try{await c.connect();await c.query(sql);}finally{await c.end();}}
await admin('DROP DATABASE IF EXISTS "'+name+'"');await admin('CREATE DATABASE "'+name+'"');
const connectionString=urlFor(name);let pool=createDatabasePool({connectionString,maxConnections:8});
const workspaceId=PILOT_FIXTURES.workspace.id,channelProfileId=PILOT_FIXTURES.channelProfile.id,actorId=PILOT_FIXTURES.owner.id;
const keyRing={activeKeyVersion:"test-v1",keys:{"test-v1":Buffer.alloc(32,7).toString("base64url")}};
const cipher=new YoutubeAccessTokenCipher(keyRing),encrypted=cipher.encrypt("synthetic-analytics-test-token");
const channelId="UC"+"a".repeat(22);let store=new PostgresYoutubeAnalyticsStore(pool);
// Keep ordinary synthetic Google copies inside G03's 30-day window as the
// suite ages. Expiry scenarios below still age their rows explicitly in SQL.
const fixtureNow=new Date();
const daysAgo=(days:number)=>new Date(fixtureNow.getTime()-days*86_400_000).toISOString();
const confirmedAt=daysAgo(18),captureDate=daysAgo(2).slice(0,10),nextCaptureDate=daysAgo(1).slice(0,10);

let frozen:Awaited<ReturnType<typeof seedCurrentAuthorityPair>>;
test.before(async()=>{
 await runMigrations({connectionString,direction:"up"});await seedPilotProfile({connectionString});
 await pool.query("UPDATE channel_profiles SET status='ACTIVE' WHERE id=$1",[channelProfileId]);
 frozen=await seedCurrentAuthorityPair(pool,{workspaceId,channelProfileId,actorId,strategyVersionId:randomUUID(),templateVersionId:randomUUID(),versionNumber:1});
});
test.after(async()=>{await pool.end();await admin('DROP DATABASE "'+name+'"');});
test("0047 rollback/re-upgrade preserves prior data and immutable migration checksums",async()=>{
 const before=(await pool.query("SELECT to_jsonb(w) AS row FROM workspaces w ORDER BY id")).rows;
 const ledger=(await pool.query("SELECT * FROM schema_migrations WHERE name<'0047_youtube_analytics' ORDER BY name")).rows;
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
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0047_youtube_analytics");
 assert.equal((await pool.query("SELECT to_regclass('analytics_snapshots') AS name")).rows[0].name,null);
 assert.deepEqual((await runMigrations({connectionString,direction:"up"})).applied,["0047_youtube_analytics","0048_youtube_quota","0049_youtube_authorized_data_erasure","0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
 assert.deepEqual((await pool.query("SELECT to_jsonb(w) AS row FROM workspaces w ORDER BY id")).rows,before);
 assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE name<'0047_youtube_analytics' ORDER BY name")).rows,ledger);
});
test("G03 permits empty privacy-table truncation but retains all populated proof guards",async()=>{
 const probeName="youtube_privacy_truncate_"+process.pid+"_test";
 await admin('CREATE DATABASE "'+probeName+'"');
 const probe=createDatabasePool({connectionString:urlFor(probeName),maxConnections:1});
 try{
  await runMigrations({connectionString:urlFor(probeName),direction:"up"});
  assert.equal((await probe.query("SELECT count(*) FROM youtube_data_erasure_requests")).rows[0].count,"0");
  assert.equal((await probe.query("SELECT count(*) FROM youtube_analytics_authorizations")).rows[0].count,"0");
  await probe.query("TRUNCATE youtube_analytics_authorizations");
  await probe.query("TRUNCATE youtube_data_erasure_requests CASCADE");
 }finally{await probe.end();await admin('DROP DATABASE "'+probeName+'"');}
});
/** Synthetic upstream confirmed checkpoints only; all analytics writes below use normal triggers. */
async function fixture(options:{review?:boolean;decision?:"APPROVE"|"REJECT";analyticsConsent?:boolean;workspaceId?:string;channelProfileId?:string}={}){
 const workspaceId=options.workspaceId??PILOT_FIXTURES.workspace.id,channelProfileId=options.channelProfileId??PILOT_FIXTURES.channelProfile.id;
 const authority=options.workspaceId||options.channelProfileId
  ? await seedCurrentAuthorityPair(pool,{workspaceId,channelProfileId,actorId,strategyVersionId:randomUUID(),templateVersionId:randomUUID(),versionNumber:1})
  : frozen;
 const publicationId=randomUUID(),productionId=randomUUID(),storyId=randomUUID(),connectionId=randomUUID(),artifactId=randomUUID();
 const client=await pool.connect();try{
 await client.query("BEGIN");await client.query("SET LOCAL session_replication_role=replica");
 await client.query(`INSERT INTO stories SELECT (jsonb_populate_record(NULL::stories,to_jsonb(s)||$2::jsonb)).*
  FROM stories s WHERE id=$1`,[PILOT_FIXTURES.story.id,JSON.stringify({id:storyId,workspace_id:workspaceId,channel_profile_id:channelProfileId,topic_candidate_id:null,status:"APPROVED",approved_by:actorId,
  approved_at:confirmedAt,frozen_strategy_version_id:authority.strategy.strategyVersionId,frozen_template_version_id:authority.template.templateVersionId})]);
 await client.query(`INSERT INTO production_runs(id,workspace_id,story_id,channel_profile_id,format_type,status,strategy_version_id,template_version_id,requested_by,workflow_run_id)
 VALUES($1,$2,$3,$4,'YOUTUBE_LONG','COMPLETED',$5,$6,$7,$8)`,
 [productionId,workspaceId,storyId,channelProfileId,authority.strategy.strategyVersionId,authority.template.templateVersionId,actorId,randomUUID()]);
 await pinLegacyThumbnailMigrationFixture(client, productionId);
 await client.query(`INSERT INTO platform_connections(id,workspace_id,channel_profile_id,platform,external_channel_id,access_token_ciphertext,
  access_token_key_version,access_token_iv,access_token_auth_tag,scopes,token_expires_at,status)
 VALUES($1,$2,$3,'YOUTUBE',$4,$5,$6,$7,$8,$9,'2099-01-01','ACTIVE')`,
 [connectionId,workspaceId,channelProfileId,"UC"+connectionId.replaceAll("-","").slice(0,22),
  Buffer.from(encrypted.ciphertext,"base64url"),encrypted.keyVersion,Buffer.from(encrypted.iv,"base64url"),
  Buffer.from(encrypted.authTag,"base64url"),JSON.stringify(YOUTUBE_ANALYTICS_REQUIRED_SCOPES)]);
 const externalChannelId="UC"+connectionId.replaceAll("-","").slice(0,22),videoId=publicationId.replaceAll("-","").slice(0,11);
 await client.query(`INSERT INTO artifacts(id,workspace_id,production_run_id,artifact_type,object_key,mime_type,size_bytes,sha256,status,created_at,ready_at,metadata)
 VALUES($1,$2,$3,'VIDEO_MASTER',$4,'video/mp4',1000,$5,'READY','${confirmedAt}','${confirmedAt}',$6)`,
 [artifactId,workspaceId,productionId,"test/"+artifactId,"a".repeat(64),
  {artifactId,generationKey:"render-video.v1:synthetic-test",scriptVersionId:randomUUID(),voiceConfigVersion:"test-v1"}]);
 await client.query(`INSERT INTO publications(id,workspace_id,production_run_id,story_id,channel_profile_id,platform_connection_id,artifact_id,
 external_channel_id,title,external_video_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'Synthetic test checkpoint',$9)`,
 [publicationId,workspaceId,productionId,storyId,channelProfileId,connectionId,artifactId,externalChannelId,videoId]);
 await client.query(`INSERT INTO publication_attempts(id,publication_id,step_run_id,idempotency_key,status,external_video_id,
 confirmed_channel_id,confirmed_privacy_status,started_at,finished_at,updated_at)
 VALUES($1,$2,$3,$4,'CONFIRMED',$5,$6,'private','${confirmedAt}','${confirmedAt}','${confirmedAt}')`,
 [randomUUID(),publicationId,randomUUID(),"youtube-upload.v1:"+publicationId.replaceAll("-","").padEnd(64,"a"),videoId,externalChannelId]);
 if(options.review!==false)await client.query(`INSERT INTO production_review_decisions(id,workspace_id,production_run_id,workflow_run_id,reviewer_id,decision,decision_snapshot,quality_control_report)
 SELECT $1::text,$2::uuid,id,workflow_run_id,$3::uuid,$5::text,
 jsonb_build_object('schemaVersion','production-review-decision.v1','decisionId',$1::text,
 'workspaceId',($2::uuid)::text,'productionRunId',id::text,'workflowRunId',workflow_run_id::text,
 'reviewerId',($3::uuid)::text,'decision',$5::text,'qualityControlInputHash',repeat('a',64),
 'thumbnailSelection',CASE WHEN $5='APPROVE' THEN '{}'::jsonb ELSE 'null'::jsonb END),'{}'
 FROM production_runs WHERE id=$4`,
 ["review-"+publicationId,workspaceId,actorId,productionId,options.decision??"APPROVE"]);
 await client.query("COMMIT");
 if(options.analyticsConsent!==false){
  await pool.query("SELECT authorize_youtube_analytics($1,$2,$3,$4,$5,$6,$7)",[workspaceId,channelProfileId,connectionId,publicationId,actorId,"Synthetic authorized S11 test metrics","fixture-only-policy"]);
  await pool.query("UPDATE youtube_analytics_authorizations SET checked_at=clock_timestamp() WHERE publication_id=$1",[publicationId]);
 }
 return {publicationId,connectionId,productionId,videoId,externalChannelId};
 }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
}
const metrics={views:0,estimatedMinutesWatched:12.5,averageViewDuration:30,averageViewPercentage:50,likes:0,comments:1,subscribersGained:0};
function collector(provider:{collect:(input:unknown)=>Promise<typeof metrics|null|Partial<typeof metrics>>}){
 return new CollectYoutubeAnalytics(store,new PostgresYoutubeAccessTokenEnvelopeReader(pool,false,YOUTUBE_ANALYTICS_REQUIRED_SCOPES),
  cipher,provider,()=>new Date(fixtureNow));
}
function request(publicationId:string,requestedDate=captureDate){return {workspaceId,channelProfileId,publicationId,captureDate:requestedDate,signal:new AbortController().signal};}
test("PLATFORM trace admission preserves provider states and rejects unrelated operations",async()=>{
 const id=randomUUID();
 for(const overrides of [{operation:"unrelated.operation"},{providerName:"unrelated-provider"},{modelName:null},{status:"SUCCEEDED"}]) {
 await assert.rejects(pool.query(`INSERT INTO provider_runs(id,workspace_id,provider_type,provider_name,model_name,operation,request_fingerprint,status,metadata,started_at)
 VALUES($1,$2,'PLATFORM',$3,$7,$4,$5,$6,'{}',now())`,
 [id,workspaceId,"providerName" in overrides?overrides.providerName:"google-youtube","operation" in overrides?overrides.operation:"youtube.analytics.collect","a".repeat(64),"status" in overrides?overrides.status:"STARTED","modelName" in overrides?overrides.modelName:"analytics-v2"]));
 }
});
test("nominal persistence, competing delivery and replay create one immutable exact-bound snapshot",async()=>{
 const f=await fixture();let calls=0;
 const job=collector({async collect(input){calls++;assert.equal((input as {videoId:string}).videoId,f.videoId);await new Promise(r=>setTimeout(r,30));return metrics;}});
 const results=await Promise.all([job.execute(request(f.publicationId)),job.execute(request(f.publicationId))]);
 assert.ok(results.some(r=>r.status==="COLLECTED"));assert.equal(calls,1);
 assert.equal((await job.execute(request(f.publicationId))).status,"COLLECTED");assert.equal(calls,1);
 const s=(await pool.query("SELECT * FROM analytics_snapshots WHERE publication_id=$1",[f.publicationId])).rows;
 assert.equal(s.length,1);assert.equal(s[0].views,"0");assert.equal(s[0].impressions,null);assert.equal(s[0].ctr,null);
 assert.equal(s[0].workspace_id,workspaceId);assert.equal(s[0].channel_profile_id,channelProfileId);
 assert.equal(s[0].schema_version,"youtube-analytics-snapshot.v1");assert.equal(s[0].external_video_id,f.videoId);
 await assert.rejects(pool.query("UPDATE analytics_snapshots SET views=99 WHERE id=$1",[s[0].id]));
 await assert.rejects(pool.query("DELETE FROM analytics_snapshots WHERE id=$1",[s[0].id]));
 await assert.rejects(pool.query("TRUNCATE analytics_snapshots CASCADE"));
 assert.equal(Number((await pool.query("SELECT count(*) FROM provider_runs WHERE provider_type='PLATFORM' AND metadata->>'publicationId'=$1",[f.publicationId])).rows[0].count),1);
 assert.equal(Number((await pool.query("SELECT count(*) FROM audit_logs WHERE action='YOUTUBE_ANALYTICS_CAPTURED' AND resource_id=$1",[f.publicationId])).rows[0].count),1);
});
test("empty and partial reports persist NULL, real zero and distinct availability",async()=>{
 for(const [data,status] of [[null,"NO_DATA"],[{views:0},"PARTIAL"]] as const){
 const f=await fixture(),job=collector({async collect(){return data;}});
 assert.equal((await job.execute(request(f.publicationId))).status,status);
 const row=(await pool.query("SELECT * FROM analytics_snapshots WHERE publication_id=$1",[f.publicationId])).rows[0];
 assert.equal(row.views,data===null?null:"0");assert.equal(row.comments,null);assert.equal(row.availability,status);
 }
});
test("provider failure is durable and redacted without a fabricated snapshot or blind retry",async()=>{
 const f=await fixture();let calls=0;const job=collector({async collect(){calls++;throw new Error("synthetic-secret-do-not-store");}});
 assert.equal((await job.execute(request(f.publicationId))).status,"FAILED");
 assert.equal((await job.execute(request(f.publicationId))).status,"FAILED");assert.equal(calls,1);
 assert.equal(Number((await pool.query("SELECT count(*) FROM analytics_snapshots WHERE publication_id=$1",[f.publicationId])).rows[0].count),0);
 assert.ok(!JSON.stringify((await pool.query("SELECT * FROM youtube_analytics_collections WHERE publication_id=$1",[f.publicationId])).rows).includes("synthetic-secret"));
});
test("scope/expiry failures and foreign Workspace/Channel never dispatch provider calls",async()=>{
 const f=await fixture();let calls=0;const job=collector({async collect(){calls++;return metrics;}});
 for(const input of [{...request(f.publicationId),workspaceId:randomUUID()},{...request(f.publicationId),channelProfileId:randomUUID()}])
 assert.equal((await job.execute(input)).status,"NOT_ELIGIBLE");
 await pool.query("UPDATE platform_connections SET scopes=$2::jsonb WHERE id=$1",[f.connectionId,JSON.stringify(["https://www.googleapis.com/auth/youtube.upload"])]);
 const result=await job.execute(request(f.publicationId));assert.equal(result.status,"FAILED");assert.equal(result.errorCode,"YOUTUBE_OAUTH_REAUTH_REQUIRED");assert.equal(calls,0);
 await pool.query("UPDATE platform_connections SET scopes=$2::jsonb,token_expires_at='2020-01-01' WHERE id=$1",[f.connectionId,JSON.stringify(YOUTUBE_ANALYTICS_REQUIRED_SCOPES)]);
 assert.equal((await job.execute(request(f.publicationId,nextCaptureDate))).status,"FAILED");assert.equal(calls,0);
});
test("daily discovery excludes captured rows before batch limit and does nothing for no eligible videos",async()=>{
 const a=await fixture(),b=await fixture();const job=collector({async collect(){return metrics;}});
 await job.execute(request(a.publicationId));
 const candidates=await store.listEligible({workspaceId,channelProfileId,captureDate,batchSize:1});
 assert.ok(!candidates.some(x=>x.publicationId===a.publicationId));assert.ok(candidates.some(x=>x.publicationId===b.publicationId));
 assert.deepEqual(await store.listEligible({workspaceId:randomUUID(),channelProfileId,captureDate,batchSize:1}),[]);
 assert.ok((await store.listEligible({workspaceId,channelProfileId,captureDate:nextCaptureDate,batchSize:100})).some(x=>x.publicationId===a.publicationId));
});
test("SQL rejects a foreign analytics binding and rollback refuses to erase captured history",async()=>{
 const a=await fixture();
 assert.equal((await collector({async collect(){return metrics;}}).execute(request(a.publicationId))).status,"COLLECTED");
 const s=(await pool.query("SELECT * FROM analytics_snapshots WHERE publication_id=$1",[a.publicationId])).rows[0];
 assert.ok(s);
 await assert.rejects(pool.query(`INSERT INTO analytics_snapshots SELECT (jsonb_populate_record(NULL::analytics_snapshots,$1::jsonb)).*`,
 [JSON.stringify({...s,id:randomUUID(),workspace_id:randomUUID(),collection_id:randomUUID()})]));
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
 try {await assert.rejects(runMigrations({connectionString,direction:"down"}));}
 finally {await runMigrations({connectionString,direction:"up"});}
 assert.ok(Number((await pool.query("SELECT count(*) FROM analytics_snapshots")).rows[0].count)>0);
});

test("a completed production without exact human APPROVE cannot enter analytics or dispatch a provider",async()=>{
 for(const options of [{review:false},{decision:"REJECT" as const}]) {
 const a=await fixture(options);let calls=0;
 const job=collector({async collect(){calls++;return metrics;}});
 assert.equal((await job.execute(request(a.publicationId))).status,"NOT_ELIGIBLE");assert.equal(calls,0);
 assert.equal(Number((await pool.query("SELECT count(*) FROM youtube_analytics_collections WHERE publication_id=$1",[a.publicationId])).rows[0].count),0);
 }
});
test("stale STARTED collection after session loss is recovered once and committed captures replay without I/O",async()=>{
 const a=await fixture(),providerRunId=randomUUID(),collectionId=randomUUID();
 await pool.query(`INSERT INTO provider_runs(id,workspace_id,provider_type,provider_name,model_name,operation,request_fingerprint,status,metadata,started_at)
 VALUES($1,$2,'PLATFORM','google-youtube','analytics-v2','youtube.analytics.collect',$3,'STARTED','{}','${captureDate}T00:00:00Z')`,
 [providerRunId,workspaceId,"e".repeat(64)]);
 await pool.query(`INSERT INTO youtube_analytics_collections(id,workspace_id,channel_profile_id,publication_id,capture_date,status,provider_run_id)
 VALUES($1,$2,$3,$4,'${captureDate}','STARTED',$5)`,[collectionId,workspaceId,channelProfileId,a.publicationId,providerRunId]);
 let calls=0;const job=collector({async collect(){calls++;return metrics;}});
 assert.equal((await job.execute(request(a.publicationId))).status,"COLLECTED");
 assert.equal((await pool.query("SELECT status FROM provider_runs WHERE id=$1",[providerRunId])).rows[0].status,"UNKNOWN");
 assert.equal((await job.execute(request(a.publicationId))).status,"COLLECTED");assert.equal(calls,1);
 assert.equal(Number((await pool.query("SELECT count(*) FROM analytics_snapshots WHERE publication_id=$1",[a.publicationId])).rows[0].count),1);
 assert.equal(Number((await pool.query("SELECT count(*) FROM youtube_analytics_collections WHERE publication_id=$1",[a.publicationId])).rows[0].count),1);
});


/** Synthetic upstream transport only, matching existing S11 integration fixtures.
 * Erasure, receipt and negative mutations below run with all normal guards enabled. */
async function seedPrivacyCopies(f:Awaited<ReturnType<typeof fixture>>,state:"CONFIRMED"|"UNKNOWN"|"UPLOADED"|"FAILED"|"STARTED"="CONFIRMED"){
 const client=await pool.connect(),sessionId=randomUUID(),approvalId=randomUUID();
 try{
  await client.query("BEGIN");await client.query("SET LOCAL session_replication_role=replica");
  const row=(await client.query(`SELECT p.*,production.workflow_run_id,a.id AS attempt_id,a.step_run_id,artifact.object_key
   FROM publications p JOIN production_runs production ON production.id=p.production_run_id
   JOIN publication_attempts a ON a.publication_id=p.id JOIN artifacts artifact ON artifact.id=p.artifact_id WHERE p.id=$1`,[f.publicationId])).rows[0];
  const confirmed=state==="CONFIRMED",uploaded=confirmed||state==="UPLOADED",failed=state==="FAILED";
  await client.query(`INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,current_stage,correlation_id,created_at,started_at)
   VALUES($1,$2,$3,$4,'RUNNING','platform.upload',$5,'${confirmedAt}','${confirmedAt}')`,[row.workflow_run_id,workspaceId,randomUUID(),f.productionId,randomUUID()]);
  await client.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,attempt_count,max_attempts,input_ref,output_ref,error_details,created_at,started_at,finished_at)
   VALUES($1,$2,'platform.upload',$3,1,1,$4,$5,$6,'${confirmedAt}',$7,$7)`,
   [row.step_run_id,row.workflow_run_id,confirmed?"SUCCEEDED":"BLOCKED",
    {s11PrivateUploadAuthorization:{platformConnectionId:f.connectionId,externalChannelId:f.externalChannelId,authorizationHash:"d".repeat(64)}},
    uploaded?{status:"CONFIRMED",videoId:f.videoId,privacyStatus:"private"}:null,
    {remoteVideo:f.videoId},confirmed?confirmedAt:null]);
  await client.query("UPDATE artifacts SET metadata=metadata||$2::jsonb WHERE id=$1",[row.artifact_id,JSON.stringify({storageArtifactId:"final-media-video-v1"})]);
  await client.query(`INSERT INTO youtube_resumable_upload_sessions(id,step_run_id,workspace_id,production_run_id,artifact_id,platform_connection_id,
   object_key,artifact_sha256,total_bytes,next_byte_offset,status,external_video_id,created_at,updated_at,terminal_at,
   session_uri_ciphertext,session_uri_key_version,session_uri_iv,session_uri_auth_tag)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,1000,$9,$10,$11,'${confirmedAt}','${confirmedAt}',$12,$13,$14,$15,$16)`,
   [sessionId,row.step_run_id,workspaceId,f.productionId,row.artifact_id,f.connectionId,row.object_key,"a".repeat(64),
    uploaded?1000:failed?0:500,uploaded?"COMPLETED":failed?"FAILED":state==="STARTED"?"ACTIVE":"RESULT_UNKNOWN",uploaded?f.videoId:null,
    uploaded||failed?confirmedAt:null,uploaded||failed?null:Buffer.from("synthetic-private-session"),
    uploaded||failed?null:"test-v1",uploaded||failed?null:Buffer.alloc(12,1),uploaded||failed?null:Buffer.alloc(16,2)]);
  await client.query(`UPDATE publication_attempts SET status=$2,resumable_session_ref=$3,bytes_uploaded=$4,
   external_video_id=$5,confirmed_channel_id=$6,confirmed_privacy_status=$7,finished_at=$8,error_code=$9 WHERE id=$1`,
   [row.attempt_id,state,sessionId,uploaded?1000:failed?0:500,uploaded?f.videoId:null,confirmed?f.externalChannelId:null,
    confirmed?"private":null,confirmed||failed?confirmedAt:null,failed?"YOUTUBE_UPLOAD_FAILED":null]);
  if(!uploaded)await client.query("UPDATE publications SET external_video_id=NULL WHERE id=$1",[f.publicationId]);
  if(confirmed){
   const script=randomUUID(),approvedAt=confirmedAt;
   const snapshot={schemaVersion:"youtube-metadata-approval.v1",id:approvalId,workspaceId,productionRunId:f.productionId,storyId:row.story_id,
    scriptVersionId:script,scriptOutputHash:"a".repeat(64),approvedBy:actorId,approvedAt,contentHash:"b".repeat(64),metadata:{}};
   await client.query(`INSERT INTO youtube_metadata_approvals(id,workspace_id,production_run_id,story_id,script_version_id,script_output_hash,
    approved_by,approved_at,content_hash,approval_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [approvalId,workspaceId,f.productionId,row.story_id,script,"a".repeat(64),actorId,approvedAt,"b".repeat(64),snapshot]);
   await client.query(`INSERT INTO youtube_video_details_checkpoints(publication_id,upload_attempt_id,approval_id,operation_key,png_sha256,renderer,
    selection_hash,publication_rights_id,publication_rights_hash,phase,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'synthetic-test',$5,$6,$5,'CONFIRMED','${confirmedAt}','${confirmedAt}')`,
    [f.publicationId,row.attempt_id,approvalId,"youtube-video-details.v1:"+"c".repeat(64),"e".repeat(64),"g03-own-rights-"+f.publicationId]);
  }
  for(const [action,type,id,summary] of [
   ["YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED","PUBLICATION_ATTEMPT",row.attempt_id,{videoId:f.videoId,channelId:f.externalChannelId,decisionHash:"f".repeat(64)}],
   ["S11_PRIVATE_UPLOAD_AUTHORIZED","STEP_RUN",row.step_run_id,{externalChannelId:f.externalChannelId,authorizationHash:"d".repeat(64)}],
   ["YOUTUBE_CHANNEL_CONNECTION_VERIFIED","PLATFORM_CONNECTION",f.connectionId,{externalChannelId:f.externalChannelId,scopes:YOUTUBE_ANALYTICS_REQUIRED_SCOPES}]
  ] as const)await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
   VALUES($1,$2,'SYSTEM','synthetic-fixture',$3,$4,$5,$6)`,[randomUUID(),workspaceId,action,type,id,summary]);
  await client.query("COMMIT");return {attemptId:row.attempt_id as string,stepId:row.step_run_id as string,sessionId,artifactId:row.artifact_id as string,approvalId};
 }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
}
test("G03 owner withdrawal erases Google copies, retains internal attempt and permanently fences the connection",async()=>{
 // Exercise the canonical runner on the Google data captured by the preceding
 // scenarios, before creating any irreversible privacy state.
 const prior=(await pool.query("SELECT id,external_video_id FROM publications ORDER BY id")).rows;
 const priorSnapshots=(await pool.query("SELECT to_jsonb(s) AS data FROM analytics_snapshots s ORDER BY id")).rows;
 assert.ok(prior.length>0);assert.ok(priorSnapshots.length>0);
 for(let cycle=0;cycle<2;cycle++){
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
  assert.deepEqual((await runMigrations({connectionString,direction:"up"})).applied,["0049_youtube_authorized_data_erasure","0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
  assert.deepEqual((await pool.query("SELECT id,external_video_id FROM publications ORDER BY id")).rows,prior);
  assert.deepEqual((await pool.query("SELECT to_jsonb(s) AS data FROM analytics_snapshots s ORDER BY id")).rows,priorSnapshots);
  assert.equal((await pool.query("SELECT count(*) FROM youtube_analytics_authorizations")).rows[0].count,"0");
 }
 // Superseded traces and abandoned STARTED requests have their own deadline.
 const fresh=await fixture();
 await pool.query("SELECT authorize_youtube_analytics($1,$2,$3,$4,$5,$6,$7)",[workspaceId,channelProfileId,fresh.connectionId,fresh.publicationId,actorId,"Synthetic fresh metrics","fixture-only-policy"]);
 await pool.query("UPDATE youtube_analytics_authorizations SET checked_at=clock_timestamp() WHERE publication_id=$1",[fresh.publicationId]);
 await collector({async collect(){return metrics;}}).execute(request(fresh.publicationId));
 const freshBefore=(await pool.query("SELECT to_jsonb(s) AS data FROM analytics_snapshots s WHERE publication_id=$1",[fresh.publicationId])).rows;
 const privacyBeforeTruncate=(await pool.query("SELECT to_jsonb(a) AS data FROM youtube_analytics_authorizations a ORDER BY publication_id")).rows;
 assert.ok(privacyBeforeTruncate.length>0);
 assert.equal((await pool.query("SELECT count(*) FROM youtube_data_erasure_requests")).rows[0].count,"0");
 await assert.rejects(pool.query("TRUNCATE youtube_analytics_authorizations"),/G03 privacy receipts/);
 const shadow=await pool.connect();try{
  await shadow.query("BEGIN");await shadow.query("SET LOCAL search_path=pg_temp,public");
  await shadow.query("CREATE TEMP TABLE youtube_analytics_authorizations(publication_id uuid)");
  await shadow.query("CREATE TEMP TABLE youtube_data_erasure_requests(id uuid)");
  await assert.rejects(shadow.query("TRUNCATE public.youtube_analytics_authorizations"),/G03 privacy receipts/);
 }finally{await shadow.query("ROLLBACK");shadow.release();}

 // Empty receipt parent plus CASCADE must not erase an existing consent/proof.
 await assert.rejects(pool.query("TRUNCATE youtube_data_erasure_requests CASCADE"),/G03 privacy receipts/);
 assert.deepEqual((await pool.query("SELECT to_jsonb(a) AS data FROM youtube_analytics_authorizations a ORDER BY publication_id")).rows,privacyBeforeTruncate);

 const history=await fixture(),collectionId=randomUUID(),providerIds=[randomUUID(),randomUUID()];
 const seed=await pool.connect();try{
  await seed.query("BEGIN");await seed.query("SET LOCAL session_replication_role=replica");
  for(const [i,id] of providerIds.entries())await seed.query(`INSERT INTO provider_runs(id,workspace_id,provider_type,provider_name,model_name,operation,request_fingerprint,status,metadata,started_at,finished_at,latency_ms,cost_estimate_minor,error_classification,error_code)
   VALUES($1,$2,'PLATFORM','google-youtube','analytics-v2','youtube.analytics.collect',$3,$4,$5,clock_timestamp()-interval '721 hours',$6,$7,$7,$8,$9)`,
   [id,workspaceId,"f".repeat(64),i===0?"UNKNOWN":"STARTED",{publicationId:history.publicationId,captureDate,videoId:history.videoId,externalChannelId:history.externalChannelId},
    i===0?new Date():null,i===0?0:null,i===0?"UNKNOWN_RESULT":null,i===0?"YOUTUBE_ANALYTICS_UNAVAILABLE":null]);
  for(const id of providerIds)await seed.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
   VALUES($1,$2,'SYSTEM','synthetic-fixture','YOUTUBE_ANALYTICS_CAPTURED','PROVIDER_RUN',$3,$4)`,[randomUUID(),workspaceId,id,{videoId:history.videoId,externalChannelId:history.externalChannelId}]);
  await seed.query(`INSERT INTO youtube_analytics_collections(id,workspace_id,channel_profile_id,publication_id,capture_date,status,provider_run_id)
   VALUES($1,$2,$3,$4,'${captureDate}','STARTED',$5)`,[collectionId,workspaceId,channelProfileId,history.publicationId,providerIds[1]]);
  await seed.query("COMMIT");
 }catch(error){await seed.query("ROLLBACK");throw error;}finally{seed.release();}
 await pool.query("SELECT expire_youtube_analytics($1,$2)",[workspaceId,channelProfileId]);
 const oldTraces=(await pool.query("SELECT status,metadata,request_fingerprint,google_data_erased_at FROM provider_runs WHERE id=ANY($1::uuid[]) ORDER BY status",[providerIds])).rows;
 assert.deepEqual(oldTraces.map(r=>r.status),["STARTED","UNKNOWN"]);
 for(const row of oldTraces){assert.deepEqual(row.metadata,{publicationId:history.publicationId,captureDate});assert.equal(row.request_fingerprint,null);assert.ok(row.google_data_erased_at);}
 await assert.rejects(pool.query("UPDATE provider_runs SET metadata=$2 WHERE id=$1",[providerIds[0],{videoId:history.videoId}]));
 await assert.rejects(pool.query("UPDATE provider_runs SET status='SUCCEEDED',finished_at=clock_timestamp(),input_units=1,output_units=1,latency_ms=0,cost_estimate_minor=0 WHERE id=$1",[providerIds[1]]));
 for(const summary of [null,{videoId:history.videoId}])await assert.rejects(pool.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
  VALUES($1,$2,'SYSTEM','late-provider','YOUTUBE_ANALYTICS_CAPTURED','PROVIDER_RUN',$3,$4)`,[randomUUID(),workspaceId,providerIds[0],summary]));
 assert.equal((await pool.query("SELECT status FROM platform_connections WHERE id=$1",[history.connectionId])).rows[0].status,"ACTIVE");
 assert.equal((await pool.query("SELECT count(*) FROM youtube_data_erasure_requests")).rows[0].count,"0");
 assert.equal((await pool.query("SELECT count(*) FROM youtube_analytics_collections WHERE google_data_erased_at IS NOT NULL")).rows[0].count,"0");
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
 await assert.rejects(runMigrations({connectionString,direction:"down"}),/G03.*irreversible/);
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_DELETION',clock_timestamp())",[workspaceId,channelProfileId,history.connectionId,actorId]);
 await pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,history.connectionId]);
 const receiptsBeforeTruncate=(await pool.query("SELECT to_jsonb(r) AS data FROM youtube_data_erasure_requests r ORDER BY id")).rows;
 assert.ok(receiptsBeforeTruncate.length>0);
 await assert.rejects(pool.query("TRUNCATE youtube_data_erasure_requests CASCADE"),/G03 privacy receipts/);
 await assert.rejects(pool.query("TRUNCATE platform_connections CASCADE"),/G03/);
 assert.deepEqual((await pool.query("SELECT to_jsonb(r) AS data FROM youtube_data_erasure_requests r ORDER BY id")).rows,receiptsBeforeTruncate);

 const receiptsBeforeSweep=(await pool.query("SELECT id,after_summary FROM audit_logs WHERE resource_id=ANY($1::text[]) ORDER BY id",[providerIds])).rows;
 await pool.query("SELECT expire_youtube_analytics($1,$2)",[workspaceId,channelProfileId]);
 assert.deepEqual((await pool.query("SELECT id,after_summary FROM audit_logs WHERE resource_id=ANY($1::text[]) ORDER BY id",[providerIds])).rows,receiptsBeforeSweep);

 assert.deepEqual((await pool.query("SELECT to_jsonb(s) AS data FROM analytics_snapshots s WHERE publication_id=$1",[fresh.publicationId])).rows,freshBefore);

 let accessFence=new PostgresYoutubeAuthorizedDataAccess(pool);
 let unauthorizedDispatches=0;
 const expectAnalyticsBlocked=async(f:{connectionId:string;publicationId:string})=>{
  await assert.rejects(accessFence.withAccess({workspaceId,channelProfileId,platformConnectionId:f.connectionId,analyticsPublicationId:f.publicationId},async()=>{
   unauthorizedDispatches++;return 1;
  }),{code:"YOUTUBE_DATA_ACCESS_BLOCKED"});
 };
 const retention=await fixture({analyticsConsent:false});
 await expectAnalyticsBlocked(retention);
 await assert.rejects(pool.query(`INSERT INTO youtube_analytics_collections(id,workspace_id,channel_profile_id,publication_id,capture_date,status)
  VALUES($1,$2,$3,$4,'${captureDate}','STARTED')`,[randomUUID(),workspaceId,channelProfileId,retention.publicationId]));
 await pool.query("SELECT authorize_youtube_analytics($1,$2,$3,$4,$5,$6,$7)",[workspaceId,channelProfileId,retention.connectionId,retention.publicationId,actorId,"Synthetic retention boundary","fixture-only-policy"]);
 await expectAnalyticsBlocked(retention);
 assert.equal(unauthorizedDispatches,0);
 assert.equal((await pool.query("SELECT youtube_analytics_is_authorized($1) AS allowed",[retention.publicationId])).rows[0].allowed,false);
 await pool.query("UPDATE youtube_analytics_authorizations SET checked_at=clock_timestamp() WHERE publication_id=$1",[retention.publicationId]);
 const checks=(await pool.query(`SELECT youtube_analytics_is_authorized(publication_id,checked_at+interval '720 hours'-interval '1 microsecond') AS before,
 youtube_analytics_is_authorized(publication_id,checked_at+interval '720 hours') AS boundary FROM youtube_analytics_authorizations WHERE publication_id=$1`,[retention.publicationId])).rows[0];
 assert.equal(checks.before,true);assert.equal(checks.boundary,false);
 await accessFence.withAccess({workspaceId,channelProfileId,platformConnectionId:retention.connectionId,analyticsPublicationId:retention.publicationId},async()=>1);
 const expiredCheck=await fixture();
 await pool.query("SELECT authorize_youtube_analytics($1,$2,$3,$4,$5,$6,$7)",[workspaceId,channelProfileId,expiredCheck.connectionId,expiredCheck.publicationId,actorId,"Synthetic expired check","fixture-only-policy"]);
 const expiredCheckClient=await pool.connect();try{
  await expiredCheckClient.query("BEGIN");await expiredCheckClient.query("SET LOCAL session_replication_role=replica");
  await expiredCheckClient.query("UPDATE youtube_analytics_authorizations SET consented_at=clock_timestamp()-interval '721 hours',checked_at=clock_timestamp()-interval '720 hours' WHERE publication_id=$1",[expiredCheck.publicationId]);
  await expiredCheckClient.query("COMMIT");
 }catch(error){await expiredCheckClient.query("ROLLBACK");throw error;}finally{expiredCheckClient.release();}
 await expectAnalyticsBlocked(expiredCheck);
 await assert.rejects(pool.query("UPDATE youtube_analytics_authorizations SET checked_at=clock_timestamp() WHERE publication_id=$1",[expiredCheck.publicationId]),/G03 consent identity/);

 const parallelInvalid=await fixture();
 await pool.query("SELECT authorize_youtube_analytics($1,$2,$3,$4,$5,$6,$7)",[workspaceId,channelProfileId,parallelInvalid.connectionId,parallelInvalid.publicationId,actorId,"Synthetic dispatch serialization","fixture-only-policy"]);
 await pool.query("UPDATE youtube_analytics_authorizations SET checked_at=clock_timestamp() WHERE publication_id=$1",[parallelInvalid.publicationId]);
 let dispatchEntered!:()=>void,finishDispatch!:()=>void,invalidAccepted=false;
 const dispatchReady=new Promise<void>(resolve=>{dispatchEntered=resolve;}),dispatchDone=new Promise<void>(resolve=>{finishDispatch=resolve;});
 const sending=accessFence.withAccess({workspaceId,channelProfileId,platformConnectionId:parallelInvalid.connectionId,analyticsPublicationId:parallelInvalid.publicationId},
  async()=>{dispatchEntered();await dispatchDone;});
 await dispatchReady;
 const invalidating=new PostgresYoutubeDataPrivacyRepository(pool).recordVerification({workspaceId,channelProfileId,platformConnectionId:parallelInvalid.connectionId,
  publicationId:parallelInvalid.publicationId,videoId:parallelInvalid.videoId,externalChannelId:parallelInvalid.externalChannelId},false).then(()=>{invalidAccepted=true;});
 await new Promise(resolve=>setTimeout(resolve,30));assert.equal(invalidAccepted,false);
 finishDispatch();await Promise.all([sending,invalidating]);
 await expectAnalyticsBlocked(parallelInvalid);

 // An INSERT already waiting on consent must re-read invalidation after its writer commits.
 const waitingInsert=await fixture(),consentWriter=await pool.connect(),waitingId=randomUUID();
 try{
  await consentWriter.query("BEGIN");
  await consentWriter.query("UPDATE youtube_analytics_authorizations SET invalid_at=clock_timestamp() WHERE publication_id=$1",[waitingInsert.publicationId]);
  let insertFinished=false;
  const inserted=pool.query(`INSERT INTO youtube_analytics_collections(id,workspace_id,channel_profile_id,publication_id,capture_date,status)
    VALUES($1,$2,$3,$4,'${captureDate}','STARTED')`,[waitingId,workspaceId,channelProfileId,waitingInsert.publicationId])
    .then(()=>{insertFinished=true;return {ok:true};},error=>{insertFinished=true;return {error};});
  await new Promise(resolve=>setTimeout(resolve,30));assert.equal(insertFinished,false);
  await consentWriter.query("COMMIT");
  const result=await inserted;assert.ok("error" in result);assert.match(String(result.error),/G03 analytics consent/);
  assert.equal((await pool.query("SELECT count(*) AS n FROM youtube_analytics_collections WHERE id=$1",[waitingId])).rows[0].n,"0");
 }finally{await consentWriter.query("ROLLBACK");consentWriter.release();}
 const invalidated=await fixture();
 await pool.query("SELECT authorize_youtube_analytics($1,$2,$3,$4,$5,$6,$7)",[workspaceId,channelProfileId,invalidated.connectionId,invalidated.publicationId,actorId,"Synthetic invalidation","fixture-only-policy"]);
 await pool.query("UPDATE youtube_analytics_authorizations SET checked_at=clock_timestamp() WHERE publication_id=$1",[invalidated.publicationId]);
 await assert.rejects(collector({async collect(){
  await pool.query("UPDATE youtube_analytics_authorizations SET invalid_at=clock_timestamp() WHERE publication_id=$1",[invalidated.publicationId]);
  return metrics;
 }}).execute(request(invalidated.publicationId)));
 assert.equal((await pool.query("SELECT count(*) AS n FROM analytics_snapshots WHERE publication_id=$1",[invalidated.publicationId])).rows[0].n,"0");
 await expectAnalyticsBlocked(invalidated);
 assert.equal(unauthorizedDispatches,0);

 await collector({async collect(){return metrics;}}).execute(request(retention.publicationId));
 const age=async(interval:string)=>{const client=await pool.connect();try{
  await client.query("BEGIN");await client.query("SET LOCAL session_replication_role=replica");
  await client.query("UPDATE analytics_snapshots SET captured_at=clock_timestamp()-$2::interval WHERE publication_id=$1",[retention.publicationId,interval]);
  await client.query("COMMIT");
 }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}};
 await age("2159 hours");
 assert.equal((await pool.query("SELECT expire_youtube_analytics($1,$2) AS n",[workspaceId,channelProfileId])).rows[0].n,0);
 assert.equal((await pool.query("SELECT count(*) FROM youtube_retained_analytics WHERE publication_id=$1",[retention.publicationId])).rows[0].count,"1");
 await age("2160 hours 1 second");
 assert.equal((await pool.query("SELECT count(*) FROM youtube_retained_analytics WHERE publication_id=$1",[retention.publicationId])).rows[0].count,"0");
 assert.equal((await pool.query("SELECT expire_youtube_analytics($1,$2) AS n",[workspaceId,channelProfileId])).rows[0].n,1);
 assert.equal((await pool.query("SELECT count(*) FROM analytics_snapshots WHERE publication_id=$1",[retention.publicationId])).rows[0].count,"0");
 assert.ok((await pool.query("SELECT google_data_erased_at FROM youtube_analytics_collections WHERE publication_id=$1",[retention.publicationId])).rows[0].google_data_erased_at);
 await assert.rejects(pool.query("UPDATE youtube_analytics_collections SET google_data_erased_at=NULL WHERE publication_id=$1",[retention.publicationId]));
 const oldTrace=(await pool.query("SELECT provider_run_id FROM youtube_analytics_collections WHERE publication_id=$1",[retention.publicationId])).rows[0].provider_run_id;
 const oldProvider=(await pool.query("SELECT metadata,request_fingerprint,status FROM provider_runs WHERE id=$1",[oldTrace])).rows[0];
 assert.deepEqual(oldProvider.metadata,{publicationId:retention.publicationId,captureDate});assert.equal(oldProvider.request_fingerprint,null);assert.equal(oldProvider.status,"SUCCEEDED");

 const deadline=await fixture(),effective=new Date(Date.now()-86_400_000);
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'EXTERNAL_REVOCATION',$5)",[workspaceId,channelProfileId,deadline.connectionId,actorId,effective]);
 assert.equal(Number((await pool.query("SELECT extract(epoch FROM deadline_at-effective_at)/3600 AS h FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[deadline.connectionId])).rows[0].h),720);
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_WITHDRAWAL',$5)",[workspaceId,channelProfileId,deadline.connectionId,actorId,effective]);
 const escalated=(await pool.query("SELECT reason,revocation_status,extract(epoch FROM deadline_at-effective_at)/3600 AS h FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[deadline.connectionId])).rows[0];
 assert.equal(escalated.reason,"USER_WITHDRAWAL");assert.equal(escalated.revocation_status,"PENDING");assert.equal(Number(escalated.h),168);
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'EXTERNAL_REVOCATION',clock_timestamp())",[workspaceId,channelProfileId,deadline.connectionId,actorId]);
 assert.equal(Number((await pool.query("SELECT extract(epoch FROM deadline_at-effective_at)/3600 AS h FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[deadline.connectionId])).rows[0].h),168);

 const pendingDeadline=(await pool.query("SELECT deadline_at FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[deadline.connectionId])).rows[0].deadline_at;
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,NULL,'POLICY_EXPIRY',clock_timestamp())",[workspaceId,channelProfileId,deadline.connectionId]);
 assert.deepEqual((await pool.query("SELECT deadline_at FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[deadline.connectionId])).rows[0].deadline_at,pendingDeadline);
 await assert.rejects(pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,deadline.connectionId]),/revocation outcome/);

 const earlierCopy=await fixture(),earlierCopyProof=await seedPrivacyCopies(earlierCopy,"UNKNOWN");
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_WITHDRAWAL',clock_timestamp())",[workspaceId,channelProfileId,earlierCopy.connectionId,actorId]);
 const dueCopy=await pool.connect();try{
  await dueCopy.query("BEGIN");await dueCopy.query("SET LOCAL session_replication_role=replica");
  await dueCopy.query("UPDATE youtube_resumable_upload_sessions SET created_at=clock_timestamp()-interval '721 hours' WHERE id=$1",[earlierCopyProof.sessionId]);
  await dueCopy.query("COMMIT");
 }catch(error){await dueCopy.query("ROLLBACK");throw error;}finally{dueCopy.release();}
 await new PostgresYoutubeDataPrivacyRepository(pool).eraseDueConnections({workspaceId,channelProfileId},1000);
 const earlierReceipt=(await pool.query("SELECT revocation_status,local_erased_at FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[earlierCopy.connectionId])).rows[0];
 assert.equal(earlierReceipt.revocation_status,"UNKNOWN");assert.ok(earlierReceipt.local_erased_at);
 assert.equal((await pool.query("SELECT status,session_uri_ciphertext FROM youtube_resumable_upload_sessions WHERE id=$1",[earlierCopyProof.sessionId])).rows[0].status,"RESULT_UNKNOWN");
 assert.equal((await pool.query("SELECT session_uri_ciphertext FROM youtube_resumable_upload_sessions WHERE id=$1",[earlierCopyProof.sessionId])).rows[0].session_uri_ciphertext,null);
 const overdue=await fixture();
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_WITHDRAWAL',clock_timestamp()-interval '169 hours')",[workspaceId,channelProfileId,overdue.connectionId,actorId]);
 await pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,overdue.connectionId]);
 const expired=(await pool.query("SELECT revocation_status,local_erased_at FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[overdue.connectionId])).rows[0];
 assert.equal(expired.revocation_status,"UNKNOWN");assert.ok(expired.local_erased_at);
 const leased=await fixture(),scope={workspaceId,channelProfileId,platformConnectionId:leased.connectionId};
 let access=new PostgresYoutubeAuthorizedDataAccess(pool);
 let enter!:()=>void,release!:()=>void,requested=false,dispatches=0;
 const entered=new Promise<void>(r=>{enter=r;}),hold=new Promise<void>(r=>{release=r;});
 const inFlight=access.withAccess(scope,async signal=>{signal.throwIfAborted();dispatches++;enter();await hold;return "synthetic-response";});
 await entered;
 const withdrawal=pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_DELETION',clock_timestamp())",[workspaceId,channelProfileId,leased.connectionId,actorId]).then(()=>{requested=true;});
 await new Promise(r=>setTimeout(r,30));assert.equal(requested,false);
 release();await Promise.all([inFlight,withdrawal]);
 await assert.rejects(access.withAccess(scope,async()=>{dispatches++;}));
 assert.equal(dispatches,1);
 assert.equal(await new PostgresYoutubeAccessTokenEnvelopeReader(pool,false,YOUTUBE_ANALYTICS_REQUIRED_SCOPES).findActive({
 workspaceId,platformConnectionId:leased.connectionId,expectedExternalChannelId:leased.externalChannelId,occurredAt:new Date()}),null);
 await pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,leased.connectionId]);
 const secondWorkspace=randomUUID(),secondChannel=randomUUID(),thirdChannel=randomUUID();
 const scopes=await pool.connect();try{
  await scopes.query("BEGIN");await scopes.query("SET LOCAL session_replication_role=replica");
  await scopes.query(`INSERT INTO workspaces(id,name,slug,status,default_timezone,settings)
   SELECT $2::uuid,name,'g03-'||($2::uuid)::text,status,default_timezone,settings FROM workspaces WHERE id=$1`,[workspaceId,secondWorkspace]);
  for(const [id,workspace] of [[secondChannel,workspaceId],[thirdChannel,secondWorkspace]])await scopes.query(`INSERT INTO channel_profiles
   (id,workspace_id,name,slug,niche,language,country,timezone,status,automation_level,current_strategy_version_id,current_template_version_id)
   SELECT $2::uuid,$3::uuid,name,'g03-'||($2::uuid)::text,niche,language,country,timezone,status,automation_level,NULL,NULL
   FROM channel_profiles WHERE id=$1`,[channelProfileId,id,workspace]);
  await scopes.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[secondWorkspace,actorId]);
  await scopes.query("COMMIT");
 }catch(error){await scopes.query("ROLLBACK");throw error;}finally{scopes.release();}
 const otherChannel=await fixture({channelProfileId:secondChannel}),otherWorkspace=await fixture({workspaceId:secondWorkspace,channelProfileId:thirdChannel});
 const isolatedBefore=(await pool.query("SELECT to_jsonb(c) AS data FROM platform_connections c WHERE id=ANY($1::uuid[]) ORDER BY id",[[otherChannel.connectionId,otherWorkspace.connectionId]])).rows;
 const f=await fixture(),copies=await seedPrivacyCopies(f),other=await fixture();
 await pool.query("SELECT authorize_youtube_analytics($1,$2,$3,$4,$5,$6,$7)",[workspaceId,channelProfileId,f.connectionId,f.publicationId,actorId,"Synthetic authorized S11 stats","fixture-only-policy"]);
 await pool.query("UPDATE youtube_analytics_authorizations SET checked_at=clock_timestamp() WHERE publication_id=$1",[f.publicationId]);
 assert.equal((await collector({async collect(){return metrics;}}).execute(request(f.publicationId))).status,"COLLECTED");
 const before=(await pool.query("SELECT id,step_run_id,status FROM publication_attempts WHERE publication_id=$1",[f.publicationId])).rows[0];
 const trace=(await pool.query("SELECT provider_run_id FROM youtube_analytics_collections WHERE publication_id=$1",[f.publicationId])).rows[0];
 await assert.rejects(pool.query("DELETE FROM analytics_snapshots WHERE publication_id=$1",[f.publicationId]));
 await assert.rejects(pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,$5,clock_timestamp())",[randomUUID(),channelProfileId,f.connectionId,actorId,"USER_WITHDRAWAL"]));
 await assert.rejects(pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,$5,clock_timestamp())",[workspaceId,randomUUID(),f.connectionId,actorId,"USER_WITHDRAWAL"]));
 await assert.rejects(pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,$5,clock_timestamp())",[workspaceId,channelProfileId,f.connectionId,randomUUID(),"USER_WITHDRAWAL"]));
 const restoredName="youtube_erasure_restore_"+process.pid+"_test";
 // A closed, pre-withdrawal database copy simulates recoverable old state. It is
 // not proof that any off-host backup copy has been destroyed.
 await pool.end();
 try{await admin('CREATE DATABASE "'+restoredName+'" TEMPLATE "'+name+'"');}
 finally{pool=createDatabasePool({connectionString,maxConnections:8});store=new PostgresYoutubeAnalyticsStore(pool);access=new PostgresYoutubeAuthorizedDataAccess(pool);accessFence=new PostgresYoutubeAuthorizedDataAccess(pool);}
 const args=[workspaceId,channelProfileId,f.connectionId,actorId,"USER_WITHDRAWAL",new Date()];
 await Promise.all([pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,$5,$6)",args),pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,$5,$6)",args)]);
 assert.equal((await pool.query("SELECT count(*) FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[f.connectionId])).rows[0].count,"1");
 await assert.rejects(pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,f.connectionId]),/revocation outcome/);
 assert.equal((await collector({async collect(){throw new Error("forbidden provider dispatch");}}).execute(request(f.publicationId))).status,"NOT_ELIGIBLE");
 assert.equal((await pool.query("SHOW session_replication_role")).rows[0].session_replication_role,"origin");
 const privacy=new PostgresYoutubeDataPrivacyRepository(pool);
 assert.equal(await privacy.recordRevocation({workspaceId,channelProfileId,platformConnectionId:f.connectionId},"UNKNOWN"),"UNKNOWN");
 const eraser=await pool.connect();
 try{
  await eraser.query("BEGIN");
  await eraser.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,f.connectionId]);
  const receipt=(await eraser.query("SELECT id FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[f.connectionId])).rows[0].id;
  for(const summary of [{erasureRequestId:receipt,videoId:f.videoId},{googleDataErased:true,erasureRequestId:receipt,videoId:f.videoId}]){
   await eraser.query("SAVEPOINT bad_audit");
   await assert.rejects(eraser.query("UPDATE audit_logs SET before_summary=NULL,after_summary=$2 WHERE resource_id=$1 AND action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'",[copies.attemptId,summary]));
   await eraser.query("ROLLBACK TO SAVEPOINT bad_audit");
  }
  for(const [column,value] of [["resource_id","unbound-resource"],["workspace_id",secondWorkspace],["action","EDITORIAL_TEST"]] as const){
   await eraser.query("SAVEPOINT audit_identity");
   await assert.rejects(eraser.query("UPDATE audit_logs SET "+column+"=$2,after_summary=$3 WHERE resource_id=$1 AND action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'",[copies.attemptId,value,{videoId:f.videoId}]),/G03 Google audit identity/);
   await eraser.query("ROLLBACK TO SAVEPOINT audit_identity");
  }
  await eraser.query("COMMIT");
 }catch(error){await eraser.query("ROLLBACK");throw error;}finally{eraser.release();}
 
 await pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,f.connectionId]);
 const after=(await pool.query("SELECT * FROM publication_attempts WHERE id=$1",[before.id])).rows[0];
 assert.equal(after.status,"CONFIRMED");assert.equal(after.step_run_id,before.step_run_id);
 assert.equal(after.external_video_id,null);assert.equal(after.confirmed_channel_id,null);assert.equal(after.idempotency_key,null);
 const connection=(await pool.query("SELECT * FROM platform_connections WHERE id=$1",[f.connectionId])).rows[0];
 assert.equal(connection.external_channel_id,null);assert.equal(connection.access_token_ciphertext,null);assert.deepEqual(connection.scopes,[]);
 await assert.rejects(pool.query("UPDATE platform_connections SET status='ACTIVE' WHERE id=$1",[f.connectionId]));
 await assert.rejects(pool.query("UPDATE publication_attempts SET external_video_id=$2 WHERE id=$1",[before.id,f.videoId]));
 assert.equal((await pool.query("SELECT count(*) FROM analytics_snapshots WHERE publication_id=$1",[f.publicationId])).rows[0].count,"0");
 assert.equal((await pool.query("SELECT count(*) FROM youtube_analytics_authorizations WHERE publication_id=$1",[f.publicationId])).rows[0].count,"0");
 const provider=(await pool.query("SELECT * FROM provider_runs WHERE id=$1",[trace.provider_run_id])).rows[0];
 assert.equal(provider.request_fingerprint,null);assert.deepEqual(provider.metadata,{});assert.equal(provider.status,"SUCCEEDED");
 const step=(await pool.query("SELECT * FROM step_runs WHERE id=$1",[copies.stepId])).rows[0];
 assert.equal(step.input_ref,null);assert.equal(step.output_ref,null);assert.equal(step.error_details,null);assert.equal(step.status,"SUCCEEDED");assert.ok(step.google_data_erasure_request_id);
 const details=(await pool.query("SELECT * FROM youtube_video_details_checkpoints WHERE publication_id=$1",[f.publicationId])).rows[0];
 assert.equal(details.operation_key,null);assert.equal(details.phase,"CONFIRMED");assert.equal(details.png_sha256,"e".repeat(64));
 assert.equal((await pool.query("SELECT sha256 FROM artifacts WHERE id=$1",[copies.artifactId])).rows[0].sha256,"a".repeat(64));
 assert.equal((await pool.query("SELECT content_hash FROM youtube_metadata_approvals WHERE id=$1",[copies.approvalId])).rows[0].content_hash,"b".repeat(64));
 assert.equal((await pool.query("SELECT external_video_id FROM publications WHERE id=$1",[other.publicationId])).rows[0].external_video_id,other.videoId);
 assert.deepEqual((await pool.query("SELECT to_jsonb(c) AS data FROM platform_connections c WHERE id=ANY($1::uuid[]) ORDER BY id",[[otherChannel.connectionId,otherWorkspace.connectionId]])).rows,isolatedBefore);
 assert.equal(await access.withAccess({workspaceId,channelProfileId:secondChannel,platformConnectionId:otherChannel.connectionId},async()=>1),1);
 assert.equal(await access.withAccess({workspaceId:secondWorkspace,channelProfileId:thirdChannel,platformConnectionId:otherWorkspace.connectionId},async()=>1),1);

 await assert.rejects(pool.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
 VALUES($1,$2,'SYSTEM','late-provider','S11_PRIVATE_UPLOAD_AUTHORIZED','STEP_RUN',$3,$4)`,[randomUUID(),workspaceId,copies.stepId,{videoId:f.videoId}]));
 for(const [column,value] of [["resource_id","unbound-resource"],["action","EDITORIAL_TEST"]] as const)
  await assert.rejects(pool.query("UPDATE audit_logs SET "+column+"=$2,after_summary=$3 WHERE resource_id=$1 AND action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'",[copies.attemptId,value,{videoId:f.videoId}]),/G03 Google audit identity/);
 await assert.rejects(pool.query("TRUNCATE publication_attempts CASCADE"));
 for(const state of ["UNKNOWN","UPLOADED","FAILED","STARTED"] as const){
  const historical=await fixture(),copy=await seedPrivacyCopies(historical,state);
  await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_DELETION',clock_timestamp())",[workspaceId,channelProfileId,historical.connectionId,actorId]);
  await Promise.all([pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,historical.connectionId]),pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,historical.connectionId])]);
  const row=(await pool.query("SELECT status,external_video_id FROM publication_attempts WHERE id=$1",[copy.attemptId])).rows[0];
  assert.equal(row.status,state);assert.equal(row.external_video_id,null);
  const session=(await pool.query("SELECT status,session_uri_ciphertext,artifact_sha256 FROM youtube_resumable_upload_sessions WHERE id=$1",[copy.sessionId])).rows[0];
  assert.equal(session.status,state==="UNKNOWN"?"RESULT_UNKNOWN":state==="STARTED"?"ACTIVE":state==="UPLOADED"?"COMPLETED":"FAILED");assert.equal(session.session_uri_ciphertext,null);assert.equal(session.artifact_sha256,"a".repeat(64));
 }
 const manifest=(await pool.query("SELECT * FROM youtube_data_erasure_requests WHERE platform_connection_id=$1",[f.connectionId])).rows[0];
 const restored=createDatabasePool({connectionString:urlFor(restoredName),maxConnections:2});
 try{
  assert.equal((await restored.query("SELECT external_video_id FROM publications WHERE id=$1",[f.publicationId])).rows[0].external_video_id,f.videoId);
  await restored.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,$5,$6)",[manifest.workspace_id,manifest.channel_profile_id,manifest.platform_connection_id,manifest.requested_by,manifest.reason,manifest.effective_at]);
  assert.equal((await restored.query("SELECT status FROM platform_connections WHERE id=$1",[f.connectionId])).rows[0].status,"REVOKED");
  await restored.query("UPDATE youtube_data_erasure_requests SET revocation_status='UNKNOWN' WHERE platform_connection_id=$1",[f.connectionId]);
  await restored.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,f.connectionId]);
  assert.equal((await restored.query("SELECT count(*) FROM youtube_retained_analytics WHERE publication_id=$1",[f.publicationId])).rows[0].count,"0");
  assert.equal((await restored.query("SELECT external_video_id FROM publications WHERE id=$1",[f.publicationId])).rows[0].external_video_id,null);
  await assert.rejects(restored.query("UPDATE platform_connections SET status='ACTIVE' WHERE id=$1",[f.connectionId]));
 }finally{await restored.end();await admin('DROP DATABASE "'+restoredName+'"');}
 const admitted=await fixture({analyticsConsent:false}),admittedCopy=await seedPrivacyCopies(admitted,"UNKNOWN");
 // Admission may precede any Publication/Attempt. Remove only synthetic fixture
 // upstream rows with replication disabled, never during the erasure operation.
 const setup=await pool.connect();try{
  await setup.query("BEGIN");await setup.query("SET LOCAL session_replication_role=replica");
  await setup.query("DELETE FROM audit_logs WHERE resource_id=$1",[admittedCopy.attemptId]);
  await setup.query("DELETE FROM publication_attempts WHERE publication_id=$1",[admitted.publicationId]);
  await setup.query("DELETE FROM youtube_resumable_upload_sessions WHERE id=$1",[admittedCopy.sessionId]);
  await setup.query("DELETE FROM publications WHERE id=$1",[admitted.publicationId]);await setup.query("COMMIT");
 }catch(error){await setup.query("ROLLBACK");throw error;}finally{setup.release();}
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_DELETION',clock_timestamp())",[workspaceId,channelProfileId,admitted.connectionId,actorId]);
 await pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",[workspaceId,channelProfileId,admitted.connectionId]);
 const admittedStep=(await pool.query("SELECT input_ref,google_data_erasure_request_id FROM step_runs WHERE id=$1",[admittedCopy.stepId])).rows[0];
 assert.equal(admittedStep.input_ref,null);assert.ok(admittedStep.google_data_erasure_request_id);
 await assert.rejects(pool.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
 VALUES($1,$2,'SYSTEM','late-provider','S11_PRIVATE_UPLOAD_AUTHORIZED','STEP_RUN',$3,$4)`,[randomUUID(),workspaceId,admittedCopy.stepId,{externalChannelId:admitted.externalChannelId}]));
 const invalid=await fixture();
 await privacy.recordVerification({workspaceId,channelProfileId,platformConnectionId:invalid.connectionId,publicationId:invalid.publicationId,videoId:invalid.videoId,externalChannelId:invalid.externalChannelId},false);
 await privacy.eraseDueConnections({workspaceId,channelProfileId},1000);
 assert.ok((await pool.query("SELECT google_data_erased_at FROM platform_connections WHERE id=$1",[invalid.connectionId])).rows[0].google_data_erased_at);
 const revoked=await fixture();
 await pool.query("UPDATE platform_connections SET status='REVOKED' WHERE id=$1",[revoked.connectionId]);
 await privacy.eraseDueConnections({workspaceId,channelProfileId},1000);
 assert.ok((await pool.query("SELECT google_data_erased_at FROM platform_connections WHERE id=$1",[revoked.connectionId])).rows[0].google_data_erased_at);
 const stale=await fixture(),aging=await pool.connect();try{
  await aging.query("BEGIN");await aging.query("SET LOCAL session_replication_role=replica");
  await aging.query("UPDATE platform_connections SET created_at=clock_timestamp()-interval '745 hours',last_verified_at=clock_timestamp() WHERE id=$1",[stale.connectionId]);
  await aging.query("UPDATE youtube_analytics_authorizations SET consented_at=clock_timestamp()-interval '745 hours',checked_at=clock_timestamp()-interval '721 hours' WHERE publication_id=$1",[stale.publicationId]);
  await aging.query("COMMIT");
 }catch(error){await aging.query("ROLLBACK");throw error;}finally{aging.release();}
 await expectAnalyticsBlocked(stale);
 assert.equal((await collector({async collect(){throw Error("stale authorization must not dispatch");}}).execute(request(stale.publicationId))).status,"NOT_ELIGIBLE");
 await privacy.eraseDueConnections({workspaceId,channelProfileId},1000);
 assert.ok((await pool.query("SELECT google_data_erased_at FROM platform_connections WHERE id=$1",[stale.connectionId])).rows[0].google_data_erased_at);

 // Non-refreshable Google copies expire even when connection/video checks are fresh.
 for(const copyKind of ["UNKNOWN_SESSION","HISTORICAL_READBACK","LEGACY_CONFIRMATION"] as const){
  const aged=await fixture(),own=await seedPrivacyCopies(aged,copyKind==="UNKNOWN_SESSION"?"UNKNOWN":"CONFIRMED");
  const beforeStatus=(await pool.query("SELECT status FROM publication_attempts WHERE id=$1",[own.attemptId])).rows[0].status;
  const agingCopy=await pool.connect();try{
   await agingCopy.query("BEGIN");await agingCopy.query("SET LOCAL session_replication_role=replica");
   if(copyKind==="UNKNOWN_SESSION")await agingCopy.query("UPDATE youtube_resumable_upload_sessions SET created_at=clock_timestamp()-interval '721 hours' WHERE id=$1",[own.sessionId]);
   else if(copyKind==="HISTORICAL_READBACK")await agingCopy.query("UPDATE audit_logs SET created_at=clock_timestamp()-interval '721 hours' WHERE resource_id=$1 AND action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'",[own.attemptId]);
   else await agingCopy.query("UPDATE publication_attempts SET started_at=clock_timestamp()-interval '722 hours',finished_at=clock_timestamp()-interval '721 hours' WHERE id=$1",[own.attemptId]);
   await agingCopy.query("COMMIT");
  }catch(error){await agingCopy.query("ROLLBACK");throw error;}finally{agingCopy.release();}
  let forbiddenDispatches=0;
  await assert.rejects(new PostgresYoutubeAuthorizedDataAccess(pool).withAccess({workspaceId,channelProfileId,platformConnectionId:aged.connectionId},async()=>{
   forbiddenDispatches++;return 1;
  }),{code:"YOUTUBE_DATA_ACCESS_BLOCKED"});
  assert.equal(forbiddenDispatches,0);
  await privacy.eraseDueConnections({workspaceId,channelProfileId},1000);
  const actual=(await pool.query("SELECT status,external_video_id FROM publication_attempts WHERE id=$1",[own.attemptId])).rows[0];
  assert.equal(actual.status,beforeStatus);assert.equal(actual.external_video_id,null);
  assert.equal((await pool.query("SELECT session_uri_ciphertext FROM youtube_resumable_upload_sessions WHERE id=$1",[own.sessionId])).rows[0].session_uri_ciphertext,null);
  assert.ok((await pool.query("SELECT google_data_erased_at FROM platform_connections WHERE id=$1",[aged.connectionId])).rows[0].google_data_erased_at);
 }

 for(const legacyState of ["UNKNOWN","UPLOADED"] as const){
 const legacy=await fixture({analyticsConsent:false}),legacyCopy=await seedPrivacyCopies(legacy,legacyState);
 const legacySetup=await pool.connect();try{
  await legacySetup.query("BEGIN");await legacySetup.query("SET LOCAL session_replication_role=replica");
  await legacySetup.query("DELETE FROM audit_logs WHERE resource_id=$1",[legacyCopy.attemptId]);
  await legacySetup.query("DELETE FROM publication_attempts WHERE publication_id=$1",[legacy.publicationId]);
  await legacySetup.query("DELETE FROM publications WHERE id=$1",[legacy.publicationId]);
  await legacySetup.query("UPDATE youtube_resumable_upload_sessions SET created_at=clock_timestamp()-interval '721 hours' WHERE id=$1",[legacyCopy.sessionId]);
  await legacySetup.query("UPDATE step_runs SET input_ref=NULL,output_ref=$2,error_details=NULL WHERE id=$1",[legacyCopy.stepId,legacyState==="UNKNOWN"?{uncertainVideo:legacy.videoId}:null]);
  await legacySetup.query("COMMIT");
 }catch(error){await legacySetup.query("ROLLBACK");throw error;}finally{legacySetup.release();}
 await privacy.eraseDueConnections({workspaceId,channelProfileId},1000);
 const legacyStep=(await pool.query("SELECT input_ref,output_ref,google_data_erasure_request_id FROM step_runs WHERE id=$1",[legacyCopy.stepId])).rows[0];
 assert.equal(legacyStep.input_ref,null);assert.equal(legacyStep.output_ref,null);assert.ok(legacyStep.google_data_erasure_request_id);
 assert.equal((await pool.query("SELECT status,session_uri_ciphertext FROM youtube_resumable_upload_sessions WHERE id=$1",[legacyCopy.sessionId])).rows[0].status,legacyState==="UNKNOWN"?"RESULT_UNKNOWN":"COMPLETED");

 assert.equal((await pool.query("SELECT external_video_id,session_uri_ciphertext FROM youtube_resumable_upload_sessions WHERE id=$1",[legacyCopy.sessionId])).rows[0].external_video_id,null);
 assert.equal((await pool.query("SELECT external_video_id,session_uri_ciphertext FROM youtube_resumable_upload_sessions WHERE id=$1",[legacyCopy.sessionId])).rows[0].session_uri_ciphertext,null);
 }
 const historicalWithoutConsent=await fixture({analyticsConsent:false}),historicalCollection=randomUUID();
 const historicalSetup=await pool.connect();try{
  await historicalSetup.query("BEGIN");await historicalSetup.query("SET LOCAL session_replication_role=replica");
  await historicalSetup.query(`INSERT INTO youtube_analytics_collections(id,workspace_id,channel_profile_id,publication_id,capture_date,status,finished_at)
   VALUES($1,$2,$3,$4,'${captureDate}','PARTIAL',clock_timestamp())`,[historicalCollection,workspaceId,channelProfileId,historicalWithoutConsent.publicationId]);
  await historicalSetup.query(`INSERT INTO analytics_snapshots(id,collection_id,workspace_id,channel_profile_id,publication_id,platform_connection_id,
   external_channel_id,external_video_id,schema_version,captured_at,"window",period_start,period_end,coverage,availability,raw_metrics)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,'youtube-analytics-snapshot.v1',clock_timestamp(),'synthetic-legacy','${confirmedAt.slice(0,10)}','${daysAgo(17).slice(0,10)}','PROVIDER_AVAILABLE','PARTIAL','{}')`,
   [randomUUID(),historicalCollection,workspaceId,channelProfileId,historicalWithoutConsent.publicationId,historicalWithoutConsent.connectionId,historicalWithoutConsent.externalChannelId,historicalWithoutConsent.videoId]);
  await historicalSetup.query("COMMIT");
 }catch(error){await historicalSetup.query("ROLLBACK");throw error;}finally{historicalSetup.release();}
 await assert.rejects(privacy.authorizeAnalytics({workspaceId,channelProfileId,platformConnectionId:historicalWithoutConsent.connectionId,
  publicationId:historicalWithoutConsent.publicationId,actorId,purpose:"Cannot retroactively authorize historical metrics",policyReference:"fixture-only-policy"}),/historical analytics without consent/);
 await privacy.eraseDueConnections({workspaceId,channelProfileId},1000);
 assert.equal((await pool.query("SELECT count(*) AS n FROM analytics_snapshots WHERE publication_id=$1",[historicalWithoutConsent.publicationId])).rows[0].n,"0");
 const priorDown=(await pool.query("SELECT id,local_erased_at FROM youtube_data_erasure_requests ORDER BY id")).rows;
 await assert.rejects(runMigrations({connectionString,direction:"down"}),/G03.*irreversible/);
 assert.deepEqual((await pool.query("SELECT id,local_erased_at FROM youtube_data_erasure_requests ORDER BY id")).rows,priorDown);
});
