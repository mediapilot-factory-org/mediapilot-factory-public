import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID,createHash } from "node:crypto";
import { Client } from "pg";
import { PostgresCockpitRepository, createDatabasePool } from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PostgresEditorialBrowserAuthRepository } from "../src/security/postgres-editorial-browser-auth.repository.js";
import { PostgresEditorialReviewRepository } from "../src/editorial/postgres-editorial-review.repository.js";
import { parseEditorialReviewSet } from "@mediapilot/domain";
import type { EditorialBrowserAuthBinding,EditorialBrowserSession,WorkspaceBrowserScope } from "@mediapilot/application";
const databaseUrl=process.env.DATABASE_URL;
if(!databaseUrl||process.env.MEDIAPILOT_DB_TESTS!=="1"||!new URL(databaseUrl).pathname.endsWith("_test"))throw new Error("Disposable PostgreSQL _test database and MEDIAPILOT_DB_TESTS=1 required");
const name=`editorial_browser_${process.pid}_${randomUUID().replaceAll("-","").slice(0,16)}_test`;
if(!/^editorial_browser_[0-9]+_[0-9a-f]{16}_test$/u.test(name)||new URL(databaseUrl).pathname.slice(1)===name)throw new Error("Unsafe disposable database name");
const url=new URL(databaseUrl);url.pathname="/"+name;const connectionString=url.toString();
const hash=(v:string)=>createHash("sha256").update(v).digest("hex");
const scope={workspaceId:"72000000-0000-4000-8000-000000000001",channelProfileId:"72000000-0000-4000-8000-000000000002",reviewSetId:"72000000-0000-4000-8000-000000000004"};
const binding:EditorialBrowserAuthBinding={scope,ownerId:"72000000-0000-4000-8000-000000000003",githubUserId:"123456789",approvalReference:"OWNER:FIXTURE:GITHUB"};
let pool:ReturnType<typeof createDatabasePool>,repository:PostgresEditorialBrowserAuthRepository,created=false,opened=false;
async function admin(work:(client:Client)=>Promise<unknown>){const a=new URL(databaseUrl!);a.pathname="/postgres";const c=new Client({connectionString:a.toString()});try{await c.connect();await work(c);}finally{await c.end();}}
const now=()=>new Date();
function session():EditorialBrowserSession{const at=now();return {id:randomUUID(),tokenHash:hash(randomUUID()),csrfHash:hash(randomUUID()),binding,createdAt:at,expiresAt:new Date(at.getTime()+1800000)};}
test.beforeEach(async()=>{
 await admin(c=>c.query(`CREATE DATABASE "${name}"`));created=true;await runMigrations({connectionString,direction:"up"});
 pool=createDatabasePool({connectionString,maxConnections:4});opened=true;repository=new PostgresEditorialBrowserAuthRepository(pool);
 await pool.query("INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Browser test','browser-test','ACTIVE','Europe/Paris')",[scope.workspaceId]);
 await pool.query("INSERT INTO users(id,email,display_name,status) VALUES($1,'browser-fixture@example.com','Owner','ACTIVE')",[binding.ownerId]);
 await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[scope.workspaceId,binding.ownerId]);
 await pool.query("INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,country,timezone,status) VALUES($1,$2,'Review','review','Art','fr','FR','Europe/Paris','ACTIVE')",[scope.channelProfileId,scope.workspaceId]);
 await new PostgresEditorialReviewRepository(pool).prepare(parseEditorialReviewSet({id:scope.reviewSetId,workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,dossierHash:"a".repeat(64),storyboardHash:"b".repeat(64),proposals:[{id:"p1",kind:"RETOUCH",title:"Fixture",detail:"Detail",advice:"FAVORABLE",adviceSource:"Fixture"}]}),{actorId:binding.ownerId,correlationId:randomUUID()});
});
test.afterEach(async()=>{try{if(opened){opened=false;await pool.end();}}finally{if(created){await admin(c=>c.query(`DROP DATABASE "${name}"`));created=false;}}});
test("login attempts are bounded, browser-bound and atomically single-use across concurrent callbacks",async()=>{
 const at=now(),stateHash=hash("state"),browserHash=hash("browser");
 assert.equal(await repository.createLoginAttempt({stateHash,browserHash,scope,createdAt:at,expiresAt:new Date(at.getTime()+300000)}),true);
 assert.equal(await repository.consumeLoginAttempt(stateHash,hash("wrong"),at),null);
 const results=await Promise.all([repository.consumeLoginAttempt(stateHash,browserHash,at),repository.consumeLoginAttempt(stateHash,browserHash,at)]);
 assert.equal(results.filter(Boolean).length,1);assert.deepEqual(results.find(Boolean),scope);
 for(let i=0;i<19;i++)assert.equal(await repository.createLoginAttempt({stateHash:hash("state"+i),browserHash,scope,createdAt:at,expiresAt:new Date(at.getTime()+300000)}),true);
 assert.equal(await repository.createLoginAttempt({stateHash:hash("limited"),browserHash,scope,createdAt:at,expiresAt:new Date(at.getTime()+300000)}),false);
 assert.equal((await pool.query("SELECT * FROM editorial_browser_login_attempts WHERE state_hash=$1",[stateHash])).rows[0].consumed_at instanceof Date,true);
});
test("anonymous callback denial audit is sanitized and bounded under concurrent replay traffic",async()=>{
 await Promise.all(Array.from({length:30},()=>repository.auditDenied(binding)));
 const events=await pool.query("SELECT actor_type,actor_id,action,after_summary FROM audit_logs WHERE resource_type='EDITORIAL_BROWSER_AUTH'");
 assert.equal(events.rowCount,20);for(const event of events.rows){assert.equal(event.actor_type,"SYSTEM");assert.equal(event.actor_id,"editorial-browser-auth");assert.equal(event.action,"EDITORIAL_BROWSER_LOGIN_DENIED");assert.deepEqual(Object.keys(event.after_summary).sort(),["coreOwnerId","githubUserId","ownerApprovalReference","reviewSetId"]);}
 assert.equal((await pool.query("SELECT * FROM editorial_browser_sessions")).rowCount,0);
});
test("sessions bind exact approved identity/scope and recheck active OWNER, expiry and revocation",async()=>{
 const s=session();assert.equal(await repository.createSession(s),true);assert.equal((await repository.findSession(s.tokenHash,binding,now()))?.binding.ownerId,binding.ownerId);
 for(const changed of [{...binding,githubUserId:"2"},{...binding,approvalReference:"OWNER:OTHER"},{...binding,scope:{...scope,channelProfileId:randomUUID()}}])assert.equal(await repository.findSession(s.tokenHash,changed,now()),null);
 assert.equal(await repository.findSession(s.tokenHash,binding,s.expiresAt),null);
 await pool.query("UPDATE users SET status='DISABLED' WHERE id=$1",[binding.ownerId]);assert.equal(await repository.findSession(s.tokenHash,binding,now()),null);assert.equal(await repository.createSession(session()),false);
 await pool.query("UPDATE users SET status='ACTIVE' WHERE id=$1",[binding.ownerId]);await repository.revokeSession(s.tokenHash,binding,now());assert.equal(await repository.findSession(s.tokenHash,binding,now()),null);
 await repository.revokeSession(s.tokenHash,binding,now());
 const events=(await pool.query("SELECT action FROM audit_logs WHERE resource_type='EDITORIAL_BROWSER_AUTH' ORDER BY created_at")).rows.map(r=>r.action);assert.deepEqual(events,["EDITORIAL_BROWSER_LOGIN","EDITORIAL_BROWSER_LOGOUT"]);
});
test("binding cannot select another OWNER/preparer and session audit failure rolls back issuance",async()=>{
 const other=randomUUID();await pool.query("INSERT INTO users(id,email,display_name,status) VALUES($1,'other-fixture@example.com','Other','ACTIVE')",[other]);await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[scope.workspaceId,other]);
 assert.equal(await repository.createSession({...session(),binding:{...binding,ownerId:other}}),false);
 await pool.query("CREATE FUNCTION fail_browser_auth_audit_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.resource_type='EDITORIAL_BROWSER_AUTH' THEN RAISE EXCEPTION 'test audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_browser_auth_audit_test BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_browser_auth_audit_test()");
 await assert.rejects(()=>repository.createSession(session()));assert.equal((await pool.query("SELECT * FROM editorial_browser_sessions")).rowCount,0);
});
test("role removal, blocked channel and changed scope fail without changing review evidence",async()=>{
 const s=session();assert.equal(await repository.createSession(s),true);const before=(await pool.query("SELECT * FROM editorial_review_sets")).rows;
 const other=randomUUID();await pool.query("INSERT INTO users(id,email,display_name,status) VALUES($1,'remaining-fixture@example.com','Remaining','ACTIVE')",[other]);await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[scope.workspaceId,other]);
 await pool.query("UPDATE workspace_memberships SET role='EDITOR' WHERE workspace_id=$1 AND user_id=$2",[scope.workspaceId,binding.ownerId]);
 assert.equal(await repository.findSession(s.tokenHash,binding,now()),null);assert.equal(await repository.createSession(session()),false);
 await pool.query("UPDATE workspace_memberships SET role='OWNER' WHERE workspace_id=$1 AND user_id=$2",[scope.workspaceId,binding.ownerId]);await pool.query("UPDATE channel_profiles SET status='BLOCKED' WHERE id=$1",[scope.channelProfileId]);
 assert.equal(await repository.findSession(s.tokenHash,binding,now()),null);assert.deepEqual((await pool.query("SELECT * FROM editorial_review_sets")).rows,before);
});
test("0054 down/up preserves existing dossier evidence and refuses to remove nonempty authentication evidence",async()=>{
 const before=(await pool.query("SELECT * FROM editorial_review_sets")).rows;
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
 assert.deepEqual((await runMigrations({connectionString,direction:"up"})).applied,["0054_editorial_browser_auth","0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);assert.deepEqual((await pool.query("SELECT * FROM editorial_review_sets")).rows,before);
 const s=session();assert.equal(await repository.createSession(s),true);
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
 await assert.rejects(()=>runMigrations({connectionString,direction:"down"}),/refuses to destroy browser authentication evidence/u);
 assert.equal((await repository.findSession(s.tokenHash,binding,now()))?.id,s.id);
});

test("workspace sessions do not require a channel or review and cannot cross the editorial boundary", async () => {
  const workspaceId = randomUUID();
  await pool.query("INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Cockpit test','cockpit-test','ACTIVE','Europe/Paris')", [workspaceId]);
  await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')", [workspaceId, binding.ownerId]);

  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0079_academy_isolated_business_demo");

  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0078_academy_collective_exam_admission");

  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0077_academy_audiovisual_exam_admission");

  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0063_channel_private_test_receipts");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0061_channel_provisioning_drafts");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0060_cockpit_browser_auth");
  assert.deepEqual((await runMigrations({connectionString, direction:"up"})).applied, ["0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);

  const workspace = {workspaceId};
  const cockpit = new PostgresEditorialBrowserAuthRepository<WorkspaceBrowserScope>(pool, workspace);
  const stateHash = hash("cockpit-state"), browserHash = hash("cockpit-browser"), at = now();
  assert.equal(await cockpit.createLoginAttempt({stateHash, browserHash, scope:workspace, createdAt:at, expiresAt:new Date(at.getTime()+300000)}), true);
  assert.equal(await repository.consumeLoginAttempt(stateHash, browserHash, at), null);
  assert.deepEqual(await cockpit.consumeLoginAttempt(stateHash, browserHash, at), workspace);
  assert.equal(await cockpit.consumeLoginAttempt(stateHash, browserHash, at), null);

  const workspaceBinding = {...binding, scope:workspace};
  const issued = {...session(), binding:workspaceBinding};
  assert.equal(await cockpit.createSession(issued), true);
  assert.equal((await cockpit.findSession(issued.tokenHash, workspaceBinding, now()))?.id, issued.id);
  assert.equal(await repository.findSession(issued.tokenHash, binding, now()), null);
  assert.equal(await cockpit.findSession(issued.tokenHash, workspaceBinding, issued.expiresAt), null);
  await pool.query("UPDATE users SET status='DISABLED' WHERE id=$1", [binding.ownerId]);
  assert.equal(await cockpit.findSession(issued.tokenHash, workspaceBinding, now()), null);
  await pool.query("UPDATE users SET status='ACTIVE' WHERE id=$1", [binding.ownerId]);
  await cockpit.revokeSession(issued.tokenHash, workspaceBinding, now());
  assert.equal(await cockpit.findSession(issued.tokenHash, workspaceBinding, now()), null);
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0063_channel_private_test_receipts");
  assert.equal((await runMigrations({connectionString, direction:"down"})).rolledBack, "0061_channel_provisioning_drafts");
  await assert.rejects(() => runMigrations({connectionString, direction:"down"}), /refuses to destroy cockpit browser authentication evidence/u);
});

test("cockpit reads stay in the selected workspace and a versioned pause changes only its own active channel", async () => {
  const otherWorkspace = randomUUID(), otherChannel = randomUUID();
  await pool.query("INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Other','other','ACTIVE','Europe/Paris')", [otherWorkspace]);
  await pool.query("INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,country,timezone,status) VALUES($1,$2,'Other','other','Tech','fr','FR','Europe/Paris','ACTIVE')", [otherChannel,otherWorkspace]);
  const cockpit = new PostgresCockpitRepository(pool);
  const page = {limit:25,offset:0};
  assert.equal((await cockpit.channels(scope.workspaceId,page))[0]?.id,scope.channelProfileId);
  assert.equal((await cockpit.channels(scope.workspaceId,page)).length,1);
  assert.equal((await cockpit.channels(otherWorkspace,page))[0]?.id,otherChannel);
  assert.equal((await cockpit.overview(scope.workspaceId)).coreStatus,"RESPONDING");
  assert.deepEqual(await cockpit.videos(scope.workspaceId,page),[]);
  assert.deepEqual(await cockpit.productions(scope.workspaceId,page),[]);
  assert.equal(await cockpit.video(scope.workspaceId,randomUUID()),null);
  assert.equal(await cockpit.production(scope.workspaceId,randomUUID()),null);

  const command = {workspaceId:scope.workspaceId,channelId:scope.channelProfileId,actorId:binding.ownerId,
    expectedVersion:1,paused:true,correlationId:randomUUID()};
  assert.equal(await cockpit.setPaused({...command,channelId:otherChannel}),null);
  const outcomes = await Promise.all([cockpit.setPaused(command),cockpit.setPaused(command)]);
  assert.equal(outcomes.filter(Boolean).length,1);
  assert.equal(outcomes.find(Boolean)?.status,"PAUSED");
  assert.equal((await cockpit.channels(otherWorkspace,page))[0]?.status,"ACTIVE");
  assert.equal((await cockpit.channels(scope.workspaceId,page))[0]?.resumeAllowed,true);
  const channel = (await pool.query("SELECT status,version,production_start_paused_at FROM channel_profiles WHERE id=$1",[scope.channelProfileId])).rows[0];
  assert.equal(channel.status,"ACTIVE");
  assert.equal(channel.version,1);
  assert.ok(channel.production_start_paused_at instanceof Date);
  assert.equal((await cockpit.setPaused({...command,expectedVersion:2,paused:false,correlationId:randomUUID()}))?.status,"ACTIVE");
  assert.deepEqual((await pool.query("SELECT action FROM audit_logs WHERE resource_type='CHANNEL_PROFILE' AND resource_id=$1 ORDER BY created_at", [scope.channelProfileId])).rows.map((event) => event.action),[
    "COCKPIT_CHANNEL_PAUSED","COCKPIT_CHANNEL_RESUMED",
  ]);
});
