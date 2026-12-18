import { randomUUID } from "node:crypto";
import {
  canonicalizeJsonValue, rehydratePreThumbnailQualityEvidenceV1, rehydrateThumbnailCandidateSetV1,
  rehydrateYoutubeMetadataApprovalV1, validateYoutubeMetadataV1, youtubeMetadataApprovalHashV1,
  StepExecutionError,
  type ProductionReviewDecisionV1, type YoutubeMetadataApprovalRepository, type YoutubeMetadataApprovalV1,
  type YoutubeVideoDetailsAuthority, type YoutubeVideoDetailsAuthorityReader, type YoutubeVideoDetailsCheckpoint,
  type YoutubeVideoDetailsCommand, type YoutubeVideoDetailsRepository, type YoutubeVideoDetailsStore,
} from "@mediapilot/application";
import {
  assertQualityControlReportMatchesProductionRunV1, assertRightsDecisionAllowsUse,
  normalizeRightsUseContextV1, rehydrateFfprobeQualityReportV1, rehydrateRightsDecisionV1,
  rehydrateThumbnailSelectionV1,
} from "@mediapilot/domain";
import type { Pool, QueryResultRow } from "pg";
import { PostgresProductionApprovedScriptAuthorityReader } from "../media-production/postgres-production-script-authority.reader.js";
import { PostgresPublicationAttemptStore } from "./postgres-publication-attempt.repository.js";
import { PostgresYoutubePrivateUploadAuthorityReader } from "./postgres-youtube-private-upload-authority.reader.js";

type Database = Pick<Pool, "query">;
const same = (left: unknown, right: unknown): boolean => canonicalizeJsonValue(left) === canonicalizeJsonValue(right);
function failure(code: string): StepExecutionError {
  return new StepExecutionError({ code, classification: "PERMANENT", message: "YouTube video details durable authority is unavailable or conflicts." });
}
const conflict = (): StepExecutionError => failure("YOUTUBE_VIDEO_DETAILS_IDENTITY_CONFLICT");

interface FrozenRow extends QueryResultRow {
  workspace_id: string; production_run_id: string; story_id: string; channel_profile_id: string;
  workflow_run_id: string; correlation_id: string; strategy_version_id: string; template_version_id: string;
  artifact_id: string; object_key: string; sha256: string; size_bytes: string | number;
  duration_ms: string | number; final_media_identity: string; evidence_snapshot: unknown;
  decision_snapshot: ProductionReviewDecisionV1; quality_control_report: unknown;
}

