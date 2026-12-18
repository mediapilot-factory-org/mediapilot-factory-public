import {
  requireYoutubeSyntheticDisclosure,S11_PRIVATE_WORKFLOW_AUTHORITY,S11_UPLOAD_WORKFLOW_AUTHORITY_V2,
  s11PrivateUploadAuthorizationHash,s11UploadAuthorizationHashV2, PRE_S11_STEP_QUEUE_NAME,
  StepExecutionError, type S11PrivateUploadAdmissionRepository, type S11PrivateUploadAuthorization,
  type S11UploadAuthorizationV2,type S11UploadTargetV2,
  type DurableDagProgressionRepository, type DurableDagProgressionResult,
  type DurableDagQueuedJobV1, type DurableStepRunStatus, type ProgressPreS11WorkflowRecord,
} from "@mediapilot/application";
import { DomainError, JobIdentityV1 } from "@mediapilot/domain";
import type { Pool, PoolClient } from "pg";
import { PostgresYoutubeAccessTokenEnvelopeReader, PostgresYoutubePrivateUploadAuthorityReader,readS11ApprovedUploadMetadata } from "./postgres-youtube-private-upload-authority.reader.js";

function denied(code = "S11_UPLOAD_ADMISSION_INVALID"): never {
  throw new StepExecutionError({ code, classification: "PERMANENT", message: "Exact human-authorized private upload authority is unavailable." });
}
function conflict(): never { throw new DomainError("DAG_PROGRESSION_CONFLICT", "Exact S11 workflow authority is unavailable or inconsistent."); }
async function rollback(client: PoolClient) { await client.query("ROLLBACK").catch(() => undefined); }
type Queryable = Pick<Pool, "query">;
type Authorization = S11PrivateUploadAuthorization | S11UploadAuthorizationV2;
function authorityFor(id: string) {
  if(id===S11_PRIVATE_WORKFLOW_AUTHORITY.definitionId)return S11_PRIVATE_WORKFLOW_AUTHORITY;
  if(id===S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId)return S11_UPLOAD_WORKFLOW_AUTHORITY_V2;
  return conflict();
}
function isV2(value: object): value is S11UploadTargetV2 { return "metadataApprovalId" in value; }

interface Runtime {
  workflow_run_id: string; production_run_id: string; workspace_id: string; story_id: string;
  correlation_id: string; workflow_status: "RUNNING" | "WAITING_REVIEW" | "SUCCEEDED";
  production_status: DurableDagProgressionResult["productionStatus"];
}
interface Step {
  id: string; step_key: string; status: DurableStepRunStatus;
  attempt_count: number; max_attempts: number; manual_retry_count: number; reconciled_replay_count: number;
}
function jobFor(runtime: Runtime, step: Pick<Step, "id" | "step_key">, attemptNumber = 1): DurableDagQueuedJobV1 {
  const idempotencyKey = `workflow:${runtime.workflow_run_id}:step:${step.step_key}`;
  const jobId = JobIdentityV1.derive({ queueName: PRE_S11_STEP_QUEUE_NAME, jobType: step.step_key,
    stepRunId: step.id, idempotencyKey, attemptNumber });
  return { contractVersion: 1, jobType: step.step_key, stepKey: step.step_key,
    workspaceId: runtime.workspace_id, workflowRunId: runtime.workflow_run_id, stepRunId: step.id,
    resourceId: runtime.story_id, attemptNumber, correlationId: runtime.correlation_id, idempotencyKey, jobId };
}
async function insertJob(client: PoolClient, job: DurableDagQueuedJobV1) {
  await client.query(`INSERT INTO job_attempts
    (id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload)
    VALUES (gen_random_uuid(),$1,$2,$3,$4,'QUEUED',
      CASE WHEN $6 IN ('media.generate_voice','platform.upload') THEN 'RECONCILE_BEFORE_REPLAY' ELSE 'AUTOMATIC' END,$5::jsonb)`,
    [job.stepRunId,job.jobId,PRE_S11_STEP_QUEUE_NAME,job.attemptNumber,JSON.stringify(job),job.stepKey]);
}

