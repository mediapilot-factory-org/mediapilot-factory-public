import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import {
  canonicalDirectImageEvidenceV1,
  createDirectAssetAcquisitionReceiptV1,
  createDirectImageInspectionReportV1,
  directImageMaximumBytesV1,
  rehydrateDirectImageInspectionReportV1,
  type DirectAssetAcquisitionKindV1,
  type DirectAssetAcquisitionReceiptV1,
  type DirectImageInspectionReportV1,
  type QuarantineVideoProbeV1,
  type DirectImageMimeTypeV1,
} from "@mediapilot/domain";

import {
  createProductionObjectStoragePutIfAbsentRequest,
  type ProductionObjectStorage,
} from "../object-storage/object-storage.js";

export const directImageQuarantineErrorCodes = Object.freeze([
  "DIRECT_IMAGE_INPUT_INVALID",
  "DIRECT_IMAGE_TOO_LARGE",
  "DIRECT_IMAGE_REPLAY_CONFLICT",
  "DIRECT_IMAGE_OBJECT_INTEGRITY_MISMATCH",
  "DIRECT_IMAGE_SCANNER_UNAVAILABLE",
  "DIRECT_VIDEO_INSPECTION_DEFERRED",
] as const);
export type DirectImageQuarantineErrorCode = (typeof directImageQuarantineErrorCodes)[number];

export class DirectImageQuarantineError extends Error {
  public constructor(public readonly code: DirectImageQuarantineErrorCode, message: string) {
    super(message);
    this.name = "DirectImageQuarantineError";
  }
}

export interface DirectImageEvidenceObjectV1 {
  readonly objectKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

type InspectionCursor = Pick<DirectAssetAcquisitionReceiptV1, "completedAt" | "workspaceId" | "ingestionId">;

export interface DirectImageQuarantineRepository {
  findAcquisition(input: Readonly<{ workspaceId: string; ingestionId: string }>): Promise<DirectAssetAcquisitionReceiptV1 | null>;
  recordAcquisition(input: Readonly<{
    receipt: DirectAssetAcquisitionReceiptV1;
    receiptObject: DirectImageEvidenceObjectV1;
    correlationId: string;
  }>): Promise<Readonly<{ outcome: "RECORDED" | "REPLAYED"; receipt: DirectAssetAcquisitionReceiptV1 }>>;
  listPendingInspections(limit: number, after?: InspectionCursor): Promise<readonly DirectAssetAcquisitionReceiptV1[]>;
  findInspection(input: Readonly<{ workspaceId: string; ingestionId: string }>): Promise<DirectImageInspectionReportV1 | null>;
  recordInspection(input: Readonly<{
    report: DirectImageInspectionReportV1;
    reportObject: DirectImageEvidenceObjectV1;
    correlationId: string;
    actorId: string;
  }>): Promise<"RECORDED" | "REPLAYED">;
}

export interface DirectImageInspectionObservationV1 {
  readonly detectedMimeType: DirectImageMimeTypeV1 | null;
  readonly parserStatus: "VALID" | "AMBIGUOUS" | "INVALID";
  readonly dimensions: Readonly<{ width: number; height: number }> | null;
  readonly flags: Readonly<{
    activeContentDetected: boolean;
    archiveDetected: boolean;
    encryptedContentDetected: boolean;
    polyglotDetected: boolean;
    trailingDataDetected: boolean;
  }>;
  readonly malware: Readonly<{
    status: "CLEAN" | "SUSPECTED" | "UNAVAILABLE";
    engineVersion: string | null;
    signaturesVersion: string | null;
  }>;
  readonly reasons: readonly string[];
  readonly inspectorVersion: string;
  readonly videoProbe?: QuarantineVideoProbeV1;
}

export interface DirectImageInspector {
  inspect(bytes: Uint8Array): Promise<DirectImageInspectionObservationV1>;
  checkReadiness(): Promise<void>;
}

function invalid(code: DirectImageQuarantineErrorCode, message: string): never {
  throw new DirectImageQuarantineError(code, message);
}

function boundedIdentity(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value)) {
    return invalid("DIRECT_IMAGE_INPUT_INVALID", `${field} must be a canonical bounded identity.`);
  }
  return value;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function deterministicAssetVersionId(workspaceId: string, ingestionId: string): string {
  return `direct-image-v1-${createHash("sha256").update(`${workspaceId}:${ingestionId}`).digest("hex").slice(0, 32)}`;
}

