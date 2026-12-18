import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";

import {
  archiveVideoAdmissionAllowsUseV1,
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
  AdmitDirectImagePublicationV1,
  type RecordDirectImagePublicationAdmissionV1,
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

const workspaceId = "11111111-1111-4111-8111-111111111111";
const channelProfileId = "22222222-2222-4222-8222-222222222222";
const ingestionId = "33333333-3333-4333-8333-333333333333";
const provisioningId = "44444444-4444-4444-8444-444444444444";
const correlationId = "55555555-5555-4555-8555-555555555555";
const useContext: RightsUseContextV1 = {
  platform: "YOUTUBE",
  territory: "FR",
  transformations: ["CROP", "SCALE"],
  attributionApplied: true,
};

class MemoryQuarantineRepository implements DirectImageQuarantineRepository {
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

class MemoryStorage implements ProductionObjectStorage {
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

class MemoryRegistry implements DirectImageProvisioningObjectRegistry {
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

class MemoryCatalog {
  version: AssetCatalogVersionV1 | null = null;
  calls = 0;
  failOnce = false;
  failPublicationOnce = false;
  readonly publications = new Map<string, RecordDirectImagePublicationAdmissionV1>();
  readonly publicationIds = new Map<string, string>();
  async findExactProvisionedVersion(input: { workspaceId: string; channelProfileId: string; assetVersionId: string; useContext: RightsUseContextV1 }) {
    const v = this.version;
    return v && v.asset.workspaceId === input.workspaceId && v.assetVersionId === input.assetVersionId &&
      v.rightsDecisions.some(d => d.channelProfileId === input.channelProfileId && JSON.stringify(d.useContext) === JSON.stringify(input.useContext)) ? v : null;
  }
  async recordPublicationAdmission(input: RecordDirectImagePublicationAdmissionV1) {
    if (this.failPublicationOnce) { this.failPublicationOnce = false; throw new Error("uncertain publication commit"); }
    const priorRequest = this.publicationIds.get(input.admissionId);
    if (priorRequest && priorRequest !== input.requestHash) throw new AssetCatalogIntegrityError("admission ID belongs to another request");
    const key = input.decision.decisionId;
    const previous = this.publications.get(key);
    if (previous && JSON.stringify(previous) !== JSON.stringify(input)) throw new AssetCatalogIntegrityError("publication conflict");
    this.publications.set(key, previous ?? input);
    this.publicationIds.set(input.admissionId, input.requestHash);
    return previous ? "REPLAYED" as const : "RECORDED" as const;
  }
  constructor(private readonly registry: MemoryRegistry) {}
  public async recordKnownVersion(input: AssetCatalogVersionV1) {
    this.calls += 1;
    if (this.failOnce) { this.failOnce = false; throw new Error("simulated catalog failure"); }
    const evidence = [...this.registry.objects.values()].some((item) => item.kind === "RIGHTS_EVIDENCE");
    const original = [...this.registry.objects.values()].some((item) => item.kind === "ORIGINAL");
    if (!evidence || !original) throw new Error("catalog barrier violated");
    if (this.version !== null && JSON.stringify(this.version) !== JSON.stringify(input)) throw new AssetCatalogIntegrityError("divergent catalog");
    this.version ??= input;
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

async function setup(video = false) {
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
    bytes: video
      ? readFileSync(new URL("../../../../docs/evidence/s9-001/template-only.mp4", import.meta.url))
      : Buffer.from("physically verified direct image bytes"),
  });
  await new InspectDirectImageQuarantineBatch(
    quarantineRepository,
    storage,
    {
      async checkReadiness() {},
      async inspect() {
        return {
          detectedMimeType: video ? null : "image/png" as const,
          parserStatus: video ? "INVALID" as const : "VALID" as const,
          dimensions: video ? null : { width: 64, height: 32 },
          flags: {
            activeContentDetected: false,
            archiveDetected: false,
            encryptedContentDetected: false,
            polyglotDetected: false,
            trailingDataDetected: false,
          },
          malware: { status: "CLEAN" as const, engineVersion: "clamav-1", signaturesVersion: "sig-1" },
          reasons: video ? ["UNSUPPORTED_IMAGE_FORMAT"] : [],
          inspectorVersion: "direct-image-inspector-v1",
          ...(video ? { videoProbe: {
            schemaVersion: "quarantine-video-probe.v1" as const, mimeType: "video/mp4" as const,
            codec: "h264" as const, streamIndex: 0, width: 1920, height: 1080,
            timeBaseNumerator: 1, timeBaseDenominator: 90000, durationTicks: 90000, decodedFrames: 30,
          } } : {}),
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

function request(overrides: Partial<Parameters<ProvisionDirectImageRightsCatalogV1["execute"]>[0]> = {}) {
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

test("loads direct authority only from canonical S3 bytes plus exact GC identities", async () => {
  const state = await setup();
  const authority = await new VerifiedDirectImageAuthorityReader(state.storage, state.registry).load({ workspaceId, ingestionId });
  assert.equal(authority.receipt.acquisitionKind, "USER_UPLOAD");
  assert.equal(authority.inspectionReport.status, "PASSED");
  assert.equal(authority.inspectionReport.malware.status, "CLEAN");
  state.registry.objects.delete(`${workspaceId}:direct-image-inspection-${ingestionId}`);
  await assert.rejects(
    new VerifiedDirectImageAuthorityReader(state.storage, state.registry).load({ workspaceId, ingestionId }),
    (error: unknown) => error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID",
  );
});

test("provisions durable evidence, independent Rights, ORIGINAL, GC, and catalog in barrier order", async () => {
  const state = await setup();
  const result = await state.provision.execute(request());
  assert.equal(result.outcome, "RECORDED");
  assert.match(result.evidenceSha256, /^[0-9a-f]{64}$/u);
  assert.notEqual(result.searchRightsDecisionId, result.renderPlanFreezeRightsDecisionId);
  assert.equal(state.catalog.version?.ingestionDecision?.status, "APPROVED");
  assert.equal(state.catalog.version?.ingestionDecision?.usable, true);
  assert.deepEqual(state.catalog.version?.rightsDecisions.map((item) => item.usePurpose).sort(), ["RENDER_PLAN_FREEZE", "SEARCH"]);
  assert.equal(state.catalog.version?.rightsDecisions.every((item) => item.decision === "ALLOW"), true);
  assert.equal(state.catalog.version?.asset.metadata.objectKey, result.originalObjectKey);
  assert.equal([...state.registry.objects.values()].some((item) => item.kind === "RIGHTS_EVIDENCE"), true);
  assert.equal([...state.registry.objects.values()].some((item) => item.kind === "ORIGINAL"), true);
});

test("exact replay reuses the winning legal timestamp and canonical transformations", async () => {
  const state = await setup();
  const first = await state.provision.execute(request());
  const firstTimestamp = state.catalog.version!.rightsDecisions[0]!.evaluatedAt;
  const replay = await state.provision.execute(request({
    useContext: { ...useContext, transformations: ["SCALE", "CROP"] },
  }));
  assert.equal(replay.outcome, "REPLAYED");
  assert.equal(replay.evidenceSha256, first.evidenceSha256);
  assert.equal(state.catalog.version!.rightsDecisions[0]!.evaluatedAt, firstTimestamp);
  assert.equal(state.clockCalls, 1);
});

test("divergent request under one provisioning identity fails closed", async () => {
  const state = await setup();
  await state.provision.execute(request());
  await assert.rejects(
    state.provision.execute(request({ title: "Different legal/catalog request" })),
    (error: unknown) => error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT",
  );
  assert.equal(state.catalog.calls, 1);
});

test("fails closed before legal evidence on RightsUseContext mismatch or expired validity", async () => {
  const contextState = await setup();
  await assert.rejects(
    contextState.provision.execute(request({
      useContext: { ...useContext, territory: "US" },
    })),
    (error: unknown) => error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_INVALID",
  );
  assert.equal(contextState.clockCalls, 0);
  assert.equal(contextState.catalog.calls, 0);

  const expiredState = await setup();
  await assert.rejects(
    expiredState.provision.execute(request({
      rightsDeclaration: {
        basis: "UPLOADER_IS_RIGHTSHOLDER",
        rightsHolder: "Real Creator",
        authorizationReference: null,
        accepted: true,
        perpetual: false,
        validUntil: "2026-08-30T12:00:00.000Z",
        restrictions: [],
      },
    })),
  );
  assert.equal(expiredState.catalog.calls, 0);
  assert.equal([...expiredState.storage.objects.keys()].some((key) => key.includes("rights-evidence")), false);
});

test("reconciles evidence S3 success followed by GC failure without regenerating time", async () => {
  const state = await setup();
  state.registry.failKindOnce = "RIGHTS_EVIDENCE";
  await assert.rejects(state.provision.execute(request()));
  const evidenceKey = [...state.storage.objects.keys()].find((key) => key.includes("rights-evidence"));
  assert.ok(evidenceKey);
  assert.equal([...state.storage.objects.keys()].some((key) => key.endsWith("/original")), false);
  const replay = await state.provision.execute(request());
  assert.equal(replay.outcome, "REPLAYED");
  assert.equal(state.clockCalls, 1);
  assert.equal(state.catalog.calls, 1);
});

test("reconciles ORIGINAL S3 success followed by GC failure and reuses identical bytes", async () => {
  const state = await setup();
  state.registry.failKindOnce = "ORIGINAL";
  await assert.rejects(state.provision.execute(request()));
  const originalKey = [...state.storage.objects.keys()].find((key) => key.endsWith("/original"))!;
  const originalBytes = Buffer.from(state.storage.objects.get(originalKey)!.bytes);
  const replay = await state.provision.execute(request());
  assert.equal(replay.outcome, "REPLAYED");
  assert.deepEqual(state.storage.objects.get(originalKey)!.bytes, originalBytes);
  assert.equal(state.catalog.calls, 1);
});

test("unknown S3 results reconcile, while divergent ORIGINAL remains a permanent fail-closed conflict", async () => {
  const state = await setup();
  state.storage.failAfterWriteFor = "/original";
  await state.provision.execute(request());
  const originalKey = [...state.storage.objects.keys()].find((key) => key.endsWith("/original"))!;
  state.storage.objects.get(originalKey)!.bytes = Buffer.from("divergent");
  await assert.rejects(
    state.provision.execute(request()),
    (error: unknown) => error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT",
  );
});

test("concurrent exact provisioning converges on one immutable evidence winner", async () => {
  const state = await setup();
  const results = await Promise.all([state.provision.execute(request()), state.provision.execute(request())]);
  assert.equal(results[0]!.evidenceSha256, results[1]!.evidenceSha256);
  assert.equal(state.clockCalls, 2);
  assert.equal(state.catalog.version !== null, true);
});

test("catalog persistence failure is replayable only after all physical and GC barriers exist", async () => {
  const state = await setup();
  state.catalog.failOnce = true;
  await assert.rejects(state.provision.execute(request()));
  assert.equal([...state.registry.objects.values()].some((item) => item.kind === "RIGHTS_EVIDENCE"), true);
  assert.equal([...state.registry.objects.values()].some((item) => item.kind === "ORIGINAL"), true);
  await state.provision.execute(request());
  assert.equal(state.catalog.version !== null, true);
});

test("authority JSON must remain canonical, not merely parseable", async () => {
  const state = await setup();
  const key = `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`;
  const stored = state.storage.objects.get(key)!;
  const parsed = JSON.parse(stored.bytes.toString("utf8"));
  stored.bytes = Buffer.from(JSON.stringify(parsed, null, 2));
  stored.object = { ...stored.object, sizeBytes: stored.bytes.byteLength, sha256: createHash("sha256").update(stored.bytes).digest("hex"), metadata: { ...stored.object.metadata, sha256: createHash("sha256").update(stored.bytes).digest("hex") } };
  assert.notEqual(stored.bytes.toString("utf8"), canonicalDirectImageEvidenceV1(parsed));
  await assert.rejects(state.provision.execute(request()));
});

test("a lost successful response replays the committed catalog without new legal authority", async () => {
  const state = await setup();
  const committed = await state.provision.execute(request());
  const snapshot = JSON.stringify(state.catalog.version);
  // The caller did not receive the successful response and retries the same PUT.
  const retry = await state.provision.execute(request());
  assert.deepEqual({ ...retry, outcome: committed.outcome }, committed);
  assert.equal(JSON.stringify(state.catalog.version), snapshot);
  assert.equal(state.clockCalls, 1);
});

test("concurrent distinct provisions of the same AssetVersion cannot overwrite the catalog winner", async () => {
  const state = await setup();
  const results = await Promise.allSettled([
    state.provision.execute(request()),
    state.provision.execute(request({ provisioningId: "66666666-6666-4666-8666-666666666666" })),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal([...state.storage.objects.keys()].filter((key) => key.endsWith("/original")).length, 1);
  assert.equal(state.catalog.version!.rightsDecisions.length, 2);
});

test("unknown evidence storage outcome is reconciled before GC and catalog", async () => {
  const state = await setup();
  state.storage.failAfterWriteFor = "/rights-evidence/";
  await state.provision.execute(request());
  assert.equal(state.catalog.version!.rightsDecisions.length, 2);
  assert.equal(state.clockCalls, 1);
});

test("corrupt evidence and unavailable authority stop before any new catalog write", async () => {
  const state = await setup();
  await state.provision.execute(request());
  const evidenceKey = [...state.storage.objects.keys()].find((key) => key.includes("/rights-evidence/"))!;
  state.storage.objects.get(evidenceKey)!.bytes = Buffer.from("corrupt evidence");
  await assert.rejects(state.provision.execute(request()), (error: unknown) =>
    error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
  assert.equal(state.catalog.calls, 1);
  const unavailable = await setup();
  unavailable.storage.head = async () => { throw new Error("uncertain storage"); };
  await assert.rejects(unavailable.provision.execute(request()), (error: unknown) =>
    error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED");
  assert.equal(unavailable.catalog.calls, 0);
  assert.equal(unavailable.clockCalls, 0);
});

function hasCode(code: DirectImageProvisioningError["code"]) {
  return (error: unknown) => error instanceof DirectImageProvisioningError && error.code === code;
}

test("proven oversized canonical authority remains permanent, including a readBounded violation", async () => {
  for (const stage of ["acquisition-receipt", "/rights-evidence/"] as const) {
    for (const oversizedMetadata of [true, false]) {
      const state = await setup();
      if (stage === "/rights-evidence/") await state.provision.execute(request());
      const key = [...state.storage.objects.keys()].find((item) => item.includes(stage))!;
      const stored = state.storage.objects.get(key)!;
      stored.bytes = Buffer.alloc(262_145, 65);
      if (oversizedMetadata) stored.object = { ...stored.object, sizeBytes: stored.bytes.byteLength };
      await assert.rejects(state.provision.execute(request()), hasCode(stage === "acquisition-receipt"
        ? "DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID" : "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT"));
    }
  }
});

test("proven corrupt bytes, metadata and absent physical objects are permanent rather than uncertain", async () => {
  for (const stage of ["/image", "/rights-evidence/", "/original"] as const) {
    for (const corruption of ["bytes", "metadata", "absent"] as const) {
      const state = await setup();
      await state.provision.execute(request());
      const key = [...state.storage.objects.keys()].find((item) => item.includes(stage))!;
      const stored = state.storage.objects.get(key)!;
      if (corruption === "bytes") {
        stored.bytes = Buffer.from(stored.bytes);
        stored.bytes[0] = stored.bytes[0]! ^ 255;
      } else if (corruption === "metadata") {
        stored.object = { ...stored.object, metadata: { ...stored.object.metadata, "generation-key": "divergent" } };
      } else {
        // Make absence occur during final verification, not the first replay
        // lookup (which legitimately allows an as-yet-unmaterialized object).
        const head = state.storage.head.bind(state.storage);
        let reads = 0;
        state.storage.head = async (objectKey) => objectKey === key && ++reads >= (stage === "/rights-evidence/" ? 2 : 1)
          ? { exists: false as const } : head(objectKey);
      }
      await assert.rejects(state.provision.execute(request()), hasCode(stage === "/image"
        ? "DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID" : "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT"));
      assert.equal(state.catalog.calls, 1);
    }
  }
});

test("opaque provider verification failures remain reconciliation-required at every B1/B2 physical barrier", async () => {
  for (const stage of ["acquisition-receipt", "inspection-report", "/image", "/rights-evidence/", "/original"]) {
    const state = await setup();
    await state.provision.execute(request());
    const verify = state.storage.verifyObject.bind(state.storage);
    state.storage.verifyObject = async (expected) => {
      if (expected.objectKey.includes(stage)) throw new Error("provider timeout, no physical conclusion");
      return verify(expected);
    };
    await assert.rejects(state.provision.execute(request()), hasCode("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED"));
    assert.equal(state.catalog.calls, 1);
    assert.equal(state.clockCalls, 1);
  }
});

test("download failures and interrupted physical hash streams remain uncertain, not integrity conflicts", async () => {
  for (const stage of ["acquisition-receipt", "/image", "/rights-evidence/", "/original"]) {
    for (const interruptedStream of [true, false]) {
      const state = await setup();
      await state.provision.execute(request());
      const download = state.storage.download.bind(state.storage);
      state.storage.download = async (key) => {
        if (!key.includes(stage)) return download(key);
        if (!interruptedStream) throw new Error("download provider unavailable");
        return Readable.from((async function* () {
          yield Buffer.from("partial bytes");
          throw new Error("connection interrupted before physical verification completed");
        })());
      };
      await assert.rejects(state.provision.execute(request()), hasCode("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED"));
      assert.equal(state.catalog.calls, 1);
    }
  }
});

test("provider failure after an uncertain write stops and later reconciles the existing physical winner", async () => {
  for (const stage of ["/rights-evidence/", "/original"]) {
    const state = await setup();
    const put = state.storage.putIfAbsent.bind(state.storage);
    const head = state.storage.head.bind(state.storage);
    let uncertain = false;
    let writes = 0;
    state.storage.putIfAbsent = async (input) => {
      const result = await put(input);
      if (input.objectKey.includes(stage)) {
        writes += 1;
        uncertain = true;
        throw new Error("provider response lost after durable write");
      }
      return result;
    };
    state.storage.head = async (key) => {
      if (uncertain && key.includes(stage)) throw new Error("reconciliation lookup unavailable");
      return head(key);
    };
    await assert.rejects(state.provision.execute(request()), hasCode("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED"));
    assert.equal(writes, 1);
    assert.equal(state.catalog.calls, 0);
    const evidenceKey = [...state.storage.objects.keys()].find((key) => key.includes("/rights-evidence/"))!;
    const evidenceBytes = Buffer.from(state.storage.objects.get(evidenceKey)!.bytes);
    state.storage.putIfAbsent = put;
    uncertain = false;
    await state.provision.execute(request());
    assert.deepEqual(state.storage.objects.get(evidenceKey)!.bytes, evidenceBytes);
    assert.equal(state.clockCalls, 1);
    assert.equal(state.catalog.calls, 1);
  }
});

function policyB(workspace: string) {
  const authorityA = createDirectUserUploadRightsPolicyV1(workspace);
  const { contentHash: _profileHash, ...profileInput } = authorityA.sourceProfile;
  const sourceProfile = validateRightsSourceProfileV1({ ...profileInput, profileVersion: "2.0.0" });
  const { contentHash: _policyHash, ...policyInput } = authorityA.policy;
  const policy = publishRightsPolicyV1({ ...policyInput, policyVersion: "2.0.0", sourceProfiles: [sourceProfile] });
  return { policy, sourceProfile };
}

test("immutable policy A evidence survives a policy B deployment and only new provisions consult policy B", async () => {
  const state = await setup();
  state.registry.failKindOnce = "RIGHTS_EVIDENCE";
  await assert.rejects(state.provision.execute(request()), hasCode("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED"));
  const key = [...state.storage.objects.keys()].find((item) => item.includes("/rights-evidence/"))!;
  const originalBytes = Buffer.from(state.storage.objects.get(key)!.bytes);
  const authorityA = rehydrateDirectUserUploadRightsEvidenceV1(JSON.parse(originalBytes.toString("utf8")));
  assert.notEqual(authorityA.payload.policy.contentHash, policyB(workspaceId).policy.contentHash);
  let policyCalls = 0;
  let clockCalls = 0;
  const currentPolicy = (workspace: string) => { policyCalls += 1; return policyB(workspace); };
  const now = () => { clockCalls += 1; return new Date("2026-09-01T10:00:00.000Z"); };
  const upgraded = new ProvisionDirectImageRightsCatalogV1(state.storage, state.registry, state.catalog, useContext, now, currentPolicy);
  const replay = await upgraded.execute(request());
  assert.equal(replay.outcome, "REPLAYED");
  assert.equal(policyCalls, 0);
  assert.equal(clockCalls, 0);
  assert.deepEqual(state.storage.objects.get(key)!.bytes, originalBytes);
  assert.ok(state.catalog.version!.rightsDecisions.every((decision) => decision.evaluatedAt === authorityA.payload.provisionedAt));
  await assert.rejects(upgraded.execute(request({ author: "Different creator" })), hasCode("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT"));
  const fresh = await setup();
  await new ProvisionDirectImageRightsCatalogV1(fresh.storage, fresh.registry, fresh.catalog, useContext, now, currentPolicy).execute(request({
    provisioningId: "77777777-7777-4777-8777-777777777777",
  }));
  const newEvidence = [...fresh.storage.objects.entries()].find(([objectKey]) => objectKey.includes("/rights-evidence/"))![1];
  assert.equal(JSON.parse(newEvidence.bytes.toString("utf8")).payload.policy.contentHash, policyB(workspaceId).policy.contentHash);
  assert.equal(policyCalls, 1);
  assert.equal(clockCalls, 1);
});

test("incompatible human restrictions fail both-purpose admission before any physical legal evidence or GC effect", async () => {
  const state = await setup();
  const objectKeysBefore = [...state.storage.objects.keys()];
  const gcBefore = [...state.registry.objects.keys()];
  await assert.rejects(state.provision.execute(request({
    rightsDeclaration: { ...request().rightsDeclaration, restrictions: [{ key: "TERRITORY", value: "US" }] },
  })), hasCode("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID"));
  assert.deepEqual([...state.storage.objects.keys()], objectKeysBefore);
  assert.deepEqual([...state.registry.objects.keys()], gcBefore);
  assert.equal(state.catalog.calls, 0);
});

test("GC and catalog permanent divergence are distinguished from uncertain database persistence", async () => {
  for (const stage of ["RIGHTS_EVIDENCE", "ORIGINAL", "CATALOG"] as const) {
    for (const permanent of [true, false]) {
      const state = await setup();
      const error = !permanent ? new Error("connection lost; transaction outcome unknown") : stage === "CATALOG"
        ? new AssetCatalogIntegrityError("proven immutable divergence")
        : new AssetGcError("ASSET_GC_INTEGRITY_CONFLICT", "proven immutable divergence");
      if (stage === "CATALOG") state.catalog.recordKnownVersion = async () => { throw error; };
      else {
        const register = state.registry.registerObject.bind(state.registry);
        state.registry.registerObject = async (candidate) => {
          if (candidate.kind === stage) throw error;
          return register(candidate);
        };
      }
      await assert.rejects(state.provision.execute(request()), hasCode(permanent
        ? "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT" : "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED"));
      assert.equal(state.catalog.version, null);
      if (stage === "RIGHTS_EVIDENCE") assert.equal([...state.storage.objects.keys()].some((key) => key.endsWith("/original")), false);
    }
  }
});

const publicationAdmissionId = "66666666-6666-4666-8666-666666666666";
async function publicationFixture(parentValidUntil: string | null = null) {
  const state = await setup();
  const parentRequest = request();
  const parent = await state.provision.execute(parentValidUntil === null ? parentRequest : request({
    rightsDeclaration: { ...parentRequest.rightsDeclaration, perpetual: false, validUntil: parentValidUntil },
  }));
  let instant = "2026-09-01T10:00:00.000Z";
  const publication = new AdmitDirectImagePublicationV1(state.storage, state.registry, state.catalog, () => new Date(instant));
  const input = {
    workspaceId, channelProfileId, ingestionId, provisioningId, admissionId: publicationAdmissionId,
    actorId: "owner", correlationId, assetVersionId: parent.assetVersionId,
    assetSha256: state.catalog.version!.asset.metadata.sha256, parentEvidenceSha256: parent.evidenceSha256,
    rightsDeclaration: {
      basis: "LICENSE_COVERS_DECLARED_USE" as const, rightsHolder: "Institution",
      authorizationReference: "https://institution.example/exact-image — CC0 covers the explicitly declared publication use",
      accepted: true as const, perpetual: false, validUntil: "2026-12-09T23:59:59.000Z", restrictions: [],
    }, useContext,
  };
  return { ...state, parent, publication, input, setTime(value: string) { instant = value; } };
}

test("PUBLICATION appends a separate explicit human authority and preserves SEARCH/freeze evidence", async () => {
  const state = await publicationFixture();
  const historical = JSON.stringify(state.catalog.version);
  const first = await state.publication.execute(state.input);
  const replay = await state.publication.execute({ ...state.input, correlationId: "77777777-7777-4777-8777-777777777777" });
  assert.equal(first.outcome, "RECORDED");
  assert.equal(replay.outcome, "REPLAYED");
  assert.equal(replay.publicationRightsDecisionHash, first.publicationRightsDecisionHash);
  assert.equal(JSON.stringify(state.catalog.version), historical);
  assert.equal(state.catalog.publications.size, 1);
  const stored = [...state.catalog.publications.values()][0]!;
  assert.equal(stored.decision.usePurpose, "PUBLICATION");
  assert.equal(stored.decision.decision, "ALLOW");
  assert.equal(stored.decision.assetSha256, state.input.assetSha256);
  assert.equal(stored.humanDecision.decidedBy, "owner");
  assert.equal(stored.humanDecision.usePurpose, "PUBLICATION");
  assert.equal(stored.decision.humanDecisionRef?.decisionHash, stored.humanDecision.contentHash);
  assert.equal(stored.parentEvidence.sha256, state.parent.evidenceSha256);
  const receipt = state.storage.objects.get(stored.evidence.objectKey)!;
  assert.equal(createHash("sha256").update(receipt.bytes).digest("hex"), first.evidenceSha256);
  assert.equal(JSON.parse(receipt.bytes.toString()).payload.rightsDeclaration.accepted, true);
  assert.equal([...state.registry.objects.values()].some(o => o.kind === "RIGHTS_EVIDENCE" && o.sha256 === first.evidenceSha256), true);
});

test("PUBLICATION requires a fresh declaration and cannot silently widen an old territory", async () => {
  const state = await publicationFixture();
  const objectsBefore = state.storage.objects.size;
  await assert.rejects(state.publication.execute({ ...state.input, rightsDeclaration: undefined } as unknown as typeof state.input));
  await assert.rejects(state.publication.execute({ ...state.input, rightsDeclaration: { ...state.input.rightsDeclaration, accepted: false } } as unknown as typeof state.input));
  await assert.rejects(state.publication.execute({ ...state.input, rightsDeclaration: { ...state.input.rightsDeclaration, authorizationReference: null } } as unknown as typeof state.input));
  assert.equal(state.storage.objects.size, objectsBefore);
  assert.equal(state.catalog.publications.size, 0);
  const approved = await state.publication.execute({ ...state.input, useContext: { ...useContext, territory: "WORLD" } });
  assert.equal(approved.outcome, "RECORDED");
  assert.equal([...state.catalog.publications.values()][0]!.decision.useContext.territory, "WORLD");
  assert.equal(state.catalog.version!.rightsDecisions[0]!.useContext.territory, "FR");
});

test("PUBLICATION refuses mismatched exact media, parent proof and divergent replay", async () => {
  for (const change of [{ assetSha256: "f".repeat(64) }, { parentEvidenceSha256: "e".repeat(64) }, { assetVersionId: "another-version" }]) {
    const state = await publicationFixture();
    const size = state.storage.objects.size;
    await assert.rejects(state.publication.execute({ ...state.input, ...change }));
    assert.equal(state.catalog.publications.size, 0);
    assert.equal(state.storage.objects.size, size);
  }
  const state = await publicationFixture();
  await state.publication.execute(state.input);
  await assert.rejects(state.publication.execute({ ...state.input, rightsDeclaration: { ...state.input.rightsDeclaration, rightsHolder: "Another holder" } }), (e: unknown) => e instanceof DirectImageProvisioningError && e.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
  await assert.rejects(state.publication.execute({ ...state.input, admissionId: "88888888-8888-4888-8888-888888888888" }), (e: unknown) => e instanceof DirectImageProvisioningError && e.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
  assert.equal(state.catalog.publications.size, 1);
});

test("PUBLICATION rejects expired rights and unchanged policy BLOCK before evidence effects", async () => {
  const state = await publicationFixture();
  const size = state.storage.objects.size;
  state.setTime("2026-12-10T00:00:00.000Z");
  await assert.rejects(state.publication.execute(state.input));
  assert.equal(state.storage.objects.size, size);
  const old = createDirectUserUploadRightsPolicyV1(workspaceId);
  const blockedProfile = validateRightsSourceProfileV1({ ...old.sourceProfile, defaultDecision: "BLOCK" });
  const blockedPolicy = publishRightsPolicyV1({ ...old.policy, sourceProfiles: [blockedProfile] });
  const blocked = new AdmitDirectImagePublicationV1(state.storage, state.registry, state.catalog, () => new Date("2026-09-01T10:00:00.000Z"), () => ({ policy: blockedPolicy, sourceProfile: blockedProfile }));
  await assert.rejects(blocked.execute(state.input));
  assert.equal(state.catalog.publications.size, 0);
  assert.equal(state.storage.objects.size, size);
});

test("PUBLICATION reconciles partial persistence and concurrent replays using the original legal timestamp", async () => {
  const state = await publicationFixture();
  state.catalog.failPublicationOnce = true;
  await assert.rejects(state.publication.execute(state.input), (e: unknown) => e instanceof DirectImageProvisioningError && e.code === "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED");
  assert.equal(state.catalog.publications.size, 0);
  state.setTime("2026-09-01T10:01:00.000Z");
  const results = await Promise.all([state.publication.execute(state.input), state.publication.execute(state.input), state.publication.execute(state.input)]);
  assert.equal(state.catalog.publications.size, 1);
  assert.equal(new Set(results.map(r => r.publicationRightsDecisionHash)).size, 1);
  assert.equal([...state.catalog.publications.values()][0]!.decision.evaluatedAt, "2026-09-01T10:00:00.000Z");
});

test("PUBLICATION refuses corrupted original bytes instead of trusting a historical SEARCH ALLOW", async () => {
  const state = await publicationFixture();
  const object = state.storage.objects.get(state.parent.originalObjectKey)!;
  object.bytes[0] = object.bytes[0]! ^ 1;
  const count = state.storage.objects.size;
  await assert.rejects(state.publication.execute(state.input));
  assert.equal(state.catalog.publications.size, 0);
  assert.equal(state.storage.objects.size, count);
});

test("PUBLICATION cannot outlive the existing source proof even with a new declaration", async () => {
  const state = await publicationFixture("2026-09-02T00:00:00.000Z");
  const count = state.storage.objects.size;
  await assert.rejects(state.publication.execute(state.input), (e: unknown) => e instanceof DirectImageProvisioningError && e.code === "DIRECT_IMAGE_PROVISIONING_INVALID");
  assert.equal(state.storage.objects.size, count);
  assert.equal(state.catalog.publications.size, 0);
  const allowed = await state.publication.execute({ ...state.input, rightsDeclaration: { ...state.input.rightsDeclaration, validUntil: "2026-09-01T23:59:59.000Z" } });
  assert.equal(allowed.outcome, "RECORDED");
});

test("conflicting PUBLICATION admission IDs cannot poison another context's later valid admission", async () => {
  const state = await publicationFixture();
  const world = { ...state.input, useContext: { ...useContext, territory: "WORLD" } };
  await state.publication.execute(world);
  await assert.rejects(state.publication.execute(state.input),
    (e: unknown) => e instanceof DirectImageProvisioningError && e.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
  const valid = await state.publication.execute({ ...state.input, admissionId: "99999999-9999-4999-8999-999999999999" });
  assert.equal(valid.outcome, "RECORDED");
  assert.equal(state.catalog.publications.size, 2);
});

test("concurrent conflicting PUBLICATION contexts share one request winner and leave the other usable", async () => {
  const state = await publicationFixture();
  const inputs = [state.input, { ...state.input, useContext: { ...useContext, territory: "WORLD" } }];
  const results = await Promise.allSettled(inputs.map(input => state.publication.execute(input)));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const losing = results.findIndex(r => r.status === "rejected");
  assert.notEqual(losing, -1);
  const repaired = await state.publication.execute({ ...inputs[losing]!, admissionId: "99999999-9999-4999-8999-999999999999" });
  assert.equal(repaired.outcome, "RECORDED");
  assert.equal(state.catalog.publications.size, 2);
});

test("technical video probe never authorizes B2 promotion or Rights", async () => {
  const state = await setup(true);
  assert.equal(state.quarantineRepository.report?.status, "FAILED");
  assert.equal(state.quarantineRepository.report?.videoProbe?.durationTicks, 90000);
  await assert.rejects(state.provision.execute(request()), { code: "DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID" });
  assert.equal(state.catalog.calls, 0);
  assert.equal([...state.registry.objects.values()].some((item) => item.kind === "ORIGINAL" || item.kind === "RIGHTS_EVIDENCE"), false);
});

test("admits the exact B1 video only with a declared rights interval and reuses the result on replay", async () => {
  const state = await setup(true);
  const requestWithInterval = request({ authorizedVideoInterval: { startMs: 100, endMs: 900 } });
  const result = await state.provision.execute(requestWithInterval);
  const catalogued = state.catalog.version;
  assert.equal(catalogued?.asset.assetType, "VIDEO_CLIP");
  assert.equal(catalogued?.asset.metadata.durationMs, 1000);
  assert.equal(catalogued?.asset.metadata.mimeType, "video/mp4");
  const ingestion = catalogued?.ingestionDecision;
  assert.equal(ingestion?.schemaVersion, "direct-video-asset-ingestion-decision.v1");
  if (ingestion?.schemaVersion !== "direct-video-asset-ingestion-decision.v1") throw new Error("Archive decision missing");
  assert.deepEqual(ingestion.authorizedVideoInterval, requestWithInterval.authorizedVideoInterval);
  assert.equal(ingestion.renderPlanFreezeRightsDecisionId, result.renderPlanFreezeRightsDecisionId);
  assert.equal(ingestion.rightsEvidenceSha256, result.evidenceSha256);
  const freeze = catalogued?.rightsDecisions.find((item) => item.usePurpose === "RENDER_PLAN_FREEZE") ?? null;
  assert.equal(archiveVideoAdmissionAllowsUseV1(ingestion, freeze, { startMs: 200, endMs: 900 }), true);
  assert.equal(archiveVideoAdmissionAllowsUseV1(ingestion, freeze, { startMs: 99, endMs: 900 }), false);
  assert.equal(archiveVideoAdmissionAllowsUseV1(ingestion, freeze === null ? null : { ...freeze, evidenceRefs: [] },
    { startMs: 200, endMs: 900 }), false);
  assert.equal((await state.provision.execute(requestWithInterval)).outcome, "REPLAYED");
  assert.equal(state.clockCalls, 1);
  await assert.rejects(state.provision.execute({ ...requestWithInterval, authorizedVideoInterval: { startMs: 100, endMs: 800 } }),
    { code: "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT" });
  const invalid = await setup(true);
  await assert.rejects(invalid.provision.execute(request({ authorizedVideoInterval: { startMs: 0, endMs: 1001 } })),
    { code: "DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID" });
  assert.equal(invalid.catalog.calls, 0);
  assert.equal([...invalid.registry.objects.values()].some((item) => item.kind === "ORIGINAL" || item.kind === "RIGHTS_EVIDENCE"), false);
});