async function priorConfirmedPrivatePilot(database:Queryable,input:S11UploadTargetV2,at:Date):Promise<boolean>{
 const result=await database.query(`SELECT a.id FROM publications p
  JOIN publication_attempts a ON a.publication_id=p.id AND a.status='CONFIRMED' AND a.confirmed_privacy_status='private'
    AND a.confirmed_channel_id=p.external_channel_id AND a.external_video_id=p.external_video_id AND a.finished_at<=$5
  JOIN youtube_resumable_upload_sessions session ON session.id=a.resumable_session_ref AND session.status='COMPLETED'
    AND session.external_video_id=a.external_video_id AND session.step_run_id=a.step_run_id
  JOIN audit_logs proof ON proof.workspace_id=p.workspace_id AND proof.resource_type='PUBLICATION_ATTEMPT'
    AND proof.resource_id=a.id::text AND proof.action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'
    AND proof.after_summary->>'schemaVersion'='youtube-synthetic-disclosure-verification.v1'
    AND proof.after_summary->>'videoId'=a.external_video_id AND proof.after_summary->>'channelId'=p.external_channel_id
    AND proof.after_summary->>'privacyStatus'='private'
  WHERE p.workspace_id=$1 AND p.channel_profile_id=$2 AND p.external_channel_id=$3
    AND p.production_run_id<>$4 AND p.privacy_status='PRIVATE' AND p.google_data_erased_at IS NULL
    AND a.google_data_erased_at IS NULL AND session.google_data_erased_at IS NULL LIMIT 1`,
 [input.workspaceId,input.channelProfileId,input.externalChannelId,input.productionRunId,at]);
 return result.rowCount===1;
}

/** Transport-only completion can enter readback reconciliation; terminal success additionally requires the exact G04 receipt. */
async function confirmedPrivateUpload(database: Queryable, authorization: Authorization, requireStepOutput = false): Promise<string | null> {
  const media=await new PostgresYoutubePrivateUploadAuthorityReader(database).findForUpload(authorization);
  if(!media)return null;
  const disclosure=requireYoutubeSyntheticDisclosure(media,new Date());
  const result = await database.query<{external_video_id:string}>(`SELECT attempt.external_video_id FROM publication_attempts attempt
          JOIN publications publication ON publication.id=attempt.publication_id AND publication.production_run_id=$1
            AND publication.workspace_id=$2 AND publication.artifact_id=$4 AND publication.external_channel_id=$5
            AND publication.platform_connection_id=$6 AND publication.external_video_id=attempt.external_video_id
          JOIN youtube_resumable_upload_sessions session ON session.id=attempt.resumable_session_ref
            AND session.step_run_id=attempt.step_run_id AND session.status='COMPLETED'
            AND session.external_video_id=attempt.external_video_id AND session.artifact_id=publication.artifact_id
            AND session.artifact_sha256=$7
          JOIN step_runs step ON step.id=attempt.step_run_id AND ($8=false OR (step.output_ref->>'videoId'=attempt.external_video_id
            AND step.output_ref->>'privacyStatus'=$13))
          LEFT JOIN audit_logs proof ON $8=true AND proof.workspace_id=publication.workspace_id
            AND proof.action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'
            AND proof.resource_type='PUBLICATION_ATTEMPT' AND proof.resource_id=attempt.id::text
            AND proof.after_summary->>'schemaVersion'='youtube-synthetic-disclosure-verification.v1'
            AND proof.after_summary->>'videoId'=attempt.external_video_id
            AND proof.after_summary->>'channelId'=publication.external_channel_id
            AND proof.after_summary->>'privacyStatus'=$13
            AND proof.after_summary->>'decisionHash'=$9
            AND proof.after_summary->>'productionReviewDecisionId'=$10
            AND proof.after_summary->>'ruleVersion'=$11
            AND proof.after_summary->'containsSyntheticMedia'=to_jsonb($12::boolean)
          WHERE attempt.step_run_id=$3 AND attempt.status='CONFIRMED' AND attempt.confirmed_privacy_status=$13
            AND attempt.confirmed_channel_id=publication.external_channel_id AND ($8=false OR proof.id IS NOT NULL)`,
    [authorization.productionRunId,authorization.workspaceId,authorization.stepRunId,authorization.artifactId,
      authorization.externalChannelId,authorization.platformConnectionId,authorization.artifactSha256,requireStepOutput,
      disclosure.contentHash,disclosure.productionReviewDecisionId,disclosure.ruleVersion,disclosure.containsSyntheticMedia,authorization.privacyStatus]);
  return result.rowCount===1 ? result.rows[0]!.external_video_id : null;
}

