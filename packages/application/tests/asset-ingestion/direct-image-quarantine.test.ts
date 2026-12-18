import { readFileSync } from "node:fs";
import { rehydrateDirectImageInspectionReportV1 } from "@mediapilot/domain";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Readable } from "node:stream";

import type { DirectAssetAcquisitionReceiptV1, DirectImageInspectionReportV1 } from "@mediapilot/domain";
import {
  DirectImageQuarantineError,
  InspectDirectImageQuarantineBatch,
  QuarantineDirectImage,
  type DirectImageEvidenceObjectV1,
  type DirectImageQuarantineRepository,
  type ObjectStorageObject,
  type ProductionObjectStorage,
  type ProductionObjectStoragePutIfAbsentRequest,
} from "../../src/index.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const ingestionId = "22222222-2222-4222-8222-222222222222";
const correlationId = "33333333-3333-4333-8333-333333333333";
class MemoryRepository implements DirectImageQuarantineRepository {
  receipt: DirectAssetAcquisitionReceiptV1 | null = null; report: DirectImageInspectionReportV1 | null = null;
  failInspectionWrites = 0; inspectionWriteCalls = 0;
  public async findAcquisition() { return this.receipt; }
  public async recordAcquisition(input: { receipt: DirectAssetAcquisitionReceiptV1 }) { if (this.receipt !== null) return { outcome: "REPLAYED" as const, receipt: this.receipt }; this.receipt = input.receipt; return { outcome: "RECORDED" as const, receipt: input.receipt }; }
  public async listPendingInspections() { return this.receipt !== null && this.report === null ? [this.receipt] : []; }
  public async findInspection() { return this.report; }
  public async recordInspection(input: { report: DirectImageInspectionReportV1; reportObject: DirectImageEvidenceObjectV1; correlationId: string; actorId: string }) {
    this.inspectionWriteCalls += 1;
    if (this.failInspectionWrites > 0) { this.failInspectionWrites -= 1; throw new Error("simulated PostgreSQL failure"); }
    this.report = input.report; return "RECORDED" as const;
  }
}
class MemoryStorage implements ProductionObjectStorage {
  readonly objects = new Map<string, { bytes: Buffer; object: ObjectStorageObject }>();
  failAfterFirstWrite = false;
  public async putIfAbsent(request: ProductionObjectStoragePutIfAbsentRequest) {
    const prior = this.objects.get(request.objectKey);
    if (prior !== undefined) return { outcome: "ALREADY_EXISTS" as const, object: prior.object };
    const chunks: Buffer[] = []; for await (const chunk of request.body) chunks.push(Buffer.from(chunk)); const bytes = Buffer.concat(chunks);
    const object = Object.freeze({ objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: bytes.byteLength, sha256: request.sha256, metadata: request.metadata });
    this.objects.set(request.objectKey, { bytes, object });
    if (this.failAfterFirstWrite) { this.failAfterFirstWrite = false; throw new Error("uncertain provider result"); }
    return { outcome: "CREATED" as const, object };
  }
  public async head(key: string) { const found = this.objects.get(key); return found === undefined ? { exists: false as const } : { exists: true as const, object: found.object }; }
  public async download(key: string) { const found = this.objects.get(key); if (!found) throw new Error("missing"); return Readable.from([found.bytes]); }
  public async verifyObject(expected: Parameters<ProductionObjectStorage["verifyObject"]>[0]) { const found = this.objects.get(expected.objectKey); const physicalSha256 = found === undefined ? null : createHash("sha256").update(found.bytes).digest("hex"); if (!found || physicalSha256 !== expected.sha256 || found.bytes.byteLength !== expected.sizeBytes || found.object.sha256 !== expected.sha256 || found.object.sizeBytes !== expected.sizeBytes || found.object.mimeType !== expected.mimeType || found.object.metadata["artifact-id"] !== expected.artifactId || found.object.metadata["generation-key"] !== expected.generationKey) throw new Error("integrity"); return found.object; }
  public async delete(key: string) { this.objects.delete(key); }
}
const input = (bytes: Uint8Array) => ({ workspaceId, ingestionId, acquisitionKind: "USER_UPLOAD" as const,
  actor: { type: "USER" as const, id: "actor-1" }, correlationId, bytes });
