import { isDeepStrictEqual } from "node:util";
import {
  academyPilotRequestFingerprint, academyPilotStepQueue, prepareAcademyPilotAdmission,
  academyPilotWorkflowV1, computeWorkflowContentHash,
  decideAcademyPilotAfterCompletion,
  type AcademyPilotAdmissionAuthority, type AcademyPilotAdmissionRequest,
  type AcademyPilotProgressionDecision, type AcademyPilotProgressionStep,
  type DurableStepRunStatus, type StepRunJson,
} from "@mediapilot/application";
import type { Pool, PoolClient } from "pg";
import {
  admitAcademyPilotWithinTransaction, type AcademyPilotTransactionAuthority,
} from "./postgres-academy-pilot-admission.repository.js";

function denied(reason:string):never {
  throw new Error("ACADEMY_M0_TRANSACTION_DENIED:"+reason);
}
type Client = Pick<PoolClient,"query">;
async function now(client:Client):Promise<Date> {
  const result=await client.query<{now:Date}>("SELECT clock_timestamp() AS now");
  const value=result.rows[0]?.now;
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return denied("DATABASE_TIME_UNAVAILABLE");
  return value;
}
interface WorkflowRow {
  id:string; workspace_id:string; mission_channel_profile_id:string;
  workflow_scope:string; status:string; current_stage:string; content_hash:string;
}
interface StepRow {
  id:string; step_key:string; status:DurableStepRunStatus; version:number; attempt_count:number;
  output_ref:StepRunJson|null; finished_at:Date|null; started_at:Date|null;
  lease_owner:string|null; lease_expires_at:Date|null;
}
interface AttemptRow {
  id:string; step_run_id:string; job_id:string; queue_name:string; worker_id:string;
  status:string; attempt_number:number; recovery_policy:string; job_payload:unknown;
  started_at:Date|null; finished_at:Date|null;
}

/** Candidate Core transaction. Caller owns the transaction and MUST roll back
 * on any error. All locks and writes use the existing workflow/step/job/audit
 * tables. No network, provider call, queue publication or runtime registration.
 * The 0069 guard remains unchanged; actual activation and BLOCKED -> SKIPPED
 * transition qualification require a later migration and real-schema tests.
 */
