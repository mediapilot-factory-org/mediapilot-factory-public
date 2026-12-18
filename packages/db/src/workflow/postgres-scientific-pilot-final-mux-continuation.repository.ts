import { createHash } from "node:crypto";
import {
  assertScientificPilotFinalMuxContinuationRequestV1, canonicalizeJsonValue,
  scientificPilotFinalMuxContinuationAuthorityV1 as authority, S11_PRIVATE_WORKFLOW_AUTHORITY,
  type ScientificPilotFinalMuxContinuationInput as Input,
  type ScientificPilotFinalMuxContinuationRepository, type ScientificPilotFinalMuxContinuationResult as Result,
} from "@mediapilot/application";
import { DomainError, JobIdentityV1 } from "@mediapilot/domain";
import type { Pool, PoolClient } from "pg";
import { PostgresRenderPlanFreezeRepository } from "../render-plan/postgres-render-plan-freeze.repository.js";

const action="SCIENTIFIC_PILOT_FINAL_MUX_CONTINUATION_AUTHORIZED";
const digest=(value:unknown)=>createHash("sha256").update(canonicalizeJsonValue(value)).digest("hex");
function conflict():never {throw new DomainError("RENDER_VIDEO_CONTINUATION_CONFLICT","Scientific pilot state or evidence differs from the exact continuation authority.");}
function forbidden():never {throw new DomainError("RENDER_VIDEO_CONTINUATION_NOT_ALLOWED","An active workspace OWNER is required.");}
interface Runtime {
  workspace_id:string;channel_profile_id:string;production_run_id:string;workflow_run_id:string;story_id:string;
  workflow_status:string;production_status:string;correlation_id:string;workflow_definition_id:string;
  template_version_id:string;status:string;step_key:string;version:number;attempt_count:number;max_attempts:number;
  manual_retry_count:number;max_manual_retries:number;reconciled_replay_count:number;
  error_code:string|null;error_details:Record<string,unknown>|null;output_ref:unknown;
}
interface Step {id:string;step_key:string;status:string;attempt_count:number;output_ref:Record<string,unknown>|null}
interface Attempt {job_id:string;queue_name:string;attempt_number:number;status:string;recovery_policy:string;error_code:string;job_payload:Record<string,unknown>}
function result(receipt:Record<string,unknown>):Readonly<Result> {
  const fields=["workspaceId","workflowRunId","stepRunId","receiptId","evidenceHash","jobId","approvedAt"] as const;
  if(receipt.schemaVersion!=="scientific-pilot-final-mux-continuation.v1" || fields.some(key=>typeof receipt[key]!=="string")
    || receipt.nextAttemptNumber!==3 || receipt.maxUses!==1)conflict();
  return Object.freeze({schemaVersion:"scientific-pilot-final-mux-continuation.v1",workspaceId:receipt.workspaceId as string,
    workflowRunId:receipt.workflowRunId as string,stepRunId:receipt.stepRunId as string,receiptId:receipt.receiptId as string,
    evidenceHash:receipt.evidenceHash as string,jobId:receipt.jobId as string,nextAttemptNumber:3,maxUses:1,approvedAt:receipt.approvedAt as string});
}
function requestHash(input:Input):string {
  const {now,...command}=input;
  return digest(command);
}
function checkedPayload(job:Attempt,runtime:Runtime):Record<string,unknown> {
  const p=job.job_payload;
  if(!p || p.contractVersion!==1 || p.jobType!=="render.video" || p.stepKey!=="render.video"
    || p.workspaceId!==runtime.workspace_id || p.workflowRunId!==runtime.workflow_run_id
    || p.stepRunId!==authority.stepRunId || p.resourceId!==runtime.story_id || p.correlationId!==runtime.correlation_id
    || p.attemptNumber!==job.attempt_number || p.jobId!==job.job_id || typeof p.idempotencyKey!=="string"
    || p.idempotencyKey.trim()==="" || job.queue_name!=="mediapilot-steps"
    || !JobIdentityV1.matches(job.job_id,{queueName:job.queue_name,jobType:"render.video",stepRunId:authority.stepRunId,
      idempotencyKey:p.idempotencyKey,attemptNumber:job.attempt_number}))conflict();
  return p;
}
async function rollback(client:PoolClient):Promise<void>{await client.query("ROLLBACK").catch(()=>undefined);}