/** Exact review.script reference, physical FinalMedia QC, and completed human production approval. */
async function frozenProduction(db: Database, workspaceId: string, productionRunId: string, lock = false) {
  const result = await db.query<FrozenRow>(`SELECT p.workspace_id,p.id AS production_run_id,p.story_id,p.channel_profile_id,
      w.id AS workflow_run_id,w.correlation_id,p.strategy_version_id,p.template_version_id,
      artifact.id AS artifact_id,artifact.object_key,artifact.sha256,artifact.size_bytes,artifact.duration_ms,
      artifact.metadata->>'finalMediaIdentity' AS final_media_identity,
      evidence.evidence_snapshot,decision.decision_snapshot,decision.quality_control_report
    FROM production_runs p
    JOIN channel_profiles channel ON channel.id=p.channel_profile_id AND channel.workspace_id=p.workspace_id
      AND channel.status NOT IN ('BLOCKED','ARCHIVED')
    JOIN stories story ON story.id=p.story_id AND story.workspace_id=p.workspace_id AND story.status='APPROVED'
    JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.production_run_id=p.id AND w.workspace_id=p.workspace_id
    JOIN artifacts artifact ON artifact.production_run_id=p.id AND artifact.workspace_id=p.workspace_id
      AND artifact.artifact_type='VIDEO_MASTER' AND artifact.status='READY'
      AND artifact.metadata->>'storageArtifactId'='final-media-video-v1'
    JOIN pre_thumbnail_quality_evidence evidence ON evidence.production_run_id=p.id AND evidence.workspace_id=p.workspace_id
      AND evidence.workflow_run_id=w.id AND evidence.final_media_object_key=artifact.object_key
      AND evidence.final_media_sha256=artifact.sha256 AND evidence.final_media_bytes=artifact.size_bytes
      AND evidence.final_media_identity=artifact.metadata->>'finalMediaIdentity'
    JOIN production_review_decisions decision ON decision.production_run_id=p.id AND decision.workspace_id=p.workspace_id
      AND decision.workflow_run_id=w.id AND decision.decision='APPROVE' AND decision.quality_control_report IS NOT NULL
    WHERE p.workspace_id=$1 AND p.id=$2 AND p.status='COMPLETED'
    ${lock ? "FOR SHARE OF p,w,story,artifact,channel" : ""}`, [workspaceId, productionRunId]);
  if (result.rowCount === 0) return null;
  const row = result.rows[0];
  if (result.rowCount !== 1 || row === undefined) throw conflict();
  const quality = rehydratePreThumbnailQualityEvidenceV1(row.evidence_snapshot);
  const binding = quality.qualityControlInput.productionRun;
  if (quality.workspaceId !== workspaceId || quality.productionRunId !== productionRunId
    || quality.workflowRunId !== row.workflow_run_id || quality.finalMediaIdentity !== row.final_media_identity
    || quality.finalMediaObjectKey !== row.object_key || quality.finalMediaSha256 !== row.sha256
    || quality.finalMediaBytes !== Number(row.size_bytes) || binding.storyId !== row.story_id
    || binding.workspaceId !== workspaceId || binding.productionRunId !== productionRunId
    || binding.channelProfileId !== row.channel_profile_id || binding.strategyVersionId !== row.strategy_version_id
    || binding.templateVersionId !== row.template_version_id) throw conflict();
  const qc = assertQualityControlReportMatchesProductionRunV1(row.quality_control_report, binding);
  const physical = rehydrateFfprobeQualityReportV1(quality.qualityReport);
  if (qc.verdict === "FAIL" || physical.verdict !== "PASS" || physical.workspaceId !== workspaceId
    || physical.mediaSha256 !== row.sha256 || physical.mediaBytes !== Number(row.size_bytes)
    || physical.observations.durationMs <= 0 || physical.policy.duration === null
    || physical.policy.duration.expectedMs !== Number(row.duration_ms)) throw conflict();
  const decision = row.decision_snapshot;
  if (decision.schemaVersion !== "production-review-decision.v1" || decision.decision !== "APPROVE"
    || decision.workspaceId !== workspaceId || decision.productionRunId !== productionRunId
    || decision.storyId !== row.story_id || decision.workflowRunId !== row.workflow_run_id
    || decision.correlationId !== row.correlation_id || decision.finalMediaIdentity !== quality.finalMediaIdentity
    || decision.preThumbnailQualityEvidenceId !== quality.evidenceId
    || decision.preThumbnailQualityEvidenceHash !== quality.evidenceHash
    || decision.qualityControlInputHash !== quality.qualityControlInputHash
    || !same(qc.gates.thumbnail.selection, decision.thumbnailSelection)) throw conflict();
  const script = await new PostgresProductionApprovedScriptAuthorityReader(db).findForWorkflow({
    workflowRunId: row.workflow_run_id, storyId: row.story_id, correlationId: row.correlation_id,
  });
  if (script === null || script.storyId !== row.story_id) throw conflict();
  return { row, quality, decision, script, durationSeconds: physical.observations.durationMs / 1_000 };
}

