import {assertSyntheticDisclosureDecisionV1,type SyntheticDisclosureDecisionV1} from "@mediapilot/domain";
import {canonicalizeJsonValue,requireYoutubeSyntheticDisclosure} from "@mediapilot/application";
import { S11_PRIVATE_WORKFLOW_DEFINITION_ID,S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2,type YoutubeUploadPrivacyStatus } from "@mediapilot/application";
import { readS11PrivateUploadAuthorization } from "./postgres-s11-private-workflow.repository.js";
import { randomUUID } from "node:crypto";
import {
  StepExecutionError, publicationUploadKey,
  type PublicationAttempt, type PublicationAttemptRepository, type PublicationAttemptStore,
  type YoutubePublicationAuthority, type YoutubePublicationAuthorityReader, type YoutubePublicationCommand,
} from "@mediapilot/application";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { PostgresYoutubePrivateUploadAuthorityReader } from "./postgres-youtube-private-upload-authority.reader.js";

function conflict(): StepExecutionError {
  return new StepExecutionError({ code: "YOUTUBE_PUBLICATION_IDENTITY_CONFLICT", classification: "PERMANENT", message: "Publication conflicts with durable identity." });
}
interface AttemptRow extends QueryResultRow {
  id: string; publication_id: string; step_run_id: string; idempotency_key: string;
  status: PublicationAttempt["status"]; external_video_id: string | null; transport_scope_verified:boolean;
}
function map(row: AttemptRow,syntheticDisclosureHash:string|null=null): PublicationAttempt {
  return { id: row.id, publicationId: row.publication_id, stepRunId: row.step_run_id,
    idempotencyKey: row.idempotency_key, status: row.status, externalVideoId: row.external_video_id, transportScopeVerified:row.transport_scope_verified,syntheticDisclosureHash };
}
export class PostgresYoutubePublicationAuthorityReader implements YoutubePublicationAuthorityReader {
  public constructor(private readonly pool: Pool) {}
  public async findForPublication(input: YoutubePublicationCommand): Promise<YoutubePublicationAuthority | null> {
    const base = await new PostgresYoutubePrivateUploadAuthorityReader(this.pool).findForUpload(input);
    if (base === null) return null;
    const result = await this.pool.query<{
      story_id: string; channel_profile_id: string; external_channel_id: string; workflow_run_id: string; workflow_definition_id: string;
    }>(`SELECT p.story_id,p.channel_profile_id,c.external_channel_id,w.id AS workflow_run_id,w.workflow_definition_id
      FROM production_runs p
      JOIN platform_connections c ON c.id=$3 AND c.workspace_id=p.workspace_id
        AND c.channel_profile_id=p.channel_profile_id AND c.platform='YOUTUBE' AND c.status='ACTIVE'
      JOIN workflow_runs w ON w.production_run_id=p.id AND w.workspace_id=p.workspace_id
      JOIN step_runs s ON s.workflow_run_id=w.id AND s.id=$4 AND s.step_key='platform.upload'
      WHERE p.id=$2 AND p.workspace_id=$1`,
      [input.workspaceId,input.productionRunId,input.platformConnectionId,input.stepRunId]);
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined || !/^UC[A-Za-z0-9_-]{22}$/u.test(row.external_channel_id)) return null;
    if ([S11_PRIVATE_WORKFLOW_DEFINITION_ID,S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2].includes(row.workflow_definition_id)) {
      const authorization = await readS11PrivateUploadAuthorization(this.pool, { workflowRunId: row.workflow_run_id, stepRunId: input.stepRunId });
      if (authorization === null || authorization.platformConnectionId !== input.platformConnectionId
        || authorization.externalChannelId !== row.external_channel_id || authorization.artifactId !== base.artifactId
        || authorization.artifactSha256 !== base.artifactSha256) return null;
    }
    return { ...base, storyId: row.story_id, channelProfileId: row.channel_profile_id, externalChannelId: row.external_channel_id };
  }
}
async function disclosureReceipt(client:PoolClient,input:Readonly<{
 workspaceId:string;attemptId:string;videoId:string|null;channelId:string;disclosure:SyntheticDisclosureDecisionV1;privacyStatus:YoutubeUploadPrivacyStatus;
}>):Promise<string|null>{
 const d=input.disclosure;
 const proof=await client.query<{hash:string}>(`SELECT after_summary->>'decisionHash' AS hash FROM audit_logs
  WHERE workspace_id=$1 AND resource_type='PUBLICATION_ATTEMPT' AND resource_id=$2
   AND action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'
   AND after_summary->>'schemaVersion'='youtube-synthetic-disclosure-verification.v1'
   AND after_summary->>'videoId'=$3 AND after_summary->>'channelId'=$4
   AND after_summary->>'privacyStatus'=$9
   AND after_summary->>'decisionHash'=$5 AND after_summary->>'productionReviewDecisionId'=$6
   AND after_summary->>'ruleVersion'=$7 AND after_summary->'containsSyntheticMedia'=to_jsonb($8::boolean)`,
  [input.workspaceId,input.attemptId,input.videoId,input.channelId,d.contentHash,d.productionReviewDecisionId,d.ruleVersion,d.containsSyntheticMedia,input.privacyStatus]);
 if(proof.rowCount===0)return null;
 if(proof.rowCount!==1||!proof.rows[0])throw conflict();
 return proof.rows[0].hash;
}
export interface YoutubeStudioDisclosureAttestation {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly productionRunId: string;
  readonly platformConnectionId: string;
  readonly videoId: string;
  readonly containsSyntheticMedia: boolean;
  readonly actorId: string;
  readonly correlationId: string;
}
function studioSummarySql(): string {
  return `jsonb_build_object('source','YOUTUBE_STUDIO','videoId',$3::text,'channelId',$4::text,
    'metadataApprovalId',$5::text,'containsSyntheticMedia',$6::boolean)`;
}
async function lockGoogleData(client: PoolClient, connectionId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('youtube-authorized-data.v1:'||$1::text,0))",[connectionId]);
}

