import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { Queue } from "bullmq";
import {
  academyExamFingerprint, academyExamRoles, academyExamVersion, academyPilotStepQueue,
  codexCloudExamAdmissionChallenge, prepareAcademyExam, RecoverAcademyPilotProgression, ReconstructStepJobs,
  type AcademyExamAuthority, type AcademyExamRequest, type CodexCloudExecutionEvidence, type SpecialistExecutionReceipt,
} from "@mediapilot/application";
import { createDatabasePool, PostgresAcademyPilotProgressionRepository,
  PostgresCodexCloudDispatchRepository, PostgresStepJobRecoveryRepository, PostgresStepWorkerRepository } from "@mediapilot/db";
import { runMigrations } from "../../../packages/db/src/migrations/migration-runner.js";
import { createCodexCloudAcademyPilotStepRegistry } from "../src/handlers/academy-pilot-handler-composition.js";
import { createCollectiveAcademyRecoveryExecutor } from "../src/recovery/academy-pilot-recovery-composition.js";
import { requiredPreS11ProductionStepJobs } from "../src/bullmq/pre-s11-production-step-handler-registry.js";
import { BullMqPreS11StepWorker, ExecuteStepJobFactory } from "../src/bullmq/bullmq-pre-s11-step-worker.js";
import { BullMqStepJobQueueRegistry, BullMqStepJobRecoveryPublisher } from "../src/bullmq/bullmq-step-job-recovery.publisher.js";
import { PostgresStepJobAdmissionCoordinator } from "../src/bullmq/postgres-step-job-admission-coordinator.js";
import { parseRedisConnection } from "../src/bullmq/redis-connection.js";

const databaseUrl=process.env.DATABASE_URL,redisUrl=process.env.REDIS_URL;
const enabled=process.env.MEDIAPILOT_DB_TESTS==="1"&&process.env.MEDIAPILOT_REDIS_TESTS==="1";
const integration=enabled?test:test.skip;
const sha=(data:string|Buffer)=>createHash("sha256").update(data).digest("hex");

