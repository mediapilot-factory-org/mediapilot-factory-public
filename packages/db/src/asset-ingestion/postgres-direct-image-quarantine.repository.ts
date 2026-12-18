import {
  DirectImageQuarantineError,
  type DirectImageEvidenceObjectV1,
  type DirectImageQuarantineRepository,
} from "@mediapilot/application";
import {
  createAssetGcObjectV1,
  rehydrateDirectAssetAcquisitionReceiptV1,
  rehydrateDirectImageInspectionReportV1,
  type AssetGcObjectV1,
  type DirectAssetAcquisitionReceiptV1,
  type DirectImageInspectionReportV1,
} from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface AuditRow extends QueryResultRow {
  after_summary: unknown;
}

function conflict(message: string): never {
  throw new DirectImageQuarantineError("DIRECT_IMAGE_REPLAY_CONFLICT", message);
}

function summaryRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return conflict("Persisted direct IMAGE audit evidence is invalid.");
  return value as Record<string, unknown>;
}

function receiptFromSummary(value: unknown): DirectAssetAcquisitionReceiptV1 {
  return rehydrateDirectAssetAcquisitionReceiptV1(summaryRecord(value).receipt as DirectAssetAcquisitionReceiptV1);
}

function reportFromSummary(value: unknown): DirectImageInspectionReportV1 {
  return rehydrateDirectImageInspectionReportV1(summaryRecord(value).report as DirectImageInspectionReportV1);
}

function sameEvidenceObject(left: unknown, right: DirectImageEvidenceObjectV1): boolean {
  const record = summaryRecord(left);
  return record.objectKey === right.objectKey && record.sha256 === right.sha256 && record.sizeBytes === right.sizeBytes;
}

function gcObject(input: Readonly<{
  objectId: string; workspaceId: string; kind: "QUARANTINE" | "INGESTION_STAGING";
  assetVersionId: string; object: DirectImageEvidenceObjectV1; registeredAt: string;
}>): AssetGcObjectV1 {
  return createAssetGcObjectV1({
    schemaVersion: "asset-gc-object.v1", objectId: input.objectId, workspaceId: input.workspaceId,
    kind: input.kind, status: "ACTIVE", assetId: null, assetVersionId: input.assetVersionId,
    derivativeId: null, parentObjectId: null, canonicalObjectId: null,
    objectKey: input.object.objectKey, sha256: input.object.sha256, sizeBytes: input.object.sizeBytes,
    reproducible: false, registeredAt: input.registeredAt, terminalAt: null, deletedAt: null,
  });
}

async function insertGcObject(client: PoolClient, object: AssetGcObjectV1): Promise<void> {
  const inserted = await client.query<{ content_hash: string }>(`
    INSERT INTO asset_gc_objects (
      workspace_id, object_id, schema_version, object_kind, lifecycle_status,
      asset_id, asset_version_id, derivative_id, parent_object_id, canonical_object_id,
      object_key, sha256, size_bytes, reproducible, registered_at, terminal_at, deleted_at, content_hash
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
    ON CONFLICT (workspace_id, object_id) DO NOTHING RETURNING content_hash`, [
    object.workspaceId, object.objectId, object.schemaVersion, object.kind, object.status,
    object.assetId, object.assetVersionId, object.derivativeId, object.parentObjectId, object.canonicalObjectId,
    object.objectKey, object.sha256, object.sizeBytes, object.reproducible, object.registeredAt,
    object.terminalAt, object.deletedAt, object.contentHash,
  ]);
  if (inserted.rowCount === 1) return;
  const existing = await client.query<{ content_hash: string; object_key: string }>(
    "SELECT content_hash, object_key FROM asset_gc_objects WHERE workspace_id = $1 AND object_id = $2 FOR UPDATE",
    [object.workspaceId, object.objectId],
  );
  if (existing.rows[0]?.content_hash !== object.contentHash || existing.rows[0]?.object_key !== object.objectKey) {
    return conflict("Asset GC identity already contains divergent immutable evidence.");
  }
}

export class PostgresDirectImageQuarantineRepository implements DirectImageQuarantineRepository {
  public constructor(private readonly pool: Pool) {}