export class PostgresYoutubeMetadataApprovalRepository implements YoutubeMetadataApprovalRepository {
  public constructor(private readonly pool: Pool) {}
  public async approve(input: Parameters<YoutubeMetadataApprovalRepository["approve"]>[0]): Promise<YoutubeMetadataApprovalV1> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const member = await client.query<{ role: string }>(`SELECT member.role FROM workspace_memberships member
        JOIN users actor ON actor.id=member.user_id AND actor.status='ACTIVE'
        JOIN workspaces workspace ON workspace.id=member.workspace_id AND workspace.status='ACTIVE'
        WHERE member.workspace_id=$1 AND member.user_id=$2 AND member.role IN ('OWNER','EDITOR','REVIEWER') FOR SHARE`,
        [input.workspaceId, input.actorId]);
      if (member.rowCount !== 1) throw failure("YOUTUBE_METADATA_APPROVAL_FORBIDDEN");
      let frozen: Awaited<ReturnType<typeof frozenProduction>>;
      try { frozen = await frozenProduction(client, input.workspaceId, input.productionRunId, true); }
      catch { throw failure("YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID"); }
      if (frozen === null || frozen.script.id !== input.scriptVersionId || !Number.isFinite(input.occurredAt.getTime())) {
        throw failure("YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID");
      }
      let metadata;
      try { metadata = validateYoutubeMetadataV1(input.metadata, frozen.durationSeconds); }
      catch { throw failure("YOUTUBE_METADATA_APPROVAL_INVALID"); }
      const candidate = {
        schemaVersion: "youtube-metadata-approval.v1" as const, id: randomUUID(), workspaceId: input.workspaceId,
        productionRunId: input.productionRunId, storyId: frozen.row.story_id, scriptVersionId: frozen.script.id,
        scriptOutputHash: frozen.script.outputHash, approvedBy: input.actorId,
        approvedAt: input.occurredAt.toISOString(), metadata,
      };
      const approval = { ...candidate, contentHash: youtubeMetadataApprovalHashV1(candidate) };
      await client.query(`INSERT INTO youtube_metadata_approvals
        (id,workspace_id,production_run_id,story_id,script_version_id,script_output_hash,approved_by,approved_at,content_hash,approval_snapshot)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) ON CONFLICT (production_run_id) DO NOTHING`,
        [approval.id, approval.workspaceId, approval.productionRunId, approval.storyId, approval.scriptVersionId,
          approval.scriptOutputHash, approval.approvedBy, approval.approvedAt, approval.contentHash, JSON.stringify(approval)]);
      const result = await client.query<{ approval_snapshot: unknown }>(`SELECT approval_snapshot FROM youtube_metadata_approvals
        WHERE workspace_id=$1 AND production_run_id=$2 FOR SHARE`, [input.workspaceId, input.productionRunId]);
      const saved = result.rows[0];
      if (result.rowCount !== 1 || saved === undefined) throw failure("YOUTUBE_METADATA_APPROVAL_CONFLICT");
      const winner = rehydrateYoutubeMetadataApprovalV1(saved.approval_snapshot, frozen.durationSeconds);
      if (winner.workspaceId !== approval.workspaceId || winner.productionRunId !== approval.productionRunId
        || winner.storyId !== approval.storyId || winner.scriptVersionId !== approval.scriptVersionId
        || winner.scriptOutputHash !== approval.scriptOutputHash || winner.approvedBy !== approval.approvedBy
        || !same(winner.metadata, approval.metadata)) throw failure("YOUTUBE_METADATA_APPROVAL_CONFLICT");
      await client.query("COMMIT");
      return winner;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
}