/** One exact human operation, using existing manual transitions and durable audit/job identities. */
export class PostgresScientificPilotFinalMuxContinuationRepository implements ScientificPilotFinalMuxContinuationRepository {
  public constructor(private readonly pool:Pool){}
  public async admit(input:Input):Promise<Readonly<Result>> {
    assertScientificPilotFinalMuxContinuationRequestV1(input);
    const commandHash=requestHash(input),client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      const selected=await client.query<Runtime>(`SELECT p.workspace_id,p.channel_profile_id,p.id AS production_run_id,
        p.story_id,p.template_version_id,p.status AS production_status,w.id AS workflow_run_id,w.status AS workflow_status,
        w.correlation_id,w.workflow_definition_id,s.status,s.step_key,s.version,s.attempt_count,s.max_attempts,
        s.manual_retry_count,s.max_manual_retries,s.reconciled_replay_count,s.error_code,s.error_details,s.output_ref
        FROM production_runs p JOIN channel_profiles channel ON channel.id=p.channel_profile_id AND channel.workspace_id=p.workspace_id AND channel.status='ACTIVE'
        JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.production_run_id=p.id AND w.workspace_id=p.workspace_id
        JOIN step_runs s ON s.workflow_run_id=w.id AND s.id=$3
        WHERE p.workspace_id=$1 AND w.id=$2 AND p.id=$4 AND p.channel_profile_id=$5 FOR UPDATE OF p,w,s FOR SHARE OF channel`,
        [input.workspaceId,input.workflowRunId,input.stepRunId,authority.productionRunId,authority.channelProfileId]);
      const runtime=selected.rows[0];if(selected.rowCount!==1 || !runtime || runtime.correlation_id!==input.correlationId)conflict();
      const owner=await client.query(`SELECT 1 FROM workspace_memberships member
        JOIN users actor ON actor.id=member.user_id AND actor.status='ACTIVE'
        JOIN workspaces workspace ON workspace.id=member.workspace_id AND workspace.status='ACTIVE'
        WHERE member.workspace_id=$1 AND member.user_id=$2 AND member.role='OWNER' FOR SHARE OF member,actor,workspace`,
        [input.workspaceId,input.requestedBy]);
      if(owner.rowCount!==1)forbidden();
      const existing=await client.query<{id:string;after_summary:Record<string,unknown>;actor_id:string}>(`SELECT id,after_summary,actor_id
        FROM audit_logs WHERE workspace_id=$1 AND resource_type='STEP_RUN' AND resource_id=$2 AND action=$3`,
        [input.workspaceId,input.stepRunId,action]);
      if(existing.rowCount!==0){
        const row=existing.rows[0];if(existing.rowCount!==1 || !row || row.id!==authority.receiptId || row.actor_id!==input.requestedBy)conflict();
        const receipt=row.after_summary,{evidenceHash,...body}=receipt;
        if(receipt.requestHash!==commandHash || evidenceHash!==digest(body))conflict();
        await client.query("COMMIT");return result(receipt);
      }
      if(runtime.workflow_definition_id!==S11_PRIVATE_WORKFLOW_AUTHORITY.definitionId
        || runtime.workflow_status!=="RUNNING" || runtime.production_status!=="RUNNING" || runtime.step_key!=="render.video"
        || runtime.status!=="BLOCKED" || runtime.version!==authority.expectedVersion || runtime.attempt_count!==2
        || runtime.max_attempts!==1 || runtime.manual_retry_count!==1 || runtime.max_manual_retries!==1
        || runtime.reconciled_replay_count!==0 || runtime.error_code!=="FINAL_MEDIA_OUTPUT_INVALID"
        || runtime.error_details?.classification!=="PERMANENT" || runtime.error_details?.retryable!==false
        || runtime.error_details?.reconciliationRequired===true || runtime.output_ref!==null)conflict();
      const steps=await client.query<Step>("SELECT id,step_key,status,attempt_count,output_ref FROM step_runs WHERE workflow_run_id=$1 ORDER BY id FOR UPDATE",[input.workflowRunId]);
      const byKey=new Map(steps.rows.map(step=>[step.step_key,step]));
      const required=["editorial.ensure_story","editorial.generate_script","review.script","media.generate_voice","media.resolve_assets","render.build_plan","media.thumbnail"];
      const pending=["quality.run","review.production","platform.upload"];
      if(steps.rowCount!==11 || byKey.size!==11 || required.some(key=>byKey.get(key)?.status!=="SUCCEEDED")
        || pending.some(key=>{const step=byKey.get(key);return !step || step.status!=="BLOCKED" || step.attempt_count!==0 || step.output_ref!==null;}))conflict();
      const forbiddenWork=await client.query(`SELECT 1 FROM job_attempts job JOIN step_runs s ON s.id=job.step_run_id
        WHERE s.workflow_run_id=$1 AND (s.step_key IN ('quality.run','review.production','platform.upload')
          OR job.status IN ('ACTIVE','QUEUED')) LIMIT 1`,[input.workflowRunId]);
      const ready=await client.query("SELECT id FROM artifacts WHERE workspace_id=$1 AND production_run_id=$2 AND artifact_type='VIDEO_MASTER' AND status='READY' LIMIT 1",
        [input.workspaceId,authority.productionRunId]);
      if(forbiddenWork.rowCount!==0 || ready.rowCount!==0)conflict();
      const attempts=await client.query<Attempt>(`SELECT job_id,queue_name,attempt_number,status,recovery_policy,error_code,job_payload
        FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number FOR UPDATE`,[input.stepRunId]);
      const expectedErrors=["VIDEO_CONCAT_PROCESS_FAILED","FINAL_MEDIA_OUTPUT_INVALID"];
      if(attempts.rowCount!==2 || attempts.rows.some((job,index)=>job.attempt_number!==index+1 || job.status!=="FAILED"
        || job.recovery_policy!=="AUTOMATIC" || job.error_code!==expectedErrors[index]))conflict();
      const first=checkedPayload(attempts.rows[0]!,runtime),previous=checkedPayload(attempts.rows[1]!,runtime);
      if(first.idempotencyKey!==previous.idempotencyKey)conflict();
      const scriptStep=byKey.get("review.script")!.output_ref,voice=byKey.get("media.generate_voice")!.output_ref,
        plan=byKey.get("render.build_plan")!.output_ref;
      if(!scriptStep || scriptStep.scriptVersionId!==authority.scriptVersionId || scriptStep.outputHash!==authority.scriptHash
        || scriptStep.status!=="APPROVED" || !voice || voice.schemaVersion!=="audio-master-ref.v1" || !plan || typeof plan.renderPlanId!=="string")conflict();
      const script=await client.query(`SELECT script.id FROM script_versions script JOIN stories story ON story.id=script.story_id
        WHERE script.id=$1 AND script.story_id=$2 AND script.status='APPROVED' AND script.approved_by IS NOT NULL
          AND script.approved_at IS NOT NULL AND script.output_hash=$3 AND story.workspace_id=$4
          AND story.channel_profile_id=$5 AND story.status='APPROVED' FOR SHARE OF script,story`,
        [authority.scriptVersionId,runtime.story_id,authority.scriptHash,input.workspaceId,authority.channelProfileId]);
      if(script.rowCount!==1)conflict();
      const freeze=await new PostgresRenderPlanFreezeRepository(this.pool).findByRenderPlan({workspaceId:input.workspaceId,renderPlanId:plan.renderPlanId});
      if(!freeze || freeze.productionRunId!==authority.productionRunId || freeze.channelProfileId!==authority.channelProfileId
        || freeze.storyId!==runtime.story_id || freeze.freezeIdentity!==plan.freezeIdentity || freeze.freezeContentHash!==plan.freezeContentHash
        || freeze.frozenRenderPlan.scriptVersionId!==authority.scriptVersionId || freeze.frozenRenderPlan.scriptContentHash!==authority.scriptHash
        || freeze.frozenRenderPlan.templateVersion.templateVersionId!==runtime.template_version_id
        || freeze.frozenRenderPlan.audioMaster.generationId!==voice.generationId || freeze.frozenRenderPlan.audioMaster.artifactId!==voice.artifactId
        || freeze.frozenRenderPlan.audioMaster.artifactSha256!==voice.artifactSha256
        || freeze.frozenRenderPlan.audioMaster.durationMs!==authority.canonicalDurationMs
        || freeze.frozenRenderPlan.narrativeTiming.timingId!==voice.timingId || freeze.frozenRenderPlan.narrativeTiming.timingHash!==voice.timingHash)conflict();
      const audio=await client.query<{sha256:string;object_key:string;size_bytes:string|number}>(`SELECT sha256,object_key,size_bytes FROM artifacts
        WHERE id=$1 AND workspace_id=$2 AND production_run_id=$3 AND artifact_type='AUDIO' AND status='READY'
          AND sha256=$4 AND duration_ms=$5 AND metadata->>'scriptVersionId'=$6
          AND object_key=$7 FOR SHARE`,[voice.artifactId,input.workspaceId,authority.productionRunId,voice.artifactSha256,
          authority.canonicalDurationMs,authority.scriptVersionId,voice.objectKey]);
      if(audio.rowCount!==1)conflict();
      const jobId=JobIdentityV1.derive({queueName:"mediapilot-steps",jobType:"render.video",stepRunId:input.stepRunId,
        idempotencyKey:previous.idempotencyKey as string,attemptNumber:3});
      const payload={...previous,attemptNumber:3,jobId};
      const receiptBody={
        schemaVersion:"scientific-pilot-final-mux-continuation.v1" as const,receiptId:authority.receiptId,
        scope:"S11_SCIENTIFIC_PILOT_FINAL_MUX",workspaceId:input.workspaceId,channelProfileId:authority.channelProfileId,
        productionRunId:authority.productionRunId,workflowRunId:input.workflowRunId,stepRunId:input.stepRunId,
        correlationId:input.correlationId,scriptVersionId:authority.scriptVersionId,scriptHash:authority.scriptHash,
        audioArtifactId:voice.artifactId,audioSha256:voice.artifactSha256,audioGenerationId:voice.generationId,
        timingHash:voice.timingHash,freezeIdentity:freeze.freezeIdentity,freezeContentHash:freeze.freezeContentHash,
        assetOutputHash:digest(byKey.get("media.resolve_assets")!.output_ref),thumbnailOutputHash:digest(byKey.get("media.thumbnail")!.output_ref),
        sourceRevision:input.sourceRevision,deploymentRevision:input.deploymentRevision,
        originalStepVersion:input.expectedVersion,priorAttemptCount:2,nextAttemptNumber:3 as const,
        priorJobIds:attempts.rows.map(job=>job.job_id),jobId,manualRetryCount:2,maxManualRetries:2,reconciledReplayCount:0,
        maxUses:1 as const,useCount:1,approvedBy:input.requestedBy,approvedAt:input.now.toISOString(),reason:input.reason,requestHash:commandHash,
      };
      const receipt={...receiptBody,evidenceHash:digest(receiptBody)};
      const requeued=await client.query(`UPDATE step_runs SET status='QUEUED',max_manual_retries=2,manual_retry_count=2,
        lease_owner=NULL,lease_expires_at=NULL,error_code=NULL,
        error_details=jsonb_build_object('manualRetryPending',true,'scientificPilotFinalMuxContinuation',true,'continuationEvidenceHash',$3::text),
        started_at=NULL,finished_at=NULL,version=version+1
        WHERE id=$1 AND version=$2 AND status='BLOCKED' AND attempt_count=2 AND max_manual_retries=1 AND manual_retry_count=1
        AND reconciled_replay_count=0 RETURNING version`,[input.stepRunId,input.expectedVersion,receipt.evidenceHash]);
      if(requeued.rowCount!==1)conflict();
      await client.query(`INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload)
        VALUES(gen_random_uuid(),$1,$2,'mediapilot-steps',3,'QUEUED','AUTOMATIC',$3::jsonb)`,[input.stepRunId,jobId,JSON.stringify(payload)]);
      await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,before_summary,after_summary)
        VALUES($1,$2,'USER',$3,$4,'STEP_RUN',$5,$6,$7::jsonb,$8::jsonb)`,
        [authority.receiptId,input.workspaceId,input.requestedBy,action,input.stepRunId,input.correlationId,
          JSON.stringify({status:"BLOCKED",version:7,attemptCount:2,manualRetryCount:1,maxManualRetries:1,reconciledReplayCount:0,
            errorCode:runtime.error_code}),JSON.stringify(receipt)]);
      await client.query("COMMIT");return result(receipt);
    }catch(error){await rollback(client);throw error;}finally{client.release();}
  }
}