  public async findAcquisition(input: Readonly<{ workspaceId: string; ingestionId: string }>): Promise<DirectAssetAcquisitionReceiptV1 | null> {
    const row = (await this.pool.query<AuditRow>(`
      SELECT after_summary FROM audit_logs
      WHERE workspace_id = $1 AND action = 'DIRECT_IMAGE_QUARANTINE_RECORDED'
        AND resource_type = 'DIRECT_IMAGE_ACQUISITION' AND resource_id = $2
      ORDER BY created_at DESC LIMIT 1`, [input.workspaceId, input.ingestionId])).rows[0];
    return row === undefined ? null : receiptFromSummary(row.after_summary);
  }

  public async recordAcquisition(input: Readonly<{
    receipt: DirectAssetAcquisitionReceiptV1; receiptObject: DirectImageEvidenceObjectV1; correlationId: string;
  }>): Promise<Readonly<{ outcome: "RECORDED" | "REPLAYED"; receipt: DirectAssetAcquisitionReceiptV1 }>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`direct-image:${input.receipt.workspaceId}:${input.receipt.ingestionId}`]);
      const prior = (await client.query<AuditRow>(`
        SELECT after_summary FROM audit_logs WHERE workspace_id = $1
          AND action = 'DIRECT_IMAGE_QUARANTINE_RECORDED' AND resource_type = 'DIRECT_IMAGE_ACQUISITION'
          AND resource_id = $2 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [input.receipt.workspaceId, input.receipt.ingestionId])).rows[0];
      if (prior !== undefined) {
        const existing = receiptFromSummary(prior.after_summary);
        if (existing.quarantineObject.sha256 !== input.receipt.quarantineObject.sha256 ||
            existing.quarantineObject.sizeBytes !== input.receipt.quarantineObject.sizeBytes ||
            existing.quarantineObject.objectKey !== input.receipt.quarantineObject.objectKey ||
            existing.acquisitionKind !== input.receipt.acquisitionKind || existing.actor.type !== input.receipt.actor.type ||
            existing.actor.id !== input.receipt.actor.id) {
          return conflict("Direct IMAGE acquisition was replayed with divergent durable evidence.");
        }
        await client.query("COMMIT");
        return Object.freeze({ outcome: "REPLAYED", receipt: existing });
      }
      await insertGcObject(client, gcObject({
        objectId: `direct-image-quarantine-${input.receipt.ingestionId}`, workspaceId: input.receipt.workspaceId,
        kind: "QUARANTINE", assetVersionId: input.receipt.assetVersionId,
        object: input.receipt.quarantineObject, registeredAt: input.receipt.completedAt,
      }));
      await insertGcObject(client, gcObject({
        objectId: `direct-image-acquisition-${input.receipt.ingestionId}`, workspaceId: input.receipt.workspaceId,
        kind: "INGESTION_STAGING", assetVersionId: input.receipt.assetVersionId,
        object: input.receiptObject, registeredAt: input.receipt.completedAt,
      }));
      await client.query(`INSERT INTO audit_logs (id, workspace_id, actor_type, actor_id, action,
        resource_type, resource_id, correlation_id, after_summary, created_at)
        VALUES (gen_random_uuid(), $1, $2, $3, 'DIRECT_IMAGE_QUARANTINE_RECORDED',
          'DIRECT_IMAGE_ACQUISITION', $4, $5, $6::jsonb, $7)`, [
        input.receipt.workspaceId, input.receipt.actor.type, input.receipt.actor.id,
        input.receipt.ingestionId, input.correlationId,
        JSON.stringify({ receipt: input.receipt, receiptObject: input.receiptObject }), input.receipt.completedAt,
      ]);
      await client.query("COMMIT");
      return Object.freeze({ outcome: "RECORDED", receipt: input.receipt });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original */ }
      throw error;
    } finally { client.release(); }
  }

  public async listPendingInspections(
    limit: number, after?: Parameters<DirectImageQuarantineRepository["listPendingInspections"]>[1],
  ): Promise<readonly DirectAssetAcquisitionReceiptV1[]> {
    const rows = await this.pool.query<AuditRow>(`
      SELECT acquisition.after_summary
      FROM audit_logs acquisition
      WHERE acquisition.action = 'DIRECT_IMAGE_QUARANTINE_RECORDED'
        AND acquisition.resource_type = 'DIRECT_IMAGE_ACQUISITION'
        AND ($2::timestamptz IS NULL OR
          (acquisition.created_at, acquisition.workspace_id, acquisition.resource_id) >
          ($2::timestamptz, $3::uuid, $4::text))
        AND NOT EXISTS (
          SELECT 1 FROM audit_logs inspection
          WHERE inspection.workspace_id = acquisition.workspace_id
            AND inspection.action = 'DIRECT_IMAGE_INSPECTION_RECORDED'
            AND inspection.resource_type = 'DIRECT_IMAGE_ACQUISITION'
            AND inspection.resource_id = acquisition.resource_id)
      ORDER BY acquisition.created_at, acquisition.workspace_id, acquisition.resource_id
      LIMIT $1`, [limit, after?.completedAt ?? null, after?.workspaceId ?? null, after?.ingestionId ?? null]);
    return Object.freeze(rows.rows.map((row) => receiptFromSummary(row.after_summary)));
  }

  public async findInspection(input: Readonly<{ workspaceId: string; ingestionId: string }>): Promise<DirectImageInspectionReportV1 | null> {
    const row = (await this.pool.query<AuditRow>(`
      SELECT after_summary FROM audit_logs WHERE workspace_id = $1
        AND action = 'DIRECT_IMAGE_INSPECTION_RECORDED' AND resource_type = 'DIRECT_IMAGE_ACQUISITION'
        AND resource_id = $2 ORDER BY created_at DESC LIMIT 1`, [input.workspaceId, input.ingestionId])).rows[0];
    return row === undefined ? null : reportFromSummary(row.after_summary);
  }

  public async recordInspection(input: Readonly<{
    report: DirectImageInspectionReportV1; reportObject: DirectImageEvidenceObjectV1;
    correlationId: string; actorId: string;
  }>): Promise<"RECORDED" | "REPLAYED"> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`direct-image:${input.report.workspaceId}:${input.report.ingestionId}`]);
      const prior = (await client.query<AuditRow>(`
        SELECT after_summary FROM audit_logs WHERE workspace_id = $1
          AND action = 'DIRECT_IMAGE_INSPECTION_RECORDED' AND resource_type = 'DIRECT_IMAGE_ACQUISITION'
          AND resource_id = $2 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [input.report.workspaceId, input.report.ingestionId])).rows[0];
      if (prior !== undefined) {
        const existing = reportFromSummary(prior.after_summary);
        if (existing.contentHash !== input.report.contentHash || !sameEvidenceObject(summaryRecord(prior.after_summary).reportObject, input.reportObject)) {
          return conflict("Direct IMAGE inspection was replayed with divergent durable evidence.");
        }
        await client.query("COMMIT");
        return "REPLAYED";
      }
      await insertGcObject(client, gcObject({
        objectId: `direct-image-inspection-${input.report.ingestionId}`, workspaceId: input.report.workspaceId,
        kind: "INGESTION_STAGING", assetVersionId: input.report.assetVersionId,
        object: input.reportObject, registeredAt: input.report.inspectedAt,
      }));
      await client.query(`INSERT INTO audit_logs (id, workspace_id, actor_type, actor_id, action,
        resource_type, resource_id, correlation_id, after_summary, created_at)
        VALUES (gen_random_uuid(), $1, 'SERVICE', $2, 'DIRECT_IMAGE_INSPECTION_RECORDED',
          'DIRECT_IMAGE_ACQUISITION', $3, $4, $5::jsonb, $6)`, [
        input.report.workspaceId, input.actorId, input.report.ingestionId, input.correlationId,
        JSON.stringify({ report: input.report, reportObject: input.reportObject }), input.report.inspectedAt,
      ]);
      await client.query("COMMIT");
      return "RECORDED";
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original */ }
      throw error;
    } finally { client.release(); }
  }
}
