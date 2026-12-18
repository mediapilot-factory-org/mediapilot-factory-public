import {
  canonicalThumbnailAuthorityV1, createAssetGcObjectV1, createDirectImageAssetIdV1,
  createDirectUserUploadEvidenceIdV1, createDirectUserUploadRightsDecisionIdV1,
  directImageOriginalObjectKeyV1, directUserUploadProvenanceEvidenceV1,
  directUserUploadRightsEvidenceKindV1, directUserUploadRightsEvidenceObjectKeyV1,
  evaluateAssetRightsV1, normalizeRightsUseContextV1, rehydrateDirectUserUploadRightsEvidenceV1,
  type DirectUserUploadRightsEvidenceV1, type DirectImageCanonicalEvidenceRefV1, type RightsUseContextV1,
} from "@mediapilot/domain";
import { DirectImageProvisioningError, VerifiedDirectImageAuthorityReader, type DirectImageProvisioningObjectRegistry } from "../asset-ingestion/direct-image-rights-catalog-provisioning.js";
import { AssetCatalogIntegrityError, type AssetCatalogProvisioner, type AssetCatalogVersionV1 } from "../media-production/production-media-authorities.js";
import type { ProductionObjectStorage } from "../object-storage/object-storage.js";
import { readThumbnailPhysicalV1, reconcileThumbnailGcV1, thumbnailFailure, thumbnailInfrastructureFailure } from "./thumbnail-evidence-storage.js";

export interface ThumbnailAssetCatalog extends AssetCatalogProvisioner {
  findExactProvisionedVersion(input: Readonly<{ workspaceId: string; channelProfileId: string; assetVersionId: string; useContext: RightsUseContextV1 }>): Promise<AssetCatalogVersionV1 | null>;
}
export interface VerifiedThumbnailParentV1 {
  readonly parent: DirectUserUploadRightsEvidenceV1;
  readonly parentObject: DirectImageCanonicalEvidenceRefV1;
  readonly version: AssetCatalogVersionV1;
}
const same = (a: unknown, b: unknown) => canonicalThumbnailAuthorityV1(a) === canonicalThumbnailAuthorityV1(b);

