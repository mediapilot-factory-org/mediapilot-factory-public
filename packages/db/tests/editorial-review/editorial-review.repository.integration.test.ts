import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "pg";
import { runMigrations } from "../../src/migrations/migration-runner.js";
import { randomUUID } from "node:crypto";
import { parseEditorialReviewSet, type EditorialReviewCommand } from "@mediapilot/domain";
import { EditorialReviewAuthority } from "@mediapilot/application";
import { createDatabasePool } from "../../src/index.js";
import { PostgresEditorialReviewRepository } from "../../src/editorial/postgres-editorial-review.repository.js";
const databaseUrl=process.env.DATABASE_URL;
if(!databaseUrl || process.env.MEDIAPILOT_DB_TESTS!=="1" || !new URL(databaseUrl).pathname.endsWith("_test")) throw new Error("Disposable PostgreSQL _test database and MEDIAPILOT_DB_TESTS=1 required");
// Each test owns a new, randomly named database. Cleanup never removes evidence
// from DATABASE_URL and never disables the production immutability guards.
const disposableDatabaseName=`editorial_review_${process.pid}_${randomUUID().replaceAll("-","").slice(0,16)}_test`;
if(!/^editorial_review_[0-9]+_[0-9a-f]{16}_test$/u.test(disposableDatabaseName) || new URL(databaseUrl).pathname.slice(1)===disposableDatabaseName) throw new Error("Unsafe disposable editorial database name");
const disposableUrl=new URL(databaseUrl);disposableUrl.pathname=`/${disposableDatabaseName}`;
const connectionString=disposableUrl.toString();
let createdForTest=false;
let poolOpenForTest=false;
let pool:ReturnType<typeof createDatabasePool>;
let authority:EditorialReviewAuthority;
async function withAdmin<T>(operation:(client:Client)=>Promise<T>):Promise<T>{
 const adminUrl=new URL(databaseUrl!);adminUrl.pathname="/postgres";
 const client=new Client({connectionString:adminUrl.toString()});
 try{await client.connect();return await operation(client);}finally{await client.end();}
}
const workspaceId="72000000-0000-4000-8000-000000000001",channelProfileId="72000000-0000-4000-8000-000000000002",actorId="72000000-0000-4000-8000-000000000003",id="72000000-0000-4000-8000-000000000004";
const actor={actorId,correlationId:randomUUID()},scope={workspaceId,channelProfileId,reviewSetId:id};
const set=parseEditorialReviewSet({id,workspaceId,channelProfileId,dossierHash:"a".repeat(64),storyboardHash:"b".repeat(64),proposals:[{id:"p1",kind:"RETOUCH",title:"Title",detail:"Detail",advice:"FAVORABLE",adviceSource:"Evidence"}]});
const command=(overrides:Partial<EditorialReviewCommand>={}):EditorialReviewCommand=>({commandId:randomUUID(),proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Explicit OWNER reason",...overrides});
test.beforeEach(async()=>{
 await withAdmin(async client=>{await client.query(`CREATE DATABASE "${disposableDatabaseName}"`);createdForTest=true;});
 await runMigrations({connectionString,direction:"up"});
 pool=createDatabasePool({connectionString,maxConnections:4});
 poolOpenForTest=true;
 authority=new EditorialReviewAuthority(new PostgresEditorialReviewRepository(pool));
 await pool.query("INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Review','review','ACTIVE','Europe/Paris')",[workspaceId]);await pool.query("INSERT INTO users(id,email,display_name,status) VALUES($1,'review@example.com','Owner','ACTIVE')",[actorId]);await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[workspaceId,actorId]);await pool.query("INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,country,timezone,status) VALUES($1,$2,'Review','review','Science','fr','FR','Europe/Paris','ACTIVE')",[channelProfileId,workspaceId]);});
test.afterEach(async()=>{
 try{if(poolOpenForTest){poolOpenForTest=false;await pool.end();}}
 finally{
  if(createdForTest){
   await withAdmin(async client=>{await client.query(`DROP DATABASE "${disposableDatabaseName}"`);});
   createdForTest=false;
  }
 }
});
test("prepare and decision replays are exact and audit once; divergent payload conflicts",async()=>{
 assert.equal(await authority.prepare(set,actor),"CREATED");assert.equal(await authority.prepare(set,actor),"EXISTING");assert.equal((await authority.read(scope))?.history.length,0);
 await assert.rejects(()=>authority.prepare({...set,storyboardHash:"c".repeat(64)},actor));
 const cmd=command(),first=await authority.decide(scope,cmd,actor);assert.deepEqual(await authority.decide(scope,cmd,actor),first);
 await assert.rejects(()=>authority.decide(scope,{...cmd,reason:"Divergence"},actor));
 const audits=await pool.query("SELECT action FROM audit_logs WHERE resource_type='EDITORIAL_REVIEW_SET'");assert.equal(audits.rowCount,2);
});
test("concurrent decisions consume exactly one head; all decision values persist without workflow",async()=>{
 await authority.prepare(set,actor);
 const results=await Promise.allSettled([authority.decide(scope,command(),actor),authority.decide(scope,command({decision:"REJECT"}),actor)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 for(const decision of ["CORRECT","REJECT","ACCEPT"] as const){const current=(await authority.read(scope))!;await authority.decide(scope,command({expectedHead:current.head,decision}),actor);}
 assert.equal((await authority.read(scope))?.history.length,4);
 await assert.rejects(()=>authority.decide({...scope,channelProfileId:randomUUID()},command(),actor));
 await assert.rejects(()=>authority.decide(scope,command({storyboardHash:"c".repeat(64)}),actor));
});
test("non OWNER persistence calls fail and audit failure rolls back all writes",async()=>{
 const editorActor={...actor,actorId:"72000000-0000-4000-8000-000000000005"};
 await pool.query("INSERT INTO users(id,email,display_name,status) VALUES($1,'review-editor@example.com','Editor','ACTIVE')",[editorActor.actorId]);
 await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'EDITOR')",[workspaceId,editorActor.actorId]);
 await assert.rejects(()=>authority.prepare(set,editorActor));
 await pool.query("CREATE FUNCTION fail_editorial_review_audit_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$; CREATE TRIGGER fail_editorial_review_audit_test BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_editorial_review_audit_test()");
 try {await assert.rejects(()=>authority.prepare(set,actor));assert.equal((await pool.query("SELECT * FROM editorial_review_sets")).rowCount,0);} finally {await pool.query("DROP TRIGGER fail_editorial_review_audit_test ON audit_logs; DROP FUNCTION fail_editorial_review_audit_test()");}
 await authority.prepare(set,actor);
 await pool.query("CREATE FUNCTION fail_editorial_review_audit_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$; CREATE TRIGGER fail_editorial_review_audit_test BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_editorial_review_audit_test()");
 try {await assert.rejects(()=>authority.decide(scope,command(),actor));assert.equal((await authority.read(scope))?.count,0);} finally {await pool.query("DROP TRIGGER fail_editorial_review_audit_test ON audit_logs; DROP FUNCTION fail_editorial_review_audit_test()");}
});
test("UPDATE/DELETE are forbidden and an altered persisted decision fails verification",async()=>{
 await authority.prepare(set,actor);await authority.decide(scope,command(),actor);
 for(const table of ["editorial_review_sets","editorial_review_decisions"]){await assert.rejects(()=>pool.query(`DELETE FROM ${table}`));await assert.rejects(()=>pool.query(`UPDATE ${table} SET workspace_id=workspace_id`));}
 await pool.query("ALTER TABLE editorial_review_decisions DISABLE TRIGGER editorial_review_decisions_immutable");
 try {await pool.query(`UPDATE editorial_review_decisions SET decision=jsonb_set(decision,'{reason}','"Altered"')`);} finally {await pool.query("ALTER TABLE editorial_review_decisions ENABLE TRIGGER editorial_review_decisions_immutable");}
 await assert.rejects(()=>authority.read(scope));
});
test("0053 permits empty truncate/down/up preserving prior workspace data and refuses existing evidence",async()=>{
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
 await pool.query("TRUNCATE editorial_review_decisions,editorial_review_heads,editorial_review_sets");
 assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0053_editorial_review_decisions");
 assert.deepEqual((await runMigrations({connectionString,direction:"up"})).applied,["0053_editorial_review_decisions","0054_editorial_browser_auth","0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
 assert.equal((await pool.query("SELECT id FROM workspaces WHERE id=$1",[workspaceId])).rowCount,1);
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
 await authority.prepare(set,actor);assert.equal((await authority.read(scope))?.count,0);
 await assert.rejects(()=>runMigrations({connectionString,direction:"down"}),/refuses to destroy editorial review evidence/u);
 const first=await authority.decide(scope,command(),actor);
 await assert.rejects(()=>runMigrations({connectionString,direction:"down"}),/refuses to destroy editorial review evidence/u);
 assert.equal((await authority.read(scope))?.head,first.hash);
});
test("missing parent head, altered head and altered set content fail closed in durable reads",async()=>{
 await authority.prepare(set,actor);const first=await authority.decide(scope,command(),actor);
 await pool.query("UPDATE editorial_review_heads SET head_hash=$2 WHERE review_set_id=$1",[id,"c".repeat(64)]);
 await assert.rejects(()=>authority.read(scope),{code:"EDITORIAL_REVIEW_INTEGRITY_FAILED"});
 await pool.query("UPDATE editorial_review_heads SET head_hash=$2 WHERE review_set_id=$1",[id,first.hash]);
 await pool.query("DELETE FROM editorial_review_heads WHERE review_set_id=$1",[id]);
 await assert.rejects(()=>authority.read(scope),{code:"EDITORIAL_REVIEW_INTEGRITY_FAILED"});
 await pool.query("INSERT INTO editorial_review_heads(review_set_id,decision_count,head_hash) VALUES($1,1,$2)",[id,first.hash]);
 await pool.query("ALTER TABLE editorial_review_sets DISABLE TRIGGER editorial_review_sets_immutable");
 try {await pool.query(`UPDATE editorial_review_sets SET review_set=jsonb_set(review_set,'{proposals,0,detail}','"Altered content"') WHERE id=$1`,[id]);} finally {await pool.query("ALTER TABLE editorial_review_sets ENABLE TRIGGER editorial_review_sets_immutable");}
 await assert.rejects(()=>authority.read(scope),{code:"EDITORIAL_REVIEW_INTEGRITY_FAILED"});
});

test("TRUNCATE direct and CASCADE preserve prepared advice before any OWNER decision",async()=>{
 await authority.prepare(set,actor);
 const before=await authority.read(scope);
 const audits=(await pool.query("SELECT * FROM audit_logs WHERE resource_type='EDITORIAL_REVIEW_SET' ORDER BY id")).rows;
 for(const sql of ["TRUNCATE editorial_review_sets CASCADE","TRUNCATE editorial_review_heads","TRUNCATE workspaces CASCADE"]){
  await assert.rejects(()=>pool.query(sql),/Non-empty editorial review evidence cannot be truncated/u);
  assert.deepEqual(await authority.read(scope),before);
  assert.deepEqual((await pool.query("SELECT * FROM audit_logs WHERE resource_type='EDITORIAL_REVIEW_SET' ORDER BY id")).rows,audits);
 }
});
test("TRUNCATE direct, multiple-table and CASCADE preserve last decision hashes and audits",async()=>{
 await authority.prepare(set,actor);
 const first=await authority.decide(scope,command(),actor);
 const last=await authority.decide(scope,command({decision:"CORRECT",expectedHead:first.hash}),actor);
 const before=await authority.read(scope);
 const audits=(await pool.query("SELECT * FROM audit_logs WHERE resource_type='EDITORIAL_REVIEW_SET' ORDER BY id")).rows;
 for(const sql of ["TRUNCATE editorial_review_sets","TRUNCATE editorial_review_decisions","TRUNCATE editorial_review_heads","TRUNCATE editorial_review_sets CASCADE","TRUNCATE editorial_review_decisions,editorial_review_heads,editorial_review_sets","TRUNCATE audit_logs,editorial_review_sets CASCADE","TRUNCATE workspaces CASCADE"]){
  await assert.rejects(()=>pool.query(sql));
  const after=await authority.read(scope);
  assert.deepEqual(after,before,sql);
  assert.equal(after?.head,last.hash,sql);
  assert.deepEqual(after?.history.map(item=>item.hash),[first.hash,last.hash],sql);
  assert.deepEqual((await pool.query("SELECT * FROM audit_logs WHERE resource_type='EDITORIAL_REVIEW_SET' ORDER BY id")).rows,audits,sql);
 }
});
