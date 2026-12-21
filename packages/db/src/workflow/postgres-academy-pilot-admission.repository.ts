import {
  academyPilotInputVersion, academyPilotMandateVersion, academyPilotRequestFingerprint,
  academyPilotStepQueue, prepareAcademyPilotAdmission,
  type AcademyPilotAdmissionAuthority, type AcademyPilotAdmissionPlan,
  type AcademyPilotAdmissionRequest,
} from "@mediapilot/application";
import type { Pool, PoolClient } from "pg";

/** Must load trusted, already-qualified evidence bound to this transaction.
 * No external network calls, caller-supplied authorization or synthetic
 * verifier in runtime composition. Not registered in Core or Scheduler yet.
 */
export interface AcademyPilotTransactionAuthority {
  load(client: Pick<PoolClient,"query">, request: Readonly<AcademyPilotAdmissionRequest>):
    Promise<AcademyPilotAdmissionAuthority|null>;
}
export interface AcademyPilotAdmissionReceipt {
  readonly workflowRunId:string;
  readonly created:boolean;
}
function denied(reason:string):never {
  throw new Error("ACADEMY_MISSION_ADMISSION_DENIED:"+reason);
}
async function dbNow(client:Pick<PoolClient,"query">):Promise<Date> {
  const r=await client.query<{now:Date}>("SELECT clock_timestamp() AS now");
  const now=r.rows[0]?.now;
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return denied("DATABASE_TIME_UNAVAILABLE");
  return now;
}
export function academyPilotStepInput(plan:AcademyPilotAdmissionPlan,step:AcademyPilotAdmissionPlan["stepRuns"][number]) {
  return {
    schemaVersion:"academy-m0-step-input.v1",scope:plan.scope,
    missionId:step.id,workflowRunId:plan.workflowRunId,stepRunId:step.id,stepKey:step.stepKey,
    workspaceId:plan.request.workspaceId,channelId:plan.request.channelProfileId,
    requestedBy:plan.request.requestedBy,correlationId:plan.request.correlationId,
    fixtureCase:plan.request.fixtureCase,inputSha256:plan.request.inputSha256,
    requestFingerprint:plan.fingerprint,workflowContentHash:plan.workflowContentHash,
    roleId:step.roleId,executorId:step.executorId,mandateVersion:academyPilotMandateVersion,
    inputVersion:academyPilotInputVersion,authorityRef:plan.authorityRef,
    executorAuthorizationRef:step.executorAuthorizationRef,admissionExpiresAt:plan.expiresAt,
    additionalBudgetMicros:0,billingMode:"INCLUDED_QUOTA",paidFallbackAllowed:false,
  };
}
function summary(plan:AcademyPilotAdmissionPlan) {
  return {schemaVersion:"academy-m0-admission.v1",request:plan.request,fingerprint:plan.fingerprint,
    workflowContentHash:plan.workflowContentHash,authorityRef:plan.authorityRef,expiresAt:plan.expiresAt,
    additionalBudgetMicros:0,steps:plan.stepRuns,initialJobId:plan.initialJob.jobId};
}

/** Uses only the existing Core tables and deterministic first job.
 * Caller MUST own an open transaction and roll it back on any error.
 * 0069 deliberately rejects the new step inserts until the admission,
 * fence and Scheduler routing are qualified together. Do not remove it here.
 * No transport publish, provider call, or acknowledgement is performed.
 */
