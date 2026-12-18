import { randomUUID } from "node:crypto";
import {
  isYoutubeGrant,s11UploadAuthorizationHashV2,S11_UPLOAD_WORKFLOW_AUTHORITY_V2,rehydrateYoutubeMetadataApprovalV1,
  type S11UploadAuthorizationV2,type S11UploadTargetV2,type YoutubeApprovedUploadV2,
  YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,
  rehydratePreThumbnailQualityEvidenceV1,
  type ActiveYoutubeAccessTokenEnvelope,
  type YoutubeAccessTokenEnvelopeReader,
  type YoutubePrivateUploadAuthority,
  type YoutubePrivateUploadAuthorityReader,
} from "@mediapilot/application";
import { assertQualityControlReportMatchesProductionRunV1,assertSyntheticDisclosureDecisionV1 } from "@mediapilot/domain";
import type { Pool, QueryResultRow } from "pg";

const YOUTUBE_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
const YOUTUBE_METADATA_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;

interface UploadAuthorityRow extends QueryResultRow {
  workspace_id: string;
  production_run_id: string;
  story_id: string;
  story_title: string;
  channel_profile_id: string;
  strategy_version_id: string;
  template_version_id: string;
  artifact_id: string;
  object_key: string;
  artifact_sha256: string;
  total_bytes: string | number;
  final_media_identity: string | null;
  evidence_snapshot: unknown;
  quality_control_report: unknown;
  decision_snapshot: import("@mediapilot/application").ProductionReviewDecisionV1;
  review_decision_id:string;reviewer_id:string;workflow_run_id:string;
}

interface AccessTokenRow extends QueryResultRow {
  id: string;
  access_token_ciphertext: Buffer;
  access_token_key_version: string;
  access_token_iv: Buffer;
  access_token_auth_tag: Buffer;
  scopes: unknown;
  token_expires_at: Date | null;
}

function exactScopes(value:unknown,requireMetadataScope:boolean):boolean {
  return isYoutubeGrant(value) && value.includes(YOUTUBE_UPLOAD_SCOPE)
    && (!requireMetadataScope || value.includes(YOUTUBE_METADATA_SCOPE));
}

type Queryable = Pick<Pool, "query">;
/** Existing immutable editorial approval, rebound to the exact approved script and FinalMedia. */
export async function readS11ApprovedUploadMetadata(database: Queryable, input: S11UploadTargetV2 & Readonly<{authorizedAt?:string;occurredAt?:Date}>): Promise<YoutubeApprovedUploadV2 | null> {
  if(input.operationConsent!=="UPLOAD_EXACT_APPROVED_VIDEO" || !["private","unlisted","public"].includes(input.privacyStatus)
    || input.nonPrivateAuthorization!==(input.privacyStatus!=="private")) return null;
  const admittedAt=input.authorizedAt===undefined?input.occurredAt:new Date(input.authorizedAt);
  if(admittedAt===undefined||!Number.isFinite(admittedAt.getTime()))return null;
  const result=await database.query<{approval_snapshot:unknown;duration_ms:string|number}>(`SELECT approval.approval_snapshot,artifact.duration_ms
    FROM youtube_metadata_approvals approval
    JOIN production_runs p ON p.id=approval.production_run_id AND p.workspace_id=approval.workspace_id
      AND p.story_id=approval.story_id AND p.channel_profile_id=$5 AND p.status='COMPLETED'
    JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.id=$6 AND w.production_run_id=p.id
      AND w.workspace_id=p.workspace_id AND w.workflow_definition_id=$7
    JOIN step_runs upload ON upload.id=$8 AND upload.workflow_run_id=w.id AND upload.step_key='platform.upload'
    JOIN step_runs review ON review.workflow_run_id=w.id AND review.step_key='review.script' AND review.status='SUCCEEDED'
    JOIN script_versions script ON script.id=approval.script_version_id AND script.story_id=p.story_id AND script.status='APPROVED'
      AND script.output_hash=approval.script_output_hash AND review.output_ref->>'scriptVersionId'=script.id::text
      AND review.output_ref->>'outputHash'=script.output_hash
    JOIN artifacts artifact ON artifact.id=$9 AND artifact.production_run_id=p.id AND artifact.workspace_id=p.workspace_id
      AND artifact.sha256=$10 AND artifact.status='READY' AND artifact.artifact_type='VIDEO_MASTER'
      AND artifact.metadata->>'storageArtifactId'='final-media-video-v1'
      AND artifact.metadata->>'scriptVersionId'=approval.script_version_id::text
    WHERE approval.id=$1 AND approval.content_hash=$2 AND approval.workspace_id=$3 AND approval.production_run_id=$4
      AND approval.approved_at<=$11`,
    [input.metadataApprovalId,input.metadataApprovalHash,input.workspaceId,input.productionRunId,input.channelProfileId,
      input.workflowRunId,S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId,input.stepRunId,input.artifactId,input.artifactSha256,admittedAt]);
  if(result.rowCount!==1||!result.rows[0])return null;
  try {
    const approval=rehydrateYoutubeMetadataApprovalV1(result.rows[0].approval_snapshot,Number(result.rows[0].duration_ms)/1000);
    if(approval.id!==input.metadataApprovalId||approval.contentHash!==input.metadataApprovalHash
      ||approval.workspaceId!==input.workspaceId||approval.productionRunId!==input.productionRunId||approval.storyId!==input.storyId||Date.parse(approval.approvedAt)>admittedAt.getTime())return null;
    return Object.freeze({schemaVersion:"youtube-approved-upload.v2",approvalId:approval.id,contentHash:approval.contentHash,
      title:approval.metadata.title,description:approval.metadata.description,privacyStatus:input.privacyStatus});
  } catch {return null;}
}

