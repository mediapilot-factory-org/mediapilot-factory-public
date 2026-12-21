import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  academyPilotWorkflowV1, academyPilotInputVersion, academyPilotMandateVersion, academyPilotRequestFingerprint,
  computeWorkflowContentHash, CodexCloudAttestationVerifier, codexCloudAdmissionChallenge, codexExecutorId,
  type AcademyPilotAdmissionAuthority, type AcademyPilotAdmissionRequest, type CodexCloudAdmissionEvidence,
} from "@mediapilot/application";
import { createDatabasePool } from "../src/database.js";
import { PostgresCodexCloudAcademyAuthority } from "../src/workflow/postgres-codex-cloud-academy-authority.js";
import { admitAcademyPilotWithinTransaction } from "../src/workflow/postgres-academy-pilot-admission.repository.js";

const url = process.env.DATABASE_URL;
if (!url || process.env.MEDIAPILOT_DB_TESTS !== "1" || !new URL(url).pathname.endsWith("_test")) {
  throw new Error("Academy authority integration requires a disposable _test database.");
}

for (const provider of ["codex-cloud", "codex-vps"] as const) test(`${provider} admits an exact signed authority on the real schema and still rejects unqualified inserts`, async () => {
  const pool = createDatabasePool({connectionString:url,maxConnections:1});
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const request: AcademyPilotAdmissionRequest = {
      requestId:randomUUID(),workspaceId:randomUUID(),channelProfileId:randomUUID(),
      requestedBy:randomUUID(),correlationId:randomUUID(),fixtureCase:"A",inputSha256:"c".repeat(64),
    };
    await client.query("INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Academy fixture',$2,'ACTIVE','Europe/Paris')",
      [request.workspaceId,"academy-"+request.workspaceId]);
    await client.query("INSERT INTO users(id,email,display_name,status) VALUES($1,$2,'Academy fixture','ACTIVE')",
      [request.requestedBy,request.requestedBy+"@example.invalid"]);
    await client.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",
      [request.workspaceId,request.requestedBy]);
    await client.query(`INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status,automation_level)
       VALUES($1,$2,'Academy fixture',$3,'science','fr','Europe/Paris','ACTIVE',0)`,
      [request.channelProfileId,request.workspaceId,"academy-"+request.channelProfileId]);
    const now = new Date(), expiresAt = new Date(now.getTime()+60000).toISOString();
    const workflowContentHash=computeWorkflowContentHash(academyPilotWorkflowV1.graph);
    await client.query(`INSERT INTO workflow_definitions(id,key,version_number,status,graph,content_hash)
      VALUES(gen_random_uuid(),$1,$2,'PUBLISHED',$3::jsonb,$4)`,
      [academyPilotWorkflowV1.key,academyPilotWorkflowV1.versionNumber,academyPilotWorkflowV1.graph,workflowContentHash]);
    const sha="a".repeat(40);
    const threads=[randomUUID(),randomUUID()];
    const executors = (["PENELOPE","OSCAR"] as const).map((roleId,index)=>{
      const executorId=codexExecutorId(provider,threads[index]!);
      return {roleId,executorId,authorizationRef:provider+":"+codexCloudAdmissionChallenge(request,roleId,executorId,sha),
        billingMode:"INCLUDED_QUOTA" as const, quotaAvailable:true as const, additionalBudgetMicros:0 as const,paidFallbackAllowed:false as const};
    });
    const authority:AcademyPilotAdmissionAuthority={
      requestFingerprint:academyPilotRequestFingerprint(request),workspaceId:request.workspaceId,
      channelProfileId:request.channelProfileId,ownerUserId:request.requestedBy,ownerAuthorized:true,
      isolatedPedagogicalContext:true,channelActive:true,workflowPublished:true,workflowContentHash,
      inputSha256:request.inputSha256,fixtureCase:request.fixtureCase,mandateVersion:academyPilotMandateVersion,
      inputVersion:academyPilotInputVersion,authorizationRef:"fixture:trusted-issuer",expiresAt,executors,
    };
    // These are synthetic cryptographic fixtures. They test the admission
    // boundary; operational qualification requires actual provider records.
    const evidence:CodexCloudAdmissionEvidence={
      schemaVersion:`${provider}.academy-admission.v1`,authority,proofs:executors.map((executor,i)=>({
        threadId:threads[i]!,turnId:randomUUID(),commandId:randomUUID(),repositorySha:sha,
        challengeSha256:codexCloudAdmissionChallenge(request,executor.roleId,executor.executorId,sha),
        commandOutputSha256:createHash("sha256").update("fixture-"+i).digest("hex"),completedAt:now.toISOString(),
      })),quotaObservedAt:now.toISOString(),expiresAt,
    };
    const {publicKey,privateKey}=generateKeyPairSync("ed25519");
    const adapter=new PostgresCodexCloudAcademyAuthority(pool,new CodexCloudAttestationVerifier(publicKey,sha,provider));
    const payload=Buffer.from(JSON.stringify(evidence));
    const insertEvidence=(signature:string)=>client.query(
      `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
        VALUES(gen_random_uuid(),$1,'SYSTEM',$5,'ACADEMY_M0_CODEX_AUTHORIZED','WORKFLOW_RUN',$2,$3,$4::jsonb)`,
      [request.workspaceId,request.requestId,request.correlationId,{evidence:{payload:payload.toString("base64"),signature}},`${provider}-attestor`]);
    await client.query("SAVEPOINT invalid_signature");
    await insertEvidence(Buffer.alloc(64).toString("base64"));
    await assert.rejects(admitAcademyPilotWithinTransaction(client,adapter,request),/AUTHORITY_MISMATCH/);
    await client.query("ROLLBACK TO SAVEPOINT invalid_signature");
    assert.equal((await client.query("SELECT id FROM workflow_runs WHERE id=$1",[request.requestId])).rowCount,0);
    await insertEvidence(sign(null,payload,privateKey).toString("base64"));
    assert.deepEqual(await admitAcademyPilotWithinTransaction(client,adapter,request),{workflowRunId:request.requestId,created:true});
    assert.deepEqual(await admitAcademyPilotWithinTransaction(client,adapter,request),{workflowRunId:request.requestId,created:false});
    assert.equal((await client.query("SELECT id FROM step_runs WHERE workflow_run_id=$1",[request.requestId])).rowCount,4);
    assert.equal((await client.query("SELECT id FROM job_attempts WHERE job_payload->>'workflowRunId'=$1",[request.requestId])).rowCount,1);
    await client.query("SAVEPOINT invalid_step");
    await assert.rejects(client.query("INSERT INTO step_runs(id,workflow_run_id,step_key,status,max_attempts) VALUES($1,$2,'specialist.extra','QUEUED',1)",
      [randomUUID(),request.requestId]),/Specialist step admission is not qualified/);
    await client.query("ROLLBACK TO SAVEPOINT invalid_step");
    const down=await readFile(new URL("../migrations/0074_academy_codex_verified_admission.down.sql",import.meta.url),"utf8");
    await client.query("SAVEPOINT rollback_admitted");
    await assert.rejects(client.query(down),/Cannot roll back 0074 while admitted specialist missions exist/);
    await client.query("ROLLBACK TO SAVEPOINT rollback_admitted");
  } finally {await client.query("ROLLBACK"); client.release(); await pool.end();}
});