export async function readS11PrivateUploadAuthorization(database: Queryable, input: Readonly<{ stepRunId: string; workflowRunId: string }>): Promise<Authorization | null> {
  const result = await database.query<{ authorization: Authorization; manual_retry_count: number;workflow_definition_id:string }>(`
    SELECT s.input_ref->'s11PrivateUploadAuthorization' AS authorization,s.manual_retry_count,w.workflow_definition_id
    FROM step_runs s
    JOIN workflow_runs w ON w.id=s.workflow_run_id AND w.id=$2 AND w.workflow_definition_id=ANY($3::uuid[])
      AND w.status IN ('RUNNING','SUCCEEDED')
    JOIN production_runs p ON p.id=w.production_run_id AND p.workflow_run_id=w.id
      AND p.workspace_id=w.workspace_id AND p.status='COMPLETED'
    JOIN artifacts artifact ON artifact.id=(s.input_ref#>>'{s11PrivateUploadAuthorization,artifactId}')::uuid
      AND artifact.production_run_id=p.id AND artifact.workspace_id=p.workspace_id
      AND artifact.artifact_type='VIDEO_MASTER' AND artifact.status='READY'
      AND artifact.metadata->>'storageArtifactId'='final-media-video-v1'
    JOIN platform_connections connection ON connection.id=(s.input_ref#>>'{s11PrivateUploadAuthorization,platformConnectionId}')::uuid
      AND connection.workspace_id=p.workspace_id AND connection.channel_profile_id=p.channel_profile_id
      AND connection.platform='YOUTUBE' AND connection.status='ACTIVE'
    JOIN job_attempts job ON job.step_run_id=s.id AND job.attempt_number=1
      AND job.job_id=s.input_ref#>>'{s11PrivateUploadAuthorization,jobId}'
      AND job.queue_name=$4 AND job.recovery_policy='RECONCILE_BEFORE_REPLAY'
    JOIN audit_logs audit ON audit.resource_id=s.id::text AND audit.resource_type='STEP_RUN'
      AND audit.action=CASE w.workflow_definition_id WHEN '00000000-0000-4000-8000-000000000750' THEN 'YOUTUBE_UPLOAD_V2_AUTHORIZED' ELSE 'S11_PRIVATE_UPLOAD_AUTHORIZED' END AND audit.actor_type='USER'
      AND audit.actor_id=s.input_ref#>>'{s11PrivateUploadAuthorization,authorizedBy}'
      AND audit.after_summary=s.input_ref->'s11PrivateUploadAuthorization'
    WHERE s.id=$1 AND s.step_key='platform.upload' AND s.status IN ('QUEUED','RUNNING','SUCCEEDED','BLOCKED','FAILED')
      AND s.max_attempts=1 AND s.max_manual_retries=1 AND s.manual_retry_count IN (0,1) AND s.reconciled_replay_count=0
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,workspaceId}'=p.workspace_id::text
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,channelProfileId}'=p.channel_profile_id::text
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,storyId}'=p.story_id::text
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,productionRunId}'=p.id::text
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,workflowRunId}'=w.id::text
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,stepRunId}'=s.id::text
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,externalChannelId}'=connection.external_channel_id
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,artifactSha256}'=artifact.sha256
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,privacyStatus}' IN ('private','unlisted','public')
      AND s.input_ref#>>'{s11PrivateUploadAuthorization,correlationId}'=w.correlation_id::text`,
    [input.stepRunId,input.workflowRunId,[S11_PRIVATE_WORKFLOW_AUTHORITY.definitionId,S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId],PRE_S11_STEP_QUEUE_NAME]);
  if (result.rowCount !== 1 || !result.rows[0]) return null;
  const a = result.rows[0].authorization;
  if (!a || (a.schemaVersion !== "s11-private-upload-authorization.v1" && a.schemaVersion !== "s11-upload-authorization.v2")
    || Object.keys(a).length !== (a.schemaVersion==="s11-upload-authorization.v2"?21:17)
    || typeof a.authorizedAt !== "string" || !Number.isFinite(Date.parse(a.authorizedAt))
    || new Date(a.authorizedAt).toISOString() !== a.authorizedAt) return null;
  if(a.schemaVersion==="s11-upload-authorization.v2") {
    if(result.rows[0].workflow_definition_id!==S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId
      ||!await readS11ApprovedUploadMetadata(database,a)
      ||(a.privacyStatus!=="private"&&!await priorConfirmedPrivatePilot(database,a,new Date(a.authorizedAt))))return null;
  } else if(result.rows[0].workflow_definition_id!==S11_PRIVATE_WORKFLOW_AUTHORITY.definitionId||a.privacyStatus!=="private")return null;
  if (result.rows[0].manual_retry_count === 1) {
    if (!await confirmedPrivateUpload(database,a)) return null;
    const completion = await database.query<{job_id:string}>(`SELECT job.job_id FROM job_attempts job
      JOIN audit_logs audit ON audit.resource_type='STEP_RUN' AND audit.resource_id=job.step_run_id::text
        AND audit.workspace_id=$2 AND audit.actor_type='USER' AND audit.actor_id=$3
        AND audit.action=CASE WHEN $6::boolean THEN 'YOUTUBE_UPLOAD_V2_COMPLETION_ADMITTED' ELSE 'S11_PRIVATE_UPLOAD_COMPLETION_ADMITTED' END
        AND audit.after_summary->>'jobId'=job.job_id AND audit.after_summary->>'authorizationHash'=$4
        AND audit.after_summary->>'privateConfirmation'='true'
      WHERE job.step_run_id=$1 AND job.attempt_number=2 AND job.queue_name=$5
        AND job.recovery_policy='RECONCILE_BEFORE_REPLAY'`,
      [a.stepRunId,a.workspaceId,a.authorizedBy,a.authorizationHash,PRE_S11_STEP_QUEUE_NAME,a.schemaVersion==='s11-upload-authorization.v2']);
    if(completion.rowCount!==1 || !JobIdentityV1.matches(completion.rows[0]!.job_id,{
      queueName:PRE_S11_STEP_QUEUE_NAME,jobType:"platform.upload",stepRunId:a.stepRunId,
      idempotencyKey:`workflow:${a.workflowRunId}:step:platform.upload`,attemptNumber:2})) return null;
  }
  const { authorizationHash, ...payload } = a;
  return typeof authorizationHash === "string" && (a.schemaVersion==="s11-upload-authorization.v2" ? s11UploadAuthorizationHashV2(payload as Omit<S11UploadAuthorizationV2,"authorizationHash">)
      : s11PrivateUploadAuthorizationHash(payload as Omit<S11PrivateUploadAuthorization,"authorizationHash">)) === authorizationHash ? Object.freeze(a) : null;
}

