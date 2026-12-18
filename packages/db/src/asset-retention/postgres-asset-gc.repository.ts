import { createHash } from "node:crypto";

import {
  AssetGcError,
  type AssetGcRepository,
  type AssetGcSection7Evidence,
  type AssetGcSection7Master,
  type AssetGcSection7Snapshots,
  type FinalizeAssetGcCandidateInput,
  type ListAssetGcSnapshotsInput,
  type MarkAssetGcCandidateInput,
  type PrepareAssetGcCandidateInput,
  type PrepareAssetGcCandidateResult,
} from "@mediapilot/application";
import {
  createAssetGcObjectV1,
  evaluateAssetGcCandidateV1,
  rehydrateDirectImageInspectionReportV1,
  type AssetGcDryRunV1,
  type AssetGcObjectKind,
  type AssetGcReasonCode,
  type DirectImageInspectionReportV1,
  type AssetGcObjectSnapshotV1,
  type AssetGcObjectStatus,
  type AssetGcObjectV1,
} from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface AssetGcObjectRow extends QueryResultRow {
  workspace_id: string;
  object_id: string;
  schema_version: "asset-gc-object.v1";
  object_kind: AssetGcObjectKind;
  lifecycle_status: AssetGcObjectStatus;
  asset_id: string | null;
  asset_version_id: string | null;
  derivative_id: string | null;
  parent_object_id: string | null;
  canonical_object_id: string | null;
  object_key: string;
  sha256: string;
  size_bytes: string;
  reproducible: boolean;
  registered_at: Date;
  terminal_at: Date | null;
  deleted_at: Date | null;
  content_hash: string;
}

interface AssetGcSnapshotRow extends AssetGcObjectRow {
  usage_ledger_references: string;
  publication_references: string;
  retained_child_references: string;
  active_holds: string;
}

interface AssetGcSection7RegisteredRow extends AssetGcSnapshotRow {
  last_image_use_at: Date | null;
  has_active_reference: boolean;
  inspection_reports: DirectImageInspectionReportV1[] | null;
}

interface AssetGcSection7MasterRow extends QueryResultRow {
  workspace_id: string;
  artifact_id: string;
  production_run_id: string | null;
  object_key: string;
  sha256: string;
  size_bytes: string;
  generation_key: string | null;
  created_at: Date;
  publication_at: Date | null;
  protection_reason: AssetGcReasonCode | null;
}

interface AssetGcSection7RetouchRow extends QueryResultRow {
  workspace_id: string;
  production_run_id: string;
  channel_profile_id: string;
  parent_artifact_id: string;
  role: "silent-master" | "subtitled-video" | "audio-mix" | "narration" | "native-voice-checkpoint";
  object_key: string;
  sha256: string;
  size_bytes: string;
  identity: string;
  manifest_hash: string;
  created_at: Date;
  protection_reason: AssetGcReasonCode | null;
}

interface StoredReportRow extends QueryResultRow {
  report_hash: string;
  policy_hash: string;
  report_snapshot: AssetGcDryRunV1;
  status: string;
}

export interface PlaceAssetGcHoldInput {
  readonly workspaceId: string;
  readonly holdId: string;
  readonly objectId: string;
  readonly holdKind: "HUMAN" | "INCIDENT" | "LEGAL";
  readonly reason: string;
  readonly placedBy: string;
  readonly placedAt: string;
}

export interface ReleaseAssetGcHoldInput {
  readonly workspaceId: string;
  readonly holdId: string;
  readonly releasedBy: string;
  readonly releasedAt: string;
}

function gcError(code: "ASSET_GC_RUN_NOT_FOUND" | "ASSET_GC_RUN_MISMATCH" | "ASSET_GC_RECONCILIATION_REQUIRED" | "ASSET_GC_INTEGRITY_CONFLICT", message: string): never {
  throw new AssetGcError(code, message);
}

function exactInteger(value: string, field: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return gcError("ASSET_GC_RECONCILIATION_REQUIRED", `Persisted ${field} is outside the safe integer range.`);
  }
  return parsed;
}

function mapObject(row: AssetGcObjectRow): AssetGcObjectV1 {
  const object = createAssetGcObjectV1({
    schemaVersion: row.schema_version,
    objectId: row.object_id,
    workspaceId: row.workspace_id,
    kind: row.object_kind,
    status: row.lifecycle_status,
    assetId: row.asset_id,
    assetVersionId: row.asset_version_id,
    derivativeId: row.derivative_id,
    parentObjectId: row.parent_object_id,
    canonicalObjectId: row.canonical_object_id,
    objectKey: row.object_key,
    sha256: row.sha256,
    sizeBytes: exactInteger(row.size_bytes, "Asset GC object size"),
    reproducible: row.reproducible,
    registeredAt: row.registered_at.toISOString(),
    terminalAt: row.terminal_at?.toISOString() ?? null,
    deletedAt: row.deleted_at?.toISOString() ?? null,
  });
  if (object.contentHash !== row.content_hash) {
    return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Persisted Asset GC object evidence failed immutable verification.");
  }
  return object;
}

function mapSnapshot(row: AssetGcSnapshotRow): AssetGcObjectSnapshotV1 {
  return Object.freeze({
    object: mapObject(row),
    protection: Object.freeze({
      databaseComplete: true,
      usageLedgerReferences: exactInteger(row.usage_ledger_references, "Usage Ledger reference count"),
      publicationReferences: exactInteger(row.publication_references, "publication reference count"),
      activeReferences: 0,
      retainedChildReferences: exactInteger(row.retained_child_references, "retained child reference count"),
      rightsEvidenceReferences: 0,
      activeHolds: exactInteger(row.active_holds, "active hold count"),
      uncertainEffect: row.lifecycle_status === "RECONCILIATION_REQUIRED",
    }),
  });
}