export class PostgresYoutubePrivateUploadAuthorityReader
implements YoutubePrivateUploadAuthorityReader {
  public constructor(private readonly pool: Pick<Pool, "query">,private readonly now:()=>Date=()=>new Date()) {}

  public async findForUpload(input: Readonly<{
    workspaceId: string;
    productionRunId: string;
    platformConnectionId: string;
    stepRunId?: string;
  }>): Promise<YoutubePrivateUploadAuthority | null> {
    const result = await this.pool.query<UploadAuthorityRow>(
      `SELECT
         production.workspace_id,
         production.id AS production_run_id,
         production.story_id,
         story.title AS story_title,
         production.channel_profile_id,
         production.strategy_version_id,
         production.template_version_id,
         artifact.id AS artifact_id,
         artifact.object_key,
         artifact.sha256 AS artifact_sha256,
         artifact.size_bytes AS total_bytes,
         artifact.metadata ->> 'finalMediaIdentity' AS final_media_identity,
         evidence.evidence_snapshot,
         decision.quality_control_report,decision.decision_snapshot,decision.id AS review_decision_id,decision.reviewer_id,production.workflow_run_id
       FROM production_runs AS production
       JOIN stories AS story
         ON story.id = production.story_id
        AND story.workspace_id = production.workspace_id
        AND story.status = 'APPROVED'
       JOIN artifacts AS artifact
         ON artifact.workspace_id = production.workspace_id
        AND artifact.production_run_id = production.id
        AND artifact.artifact_type = 'VIDEO_MASTER'
        AND artifact.status = 'READY'
        AND artifact.metadata ->> 'storageArtifactId' = 'final-media-video-v1'
       JOIN pre_thumbnail_quality_evidence AS evidence
         ON evidence.workspace_id = production.workspace_id
        AND evidence.production_run_id = production.id
        AND evidence.final_media_object_key = artifact.object_key
        AND evidence.final_media_sha256 = artifact.sha256
        AND evidence.final_media_bytes = artifact.size_bytes
        AND evidence.final_media_identity = artifact.metadata ->> 'finalMediaIdentity'
       JOIN production_review_decisions AS decision
         ON decision.workspace_id = production.workspace_id
        AND decision.production_run_id = production.id
        AND decision.decision = 'APPROVE'
        AND decision.quality_control_report IS NOT NULL
       JOIN users AS reviewer ON reviewer.id=decision.reviewer_id AND reviewer.status='ACTIVE'
       JOIN workspace_memberships AS reviewer_membership ON reviewer_membership.user_id=reviewer.id
        AND reviewer_membership.workspace_id=production.workspace_id AND reviewer_membership.role IN ('OWNER','EDITOR','REVIEWER')
       JOIN platform_connections AS connection
         ON connection.id = $3
        AND connection.workspace_id = production.workspace_id
        AND connection.channel_profile_id = production.channel_profile_id
        AND connection.platform = 'YOUTUBE'
        AND connection.status = 'ACTIVE'
       WHERE production.workspace_id = $1
         AND production.id = $2
         AND production.status = 'COMPLETED'
         AND NOT EXISTS (
           SELECT 1
           FROM production_start_authorizations AS start_authorization
           WHERE start_authorization.kickoff_receipt_id = production.kickoff_receipt_id
             AND (start_authorization.evidence -> 'command') ? 'voiceQualification'
         )`,
      [input.workspaceId, input.productionRunId, input.platformConnectionId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("YouTube private upload authority is ambiguous.");
    }
    const row = result.rows[0];
    const bytes = Number(row.total_bytes);
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      row.story_title.trim() !== row.story_title ||
      Array.from(row.story_title).length < 1 ||
      Array.from(row.story_title).length > 100 ||
      row.final_media_identity === null
    ) {
      throw new Error("YouTube private upload authority is invalid.");
    }

    const evidence = rehydratePreThumbnailQualityEvidenceV1(row.evidence_snapshot);
    const binding = evidence.qualityControlInput.productionRun;
    if (
      evidence.workspaceId !== row.workspace_id ||
      evidence.productionRunId !== row.production_run_id ||
      evidence.finalMediaIdentity !== row.final_media_identity ||
      evidence.finalMediaObjectKey !== row.object_key ||
      evidence.finalMediaSha256 !== row.artifact_sha256 ||
      evidence.finalMediaBytes !== bytes ||
      binding.productionRunId !== row.production_run_id ||
      binding.workspaceId !== row.workspace_id ||
      binding.storyId !== row.story_id ||
      binding.channelProfileId !== row.channel_profile_id ||
      binding.strategyVersionId !== row.strategy_version_id ||
      binding.templateVersionId !== row.template_version_id
    ) {
      throw new Error("YouTube private upload QC authority diverges from FinalMedia.");
    }
    const report = assertQualityControlReportMatchesProductionRunV1(
      row.quality_control_report,
      binding,
    );
    if (report.verdict === "FAIL") return null;

    let disclosure;
    try {
      const d=row.decision_snapshot;
      if(d.schemaVersion!=="production-review-decision.v1"||d.decision!=="APPROVE"
        ||d.workspaceId!==row.workspace_id||d.productionRunId!==row.production_run_id
        ||d.storyId!==row.story_id||d.workflowRunId!==row.workflow_run_id
        ||d.decisionId!==row.review_decision_id||d.reviewerId!==row.reviewer_id
        ||d.finalMediaIdentity!==row.final_media_identity
        ||d.preThumbnailQualityEvidenceId!==evidence.evidenceId
        ||d.preThumbnailQualityEvidenceHash!==evidence.evidenceHash
        ||d.qualityControlInputHash!==evidence.qualityControlInputHash) return null;
      disclosure=assertSyntheticDisclosureDecisionV1(d.syntheticDisclosure,{
        workspaceId:row.workspace_id,channelProfileId:row.channel_profile_id,productionRunId:row.production_run_id,
        finalMediaIdentity:row.final_media_identity,finalMediaSha256:row.artifact_sha256,
        productionReviewDecisionId:row.review_decision_id,decidedBy:row.reviewer_id,
      },this.now());
    } catch {return null;}
    let uploadMetadata:YoutubeApprovedUploadV2|undefined;
    if(input.stepRunId!==undefined) {
      const admitted=await this.pool.query<{workflow_definition_id:string;authorization:S11UploadAuthorizationV2}>(`SELECT w.workflow_definition_id,
          step.input_ref->'s11PrivateUploadAuthorization' AS authorization
        FROM step_runs step JOIN workflow_runs w ON w.id=step.workflow_run_id AND w.production_run_id=$2 AND w.workspace_id=$1
        JOIN platform_connections connection ON connection.id=$5 AND connection.workspace_id=w.workspace_id
          AND connection.platform='YOUTUBE' AND connection.status='ACTIVE'
        LEFT JOIN audit_logs audit ON audit.workspace_id=w.workspace_id AND audit.resource_type='STEP_RUN'
          AND audit.resource_id=step.id::text AND audit.action='YOUTUBE_UPLOAD_V2_AUTHORIZED' AND audit.actor_type='USER'
          AND audit.actor_id=step.input_ref#>>'{s11PrivateUploadAuthorization,authorizedBy}'
          AND audit.after_summary=step.input_ref->'s11PrivateUploadAuthorization'
        LEFT JOIN job_attempts job ON job.step_run_id=step.id AND job.attempt_number=1
          AND job.job_id=step.input_ref#>>'{s11PrivateUploadAuthorization,jobId}' AND job.recovery_policy='RECONCILE_BEFORE_REPLAY'
        WHERE step.id=$3 AND step.step_key='platform.upload' AND step.google_data_erased_at IS NULL
          AND (w.workflow_definition_id<>$4 OR (audit.id IS NOT NULL AND job.id IS NOT NULL
            AND step.input_ref#>>'{s11PrivateUploadAuthorization,externalChannelId}'=connection.external_channel_id))`,
        [input.workspaceId,input.productionRunId,input.stepRunId,S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId,input.platformConnectionId]);
      if(admitted.rowCount!==1||!admitted.rows[0])return null;
      if(admitted.rows[0].workflow_definition_id===S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId) {
        const a=admitted.rows[0].authorization;
        if(!a||a.schemaVersion!=='s11-upload-authorization.v2'||Object.keys(a).length!==21
          ||typeof a.authorizedAt!=='string'||!Number.isFinite(Date.parse(a.authorizedAt))
          ||new Date(a.authorizedAt).toISOString()!==a.authorizedAt
          ||a.workspaceId!==row.workspace_id||a.productionRunId!==row.production_run_id||a.channelProfileId!==row.channel_profile_id
          ||a.storyId!==row.story_id||a.workflowRunId!==row.workflow_run_id||a.stepRunId!==input.stepRunId
          ||a.platformConnectionId!==input.platformConnectionId||a.artifactId!==row.artifact_id||a.artifactSha256!==row.artifact_sha256)return null;
        const {authorizationHash,...payload}=a;
        if(s11UploadAuthorizationHashV2(payload)!==authorizationHash)return null;
        const approvedMetadata=await readS11ApprovedUploadMetadata(this.pool,a);
        if(approvedMetadata===null)return null;
        uploadMetadata=approvedMetadata;
      }
    }
    return Object.freeze({
      ...(uploadMetadata===undefined?{}:{uploadMetadata}),
      channelProfileId:row.channel_profile_id,syntheticDisclosure:disclosure,productionReviewDecisionId:row.review_decision_id,finalMediaIdentity:row.final_media_identity,
      workspaceId: row.workspace_id,
      productionRunId: row.production_run_id,
      artifactId: row.artifact_id,
      platformConnectionId: input.platformConnectionId,
      storyTitle: row.story_title,
      objectKey: row.object_key,
      artifactSha256: row.artifact_sha256,
      totalBytes: bytes,
    });
  }
}

