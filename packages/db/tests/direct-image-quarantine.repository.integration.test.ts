import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { canonicalDirectImageEvidenceV1, createDirectAssetAcquisitionReceiptV1, createDirectImageInspectionReportV1 } from "@mediapilot/domain";
import { PostgresAssetGcRepository, PostgresDirectImageQuarantineRepository, createDatabasePool } from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" || process.env.MEDIAPILOT_DB_SEED !== "1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) throw new Error("Direct IMAGE quarantine integration requires disposable test PostgreSQL.");
const baseDatabaseUrl = databaseUrl;
const dedicatedDatabaseName = `direct_image_quarantine_${process.pid}_test`;

function databaseUrlFor(databaseName: string): string {
  const url = new URL(baseDatabaseUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

async function withAdmin<T>(operation: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseUrlFor("postgres") });
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function dropDedicatedDatabase(): Promise<void> {
  await withAdmin(async (client) => {
    await client.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [dedicatedDatabaseName],
    );
    await client.query(`DROP DATABASE IF EXISTS "${dedicatedDatabaseName}"`);
  });
}

let pool: ReturnType<typeof createDatabasePool>;
let repository: PostgresDirectImageQuarantineRepository;

test.before(async () => {
  await dropDedicatedDatabase();
  await withAdmin(async (client) => {
    await client.query(`CREATE DATABASE "${dedicatedDatabaseName}"`);
  });
  const dedicatedDatabaseUrl = databaseUrlFor(dedicatedDatabaseName);
  await runMigrations({ connectionString: dedicatedDatabaseUrl, direction: "up" });
  await seedPilotProfile({ connectionString: dedicatedDatabaseUrl });
  pool = createDatabasePool({ connectionString: dedicatedDatabaseUrl });
  repository = new PostgresDirectImageQuarantineRepository(pool);
});

test.after(async () => {
  if (pool !== undefined) await pool.end();
  await dropDedicatedDatabase();
});

