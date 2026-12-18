import { authorizeProductionStartFixture, clearProductionStartFixtures } from "./helpers/production-start-fixture.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client } from "pg";
import {
  BootstrapS11PrivateProduction, ProgressS11PrivateWorkflow, RetryWorkflowStep,
  scientificPilotFinalMuxContinuationAuthorityV1 as a,
  type BootstrappedProductionRuntime, type ScientificPilotFinalMuxContinuationInput,
  type StepRunJson, type StoryApprovedKickoffEventV1,
} from "@mediapilot/application";
import { approvedVarietyPolicyV1, createRenderPlanFreezeV1, createRenderPlanV1, evaluateVarietyV1 } from "@mediapilot/domain";
import {
  createDatabasePool, PostgresProductionBootstrapRepository, PostgresStoryApprovedKickoffRepository,
  PostgresStoryRepository, PostgresS11PrivateDagProgressionRepository, PostgresStepWorkerRepository,
  PostgresWorkflowDeadLetterRepository, PostgresRenderPlanFreezeRepository,
  PostgresScientificPilotFinalMuxContinuationRepository, publishYoutubeLongformS11PrivateWorkflowV1, publishPromptsV1,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES as pilot } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import { seedCurrentAuthorityPair } from "./helpers/story-authority-fixture.js";

const databaseUrl=process.env.DATABASE_URL;
if(!databaseUrl || process.env.MEDIAPILOT_DB_TESTS!=="1" || process.env.MEDIAPILOT_DB_SEED!=="1"
  || !new URL(databaseUrl).pathname.slice(1).endsWith("_test"))throw new Error("Scientific continuation tests require disposable seeded PostgreSQL.");
