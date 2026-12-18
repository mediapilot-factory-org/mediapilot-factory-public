import { createHash } from "node:crypto";

import {
  createAsset,
  evaluateAssetRightsV1,
  officialThumbnailTemplateV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type RightsDecisionValue,
  type ThumbnailRequestV1,
  type ThumbnailVisualV1,
} from "../src/index.js";

export const thumbnailWorkspaceId = "workspace-thumbnail";
export const thumbnailChannelProfileId = "channel-thumbnail";
export const thumbnailAssetVersionId = "asset-version-thumbnail";
export const thumbnailUseContext = Object.freeze({ platform: "YOUTUBE", territory: "EU", transformations: Object.freeze(["CROP"]), attributionApplied: true });
export const thumbnailAssetBytes = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9NwAAAABJRU5ErkJggg==", "base64"));
const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");

export function thumbnailRequest(options: Readonly<{ readonly workspaceId?:string;readonly channelProfileId?:string;readonly assetId?: string; readonly bytes?: Uint8Array; readonly decision?: RightsDecisionValue; readonly evaluatedAt?: string; readonly validUntil?: string | null }> = {}): ThumbnailRequestV1 & Readonly<{ readonly visual: ThumbnailVisualV1 }> {
  const fixtureWorkspaceId=options.workspaceId??thumbnailWorkspaceId;
  const fixtureChannelProfileId=options.channelProfileId??thumbnailChannelProfileId;
  const assetId = options.assetId ?? "asset-thumbnail";
  const bytes = options.bytes ?? thumbnailAssetBytes;
  const assetSha256 = digest(bytes);
  const decisionValue = options.decision ?? "ALLOW";
  const profile = validateRightsSourceProfileV1({ schemaVersion: "rights-source-profile.v1", profileId: `profile-thumbnail-${decisionValue.toLowerCase()}`, profileVersion: "1.0.0", workspaceId: fixtureWorkspaceId, scope: "WORKSPACE", channelProfileId: null, sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: decisionValue, requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source", "sourceIdentifier", "occurredAt", "author"], restrictions: [], validatedBy: "rights-owner", validatedAt: "2026-08-01T08:00:00.000Z", validFrom: "2026-08-01T09:00:00.000Z", validUntil: null });
  const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: `rights-policy-thumbnail-${decisionValue.toLowerCase()}`, policyVersion: "1.0.0", workspaceId: fixtureWorkspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: "rights-owner", publishedAt: "2026-08-02T18:00:00.000Z" });
  const asset = createAsset({ id: assetId, workspaceId: fixtureWorkspaceId, assetType: "IMAGE", title: "thumbnail-image", metadata: { objectKey: `workspaces/${fixtureWorkspaceId}/assets/${assetId}/versions/${thumbnailAssetVersionId}`, mimeType: "image/png", sizeBytes: bytes.byteLength, sha256: assetSha256, dimensions: { width: 1, height: 1 }, durationMs: null }, provenance: { source: { status: "KNOWN", value: "Validated library" }, sourceUrl: { status: "KNOWN", value: "https://assets.example.test/thumbnail" }, sourceIdentifier: { status: "KNOWN", value: "thumbnail-001" }, occurredAt: { status: "KNOWN", value: new Date("2026-08-01T10:00:00.000Z") }, author: { status: "KNOWN", value: "Example creator" } }, createdAt: new Date("2026-08-02T10:00:00.000Z") });
  const decision = evaluateAssetRightsV1({ decisionId: `rights-thumbnail-${decisionValue.toLowerCase()}-${assetId}`, assetVersionId: thumbnailAssetVersionId, asset, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null, evidence: [{ evidenceId: `evidence-thumbnail-${assetId}`, assetVersionId: thumbnailAssetVersionId, evidenceKind: "LICENSE_MANIFEST", contentHash: "b".repeat(64), evidenceObjectKey: `workspaces/${fixtureWorkspaceId}/rights/evidence-thumbnail-${assetId}`, status: "VERIFIED", verifiedAt: "2026-08-01T08:00:00.000Z", validFrom: "2026-08-01T09:00:00.000Z", validUntil: options.validUntil ?? null }], humanDecision: null, parentDecisions: [], context: { workspaceId: fixtureWorkspaceId, channelProfileId: fixtureChannelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext: thumbnailUseContext, evaluatedAt: "2026-08-03T10:00:00.000Z" } });
  return { schemaVersion: "thumbnail-request.v1", workspaceId: fixtureWorkspaceId, channelProfileId: fixtureChannelProfileId, template: officialThumbnailTemplateV1, title: "UNE HISTOIRE CLAIRE", foreground: "#ffffff", background: "#102030", visual: { assetId, assetVersionId: thumbnailAssetVersionId, assetSha256, objectKey: asset.metadata.objectKey, mimeType: "image/png", assetBytesBase64: Buffer.from(bytes).toString("base64"), rightsDecision: decision, useContext: thumbnailUseContext, evaluatedAt: options.evaluatedAt ?? "2026-08-03T10:00:00.000Z" } };
}