/** Read-only B2 adapter. Never calls B2 provisioning, inspection or promotion. */
export class VerifiedThumbnailDirectImageReader {
  public constructor(private readonly storage: ProductionObjectStorage, private readonly registry: DirectImageProvisioningObjectRegistry, private readonly catalog: ThumbnailAssetCatalog, private readonly maximumSourceBytes = 5_000_000) {}
  public async load(input: Readonly<{ workspaceId: string; channelProfileId: string; assetVersionId: string; ingestionId: string; provisioningId: string }>): Promise<VerifiedThumbnailParentV1> {
    let b1;
    try { b1 = await new VerifiedDirectImageAuthorityReader(this.storage, this.registry).load(input); }
    catch (error) {
      if (error instanceof DirectImageProvisioningError) return thumbnailFailure(error.code === "DIRECT_IMAGE_PROVISIONING_AUTHORITY_ABSENT" ? "THUMBNAIL_AUTHORITY_ABSENT" : error.code === "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED" ? "THUMBNAIL_RECONCILIATION_REQUIRED" : "THUMBNAIL_INTEGRITY_CONFLICT", "The B1 parent authority is absent, invalid or uncertain.");
      return thumbnailInfrastructureFailure(error, "B1 parent authority");
    }
    if (b1.receipt.assetVersionId !== input.assetVersionId) return thumbnailFailure("THUMBNAIL_INVALID", "Requested thumbnail version differs from B1.");
    const assetId = createDirectImageAssetIdV1({ ...input, receiptContentHash: b1.receipt.contentHash });
    const evidenceId = createDirectUserUploadEvidenceIdV1(input);
    const key = directUserUploadRightsEvidenceObjectKeyV1({ ...input, assetId, evidenceId });
    const loaded = await readThumbnailPhysicalV1(this.storage, { objectKey: key, mimeType: "application/json", artifactId: input.assetVersionId, generationKey: `rights-evidence-${evidenceId}` }, 262144);
    if (!loaded) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "Required B2 legal evidence is absent.");
    let parent: DirectUserUploadRightsEvidenceV1;
    try {
      parent = rehydrateDirectUserUploadRightsEvidenceV1(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(loaded.bytes)));
      if (canonicalThumbnailAuthorityV1(parent) !== Buffer.from(loaded.bytes).toString("utf8")) throw new Error("Noncanonical parent");
    } catch { return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "B2 legal evidence is corrupt or noncanonical."); }
    const p = parent.payload;
    if (p.workspaceId !== input.workspaceId || p.channelProfileId !== input.channelProfileId || p.ingestionId !== input.ingestionId || p.provisioningId !== input.provisioningId || p.assetId !== assetId || p.assetVersionId !== input.assetVersionId || p.assetSha256 !== b1.receipt.quarantineObject.sha256 || p.evidenceId !== evidenceId || p.evidenceObjectKey !== key || !same(p.acquisitionReceipt, b1.receiptObject) || !same(p.inspectionReport, b1.inspectionReportObject) || !same(p.quarantineObject, b1.receipt.quarantineObject) || p.provisionedAt < b1.inspectionReport.inspectedAt) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "B2 does not bind the verified B1 authority.");
    await reconcileThumbnailGcV1(this.registry, createAssetGcObjectV1({ schemaVersion: "asset-gc-object.v1", workspaceId: input.workspaceId, objectId: `rights-evidence-${evidenceId}`, kind: "RIGHTS_EVIDENCE", status: "ACTIVE", assetId, assetVersionId: input.assetVersionId, derivativeId: null, parentObjectId: null, canonicalObjectId: null, objectKey: key, sha256: loaded.object.sha256, sizeBytes: loaded.object.sizeBytes, reproducible: false, registeredAt: p.provisionedAt, terminalAt: null, deletedAt: null }), false);
    let version;
    try { version = await this.catalog.findExactProvisionedVersion({ ...input, useContext: normalizeRightsUseContextV1(p.useContext) }); }
    catch (error) { if (error instanceof AssetCatalogIntegrityError) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Exact B2 catalogue is contradictory."); return thumbnailInfrastructureFailure(error, "Exact B2 catalogue"); }
    if (!version) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "B2 AssetVersion is not already catalogued.");
    const asset = version.asset;
    const originalKey = directImageOriginalObjectKeyV1({ ...input, assetId });
    if (asset.id !== assetId || asset.workspaceId !== input.workspaceId || asset.assetType !== "IMAGE" || asset.metadata.sha256 !== p.assetSha256 || asset.metadata.objectKey !== originalKey || asset.metadata.sizeBytes !== b1.receipt.quarantineObject.sizeBytes || asset.metadata.mimeType !== b1.inspectionReport.detectedMimeType || !same(asset.metadata.dimensions, b1.inspectionReport.dimensions) || !same(directUserUploadProvenanceEvidenceV1(asset.provenance), p.provenance) || asset.title !== p.title || !same(version.tags, p.tags) || !same(version.entities, p.entities) || !version.provenanceComplete || version.derivative !== null || version.ingestionDecision?.schemaVersion !== "direct-image-asset-ingestion-decision.v1" || version.ingestionDecision.status !== "APPROVED" || !version.ingestionDecision.usable || version.ingestionDecision.destinationObjectKey !== originalKey) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Catalogued B2 version diverges from its source authority.");
    if (asset.metadata.sizeBytes > this.maximumSourceBytes) return thumbnailFailure("THUMBNAIL_INVALID", "Source exceeds its authorized byte bound.");
    for (const purpose of ["SEARCH", "RENDER_PLAN_FREEZE"] as const) {
      const humanDecision = purpose === "SEARCH" ? p.humanDecisions.search : p.humanDecisions.renderPlanFreeze;
      const expected = evaluateAssetRightsV1({ decisionId: createDirectUserUploadRightsDecisionIdV1(evidenceId, purpose), assetVersionId: input.assetVersionId, asset, sourceCategory: "USER_UPLOAD", policy: p.policy, workspaceSourceProfileId: p.sourceProfile.profileId, channelSourceProfileId: null, evidence: [{ evidenceId, assetVersionId: input.assetVersionId, evidenceKind: directUserUploadRightsEvidenceKindV1, contentHash: loaded.object.sha256, evidenceObjectKey: key, status: "VERIFIED", verifiedAt: p.provisionedAt, validFrom: p.provisionedAt, validUntil: p.rightsDeclaration.validUntil }], humanDecision, parentDecisions: [], context: { workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, usePurpose: purpose, useContext: p.useContext, evaluatedAt: p.provisionedAt } });
      if (expected.decision !== "ALLOW" || !version.rightsDecisions.some((decision) => same(decision, expected)) || (purpose === "SEARCH" && (version.ingestionDecision.rightsDecisionId !== expected.decisionId))) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "B2 SEARCH/freeze catalogue authority is missing or divergent.");
    }
    const original = await readThumbnailPhysicalV1(this.storage, { objectKey: originalKey, mimeType: asset.metadata.mimeType, artifactId: input.assetVersionId, generationKey: `original-${input.assetVersionId}`, sha256: asset.metadata.sha256, sizeBytes: asset.metadata.sizeBytes }, this.maximumSourceBytes);
    if (!original) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "Required B2 original is absent.");
    await reconcileThumbnailGcV1(this.registry, createAssetGcObjectV1({ schemaVersion: "asset-gc-object.v1", workspaceId: input.workspaceId, objectId: `direct-image-original-${input.assetVersionId}`, kind: "ORIGINAL", status: "ACTIVE", assetId, assetVersionId: input.assetVersionId, derivativeId: null, parentObjectId: null, canonicalObjectId: null, objectKey: originalKey, sha256: original.object.sha256, sizeBytes: original.object.sizeBytes, reproducible: false, registeredAt: b1.inspectionReport.inspectedAt, terminalAt: null, deletedAt: null }), false);
    return { parent, parentObject: { objectKey: key, sha256: loaded.object.sha256, sizeBytes: loaded.object.sizeBytes, contentHash: parent.payloadHash }, version };
  }
}