integration("qualified Academy provider uses the shared real Redis worker, durable PostgreSQL admission and progression",async()=>{
  if(!databaseUrl||!redisUrl||!new URL(databaseUrl).pathname.endsWith("_test"))throw new Error("Disposable PostgreSQL and Redis required");
  const name="academy_runtime_"+randomUUID().replaceAll("-","")+"_test";
  const admin=createDatabasePool({connectionString:databaseUrl,maxConnections:1});
  await admin.query(`CREATE DATABASE "${name}"`);
  const url=new URL(databaseUrl);url.pathname="/"+name;
  const pool=createDatabasePool({connectionString:url.toString(),maxConnections:8});
  const connection=parseRedisConnection(redisUrl);
  const queue=new Queue(academyPilotStepQueue,{connection});
  const queues=new BullMqStepJobQueueRegistry(connection);
  const publisher=new BullMqStepJobRecoveryPublisher(queues,{admissionCoordinator:new PostgresStepJobAdmissionCoordinator(pool,8),admissionLimit:64});
  const outcomes:string[]=[];let worker:BullMqPreS11StepWorker|undefined;
  try {
    await runMigrations({connectionString:url.toString(),direction:"up"});
    await queue.waitUntilReady();await queue.obliterate({force:true});
    const request:AcademyExamRequest={requestId:randomUUID(),workspaceId:randomUUID(),channelProfileId:randomUUID(),requestedBy:randomUUID(),
      correlationId:randomUUID(),examId:"ORPHEE-A",packetSha256:sha("synthetic transport fixture")};
    const repositorySha="a".repeat(40),vps=generateKeyPairSync("ed25519"),cloud=generateKeyPairSync("ed25519");
    const runtime=createCodexCloudAcademyPilotStepRegistry(requiredPreS11ProductionStepJobs.map(step=>({...step,handler:{
      async execute(){throw new Error("production must not execute a specialist transport job");}}})),{pool,repositorySha,
      publicKey:cloud.publicKey.export({format:"pem",type:"spki"}).toString(),vpsPublicKey:vps.publicKey.export({format:"pem",type:"spki"}).toString()});
    assert(runtime.vpsExamAuthority&&runtime.transactionAuthority);
    const repo=runtime.vpsExamAuthority;
    const now=new Date(),expiry=new Date(now.getTime()+600000).toISOString();
    const authority:AcademyExamAuthority={requestFingerprint:academyExamFingerprint(request),ownerAuthorized:true,isolatedPedagogicalContext:true,
      academyVersion:academyExamVersion,expiresAt:expiry,authorityRef:"synthetic:transport",executors:academyExamRoles(request.examId).map(roleId=>{
        const executorId="codex-vps:"+randomUUID();return {roleId,executorId,authorizationRef:"codex-vps:"+codexCloudExamAdmissionChallenge(request,roleId,executorId,repositorySha),
          billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false};})};
    const plan=prepareAcademyExam(request,authority,now);
    await pool.query("INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Transport fixture',$2,'ACTIVE','Europe/Paris')",[request.workspaceId,"academy-"+request.workspaceId]);
    await pool.query("INSERT INTO users(id,email,display_name,status) VALUES($1,$2,'Transport fixture','ACTIVE')",[request.requestedBy,request.requestedBy+"@example.invalid"]);
    await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[request.workspaceId,request.requestedBy]);
    await pool.query("INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status,automation_level) VALUES($1,$2,'Transport fixture',$3,'science','fr','Europe/Paris','ACTIVE',0)",
      [request.channelProfileId,request.workspaceId,"academy-"+request.channelProfileId]);
    await pool.query("INSERT INTO workflow_definitions(id,key,version_number,status,graph,content_hash) VALUES(gen_random_uuid(),$1,$2,'PUBLISHED',$3::jsonb,$4)",
      [plan.workflow.key,plan.workflow.versionNumber,plan.workflow.graph,plan.workflowContentHash]);
    const wrap=(value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value));return {payload:bytes.toString("base64"),signature:sign(null,bytes,vps.privateKey).toString("base64")};};
    const audit=(action:string,resourceType:string,resourceId:string,summary:unknown)=>pool.query(
      "INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary) VALUES(gen_random_uuid(),$1,'SYSTEM','codex-vps-attestor',$2,$3,$4,$5,$6::jsonb)",
      [request.workspaceId,action,resourceType,resourceId,request.correlationId,summary]);
    // Synthetic signatures exercise real transport and authority. They do not certify a role.
    await audit("ACADEMY_EXAM_CODEX_AUTHORIZED","WORKFLOW_RUN",request.requestId,{evidence:wrap({schemaVersion:"codex-vps.academy-exam-admission.v1",authority,
      expiresAt:expiry,quotaObservedAt:now.toISOString(),proofs:authority.executors.map(executor=>({threadId:executor.executorId.slice("codex-vps:".length),turnId:randomUUID(),commandId:randomUUID(),repositorySha,
        challengeSha256:executor.authorizationRef.slice("codex-vps:".length),commandOutputSha256:sha("synthetic enrollment"),completedAt:now.toISOString()}))})});
    assert.equal((await repo.admit(request)).created,true);assert.equal((await repo.admit(request)).created,false);
    worker=new BullMqPreS11StepWorker(runtime.registry,new ExecuteStepJobFactory(new PostgresStepWorkerRepository(pool)),{connection,concurrency:1,workerId:"academy-runtime-fixture",
      onResult:result=>outcomes.push(result.outcome),onError:error=>outcomes.push(String(error))});
    await worker.start();
    const reconstruct=new ReconstructStepJobs(new PostgresStepJobRecoveryRepository(pool),publisher);
    const recovery=createCollectiveAcademyRecoveryExecutor({pilot:new RecoverAcademyPilotProgression(new PostgresAcademyPilotProgressionRepository(pool,runtime.transactionAuthority)),
      cloudExams:runtime.examAuthority,vpsExams:repo,onSourceError:(_,error)=>assert.fail(String(error))});
    const dispatch=new PostgresCodexCloudDispatchRepository(pool,"codex-vps");const other=new PostgresCodexCloudDispatchRepository(pool,"codex-cloud");
    let candidate:CodexCloudExecutionEvidence|undefined;
    for (const step of plan.steps) {
      assert.equal((await reconstruct.execute({batchSize:10,now:new Date()})).publishedCount,1);
      let claimed:Awaited<ReturnType<typeof dispatch.claimNext>>=null;
      for(let index=0;index<200&&!claimed;index++){assert.equal(await other.claimNext(),null);claimed=await dispatch.claimNext();if(!claimed)await delay(25);}
      assert(claimed);assert.equal(claimed.binding.stepRunId,step.id);assert.equal(await dispatch.claimNext(),null);
      const {binding}=claimed,executionTime=new Date().toISOString();
      const artifact=candidate?Buffer.from(JSON.stringify({academyVersion:academyExamVersion,examId:request.examId,packetSha256:request.packetSha256,
        artifactSha256:candidate.receipt.artifactSha256,rubric:{academyVersion:academyExamVersion,criticalFaults:[],criteria:[
          ["expertise",2500],["deliverable",2500],["reliability",2000],["autonomy",1500],["instructions",1000],["cost",500],
        ].map(([id,pointsHundredths])=>({id,pointsHundredths,observation:"Synthetic transport fixture",evidenceRefs:["artifact:"+candidate!.receipt.artifactSha256,"packet:"+request.packetSha256]})),
        costEvidence:{kind:"MEASURED",reference:"quota:"+candidate.quotaObservedAt}}})):Buffer.from("Synthetic runtime delivery.");
      const threadId=binding.executorId.slice("codex-vps:".length),turnId=randomUUID();const {reviewTarget,...base}=binding;
      const receipt:SpecialistExecutionReceipt={...base,executionId:"codex-vps:"+turnId,artifactRef:"codex-vps:"+threadId+":"+turnId,artifactSha256:sha(artifact),
        ...(reviewTarget?{review:{targetMissionId:reviewTarget.missionId,targetSha256:reviewTarget.artifactSha256,verdict:"APPROVE" as const,rationale:"Synthetic transport fixture"}}:{})};
      const evidence:CodexCloudExecutionEvidence={schemaVersion:"codex-vps.academy-execution.v1",binding,receipt,proof:{threadId,turnId,commandId:randomUUID(),repositorySha,
        challengeSha256:claimed.challengeSha256,commandOutputSha256:sha("synthetic transport proof"),completedAt:executionTime},artifact:artifact.toString("base64"),quotaObservedAt:executionTime,expiresAt:expiry};
      const initial=outcomes.length;
      await audit("ACADEMY_M0_CODEX_EXECUTED","STEP_RUN",step.id,{attemptId:binding.attemptId,evidence:wrap(evidence)});candidate??=evidence;
      for(let i=0;i<200&&outcomes.length===initial;i++)await delay(25);
      assert.equal(outcomes.length,initial+1);
      assert.equal(outcomes.at(-1),"SUCCEEDED");
      const progressed=await recovery.execute({batchSize:10});assert.equal(progressed.progressedCount,1);assert.deepEqual(progressed.failures,[]);
    }
    assert.deepEqual(outcomes,["SUCCEEDED","SUCCEEDED"]);
    assert.equal((await pool.query("SELECT status FROM workflow_runs WHERE id=$1",[request.requestId])).rows[0]?.status,"SUCCEEDED");
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM job_attempts WHERE status='COMPLETED'")).rows[0]?.count,2);
    assert.equal((await reconstruct.execute({batchSize:10,now:new Date()})).selectedCount,0);
  }finally{
    await worker?.close();await queues.close();await queue.obliterate({force:true});await queue.close();
    await pool.end();await admin.query(`DROP DATABASE "${name}"`);await admin.end();
  }
});
