import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import {
  archiveVideoProbeDurationMsV1,
  assertRightsDecisionAllowsUse,
  canonicalDirectImageEvidenceV1,
  canonicalDirectUserUploadRightsEvidenceV1,
  createAsset,
  createAssetGcObjectV1,
  createDirectImageAssetIdV1,
  createDirectUserUploadEvidenceIdV1,
  createDirectUserUploadHumanDecisionIdV1,
  createDirectUserUploadProvisioningRequestHashV1,
  createDirectUserUploadProvenanceV1,
  createDirectUserUploadRightsDecisionIdV1,
  createDirectUserUploadRightsEvidenceV1,
  createDirectUserUploadRightsPolicyV1,
  directImageOriginalObjectKeyV1,
  directUserUploadProvenanceEvidenceV1,
  directUserUploadRightsEvidenceKindV1,
  directUserUploadRightsEvidenceObjectKeyV1,
  evaluateAssetRightsV1,
  evaluateDirectImageAssetIngestionV1,
  evaluateDirectVideoAssetIngestionV1,
  normalizeArchiveVideoIntervalV1,
  normalizeDirectImageCatalogLabelsV1,
  normalizeDirectUserUploadRightsDeclarationV1,
  normalizeRightsUseContextV1,
  recordHumanRightsDecisionV1,
  rehydrateDirectAssetAcquisitionReceiptV1,
  rehydrateDirectImageInspectionReportV1,
  rehydrateDirectUserUploadRightsEvidenceV1,
  type ArchiveVideoIntervalV1,
  type AssetGcObjectV1,
  type DirectAssetAcquisitionReceiptV1,
  type DirectImageCanonicalEvidenceRefV1,
  type DirectImageInspectionReportV1,
  type DirectUserUploadRightsDeclarationV1,
  type DirectUserUploadRightsEvidenceV1,
  type RightsDecisionV1,
  type RightsEvidenceV1,
  type RightsUseContextV1,
} from "@mediapilot/domain";

import { AssetGcError } from "../asset-retention/asset-garbage-collector.js";
import { AssetCatalogIntegrityError, type AssetCatalogProvisioner } from "../media-production/production-media-authorities.js";
import {
  createProductionObjectStoragePutIfAbsentRequest,
  type ObjectStorageObject,
  type ProductionObjectStorage,
} from "../object-storage/object-storage.js";

export const directImageProvisioningErrorCodes = Object.freeze([
  "DIRECT_IMAGE_PROVISIONING_INVALID",
  "DIRECT_IMAGE_PROVISIONING_AUTHORITY_ABSENT",
  "DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID",
  "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT",
  "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED",
] as const);

export type DirectImageProvisioningErrorCode =
  (typeof directImageProvisioningErrorCodes)[number];

export class DirectImageProvisioningError extends Error {
  public constructor(
    public readonly code: DirectImageProvisioningErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DirectImageProvisioningError";
  }
}

export interface DirectImageProvisioningObjectRegistry {
  findRegisteredObject(input: Readonly<{
    workspaceId: string;
    objectId: string;
  }>): Promise<AssetGcObjectV1 | null>;
  registerObject(candidate: AssetGcObjectV1): Promise<"RECORDED" | "REPLAYED">;
}

export interface VerifiedDirectImageAuthorityV1 {
  readonly receipt: DirectAssetAcquisitionReceiptV1;
  readonly receiptObject: DirectImageCanonicalEvidenceRefV1;
  readonly inspectionReport: DirectImageInspectionReportV1;
  readonly inspectionReportObject: DirectImageCanonicalEvidenceRefV1;
  readonly quarantineObject: ObjectStorageObject;
}

export interface ProvisionDirectImageRightsInputV1 {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly ingestionId: string;
  readonly provisioningId: string;
  readonly actorId: string;
  readonly correlationId: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  readonly author: string;
  readonly rightsDeclaration: DirectUserUploadRightsDeclarationV1;
  readonly authorizedVideoInterval?: ArchiveVideoIntervalV1;
  readonly useContext: RightsUseContextV1;
}

export interface ProvisionDirectImageRightsResultV1 {
  readonly outcome: "RECORDED" | "REPLAYED";
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly evidenceId: string;
  readonly evidenceSha256: string;
  readonly originalObjectKey: string;
  readonly searchRightsDecisionId: string;
  readonly renderPlanFreezeRightsDecisionId: string;
}

const maximumCanonicalAuthorityBytesV1 = 262_144;

function fail(code: DirectImageProvisioningErrorCode, message: string): never {
  throw new DirectImageProvisioningError(code, message);
}

function text(value: unknown, field: string, maximum = 256): string {
  if (
    typeof value !== "string" || value.length < 1 || value.length > maximum ||
    value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)
  ) return fail("DIRECT_IMAGE_PROVISIONING_INVALID", `${field} must be canonical bounded text.`);
  return value;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalDirectUserUploadRightsEvidenceV1(left) === canonicalDirectUserUploadRightsEvidenceV1(right);
}