const recordedReport = (repository: MemoryRepository): DirectImageInspectionReportV1 | null => repository.report;
const observation = (malware: "CLEAN" | "SUSPECTED" | "UNAVAILABLE") => ({
  detectedMimeType: "image/png" as const, parserStatus: "VALID" as const, dimensions: { width: 1, height: 1 },
  flags: { activeContentDetected: false, archiveDetected: false, encryptedContentDetected: false, polyglotDetected: false, trailingDataDetected: false },
  malware: { status: malware, engineVersion: malware === "UNAVAILABLE" ? null : "1.4.6", signaturesVersion: null },
  reasons: malware === "CLEAN" ? [] : [malware === "SUSPECTED" ? "MALWARE_SUSPECTED" : "MALWARE_SCANNER_UNAVAILABLE"], inspectorVersion: "test",
});

test("computes server identity and provides exact/divergent replay semantics", async () => {
  const repository = new MemoryRepository(); const storage = new MemoryStorage();
  const command = new QuarantineDirectImage(repository, storage, () => new Date("2026-08-29T10:00:00.000Z"));
  const first = await command.execute(input(Buffer.from("real image bytes"))); assert.equal(first.outcome, "RECORDED"); assert.equal(first.receipt.quarantineObject.sizeBytes, 16);
  assert.equal((await command.execute(input(Buffer.from("real image bytes")))).outcome, "REPLAYED");
  await assert.rejects(command.execute(input(Buffer.from("different bytes"))), (error: unknown) => error instanceof DirectImageQuarantineError && error.code === "DIRECT_IMAGE_REPLAY_CONFLICT");
});
test("reconciles a prior uncertain S3 effect on retry without overwrite", async () => {
  const repository = new MemoryRepository(); const storage = new MemoryStorage(); storage.failAfterFirstWrite = true;
  const command = new QuarantineDirectImage(repository, storage, () => new Date("2026-08-29T10:00:00.000Z"));
  const reconciled = await command.execute(input(Buffer.from("bytes"))); assert.equal(reconciled.outcome, "RECORDED"); assert.equal(storage.objects.size, 2);
  assert.equal((await command.execute(input(Buffer.from("bytes")))).outcome, "REPLAYED");
});
test("concurrent same identity converges and divergent content conflicts", async () => {
  const repository = new MemoryRepository(); const storage = new MemoryStorage(); const command = new QuarantineDirectImage(repository, storage, () => new Date("2026-08-29T10:00:00.000Z"));
  const same = await Promise.all([command.execute(input(Buffer.from("same"))), command.execute(input(Buffer.from("same")))]);
  assert.equal(same.filter(value => value.outcome === "RECORDED").length, 1);
  await assert.rejects(command.execute(input(Buffer.from("other"))));
});
test("persists terminal fail-closed inspection evidence for suspected malware", async () => {
  const repository = new MemoryRepository(); const storage = new MemoryStorage(); const command = new QuarantineDirectImage(repository, storage, () => new Date("2026-08-29T10:00:00.000Z")); await command.execute(input(Buffer.from("bytes")));
  const batch = new InspectDirectImageQuarantineBatch(repository, storage, { async checkReadiness() {}, async inspect() { return observation("SUSPECTED"); } }, () => new Date("2026-08-29T10:01:00.000Z"));
  assert.equal((await batch.execute()).inspectedCount, 1); assert.equal(repository.report?.status, "FAILED"); assert.equal(repository.report?.malware.status, "SUSPECTED");
});
test("keeps scanner unavailability retryable and later records one canonical CLEAN inspection", async () => {
  const repository = new MemoryRepository(); const storage = new MemoryStorage(); await new QuarantineDirectImage(repository, storage).execute(input(Buffer.from("bytes")));
  let scannerCalls = 0;
  const batch = new InspectDirectImageQuarantineBatch(repository, storage, { async checkReadiness() {}, async inspect() { scannerCalls += 1; return observation(scannerCalls === 1 ? "UNAVAILABLE" : "CLEAN"); } });
  const unavailable = await batch.execute();
  assert.equal(unavailable.inspectedCount, 0); assert.equal(unavailable.failures.length, 1); assert.match(unavailable.failures[0]!, new RegExp(`workspaceId=${workspaceId} ingestionId=${ingestionId}`));
  assert.equal(repository.report, null); assert.equal(storage.objects.has(`workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json`), false);
  const healthy = await batch.execute();
  assert.equal(healthy.inspectedCount, 1); assert.equal(recordedReport(repository)?.status, "PASSED"); assert.equal(recordedReport(repository)?.malware.status, "CLEAN"); assert.equal(scannerCalls, 2);
});
test("reconciles an immutable S3 inspection report after PostgreSQL failure without rescanning", async () => {
  const repository = new MemoryRepository(); const storage = new MemoryStorage(); await new QuarantineDirectImage(repository, storage).execute(input(Buffer.from("bytes")));
  repository.failInspectionWrites = 1; let scannerCalls = 0;
  const batch = new InspectDirectImageQuarantineBatch(repository, storage, { async checkReadiness() {}, async inspect() { scannerCalls += 1; return observation("CLEAN"); } }, () => new Date("2026-08-29T10:01:00.000Z"));
  const failed = await batch.execute(); assert.equal(failed.inspectedCount, 0); assert.equal(failed.failures.length, 1); assert.equal(repository.report, null); assert.equal(scannerCalls, 1);
  const reportKey = `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json`; const originalBytes = Buffer.from(storage.objects.get(reportKey)!.bytes);
  const reconciled = await batch.execute(); assert.equal(reconciled.inspectedCount, 1); assert.equal(reconciled.failures.length, 0); assert.equal(scannerCalls, 1); assert.equal(recordedReport(repository)?.status, "PASSED"); assert.deepEqual(storage.objects.get(reportKey)!.bytes, originalBytes); assert.equal(repository.inspectionWriteCalls, 2);
});
test("repairs missing canonical acquisition receipt evidence from durable authority before inspection", async () => {
  const repository = new MemoryRepository(); const storage = new MemoryStorage(); await new QuarantineDirectImage(repository, storage).execute(input(Buffer.from("bytes")));
  const receiptKey = `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`; storage.objects.delete(receiptKey);
  const batch = new InspectDirectImageQuarantineBatch(repository, storage, { async checkReadiness() {}, async inspect() { return observation("CLEAN"); } });
  assert.equal((await batch.execute()).inspectedCount, 1); assert.equal(storage.objects.has(receiptKey), true); assert.equal(repository.report?.status, "PASSED");
});
test("fails closed on divergent acquisition receipt evidence without invoking the scanner", async () => {
  const repository = new MemoryRepository(); const storage = new MemoryStorage(); await new QuarantineDirectImage(repository, storage).execute(input(Buffer.from("bytes")));
  const receiptKey = `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`; storage.objects.get(receiptKey)!.bytes = Buffer.from("divergent"); let scannerCalls = 0;
  const batch = new InspectDirectImageQuarantineBatch(repository, storage, { async checkReadiness() {}, async inspect() { scannerCalls += 1; return observation("CLEAN"); } });
  const result = await batch.execute(); assert.equal(result.inspectedCount, 0); assert.equal(result.failures.length, 1); assert.equal(scannerCalls, 0); assert.equal(repository.report, null);
});