export async function progressAcademyPilotWithinTransaction(
  client:Client, authority:AcademyPilotTransactionAuthority, request:AcademyPilotAdmissionRequest,
):Promise<AcademyPilotProgressionDecision> {
  academyPilotRequestFingerprint(request);
  // Same global serialization key as admission; never create a missing run here.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    ["academy-m0:"+request.requestId]);
  const wf=await client.query<WorkflowRow>(
    `SELECT workflow.id,workflow.workspace_id,workflow.mission_channel_profile_id,
        workflow.workflow_scope,workflow.status,workflow.current_stage,definition.content_hash
      FROM workflow_runs workflow JOIN workflow_definitions definition ON definition.id=workflow.workflow_definition_id
      WHERE workflow.id=$1 AND workflow.workspace_id=$2 AND workflow.mission_channel_profile_id=$3
        AND workflow.correlation_id=$4 AND workflow.workflow_scope='SPECIALIST_MISSION'
        AND workflow.production_run_id IS NULL AND workflow.status='RUNNING'
      FOR UPDATE OF workflow`,
    [request.requestId,request.workspaceId,request.channelProfileId,request.correlationId]);
  const run=wf.rows[0];
  if(wf.rowCount!==1 || !run) return denied("RUN_UNAVAILABLE");
  const steps=await client.query<StepRow>(
    `SELECT id,step_key,status,version,attempt_count,output_ref,finished_at,started_at,lease_owner,lease_expires_at
      FROM step_runs WHERE workflow_run_id=$1 ORDER BY id FOR UPDATE`,[run.id]);
  const attempts=await client.query<AttemptRow>(
    `SELECT attempt.id,attempt.step_run_id,attempt.job_id,attempt.queue_name,attempt.worker_id,
        attempt.status,attempt.attempt_number,attempt.recovery_policy,attempt.job_payload,
        attempt.started_at,attempt.finished_at
      FROM job_attempts attempt JOIN step_runs step ON step.id=attempt.step_run_id
      WHERE step.workflow_run_id=$1 ORDER BY attempt.id FOR UPDATE OF attempt`,[run.id]);
  // Reuse the exact admission replay checks (owner, channel, published graph,
  // full audit, every immutable step input, initial job and expiry). The run is
  // already locked, so this call can only validate a replay, never admit.
  const captured:{value:AcademyPilotAdmissionAuthority|null}={value:null};
  const replay=await admitAcademyPilotWithinTransaction(client,{
    async load(c,r){captured.value=await authority.load(c,r);return captured.value;},
  },request);
  if(replay.created || replay.workflowRunId!==run.id) return denied("ADMISSION_MISMATCH");
  const plan=prepareAcademyPilotAdmission(request,captured.value,await now(client));
  const projection:AcademyPilotProgressionStep[]=steps.rows.map(step=>{
    const candidates=attempts.rows.filter(attempt=>attempt.step_run_id===step.id);
    if(step.status==="BLOCKED"){
      if(candidates.length!==0 || step.finished_at!==null || step.started_at!==null ||
          step.lease_owner!==null || step.lease_expires_at!==null) return denied("FUTURE_STEP_HAS_ACTIVITY");
    } else if(step.status==="SUCCEEDED"){
      if(candidates.length!==1 || !step.finished_at || !step.started_at ||
          step.lease_owner!==null || step.lease_expires_at!==null) return denied("DELIVERY_NOT_FINAL");
      const attempt=candidates[0]!;
      const payload={contractVersion:1,jobType:step.step_key,stepKey:step.step_key,
        workspaceId:run.workspace_id,workflowRunId:run.id,stepRunId:step.id,resourceId:run.id,
        attemptNumber:1,correlationId:request.correlationId,
        idempotencyKey:"workflow:"+run.id+":step:"+step.step_key,jobId:attempt.job_id};
      if(!attempt.started_at || !attempt.finished_at || attempt.recovery_policy!=="RECONCILE_BEFORE_REPLAY" ||
          !isDeepStrictEqual(attempt.job_payload,payload)) return denied("ATTEMPT_PAYLOAD_MISMATCH");
    } else return denied("STEP_NOT_FINAL_OR_BLOCKED");
    const a=candidates[0];
    return {stepRunId:step.id,stepKey:step.step_key,status:step.status,version:step.version,
      attemptCount:step.attempt_count,outputRef:step.output_ref,
      completedAttempt:a?{id:a.id,jobId:a.job_id,queueName:a.queue_name,workerId:a.worker_id,
        status:a.status,attemptNumber:a.attempt_number}:null};
  });
  const decision=decideAcademyPilotAfterCompletion(plan,{
    workflowRunId:run.id,workspaceId:run.workspace_id,channelId:run.mission_channel_profile_id,
    workflowContentHash:run.content_hash,scope:run.workflow_scope,currentStage:run.current_stage,
    workflowStatus:run.status,steps:projection,
  });
  const checkExpiry=async()=>{if((await now(client)).getTime()>=Date.parse(plan.expiresAt)) return denied("AUTHORITY_EXPIRED");};
  await checkExpiry();
  if(decision.outcome==="QUEUE_NEXT"){
    const job=decision.job;
    const transitioned=await client.query(
      `UPDATE step_runs SET status='QUEUED',version=version+1
        WHERE id=$1 AND workflow_run_id=$2 AND status='BLOCKED' AND attempt_count=0
        RETURNING id`,[job.stepRunId,run.id]);
    if(transitioned.rowCount!==1) return denied("NEXT_STEP_CONFLICT");
    const inserted=await client.query(
      `INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload)
        VALUES(gen_random_uuid(),$1,$2,$3,1,'QUEUED','RECONCILE_BEFORE_REPLAY',$4::jsonb) RETURNING id`,
      [job.stepRunId,job.jobId,academyPilotStepQueue,job]);
    if(inserted.rowCount!==1) return denied("NEXT_JOB_CONFLICT");
    const advanced=await client.query(
      `UPDATE workflow_runs SET current_stage=$3,version=version+1
        WHERE id=$1 AND status='RUNNING' AND current_stage=$2 RETURNING id`,
      [run.id,run.current_stage,job.stepKey]);
    if(advanced.rowCount!==1) return denied("STAGE_CONFLICT");
  } else {
    for(const id of decision.skipStepRunIds){
      const skipped=await client.query(
        `UPDATE step_runs SET status='SKIPPED',finished_at=now(),version=version+1
          WHERE id=$1 AND workflow_run_id=$2 AND status='BLOCKED' AND attempt_count=0 RETURNING id`,[id,run.id]);
      if(skipped.rowCount!==1) return denied("SKIP_CONFLICT");
    }
    const finished=await client.query(
      `UPDATE workflow_runs SET status=$3,finished_at=now(),version=version+1
        WHERE id=$1 AND status='RUNNING' AND current_stage=$2 RETURNING id`,
      [run.id,run.current_stage,decision.workflowStatus]);
    if(finished.rowCount!==1) return denied("FINAL_STATE_CONFLICT");
  }
  // Existing audit log binds the exact draft and rejected review to the next
  // step. Do not overwrite the original immutable step input. Consumption and
  // verification of this evidence by the executor fence remain separate work.
  const audit=await client.query(
    `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
      VALUES(gen_random_uuid(),$1,'SYSTEM','scheduler','ACADEMY_M0_PROGRESSED','WORKFLOW_RUN',$2,$3,$4::jsonb)
      RETURNING id`,[run.workspace_id,run.id,request.correlationId,{
        schemaVersion:"academy-m0-progression.v1",requestFingerprint:plan.fingerprint,
        fromStage:run.current_stage,decision,
      }]);
  if(audit.rowCount!==1) return denied("AUDIT_CONFLICT");
  await checkExpiry();
  return decision;
}

