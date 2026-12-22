import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import {
  academyExamFingerprint, academyExamRoles, academyExamVersion, academyPilotStepQueue, prepareAcademyExam,
  codexCloudExamAdmissionChallenge, CodexCloudAttestationVerifier, AttestedSpecialistStepHandler, ExecuteStepJob,
  type AcademyExamAuthority, type AcademyExamRequest, type CodexCloudExecutionEvidence,
  type SpecialistExecutionReceipt,
} from "@mediapilot/application";
import { createDatabasePool } from "../src/database.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PostgresAcademyExamRepository } from "../src/workflow/postgres-academy-exam.repository.js";
import { PostgresStepWorkerRepository } from "../src/workflow/postgres-step-worker.repository.js";
import { PostgresCodexCloudDispatchRepository, PostgresCodexCloudSpecialistExecutor } from "../src/workflow/postgres-codex-cloud-specialist-executor.js";

const base = process.env.DATABASE_URL;
if (!base || process.env.MEDIAPILOT_DB_TESTS !== "1" || !new URL(base).pathname.endsWith("_test")) {
  throw new Error("Academy examination integration requires a disposable _test database.");
}
const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

for (const examId of ["OSCAR-A", "ORPHEE-A", "JUSTICE-A", "CLIO-A", "ATHENA-A", "HEPHAISTOS-A", "PENELOPE-DEMO", "HEPHAISTOS-DEMO"] as const) test(`${examId}: official exam Core admission, real job claims, independent assessments and recovery on disposable PostgreSQL`, async () => {
  const provider=examId==="OSCAR-A"?"codex-cloud":"codex-vps";
  const database = "academy_exam_" + randomUUID().replaceAll("-","") + "_test";
  const admin = createDatabasePool({connectionString:base,maxConnections:1});
  await admin.query(`CREATE DATABASE "${database}"`);
  const url = new URL(base);
  url.pathname = "/" + database;
  const pool = createDatabasePool({connectionString:url.toString(),maxConnections:8});
  try {
    await runMigrations({connectionString:url.toString(),direction:"up"});
    assert.equal((await runMigrations({connectionString:url.toString(),direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
    assert.equal((await runMigrations({connectionString:url.toString(),direction:"down"})).rolledBack,
      "0078_academy_collective_exam_admission");
    assert.equal((await runMigrations({connectionString:url.toString(),direction:"down"})).rolledBack,
      "0077_academy_audiovisual_exam_admission");
    assert.equal((await runMigrations({connectionString:url.toString(),direction:"down"})).rolledBack,
      "0076_academy_vps_attestation_provider");
    assert.equal((await runMigrations({connectionString:url.toString(),direction:"down"})).rolledBack,
      "0075_academy_official_exam_admission");
    assert.deepEqual((await runMigrations({connectionString:url.toString(),direction:"up"})).applied,
      ["0075_academy_official_exam_admission","0076_academy_vps_attestation_provider","0077_academy_audiovisual_exam_admission","0078_academy_collective_exam_admission","0079_academy_isolated_business_demo"]);
    const request: AcademyExamRequest={requestId:randomUUID(),workspaceId:randomUUID(),channelProfileId:randomUUID(),
      requestedBy:randomUUID(),correlationId:randomUUID(),examId,packetSha256:sha("synthetic exam packet")};
    await pool.query("INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Exam fixture',$2,'ACTIVE','Europe/Paris')",
      [request.workspaceId,"exam-"+request.workspaceId]);
    await pool.query("INSERT INTO users(id,email,display_name,status) VALUES($1,$2,'Exam fixture','ACTIVE')",
      [request.requestedBy,request.requestedBy+"@example.invalid"]);
    await pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[request.workspaceId,request.requestedBy]);
    await pool.query(`INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status,automation_level)
      VALUES($1,$2,'Exam fixture',$3,'science','fr','Europe/Paris','ACTIVE',0)`,
      [request.channelProfileId,request.workspaceId,"exam-"+request.channelProfileId]);
    const repoSha="a".repeat(40), keys=generateKeyPairSync("ed25519");
    const now=new Date(),expiry=new Date(now.getTime()+600000).toISOString();
    const authority:AcademyExamAuthority={requestFingerprint:academyExamFingerprint(request),ownerAuthorized:true,
      isolatedPedagogicalContext:true,academyVersion:academyExamVersion,expiresAt:expiry,authorityRef:"fixture:exam",
      executors:academyExamRoles(request.examId).map(roleId=>{
        const executorId=provider+":"+randomUUID();
        return {roleId,executorId,authorizationRef:provider+":"+codexCloudExamAdmissionChallenge(request,roleId,executorId,repoSha),
          billingMode:"INCLUDED_QUOTA",additionalBudgetMicros:0,quotaAvailable:true,paidFallbackAllowed:false};
      })};
    const plan=prepareAcademyExam(request,authority,now);
    await pool.query(`INSERT INTO workflow_definitions(id,key,version_number,status,graph,content_hash)
      VALUES(gen_random_uuid(),$1,$2,'PUBLISHED',$3::jsonb,$4)`,
      [plan.workflow.key,plan.workflow.versionNumber,plan.workflow.graph,plan.workflowContentHash]);
    const wrap=(value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value));return{
      payload:bytes.toString("base64"),signature:sign(null,bytes,keys.privateKey).toString("base64")};};
    const audit=(action:string,resourceType:string,resourceId:string,summary:unknown)=>pool.query(
      `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
        VALUES(gen_random_uuid(),$1,'SYSTEM',$7,$2,$3,$4,$5,$6::jsonb)`,
      [request.workspaceId,action,resourceType,resourceId,request.correlationId,summary,`${provider}-attestor`]);
    const verifier=new CodexCloudAttestationVerifier(keys.publicKey,repoSha,provider);
    const repository=new PostgresAcademyExamRepository(pool,verifier);
    await assert.rejects(repository.admit(request),/AUTHORITY_MISSING/);
    await audit("ACADEMY_EXAM_CODEX_AUTHORIZED","WORKFLOW_RUN",request.requestId,{evidence:wrap({
      schemaVersion:`${provider}.academy-exam-admission.v1`,authority,expiresAt:expiry,quotaObservedAt:now.toISOString(),
      proofs:authority.executors.map(executor=>({threadId:executor.executorId.slice((provider+":").length),
        turnId:randomUUID(),commandId:randomUUID(),repositorySha:repoSha,
        challengeSha256:executor.authorizationRef.slice((provider+":").length),commandOutputSha256:sha("synthetic enrollment"),
        completedAt:now.toISOString()})),
    })});
    assert.equal((await repository.admit(request)).created,true);
    assert.equal((await repository.admit(request)).created,false);
    const dispatcher=new PostgresCodexCloudDispatchRepository(pool,provider);
    const executor=new PostgresCodexCloudSpecialistExecutor(pool,verifier,repoSha,20);
    let candidate:CodexCloudExecutionEvidence|undefined;
    for (const step of plan.steps) {
      const worker=new ExecuteStepJob(new PostgresStepWorkerRepository(pool),new AttestedSpecialistStepHandler(repository,executor),
        {leaseDurationMs:60000,heartbeatIntervalMs:15000});
      const job={...step.job,queueName:academyPilotStepQueue,workerId:"fixture-exam-worker"};
      const running=worker.execute(job);
      let claimed:Awaited<ReturnType<typeof dispatcher.claimNext>>=null;
      for(let attempts=0;attempts<100&&!claimed;attempts++){claimed=await dispatcher.claimNext();if(!claimed)await delay(20);}
      assert(claimed);
      assert.equal(await dispatcher.claimNext(),null);
      const binding=claimed.binding, executionTime=new Date().toISOString();
      const artifact=candidate ? Buffer.from(JSON.stringify({academyVersion:academyExamVersion,examId:request.examId,
        packetSha256:request.packetSha256,artifactSha256:candidate.receipt.artifactSha256,rubric:{
          academyVersion:academyExamVersion,criticalFaults:[],criteria:[
            ["expertise",2500],["deliverable",2500],["reliability",2000],["autonomy",1500],["instructions",1000],["cost",500],
          ].map(([id,pointsHundredths])=>({id,pointsHundredths,observation:"Synthetic fixture only",
            evidenceRefs:["artifact:"+candidate!.receipt.artifactSha256,"packet:"+request.packetSha256]})),
          costEvidence:{kind:"MEASURED",reference:"quota:"+candidate.quotaObservedAt}},
      })) : Buffer.from("Synthetic examination delivery, not a real grade.");
      const threadId=binding.executorId.slice((provider+":").length),turnId=randomUUID();
      const {reviewTarget,...baseBinding}=binding;
      const receipt:SpecialistExecutionReceipt={...baseBinding,executionId:provider+":"+turnId,
        artifactRef:provider+":"+threadId+":"+turnId,artifactSha256:sha(artifact),
        ...(reviewTarget?{review:{targetMissionId:reviewTarget.missionId,targetSha256:reviewTarget.artifactSha256,
          verdict:"APPROVE" as const,rationale:"Synthetic fixture only"}}:{})};
      const evidence:CodexCloudExecutionEvidence={schemaVersion:`${provider}.academy-execution.v1`,binding,receipt,
        proof:{threadId,turnId,commandId:randomUUID(),repositorySha:repoSha,challengeSha256:claimed.challengeSha256,
          commandOutputSha256:sha("synthetic proof"),completedAt:executionTime},
        artifact:artifact.toString("base64"),quotaObservedAt:executionTime,expiresAt:expiry};
      await audit("ACADEMY_M0_CODEX_EXECUTED","STEP_RUN",step.id,{attemptId:binding.attemptId,evidence:wrap(evidence)});
      assert.equal((await running).outcome,"SUCCEEDED");
      assert.equal((await worker.execute(job)).outcome,"ALREADY_SUCCEEDED");
      candidate??=evidence;
      const restarted=new PostgresAcademyExamRepository(pool,verifier);
      assert.deepEqual(await restarted.listProgressable(1),[request]);
      const result=await restarted.progress(request);
      if(step===plan.steps.at(-1)) {
        assert.equal(result.status,"GRADED");
        if(result.status==="GRADED")assert.equal(result.decision.status,"PASSED");
      } else assert.equal(result.status,"QUEUED");
      assert.deepEqual(await restarted.listProgressable(1),[]);
    }
    assert.equal((await pool.query("SELECT status FROM workflow_runs WHERE id=$1",[request.requestId])).rows[0]?.status,"SUCCEEDED");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM job_attempts WHERE step_run_id=ANY($1::uuid[])",[plan.steps.map(s=>s.id)])).rows[0]?.n,plan.steps.length);
    const demo=examId.endsWith("-DEMO");
    const grade=(await pool.query("SELECT action FROM audit_logs WHERE resource_id=$1 AND action IN ('ACADEMY_DEMO_GRADED','ACADEMY_EXAM_GRADED')",[request.requestId])).rows;
    assert.deepEqual(grade,[{action:demo?"ACADEMY_DEMO_GRADED":"ACADEMY_EXAM_GRADED"}]);
    if(demo) {
      await assert.rejects(runMigrations({connectionString:url.toString(),direction:"down"}),/Cannot remove isolated business demonstration authority/);
    } else {
      assert.equal((await runMigrations({connectionString:url.toString(),direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
      if(provider==="codex-vps") {
        if(examId==="ORPHEE-A"||examId==="JUSTICE-A") {
          assert.equal((await runMigrations({connectionString:url.toString(),direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
          await assert.rejects(runMigrations({connectionString:url.toString(),direction:"down"}),/Cannot remove audiovisual exam authority/);
        } else await assert.rejects(runMigrations({connectionString:url.toString(),direction:"down"}),/Cannot remove collective exam authority/);
      } else {
        for (const migration of ["0078_academy_collective_exam_admission","0077_academy_audiovisual_exam_admission","0076_academy_vps_attestation_provider"]) {
          assert.equal((await runMigrations({connectionString:url.toString(),direction:"down"})).rolledBack,migration);
        }
        await assert.rejects(runMigrations({connectionString:url.toString(),direction:"down"}),/Cannot remove official examination authority/);
      }
    }
  } finally {await pool.end();await admin.query(`DROP DATABASE "${database}"`);await admin.end();}
});