export async function admitAcademyPilotWithinTransaction(
  client:Pick<PoolClient,"query">, authority:AcademyPilotTransactionAuthority,
  input:AcademyPilotAdmissionRequest,
):Promise<AcademyPilotAdmissionReceipt> {
  const fingerprint=academyPilotRequestFingerprint(input);
  const request=Object.freeze({
    requestId:input.requestId,workspaceId:input.workspaceId,channelProfileId:input.channelProfileId,
    requestedBy:input.requestedBy,correlationId:input.correlationId,fixtureCase:input.fixtureCase,
    inputSha256:input.inputSha256,
  });
  // Serialize all attempts for this global request id, including cross-scope reuse.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    ["academy-m0:"+request.requestId]);
  const scope=await client.query(
    `SELECT channel.id FROM channel_profiles channel
      JOIN workspaces workspace ON workspace.id=channel.workspace_id
      JOIN workspace_memberships membership ON membership.workspace_id=workspace.id
      JOIN users owner ON owner.id=membership.user_id
      WHERE workspace.id=$1 AND channel.id=$2 AND owner.id=$3 AND membership.role='OWNER'
        AND workspace.status='ACTIVE' AND channel.status='ACTIVE' AND owner.status='ACTIVE'
      FOR SHARE OF channel,workspace,membership,owner`,
    [request.workspaceId,request.channelProfileId,request.requestedBy]);
  if(scope.rowCount!==1) return denied("SCOPE_UNAVAILABLE");
  const plan=prepareAcademyPilotAdmission(request,await authority.load(client,request),await dbNow(client));
  if(plan.fingerprint!==fingerprint) return denied("AUTHORITY_MISMATCH");
  const definition=await client.query<{id:string}>(
    `SELECT id FROM workflow_definitions WHERE key=$1 AND version_number=$2 AND status='PUBLISHED'
       AND content_hash=$3 AND graph=$4::jsonb FOR SHARE`,
    [plan.workflow.key,plan.workflow.versionNumber,plan.workflowContentHash,plan.workflow.graph]);
  if(definition.rowCount!==1 || !definition.rows[0]) return denied("DEFINITION_UNAVAILABLE");
  const definitionId=definition.rows[0].id;
  const existing=await client.query(
    "SELECT id FROM workflow_runs WHERE id=$1 FOR UPDATE",[plan.workflowRunId]);
  if(existing.rowCount!==0) {
    // A replay must match the complete admitted scope, input and original
    // immutable job; never replace or reset a later attempt or its results.
    const receipt=await client.query(
      `SELECT workflow.id FROM workflow_runs workflow JOIN audit_logs audit
         ON audit.workspace_id=workflow.workspace_id AND audit.resource_id=workflow.id::text
       WHERE workflow.id=$1 AND workflow.workspace_id=$2 AND workflow.mission_channel_profile_id=$3
         AND workflow.workflow_scope='SPECIALIST_MISSION' AND workflow.production_run_id IS NULL
         AND workflow.workflow_definition_id=$4 AND workflow.correlation_id=$5
         AND audit.actor_type='USER' AND audit.actor_id=$6 AND audit.correlation_id=$5
         AND audit.resource_type='WORKFLOW_RUN' AND audit.action='ACADEMY_M0_ADMITTED'
         AND audit.after_summary=$7::jsonb`,
      [plan.workflowRunId,request.workspaceId,request.channelProfileId,definitionId,
        request.correlationId,request.requestedBy,summary(plan)]);
    if(receipt.rowCount!==1) return denied("REQUEST_CONFLICT");
    const count=await client.query<{count:number}>(
      "SELECT count(*)::int AS count FROM step_runs WHERE workflow_run_id=$1",[plan.workflowRunId]);
    if(count.rows[0]?.count!==plan.stepRuns.length) return denied("REQUEST_CONFLICT");
    for(const step of plan.stepRuns) {
      const match=await client.query(
        `SELECT id FROM step_runs WHERE id=$1 AND workflow_run_id=$2 AND step_key=$3
          AND max_attempts=$4 AND input_ref=$5::jsonb`,
        [step.id,plan.workflowRunId,step.stepKey,step.maxAttempts,academyPilotStepInput(plan,step)]);
      if(match.rowCount!==1) return denied("REQUEST_CONFLICT");
    }
    const job=await client.query(
      `SELECT id FROM job_attempts WHERE step_run_id=$1 AND job_id=$2 AND queue_name=$3
        AND attempt_number=1 AND recovery_policy='RECONCILE_BEFORE_REPLAY' AND job_payload=$4::jsonb`,
      [plan.initialJob.stepRunId,plan.initialJob.jobId,academyPilotStepQueue,plan.initialJob]);
    if(job.rowCount!==1) return denied("REQUEST_CONFLICT");
    if((await dbNow(client)).getTime()>=Date.parse(plan.expiresAt)) return denied("AUTHORITY_EXPIRED");
    return {workflowRunId:plan.workflowRunId,created:false};
  }
  await client.query(
    `INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,
      correlation_id,workflow_scope,mission_channel_profile_id)
      VALUES($1,$2,$3,NULL,'PENDING',$4,'SPECIALIST_MISSION',$5)`,
    [plan.workflowRunId,request.workspaceId,definitionId,request.correlationId,request.channelProfileId]);
  for(const step of plan.stepRuns) {
    await client.query(
      `INSERT INTO step_runs(id,workflow_run_id,step_key,status,max_attempts,max_manual_retries,input_ref)
        VALUES($1,$2,$3,$4,$5,0,$6::jsonb)`,
      [step.id,plan.workflowRunId,step.stepKey,step.status,step.maxAttempts,academyPilotStepInput(plan,step)]);
  }
  await client.query(
    `INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload)
      VALUES(gen_random_uuid(),$1,$2,$3,1,'QUEUED','RECONCILE_BEFORE_REPLAY',$4::jsonb)`,
    [plan.initialJob.stepRunId,plan.initialJob.jobId,academyPilotStepQueue,plan.initialJob]);
  await client.query(
    `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
      VALUES(gen_random_uuid(),$1,'USER',$2,'ACADEMY_M0_ADMITTED','WORKFLOW_RUN',$3,$4,$5::jsonb)`,
    [request.workspaceId,request.requestedBy,plan.workflowRunId,request.correlationId,summary(plan)]);
  await client.query(
    "UPDATE workflow_runs SET status='RUNNING',current_stage=$2,started_at=now(),version=version+1 WHERE id=$1",
    [plan.workflowRunId,plan.initialJob.stepKey]);
  if((await dbNow(client)).getTime()>=Date.parse(plan.expiresAt)) return denied("AUTHORITY_EXPIRED");
  return {workflowRunId:plan.workflowRunId,created:true};
}

export class PostgresAcademyPilotAdmissionRepository {
  constructor(private readonly pool:Pick<Pool,"connect">,private readonly authority:AcademyPilotTransactionAuthority) {}
  async admit(input:AcademyPilotAdmissionRequest):Promise<AcademyPilotAdmissionReceipt> {
    const client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      const receipt=await admitAcademyPilotWithinTransaction(client,this.authority,input);
      await client.query("COMMIT");
      return receipt;
    } catch(error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    } finally { client.release(); }
  }
}