async function rollback(client: PoolClient | undefined): Promise<void> {
  if (client === undefined) return;
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original error.
  }
}

const snapshotSelect = `
  SELECT o.*,
    (SELECT count(*)::text FROM asset_usage_ledger_entries u
      WHERE u.workspace_id = o.workspace_id
        AND u.usage_kind <> 'PUBLICATION'
        AND ((o.asset_version_id IS NOT NULL AND u.asset_version_id = o.asset_version_id)
          OR (o.derivative_id IS NOT NULL AND u.derivative_id = o.derivative_id))) AS usage_ledger_references,
    (SELECT count(*)::text FROM asset_usage_ledger_entries u
      WHERE u.workspace_id = o.workspace_id
        AND u.usage_kind = 'PUBLICATION'
        AND ((o.asset_version_id IS NOT NULL AND u.asset_version_id = o.asset_version_id)
          OR (o.derivative_id IS NOT NULL AND u.derivative_id = o.derivative_id))) AS publication_references,
    (SELECT count(*)::text FROM asset_gc_objects child
      WHERE child.workspace_id = o.workspace_id
        AND child.parent_object_id = o.object_id
        AND child.lifecycle_status <> 'BLOB_DELETED') AS retained_child_references,
    (SELECT count(*)::text FROM asset_gc_holds h
      WHERE h.workspace_id = o.workspace_id
        AND h.object_id = o.object_id
        AND h.status = 'ACTIVE') AS active_holds
  FROM asset_gc_objects o
`;

const section7MastersSelect = `
  SELECT a.workspace_id, a.id AS artifact_id, a.production_run_id, a.object_key, a.sha256, a.size_bytes::text,
    a.metadata ->> 'generationKey' AS generation_key, a.created_at, receipt.publication_at,
    CASE
      WHEN a.status <> 'READY' OR a.ready_at IS NULL
        OR a.metadata ->> 'artifactId' IS DISTINCT FROM a.id::text
        OR COALESCE(a.metadata ->> 'generationKey', '') = ''
        OR a.metadata ->> 'storageArtifactId' IS DISTINCT FROM 'final-media-video-v1'
        OR production.id IS NULL THEN 'GC_DATA_INCOMPLETE'
      WHEN EXISTS (
        SELECT 1 FROM asset_gc_objects gc JOIN asset_gc_holds hold USING (workspace_id, object_id)
        WHERE gc.workspace_id = a.workspace_id AND gc.object_key = a.object_key AND hold.status = 'ACTIVE'
      ) THEN 'GC_HOLD_PROTECTED'
      WHEN EXISTS (
        SELECT 1 FROM asset_gc_objects gc WHERE gc.workspace_id = a.workspace_id AND gc.object_key = a.object_key
          AND gc.lifecycle_status IN ('DELETE_PREPARED', 'RECONCILIATION_REQUIRED', 'BLOB_DELETED')
      ) THEN 'GC_OBJECT_RECONCILIATION_REQUIRED'
      WHEN production.status <> 'COMPLETED' OR EXISTS (
        SELECT 1 FROM workflow_runs run JOIN step_runs step ON step.workflow_run_id = run.id
        WHERE run.workspace_id = a.workspace_id AND run.production_run_id = a.production_run_id
          AND (run.status <> 'SUCCEEDED' OR step.status NOT IN ('SUCCEEDED', 'SKIPPED', 'CANCELED'))
      ) THEN 'GC_ACTIVE_REFERENCE_PROTECTED'
    END AS protection_reason
  FROM artifacts a
  LEFT JOIN production_runs production ON production.id = a.production_run_id AND production.workspace_id = a.workspace_id
  LEFT JOIN LATERAL (
    SELECT CASE WHEN count(*) = 1 THEN max(attempt.finished_at) END AS publication_at
    FROM publications p
    JOIN publication_attempts attempt ON attempt.publication_id = p.id
    JOIN youtube_resumable_upload_sessions transport ON transport.id = attempt.resumable_session_ref
      AND transport.step_run_id = attempt.step_run_id AND transport.status = 'COMPLETED'
      AND transport.workspace_id = p.workspace_id AND transport.production_run_id = p.production_run_id
      AND transport.platform_connection_id = p.platform_connection_id AND transport.artifact_id = a.id
      AND transport.object_key = a.object_key AND transport.artifact_sha256 = a.sha256
      AND transport.total_bytes = a.size_bytes AND transport.next_byte_offset = a.size_bytes
      AND transport.external_video_id = attempt.external_video_id
    WHERE p.workspace_id = a.workspace_id AND p.production_run_id = a.production_run_id AND p.artifact_id = a.id
      AND p.external_video_id = attempt.external_video_id AND attempt.confirmed_channel_id = p.external_channel_id
      AND attempt.confirmed_privacy_status = lower(p.privacy_status) AND attempt.status = 'CONFIRMED'
      AND attempt.transport_scope_verified AND attempt.bytes_uploaded = a.size_bytes
      AND attempt.finished_at >= a.ready_at AND attempt.finished_at >= transport.terminal_at
  ) receipt ON true
  WHERE a.workspace_id = $1 AND a.artifact_type = 'VIDEO_MASTER'
    AND a.created_at <= $3 AND a.status <> 'DELETED'
  ORDER BY a.created_at, a.id
  LIMIT $2
`;