async function readBounded(stream: Readable, maximum: number, description = "Stored evidence"): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += bytes.byteLength;
    if (size > maximum) return invalid("DIRECT_IMAGE_OBJECT_INTEGRITY_MISMATCH", `${description} exceeds its immutable bound.`);
    chunks.push(bytes);
  }
  return Uint8Array.from(Buffer.concat(chunks));
}

async function putCanonicalObject(
  storage: ProductionObjectStorage,
  input: Readonly<{
    objectKey: string; bytes: Uint8Array; mimeType: string; sha256: string;
    artifactId: string; generationKey: string;
  }>,
): Promise<void> {
  const request = () => createProductionObjectStoragePutIfAbsentRequest({ objectKey: input.objectKey,
    body: Readable.from([Buffer.from(input.bytes)]), mimeType: input.mimeType, sizeBytes: input.bytes.byteLength,
    sha256: input.sha256, metadata: { "artifact-id": input.artifactId, "generation-key": input.generationKey, sha256: input.sha256 } });
  try { await storage.putIfAbsent(request()); }
  catch (error) {
    const reconciled = await storage.head(input.objectKey);
    if (!reconciled.exists || reconciled.object.mimeType !== input.mimeType || reconciled.object.sizeBytes !== input.bytes.byteLength ||
        reconciled.object.sha256 !== input.sha256 || reconciled.object.metadata["artifact-id"] !== input.artifactId ||
        reconciled.object.metadata["generation-key"] !== input.generationKey) throw error;
  }
  await storage.verifyObject({
    objectKey: input.objectKey, mimeType: input.mimeType, sizeBytes: input.bytes.byteLength,
    sha256: input.sha256, artifactId: input.artifactId, generationKey: input.generationKey,
  });
}

function receiptEvidence(receipt: DirectAssetAcquisitionReceiptV1): Readonly<{ bytes: Uint8Array; object: DirectImageEvidenceObjectV1 }> {
  const bytes = Buffer.from(canonicalDirectImageEvidenceV1(receipt), "utf8");
  return Object.freeze({ bytes, object: Object.freeze({
    objectKey: `workspaces/${receipt.workspaceId}/quarantine/${receipt.ingestionId}/acquisition-receipt.v1.json`,
    sha256: sha256(bytes), sizeBytes: bytes.byteLength,
  }) });
}

const directImageInspectionReportMaximumBytesV1 = 65_536;

function inspectionReportObjectKey(receipt: DirectAssetAcquisitionReceiptV1): string {
  return `workspaces/${receipt.workspaceId}/quarantine/${receipt.ingestionId}/inspection-report.v1.json`;
}

function sameQuarantineObject(
  left: DirectImageInspectionReportV1["quarantineObject"],
  right: DirectAssetAcquisitionReceiptV1["quarantineObject"],
): boolean {
  return left.objectKey === right.objectKey && left.sha256 === right.sha256 && left.sizeBytes === right.sizeBytes;
}