test("retains a SHA-bound private video probe across a durable report replay while keeping raster admission failed", async () => {
  const repository = new MemoryRepository();
  const storage = new MemoryStorage();
  const bytes = readFileSync(new URL("../../../../docs/evidence/s9-001/template-only.mp4", import.meta.url));
  const upload = await new QuarantineDirectImage(repository, storage).execute(input(bytes));
  repository.failInspectionWrites = 1;
  let probes = 0;
  const videoProbe = {
    schemaVersion: "quarantine-video-probe.v1", mimeType: "video/mp4", codec: "h264", streamIndex: 0,
    width: 1920, height: 1080, timeBaseNumerator: 1, timeBaseDenominator: 90000,
    durationTicks: 90000, decodedFrames: 30,
  } as const;
  const batch = new InspectDirectImageQuarantineBatch(repository, storage, {
    async checkReadiness() {},
    async inspect(inspected) {
      probes++;
      assert.deepEqual(Buffer.from(inspected), bytes);
      return {
        ...observation("CLEAN"), detectedMimeType: null, parserStatus: "INVALID", dimensions: null,
        reasons: ["UNSUPPORTED_IMAGE_FORMAT"], videoProbe,
      };
    },
  });
  assert.equal((await batch.execute()).inspectedCount, 0);
  assert.equal((await batch.execute()).inspectedCount, 1);
  assert.equal(probes, 1);
  const report = recordedReport(repository);
  assert.equal(report?.status, "FAILED");
  assert.equal(report?.detectedMimeType, null);
  assert.equal(report?.quarantineObject.sha256, upload.receipt.quarantineObject.sha256);
  assert.deepEqual(report?.videoProbe, videoProbe);
  assert.equal([...storage.objects.keys()].every((key) => key.startsWith(`workspaces/${workspaceId}/quarantine/${ingestionId}/`)), true);
  assert.throws(() => rehydrateDirectImageInspectionReportV1({
    ...report!, videoProbe: { ...videoProbe, durationTicks: 180000 },
  }), { code: "ASSET_INGESTION_INVALID" });
});