async function readBounded(
  stream: Readable,
  maximum: number,
  field: string,
  permanentCode: DirectImageProvisioningErrorCode = "DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID",
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += bytes.byteLength;
      if (size > maximum) return fail(permanentCode, `${field} exceeds its immutable bound.`);
      chunks.push(bytes);
    }
  } catch (error) {
    if (error instanceof DirectImageProvisioningError) throw error;
    return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", `${field} could not be read with certainty.`);
  }
  if (size < 1) return fail(permanentCode, `${field} is empty.`);
  return Uint8Array.from(Buffer.concat(chunks));
}

type PhysicalExpectation = Parameters<ProductionObjectStorage["verifyObject"]>[0];

function assertPhysicalMetadata(
  object: ObjectStorageObject,
  expected: PhysicalExpectation,
  permanentCode: DirectImageProvisioningErrorCode,
): void {
  if (
    object.objectKey !== expected.objectKey || object.mimeType !== expected.mimeType ||
    object.sizeBytes !== expected.sizeBytes || object.sha256 !== expected.sha256 ||
    object.metadata["artifact-id"] !== expected.artifactId ||
    object.metadata["generation-key"] !== expected.generationKey || object.metadata.sha256 !== expected.sha256
  ) fail(permanentCode, "Physical object metadata diverges from its immutable authority.");
}

async function verifyPhysicalObject(
  storage: ProductionObjectStorage,
  expected: PhysicalExpectation,
  permanentCode: DirectImageProvisioningErrorCode,
): Promise<ObjectStorageObject> {
  // The storage port has no typed verification errors. Establish permanent
  // failures ourselves; an opaque provider exception never proves divergence.
  let headed;
  try { headed = await storage.head(expected.objectKey); }
  catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "Physical object lookup is uncertain."); }
  if (!headed.exists) return fail(permanentCode, "The required physical object is absent.");
  assertPhysicalMetadata(headed.object, expected, permanentCode);
  let stream: Readable;
  try { stream = await storage.download(expected.objectKey); }
  catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "Physical object download is uncertain."); }
  const digest = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += bytes.byteLength;
      if (size > expected.sizeBytes) return fail(permanentCode, "Physical object exceeds its immutable size.");
      digest.update(bytes);
    }
  } catch (error) {
    if (error instanceof DirectImageProvisioningError) throw error;
    return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "Physical byte verification was interrupted.");
  }
  if (size !== expected.sizeBytes || digest.digest("hex") !== expected.sha256) {
    return fail(permanentCode, "Physical object bytes diverge from their immutable size or SHA.");
  }
  let verified: ObjectStorageObject;
  try { verified = await storage.verifyObject(expected); }
  catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "The provider verification result is uncertain."); }
  assertPhysicalMetadata(verified, expected, permanentCode);
  return verified;
}

function persistenceFailure(error: unknown, field: string): never {
  if (
    error instanceof AssetCatalogIntegrityError ||
    error instanceof AssetGcError && error.code === "ASSET_GC_INTEGRITY_CONFLICT"
  ) return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", `${field} has proven divergent immutable evidence.`);
  return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", `${field} persistence result is uncertain.`);
}

function canonicalRef(
  object: ObjectStorageObject,
  contentHash: string,
): DirectImageCanonicalEvidenceRefV1 {
  return Object.freeze({
    objectKey: object.objectKey,
    sha256: object.sha256,
    sizeBytes: object.sizeBytes,
    contentHash,
  });
}

async function requireRegisteredObject(
  registry: DirectImageProvisioningObjectRegistry,
  expected: Readonly<{
    objectId: string;
    workspaceId: string;
    kind: "QUARANTINE" | "INGESTION_STAGING";
    assetVersionId: string;
    objectKey: string;
    sha256: string;
    sizeBytes: number;
    registeredAt: string;
  }>,
): Promise<AssetGcObjectV1> {
  let object: AssetGcObjectV1 | null;
  try {
    object = await registry.findRegisteredObject({
      workspaceId: expected.workspaceId,
      objectId: expected.objectId,
    });
  } catch {
    return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "Asset GC authority could not be loaded with certainty.");
  }
  if (
    object === null || object.workspaceId !== expected.workspaceId || object.objectId !== expected.objectId ||
    object.kind !== expected.kind || object.status !== "ACTIVE" ||
    object.assetId !== null || object.assetVersionId !== expected.assetVersionId ||
    object.derivativeId !== null || object.parentObjectId !== null || object.canonicalObjectId !== null ||
    object.objectKey !== expected.objectKey || object.sha256 !== expected.sha256 || object.sizeBytes !== expected.sizeBytes ||
    object.reproducible || object.registeredAt !== expected.registeredAt || object.terminalAt !== null || object.deletedAt !== null
  ) return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "Asset GC authority diverges from the canonical direct IMAGE evidence.");
  return object;
}

export class VerifiedDirectImageAuthorityReader {
  public constructor(
    private readonly storage: ProductionObjectStorage,
    private readonly registry: DirectImageProvisioningObjectRegistry,
  ) {}

