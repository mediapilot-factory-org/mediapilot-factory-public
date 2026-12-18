export interface ProvisionThumbnailRequestV1 {
  readonly schemaVersion: "thumbnail-provisioning-request.v1";
  readonly parentDirectImageProvision: Readonly<{ ingestionId: string; provisioningId: string }>;
  readonly presentation: Readonly<{ profileId: string; profileVersion: string; foreground: string; background: string }>;
  readonly authorization: Readonly<{ usePurpose: "THUMBNAIL_COMPOSITION"; accepted: true; justification: string }>;
}
export interface ProvisionThumbnailResponseV1 {
  readonly schemaVersion: "thumbnail-provisioning-response.v1";
  readonly outcome: "RECORDED" | "REPLAYED";
  readonly assetVersionId: string;
  readonly slotId: string;
  readonly evidenceId: string;
  readonly evidenceSha256: string;
  readonly rightsDecisionId: string;
  readonly rightsDecisionHash: string;
  readonly presentationProfileId: string;
  readonly presentationProfileHash: string;
}
export interface ReviewEvidenceResponseV1 {
  readonly schemaVersion: "production-review-evidence.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly storyId: string;
  readonly finalMediaIdentity: string;
  readonly quality: Readonly<{ evidenceId: string; evidenceHash: string }>;
  readonly thumbnail: Readonly<{
    title: string; presentationProfileId: string; presentationProfileHash: string; templateHash: string;
    physicalIntegrity: "VERIFIED" | "DEGRADED";
    variants: readonly Readonly<{ variantId: "thumbnail-a" | "thumbnail-b" | "thumbnail-c"; variantIdentity: string; sha256: string; bytes: number; physicalIntegrity: Readonly<{ status: "VERIFIED" | "MISSING" | "CORRUPT" | "UNAVAILABLE"; code: "THUMBNAIL_RECONCILIATION_REQUIRED" | "THUMBNAIL_INTEGRITY_CONFLICT" | null }> }>[];
  }>;
  readonly decision: Readonly<{ decisionId: string; outcome: "APPROVE" | "REJECT"; selectedVariantId: string | null }> | null;
}