test("moves past a deferred video probe and revisits it after the following receipt completes", async () => {
  const storage = new MemoryStorage();
  const receipts: DirectAssetAcquisitionReceiptV1[] = [];
  const reports = new Map<string, DirectImageInspectionReportV1>();
  const repository: DirectImageQuarantineRepository = {
    async findAcquisition({ ingestionId: id }) { return receipts.find((receipt) => receipt.ingestionId === id) ?? null; },
    async recordAcquisition({ receipt }) { receipts.push(receipt); return { outcome: "RECORDED", receipt }; },
    async listPendingInspections(limit, after) {
      const start = after === undefined ? 0 : receipts.findIndex((receipt) => receipt.ingestionId === after.ingestionId) + 1;
      return receipts.slice(start).filter((receipt) => !reports.has(receipt.ingestionId)).slice(0, limit);
    },
    async findInspection({ ingestionId: id }) { return reports.get(id) ?? null; },
    async recordInspection({ report }) { reports.set(report.ingestionId, report); return "RECORDED"; },
  };
  const command = new QuarantineDirectImage(repository, storage);
  const first = Buffer.from("first quarantine");
  const nextId = "22222222-2222-4222-8222-222222222223";
  await command.execute(input(first));
  await command.execute({ ...input(Buffer.from("following quarantine")), ingestionId: nextId });
  let calls = 0;
  const batch = new InspectDirectImageQuarantineBatch(repository, storage, {
    async checkReadiness() {},
    async inspect(bytes) {
      if (Buffer.from(bytes).equals(first)) {
        if (++calls === 1) throw new DirectImageQuarantineError("DIRECT_VIDEO_INSPECTION_DEFERRED", "runtime unavailable");
        return { ...observation("CLEAN"), detectedMimeType: null, parserStatus: "INVALID", dimensions: null, reasons: ["VIDEO_PROBE_REJECTED"] };
      }
      return observation("CLEAN");
    },
  });
  assert.equal((await batch.execute(1)).inspectedCount, 0);
  assert.equal(reports.size, 0);
  assert.equal((await batch.execute(1)).inspectedCount, 1);
  assert.equal(reports.get(nextId)?.status, "PASSED");
  assert.equal((await batch.execute(1)).inspectedCount, 0);
  assert.equal((await batch.execute(1)).inspectedCount, 1);
  assert.equal(reports.get(ingestionId)?.status, "FAILED");
  assert.equal(calls, 2);
});