export class PostgresS11PrivateUploadAdmissionRepository implements S11PrivateUploadAdmissionRepository {
  public constructor(private readonly pool: Pool) {}
  public async admit(input: Parameters<S11PrivateUploadAdmissionRepository["admit"]>[0]): Promise<Authorization> {
    if (!Number.isFinite(input.occurredAt.getTime()) || (!isV2(input)&&input.privacyStatus!=="private")
      || (isV2(input)&&(input.operationConsent!=="UPLOAD_EXACT_APPROVED_VIDEO"
        ||!["private","unlisted","public"].includes(input.privacyStatus)
        ||input.nonPrivateAuthorization!==(input.privacyStatus!=="private")))) return denied();
    const authority=isV2(input)?S11_UPLOAD_WORKFLOW_AUTHORITY_V2:S11_PRIVATE_WORKFLOW_AUTHORITY;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      const result = await client.query<Runtime & { step_id: string; step_status: string; attempt_count: number; input_ref: Record<string, unknown> | null }>(`
        SELECT w.id AS workflow_run_id,p.id AS production_run_id,p.workspace_id,p.story_id,w.correlation_id,
          w.status AS workflow_status,p.status AS production_status,s.id AS step_id,s.status AS step_status,s.attempt_count,s.input_ref
        FROM production_runs p JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.production_run_id=p.id
        JOIN step_runs s ON s.workflow_run_id=w.id AND s.id=$4 AND s.step_key='platform.upload'
        JOIN platform_connections connection ON connection.id=$5 AND connection.workspace_id=p.workspace_id
          AND connection.channel_profile_id=p.channel_profile_id AND connection.external_channel_id=$6
          AND connection.platform='YOUTUBE' AND connection.status='ACTIVE'
        JOIN production_review_decisions review ON review.production_run_id=p.id AND review.workflow_run_id=w.id
          AND review.workspace_id=p.workspace_id AND review.decision='APPROVE' AND review.quality_control_report IS NOT NULL
        WHERE p.workspace_id=$1 AND p.id=$2 AND w.id=$3 AND w.workflow_definition_id=$7
          AND p.channel_profile_id=$8 AND p.story_id=$9 AND p.status='COMPLETED'
          AND w.status IN ('RUNNING','SUCCEEDED') AND w.correlation_id=$10
          AND (SELECT count(*) FROM step_runs previous WHERE previous.workflow_run_id=w.id AND previous.step_key<>'platform.upload' AND previous.status='SUCCEEDED')=10
          AND s.max_attempts=1 AND s.max_manual_retries=1
        FOR UPDATE OF p,w,s FOR SHARE OF connection,review`,
        [input.workspaceId,input.productionRunId,input.workflowRunId,input.stepRunId,input.platformConnectionId,input.externalChannelId,
          authority.definitionId,input.channelProfileId,input.storyId,input.correlationId]);
      const runtime = result.rows[0];
      if (result.rowCount !== 1 || !runtime) return denied();
      const actor = await client.query(`SELECT member.user_id FROM workspace_memberships member
        JOIN users actor ON actor.id=member.user_id AND actor.status='ACTIVE'
        JOIN workspaces workspace ON workspace.id=member.workspace_id AND workspace.status='ACTIVE'
        WHERE member.workspace_id=$1 AND member.user_id=$2 AND member.role='OWNER'
        FOR SHARE OF member,actor,workspace`, [input.workspaceId,input.actorId]);
      if (actor.rowCount !== 1) return denied("S11_UPLOAD_ADMISSION_FORBIDDEN");
      if (runtime.input_ref?.["s11PrivateUploadAuthorization"] !== undefined) {
        const existing = await readS11PrivateUploadAuthorization(client, { workflowRunId: input.workflowRunId, stepRunId: input.stepRunId });
        const keys = ["workspaceId","channelProfileId","storyId","productionRunId","workflowRunId","stepRunId",
          "platformConnectionId","externalChannelId","artifactId","artifactSha256","privacyStatus"] as const;
        if (!existing || existing.authorizedBy !== input.actorId || keys.some(key => existing[key] !== input[key])
          ||(isV2(input)&&(!isV2(existing)||existing.metadataApprovalId!==input.metadataApprovalId
            ||existing.metadataApprovalHash!==input.metadataApprovalHash||existing.operationConsent!==input.operationConsent
            ||existing.nonPrivateAuthorization!==input.nonPrivateAuthorization))) return denied("S11_UPLOAD_ADMISSION_CONFLICT");
        // A completion-only retry is legal only after S11-005 has already verified this exact private upload.
        // It cannot initialize, resume or re-send any video bytes.
        if ((runtime.step_status === "BLOCKED" || runtime.step_status === "FAILED") && runtime.attempt_count === 1
          && await confirmedPrivateUpload(client,existing)) {
          await this.authorizeExecutionWith(client,{workflowRunId:input.workflowRunId,stepRunId:input.stepRunId});
          const requeued=await client.query(`UPDATE step_runs SET status='QUEUED',manual_retry_count=manual_retry_count+1,
            lease_owner=NULL,lease_expires_at=NULL,error_code=NULL,
            error_details=jsonb_build_object('manualRetryPending',true,'confirmedPrivateUploadCompletion',true),
            started_at=NULL,finished_at=NULL,version=version+1
            WHERE id=$1 AND status IN ('BLOCKED','FAILED') AND attempt_count=1 AND manual_retry_count=0 AND max_manual_retries=1 RETURNING id`,[input.stepRunId]);
          if(requeued.rowCount!==1) return denied("S11_UPLOAD_ADMISSION_CONFLICT");
          const completionJob=jobFor(runtime,{id:runtime.step_id,step_key:"platform.upload"},2);
          await insertJob(client,completionJob);
          await client.query(`INSERT INTO audit_logs
            (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
            VALUES(gen_random_uuid(),$1,'USER',$2,$6,'STEP_RUN',$3,$4,$5::jsonb)`,
            [input.workspaceId,input.actorId,input.stepRunId,input.correlationId,JSON.stringify({jobId:completionJob.jobId,
              authorizationHash:existing.authorizationHash,privateConfirmation:true}),isV2(existing)?'YOUTUBE_UPLOAD_V2_COMPLETION_ADMITTED':'S11_PRIVATE_UPLOAD_COMPLETION_ADMITTED']);
        }
        await client.query("COMMIT"); return existing;
      }
      if (runtime.workflow_status !== "RUNNING" || runtime.step_status !== "BLOCKED" || runtime.attempt_count !== 0) return denied();
      const media = await new PostgresYoutubePrivateUploadAuthorityReader(client).findForUpload({workspaceId:input.workspaceId,
        productionRunId:input.productionRunId,platformConnectionId:input.platformConnectionId});
      if (!media || media.artifactId !== input.artifactId || media.artifactSha256 !== input.artifactSha256) return denied();
      if(isV2(input)&&(!await readS11ApprovedUploadMetadata(client,input)
        ||(input.privacyStatus!=="private"&&!await priorConfirmedPrivatePilot(client,input,input.occurredAt))))return denied();
      const token = await new PostgresYoutubeAccessTokenEnvelopeReader(client).findActive({
        workspaceId: input.workspaceId, platformConnectionId: input.platformConnectionId,
        expectedExternalChannelId: input.externalChannelId, occurredAt: input.occurredAt });
      if (token === null) return denied("YOUTUBE_OAUTH_REAUTH_REQUIRED");
      const job = jobFor(runtime, { id: runtime.step_id, step_key: "platform.upload" });
      const payload = {
        schemaVersion: isV2(input)?"s11-upload-authorization.v2" as const:"s11-private-upload-authorization.v1" as const,
        workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, storyId: input.storyId,
        productionRunId: input.productionRunId, workflowRunId: input.workflowRunId, stepRunId: input.stepRunId,
        platformConnectionId: input.platformConnectionId, externalChannelId: input.externalChannelId,
        artifactId: input.artifactId, artifactSha256: input.artifactSha256, privacyStatus: input.privacyStatus,
        ...(isV2(input)?{metadataApprovalId:input.metadataApprovalId,metadataApprovalHash:input.metadataApprovalHash,
          operationConsent:input.operationConsent,nonPrivateAuthorization:input.nonPrivateAuthorization}:{}),
        authorizedBy: input.actorId, authorizedAt: input.occurredAt.toISOString(), correlationId: input.correlationId, jobId: job.jobId,
      };
      const authorization = Object.freeze({ ...payload, authorizationHash: isV2(input)
        ?s11UploadAuthorizationHashV2(payload as Omit<S11UploadAuthorizationV2,"authorizationHash">)
        :s11PrivateUploadAuthorizationHash(payload as Omit<S11PrivateUploadAuthorization,"authorizationHash">) }) as Authorization;
      await client.query(`UPDATE step_runs SET status='QUEUED',version=version+1,
        input_ref=COALESCE(input_ref,'{}'::jsonb)||jsonb_build_object('s11PrivateUploadAuthorization',$2::jsonb)
        WHERE id=$1 AND status='BLOCKED' AND attempt_count=0`, [input.stepRunId,JSON.stringify(authorization)]);
      await insertJob(client,job);
      await client.query(`INSERT INTO audit_logs
        (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
        VALUES (gen_random_uuid(),$1,'USER',$2,$6,'STEP_RUN',$3,$4,$5::jsonb)`,
        [input.workspaceId,input.actorId,input.stepRunId,input.correlationId,JSON.stringify(authorization),isV2(input)?'YOUTUBE_UPLOAD_V2_AUTHORIZED':'S11_PRIVATE_UPLOAD_AUTHORIZED']);
      await client.query("COMMIT"); return authorization;
    } catch (error) {
      // Both OAuth checks precede admission/requeue writes. Persist only credential expiry on refusal.
      if (error instanceof StepExecutionError && error.code === "YOUTUBE_OAUTH_REAUTH_REQUIRED") await client.query("COMMIT");
      else await rollback(client);
      throw error;
    } finally { client.release(); }
  }
  public async authorizeExecution(input: Parameters<S11PrivateUploadAdmissionRepository["authorizeExecution"]>[0]): Promise<Authorization> {
    return this.authorizeExecutionWith(this.pool,input);
  }
  private async authorizeExecutionWith(database: Queryable, input: Parameters<S11PrivateUploadAdmissionRepository["authorizeExecution"]>[0]): Promise<Authorization> {
    const a = await readS11PrivateUploadAuthorization(database,input);
    if (!a) return denied();
    const media = await new PostgresYoutubePrivateUploadAuthorityReader(database).findForUpload(a);
    if (!media || media.artifactId !== a.artifactId || media.artifactSha256 !== a.artifactSha256) return denied();
    const token = await new PostgresYoutubeAccessTokenEnvelopeReader(database).findActive({
      workspaceId: a.workspaceId, platformConnectionId: a.platformConnectionId, expectedExternalChannelId: a.externalChannelId, occurredAt: new Date() });
    if (token === null) return denied("YOUTUBE_OAUTH_REAUTH_REQUIRED");
    return a;
  }
}