const section7RetouchSelect = `
  WITH rendered AS (
    SELECT a.*, production.channel_profile_id, frozen.snapshot -> 'frozenRenderPlan' AS frozen_plan
    FROM artifacts a
    JOIN production_runs production ON production.id = a.production_run_id AND production.workspace_id = a.workspace_id
    JOIN render_plan_freeze_snapshots frozen ON frozen.workspace_id = a.workspace_id
      AND frozen.production_run_id = a.production_run_id AND frozen.channel_profile_id = production.channel_profile_id
      AND frozen.story_id = production.story_id AND frozen.render_plan_id = a.metadata ->> 'renderPlanId'
      AND frozen.freeze_identity = a.metadata ->> 'freezeIdentity'
      AND frozen.freeze_content_hash = a.metadata ->> 'freezeContentHash'
      AND frozen.frozen_render_plan_content_hash = a.metadata ->> 'frozenRenderPlanContentHash'
    WHERE a.workspace_id = $1 AND a.id = ANY($2::uuid[]) AND a.status = 'READY'
      AND a.metadata ->> 'schemaVersion' = 'render-video-artifact.v1'
      AND a.metadata ->> 'artifactId' = a.id::text
      AND a.metadata ->> 'storageArtifactId' = 'final-media-video-v1'
  ), narrations AS (
    SELECT p.workspace_id, p.production_run_id, p.channel_profile_id, p.id AS parent_artifact_id,
      audio.object_key, audio.sha256, audio.size_bytes, audio.created_at, audio.id AS audio_artifact_id,
      generation.id AS generation_id, generation.generation_key, generation.manifest_sha256,
      generation.manifest_json ->> 'providerAudioSha256' AS provider_audio_sha256,
      generation.voice_profile_key, generation.provider_run_id, generation.ready_at
    FROM rendered p
    JOIN audio_master_generations generation ON generation.workspace_id = p.workspace_id
      AND generation.production_run_id = p.production_run_id AND generation.status = 'READY'
      AND generation.workflow_run_id::text = p.metadata ->> 'workflowRunId'
      AND generation.script_version_id::text = p.metadata ->> 'scriptVersionId'
      AND generation.id::text = p.frozen_plan #>> '{audioMaster,generationId}'
      AND generation.ready_at <= p.created_at
    JOIN artifacts audio ON audio.id = generation.artifact_id AND audio.workspace_id = p.workspace_id
      AND audio.production_run_id = p.production_run_id AND audio.artifact_type = 'AUDIO' AND audio.status = 'READY'
      AND audio.ready_at <= p.created_at AND audio.id::text = p.frozen_plan #>> '{audioMaster,artifactId}'
      AND audio.sha256 = p.frozen_plan #>> '{audioMaster,artifactSha256}'
      AND audio.duration_ms::text = p.frozen_plan #>> '{audioMaster,durationMs}'
      AND audio.metadata ->> 'artifactId' = audio.id::text
      AND audio.metadata ->> 'generationKey' = generation.generation_key
      AND generation.manifest_json ->> 'artifactId' = audio.id::text
      AND generation.manifest_json ->> 'workspaceId' = audio.workspace_id::text
      AND generation.manifest_json ->> 'productionRunId' = audio.production_run_id::text
      AND generation.manifest_json ->> 'generationKey' = generation.generation_key
      AND generation.manifest_json ->> 'objectKey' = audio.object_key
      AND generation.manifest_json ->> 'sha256' = audio.sha256
      AND generation.manifest_json ->> 'sizeBytes' = audio.size_bytes::text
      AND generation.manifest_json ->> 'durationMs' = audio.duration_ms::text
  ), media AS (
    SELECT p.workspace_id, p.production_run_id, p.channel_profile_id, p.id AS parent_artifact_id, child.*,
      p.created_at, p.id AS source_artifact_id
    FROM rendered p
    CROSS JOIN LATERAL (VALUES
      ('silent-master', p.metadata ->> 'videoMasterObjectKey', p.metadata ->> 'videoMasterSha256',
        p.metadata ->> 'videoMasterSizeBytes', p.metadata ->> 'videoMasterIdentity', p.metadata ->> 'videoMasterManifestContentHash'),
      ('subtitled-video', p.metadata ->> 'subtitleBurnObjectKey', p.metadata ->> 'subtitleBurnSha256',
        p.metadata ->> 'subtitleBurnSizeBytes', p.metadata ->> 'subtitleBurnIdentity', p.metadata ->> 'subtitleBurnManifestContentHash'),
      ('audio-mix', p.metadata ->> 'audioMixObjectKey', p.metadata ->> 'audioMixSha256',
        p.metadata ->> 'audioMixSizeBytes', p.metadata ->> 'audioMixIdentity', p.metadata ->> 'audioMixManifestContentHash')
    ) child(role, object_key, sha256, size_bytes, identity, manifest_hash)
    WHERE child.object_key <> p.object_key
    UNION ALL
    SELECT n.workspace_id, n.production_run_id, n.channel_profile_id, n.parent_artifact_id, 'narration',
      n.object_key, n.sha256, n.size_bytes::text, n.generation_key, n.manifest_sha256, n.created_at, n.audio_artifact_id
    FROM narrations n
    UNION ALL
    SELECT n.workspace_id, n.production_run_id, n.channel_profile_id, n.parent_artifact_id, 'native-voice-checkpoint',
      provider.local_audio_checkpoint ->> 'objectKey', provider.local_audio_sha256,
      provider.local_audio_checkpoint ->> 'sizeBytes', provider.id::text, n.manifest_sha256, provider.finished_at, provider.id
    FROM narrations n
    JOIN provider_runs provider ON provider.id = n.provider_run_id AND provider.audio_master_generation_id = n.generation_id
      AND provider.workspace_id = n.workspace_id AND provider.production_run_id = n.production_run_id
      AND provider.provider_type = 'TTS_NATIVE' AND provider.provider_name = 'supertonic-f1'
      AND provider.operation = 'media.generate_voice' AND provider.status = 'SUCCEEDED'
      AND provider.local_audio_sha256 = n.provider_audio_sha256
      AND provider.finished_at <= n.ready_at AND provider.local_audio_checkpoint IS NOT NULL
    WHERE n.voice_profile_key = 'supertonic-f1-fr-v1'
  )
  SELECT m.*,
    CASE
      WHEN EXISTS (
        SELECT 1 FROM asset_gc_objects gc JOIN asset_gc_holds hold USING (workspace_id, object_id)
        WHERE gc.workspace_id = m.workspace_id AND gc.object_key = m.object_key AND hold.status = 'ACTIVE'
      ) THEN 'GC_HOLD_PROTECTED'
      WHEN EXISTS (
        SELECT 1 FROM asset_gc_objects gc WHERE gc.workspace_id = m.workspace_id AND gc.object_key = m.object_key
          AND (gc.sha256 <> m.sha256 OR gc.size_bytes::text <> m.size_bytes
            OR gc.lifecycle_status IN ('DELETE_PREPARED', 'RECONCILIATION_REQUIRED', 'BLOB_DELETED'))
      ) THEN 'GC_OBJECT_RECONCILIATION_REQUIRED'
      WHEN EXISTS (
        SELECT 1 FROM asset_gc_objects gc WHERE gc.workspace_id = m.workspace_id AND gc.object_key = m.object_key
      ) OR EXISTS (
        SELECT 1 FROM artifacts other WHERE other.workspace_id = m.workspace_id AND other.id <> m.source_artifact_id
          AND (other.object_key = m.object_key OR m.object_key IN (other.metadata ->> 'videoMasterObjectKey',
            other.metadata ->> 'subtitleBurnObjectKey', other.metadata ->> 'audioMixObjectKey'))
      ) OR EXISTS (
        SELECT 1 FROM asset_catalog_versions source WHERE source.workspace_id = m.workspace_id
          AND source.asset_snapshot #>> '{metadata,objectKey}' = m.object_key
      ) THEN 'GC_ACTIVE_REFERENCE_PROTECTED'
    END AS protection_reason
  FROM media m
  WHERE m.object_key IS NOT NULL AND m.sha256 ~ '^[0-9a-f]{64}$' AND m.manifest_hash ~ '^[0-9a-f]{64}$'
    AND m.size_bytes ~ '^[1-9][0-9]{0,15}$'
  ORDER BY m.created_at, m.parent_artifact_id, m.role
  LIMIT $3
`;

