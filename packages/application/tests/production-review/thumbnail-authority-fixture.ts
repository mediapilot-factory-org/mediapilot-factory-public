import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";


import {
  canonicalDirectImageEvidenceV1,
  createAssetGcObjectV1,
  createDirectUserUploadRightsPolicyV1,
  publishRightsPolicyV1,
  rehydrateDirectUserUploadRightsEvidenceV1,
  validateRightsSourceProfileV1,
  type AssetGcObjectV1,
  type DirectAssetAcquisitionReceiptV1,
  type DirectImageInspectionReportV1,
  type RightsUseContextV1,
} from "@mediapilot/domain";
import {
  DirectImageProvisioningError,
  AssetCatalogIntegrityError,
  AssetGcError,
  InspectDirectImageQuarantineBatch,
  ProvisionDirectImageRightsCatalogV1,
  QuarantineDirectImage,
  VerifiedDirectImageAuthorityReader,
  type AssetCatalogVersionV1,
  type DirectImageEvidenceObjectV1,
  type DirectImageProvisioningObjectRegistry,
  type DirectImageQuarantineRepository,
  type ObjectStorageObject,
  type ProductionObjectStorage,
  type ProductionObjectStoragePutIfAbsentRequest,
} from "../../src/index.js";

export const workspaceId = "11111111-1111-4111-8111-111111111111";
export const channelProfileId = "22222222-2222-4222-8222-222222222222";
export const ingestionId = "33333333-3333-4333-8333-333333333333";
export const provisioningId = "44444444-4444-4444-8444-444444444444";
export const correlationId = "55555555-5555-4555-8555-555555555555";
export const useContext: RightsUseContextV1 = {
  platform: "YOUTUBE",
  territory: "FR",
  transformations: ["CROP", "SCALE"],
  attributionApplied: true,
};

export class MemoryQuarantineRepository implements DirectImageQuarantineRepository {
  receipt: DirectAssetAcquisitionReceiptV1 | null = null;
  report: DirectImageInspectionReportV1 | null = null;
  receiptObject: DirectImageEvidenceObjectV1 | null = null;
  reportObject: DirectImageEvidenceObjectV1 | null = null;

  public async findAcquisition() { return this.receipt; }
  public async recordAcquisition(input: { receipt: DirectAssetAcquisitionReceiptV1; receiptObject: DirectImageEvidenceObjectV1 }) {
    if (this.receipt !== null) return { outcome: "REPLAYED" as const, receipt: this.receipt };
    this.receipt = input.receipt;
    this.receiptObject = input.receiptObject;
    return { outcome: "RECORDED" as const, receipt: input.receipt };
  }
  public async listPendingInspections() { return this.receipt !== null && this.report === null ? [this.receipt] : []; }
  public async findInspection() { return this.report; }
  public async recordInspection(input: { report: DirectImageInspectionReportV1; reportObject: DirectImageEvidenceObjectV1 }) {
    this.report = input.report;
    this.reportObject = input.reportObject;
    return "RECORDED" as const;
  }
}

export class MemoryStorage implements ProductionObjectStorage {
  readonly objects = new Map<string, { bytes: Buffer; object: ObjectStorageObject }>();
  failAfterWriteFor: string | null = null;