export class PostgresYoutubeVideoDetailsAuthorityReader implements YoutubeVideoDetailsAuthorityReader {
  public constructor(private readonly pool: Pool) {}
  public async findForDetails(input: YoutubeVideoDetailsCommand): Promise<YoutubeVideoDetailsAuthority | null> {
    input.signal.throwIfAborted();
    const confirmed = await this.pool.query<{
      publication_id: string; upload_attempt_id: string; external_video_id: string; external_channel_id: string;
      artifact_id: string; story_id: string; channel_profile_id: string;
    }>(`SELECT publication.id AS publication_id,attempt.id AS upload_attempt_id,publication.external_video_id,
        publication.external_channel_id,publication.artifact_id,publication.story_id,publication.channel_profile_id
      FROM publications publication
      JOIN publication_attempts attempt ON attempt.publication_id=publication.id AND attempt.status = 'CONFIRMED'
        AND attempt.external_video_id=publication.external_video_id AND attempt.confirmed_channel_id=publication.external_channel_id
        AND attempt.confirmed_privacy_status = 'private'
      JOIN platform_connections connection ON connection.id=publication.platform_connection_id
        AND connection.workspace_id=publication.workspace_id AND connection.channel_profile_id=publication.channel_profile_id
        AND connection.platform='YOUTUBE' AND connection.status='ACTIVE' AND connection.external_channel_id=publication.external_channel_id
      WHERE publication.workspace_id=$1 AND publication.production_run_id=$2 AND publication.platform_connection_id=$3`,
      [input.workspaceId, input.productionRunId, input.platformConnectionId]);
    if (confirmed.rowCount === 0) return null;
    const pub = confirmed.rows[0];
    if (confirmed.rowCount !== 1 || pub === undefined || !/^[A-Za-z0-9_-]{11}$/u.test(pub.external_video_id)
      || !/^UC[A-Za-z0-9_-]{22}$/u.test(pub.external_channel_id)) throw conflict();
    const base = await new PostgresYoutubePrivateUploadAuthorityReader(this.pool).findForUpload(input);
    if (base === null || base.artifactId !== pub.artifact_id) return null;
    const frozen = await frozenProduction(this.pool, input.workspaceId, input.productionRunId);
    if (frozen === null || frozen.row.artifact_id !== base.artifactId || frozen.row.story_id !== pub.story_id
      || frozen.row.channel_profile_id !== pub.channel_profile_id) return null;
    const approvals = await this.pool.query<{ approval_snapshot: unknown }>(`SELECT approval_snapshot FROM youtube_metadata_approvals
      WHERE workspace_id=$1 AND production_run_id=$2`, [input.workspaceId, input.productionRunId]);
    if (approvals.rowCount === 0) return null;
    if (approvals.rowCount !== 1 || approvals.rows[0] === undefined) throw conflict();
    const approval = rehydrateYoutubeMetadataApprovalV1(approvals.rows[0].approval_snapshot, frozen.durationSeconds);
    if (approval.workspaceId !== input.workspaceId || approval.productionRunId !== input.productionRunId
      || approval.storyId !== pub.story_id || approval.scriptVersionId !== frozen.script.id
      || approval.scriptOutputHash !== frozen.script.outputHash) throw conflict();
    const candidateRows = await this.pool.query<{ candidate_snapshot: unknown }>(`SELECT candidate_snapshot FROM thumbnail_candidate_sets
      WHERE workspace_id=$1 AND production_run_id=$2 AND workflow_run_id=$3`,
      [input.workspaceId, input.productionRunId, frozen.row.workflow_run_id]);
    if (candidateRows.rowCount !== 1 || candidateRows.rows[0] === undefined) return null;
    const candidates = rehydrateThumbnailCandidateSetV1(candidateRows.rows[0].candidate_snapshot);
    const selection = rehydrateThumbnailSelectionV1(frozen.decision.thumbnailSelection);
    if (candidates.workspaceId !== input.workspaceId || candidates.productionRunId !== input.productionRunId
      || candidates.workflowRunId !== frozen.row.workflow_run_id || candidates.storyId !== pub.story_id
      || candidates.channelProfileId !== pub.channel_profile_id || selection.workspaceId !== input.workspaceId
      || selection.channelProfileId !== pub.channel_profile_id || !same(frozen.decision.thumbnailCandidateSet, candidates)
      || !same(selection.candidates, candidates.variants.map(({ variant }) => ({
        variantId: variant.variantId, variantIdentity: variant.variantIdentity, svgSha256: variant.svgSha256,
        svgBytes: variant.svgBytes, contentHash: variant.contentHash, provenance: variant.provenance,
      })))) throw conflict();
    const selected = candidates.variants.find(({ variant }) => variant.variantId === selection.selectedVariantId);
    if (selected === undefined || selected.variant.variantIdentity !== selection.selectedVariantIdentity
      || selected.sha256 !== selection.selectedSvgSha256 || selected.variant.svgSha256 !== selected.sha256) throw conflict();
    const provenance = selected.variant.provenance;
    if ("mode" in provenance) return null;
    const useContext = normalizeRightsUseContextV1(provenance.useContext);
    const decisions = await this.pool.query<{ decision_snapshot: unknown; decision_hash: string; use_context_snapshot: unknown }>(
      `SELECT decision_snapshot,decision_hash,use_context_snapshot FROM asset_catalog_rights_decisions
       WHERE workspace_id=$1 AND channel_profile_id=$2 AND asset_version_id=$3 AND use_purpose='PUBLICATION'
         AND use_context_snapshot=$4::jsonb`,
      [input.workspaceId, pub.channel_profile_id, provenance.assetVersionId, JSON.stringify(useContext)]);
    if (decisions.rowCount !== 1 || decisions.rows[0] === undefined) return null;
    const publicationRights = rehydrateRightsDecisionV1(decisions.rows[0].decision_snapshot);
    if (publicationRights.decisionHash !== decisions.rows[0].decision_hash
      || !same(publicationRights.useContext, decisions.rows[0].use_context_snapshot)
      || publicationRights.assetId !== provenance.assetId || publicationRights.assetSha256 !== provenance.assetSha256) throw conflict();
    assertRightsDecisionAllowsUse({ decision: publicationRights, assetVersionId: provenance.assetVersionId,
      workspaceId: input.workspaceId, channelProfileId: pub.channel_profile_id,
      usePurpose: "PUBLICATION", useContext, at: new Date().toISOString() });
    input.signal.throwIfAborted();
    return Object.freeze({ ...base, storyId: pub.story_id, channelProfileId: pub.channel_profile_id,
      externalChannelId: pub.external_channel_id, publicationId: pub.publication_id, uploadAttemptId: pub.upload_attempt_id,
      videoId: pub.external_video_id, scriptVersionId: frozen.script.id, scriptOutputHash: frozen.script.outputHash,
      durationSeconds: frozen.durationSeconds, approval,
      thumbnail: { selection, variant: selected.variant, objectKey: selected.objectKey, publicationRights, useContext },
    });
  }
}