const section7RetouchPaths = {
  "silent-master": ["video-master.v1", "video-masters", "master.mp4"],
  "subtitled-video": ["subtitle-burn.v1", "subtitle-burns", "master.mp4"],
  "audio-mix": ["audio-mix.v1", "audio-mixes", "mix.wav"],
} as const;

function retouchFromRow(row: AssetGcSection7RetouchRow, parent: AssetGcSection7Master): AssetGcSection7Master | null {
  if (row.role === "native-voice-checkpoint") {
    if (row.object_key !== `workspaces/${row.workspace_id}/productions/${row.production_run_id}/native-voice-checkpoints/${row.identity}.wav`) return null;
  } else if (row.role !== "narration") {
    const [identityPrefix, directory, filename] = section7RetouchPaths[row.role];
    const generation = row.identity?.slice(identityPrefix.length + 1);
    if (!row.identity?.startsWith(`${identityPrefix}:`) || !generation || !/^[0-9a-f]{64}$/u.test(generation)) return null;
    const namespace = createHash("sha256").update(JSON.stringify({
      channelProfileId: row.channel_profile_id, workspaceId: row.workspace_id,
    })).digest("hex");
    if (row.object_key !== `workspaces/v1/${namespace}/${directory}/v1/${generation}/${filename}`) return null;
  }
  const objectContentHash = createHash("sha256").update(JSON.stringify([
    "section-7-retouch.v1", row.workspace_id, row.production_run_id, row.parent_artifact_id, row.role,
    row.object_key, row.sha256, exactInteger(row.size_bytes, "retouch size"), row.identity, row.manifest_hash,
    row.created_at.toISOString(),
  ])).digest("hex");
  return Object.freeze({
    workspaceId: row.workspace_id, objectId: `${row.role}-${row.parent_artifact_id}`, objectContentHash,
    registeredAt: row.created_at.toISOString(), protectionReason: row.protection_reason ?? parent.protectionReason,
  });
}

const section7RegisteredSelect = `
  WITH registered AS (
    ${snapshotSelect}
    WHERE o.workspace_id = $1 AND o.lifecycle_status <> 'BLOB_DELETED' AND o.registered_at <= $3
    ORDER BY o.terminal_at ASC NULLS LAST, o.object_kind ASC, o.object_id ASC
    LIMIT $2
  )
  SELECT r.*, usage.last_image_use_at, COALESCE(usage.has_active_reference, false) AS has_active_reference,
    inspection.reports AS inspection_reports
  FROM registered r
  LEFT JOIN LATERAL (
    SELECT max(u.occurred_at) FILTER (
        WHERE c.asset_snapshot #>> '{metadata,objectKey}' = r.object_key
          AND c.asset_snapshot #>> '{metadata,sha256}' = r.sha256
          AND c.asset_snapshot #>> '{metadata,sizeBytes}' = r.size_bytes::text
          AND u.asset_sha256 = r.sha256
      ) AS last_image_use_at,
      bool_or(p.id IS NULL OR p.status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED')) AS has_active_reference
    FROM asset_catalog_versions c
    JOIN asset_usage_ledger_entries u ON u.workspace_id = c.workspace_id
      AND u.asset_version_id = c.asset_version_id AND u.asset_id = c.asset_id
    LEFT JOIN production_runs p ON p.workspace_id = u.workspace_id AND p.id = u.production_run_id
    WHERE r.object_kind = 'ORIGINAL' AND c.workspace_id = r.workspace_id
      AND c.asset_id = r.asset_id AND c.asset_version_id = r.asset_version_id
      AND c.asset_snapshot ->> 'assetType' = 'IMAGE'
  ) usage ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(entry.report) AS reports FROM (
      SELECT log.after_summary -> 'report' AS report
      FROM audit_logs log
      WHERE r.object_kind = 'QUARANTINE' AND log.workspace_id = r.workspace_id
        AND log.action = 'DIRECT_IMAGE_INSPECTION_RECORDED' AND log.resource_type = 'DIRECT_IMAGE_ACQUISITION'
        AND log.actor_type = 'SERVICE' AND r.object_id = 'direct-image-quarantine-' || log.resource_id
        AND NOT EXISTS (
          SELECT 1 FROM asset_catalog_versions c WHERE c.workspace_id = r.workspace_id AND c.asset_version_id = r.asset_version_id
        )
        AND r.usage_ledger_references = '0' AND r.publication_references = '0'
      LIMIT 2
    ) entry
  ) inspection ON true
`;

