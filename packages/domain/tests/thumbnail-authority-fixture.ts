import assert from "node:assert/strict";


import {
  createAsset,
  createDirectAssetAcquisitionReceiptV1,
  createDirectImageAssetIdV1,
  createDirectImageInspectionReportV1,
  createDirectUserUploadEvidenceIdV1,
  createDirectUserUploadHumanDecisionIdV1,
  createDirectUserUploadProvenanceV1,
  createDirectUserUploadRightsEvidenceV1,
  createDirectUserUploadRightsPolicyV1,
  directImageOriginalObjectKeyV1,
  directUserUploadProvenanceEvidenceV1,
  directUserUploadRightsEvidenceObjectKeyV1,
  evaluateAssetRightsV1,
  evaluateDirectImageAssetIngestionV1,
  hashDirectUserUploadRightsEvidenceV1,
  isDirectUserUploadProvenanceCompleteV1,
  normalizeDirectUserUploadRightsDeclarationV1,
  normalizeRightsUseContextV1,
  recordHumanRightsDecisionV1,
  rehydrateDirectImageAssetIngestionDecisionV1,
  rehydrateDirectUserUploadRightsEvidenceV1,
  type RightsEvidenceV1,
} from "../src/index.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const channelProfileId = "22222222-2222-4222-8222-222222222222";
const ingestionId = "33333333-3333-4333-8333-333333333333";
const provisioningId = "44444444-4444-4444-8444-444444444444";
const assetVersionId = "direct-image-v1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const provisionedAt = "2026-08-31T09:00:00.000Z";
const quarantine = Object.freeze({
  objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/image`,
  sha256: "a".repeat(64),
  sizeBytes: 128,
});

export function thumbnailParentFixture() {
  const receipt = createDirectAssetAcquisitionReceiptV1({
    schemaVersion: "direct-asset-acquisition-receipt.v1",
    ingestionId,
    workspaceId,
    assetVersionId,
    assetType: "IMAGE",
    acquisitionKind: "USER_UPLOAD",
    actor: { type: "USER", id: "uploader" },
    quarantineObject: quarantine,
    createdAt: "2026-08-31T08:00:00.000Z",
    completedAt: "2026-08-31T08:01:00.000Z",
  });
  const report = createDirectImageInspectionReportV1({
    schemaVersion: "direct-image-inspection-report.v1",
    ingestionId,
    workspaceId,
    assetVersionId,
    quarantineObject: quarantine,
    status: "PASSED",
    detectedMimeType: "image/png",
    parserStatus: "VALID",
    dimensions: { width: 16, height: 8 },
    flags: {
      activeContentDetected: false,
      archiveDetected: false,
      encryptedContentDetected: false,
      polyglotDetected: false,
      trailingDataDetected: false,
    },
    malware: { status: "CLEAN", engineVersion: "clamav-1", signaturesVersion: "sig-1" },
    reasons: [],
    inspectorVersion: "direct-image-inspector-v1",
    inspectedAt: "2026-08-31T08:02:00.000Z",
  });
  const assetId = createDirectImageAssetIdV1({ workspaceId, ingestionId, assetVersionId, receiptContentHash: receipt.contentHash });
  const evidenceId = createDirectUserUploadEvidenceIdV1({ workspaceId, channelProfileId, ingestionId, assetVersionId, provisioningId });
  const evidenceObjectKey = directUserUploadRightsEvidenceObjectKeyV1({ workspaceId, assetId, assetVersionId, evidenceId });
  const originalObjectKey = directImageOriginalObjectKeyV1({ workspaceId, assetId, assetVersionId });
  const provenance = createDirectUserUploadProvenanceV1({
    ingestionId, receiptContentHash: receipt.contentHash, completedAt: receipt.completedAt, author: "Real Creator",
  });
  const asset = createAsset({
    id: assetId,
    workspaceId,
    assetType: "IMAGE",
    title: "Verified image",
    metadata: {
      objectKey: originalObjectKey,
      mimeType: "image/png",
      sizeBytes: quarantine.sizeBytes,
      sha256: quarantine.sha256,
      dimensions: report.dimensions,
      durationMs: null,
    },
    provenance,
    createdAt: new Date(receipt.completedAt),
  });
  const useContext = normalizeRightsUseContextV1({
    platform: "YOUTUBE", territory: "FR", transformations: ["SCALE", "CROP"], attributionApplied: true,
  });
  const declaration = normalizeDirectUserUploadRightsDeclarationV1({
    basis: "UPLOADER_IS_RIGHTSHOLDER",
    rightsHolder: "Real Creator",
    authorizationReference: null,
    accepted: true,
    perpetual: true,
    validUntil: null,
    restrictions: [{ key: "TERRITORY", value: "FR" }],
  });
  const { policy, sourceProfile } = createDirectUserUploadRightsPolicyV1(workspaceId);
  const human = (purpose: "SEARCH" | "RENDER_PLAN_FREEZE") => recordHumanRightsDecisionV1({
    schemaVersion: "human-rights-decision.v1",
    decisionId: createDirectUserUploadHumanDecisionIdV1(evidenceId, purpose),
    decisionVersion: "1.0.0",
    assetVersionId,
    workspaceId,
    channelProfileId,
    usePurpose: purpose,
    useContext,
    decision: "ALLOW",
    evidenceIds: [evidenceId],
    restrictions: declaration.restrictions,
    decidedBy: "owner",
    decidedAt: provisionedAt,
    validFrom: provisionedAt,
    validUntil: null,
  });
  const searchHuman = human("SEARCH");
  const freezeHuman = human("RENDER_PLAN_FREEZE");
  const evidenceDocument = createDirectUserUploadRightsEvidenceV1({
    provisioningId,
    evidenceId,
    evidenceObjectKey,
    workspaceId,
    channelProfileId,
    ingestionId,
    assetId,
    assetVersionId,
    assetSha256: quarantine.sha256,
    sourceCategory: "USER_UPLOAD",
    acquisitionReceipt: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`,
      sha256: "b".repeat(64), sizeBytes: 1_024, contentHash: receipt.contentHash,
    },
    inspectionReport: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json`,
      sha256: "c".repeat(64), sizeBytes: 1_024, contentHash: report.contentHash,
    },
    quarantineObject: quarantine,
    provenance: directUserUploadProvenanceEvidenceV1(provenance),
    rightsDeclaration: declaration,
    decidedBy: "owner",
    useContext,
    policy,
    sourceProfile,
    humanDecisions: { search: searchHuman, renderPlanFreeze: freezeHuman },
    title: asset.title,
    tags: ["verified"],
    entities: ["fact-1"],
    provisioningRequestHash: "d".repeat(64),
    provisionedAt,
  });
  const rightsEvidence: RightsEvidenceV1 = {
    evidenceId,
    assetVersionId,
    evidenceKind: "USER_UPLOAD_RIGHTS_DECLARATION_V1",
    contentHash: "e".repeat(64),
    evidenceObjectKey,
    status: "VERIFIED",
    verifiedAt: provisionedAt,
    validFrom: provisionedAt,
    validUntil: null,
  };
  const rights = (purpose: "SEARCH" | "RENDER_PLAN_FREEZE") => evaluateAssetRightsV1({
    decisionId: `rights-${purpose.toLowerCase()}`,
    assetVersionId,
    asset,
    sourceCategory: "USER_UPLOAD",
    policy,
    workspaceSourceProfileId: sourceProfile.profileId,
    channelSourceProfileId: null,
    evidence: [rightsEvidence],
    humanDecision: purpose === "SEARCH" ? searchHuman : freezeHuman,
    parentDecisions: [],
    context: { workspaceId, channelProfileId, usePurpose: purpose, useContext, evaluatedAt: provisionedAt },
  });
  return { receipt, report, asset, provenance, useContext, policy, sourceProfile, evidenceDocument, rights };
}