  public async load(input: Readonly<{
    workspaceId: string;
    ingestionId: string;
    archiveVideo?: true;
  }>): Promise<VerifiedDirectImageAuthorityV1> {
    const workspaceId = text(input.workspaceId, "workspaceId");
    const ingestionId = text(input.ingestionId, "ingestionId");
    const receiptObjectKey = `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`;
    const reportObjectKey = `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json`;
    const receiptLoaded = await this.loadCanonicalJson(receiptObjectKey, `acquisition-${ingestionId}`, "Acquisition receipt");
    let receipt: DirectAssetAcquisitionReceiptV1;
    try {
      receipt = rehydrateDirectAssetAcquisitionReceiptV1(JSON.parse(Buffer.from(receiptLoaded.bytes).toString("utf8")) as DirectAssetAcquisitionReceiptV1);
    } catch {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "The acquisition receipt is not valid canonical Domain evidence.");
    }
    if (
      receipt.workspaceId !== workspaceId || receipt.ingestionId !== ingestionId || receipt.acquisitionKind !== "USER_UPLOAD" ||
      receipt.assetType !== "IMAGE" || receipt.quarantineObject.objectKey !== `workspaces/${workspaceId}/quarantine/${ingestionId}/image` ||
      Buffer.from(canonicalDirectImageEvidenceV1(receipt), "utf8").compare(Buffer.from(receiptLoaded.bytes)) !== 0 ||
      receiptLoaded.object.metadata["artifact-id"] !== receipt.assetVersionId
    ) return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "The acquisition receipt does not bind the requested direct USER_UPLOAD.");
    await this.verifyObject(receiptLoaded.object, receipt.assetVersionId, `acquisition-${ingestionId}`);
    await requireRegisteredObject(this.registry, {
      objectId: `direct-image-acquisition-${ingestionId}`, workspaceId, kind: "INGESTION_STAGING",
      assetVersionId: receipt.assetVersionId, objectKey: receiptLoaded.object.objectKey,
      sha256: receiptLoaded.object.sha256, sizeBytes: receiptLoaded.object.sizeBytes, registeredAt: receipt.completedAt,
    });

    const reportLoaded = await this.loadCanonicalJson(reportObjectKey, `inspection-${ingestionId}`, "Inspection report");
    let report: DirectImageInspectionReportV1;
    try {
      report = rehydrateDirectImageInspectionReportV1(JSON.parse(Buffer.from(reportLoaded.bytes).toString("utf8")) as DirectImageInspectionReportV1);
    } catch {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "The inspection report is not valid canonical Domain evidence.");
    }
    const acceptedMedia = input.archiveVideo === true
      ? report.status === "FAILED" && report.parserStatus === "INVALID" && report.videoProbe !== undefined &&
        report.reasons.length === 1 && report.reasons[0] === "UNSUPPORTED_IMAGE_FORMAT"
      : report.status === "PASSED" && report.parserStatus === "VALID" && report.detectedMimeType !== null &&
        report.dimensions !== null && report.reasons.length === 0;
    if (
      !acceptedMedia || report.workspaceId !== workspaceId || report.ingestionId !== ingestionId || report.assetVersionId !== receipt.assetVersionId ||
      !sameJson(report.quarantineObject, receipt.quarantineObject) || report.malware.status !== "CLEAN" ||
      Object.values(report.flags).some((flag) => flag) || report.inspectedAt < receipt.completedAt ||
      Buffer.from(canonicalDirectImageEvidenceV1(report), "utf8").compare(Buffer.from(reportLoaded.bytes)) !== 0 ||
      reportLoaded.object.metadata["artifact-id"] !== receipt.assetVersionId
    ) return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "The inspection report is not an exact CLEAN authority for the requested media.");
    await this.verifyObject(reportLoaded.object, receipt.assetVersionId, `inspection-${ingestionId}`);
    await requireRegisteredObject(this.registry, {
      objectId: `direct-image-inspection-${ingestionId}`, workspaceId, kind: "INGESTION_STAGING",
      assetVersionId: receipt.assetVersionId, objectKey: reportLoaded.object.objectKey,
      sha256: reportLoaded.object.sha256, sizeBytes: reportLoaded.object.sizeBytes, registeredAt: report.inspectedAt,
    });

    const quarantine = await this.verifyObject(
      Object.freeze({
        objectKey: receipt.quarantineObject.objectKey,
        mimeType: "application/octet-stream",
        sizeBytes: receipt.quarantineObject.sizeBytes,
        sha256: receipt.quarantineObject.sha256,
        metadata: Object.freeze({
          "artifact-id": receipt.assetVersionId,
          "generation-key": `quarantine-${ingestionId}`,
          sha256: receipt.quarantineObject.sha256,
        }),
      }),
      receipt.assetVersionId,
      `quarantine-${ingestionId}`,
    );
    await requireRegisteredObject(this.registry, {
      objectId: `direct-image-quarantine-${ingestionId}`, workspaceId, kind: "QUARANTINE",
      assetVersionId: receipt.assetVersionId, objectKey: quarantine.objectKey,
      sha256: quarantine.sha256, sizeBytes: quarantine.sizeBytes, registeredAt: receipt.completedAt,
    });
    return Object.freeze({
      receipt,
      receiptObject: canonicalRef(receiptLoaded.object, receipt.contentHash),
      inspectionReport: report,
      inspectionReportObject: canonicalRef(reportLoaded.object, report.contentHash),
      quarantineObject: quarantine,
    });
  }

  private async loadCanonicalJson(
    objectKey: string,
    generationKey: string,
    field: string,
  ): Promise<Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>> {
    let headed;
    try { headed = await this.storage.head(objectKey); }
    catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", `${field} lookup is uncertain.`); }
    if (!headed.exists) return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_ABSENT", `${field} is absent.`);
    if (
      headed.object.objectKey !== objectKey || headed.object.mimeType !== "application/json" ||
      !Number.isSafeInteger(headed.object.sizeBytes) || headed.object.sizeBytes < 1 || headed.object.sizeBytes > maximumCanonicalAuthorityBytesV1 ||
      headed.object.metadata["generation-key"] !== generationKey || headed.object.metadata.sha256 !== headed.object.sha256
    ) return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", `${field} physical metadata is invalid.`);
    let stream: Readable;
    try { stream = await this.storage.download(objectKey); }
    catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", `${field} download is uncertain.`); }
    const bytes = await readBounded(stream, maximumCanonicalAuthorityBytesV1, field);
    if (bytes.byteLength !== headed.object.sizeBytes || sha256(bytes) !== headed.object.sha256) {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", `${field} physical bytes do not match their metadata.`);
    }
    return Object.freeze({ object: headed.object, bytes });
  }

  private async verifyObject(
    object: ObjectStorageObject,
    artifactId: string,
    generationKey: string,
  ): Promise<ObjectStorageObject> {
    return verifyPhysicalObject(this.storage, {
        objectKey: object.objectKey,
        mimeType: object.mimeType,
        sizeBytes: object.sizeBytes,
        sha256: object.sha256,
        artifactId,
        generationKey,
    }, "DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID");
  }
}