interface CheckpointRow extends QueryResultRow {
  phase: YoutubeVideoDetailsCheckpoint["phase"]; operation_key: string; upload_attempt_id: string;
  approval_id: string; png_sha256: string; renderer: string; selection_hash: string;
  publication_rights_id: string; publication_rights_hash: string;
}
class DetailsRepository implements YoutubeVideoDetailsRepository {
  public constructor(private readonly pool: Pool, private readonly authority: YoutubeVideoDetailsAuthority, private readonly signal: AbortSignal) {}
  public async reserve(input: Parameters<YoutubeVideoDetailsRepository["reserve"]>[0]): Promise<YoutubeVideoDetailsCheckpoint> {
    this.signal.throwIfAborted();
    const a = input.authority;
    if (!same(a, this.authority)) throw conflict();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      this.signal.throwIfAborted();
      const durable = await client.query(`SELECT publication.id FROM publications publication
        JOIN publication_attempts attempt ON attempt.id=$2 AND attempt.publication_id=publication.id
          AND attempt.status='CONFIRMED' AND attempt.external_video_id=$3
          AND attempt.confirmed_channel_id=$4 AND attempt.confirmed_privacy_status='private'
        JOIN youtube_metadata_approvals approval ON approval.id=$5 AND approval.workspace_id=publication.workspace_id
          AND approval.production_run_id=publication.production_run_id AND approval.approval_snapshot=$6::jsonb
        WHERE publication.id=$1 AND publication.external_video_id=$3 AND publication.external_channel_id=$4
          AND publication.workspace_id=$7 AND publication.production_run_id=$8 AND publication.artifact_id=$9
          AND publication.platform_connection_id=$10 AND publication.story_id=$11 AND publication.channel_profile_id=$12
        FOR SHARE OF publication,attempt,approval`,
        [a.publicationId, a.uploadAttemptId, a.videoId, a.externalChannelId, a.approval.id, JSON.stringify(a.approval),
          a.workspaceId, a.productionRunId, a.artifactId, a.platformConnectionId, a.storyId, a.channelProfileId]);
      if (durable.rowCount !== 1) throw conflict();
      await client.query(`INSERT INTO youtube_video_details_checkpoints
        (publication_id,upload_attempt_id,approval_id,operation_key,png_sha256,renderer,selection_hash,
          publication_rights_id,publication_rights_hash,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) ON CONFLICT (publication_id) DO NOTHING`,
        [a.publicationId, a.uploadAttemptId, a.approval.id, input.operationKey, input.pngSha256, input.renderer,
          a.thumbnail.selection.selectionHash, a.thumbnail.publicationRights.decisionId, a.thumbnail.publicationRights.decisionHash,
          input.occurredAt]);
      const result = await client.query<CheckpointRow>("SELECT * FROM youtube_video_details_checkpoints WHERE publication_id=$1 FOR UPDATE", [a.publicationId]);
      const row = result.rows[0];
      if (result.rowCount !== 1 || row === undefined || row.upload_attempt_id !== a.uploadAttemptId
        || row.approval_id !== a.approval.id || row.operation_key !== input.operationKey
        || row.png_sha256 !== input.pngSha256 || row.renderer !== input.renderer
        || row.selection_hash !== a.thumbnail.selection.selectionHash
        || row.publication_rights_id !== a.thumbnail.publicationRights.decisionId
        || row.publication_rights_hash !== a.thumbnail.publicationRights.decisionHash) throw conflict();
      this.signal.throwIfAborted();
      await client.query("COMMIT");
      return { phase: row.phase, operationKey: row.operation_key };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }
  public async transition(input: Parameters<YoutubeVideoDetailsRepository["transition"]>[0]): Promise<void> {
    this.signal.throwIfAborted();
    if (input.publicationId !== this.authority.publicationId) throw conflict();
    // The UPDATE and its audit trigger commit together; a lost result is reconciled by reserve.
    const result = await this.pool.query(`UPDATE youtube_video_details_checkpoints
      SET phase=$4,error_code=$5,updated_at=GREATEST(updated_at,$6),version=version+1
      WHERE publication_id=$1 AND operation_key=$2 AND phase=$3`,
      [input.publicationId, input.operationKey, input.from, input.to, input.errorCode, input.occurredAt]);
    if (result.rowCount !== 1) throw conflict();
    this.signal.throwIfAborted();
  }
}

/** Shares the upload's session advisory lock, while checkpoint transactions use their own connections. */
export class PostgresYoutubeVideoDetailsStore implements YoutubeVideoDetailsStore {
  public constructor(private readonly pool: Pool) {}
  public async withExclusive<T>(authority: YoutubeVideoDetailsAuthority,
    operation: (repository: YoutubeVideoDetailsRepository, signal: AbortSignal) => Promise<T>): Promise<T> {
    return new PostgresPublicationAttemptStore(this.pool).withExclusive(authority, async (_uploadRepository, signal) =>
      operation(new DetailsRepository(this.pool, authority, signal), signal));
  }
}