async function reconcileInspectionReport(
  repository: DirectImageQuarantineRepository,
  storage: ProductionObjectStorage,
  receipt: DirectAssetAcquisitionReceiptV1,
): Promise<boolean> {
  const objectKey = inspectionReportObjectKey(receipt);
  const headed = await storage.head(objectKey);
  if (!headed.exists) return false;
  const object = headed.object;
  if (object.objectKey !== objectKey || object.mimeType !== "application/json" ||
      object.sizeBytes < 1 || object.sizeBytes > directImageInspectionReportMaximumBytesV1 ||
      object.metadata["artifact-id"] !== receipt.assetVersionId ||
      object.metadata["generation-key"] !== `inspection-${receipt.ingestionId}` ||
      object.metadata.sha256 !== object.sha256) {
    return invalid("DIRECT_IMAGE_OBJECT_INTEGRITY_MISMATCH", "Stored inspection report metadata is incompatible with its deterministic authority.");
  }
  const bytes = await readBounded(await storage.download(objectKey), directImageInspectionReportMaximumBytesV1, "Stored inspection report");
  if (bytes.byteLength !== object.sizeBytes || sha256(bytes) !== object.sha256) {
    return invalid("DIRECT_IMAGE_OBJECT_INTEGRITY_MISMATCH", "Stored inspection report bytes do not match their physical identity.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(bytes).toString("utf8")); }
  catch { return invalid("DIRECT_IMAGE_OBJECT_INTEGRITY_MISMATCH", "Stored inspection report is not valid JSON evidence."); }
  let report: DirectImageInspectionReportV1;
  try { report = rehydrateDirectImageInspectionReportV1(parsed as DirectImageInspectionReportV1); }
  catch { return invalid("DIRECT_IMAGE_OBJECT_INTEGRITY_MISMATCH", "Stored inspection report is not valid domain evidence."); }
  if (report.workspaceId !== receipt.workspaceId || report.ingestionId !== receipt.ingestionId ||
      report.assetVersionId !== receipt.assetVersionId || !sameQuarantineObject(report.quarantineObject, receipt.quarantineObject) ||
      !Buffer.from(canonicalDirectImageEvidenceV1(report), "utf8").equals(Buffer.from(bytes))) {
    return invalid("DIRECT_IMAGE_OBJECT_INTEGRITY_MISMATCH", "Stored inspection report does not name the exact quarantined acquisition.");
  }
  await repository.recordInspection({ report, reportObject: { objectKey, sha256: object.sha256, sizeBytes: object.sizeBytes },
    correlationId: deterministicCorrelationId(report.contentHash), actorId: "direct-image-inspection-worker" });
  return true;
}

export class QuarantineDirectImage {
  public constructor(
    private readonly repository: DirectImageQuarantineRepository,
    private readonly storage: ProductionObjectStorage,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async execute(input: Readonly<{
    workspaceId: string; ingestionId: string; acquisitionKind: DirectAssetAcquisitionKindV1;
    actor: Readonly<{ type: "USER" | "SERVICE"; id: string }>;
    correlationId: string; bytes: Uint8Array;
  }>): Promise<Readonly<{ outcome: "RECORDED" | "REPLAYED"; receipt: DirectAssetAcquisitionReceiptV1 }>> {
    const workspaceId = boundedIdentity(input.workspaceId, "workspaceId");
    const ingestionId = boundedIdentity(input.ingestionId, "ingestionId");
    if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength < 1) {
      return invalid("DIRECT_IMAGE_INPUT_INVALID", "A non-empty binary IMAGE body is required.");
    }
    if (input.bytes.byteLength > directImageMaximumBytesV1) {
      return invalid("DIRECT_IMAGE_TOO_LARGE", `IMAGE input exceeds ${directImageMaximumBytesV1} bytes.`);
    }
    const bytes = Uint8Array.from(input.bytes);
    const actualSha256 = sha256(bytes);
    const existing = await this.repository.findAcquisition({ workspaceId, ingestionId });
    if (existing !== null) {
      if (existing.quarantineObject.sha256 !== actualSha256 || existing.quarantineObject.sizeBytes !== bytes.byteLength ||
          existing.acquisitionKind !== input.acquisitionKind || existing.actor.type !== input.actor.type || existing.actor.id !== input.actor.id) {
        return invalid("DIRECT_IMAGE_REPLAY_CONFLICT", "The idempotency identity already names different immutable acquisition evidence.");
      }
      await this.storage.verifyObject({ objectKey: existing.quarantineObject.objectKey, mimeType: "application/octet-stream",
        sizeBytes: existing.quarantineObject.sizeBytes, sha256: existing.quarantineObject.sha256,
        artifactId: existing.assetVersionId, generationKey: `quarantine-${ingestionId}` });
      const evidence = receiptEvidence(existing);
      await putCanonicalObject(this.storage, { ...evidence.object, bytes: evidence.bytes, mimeType: "application/json",
        artifactId: existing.assetVersionId, generationKey: `acquisition-${ingestionId}` });
      return Object.freeze({ outcome: "REPLAYED", receipt: existing });
    }
    const assetVersionId = deterministicAssetVersionId(workspaceId, ingestionId);
    const objectKey = `workspaces/${workspaceId}/quarantine/${ingestionId}/image`;
    await putCanonicalObject(this.storage, {
      objectKey, bytes, mimeType: "application/octet-stream", sha256: actualSha256,
      artifactId: assetVersionId, generationKey: `quarantine-${ingestionId}`,
    });
    const completedAt = this.now().toISOString();
    const receipt = createDirectAssetAcquisitionReceiptV1({
      schemaVersion: "direct-asset-acquisition-receipt.v1", ingestionId, workspaceId, assetVersionId,
      assetType: "IMAGE", acquisitionKind: input.acquisitionKind, actor: input.actor,
      quarantineObject: { objectKey, sha256: actualSha256, sizeBytes: bytes.byteLength },
      createdAt: completedAt, completedAt,
    });
    const candidateEvidence = receiptEvidence(receipt);
    const recorded = await this.repository.recordAcquisition({ receipt, receiptObject: candidateEvidence.object, correlationId: input.correlationId });
    const evidence = receiptEvidence(recorded.receipt);
    await putCanonicalObject(this.storage, { ...evidence.object, bytes: evidence.bytes, mimeType: "application/json",
      artifactId: recorded.receipt.assetVersionId, generationKey: `acquisition-${ingestionId}` });
    return recorded;
  }
}

export class InspectDirectImageQuarantineBatch {
  private cursor: InspectionCursor | undefined;

  public constructor(
    private readonly repository: DirectImageQuarantineRepository,
    private readonly storage: ProductionObjectStorage,
    private readonly inspector: DirectImageInspector,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async execute(limit = 2): Promise<Readonly<{ selectedCount: number; inspectedCount: number; failures: readonly string[] }>> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) return invalid("DIRECT_IMAGE_INPUT_INVALID", "Inspection batch limit is invalid.");
    const receipts = await this.repository.listPendingInspections(limit, this.cursor);
    let inspectedCount = 0;
    let deferred = false;
    const failures: string[] = [];
    for (const receipt of receipts) {
      try {
        if (await this.repository.findInspection(receipt) !== null) continue;
        const acquisitionEvidence = receiptEvidence(receipt);
        await putCanonicalObject(this.storage, { ...acquisitionEvidence.object, bytes: acquisitionEvidence.bytes,
          mimeType: "application/json", artifactId: receipt.assetVersionId,
          generationKey: `acquisition-${receipt.ingestionId}` });
        if (await reconcileInspectionReport(this.repository, this.storage, receipt)) {
          inspectedCount += 1;
          continue;
        }
        const stream = await this.storage.download(receipt.quarantineObject.objectKey);
        const bytes = await readBounded(stream, receipt.quarantineObject.sizeBytes, "Stored quarantine bytes");
        if (bytes.byteLength !== receipt.quarantineObject.sizeBytes || sha256(bytes) !== receipt.quarantineObject.sha256) {
          return invalid("DIRECT_IMAGE_OBJECT_INTEGRITY_MISMATCH", "Downloaded quarantine bytes do not match their acquisition receipt.");
        }
        const observation = await this.inspector.inspect(bytes);
        if (observation.malware.status === "UNAVAILABLE") {
          return invalid("DIRECT_IMAGE_SCANNER_UNAVAILABLE", "Malware scanner authority is unavailable; the acquisition remains quarantined and retryable.");
        }
        const pass = observation.parserStatus === "VALID" && observation.detectedMimeType !== null && observation.dimensions !== null &&
          observation.malware.status === "CLEAN" && Object.values(observation.flags).every((flag) => flag === false) && observation.reasons.length === 0;
        const report = createDirectImageInspectionReportV1({
          schemaVersion: "direct-image-inspection-report.v1", ingestionId: receipt.ingestionId,
          workspaceId: receipt.workspaceId, assetVersionId: receipt.assetVersionId,
          quarantineObject: receipt.quarantineObject, status: pass ? "PASSED" : "FAILED", ...observation,
          inspectedAt: this.now().toISOString(),
        });
        const reportBytes = Buffer.from(canonicalDirectImageEvidenceV1(report), "utf8");
        const reportObject = Object.freeze({
          objectKey: inspectionReportObjectKey(receipt),
          sha256: sha256(reportBytes), sizeBytes: reportBytes.byteLength,
        });
        await putCanonicalObject(this.storage, {
          ...reportObject, bytes: reportBytes, mimeType: "application/json", artifactId: receipt.assetVersionId,
          generationKey: `inspection-${receipt.ingestionId}`,
        });
        await this.repository.recordInspection({ report, reportObject,
          correlationId: deterministicCorrelationId(report.contentHash), actorId: "direct-image-inspection-worker" });
        inspectedCount += 1;
      } catch (error) {
        if (error instanceof DirectImageQuarantineError && error.code === "DIRECT_VIDEO_INSPECTION_DEFERRED") deferred = true;
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`workspaceId=${receipt.workspaceId} ingestionId=${receipt.ingestionId} assetVersionId=${receipt.assetVersionId}: ${message}`);
      }
    }
    // Scan past a deferred probe on the next poll and wrap when the tail has been visited.
    this.cursor = this.cursor !== undefined || deferred ? receipts.at(-1) : undefined;
    return Object.freeze({ selectedCount: receipts.length, inspectedCount, failures: Object.freeze(failures) });
  }
}

function deterministicCorrelationId(hash: string): string {
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