  public async putIfAbsent(request: ProductionObjectStoragePutIfAbsentRequest) {
    const prior = this.objects.get(request.objectKey);
    if (prior !== undefined) return { outcome: "ALREADY_EXISTS" as const, object: prior.object };
    const chunks: Buffer[] = [];
    for await (const chunk of request.body) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const concurrent = this.objects.get(request.objectKey);
    if (concurrent !== undefined) return { outcome: "ALREADY_EXISTS" as const, object: concurrent.object };
    const object = Object.freeze({
      objectKey: request.objectKey,
      mimeType: request.mimeType,
      sizeBytes: bytes.byteLength,
      sha256: request.sha256,
      metadata: request.metadata,
    });
    this.objects.set(request.objectKey, { bytes, object });
    if (this.failAfterWriteFor !== null && request.objectKey.includes(this.failAfterWriteFor)) {
      this.failAfterWriteFor = null;
      throw new Error("simulated unknown storage result");
    }
    return { outcome: "CREATED" as const, object };
  }
  public async head(key: string) {
    const found = this.objects.get(key);
    return found === undefined ? { exists: false as const } : { exists: true as const, object: found.object };
  }
  public async download(key: string) {
    const found = this.objects.get(key);
    if (found === undefined) throw new Error("missing");
    return Readable.from([found.bytes]);
  }
  public async verifyObject(expected: Parameters<ProductionObjectStorage["verifyObject"]>[0]) {
    const found = this.objects.get(expected.objectKey);
    const physicalSha = found === undefined ? null : createHash("sha256").update(found.bytes).digest("hex");
    if (
      found === undefined || found.bytes.byteLength !== expected.sizeBytes || physicalSha !== expected.sha256 ||
      found.object.mimeType !== expected.mimeType || found.object.sizeBytes !== expected.sizeBytes ||
      found.object.sha256 !== expected.sha256 || found.object.metadata.sha256 !== expected.sha256 ||
      found.object.metadata["artifact-id"] !== expected.artifactId ||
      found.object.metadata["generation-key"] !== expected.generationKey
    ) throw new Error("integrity mismatch");
    return found.object;
  }
  public async delete(key: string) { this.objects.delete(key); }
}

export class MemoryRegistry implements DirectImageProvisioningObjectRegistry {
  readonly objects = new Map<string, AssetGcObjectV1>();
  failKindOnce: AssetGcObjectV1["kind"] | null = null;

  private key(workspace: string, objectId: string) { return `${workspace}:${objectId}`; }
  public async findRegisteredObject(input: { workspaceId: string; objectId: string }) {
    return this.objects.get(this.key(input.workspaceId, input.objectId)) ?? null;
  }
  public async registerObject(candidate: AssetGcObjectV1) {
    if (this.failKindOnce === candidate.kind) {
      this.failKindOnce = null;
      throw new Error("simulated PostgreSQL failure");
    }
    const key = this.key(candidate.workspaceId, candidate.objectId);
    const existing = this.objects.get(key);
    if (existing !== undefined) {
      if (existing.contentHash !== candidate.contentHash) throw new AssetGcError("ASSET_GC_INTEGRITY_CONFLICT", "divergent GC object");
      return "REPLAYED" as const;
    }
    this.objects.set(key, candidate);
    return "RECORDED" as const;
  }
}

export class MemoryCatalog {
  version: AssetCatalogVersionV1 | null = null;
  calls = 0;
  failOnce = false;
  constructor(private readonly registry: MemoryRegistry) {}
  public async findExactProvisionedVersion() { return this.version; }
  public async recordKnownVersion(input: AssetCatalogVersionV1) {
    this.calls += 1;
    if (this.failOnce) { this.failOnce = false; throw new Error("simulated catalog failure"); }
    const evidence = [...this.registry.objects.values()].some((item) => item.kind === "RIGHTS_EVIDENCE");
    const original = [...this.registry.objects.values()].some((item) => item.kind === "ORIGINAL");
    if (!evidence || !original) throw new Error("catalog barrier violated");
    if (this.version !== null) {
      const { rightsDecisions: prior, ...left } = this.version;
      const { rightsDecisions: incoming, ...right } = input;
      assert.deepEqual(left, right);
      const merged = [...prior];
      for (const decision of incoming) {
        const existing = merged.find((item) => item.decisionId === decision.decisionId);
        if (existing) assert.deepEqual(existing, decision); else merged.push(decision);
      }
      this.version = { ...input, rightsDecisions: merged };
    } else this.version = input;
  }
}