/** Read-only recovery discovery for the existing Scheduler. A completed
 * attempt is a candidate for Core progression, NOT permission to dispatch.
 * The transaction above revalidates the entire admission, current authority,
 * every receipt and the exact job before changing any durable state. This
 * query does not admit a run, publish to Redis, or unlock migration 0069.
 */
export async function listAcademyPilotProgressable(
  client:Client, batchSize:number,
):Promise<readonly AcademyPilotAdmissionRequest[]> {
  if(!Number.isSafeInteger(batchSize) || batchSize<1 || batchSize>100) {
    return denied("RECOVERY_BATCH_SIZE_INVALID");
  }
  const result=await client.query<{
    request:AcademyPilotAdmissionRequest; fingerprint:string;
  }>(
    `SELECT audit.after_summary->'request' AS request,
        audit.after_summary->>'fingerprint' AS fingerprint
      FROM workflow_runs workflow
      JOIN workflow_definitions definition ON definition.id=workflow.workflow_definition_id
      JOIN channel_profiles channel ON channel.id=workflow.mission_channel_profile_id
        AND channel.workspace_id=workflow.workspace_id
      JOIN step_runs step ON step.workflow_run_id=workflow.id AND step.step_key=workflow.current_stage
      JOIN job_attempts attempt ON attempt.step_run_id=step.id
        AND attempt.id::text=step.output_ref->>'attemptId'
        AND attempt.attempt_number=step.attempt_count
      JOIN audit_logs audit ON audit.workspace_id=workflow.workspace_id
        AND audit.resource_type='WORKFLOW_RUN' AND audit.resource_id=workflow.id::text
        AND audit.correlation_id=workflow.correlation_id
        AND audit.action='ACADEMY_M0_ADMITTED' AND audit.actor_type='USER'
      WHERE workflow.workflow_scope='SPECIALIST_MISSION' AND workflow.production_run_id IS NULL
        AND workflow.status='RUNNING' AND definition.key='specialist-mission'
        AND definition.version_number=1 AND definition.status='PUBLISHED'
        AND definition.content_hash=$2 AND channel.status='ACTIVE'
        AND step.step_key IN ('specialist.execute','specialist.review','specialist.correct','specialist.recheck')
        AND step.status='SUCCEEDED' AND step.attempt_count=1 AND step.max_attempts=1
        AND step.started_at IS NOT NULL AND step.finished_at IS NOT NULL
        AND step.lease_owner IS NULL AND step.lease_expires_at IS NULL
        AND attempt.status='COMPLETED' AND attempt.started_at IS NOT NULL
        AND attempt.finished_at IS NOT NULL AND attempt.recovery_policy='RECONCILE_BEFORE_REPLAY'
        AND attempt.queue_name=$3
        AND attempt.job_payload @> jsonb_build_object(
          'contractVersion',1,'workspaceId',workflow.workspace_id::text,
          'workflowRunId',workflow.id::text,'resourceId',workflow.id::text,
          'stepRunId',step.id::text,'stepKey',step.step_key,'jobType',step.step_key,
          'jobId',attempt.job_id,'attemptNumber',1,'correlationId',workflow.correlation_id::text)
        AND step.output_ref @> jsonb_build_object(
          'schemaVersion','specialist-step-receipt.v1','missionId',step.id::text,
          'stepRunId',step.id::text,'workflowRunId',workflow.id::text,
          'workspaceId',workflow.workspace_id::text,'channelId',channel.id::text,
          'leaseOwner',attempt.worker_id,'claimVersion',step.version-1)
        AND audit.after_summary->>'schemaVersion'='academy-m0-admission.v1'
        AND audit.after_summary->>'workflowContentHash'=definition.content_hash
        AND audit.after_summary->>'fingerprint'=step.input_ref->>'requestFingerprint'
        AND audit.after_summary->'request' @> jsonb_build_object(
          'requestId',workflow.id::text,'workspaceId',workflow.workspace_id::text,
          'channelProfileId',channel.id::text,'requestedBy',audit.actor_id::text,
          'correlationId',workflow.correlation_id::text,
          'fixtureCase',step.input_ref->>'fixtureCase','inputSha256',step.input_ref->>'inputSha256')
        AND (SELECT count(*) FROM audit_logs candidate
          WHERE candidate.workspace_id=workflow.workspace_id
            AND candidate.resource_id=workflow.id::text
            AND candidate.resource_type='WORKFLOW_RUN'
            AND candidate.action='ACADEMY_M0_ADMITTED')=1
      ORDER BY step.finished_at,workflow.id
      LIMIT $1`,
    [batchSize,computeWorkflowContentHash(academyPilotWorkflowV1.graph),academyPilotStepQueue],
  );
  return result.rows.map(row=>{
    if(academyPilotRequestFingerprint(row.request)!==row.fingerprint) {
      return denied("RECOVERY_REQUEST_FINGERPRINT_MISMATCH");
    }
    const request=row.request;
    return Object.freeze({requestId:request.requestId,workspaceId:request.workspaceId,
      channelProfileId:request.channelProfileId,requestedBy:request.requestedBy,
      correlationId:request.correlationId,fixtureCase:request.fixtureCase,inputSha256:request.inputSha256});
  });
}

export class PostgresAcademyPilotProgressionRepository {
  constructor(private readonly pool:Pick<Pool,"connect">,private readonly authority:AcademyPilotTransactionAuthority){}
  async listProgressable(batchSize:number):Promise<readonly AcademyPilotAdmissionRequest[]> {
    const client=await this.pool.connect();
    try {return await listAcademyPilotProgressable(client,batchSize);}
    finally {client.release();}
  }
  async progress(request:AcademyPilotAdmissionRequest):Promise<AcademyPilotProgressionDecision>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const decision=await progressAcademyPilotWithinTransaction(client,this.authority,request);
      await client.query("COMMIT");
      return decision;
    } catch(error){
      try{await client.query("ROLLBACK");}catch{ /* preserve original failure */ }
      throw error;
    } finally {client.release();}
  }
}