export class PostgresYoutubeAccessTokenEnvelopeReader
implements YoutubeAccessTokenEnvelopeReader {
  public constructor(private readonly pool: Pick<Pool, "query">, private readonly requireMetadataScope = false, private readonly requiredReadScopes?: readonly string[]) {}

  public async findActive(input: Readonly<{
    workspaceId: string;
    platformConnectionId: string;
    occurredAt: Date;
    expectedExternalChannelId?: string;
  }>): Promise<ActiveYoutubeAccessTokenEnvelope | null> {
    const result = await this.pool.query<AccessTokenRow>(
      `SELECT id, access_token_ciphertext, access_token_key_version,
         access_token_iv, access_token_auth_tag, scopes, token_expires_at
       FROM platform_connections
       WHERE id = $1
         AND workspace_id = $2
         AND platform = 'YOUTUBE'
         AND status = 'ACTIVE'
         AND ($3::text IS NULL OR external_channel_id = $3)`,
      [input.platformConnectionId, input.workspaceId, input.expectedExternalChannelId ?? null],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("YouTube access-token authority is ambiguous.");
    }
    const row = result.rows[0];
    const grantedScopes = row.scopes;
    if (row.token_expires_at !== null && row.token_expires_at.getTime()<=input.occurredAt.getTime()) {
      await this.fence({workspaceId:input.workspaceId,platformConnectionId:input.platformConnectionId,
        encryptedAccessToken:{schemaVersion:YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,keyVersion:row.access_token_key_version,
          ciphertext:row.access_token_ciphertext.toString("base64url"),iv:row.access_token_iv.toString("base64url"),
          authTag:row.access_token_auth_tag.toString("base64url")},occurredAt:input.occurredAt},"EXPIRED");
      return null;
    }
    if (
      !(this.requiredReadScopes === undefined ? exactScopes(row.scopes, this.requireMetadataScope)
        : isYoutubeGrant(grantedScopes) && this.requiredReadScopes.every(scope => grantedScopes.includes(scope))) ||
      row.token_expires_at === null ||
      row.token_expires_at.getTime() <= input.occurredAt.getTime() ||
      !KEY_VERSION_PATTERN.test(row.access_token_key_version) ||
      row.access_token_ciphertext.length < 1 ||
      row.access_token_iv.length !== 12 ||
      row.access_token_auth_tag.length !== 16
    ) return null;

    return Object.freeze({
      platformConnectionId: row.id,
      encryptedAccessToken: Object.freeze({
        schemaVersion: YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,
        keyVersion: row.access_token_key_version,
        ciphertext: row.access_token_ciphertext.toString("base64url"),
        iv: row.access_token_iv.toString("base64url"),
        authTag: row.access_token_auth_tag.toString("base64url"),
      }),
      tokenExpiresAt: row.token_expires_at,
    });
  }
  public async markReauthRequired(input:Readonly<{
    workspaceId:string;platformConnectionId:string;
    encryptedAccessToken:ActiveYoutubeAccessTokenEnvelope["encryptedAccessToken"];occurredAt:Date;
  }>):Promise<void> { await this.fence(input,"REVOKED"); }

  private async fence(input:Readonly<{
    workspaceId:string;platformConnectionId:string;
    encryptedAccessToken:ActiveYoutubeAccessTokenEnvelope["encryptedAccessToken"];occurredAt:Date;
  }>,status:"EXPIRED"|"REVOKED"):Promise<void> {
    const e=input.encryptedAccessToken;
    try {
      await this.pool.query(`WITH changed AS (
        UPDATE platform_connections SET status=$8,updated_at=GREATEST(updated_at,$7)
        WHERE id=$1 AND workspace_id=$2 AND platform='YOUTUBE' AND status='ACTIVE'
          AND access_token_ciphertext=$3 AND access_token_iv=$4 AND access_token_auth_tag=$5 AND access_token_key_version=$6
          AND ($8::text<>'EXPIRED' OR token_expires_at<=$7)
        RETURNING id,workspace_id
      ) INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,before_summary,after_summary)
        SELECT $9,workspace_id,'SYSTEM','youtube-oauth','YOUTUBE_CONNECTION_REAUTH_REQUIRED','PLATFORM_CONNECTION',id::text,$9,
          '{"status":"ACTIVE"}'::jsonb,jsonb_build_object('status',$8::text,'oauthState','NEEDS_REAUTH') FROM changed`,
        [input.platformConnectionId,input.workspaceId,Buffer.from(e.ciphertext,"base64url"),Buffer.from(e.iv,"base64url"),
          Buffer.from(e.authTag,"base64url"),e.keyVersion,input.occurredAt,status,randomUUID()]);
    } catch { throw new Error("YouTube credential state could not be persisted."); }
  }

}
