import {
  RenderVideoArtifactReconciliationError,
  type ReadyRenderVideoArtifact,
  type RenderVideoArtifactIdentity,
  type RenderVideoArtifactRepository,
} from "@mediapilot/application";
import type { Pool, QueryResultRow } from "pg";

interface ArtifactRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  production_run_id: string;
  object_key: string;
  size_bytes: string | number;
  sha256: string;
  duration_ms: string | number;
  status: string;
  metadata: unknown;
  created_at: Date;
  ready_at: Date | null;
}

function reconciliation(message: string, cause?: unknown): never {
  throw new RenderVideoArtifactReconciliationError(message, cause);
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function metadata(artifact: ReadyRenderVideoArtifact): Readonly<Record<string, unknown>> {
  return Object.freeze({
    schemaVersion: "render-video-artifact.v1",
    artifactId: artifact.artifactId,
    generationKey: artifact.generationKey,
    scriptVersionId: artifact.scriptVersionId,
    voiceConfigVersion: artifact.voiceConfigVersion,
    workflowRunId: artifact.workflowRunId,
    stepRunId: artifact.stepRunId,
    renderPlanId: artifact.renderPlanId,
    frozenRenderPlanContentHash: artifact.frozenRenderPlanContentHash,
    freezeIdentity: artifact.freezeIdentity,
    freezeContentHash: artifact.freezeContentHash,
    validationReportContentHash: artifact.validationReportContentHash,
    runtimeReportHash: artifact.runtimeReportHash,
    manifestObjectKey: artifact.manifestObjectKey,
    finalMediaIdentity: artifact.finalMediaIdentity,
    finalMediaManifestContentHash: artifact.finalMediaManifestContentHash,
    videoMasterIdentity: artifact.videoMasterIdentity,
    videoMasterManifestContentHash: artifact.videoMasterManifestContentHash,
    videoMasterObjectKey: artifact.videoMasterObjectKey,
    videoMasterManifestObjectKey: artifact.videoMasterManifestObjectKey,
    videoMasterSha256: artifact.videoMasterSha256,
    videoMasterSizeBytes: artifact.videoMasterSizeBytes,
    subtitleBurnIdentity: artifact.subtitleBurnIdentity,
    subtitleBurnManifestContentHash: artifact.subtitleBurnManifestContentHash,
    subtitleBurnObjectKey: artifact.subtitleBurnObjectKey,
    subtitleBurnManifestObjectKey: artifact.subtitleBurnManifestObjectKey,
    subtitleBurnSha256: artifact.subtitleBurnSha256,
    subtitleBurnSizeBytes: artifact.subtitleBurnSizeBytes,
    audioMixIdentity: artifact.audioMixIdentity,
    audioMixManifestContentHash: artifact.audioMixManifestContentHash,
    audioMixObjectKey: artifact.audioMixObjectKey,
    audioMixManifestObjectKey: artifact.audioMixManifestObjectKey,
    audioMixSha256: artifact.audioMixSha256,
    audioMixSizeBytes: artifact.audioMixSizeBytes,
    audioMixQualityAssessmentHash: artifact.audioMixQualityAssessmentHash,
    audioMixQualityDecision: artifact.audioMixQualityDecision,
    audioMixEntirelySilent: artifact.audioMixEntirelySilent,
    storageArtifactId: artifact.storageArtifactId,
  });
}

function map(row: ArtifactRow, identity: RenderVideoArtifactIdentity): ReadyRenderVideoArtifact {
  if (row.status !== "READY" || row.ready_at === null || row.production_run_id !== identity.productionRunId || row.workspace_id !== identity.workspaceId) {
    return reconciliation("Persisted Render Video artifact is not exact READY evidence.");
  }
  if (row.metadata === null || typeof row.metadata !== "object" || Array.isArray(row.metadata)) return reconciliation("Persisted Render Video metadata is invalid.");
  const value = row.metadata as Record<string, unknown>;
  const candidate: ReadyRenderVideoArtifact = Object.freeze({
    ...identity,
    artifactId: row.id,
    objectKey: row.object_key,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    durationMs: Number(row.duration_ms),
    manifestObjectKey: String(value.manifestObjectKey ?? ""),
    finalMediaIdentity: String(value.finalMediaIdentity ?? ""),
    finalMediaManifestContentHash: String(value.finalMediaManifestContentHash ?? ""),
    videoMasterIdentity: String(value.videoMasterIdentity ?? ""),
    videoMasterManifestContentHash: String(value.videoMasterManifestContentHash ?? ""),
    videoMasterObjectKey: String(value.videoMasterObjectKey ?? ""),
    videoMasterManifestObjectKey: String(value.videoMasterManifestObjectKey ?? ""),
    videoMasterSha256: String(value.videoMasterSha256 ?? ""),
    videoMasterSizeBytes: Number(value.videoMasterSizeBytes),
    subtitleBurnIdentity: String(value.subtitleBurnIdentity ?? ""),
    subtitleBurnManifestContentHash: String(value.subtitleBurnManifestContentHash ?? ""),
    subtitleBurnObjectKey: String(value.subtitleBurnObjectKey ?? ""),
    subtitleBurnManifestObjectKey: String(value.subtitleBurnManifestObjectKey ?? ""),
    subtitleBurnSha256: String(value.subtitleBurnSha256 ?? ""),
    subtitleBurnSizeBytes: Number(value.subtitleBurnSizeBytes),
    audioMixIdentity: String(value.audioMixIdentity ?? ""),
    audioMixManifestContentHash: String(value.audioMixManifestContentHash ?? ""),
    audioMixObjectKey: String(value.audioMixObjectKey ?? ""),
    audioMixManifestObjectKey: String(value.audioMixManifestObjectKey ?? ""),
    audioMixSha256: String(value.audioMixSha256 ?? ""),
    audioMixSizeBytes: Number(value.audioMixSizeBytes),
    audioMixQualityAssessmentHash: String(value.audioMixQualityAssessmentHash ?? ""),
    audioMixQualityDecision: String(value.audioMixQualityDecision ?? "") as ReadyRenderVideoArtifact["audioMixQualityDecision"],
    audioMixEntirelySilent: value.audioMixEntirelySilent as boolean,
    storageArtifactId: "final-media-video-v1",
    createdAt: row.created_at.toISOString(),
    readyAt: row.ready_at.toISOString(),
  });
  if (
    !Number.isSafeInteger(candidate.sizeBytes) || candidate.sizeBytes < 1 || !Number.isSafeInteger(candidate.durationMs) || candidate.durationMs < 1 ||
    !Number.isSafeInteger(candidate.videoMasterSizeBytes) || candidate.videoMasterSizeBytes < 1 || !Number.isSafeInteger(candidate.subtitleBurnSizeBytes) || candidate.subtitleBurnSizeBytes < 1 || !Number.isSafeInteger(candidate.audioMixSizeBytes) || candidate.audioMixSizeBytes < 1 ||
    [candidate.sha256, candidate.finalMediaManifestContentHash, candidate.videoMasterManifestContentHash, candidate.videoMasterSha256, candidate.subtitleBurnManifestContentHash, candidate.subtitleBurnSha256, candidate.audioMixManifestContentHash, candidate.audioMixSha256, candidate.audioMixQualityAssessmentHash].some((digest) => !/^[0-9a-f]{64}$/u.test(digest)) ||
    (candidate.audioMixQualityDecision !== "PASS" && candidate.audioMixQualityDecision !== "WARNING" && candidate.audioMixQualityDecision !== "FAIL") ||
    typeof candidate.audioMixEntirelySilent !== "boolean" ||
    [candidate.manifestObjectKey, candidate.finalMediaIdentity, candidate.videoMasterIdentity, candidate.videoMasterObjectKey, candidate.videoMasterManifestObjectKey, candidate.subtitleBurnIdentity, candidate.subtitleBurnObjectKey, candidate.subtitleBurnManifestObjectKey, candidate.audioMixIdentity, candidate.audioMixObjectKey, candidate.audioMixManifestObjectKey].some((field) => field.trim() === "") ||
    canonical(value) !== canonical(metadata(candidate))
  ) return reconciliation("Persisted Render Video row diverges from immutable provenance metadata.");
  return candidate;
}

export class PostgresRenderVideoArtifactRepository implements RenderVideoArtifactRepository {
  public constructor(private readonly pool: Pool) {}

  public async findReady(identity: RenderVideoArtifactIdentity): Promise<ReadyRenderVideoArtifact | null> {
    try {
      const result = await this.pool.query<ArtifactRow>(
        `SELECT id, workspace_id, production_run_id, object_key, size_bytes, sha256,
            duration_ms, status, metadata, created_at, ready_at
         FROM artifacts WHERE workspace_id = $1 AND production_run_id = $2
           AND artifact_type = 'VIDEO_MASTER' AND metadata ->> 'generationKey' = $3`,
        [identity.workspaceId, identity.productionRunId, identity.generationKey],
      );
      if (result.rowCount === 0) return null;
      if (result.rowCount !== 1 || result.rows[0] === undefined) return reconciliation("Render Video generation has multiple Artifact rows.");
      return map(result.rows[0], identity);
    } catch (error) {
      if (error instanceof RenderVideoArtifactReconciliationError) throw error;
      return reconciliation("PostgreSQL could not read Render Video artifact evidence.", error);
    }
  }

  public async persistReady(artifact: ReadyRenderVideoArtifact): Promise<Readonly<{ outcome: "CREATED" | "REPLAYED"; artifact: ReadyRenderVideoArtifact }>> {
    try {
      const inserted = await this.pool.query<{ id: string }>(
        `INSERT INTO artifacts (
           id, workspace_id, production_run_id, artifact_type, object_key, mime_type,
           size_bytes, sha256, duration_ms, metadata, status, created_at, ready_at
         ) VALUES ($1, $2, $3, 'VIDEO_MASTER', $4, 'video/mp4', $5, $6, $7, $8::jsonb, 'READY', $9, $10)
         ON CONFLICT DO NOTHING RETURNING id`,
        [artifact.artifactId, artifact.workspaceId, artifact.productionRunId, artifact.objectKey, artifact.sizeBytes, artifact.sha256, artifact.durationMs, JSON.stringify(metadata(artifact)), artifact.createdAt, artifact.readyAt],
      );
      const persisted = await this.findReady(artifact);
      if (persisted === null || canonical(persisted) !== canonical(artifact)) return reconciliation("Render Video Artifact idempotency identity conflicts with different immutable content.");
      return Object.freeze({ outcome: inserted.rowCount === 1 ? "CREATED" as const : "REPLAYED" as const, artifact: persisted });
    } catch (error) {
      if (error instanceof RenderVideoArtifactReconciliationError) throw error;
      return reconciliation("PostgreSQL could not persist Render Video artifact evidence.", error);
    }
  }
}