function gc(input: Readonly<{
  objectId: string;
  kind: "QUARANTINE" | "INGESTION_STAGING";
  assetVersionId: string;
  object: DirectImageEvidenceObjectV1;
  registeredAt: string;
}>): AssetGcObjectV1 {
  return createAssetGcObjectV1({
    schemaVersion: "asset-gc-object.v1",
    objectId: input.objectId,
    workspaceId,
    kind: input.kind,
    status: "ACTIVE",
    assetId: null,
    assetVersionId: input.assetVersionId,
    derivativeId: null,
    parentObjectId: null,
    canonicalObjectId: null,
    objectKey: input.object.objectKey,
    sha256: input.object.sha256,
    sizeBytes: input.object.sizeBytes,
    reproducible: false,
    registeredAt: input.registeredAt,
    terminalAt: null,
    deletedAt: null,
  });
}

export async function setup() {
  const storage = new MemoryStorage();
  const quarantineRepository = new MemoryQuarantineRepository();
  await new QuarantineDirectImage(
    quarantineRepository,
    storage,
    () => new Date("2026-08-31T08:00:00.000Z"),
  ).execute({
    workspaceId,
    ingestionId,
    acquisitionKind: "USER_UPLOAD",
    actor: { type: "USER", id: "uploader" },
    correlationId,
    bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9NwAAAABJRU5ErkJggg==", "base64"),
  });
  await new InspectDirectImageQuarantineBatch(
    quarantineRepository,
    storage,
    {
      async checkReadiness() {},
      async inspect() {
        return {
          detectedMimeType: "image/png" as const,
          parserStatus: "VALID" as const,
          dimensions: { width: 64, height: 32 },
          flags: {
            activeContentDetected: false,
            archiveDetected: false,
            encryptedContentDetected: false,
            polyglotDetected: false,
            trailingDataDetected: false,
          },
          malware: { status: "CLEAN" as const, engineVersion: "clamav-1", signaturesVersion: "sig-1" },
          reasons: [],
          inspectorVersion: "direct-image-inspector-v1",
        };
      },
    },
    () => new Date("2026-08-31T08:01:00.000Z"),
  ).execute();
  const receipt = quarantineRepository.receipt!;
  const report = quarantineRepository.report!;
  const registry = new MemoryRegistry();
  for (const object of [
    gc({ objectId: `direct-image-quarantine-${ingestionId}`, kind: "QUARANTINE", assetVersionId: receipt.assetVersionId, object: receipt.quarantineObject, registeredAt: receipt.completedAt }),
    gc({ objectId: `direct-image-acquisition-${ingestionId}`, kind: "INGESTION_STAGING", assetVersionId: receipt.assetVersionId, object: quarantineRepository.receiptObject!, registeredAt: receipt.completedAt }),
    gc({ objectId: `direct-image-inspection-${ingestionId}`, kind: "INGESTION_STAGING", assetVersionId: receipt.assetVersionId, object: quarantineRepository.reportObject!, registeredAt: report.inspectedAt }),
  ]) registry.objects.set(`${workspaceId}:${object.objectId}`, object);
  const catalog = new MemoryCatalog(registry);
  let clockCalls = 0;
  const provision = new ProvisionDirectImageRightsCatalogV1(
    storage,
    registry,
    catalog,
    useContext,
    () => new Date(`2026-08-31T09:0${clockCalls++}:00.000Z`),
  );
  return { storage, registry, catalog, provision, quarantineRepository, get clockCalls() { return clockCalls; } };
}

export function parentRequest(overrides: Partial<Parameters<ProvisionDirectImageRightsCatalogV1["execute"]>[0]> = {}) {
  return {
    workspaceId,
    channelProfileId,
    ingestionId,
    provisioningId,
    actorId: "owner",
    correlationId,
    title: "City visual",
    tags: ["city", "urban"],
    entities: ["fact-city"],
    author: "Real Creator",
    rightsDeclaration: {
      basis: "UPLOADER_IS_RIGHTSHOLDER" as const,
      rightsHolder: "Real Creator",
      authorizationReference: null,
      accepted: true as const,
      perpetual: true,
      validUntil: null,
      restrictions: [{ key: "TERRITORY", value: "FR" }],
    },
    useContext,
    ...overrides,
  };
}