function hasTerminalInspection(row: AssetGcSection7RegisteredRow, object: AssetGcObjectV1, cutoffAt: string): boolean {
  if (row.inspection_reports?.length !== 1 || row.inspection_reports[0] === undefined) return false;
  try {
    const report = rehydrateDirectImageInspectionReportV1(row.inspection_reports[0]);
    // A validated MP4 can fail the raster gate. Preserve it for its independent video decision.
    return report.status === "FAILED" && report.videoProbe === undefined && report.workspaceId === object.workspaceId &&
      report.assetVersionId === object.assetVersionId && object.objectId === `direct-image-quarantine-${report.ingestionId}` &&
      report.quarantineObject.objectKey === object.objectKey && report.quarantineObject.sha256 === object.sha256 &&
      report.quarantineObject.sizeBytes === object.sizeBytes && report.inspectedAt >= object.registeredAt &&
      report.inspectedAt <= cutoffAt;
  } catch {
    return false;
  }
}

function masterFromRow(row: AssetGcSection7MasterRow): AssetGcSection7Master {
  const objectContentHash = createHash("sha256").update(JSON.stringify([
    "section-7-video-master.v1", row.workspace_id, row.artifact_id, row.production_run_id, row.object_key,
    row.sha256, exactInteger(row.size_bytes, "master size"), row.generation_key, row.created_at.toISOString(),
  ])).digest("hex");
  return Object.freeze({
    workspaceId: row.workspace_id, objectId: `video-master-${row.artifact_id}`, objectContentHash,
    registeredAt: row.created_at.toISOString(), protectionReason: row.protection_reason,
  });
}

export class PostgresAssetGcRepository implements AssetGcRepository {
  public constructor(private readonly pool: Pool) {}