interface LoadedRightsEvidence {
  readonly outcome: "RECORDED" | "REPLAYED";
  readonly evidence: DirectUserUploadRightsEvidenceV1;
  readonly object: ObjectStorageObject;
}

interface EvidenceRequest {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly ingestionId: string;
  readonly provisioningId: string;
  readonly actorId: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  readonly declaration: DirectUserUploadRightsDeclarationV1;
  readonly authorizedVideoInterval?: ArchiveVideoIntervalV1;
  readonly useContext: RightsUseContextV1;
  readonly assetId: string;
  readonly evidenceId: string;
  readonly evidenceObjectKey: string;
  readonly authority: VerifiedDirectImageAuthorityV1;
  readonly provenance: ReturnType<typeof createDirectUserUploadProvenanceV1>;
  readonly asset: ReturnType<typeof createAsset>;
}

type PolicyAuthority = ReturnType<typeof createDirectUserUploadRightsPolicyV1>;

function provisioningRequestHash(input: EvidenceRequest, authority: PolicyAuthority): string {
  // Keep the v1 hash shape so already-materialized v1 effects remain replayable.
  // On replay these hashes belong to the embedded policy, never the current factory.
  return createDirectUserUploadProvisioningRequestHashV1({
    schemaVersion: "direct-user-upload-provisioning-request.v1",
    workspaceId: input.workspaceId, channelProfileId: input.channelProfileId,
    ingestionId: input.ingestionId, provisioningId: input.provisioningId, actorId: input.actorId,
    title: input.title, tags: input.tags, entities: input.entities, author: input.provenance.author.value,
    rightsDeclaration: input.declaration, useContext: input.useContext, assetId: input.assetId,
    ...(input.authorizedVideoInterval === undefined ? {} : { authorizedVideoInterval: input.authorizedVideoInterval }),
    assetVersionId: input.authority.receipt.assetVersionId,
    assetSha256: input.authority.receipt.quarantineObject.sha256,
    acquisitionReceipt: input.authority.receiptObject,
    inspectionReport: input.authority.inspectionReportObject,
    quarantineObject: input.authority.receipt.quarantineObject,
    policyHash: authority.policy.contentHash,
    sourceProfileHash: authority.sourceProfile.contentHash,
  });
}

export class ProvisionDirectImageRightsCatalogV1 {
  private readonly authorityReader: VerifiedDirectImageAuthorityReader;
  private readonly expectedUseContext: RightsUseContextV1;

  public constructor(
    private readonly storage: ProductionObjectStorage,
    private readonly registry: DirectImageProvisioningObjectRegistry,
    private readonly catalog: AssetCatalogProvisioner,
    expectedUseContext: RightsUseContextV1,
    private readonly now: () => Date = () => new Date(),
    private readonly currentPolicy: (workspaceId: string) => PolicyAuthority = createDirectUserUploadRightsPolicyV1,
  ) {
    this.authorityReader = new VerifiedDirectImageAuthorityReader(storage, registry);
    this.expectedUseContext = normalizeRightsUseContextV1(expectedUseContext);
  }