const databaseName=`scientific_mux_continuation_${process.pid}_test`,url=new URL(databaseUrl);url.pathname="/"+databaseName;
const connectionString=url.toString();
let pool:ReturnType<typeof createDatabasePool>;
async function admin(operation:(client:Client)=>Promise<unknown>){
  const endpoint=new URL(databaseUrl!);endpoint.pathname="/postgres";const client=new Client({connectionString:endpoint.toString()});
  try{await client.connect();return await operation(client);}finally{await client.end();}
}
async function drop(){await admin(async client=>{
  await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()",[databaseName]);
  await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
});}
test.beforeEach(async()=>{
  if(pool)await pool.end();await drop();await admin(client=>client.query(`CREATE DATABASE "${databaseName}"`));
  await runMigrations({connectionString,direction:"up"});
  pool=createDatabasePool({connectionString,maxConnections:10});
});
test.after(async()=>{if(pool)await pool.end();await drop();});
const correlationId="97000000-0000-4000-8000-000000000001",storyId="97000000-0000-4000-8000-000000000002";
const strategyId="97000000-0000-4000-8000-000000000003",templateId="97000000-0000-4000-8000-000000000004";
const ownerId=pilot.owner.id,audioId="97000000-0000-4000-8000-000000000005",generationId="97000000-0000-4000-8000-000000000006";
const timingId="97000000-0000-4000-8000-000000000007",unitId="97000000-0000-4000-8000-000000000008";
const audioSha="b".repeat(64),timingHash="c".repeat(64),planId="scientific-pilot-final-mux-plan-fixture";
const objectKey=`workspaces/${a.workspaceId}/production/${a.productionRunId}/audio.wav`;
function request():ScientificPilotFinalMuxContinuationInput {
  return {workspaceId:a.workspaceId,workflowRunId:a.workflowRunId,stepRunId:a.stepRunId,expectedVersion:7,
    requestedBy:ownerId,correlationId,reason:"Explicit one-use continuation after deployment verification of the qualified mux fix.",
    sourceRevision:a.requiredFixRevision,deploymentRevision:"d".repeat(40),now:new Date()};
}
async function claim(runtime:BootstrappedProductionRuntime,key:string){
  const found=await pool.query<{job_id:string;queue_name:string;attempt_number:number;step_id:string}>(`SELECT job.job_id,job.queue_name,job.attempt_number,s.id AS step_id
    FROM job_attempts job JOIN step_runs s ON s.id=job.step_run_id WHERE s.workflow_run_id=$1 AND s.step_key=$2 AND job.status='QUEUED'`,
    [runtime.workflowRunId,key]);
  assert.equal(found.rowCount,1);const job=found.rows[0]!;
  const result=await new PostgresStepWorkerRepository(pool).claim({workspaceId:a.workspaceId,workflowRunId:a.workflowRunId,
    stepRunId:job.step_id,stepKey:key,jobId:job.job_id,queueName:job.queue_name,attemptNumber:job.attempt_number,
    workerId:"scientific-fixture-worker",leaseDurationMs:60000});
  assert.equal(result.outcome,"CLAIMED");if(result.outcome!=="CLAIMED")throw new Error("Fixture claim failed.");
  return result.stepRun;
}
async function complete(runtime:BootstrappedProductionRuntime,key:string,output:StepRunJson){
  const value=await claim(runtime,key);
  assert.equal(await new PostgresStepWorkerRepository(pool).complete({stepRunId:value.id,jobAttemptId:value.jobAttemptId,
    workerId:value.leaseOwner,expectedVersion:value.version,outputRef:output}),true);
}
async function fail(runtime:BootstrappedProductionRuntime,errorCode:string){
  const value=await claim(runtime,"render.video");
  const result=await new PostgresStepWorkerRepository(pool).fail({stepRunId:value.id,jobAttemptId:value.jobAttemptId,
    workerId:value.leaseOwner,expectedVersion:value.version,retryable:false,terminalStatus:"BLOCKED",errorCode,
    errorDetails:{classification:"PERMANENT",message:"Simulated external renderer failure.",details:{cause:"Final media streams diverge from the playable AV policy."}}});
  assert.ok(result);
}
async function fixture(options:{scriptHash?:string;firstError?:string;invalidPlanReference?:boolean}={}){
  await seedPilotProfile({connectionString});
  // Independent scoped fixtures, created with all normal PostgreSQL guards enabled.
  await pool.query(`INSERT INTO workspaces(id,name,slug,status,default_timezone,created_at,updated_at)
    SELECT $1,'Scientific pilot fixture','scientific-pilot-fixture',status,default_timezone,created_at,updated_at FROM workspaces WHERE id=$2`,
    [a.workspaceId,pilot.workspace.id]);
  await pool.query(`INSERT INTO workspace_memberships(workspace_id,user_id,role,created_at) VALUES($1,$2,'OWNER',now())`,[a.workspaceId,ownerId]);
  await pool.query(`INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,country,timezone,status,automation_level,created_at,updated_at,version)
    SELECT $1,$2,'Scientific pilot fixture','scientific-pilot-fixture',niche,language,country,timezone,status,automation_level,created_at,updated_at,1
    FROM channel_profiles WHERE id=$3`,[a.channelProfileId,a.workspaceId,pilot.channelProfile.id]);
  const sourceIds=[randomUUID(),randomUUID()],itemIds=[randomUUID(),randomUUID()];
  for(let i=0;i<2;i++){
    await pool.query(`INSERT INTO sources(id,workspace_id,name,source_type,base_url,language,trust_score,fetch_policy,status,created_at)
      SELECT $1,$2,name,source_type,$3,language,trust_score,fetch_policy,status,created_at FROM sources WHERE id=$4`,
      [sourceIds[i],a.workspaceId,"https://scientific-fixture.test/source/"+i,pilot.sources[i]!.id]);
    await pool.query(`INSERT INTO source_items(id,source_id,external_id,canonical_url,title,published_at,fetched_at,content_text,content_hash,metadata,safety_status)
      SELECT $1,$2,external_id,$3,title,published_at,fetched_at,content_text,content_hash,metadata,safety_status FROM source_items WHERE id=$4`,
      [itemIds[i],sourceIds[i],"https://scientific-fixture.test/item/"+i,pilot.sourceItems[i]!.id]);
  }
  const pair=await seedCurrentAuthorityPair(pool,{workspaceId:a.workspaceId,channelProfileId:a.channelProfileId,actorId:ownerId,
    strategyVersionId:strategyId,templateVersionId:templateId,versionNumber:1});
  await new PostgresStoryRepository(pool).create({id:storyId,workspaceId:a.workspaceId,channelProfileId:a.channelProfileId,
    topicCandidateId:null,title:"Scientific continuation fixture",angle:pilot.story.angle,promise:pilot.story.promise,
    whyNow:pilot.story.whyNow,viewerValue:pilot.story.viewerValue,editorialOpportunityRef:null,differentiationStatement:null,
    audience:pilot.story.audience,summary:pilot.story.summary,riskLevel:"LOW"});
  for(let i=0;i<2;i++){
    await pool.query("INSERT INTO story_sources(story_id,source_item_id,role,claim_notes,verified_at,verified_by) VALUES($1,$2,$3,'Fixture verified source',now(),$4)",
      [storyId,itemIds[i],i===0?"PRIMARY":"CORROBORATING",ownerId]);
    await pool.query(`INSERT INTO story_facts(id,story_id,statement,fact_type,confidence,status,source_refs,created_at)
      VALUES($1,$2,$3,'DATE',1,'VERIFIED',$4::jsonb,now())`,[randomUUID(),storyId,"Verified fixture fact "+i,JSON.stringify([itemIds[i]])]);
  }
  await pool.query("UPDATE stories SET status='READY_FOR_REVIEW' WHERE id=$1",[storyId]);
  await new PostgresStoryRepository(pool).approve({workspaceId:a.workspaceId,storyId,approvedBy:ownerId,expectedVersion:1,correlationId});
  const event=(await pool.query<{id:string;created_at:Date;payload:StoryApprovedKickoffEventV1["payload"]}>(
    "SELECT id,created_at,payload FROM outbox_events WHERE event_type='StoryApproved.v1' AND aggregate_id=$1",[storyId])).rows[0]!;
  const receipt=await new PostgresStoryApprovedKickoffRepository(pool).receive({schemaVersion:1,eventId:event.id,eventType:"StoryApproved.v1",
    workspaceId:a.workspaceId,aggregateType:"STORY",aggregateId:storyId,correlationId,causationId:null,createdAt:event.created_at.toISOString(),payload:event.payload});
  await publishYoutubeLongformS11PrivateWorkflowV1(pool);
  const stepKeys=["editorial.ensure_story","editorial.generate_script","review.script","media.generate_voice","media.resolve_assets",
    "render.build_plan","render.video","quality.run","media.thumbnail","review.production","platform.upload"];
  const ids=[a.productionRunId,a.workflowRunId,...stepKeys.map(key=>key==="render.video"?a.stepRunId:randomUUID())];
  await authorizeProductionStartFixture(pool,receipt.id);
  const runtime=await new BootstrapS11PrivateProduction(new PostgresProductionBootstrapRepository(pool),{async assert(){}},()=>ids.shift()!)
    .execute({kickoffReceiptId:receipt.id});
  await publishPromptsV1(pool,{workspaceId:a.workspaceId,publishedBy:ownerId});
  const prompt=(await pool.query<{id:string}>("SELECT id FROM prompt_versions WHERE status='PUBLISHED' ORDER BY id LIMIT 1")).rows[0]!;
  const scriptHash=options.scriptHash??a.scriptHash;
  await pool.query(`INSERT INTO script_versions(id,story_id,version_number,format_key,prompt_version_id,language,story_version,facts_version,
    output_schema_id,input_hash,output_hash,structured_output,title_candidate,script_text,word_count,estimated_duration_ms,fact_map,status,approved_by,approved_at)
    VALUES($1,$2,1,'YOUTUBE_LONG',$3,'fr',2,1,'mediapilot://prompts/script/output/v1',$4,$5,'{}'::jsonb,'Scientific fixture','Fixture approved text',3,$6,'{}'::jsonb,'APPROVED',$7,now())`,
    [a.scriptVersionId,storyId,prompt.id,"a".repeat(64),scriptHash,a.canonicalDurationMs,ownerId]);
  await pool.query(`INSERT INTO script_units(id,script_version_id,position,unit_type,text,visual_intent,fact_ids,estimated_duration_ms)
    VALUES($1,$2,1,'EXPLANATION','Fixture approved text','Scientific template','[]'::jsonb,$3)`,[unitId,a.scriptVersionId,a.canonicalDurationMs]);
  const metadata={artifactId:audioId,generationKey:"audio-master.v1:scientific-fixture",scriptVersionId:a.scriptVersionId,voiceConfigVersion:"fixture-voice-v1"};
  await pool.query(`INSERT INTO artifacts(id,workspace_id,production_run_id,artifact_type,object_key,mime_type,size_bytes,sha256,duration_ms,metadata,status,created_at,ready_at)
    VALUES($1,$2,$3,'AUDIO',$4,'audio/wav',1000,$5,$6,$7::jsonb,'READY',now(),now())`,
    [audioId,a.workspaceId,a.productionRunId,objectKey,audioSha,a.canonicalDurationMs,JSON.stringify(metadata)]);
  const at=new Date(Date.now()-1000).toISOString();
  const plan=createRenderPlanV1({renderPlanId:planId,workspaceId:a.workspaceId,channelProfileId:a.channelProfileId,productionRunId:a.productionRunId,
    versionNumber:1,status:"VALIDATED",scriptVersionId:a.scriptVersionId,scriptContentHash:scriptHash,
    audioMaster:{generationId,artifactId:audioId,artifactSha256:audioSha,durationMs:a.canonicalDurationMs},
    narrativeTiming:{timingId,timingHash,scriptVersionId:a.scriptVersionId,generationId,artifactId:audioId,durationMs:a.canonicalDurationMs,
      units:[{scriptUnitId:unitId,position:1,startMs:0,endMs:a.canonicalDurationMs}]},
    templateVersion:{templateVersionId:templateId,templateVersion:pair.template.content.templateVersion,contentHash:pair.template.content.contentHash},
    varietyPolicy:{policyVersion:approvedVarietyPolicyV1.policyVersion,policyHash:approvedVarietyPolicyV1.contentHash,thresholds:approvedVarietyPolicyV1.thresholds},
    scenes:[{sceneId:"scientific-scene",position:1,startMs:0,endMs:a.canonicalDurationMs,durationMs:a.canonicalDurationMs,narrativeUnitIds:[unitId],layoutId:null,assets:[]}],
    createdAt:at,validatedAt:at,frozenAt:null,supersededAt:null});
  const selections=[{sceneId:"scientific-scene",outcome:"TEMPLATE_ONLY" as const,reasonCode:"NO_ELIGIBLE_ASSET" as const,asset:null}];
  const varietyReport=evaluateVarietyV1({policy:approvedVarietyPolicyV1,renderPlan:plan,sceneSelections:selections,historicalRenderPlans:[]});
  const freeze=createRenderPlanFreezeV1({sourceRenderPlan:plan,varietyReport,sceneSelections:selections,historicalRenderPlans:[],assets:[],storyId,frozenAt:new Date().toISOString()});
  await new PostgresRenderPlanFreezeRepository(pool).freeze(freeze);
  const outputs:Record<string,StepRunJson>={
    "editorial.ensure_story":{storyId},"editorial.generate_script":{scriptVersionId:a.scriptVersionId,outputHash:scriptHash},
    "review.script":{scriptVersionId:a.scriptVersionId,outputHash:scriptHash,status:"APPROVED",approvedBy:ownerId},
    "media.generate_voice":{schemaVersion:"audio-master-ref.v1",artifactId:audioId,generationId,artifactSha256:audioSha,objectKey,timingId,timingHash,durationMs:a.canonicalDurationMs},
    "media.resolve_assets":{status:"TEMPLATE_ONLY",freezeCandidate:"scientific-fixture"},
    "render.build_plan":{renderPlanId:planId,freezeIdentity:freeze.freezeIdentity,freezeContentHash:options.invalidPlanReference?"0".repeat(64):freeze.freezeContentHash},
    "media.thumbnail":{status:"SUCCEEDED",sha256:"e".repeat(64)},
  };
  const progress=new ProgressS11PrivateWorkflow(new PostgresS11PrivateDagProgressionRepository(pool));
  for(let i=0;i<12;i++){
    const queued=await pool.query<{step_key:string}>("SELECT step_key FROM step_runs WHERE workflow_run_id=$1 AND status='QUEUED' AND step_key<>'render.video' ORDER BY id LIMIT 1",[a.workflowRunId]);
    const key=queued.rows[0]?.step_key;if(!key)break;await complete(runtime,key,outputs[key]!);await progress.execute({workflowRunId:a.workflowRunId});
  }
  await fail(runtime,options.firstError??"VIDEO_CONCAT_PROCESS_FAILED");
  const version=(await pool.query<{version:number}>("SELECT version FROM step_runs WHERE id=$1",[a.stepRunId])).rows[0]!.version;
  await new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({workspaceId:a.workspaceId,workflowRunId:a.workflowRunId,
    stepRunId:a.stepRunId,requestedBy:ownerId,correlationId,expectedVersion:version,reason:"Initial allowed fixture retry."});
  await fail(runtime,"FINAL_MEDIA_OUTPUT_INVALID");
  assert.equal((await pool.query("SELECT version FROM step_runs WHERE id=$1",[a.stepRunId])).rows[0]?.version,7);
  return {runtime,freeze};
}
async function preserved(){
  return (await pool.query(`SELECT step_key,status,attempt_count,output_ref FROM step_runs WHERE workflow_run_id=$1 AND step_key<>'render.video' ORDER BY step_key`,[a.workflowRunId])).rows;
}
test("one official concurrent continuation preserves script, voice, plan and attempts and admits only job three",async()=>{
  const {runtime}=await fixture(),before=await preserved();
  const history=(await pool.query("SELECT * FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number",[a.stepRunId])).rows;
  const repository=new PostgresScientificPilotFinalMuxContinuationRepository(pool),input=request();
  const [first,second]=await Promise.all([repository.admit(input),repository.admit({...input,now:new Date()})]);
  assert.deepEqual(first,second);assert.equal(first.nextAttemptNumber,3);assert.equal(first.maxUses,1);assert.equal(first.receiptId,a.receiptId);
  const step=(await pool.query("SELECT status,version,attempt_count,max_attempts,manual_retry_count,max_manual_retries,reconciled_replay_count FROM step_runs WHERE id=$1",[a.stepRunId])).rows[0];
  assert.deepEqual(step,{status:"QUEUED",version:8,attempt_count:2,max_attempts:1,manual_retry_count:2,max_manual_retries:2,reconciled_replay_count:0});
  assert.deepEqual(await preserved(),before);
  const jobs=(await pool.query("SELECT * FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number",[a.stepRunId])).rows;
  assert.equal(jobs.length,3);assert.deepEqual(jobs.slice(0,2),history);
  assert.equal(jobs[2]?.recovery_policy,"AUTOMATIC");assert.equal(jobs[2]?.job_id,first.jobId);
  assert.equal((await pool.query("SELECT id FROM audit_logs WHERE id=$1",[a.receiptId])).rowCount,1);
  const claimed=await claim(runtime,"render.video");assert.equal(claimed.attemptCount,3);assert.equal(claimed.manualRetryCount,2);
  await new PostgresStepWorkerRepository(pool).fail({stepRunId:claimed.id,jobAttemptId:claimed.jobAttemptId,workerId:claimed.leaseOwner,
    expectedVersion:claimed.version,errorCode:"FINAL_MEDIA_OUTPUT_INVALID",errorDetails:{classification:"PERMANENT"},retryable:false,terminalStatus:"BLOCKED"});
  assert.deepEqual(await repository.admit(input),first);assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[a.stepRunId])).rowCount,3);
  await assert.rejects(new RetryWorkflowStep(new PostgresWorkflowDeadLetterRepository(pool)).execute({workspaceId:a.workspaceId,workflowRunId:a.workflowRunId,
    stepRunId:a.stepRunId,requestedBy:ownerId,correlationId,expectedVersion:10,reason:"A fourth attempt is forbidden."}),{code:"STEP_RUN_RETRY_NOT_ALLOWED"});
  assert.deepEqual(await preserved(),before);
});
test("wrong scope, actor, correlation, version, revision or conflicting replay cannot admit work",async()=>{
  await fixture();const repository=new PostgresScientificPilotFinalMuxContinuationRepository(pool),input=request();
  for(const changed of [{workspaceId:randomUUID()},{workflowRunId:randomUUID()},{stepRunId:randomUUID()},
    {requestedBy:randomUUID()},{correlationId:randomUUID()},{expectedVersion:8},{sourceRevision:"0".repeat(40)},{deploymentRevision:"HEAD"}])
    await assert.rejects(repository.admit({...input,...changed}));
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[a.stepRunId])).rowCount,2);
  await repository.admit(input);
  await assert.rejects(repository.admit({...input,reason:"A different approval must not replace the one-use receipt."}),{code:"RENDER_VIDEO_CONTINUATION_CONFLICT"});
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[a.stepRunId])).rowCount,3);
});
test("changed approved script identity fails closed without touching the preserved run",async()=>{
  await fixture({scriptHash:"f".repeat(64)});
  await assert.rejects(new PostgresScientificPilotFinalMuxContinuationRepository(pool).admit(request()),{code:"RENDER_VIDEO_CONTINUATION_CONFLICT"});
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[a.stepRunId])).rowCount,2);
});
test("wrong first failure history fails closed",async()=>{
  await fixture({firstError:"VIDEO_CONCAT_OUTPUT_INVALID"});
  await assert.rejects(new PostgresScientificPilotFinalMuxContinuationRepository(pool).admit(request()),{code:"RENDER_VIDEO_CONTINUATION_CONFLICT"});
});
test("uncertain effects cannot grant a continuation",async()=>{
  await fixture();
  await pool.query("UPDATE step_runs SET error_details=error_details||$2::jsonb WHERE id=$1",[a.stepRunId,JSON.stringify({reconciliationRequired:true})]);
  await assert.rejects(new PostgresScientificPilotFinalMuxContinuationRepository(pool).admit(request()),{code:"RENDER_VIDEO_CONTINUATION_CONFLICT"});
});
test("a mismatched frozen-plan reference cannot grant a continuation",async()=>{
  await fixture({invalidPlanReference:true});
  await assert.rejects(new PostgresScientificPilotFinalMuxContinuationRepository(pool).admit(request()),{code:"RENDER_VIDEO_CONTINUATION_CONFLICT"});
});
test("existing READY video master or revoked OWNER blocks admission",async()=>{
  await fixture();const repository=new PostgresScientificPilotFinalMuxContinuationRepository(pool);
  const remainingOwnerId=randomUUID();
  await pool.query(`INSERT INTO users(id,email,display_name,status,created_at)
    SELECT $1,'scientific-second-owner@example.invalid','Scientific remaining owner',status,created_at FROM users WHERE id=$2`,
    [remainingOwnerId,ownerId]);
  await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role,created_at) VALUES($1,$2,'OWNER',now())",
    [a.workspaceId,remainingOwnerId]);
  await pool.query("UPDATE workspace_memberships SET role='OPERATOR' WHERE workspace_id=$1 AND user_id=$2",[a.workspaceId,ownerId]);
  await assert.rejects(repository.admit(request()),{code:"RENDER_VIDEO_CONTINUATION_NOT_ALLOWED"});
  await pool.query("UPDATE workspace_memberships SET role='OWNER' WHERE workspace_id=$1 AND user_id=$2",[a.workspaceId,ownerId]);
  const id=randomUUID();
  await pool.query(`INSERT INTO artifacts(id,workspace_id,production_run_id,artifact_type,object_key,mime_type,size_bytes,sha256,duration_ms,metadata,status,created_at,ready_at)
    VALUES($1,$2,$3,'VIDEO_MASTER',$4,'video/mp4',100,$5,$6,$7::jsonb,'READY',now(),now())`,
    [id,a.workspaceId,a.productionRunId,`workspaces/${a.workspaceId}/production/${a.productionRunId}/ready.mp4`,"a".repeat(64),a.canonicalDurationMs,
      JSON.stringify({artifactId:id,generationKey:"render-video-fixture",scriptVersionId:a.scriptVersionId,voiceConfigVersion:"fixture"})]);
  await assert.rejects(repository.admit(request()),{code:"RENDER_VIDEO_CONTINUATION_CONFLICT"});
});