  public async findRegisteredObject(input: Readonly<{
    workspaceId: string;
    objectId: string;
  }>): Promise<AssetGcObjectV1 | null> {
    const result = await this.pool.query<AssetGcObjectRow>(`
      SELECT * FROM asset_gc_objects
      WHERE workspace_id = $1 AND object_id = $2
    `, [input.workspaceId, input.objectId]);
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Asset GC identity is ambiguous.");
    }
    return mapObject(result.rows[0]);
  }

  public async registerObject(candidate: AssetGcObjectV1): Promise<"RECORDED" | "REPLAYED"> {
    const normalized = createAssetGcObjectV1(candidate);
    if (normalized.contentHash !== candidate.contentHash) {
      return gcError("ASSET_GC_INTEGRITY_CONFLICT", "Asset GC object identity or content hash is invalid.");
    }
    const inserted = await this.pool.query<{ content_hash: string }>(`
      INSERT INTO asset_gc_objects (
        workspace_id, object_id, schema_version, object_kind, lifecycle_status,
        asset_id, asset_version_id, derivative_id, parent_object_id, canonical_object_id,
        object_key, sha256, size_bytes, reproducible, registered_at, terminal_at,
        deleted_at, content_hash
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18
      )
      ON CONFLICT (workspace_id, object_id) DO NOTHING
      RETURNING content_hash
    `, [
      normalized.workspaceId, normalized.objectId, normalized.schemaVersion, normalized.kind,
      normalized.status, normalized.assetId, normalized.assetVersionId, normalized.derivativeId,
      normalized.parentObjectId, normalized.canonicalObjectId, normalized.objectKey,
      normalized.sha256, normalized.sizeBytes, normalized.reproducible, normalized.registeredAt,
      normalized.terminalAt, normalized.deletedAt, normalized.contentHash,
    ]).catch(async (error: unknown) => {
      if (
        error !== null && typeof error === "object" && "code" in error && error.code === "23505" &&
        "constraint" in error && error.constraint === "asset_gc_objects_key_unique"
      ) {
        // The second unique key can race even for an identical objectId.
        // Reconcile that exact identity before declaring a proven collision.
        const existing = await this.findRegisteredObject({ workspaceId: normalized.workspaceId, objectId: normalized.objectId });
        if (existing?.contentHash === normalized.contentHash) return { rowCount: 0 };
        return gcError("ASSET_GC_INTEGRITY_CONFLICT", "Asset GC object key is already bound to another immutable identity.");
      }
      throw error;
    });
    if (inserted.rowCount === 1) return "RECORDED";
    const existing = await this.pool.query<{ content_hash: string }>(
      "SELECT content_hash FROM asset_gc_objects WHERE workspace_id = $1 AND object_id = $2",
      [normalized.workspaceId, normalized.objectId],
    );
    if (existing.rows[0] === undefined) {
      return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Asset GC registration could not be reconciled.");
    }
    if (existing.rows[0].content_hash !== normalized.contentHash) {
      return gcError("ASSET_GC_INTEGRITY_CONFLICT", "Asset GC object identity already exists with different immutable evidence.");
    }
    return "REPLAYED";
  }

  public async placeHold(input: PlaceAssetGcHoldInput): Promise<"RECORDED" | "REPLAYED"> {
    const result = await this.pool.query<{ hold_id: string }>(`
      INSERT INTO asset_gc_holds (
        workspace_id, hold_id, object_id, hold_kind, status, reason, placed_by, placed_at
      ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $7)
      ON CONFLICT (workspace_id, hold_id) DO NOTHING
      RETURNING hold_id
    `, [input.workspaceId, input.holdId, input.objectId, input.holdKind, input.reason, input.placedBy, input.placedAt]);
    if (result.rowCount === 1) return "RECORDED";
    const existing = await this.pool.query<{ object_id: string; hold_kind: string; reason: string; placed_by: string; placed_at: Date }>(`
      SELECT object_id, hold_kind, reason, placed_by, placed_at
      FROM asset_gc_holds WHERE workspace_id = $1 AND hold_id = $2
    `, [input.workspaceId, input.holdId]);
    const row = existing.rows[0];
    if (row === undefined || row.object_id !== input.objectId || row.hold_kind !== input.holdKind || row.reason !== input.reason || row.placed_by !== input.placedBy || row.placed_at.toISOString() !== input.placedAt) {
      return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Asset GC hold identity already exists with different evidence.");
    }
    return "REPLAYED";
  }

  public async releaseHold(input: ReleaseAssetGcHoldInput): Promise<void> {
    const result = await this.pool.query(`
      UPDATE asset_gc_holds
      SET status = 'RELEASED', released_by = $3, released_at = $4
      WHERE workspace_id = $1 AND hold_id = $2 AND status = 'ACTIVE'
    `, [input.workspaceId, input.holdId, input.releasedBy, input.releasedAt]);
    if (result.rowCount !== 1) {
      return gcError("ASSET_GC_RUN_MISMATCH", "Asset GC hold does not exist or was already released.");
    }
  }

  public async listSnapshots(input: ListAssetGcSnapshotsInput): Promise<readonly AssetGcObjectSnapshotV1[]> {
    const result = await this.pool.query<AssetGcSnapshotRow>(`${snapshotSelect}
      WHERE o.workspace_id = $1 AND o.lifecycle_status <> 'BLOB_DELETED'
      ORDER BY o.terminal_at ASC NULLS LAST, o.object_kind ASC, o.object_id ASC
      LIMIT $2
    `, [input.workspaceId, input.limit]);
    return Object.freeze(result.rows.map(mapSnapshot));
  }

  public async readSection7Snapshots(input: ListAssetGcSnapshotsInput): Promise<AssetGcSection7Snapshots> {
    const { workspaceId, cutoffAt, limit } = input;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout = '10s'");
      const results = await client.query<AssetGcSection7MasterRow>(section7MastersSelect, [workspaceId, limit, cutoffAt]);
      const masters = results.rows.map(masterFromRow);
      const evidence: AssetGcSection7Evidence[] = masters.map(({ objectId, objectContentHash }, index) => ({
        objectId, objectContentHash,
        facts: { category: "PRODUCTION_RETOUCH_MEDIA", verifiedPublicationAt: results.rows[index]?.publication_at?.toISOString() ?? null },
      }));
      if (masters.length > 0 && masters.length < limit) {
        const parentById = new Map(results.rows.map((row, index) => [row.artifact_id, { row, master: masters[index]! }]));
        const retouch = await client.query<AssetGcSection7RetouchRow>(
          section7RetouchSelect, [workspaceId, [...parentById.keys()], limit - masters.length],
        );
        for (const row of retouch.rows) {
          const parent = parentById.get(row.parent_artifact_id);
          if (!parent) continue;
          const object = retouchFromRow(row, parent.master);
          if (!object) continue;
          masters.push(object);
          evidence.push({ objectId: object.objectId, objectContentHash: object.objectContentHash, facts: {
            category: "PRODUCTION_RETOUCH_MEDIA", verifiedPublicationAt: parent.row.publication_at?.toISOString() ?? null,
          } });
        }
      }
      const registered = await client.query<AssetGcSection7RegisteredRow>(
        section7RegisteredSelect, [workspaceId, limit - masters.length, cutoffAt],
      );
      const snapshots = registered.rows.map((row): AssetGcObjectSnapshotV1 => {
        const { object, protection } = mapSnapshot(row);
        const identity = { objectId: object.objectId, objectContentHash: object.contentHash };
        if (row.last_image_use_at !== null) {
          evidence.push({ ...identity, facts: { category: "RETAINED_IMAGE", lastUsedAt: row.last_image_use_at.toISOString() } });
        } else if (hasTerminalInspection(row, object, cutoffAt)) {
          evidence.push({ ...identity, facts: { category: "NEVER_RETAINED_MEDIA", confirmedNeverRetainedAt: cutoffAt } });
        }
        return { object, protection: { ...protection, activeReferences: row.has_active_reference ? 1 : 0 } };
      });
      await client.query("COMMIT");
      return { snapshots, masters, evidence };
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async recordDryRun(report: AssetGcDryRunV1): Promise<"RECORDED" | "REPLAYED"> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const inserted = await client.query<{ run_id: string }>(`
        INSERT INTO asset_gc_runs (
          workspace_id, run_id, schema_version, mode, status, policy_id, policy_version,
          policy_hash, cutoff_at, report_hash, report_snapshot, eligible_count,
          protected_count, review_count, eligible_bytes
        ) VALUES ($1, $2, $3, $4, 'DRY_RUN_RECORDED', $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14)
        ON CONFLICT (workspace_id, run_id) DO NOTHING RETURNING run_id
      `, [report.workspaceId, report.runId, report.schemaVersion, report.mode, report.policyId,
        report.policyVersion, report.policyHash, report.cutoffAt, report.reportHash,
        JSON.stringify(report), report.counts.ELIGIBLE, report.counts.PROTECTED,
        report.counts.REVIEW, report.eligibleBytes]);
      if (inserted.rowCount === 0) {
        const existing = await client.query<{ report_hash: string }>(
          "SELECT report_hash FROM asset_gc_runs WHERE workspace_id = $1 AND run_id = $2 FOR UPDATE",
          [report.workspaceId, report.runId],
        );
        if (existing.rows[0]?.report_hash !== report.reportHash) {
          return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Asset GC run identity already exists with a different report.");
        }
        await client.query("COMMIT");
        return "REPLAYED";
      }
      for (const candidate of report.candidates) {
        await client.query(`
          INSERT INTO asset_gc_candidates (
            workspace_id, run_id, candidate_identity, content_hash, object_id,
            object_content_hash, object_kind, decision, reasons, blockers,
            size_bytes, earliest_action_at, evaluated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13)
        `, [candidate.workspaceId, report.runId, candidate.candidateIdentity, candidate.contentHash,
          candidate.objectId, candidate.objectContentHash, candidate.kind, candidate.decision,
          JSON.stringify(candidate.reasons), JSON.stringify(candidate.decision === "ELIGIBLE" ? [] : candidate.reasons),
          candidate.sizeBytes, candidate.earliestActionAt, candidate.evaluatedAt]);
      }
      await client.query("COMMIT");
      return "RECORDED";
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client?.release();
    }
  }

  public async getDryRun(input: Readonly<{ workspaceId: string; runId: string }>): Promise<AssetGcDryRunV1 | null> {
    const result = await this.pool.query<StoredReportRow>(`
      SELECT report_hash, policy_hash, report_snapshot, status
      FROM asset_gc_runs WHERE workspace_id = $1 AND run_id = $2
    `, [input.workspaceId, input.runId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    const report = row.report_snapshot;
    if (report.workspaceId !== input.workspaceId || report.runId !== input.runId || report.reportHash !== row.report_hash || report.policyHash !== row.policy_hash) {
      return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Persisted Asset GC dry-run failed immutable verification.");
    }
    if (!(["DRY_RUN_RECORDED", "APPLY_STARTED"] as const).includes(row.status as "DRY_RUN_RECORDED" | "APPLY_STARTED")) {
      return gcError("ASSET_GC_RUN_MISMATCH", "The Asset GC dry-run is no longer open for APPLY.");
    }
    return report;
  }

  public async prepareCandidate(input: PrepareAssetGcCandidateInput): Promise<PrepareAssetGcCandidateResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`asset-gc:${input.workspaceId}`]);
      const run = await client.query<StoredReportRow>(`
        SELECT report_hash, policy_hash, report_snapshot, status
        FROM asset_gc_runs WHERE workspace_id = $1 AND run_id = $2 FOR UPDATE
      `, [input.workspaceId, input.runId]);
      const runRow = run.rows[0];
      if (runRow === undefined) return gcError("ASSET_GC_RUN_NOT_FOUND", "Asset GC run was not found during revalidation.");
      if (runRow.report_hash !== input.reportHash || runRow.policy_hash !== input.policy.contentHash || !(["DRY_RUN_RECORDED", "APPLY_STARTED"] as const).includes(runRow.status as "DRY_RUN_RECORDED" | "APPLY_STARTED")) {
        return gcError("ASSET_GC_RUN_MISMATCH", "Asset GC run changed before deletion preparation.");
      }
      const candidate = await client.query<{ content_hash: string; object_content_hash: string; decision: string; status: string }>(`
        SELECT content_hash, object_content_hash, decision, status
        FROM asset_gc_candidates
        WHERE workspace_id = $1 AND run_id = $2 AND candidate_identity = $3
        FOR UPDATE
      `, [input.workspaceId, input.runId, input.candidate.candidateIdentity]);
      const candidateRow = candidate.rows[0];
      if (candidateRow === undefined || candidateRow.content_hash !== input.candidate.contentHash || candidateRow.object_content_hash !== input.candidate.objectContentHash || candidateRow.decision !== "ELIGIBLE") {
        return gcError("ASSET_GC_RUN_MISMATCH", "Asset GC candidate changed before deletion preparation.");
      }
      if (candidateRow.status === "BLOB_DELETED") {
        await client.query("COMMIT");
        return Object.freeze({ outcome: "ALREADY_DELETED", objectId: input.candidate.objectId });
      }
      if (candidateRow.status !== "DISCOVERED") {
        return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Asset GC candidate is already prepared or requires reconciliation.");
      }
      const snapshotResult = await client.query<AssetGcSnapshotRow>(`${snapshotSelect}
        WHERE o.workspace_id = $1 AND o.object_id = $2
        FOR UPDATE OF o
      `, [input.workspaceId, input.candidate.objectId]);
      const snapshotRow = snapshotResult.rows[0];
      if (snapshotRow === undefined) {
        return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Asset GC object disappeared before revalidation.");
      }
      const snapshot = mapSnapshot(snapshotRow);
      if (snapshot.object.contentHash !== input.candidate.objectContentHash) {
        await client.query(`UPDATE asset_gc_candidates SET status = 'BLOCKED_INTEGRITY_CONFLICT', prepared_at = $4
          WHERE workspace_id = $1 AND run_id = $2 AND candidate_identity = $3`,
        [input.workspaceId, input.runId, input.candidate.candidateIdentity, input.occurredAt]);
        await client.query("COMMIT");
        return Object.freeze({ outcome: "INTEGRITY_CONFLICT", reason: "Immutable object evidence differs from the dry-run." });
      }
      const revalidated = evaluateAssetGcCandidateV1(snapshot, input.occurredAt, input.policy);
      if (revalidated.decision !== "ELIGIBLE") {
        await client.query(`UPDATE asset_gc_candidates SET status = 'SKIPPED_PROTECTED', prepared_at = $4, blockers = $5::jsonb
          WHERE workspace_id = $1 AND run_id = $2 AND candidate_identity = $3`,
        [input.workspaceId, input.runId, input.candidate.candidateIdentity, input.occurredAt, JSON.stringify(revalidated.reasons)]);
        await client.query("COMMIT");
        return Object.freeze({ outcome: "SKIPPED", reason: revalidated.reasons.map((item) => item.code).join(",") });
      }
      const inFlight = await client.query<{ count: string }>(`
        SELECT count(*)::text AS count FROM asset_gc_objects
        WHERE workspace_id = $1 AND lifecycle_status = 'DELETE_PREPARED'
      `, [input.workspaceId]);
      if (exactInteger(inFlight.rows[0]?.count ?? "0", "in-flight delete count") >= input.policy.maxConcurrentDeletesPerWorkspace) {
        await client.query("COMMIT");
        return Object.freeze({ outcome: "SKIPPED", reason: "Workspace deletion concurrency limit reached." });
      }
      const preparedObject = await client.query(`UPDATE asset_gc_objects SET lifecycle_status = 'DELETE_PREPARED'
        WHERE workspace_id = $1 AND object_id = $2 AND lifecycle_status = 'TERMINAL'`,
      [input.workspaceId, input.candidate.objectId]);
      if (preparedObject.rowCount !== 1) {
        return gcError("ASSET_GC_INTEGRITY_CONFLICT", "Asset GC object changed during deletion preparation.");
      }
      const preparedCandidate = await client.query(`UPDATE asset_gc_candidates SET status = 'DELETE_PREPARED', prepared_at = $4
        WHERE workspace_id = $1 AND run_id = $2 AND candidate_identity = $3`,
      [input.workspaceId, input.runId, input.candidate.candidateIdentity, input.occurredAt]);
      if (preparedCandidate.rowCount !== 1) {
        return gcError("ASSET_GC_INTEGRITY_CONFLICT", "Asset GC candidate changed during deletion preparation.");
      }
      await client.query(`UPDATE asset_gc_runs SET status = 'APPLY_STARTED'
        WHERE workspace_id = $1 AND run_id = $2 AND status = 'DRY_RUN_RECORDED'`,
      [input.workspaceId, input.runId]);
      await client.query("COMMIT");
      return Object.freeze({ outcome: "PREPARED", object: snapshot.object });
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client?.release();
    }
  }

  public async finalizeDeleted(input: FinalizeAssetGcCandidateInput): Promise<void> {
    await this.transitionCandidate(input, "BLOB_DELETED");
  }

  public async markReconciliationRequired(input: MarkAssetGcCandidateInput): Promise<void> {
    await this.transitionCandidate(input, "RECONCILIATION_REQUIRED");
  }

  public async markIntegrityConflict(input: MarkAssetGcCandidateInput): Promise<void> {
    await this.transitionCandidate(input, "BLOCKED_INTEGRITY_CONFLICT");
  }

  private async transitionCandidate(input: FinalizeAssetGcCandidateInput | MarkAssetGcCandidateInput, status: "BLOB_DELETED" | "RECONCILIATION_REQUIRED" | "BLOCKED_INTEGRITY_CONFLICT"): Promise<void> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const objectStatus = status === "BLOB_DELETED" ? "BLOB_DELETED" : "RECONCILIATION_REQUIRED";
      const object = await client.query(`UPDATE asset_gc_objects
        SET lifecycle_status = $3, deleted_at = CASE WHEN $3 = 'BLOB_DELETED' THEN $4::timestamptz ELSE NULL END
        WHERE workspace_id = $1 AND object_id = $2 AND lifecycle_status = 'DELETE_PREPARED'`,
      [input.workspaceId, input.objectId, objectStatus, input.occurredAt]);
      if (object.rowCount !== 1) return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Prepared Asset GC object could not be finalized exactly once.");
      const reconciled = "reconciled" in input ? input.reconciled : false;
      const candidate = await client.query(`UPDATE asset_gc_candidates
        SET status = $4, deleted_at = CASE WHEN $4 = 'BLOB_DELETED' THEN $5::timestamptz ELSE NULL END,
          reconciled = $6, blockers = CASE WHEN $7::text IS NULL THEN blockers ELSE jsonb_build_array(jsonb_build_object('reason', $7::text)) END
        WHERE workspace_id = $1 AND run_id = $2 AND candidate_identity = $3 AND object_id = $8 AND status = 'DELETE_PREPARED'`,
      [input.workspaceId, input.runId, input.candidateIdentity, status, input.occurredAt,
        reconciled, "reason" in input ? input.reason : null, input.objectId]);
      if (candidate.rowCount !== 1) return gcError("ASSET_GC_RECONCILIATION_REQUIRED", "Prepared Asset GC candidate could not be finalized exactly once.");
      await client.query("COMMIT");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client?.release();
    }
  }

  public async completeApply(input: Readonly<{ workspaceId: string; runId: string; occurredAt: string; outcome: "COMPLETED" | "STOPPED_INTEGRITY_CONFLICT" | "RECONCILIATION_REQUIRED" }>): Promise<void> {
    const result = await this.pool.query(`UPDATE asset_gc_runs SET status = $3, completed_at = $4
      WHERE workspace_id = $1 AND run_id = $2 AND status IN ('DRY_RUN_RECORDED', 'APPLY_STARTED')`,
    [input.workspaceId, input.runId, input.outcome, input.occurredAt]);
    if (result.rowCount !== 1) return gcError("ASSET_GC_RUN_MISMATCH", "Asset GC APPLY run could not be completed exactly once.");
  }
}