  public async execute(input: ProvisionDirectImageRightsInputV1): Promise<ProvisionDirectImageRightsResultV1> {
    const workspaceId = text(input.workspaceId, "workspaceId");
    const channelProfileId = text(input.channelProfileId, "channelProfileId");
    const ingestionId = text(input.ingestionId, "ingestionId");
    const provisioningId = text(input.provisioningId, "provisioningId");
    const actorId = text(input.actorId, "actorId");
    text(input.correlationId, "correlationId");
    const title = text(input.title, "title", 256);
    const author = text(input.author, "author", 1_024);
    const tags = normalizeDirectImageCatalogLabelsV1(input.tags, "tags");
    const entities = normalizeDirectImageCatalogLabelsV1(input.entities, "entities");
    if (tags.length === 0 || entities.length === 0) {
      return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "At least one explicit tag and StoryFact entity are required for production selection.");
    }
    const useContext = normalizeRightsUseContextV1(input.useContext);
    if (!sameJson(useContext, this.expectedUseContext)) {
      return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "RightsUseContext does not match the production media.resolve_assets context.");
    }
    const declaration = normalizeDirectUserUploadRightsDeclarationV1(input.rightsDeclaration);
    const authorizedVideoInterval = input.authorizedVideoInterval === undefined
      ? undefined : normalizeArchiveVideoIntervalV1(input.authorizedVideoInterval);
    const authority = await this.authorityReader.load({ workspaceId, ingestionId,
      ...(authorizedVideoInterval === undefined ? {} : { archiveVideo: true as const }),
    });
    const probe = authorizedVideoInterval === undefined ? undefined : authority.inspectionReport.videoProbe;
    const videoDurationMs = probe === undefined ? null : archiveVideoProbeDurationMsV1(probe);
    if (authorizedVideoInterval !== undefined && (videoDurationMs === null || authorizedVideoInterval.endMs > videoDurationMs ||
        !useContext.attributionApplied)) {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "Archive video rights require a measured source interval and visible attribution.");
    }
    const assetId = createDirectImageAssetIdV1({
      workspaceId, ingestionId, assetVersionId: authority.receipt.assetVersionId,
      receiptContentHash: authority.receipt.contentHash,
    });
    const evidenceId = createDirectUserUploadEvidenceIdV1({
      workspaceId, channelProfileId, ingestionId,
      assetVersionId: authority.receipt.assetVersionId, provisioningId,
    });
    const evidenceObjectKey = directUserUploadRightsEvidenceObjectKeyV1({
      workspaceId, assetId, assetVersionId: authority.receipt.assetVersionId, evidenceId,
    });
    const originalObjectKey = directImageOriginalObjectKeyV1({
      workspaceId, assetId, assetVersionId: authority.receipt.assetVersionId,
    });
    const provenance = createDirectUserUploadProvenanceV1({
      ingestionId, receiptContentHash: authority.receipt.contentHash,
      completedAt: authority.receipt.completedAt, author,
    });
    const asset = createAsset({
      id: assetId,
      workspaceId,
      assetType: probe === undefined ? "IMAGE" : "VIDEO_CLIP",
      title,
      metadata: {
        objectKey: originalObjectKey,
        mimeType: probe?.mimeType ?? authority.inspectionReport.detectedMimeType!,
        sizeBytes: authority.receipt.quarantineObject.sizeBytes,
        sha256: authority.receipt.quarantineObject.sha256,
        dimensions: probe === undefined ? authority.inspectionReport.dimensions : { width: probe.width, height: probe.height },
        durationMs: videoDurationMs,
      },
      provenance,
      createdAt: new Date(authority.receipt.completedAt),
    });
    const loadedEvidence = await this.loadOrCreateEvidence({
      workspaceId, channelProfileId, ingestionId, provisioningId, actorId, title, tags, entities,
      declaration, useContext, assetId, evidenceId, evidenceObjectKey, authority, provenance, asset,
      ...(authorizedVideoInterval === undefined ? {} : { authorizedVideoInterval }),
    });
    const evidencePayload = loadedEvidence.evidence.payload;
    // A legacy partial S3 effect is retained by GC even if its legal authority
    // subsequently fails evaluation. It must never progress to ORIGINAL/catalog.
    await this.registerEvidenceGc(asset.id, authority.receipt.assetVersionId, loadedEvidence);
    const [searchRights, renderPlanFreezeRights] = this.evaluateEvidenceRights(asset, loadedEvidence.evidence, loadedEvidence.object.sha256);
    const videoIngestionDecision = authorizedVideoInterval === undefined ? undefined : evaluateDirectVideoAssetIngestionV1({
      receipt: authority.receipt, report: authority.inspectionReport, evidence: loadedEvidence.evidence, asset, searchRights, renderPlanFreezeRights,
    });
    const original = await this.promoteOriginal(authority, asset.id, originalObjectKey, asset.metadata.mimeType);
    await this.registerOriginalGc(asset.id, authority, original);
    const ingestionDecision = videoIngestionDecision ?? evaluateDirectImageAssetIngestionV1({
      receipt: authority.receipt,
      acquisitionReceiptObject: authority.receiptObject,
      report: authority.inspectionReport,
      inspectionReportObject: authority.inspectionReportObject,
      asset,
      assetVersionId: authority.receipt.assetVersionId,
      destinationObjectKey: originalObjectKey,
      provenanceComplete: true,
      rightsDecision: searchRights,
      rightsContext: { channelProfileId, useContext, evaluatedAt: evidencePayload.provisionedAt },
    });
    if (!ingestionDecision.usable || ingestionDecision.status !== "APPROVED") {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "Direct IMAGE ingestion did not produce an APPROVED usable authority.");
    }
    try {
      await this.catalog.recordKnownVersion({
        assetVersionId: authority.receipt.assetVersionId,
        asset,
        tags: evidencePayload.tags,
        entities: evidencePayload.entities,
        provenanceComplete: true,
        ingestionDecision,
        rightsDecisions: [searchRights, renderPlanFreezeRights],
        derivative: null,
      });
    } catch (error) { return persistenceFailure(error, "Asset Catalog"); }
    return Object.freeze({
      outcome: loadedEvidence.outcome,
      assetId: asset.id,
      assetVersionId: authority.receipt.assetVersionId,
      evidenceId,
      evidenceSha256: loadedEvidence.object.sha256,
      originalObjectKey,
      searchRightsDecisionId: searchRights.decisionId,
      renderPlanFreezeRightsDecisionId: renderPlanFreezeRights.decisionId,
    });
  }

  private async loadOrCreateEvidence(input: EvidenceRequest): Promise<LoadedRightsEvidence> {
    let headed;
    try { headed = await this.storage.head(input.evidenceObjectKey); }
    catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "Rights evidence lookup is uncertain."); }
    if (headed.exists) return this.loadExistingEvidence(input, headed.object);
    const policyAuthority = this.currentPolicy(input.workspaceId);
    const provisionedAt = this.now().toISOString();
    if (Number.isNaN(Date.parse(provisionedAt)) || new Date(provisionedAt).toISOString() !== provisionedAt) {
      return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "Provisioning clock did not produce canonical UTC.");
    }
    if (provisionedAt < input.authority.inspectionReport.inspectedAt) {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "Provisioning cannot precede the verified inspection.");
    }
    const search = recordHumanRightsDecisionV1({
      schemaVersion: "human-rights-decision.v1",
      decisionId: createDirectUserUploadHumanDecisionIdV1(input.evidenceId, "SEARCH"),
      decisionVersion: "1.0.0",
      assetVersionId: input.authority.receipt.assetVersionId,
      workspaceId: input.workspaceId,
      channelProfileId: input.channelProfileId,
      usePurpose: "SEARCH",
      useContext: input.useContext,
      decision: "ALLOW",
      evidenceIds: [input.evidenceId],
      restrictions: input.declaration.restrictions,
      decidedBy: input.actorId,
      decidedAt: provisionedAt,
      validFrom: provisionedAt,
      validUntil: input.declaration.validUntil,
    });
    const renderPlanFreeze = recordHumanRightsDecisionV1({
      schemaVersion: "human-rights-decision.v1",
      decisionId: createDirectUserUploadHumanDecisionIdV1(input.evidenceId, "RENDER_PLAN_FREEZE"),
      decisionVersion: "1.0.0",
      assetVersionId: input.authority.receipt.assetVersionId,
      workspaceId: input.workspaceId,
      channelProfileId: input.channelProfileId,
      usePurpose: "RENDER_PLAN_FREEZE",
      useContext: input.useContext,
      decision: "ALLOW",
      evidenceIds: [input.evidenceId],
      restrictions: input.declaration.restrictions,
      decidedBy: input.actorId,
      decidedAt: provisionedAt,
      validFrom: provisionedAt,
      validUntil: input.declaration.validUntil,
    });
    const evidence = createDirectUserUploadRightsEvidenceV1({
      provisioningId: input.provisioningId,
      evidenceId: input.evidenceId,
      evidenceObjectKey: input.evidenceObjectKey,
      workspaceId: input.workspaceId,
      channelProfileId: input.channelProfileId,
      ingestionId: input.ingestionId,
      assetId: input.assetId,
      assetVersionId: input.authority.receipt.assetVersionId,
      assetSha256: input.authority.receipt.quarantineObject.sha256,
      sourceCategory: "USER_UPLOAD",
      acquisitionReceipt: input.authority.receiptObject,
      inspectionReport: input.authority.inspectionReportObject,
      quarantineObject: input.authority.receipt.quarantineObject,
      provenance: directUserUploadProvenanceEvidenceV1(input.provenance),
      rightsDeclaration: input.declaration,
      ...(input.authorizedVideoInterval === undefined ? {} : { authorizedVideoInterval: input.authorizedVideoInterval }),
      decidedBy: input.actorId,
      useContext: input.useContext,
      policy: policyAuthority.policy,
      sourceProfile: policyAuthority.sourceProfile,
      humanDecisions: { search, renderPlanFreeze },
      title: input.title,
      tags: input.tags,
      entities: input.entities,
      provisioningRequestHash: provisioningRequestHash(input, policyAuthority),
      provisionedAt,
    });
    const bytes = Buffer.from(canonicalDirectUserUploadRightsEvidenceV1(evidence), "utf8");
    if (bytes.byteLength > maximumCanonicalAuthorityBytesV1) {
      return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "Canonical Rights evidence exceeds its immutable bound.");
    }
    const physicalSha256 = sha256(bytes);
    // This is a pure eligibility preview using the exact bytes that will be
    // written. No S3/GC/ORIGINAL effect is allowed unless both purposes ALLOW.
    this.evaluateEvidenceRights(input.asset, evidence, physicalSha256);
    const request = () => createProductionObjectStoragePutIfAbsentRequest({
      objectKey: input.evidenceObjectKey,
      body: Readable.from([bytes]),
      mimeType: "application/json",
      sizeBytes: bytes.byteLength,
      sha256: physicalSha256,
      metadata: {
        "artifact-id": input.authority.receipt.assetVersionId,
        "generation-key": `rights-evidence-${input.evidenceId}`,
        sha256: physicalSha256,
      },
    });
    let created = false;
    try { created = (await this.storage.putIfAbsent(request())).outcome === "CREATED"; }
    catch { /* An unknown write is reconciled below without a blind retry. */ }
    let reconciled;
    try { reconciled = await this.storage.head(input.evidenceObjectKey); }
    catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "Rights evidence write outcome is uncertain."); }
    if (!reconciled.exists) return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "The required Rights evidence object is proven absent after the write attempt.");
    const winner = await this.loadExistingEvidence(input, reconciled.object);
    return Object.freeze({ ...winner, outcome: created ? "RECORDED" : "REPLAYED" });
  }

  private async loadExistingEvidence(
    expected: EvidenceRequest,
    headed: ObjectStorageObject,
  ): Promise<LoadedRightsEvidence> {
    if (
      headed.objectKey !== expected.evidenceObjectKey || headed.mimeType !== "application/json" ||
      !Number.isSafeInteger(headed.sizeBytes) || headed.sizeBytes < 1 || headed.sizeBytes > maximumCanonicalAuthorityBytesV1 ||
      headed.metadata["artifact-id"] !== expected.authority.receipt.assetVersionId ||
      headed.metadata["generation-key"] !== `rights-evidence-${expected.evidenceId}` ||
      headed.metadata.sha256 !== headed.sha256
    ) return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "Existing Rights evidence metadata is divergent.");
    let stream: Readable;
    try { stream = await this.storage.download(expected.evidenceObjectKey); }
    catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "Existing Rights evidence could not be downloaded with certainty."); }
    const bytes = await readBounded(stream, maximumCanonicalAuthorityBytesV1, "Rights evidence", "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
    if (bytes.byteLength !== headed.sizeBytes || sha256(bytes) !== headed.sha256) {
      return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "Existing Rights evidence physical identity is divergent.");
    }
    let evidence: DirectUserUploadRightsEvidenceV1;
    try {
      evidence = rehydrateDirectUserUploadRightsEvidenceV1(
        JSON.parse(Buffer.from(bytes).toString("utf8")) as DirectUserUploadRightsEvidenceV1,
      );
    } catch {
      return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "Existing Rights evidence is not valid canonical authority.");
    }
    if (Buffer.from(canonicalDirectUserUploadRightsEvidenceV1(evidence), "utf8").compare(Buffer.from(bytes)) !== 0) {
      return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "Existing Rights evidence bytes are not canonical.");
    }
    const payload = evidence.payload;
    if (
      payload.workspaceId !== expected.workspaceId || payload.channelProfileId !== expected.channelProfileId ||
      payload.ingestionId !== expected.ingestionId || payload.provisioningId !== expected.provisioningId ||
      payload.assetId !== expected.assetId || payload.assetVersionId !== expected.authority.receipt.assetVersionId ||
      payload.assetSha256 !== expected.authority.receipt.quarantineObject.sha256 || payload.evidenceId !== expected.evidenceId ||
      payload.evidenceObjectKey !== expected.evidenceObjectKey || payload.decidedBy !== expected.actorId ||
      payload.provisioningRequestHash !== provisioningRequestHash(expected, payload) ||
      payload.title !== expected.title || !sameJson(payload.tags, expected.tags) || !sameJson(payload.entities, expected.entities) ||
      !sameJson(payload.provenance, directUserUploadProvenanceEvidenceV1(expected.provenance)) ||
      !sameJson(payload.rightsDeclaration, expected.declaration) || !sameJson(payload.useContext, expected.useContext) ||
      !sameJson(payload.authorizedVideoInterval ?? null, expected.authorizedVideoInterval ?? null) ||
      payload.provisionedAt < expected.authority.inspectionReport.inspectedAt ||
      !sameJson(payload.acquisitionReceipt, expected.authority.receiptObject) ||
      !sameJson(payload.inspectionReport, expected.authority.inspectionReportObject) ||
      !sameJson(payload.quarantineObject, expected.authority.receipt.quarantineObject)
    ) return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "Existing Rights evidence belongs to a divergent provisioning request.");
    const object = await verifyPhysicalObject(this.storage, {
        objectKey: headed.objectKey, mimeType: "application/json", sizeBytes: headed.sizeBytes, sha256: headed.sha256,
        artifactId: expected.authority.receipt.assetVersionId, generationKey: `rights-evidence-${expected.evidenceId}`,
    }, "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
    return Object.freeze({ outcome: "REPLAYED", evidence, object });
  }

  private evaluateEvidenceRights(
    asset: ReturnType<typeof createAsset>,
    authority: DirectUserUploadRightsEvidenceV1,
    physicalSha256: string,
  ): readonly [RightsDecisionV1, RightsDecisionV1] {
    const payload = authority.payload;
    const evidence: RightsEvidenceV1 = Object.freeze({
      evidenceId: payload.evidenceId,
      assetVersionId: payload.assetVersionId,
      evidenceKind: directUserUploadRightsEvidenceKindV1,
      contentHash: physicalSha256,
      evidenceObjectKey: payload.evidenceObjectKey,
      status: "VERIFIED",
      verifiedAt: payload.provisionedAt,
      validFrom: payload.provisionedAt,
      validUntil: payload.rightsDeclaration.validUntil,
    });
    return Object.freeze([
      this.evaluateRights("SEARCH", asset, payload.assetVersionId, evidence, authority),
      this.evaluateRights("RENDER_PLAN_FREEZE", asset, payload.assetVersionId, evidence, authority),
    ]);
  }

  private evaluateRights(
    purpose: "SEARCH" | "RENDER_PLAN_FREEZE",
    asset: ReturnType<typeof createAsset>,
    assetVersionId: string,
    evidence: RightsEvidenceV1,
    authority: DirectUserUploadRightsEvidenceV1,
  ): RightsDecisionV1 {
    const humanDecision = purpose === "SEARCH"
      ? authority.payload.humanDecisions.search
      : authority.payload.humanDecisions.renderPlanFreeze;
    const decision = evaluateAssetRightsV1({
      decisionId: createDirectUserUploadRightsDecisionIdV1(authority.payload.evidenceId, purpose),
      assetVersionId,
      asset,
      sourceCategory: "USER_UPLOAD",
      policy: authority.payload.policy,
      workspaceSourceProfileId: authority.payload.sourceProfile.profileId,
      channelSourceProfileId: null,
      evidence: [evidence],
      humanDecision,
      parentDecisions: [],
      context: {
        workspaceId: authority.payload.workspaceId,
        channelProfileId: authority.payload.channelProfileId,
        usePurpose: purpose,
        useContext: authority.payload.useContext,
        evaluatedAt: authority.payload.provisionedAt,
      },
    });
    if (decision.decision !== "ALLOW") {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", `${purpose} Rights did not produce explicit ALLOW.`);
    }
    assertRightsDecisionAllowsUse({
      decision,
      assetVersionId,
      workspaceId: authority.payload.workspaceId,
      channelProfileId: authority.payload.channelProfileId,
      usePurpose: purpose,
      useContext: authority.payload.useContext,
      at: authority.payload.provisionedAt,
    });
    return decision;
  }

  private async registerEvidenceGc(
    assetId: string,
    assetVersionId: string,
    loaded: LoadedRightsEvidence,
  ): Promise<void> {
    const object = createAssetGcObjectV1({
      schemaVersion: "asset-gc-object.v1",
      objectId: `rights-evidence-${loaded.evidence.payload.evidenceId}`,
      workspaceId: loaded.evidence.payload.workspaceId,
      kind: "RIGHTS_EVIDENCE",
      status: "ACTIVE",
      assetId,
      assetVersionId,
      derivativeId: null,
      parentObjectId: null,
      canonicalObjectId: null,
      objectKey: loaded.object.objectKey,
      sha256: loaded.object.sha256,
      sizeBytes: loaded.object.sizeBytes,
      reproducible: false,
      registeredAt: loaded.evidence.payload.provisionedAt,
      terminalAt: null,
      deletedAt: null,
    });
    try { await this.registry.registerObject(object); }
    catch (error) { return persistenceFailure(error, "RIGHTS_EVIDENCE GC"); }
  }

  private async promoteOriginal(
    authority: VerifiedDirectImageAuthorityV1,
    assetId: string,
    objectKey: string,
    mimeType: string,
  ): Promise<ObjectStorageObject> {
    let source: Readable;
    try { source = await this.storage.download(authority.receipt.quarantineObject.objectKey); }
    catch { return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "QUARANTINE download for ORIGINAL promotion is uncertain."); }
    const request = createProductionObjectStoragePutIfAbsentRequest({
      objectKey,
      body: source,
      mimeType,
      sizeBytes: authority.receipt.quarantineObject.sizeBytes,
      sha256: authority.receipt.quarantineObject.sha256,
      metadata: {
        "artifact-id": authority.receipt.assetVersionId,
        "generation-key": `original-${authority.receipt.assetVersionId}`,
        sha256: authority.receipt.quarantineObject.sha256,
      },
    });
    try { await this.storage.putIfAbsent(request); }
    catch {
      // The provider result may be unknown. Verification below is the only
      // authority that permits the workflow to continue.
    }
    const object = await verifyPhysicalObject(this.storage, {
        objectKey,
        mimeType,
        sizeBytes: authority.receipt.quarantineObject.sizeBytes,
        sha256: authority.receipt.quarantineObject.sha256,
        artifactId: authority.receipt.assetVersionId,
        generationKey: `original-${authority.receipt.assetVersionId}`,
    }, "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
    if (!object.objectKey.startsWith(`workspaces/${authority.receipt.workspaceId}/assets/${assetId}/`)) {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "ORIGINAL escaped its Asset namespace.");
    }
    return object;
  }

  private async registerOriginalGc(
    assetId: string,
    authority: VerifiedDirectImageAuthorityV1,
    original: ObjectStorageObject,
  ): Promise<void> {
    const object = createAssetGcObjectV1({
      schemaVersion: "asset-gc-object.v1",
      objectId: `direct-image-original-${authority.receipt.assetVersionId}`,
      workspaceId: authority.receipt.workspaceId,
      kind: "ORIGINAL",
      status: "ACTIVE",
      assetId,
      assetVersionId: authority.receipt.assetVersionId,
      derivativeId: null,
      parentObjectId: null,
      canonicalObjectId: null,
      objectKey: original.objectKey,
      sha256: original.sha256,
      sizeBytes: original.sizeBytes,
      reproducible: false,
      registeredAt: authority.inspectionReport.inspectedAt,
      terminalAt: null,
      deletedAt: null,
    });
    try { await this.registry.registerObject(object); }
    catch (error) { return persistenceFailure(error, "ORIGINAL GC"); }
  }
}