/** S11-specific DAG: never invokes the PRE-S11 terminalization path or auto-admits upload. */
export class PostgresS11PrivateDagProgressionRepository implements DurableDagProgressionRepository {
  public constructor(private readonly pool: Pool) {}
  public async progress(input: ProgressPreS11WorkflowRecord): Promise<DurableDagProgressionResult> {
    const a = authorityFor(input.workflowDefinitionId);
    if (input.workflowDefinitionId !== a.definitionId || input.workflowKey !== a.key || input.workflowVersion !== a.version
      || input.workflowContentHash !== a.contentHash || JSON.stringify(input.workflowGraph) !== JSON.stringify(a.graph)
      || input.stepQueueName !== PRE_S11_STEP_QUEUE_NAME) return conflict();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<Runtime>(`SELECT w.id AS workflow_run_id,p.id AS production_run_id,
        w.workspace_id,p.story_id,w.correlation_id,w.status AS workflow_status,p.status AS production_status
        FROM workflow_runs w JOIN production_runs p ON p.id=w.production_run_id AND p.workflow_run_id=w.id AND p.workspace_id=w.workspace_id
        WHERE w.id=$1 AND w.workflow_definition_id=$2 AND w.status IN ('RUNNING','WAITING_REVIEW','SUCCEEDED')
          AND p.status IN ('RUNNING','READY_FOR_REVIEW','APPROVED','REJECTED','COMPLETED') FOR UPDATE OF p,w`, [input.workflowRunId,a.definitionId]);
      const runtime = result.rows[0]; if (result.rowCount !== 1 || !runtime) return conflict();
      const definition = await client.query(`SELECT id FROM workflow_definitions WHERE id=$1 AND key=$2 AND version_number=$3
        AND status IN ('PUBLISHED','RETIRED') AND content_hash=$4 AND graph=$5::jsonb FOR SHARE`,
        [a.definitionId,a.key,a.version,a.contentHash,JSON.stringify(a.graph)]);
      if (definition.rowCount !== 1) return conflict();
      const stepResult = await client.query<Step>(`SELECT id,step_key,status,attempt_count,max_attempts,manual_retry_count,reconciled_replay_count
        FROM step_runs WHERE workflow_run_id=$1 ORDER BY created_at,id FOR UPDATE`, [input.workflowRunId]);
      const byKey = new Map(stepResult.rows.map(step => [step.step_key,step]));
      if (stepResult.rowCount !== 11 || byKey.size !== 11 || a.graph.steps.some(step => {
        const current=byKey.get(step.key); return !current || current.max_attempts!==step.maxAttempts
          || current.attempt_count>current.max_attempts+current.manual_retry_count+current.reconciled_replay_count;
      })) return conflict();
      const jobs: DurableDagQueuedJobV1[] = [];
      let changed = false;
      if (runtime.workflow_status !== "SUCCEEDED" && runtime.production_status === "RUNNING") {
        for (const step of a.graph.steps.slice(0,9)) {
          const current=byKey.get(step.key)!;
          if (current.status!=="BLOCKED" || current.attempt_count!==0 || !step.dependencies.every(key=>byKey.get(key)?.status==="SUCCEEDED")) continue;
          const updated=await client.query("UPDATE step_runs SET status='QUEUED',version=version+1 WHERE id=$1 AND status='BLOCKED' AND attempt_count=0 RETURNING id",[current.id]);
          if(updated.rowCount!==1) return conflict();
          const job=jobFor(runtime,current); await insertJob(client,job); jobs.push(job); current.status="QUEUED";
        }
      }
      const review=byKey.get("review.production")!, upload=byKey.get("platform.upload")!;
      if (a.graph.steps.slice(0,9).every(step=>byKey.get(step.key)?.status==="SUCCEEDED")
        && review.status==="BLOCKED" && review.attempt_count===0 && runtime.production_status==="RUNNING") {
        await client.query("UPDATE production_runs SET status='READY_FOR_REVIEW',updated_at=now(),version=version+1 WHERE id=$1 AND status='RUNNING'",[runtime.production_run_id]);
        await client.query("UPDATE workflow_runs SET status='WAITING_REVIEW',current_stage='review.production',version=version+1 WHERE id=$1 AND status='RUNNING'",[runtime.workflow_run_id]);
        runtime.production_status="READY_FOR_REVIEW"; runtime.workflow_status="WAITING_REVIEW"; changed=true;
      }
      if (review.status==="SUCCEEDED" && runtime.production_status==="COMPLETED" && runtime.workflow_status!=="SUCCEEDED") {
        const decision=await client.query(`SELECT id FROM production_review_decisions WHERE production_run_id=$1 AND workflow_run_id=$2
          AND workspace_id=$3 AND decision='APPROVE' AND quality_control_report IS NOT NULL`,[runtime.production_run_id,runtime.workflow_run_id,runtime.workspace_id]);
        if(decision.rowCount!==1) return conflict();
        if(runtime.workflow_status!=="RUNNING") { await client.query("UPDATE workflow_runs SET status='RUNNING',current_stage='platform.upload',version=version+1 WHERE id=$1",[runtime.workflow_run_id]); changed=true; }
        runtime.workflow_status="RUNNING";
      }
      const terminal=Array.from(byKey.values()).every(step=>step.status==="SUCCEEDED");
      if(terminal) {
        const authorization=await readS11PrivateUploadAuthorization(client,{stepRunId:upload.id,workflowRunId:runtime.workflow_run_id});
        if(!authorization || runtime.production_status!=="COMPLETED") return conflict();
        if(!await confirmedPrivateUpload(client,authorization,true)) return conflict();
        if(runtime.workflow_status!=="SUCCEEDED") {
          await client.query("UPDATE workflow_runs SET status='SUCCEEDED',current_stage='platform.upload',finished_at=now(),version=version+1 WHERE id=$1",[runtime.workflow_run_id]);
          runtime.workflow_status="SUCCEEDED"; changed=true;
        }
      } else if(runtime.workflow_status==="SUCCEEDED") return conflict();
      if(jobs.length || changed) await client.query(`INSERT INTO audit_logs
        (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
        VALUES (gen_random_uuid(),$1,'SYSTEM','scheduler','S11_PRIVATE_WORKFLOW_PROGRESSED','WORKFLOW_RUN',$2,$3,$4::jsonb)`,
        [runtime.workspace_id,runtime.workflow_run_id,runtime.correlation_id,JSON.stringify({queuedStepKeys:jobs.map(job=>job.stepKey),terminal})]);
      await client.query("COMMIT");
      return { workflowRunId:runtime.workflow_run_id,productionRunId:runtime.production_run_id,
        workflowStatus:runtime.workflow_status,productionStatus:runtime.production_status,terminal,newlyQueuedJobs:jobs,
        steps:a.graph.steps.map(step=>({stepRunId:byKey.get(step.key)!.id,stepKey:step.key,status:byKey.get(step.key)!.status,
          missingDependencies:step.dependencies.filter(key=>byKey.get(key)?.status!=="SUCCEEDED")})) };
    } catch(error) { await rollback(client); throw error; } finally { client.release(); }
  }
  public async listProgressableWorkflowRunIds(input: Parameters<DurableDagProgressionRepository["listProgressableWorkflowRunIds"]>[0]): Promise<readonly string[]> {
    const a=authorityFor(input.workflowDefinitionId);
    if( !Number.isSafeInteger(input.batchSize) || input.batchSize<1 || input.batchSize>1000) return conflict();
    // Human review/upload waits are deliberately durable; do not let them consume every batch.
    const result=await this.pool.query<{id:string}>(`
      SELECT w.id FROM workflow_runs w
      JOIN production_runs p ON p.id=w.production_run_id AND p.workflow_run_id=w.id
      WHERE w.workflow_definition_id=$1 AND w.status IN ('RUNNING','WAITING_REVIEW')
        AND (
          (p.status='RUNNING' AND (
            EXISTS (SELECT 1 FROM step_runs step
              JOIN jsonb_array_elements($3::jsonb->'steps') definition ON definition->>'key'=step.step_key
              WHERE step.workflow_run_id=w.id AND step.status='BLOCKED' AND step.attempt_count=0
                AND step.step_key NOT IN ('review.production','platform.upload')
                AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(definition->'dependencies') dependency
                  WHERE NOT EXISTS (SELECT 1 FROM step_runs upstream WHERE upstream.workflow_run_id=w.id
                    AND upstream.step_key=dependency AND upstream.status='SUCCEEDED')))
            OR (SELECT count(*) FROM step_runs step WHERE step.workflow_run_id=w.id
              AND step.step_key NOT IN ('review.production','platform.upload') AND step.status='SUCCEEDED')=9
          ))
          OR (p.status='COMPLETED' AND EXISTS (SELECT 1 FROM step_runs upload
            WHERE upload.workflow_run_id=w.id AND upload.step_key='platform.upload' AND upload.status='SUCCEEDED'))
        )
      ORDER BY w.created_at,w.id LIMIT $2`,
      [input.workflowDefinitionId,input.batchSize,JSON.stringify(a.graph)]);
    return result.rows.map(row=>row.id);
  }
}