class LockedAttempts implements PublicationAttemptRepository {
  public constructor(private readonly client: PoolClient, private readonly platformConnectionId: string) {}
  public async reserve(input: Parameters<PublicationAttemptRepository["reserve"]>[0]) {
    const a = input.authority;
    const disclosure=requireYoutubeSyntheticDisclosure(a,input.occurredAt);
    if (publicationUploadKey(a) !== input.idempotencyKey) throw conflict();
    await this.client.query("BEGIN");
    try {
      if (input.existingOnly) {
        const original = await this.client.query(`SELECT 1 FROM publication_attempts attempt
          JOIN publications p ON p.id=attempt.publication_id
          WHERE attempt.step_run_id=$1 AND attempt.idempotency_key=$2 AND p.workspace_id=$3
            AND p.production_run_id=$4 AND p.platform_connection_id=$5 AND p.privacy_status='PRIVATE'
            AND p.upload_contract_version=2 AND attempt.transport_scope_verified`,
          [input.stepRunId,input.idempotencyKey,a.workspaceId,a.productionRunId,a.platformConnectionId]);
        if (original.rowCount !== 1) throw conflict();
      }
      const legacy = await this.client.query(`SELECT s.id FROM youtube_resumable_upload_sessions s
        JOIN production_runs p ON p.id=s.production_run_id
        WHERE s.workspace_id=$1 AND s.step_run_id<>$5
          AND (s.artifact_id=$2 OR (p.story_id=$3 AND p.channel_profile_id=$4)) LIMIT 1`,
        [a.workspaceId,a.artifactId,a.storyId,a.channelProfileId,input.stepRunId]);
      if (legacy.rowCount !== 0) throw conflict();
      await this.client.query(`INSERT INTO publications (
        id,workspace_id,production_run_id,story_id,channel_profile_id,platform_connection_id,
        artifact_id,external_channel_id,title,description,privacy_status,upload_contract_version,metadata_approval_id,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$11,$12,$13,$14,$10,$10)
        ON CONFLICT (workspace_id,channel_profile_id,story_id) DO NOTHING`,
        [randomUUID(),a.workspaceId,a.productionRunId,a.storyId,a.channelProfileId,a.platformConnectionId,
          a.artifactId,a.externalChannelId,a.uploadMetadata?.title??a.storyTitle,input.occurredAt,
          a.uploadMetadata?.description??'',(a.uploadMetadata?.privacyStatus??'private').toUpperCase(),
          a.uploadMetadata?2:1,a.uploadMetadata?.approvalId??null]);
      const p = await this.client.query<{
        id:string; production_run_id:string; platform_connection_id:string; artifact_id:string; external_channel_id:string;
        title:string;description:string;privacy_status:string;upload_contract_version:number;metadata_approval_id:string|null;
      }>(`SELECT * FROM publications WHERE workspace_id=$1 AND channel_profile_id=$2 AND story_id=$3 FOR UPDATE`,
        [a.workspaceId,a.channelProfileId,a.storyId]);
      const pub = p.rows[0];
      if (pub === undefined || pub.production_run_id !== a.productionRunId
        || pub.platform_connection_id !== a.platformConnectionId || pub.artifact_id !== a.artifactId
        || pub.external_channel_id !== a.externalChannelId
        ||(a.uploadMetadata!==undefined&&(pub.title!==a.uploadMetadata.title||pub.description!==a.uploadMetadata.description))
        ||pub.privacy_status!==(a.uploadMetadata?.privacyStatus??'private').toUpperCase()
        ||pub.upload_contract_version!==(a.uploadMetadata?2:1)||pub.metadata_approval_id!==(a.uploadMetadata?.approvalId??null)) throw conflict();
      const inserted = await this.client.query(`INSERT INTO publication_attempts
        (id,publication_id,step_run_id,idempotency_key,started_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$5) ON CONFLICT (publication_id,attempt_number) DO NOTHING RETURNING id`,
        [randomUUID(),pub.id,input.stepRunId,input.idempotencyKey,input.occurredAt]);
      let result = await this.client.query<AttemptRow>("SELECT * FROM publication_attempts WHERE publication_id=$1", [pub.id]);
      let row = result.rows[0];
      if (row === undefined || row.step_run_id !== input.stepRunId || row.idempotency_key !== input.idempotencyKey) throw conflict();
      if (inserted.rowCount === 1) {
        // Adopt an exact legacy S11-004 session without another initialization.
        await this.client.query(`UPDATE publication_attempts a SET resumable_session_ref=s.id,
          external_video_id=s.external_video_id,bytes_uploaded=s.next_byte_offset,
          status=CASE WHEN s.status='COMPLETED' THEN 'UPLOADED' ELSE 'UNKNOWN' END,
          transport_scope_verified=false,
          updated_at=GREATEST(a.updated_at,s.updated_at),version=a.version+1
          FROM youtube_resumable_upload_sessions s WHERE a.id=$1 AND s.step_run_id=a.step_run_id`,[row.id]);
        result = await this.client.query<AttemptRow>("SELECT * FROM publication_attempts WHERE id=$1",[row.id]);
        row = result.rows[0]!;
      }
      const receipt=await disclosureReceipt(this.client,{workspaceId:a.workspaceId,attemptId:row.id,
        videoId:row.external_video_id,channelId:a.externalChannelId,disclosure,privacyStatus:a.uploadMetadata?.privacyStatus??'private'});
      await this.client.query("COMMIT");
      return { outcome: inserted.rowCount === 1 ? "CREATED" as const : "EXISTING" as const, attempt: map(row,receipt) };
    } catch {
      await this.client.query("ROLLBACK");
      throw conflict();
    }
  }
  public async recordUploaded(input: Parameters<PublicationAttemptRepository["recordUploaded"]>[0]): Promise<void> {
    const result = await this.client.query(`UPDATE publication_attempts a SET
      resumable_session_ref=s.id, external_video_id=s.external_video_id, bytes_uploaded=s.total_bytes,
      status='UPLOADED',error_code=NULL,updated_at=GREATEST(a.updated_at,$3),version=a.version+1
      FROM youtube_resumable_upload_sessions s WHERE a.id=$1 AND s.step_run_id=a.step_run_id
        AND s.status='COMPLETED' AND s.external_video_id=$2 AND a.status NOT IN ('CONFIRMED','FAILED')`,
      [input.attemptId,input.videoId,input.occurredAt]);
    if (result.rowCount !== 1) throw conflict();
  }
  public async recordUnknown(input: Parameters<PublicationAttemptRepository["recordUnknown"]>[0]): Promise<"FAILED" | "UNKNOWN"> {
    const result = await this.client.query(`UPDATE publication_attempts SET status='UNKNOWN',error_code=$2,
      updated_at=GREATEST(updated_at,$3),version=version+1 WHERE id=$1 AND status NOT IN ('CONFIRMED','FAILED')`,
      [input.attemptId,input.code,input.occurredAt]);
    if (result.rowCount !== 1) {
      const terminal=await this.client.query<AttemptRow>("SELECT * FROM publication_attempts WHERE id=$1",[input.attemptId]);
      if (terminal.rows[0]?.status==="FAILED") return "FAILED";
      throw conflict();
    }
    return "UNKNOWN";
  }
  public async confirm(input: Parameters<PublicationAttemptRepository["confirm"]>[0]): Promise<void> {
    await this.client.query("BEGIN");
    try {
      await lockGoogleData(this.client,this.platformConnectionId);
      const saved=await this.client.query<{
        publication_id:string;status:string;external_video_id:string|null;confirmed_channel_id:string|null;confirmed_privacy_status:string|null;
        workspace_id:string;production_run_id:string;channel_profile_id:string;external_channel_id:string;privacy_status:string;
        upload_contract_version:number; metadata_approval_id:string|null;
        sha256:string;final_media_identity:string;review_decision_id:string;reviewer_id:string;
        decision_snapshot:import("@mediapilot/application").ProductionReviewDecisionV1;
      }>(`SELECT a.publication_id,a.status,a.external_video_id,a.confirmed_channel_id,a.confirmed_privacy_status,
        p.workspace_id,p.production_run_id,p.channel_profile_id,p.external_channel_id,p.privacy_status,
        p.upload_contract_version,p.metadata_approval_id,
        artifact.sha256,artifact.metadata->>'finalMediaIdentity' AS final_media_identity,
        d.id AS review_decision_id,d.reviewer_id,d.decision_snapshot
        FROM publication_attempts a JOIN publications p ON p.id=a.publication_id
        JOIN artifacts artifact ON artifact.id=p.artifact_id AND artifact.workspace_id=p.workspace_id
          AND artifact.production_run_id=p.production_run_id
        JOIN production_review_decisions d ON d.production_run_id=p.production_run_id
          AND d.workspace_id=p.workspace_id AND d.decision='APPROVE' AND d.quality_control_report IS NOT NULL
        JOIN users reviewer ON reviewer.id=d.reviewer_id AND reviewer.status='ACTIVE'
        JOIN workspace_memberships member ON member.user_id=reviewer.id AND member.workspace_id=p.workspace_id
          AND member.role IN ('OWNER','EDITOR','REVIEWER')
        WHERE a.id=$1 AND p.platform_connection_id=$2
          AND NOT youtube_data_erasure_due(p.workspace_id,p.channel_profile_id,p.platform_connection_id)
        FOR UPDATE OF a,p`,[input.attemptId,this.platformConnectionId]);
      const row=saved.rows[0];
      if(saved.rowCount!==1||!row||row.external_video_id!==input.videoId
        ||row.external_channel_id!==input.channelId||input.privacyStatus!==row.privacy_status.toLowerCase())throw conflict();
      const disclosure=assertSyntheticDisclosureDecisionV1(row.decision_snapshot.syntheticDisclosure,{
        workspaceId:row.workspace_id,channelProfileId:row.channel_profile_id,productionRunId:row.production_run_id,
        finalMediaIdentity:row.final_media_identity,finalMediaSha256:row.sha256,
        productionReviewDecisionId:row.review_decision_id,decidedBy:row.reviewer_id,
      },input.occurredAt);
      if(canonicalizeJsonValue(disclosure)!==canonicalizeJsonValue(input.syntheticDisclosure))throw conflict();

      let studioAttestationId: string | null = null;
      if (input.apiContainsSyntheticMedia === null) {
        if (row.privacy_status !== "PRIVATE" || row.upload_contract_version !== 2 || row.metadata_approval_id === null) throw conflict();
        const attestation = await this.client.query<{id:string}>(`
          SELECT audit.id FROM audit_logs audit
          JOIN workspace_memberships owner ON owner.workspace_id=audit.workspace_id
            AND owner.user_id::text=audit.actor_id AND owner.role='OWNER'
          JOIN users actor ON actor.id=owner.user_id AND actor.status='ACTIVE'
          WHERE audit.workspace_id=$1 AND audit.resource_type='PUBLICATION_ATTEMPT' AND audit.resource_id=$2
            AND audit.actor_type='USER' AND audit.action='YOUTUBE_STUDIO_DISCLOSURE_ATTESTED'
            AND audit.after_summary=${studioSummarySql()} AND audit.created_at<=$7
          ORDER BY audit.created_at DESC,audit.id DESC LIMIT 1 FOR SHARE OF owner,actor`,
          [row.workspace_id,input.attemptId,input.videoId,input.channelId,row.metadata_approval_id,disclosure.containsSyntheticMedia,input.occurredAt]);
        studioAttestationId = attestation.rows[0]?.id ?? null;
        if (studioAttestationId === null) throw conflict();
      } else if (input.apiContainsSyntheticMedia !== disclosure.containsSyntheticMedia) {
        throw conflict();
      }
      if(row.status==="CONFIRMED"){
        if(row.confirmed_channel_id!==input.channelId||row.confirmed_privacy_status!==input.privacyStatus)throw conflict();
      } else {
        if(row.status!=="UPLOADED"&&row.status!=="UNKNOWN")throw conflict();
        const result=await this.client.query(`UPDATE publication_attempts SET
          status='CONFIRMED',confirmed_channel_id=$3,confirmed_privacy_status=$4,error_code=NULL,
          finished_at=$5,updated_at=GREATEST(updated_at,$5),version=version+1
          WHERE id=$1 AND external_video_id=$2 AND status IN ('UPLOADED','UNKNOWN') RETURNING id`,
          [input.attemptId,input.videoId,input.channelId,input.privacyStatus,input.occurredAt]);
        if(result.rowCount!==1)throw conflict();
        await this.client.query(`UPDATE publications SET status='PROCESSING',external_video_id=$2,
          updated_at=GREATEST(updated_at,$3),version=version+1 WHERE id=$1`,
          [row.publication_id,input.videoId,input.occurredAt]);
      }
      if(await disclosureReceipt(this.client,{workspaceId:row.workspace_id,attemptId:input.attemptId,
        videoId:input.videoId,channelId:input.channelId,disclosure,privacyStatus:input.privacyStatus})===null){
        await this.client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,
          correlation_id,after_summary) VALUES($1,$2,'SYSTEM','youtube-disclosure',
          'YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED','PUBLICATION_ATTEMPT',$3,$4,$5::jsonb)`,
          [randomUUID(),row.workspace_id,input.attemptId,randomUUID(),JSON.stringify({
            schemaVersion:"youtube-synthetic-disclosure-verification.v1",decisionHash:disclosure.contentHash,
            productionReviewDecisionId:disclosure.productionReviewDecisionId,ruleVersion:disclosure.ruleVersion,
            videoId:input.videoId,channelId:input.channelId,privacyStatus:input.privacyStatus,containsSyntheticMedia:disclosure.containsSyntheticMedia,
            apiContainsSyntheticMedia:input.apiContainsSyntheticMedia,
            disclosureSource:studioAttestationId===null ? "YOUTUBE_DATA_API" : "YOUTUBE_STUDIO_OWNER_ATTESTATION",
            ...(studioAttestationId===null ? {} : {studioAttestationId}),
          })]);
      }
      await this.client.query("COMMIT");
    } catch {
      await this.client.query("ROLLBACK");
      throw conflict();
    }
  }
}
export class PostgresPublicationAttemptStore implements PublicationAttemptStore {
  public constructor(private readonly pool: Pool) {}
  public async attestStudioDisclosure(input: YoutubeStudioDisclosureAttestation): Promise<{ receiptId: string; attestedAt: string }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await lockGoogleData(client,input.platformConnectionId);
      const target = await client.query<{attempt_id:string;channel_id:string;metadata_approval_id:string}>(`
        SELECT a.id AS attempt_id,p.external_channel_id AS channel_id,p.metadata_approval_id
        FROM publications p
        JOIN publication_attempts a ON a.publication_id=p.id AND a.transport_scope_verified
        JOIN platform_connections c ON c.id=p.platform_connection_id AND c.workspace_id=p.workspace_id
          AND c.channel_profile_id=p.channel_profile_id AND c.external_channel_id=p.external_channel_id
          AND c.platform='YOUTUBE' AND c.status='ACTIVE' AND c.google_data_erased_at IS NULL
        JOIN youtube_resumable_upload_sessions transport ON transport.id=a.resumable_session_ref
          AND transport.step_run_id=a.step_run_id AND transport.status='COMPLETED'
          AND transport.workspace_id=p.workspace_id AND transport.production_run_id=p.production_run_id
          AND transport.platform_connection_id=p.platform_connection_id AND transport.artifact_id=p.artifact_id
          AND transport.external_video_id=a.external_video_id AND transport.total_bytes=transport.next_byte_offset
        JOIN workspace_memberships owner ON owner.workspace_id=p.workspace_id AND owner.user_id=$6 AND owner.role='OWNER'
        JOIN users actor ON actor.id=owner.user_id AND actor.status='ACTIVE'
        WHERE p.workspace_id=$1 AND p.channel_profile_id=$2 AND p.production_run_id=$3 AND c.id=$4
          AND p.privacy_status='PRIVATE' AND p.upload_contract_version=2 AND p.metadata_approval_id IS NOT NULL
          AND p.google_data_erased_at IS NULL AND a.external_video_id=$5 AND a.status IN ('UPLOADED','UNKNOWN','CONFIRMED')
          AND NOT youtube_data_erasure_due(p.workspace_id,p.channel_profile_id,p.platform_connection_id)
        FOR UPDATE OF a FOR SHARE OF owner,actor`,
        [input.workspaceId,input.channelProfileId,input.productionRunId,input.platformConnectionId,input.videoId,input.actorId]);
      const row=target.rows[0];
      if (target.rowCount!==1 || !row) throw conflict();
      const bindings=[input.workspaceId,row.attempt_id,input.videoId,row.channel_id,row.metadata_approval_id,input.containsSyntheticMedia,input.actorId,input.correlationId];
      const receipt=await client.query<{id:string;created_at:Date}>(`
        WITH existing AS (
          SELECT id,created_at FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2
            AND actor_type='USER' AND actor_id=$7 AND resource_type='PUBLICATION_ATTEMPT'
            AND action='YOUTUBE_STUDIO_DISCLOSURE_ATTESTED' AND after_summary=${studioSummarySql()}
          ORDER BY created_at DESC,id DESC LIMIT 1
        ), added AS (
          INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
          SELECT gen_random_uuid(),$1,'USER',$7,'YOUTUBE_STUDIO_DISCLOSURE_ATTESTED','PUBLICATION_ATTEMPT',$2,$8,${studioSummarySql()}
          WHERE NOT EXISTS(SELECT 1 FROM existing) RETURNING id,created_at
        )
        SELECT * FROM existing UNION ALL SELECT * FROM added`,bindings);
      const proof=receipt.rows[0];
      if(receipt.rowCount!==1||!proof)throw conflict();
      await client.query("COMMIT");
      return {receiptId:proof.id,attestedAt:proof.created_at.toISOString()};
    } catch(error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  public async withExclusive<T>(
    authority: YoutubePublicationAuthority,
    operation: (repository: PublicationAttemptRepository, ownershipSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    const controller = new AbortController();
    const lost = () => controller.abort();
    client.on("error",lost);
    const key = JSON.stringify(["youtube-publication.v1",authority.workspaceId,authority.channelProfileId,authority.storyId]);
    let locked = false;
    let destroyed = false;
    try {
      const result = await client.query<{acquired:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired",[key]);
      locked = result.rows[0]?.acquired === true;
      if (!locked) throw new StepExecutionError({ code:"YOUTUBE_PUBLICATION_BUSY",classification:"TRANSIENT",message:"Publication is already executing." });
      return await operation(new LockedAttempts(client,authority.platformConnectionId),controller.signal);
    } finally {
      if (locked) {
        try { await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[key]); }
        catch { destroyed = true; }
      }
      client.removeListener("error",lost);
      client.release(destroyed || controller.signal.aborted);
    }
  }
}