test("atomically registers quarantine, canonical evidence, and audit with exact replay", async () => {
  const workspaceId = PILOT_FIXTURES.workspace.id; const ingestionId = randomUUID(); const assetVersionId = `direct-image-v1-${ingestionId}`; const at = "2026-08-29T10:00:00.000Z";
  const receipt = createDirectAssetAcquisitionReceiptV1({ schemaVersion: "direct-asset-acquisition-receipt.v1", ingestionId, workspaceId, assetVersionId, assetType: "IMAGE", acquisitionKind: "USER_UPLOAD", actor: { type: "USER", id: PILOT_FIXTURES.owner.id }, quarantineObject: { objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/image`, sha256: "a".repeat(64), sizeBytes: 100 }, createdAt: at, completedAt: at });
  const receiptObject = { objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`, sha256: "b".repeat(64), sizeBytes: 200 };
  assert.equal((await repository.recordAcquisition({ receipt, receiptObject, correlationId: randomUUID() })).outcome, "RECORDED");
  assert.equal((await repository.recordAcquisition({ receipt, receiptObject, correlationId: randomUUID() })).outcome, "REPLAYED");
  assert.equal((await repository.findAcquisition({ workspaceId, ingestionId }))?.contentHash, receipt.contentHash);
  const gc = await pool.query<{ object_kind: string }>("SELECT object_kind FROM asset_gc_objects WHERE workspace_id=$1 AND asset_version_id=$2 ORDER BY object_kind", [workspaceId, assetVersionId]);
  assert.deepEqual(gc.rows.map(row => row.object_kind), ["INGESTION_STAGING", "QUARANTINE"]);
  const report = createDirectImageInspectionReportV1({ schemaVersion: "direct-image-inspection-report.v1", ingestionId, workspaceId, assetVersionId, quarantineObject: receipt.quarantineObject, status: "FAILED", detectedMimeType: null, parserStatus: "INVALID", dimensions: null, flags: { activeContentDetected: false, archiveDetected: false, encryptedContentDetected: false, polyglotDetected: false, trailingDataDetected: false }, malware: { status: "SUSPECTED", engineVersion: "1.4.6", signaturesVersion: null }, reasons: ["MALWARE_SUSPECTED"], inspectorVersion: "integration", inspectedAt: "2026-08-29T10:01:00.000Z" });
  const reportObject = { objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json`, sha256: "c".repeat(64), sizeBytes: 300 };
  assert.equal(await repository.recordInspection({ report, reportObject, correlationId: randomUUID(), actorId: "direct-image-inspection-worker" }), "RECORDED");
  assert.equal((await repository.findInspection({ workspaceId, ingestionId }))?.contentHash, report.contentHash);
  const audits = await pool.query<{ action: string }>("SELECT action FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2 ORDER BY action", [workspaceId, ingestionId]);
  assert.deepEqual(audits.rows.map(row => row.action), ["DIRECT_IMAGE_INSPECTION_RECORDED", "DIRECT_IMAGE_QUARANTINE_RECORDED"]);
  const gcRepository = new PostgresAssetGcRepository(pool);
  const cutoffAt = "2026-09-05T10:00:00.000Z";
  const preview = await gcRepository.readSection7Snapshots({ workspaceId, cutoffAt, limit: 100 });
  const fact = preview.evidence.find((item) => item.objectId === `direct-image-quarantine-${ingestionId}`);
  const snapshot = preview.snapshots.find((item) => item.object.objectId === `direct-image-quarantine-${ingestionId}`);
  assert.equal(fact?.objectContentHash, snapshot?.object.contentHash);
  assert.deepEqual(fact?.facts, { category: "NEVER_RETAINED_MEDIA", confirmedNeverRetainedAt: cutoffAt });
  assert.equal(snapshot?.object.status, "ACTIVE");
});

test("replays the exact quarantined video observation without a catalog or rights effect", async () => {
  const workspaceId = PILOT_FIXTURES.workspace.id;
  const ingestionId = randomUUID();
  const assetVersionId = `direct-image-v1-${ingestionId}`;
  const at = "2026-08-29T10:00:00.000Z";
  const bytes = readFileSync(new URL("../../../docs/evidence/s9-001/template-only.mp4", import.meta.url));
  const quarantineObject = {
    objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/image`,
    sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length,
  };
  const receipt = createDirectAssetAcquisitionReceiptV1({
    schemaVersion: "direct-asset-acquisition-receipt.v1", ingestionId, workspaceId, assetVersionId,
    assetType: "IMAGE", acquisitionKind: "USER_UPLOAD", actor: { type: "USER", id: PILOT_FIXTURES.owner.id },
    quarantineObject, createdAt: at, completedAt: at,
  });
  const sha = (value: string) => createHash("sha256").update(value).digest("hex");
  const receiptBytes = canonicalDirectImageEvidenceV1(receipt);
  await repository.recordAcquisition({
    receipt, correlationId: randomUUID(), receiptObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`,
      sha256: sha(receiptBytes), sizeBytes: Buffer.byteLength(receiptBytes),
    },
  });
  const report = createDirectImageInspectionReportV1({
    schemaVersion: "direct-image-inspection-report.v1", ingestionId, workspaceId, assetVersionId, quarantineObject,
    status: "FAILED", detectedMimeType: null, parserStatus: "INVALID", dimensions: null,
    flags: {
      activeContentDetected: false, archiveDetected: false, encryptedContentDetected: false,
      polyglotDetected: false, trailingDataDetected: false,
    },
    malware: { status: "CLEAN", engineVersion: "integration-fixture", signaturesVersion: null },
    reasons: ["UNSUPPORTED_IMAGE_FORMAT"], inspectorVersion: "integration", inspectedAt: at,
    videoProbe: {
      schemaVersion: "quarantine-video-probe.v1", mimeType: "video/mp4", codec: "h264", streamIndex: 0,
      width: 1920, height: 1080, timeBaseNumerator: 1, timeBaseDenominator: 90000,
      durationTicks: 90000, decodedFrames: 30,
    },
  });
  const document = canonicalDirectImageEvidenceV1(report);
  const inspection = {
    report, correlationId: randomUUID(), actorId: "direct-image-inspection-worker",
    reportObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json`,
      sha256: sha(document), sizeBytes: Buffer.byteLength(document),
    },
  };
  assert.equal(await repository.recordInspection(inspection), "RECORDED");
  assert.equal(await repository.recordInspection(inspection), "REPLAYED");
  assert.deepEqual(await repository.findInspection({ workspaceId, ingestionId }), report);
  const preview = await new PostgresAssetGcRepository(pool).readSection7Snapshots({
    workspaceId, cutoffAt: "2026-09-10T10:00:00.000Z", limit: 100,
  });
  assert.equal(preview.evidence.some((item) => item.objectId === `direct-image-quarantine-${ingestionId}`), false);
  const catalog = await pool.query("SELECT 1 FROM asset_catalog_versions WHERE workspace_id=$1 AND asset_version_id=$2", [workspaceId, assetVersionId]);
  assert.equal(catalog.rowCount, 0);
  const gc = await pool.query<{ object_kind: string }>(
    "SELECT object_kind FROM asset_gc_objects WHERE workspace_id=$1 AND asset_version_id=$2 ORDER BY object_kind",
    [workspaceId, assetVersionId],
  );
  assert.deepEqual(gc.rows.map((row) => row.object_kind), ["INGESTION_STAGING", "INGESTION_STAGING", "QUARANTINE"]);
});

test("selects the next quarantine receipt while a previous inspection is deferred", async () => {
  const workspaceId = PILOT_FIXTURES.workspace.id;
  const makeReceipt = (ingestionId: string, at: string) => createDirectAssetAcquisitionReceiptV1({
    schemaVersion: "direct-asset-acquisition-receipt.v1", ingestionId, workspaceId,
    assetVersionId: `direct-image-v1-${ingestionId}`, assetType: "IMAGE", acquisitionKind: "USER_UPLOAD",
    actor: { type: "USER", id: PILOT_FIXTURES.owner.id },
    quarantineObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/image`,
      sha256: "a".repeat(64), sizeBytes: 100,
    },
    createdAt: at, completedAt: at,
  });
  const first = makeReceipt(randomUUID(), "2026-08-29T11:00:00.000Z");
  const second = makeReceipt(randomUUID(), "2026-08-29T11:00:01.000Z");
  for (const receipt of [first, second]) {
    const bytes = Buffer.from(canonicalDirectImageEvidenceV1(receipt));
    await repository.recordAcquisition({
      receipt, correlationId: randomUUID(), receiptObject: {
        objectKey: `workspaces/${workspaceId}/quarantine/${receipt.ingestionId}/acquisition-receipt.v1.json`,
        sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length,
      },
    });
  }
  assert.deepEqual((await repository.listPendingInspections(1)).map((item) => item.ingestionId), [first.ingestionId]);
  assert.deepEqual((await repository.listPendingInspections(1, first)).map((item) => item.ingestionId), [second.ingestionId]);
  assert.deepEqual(await repository.listPendingInspections(1, second), []);
});
