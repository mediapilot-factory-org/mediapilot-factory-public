import { canonicalThumbnailAuthorityV1 } from "@mediapilot/domain";
import type { HumanProductionReviewAuthority, ProductionReviewDecisionRepository } from "./production-review.js";
import type { ProductionObjectStorageThumbnailRenderer } from "../thumbnail/production-thumbnail-storage.js";
import type { ThumbnailExecutionAuthorityV1 } from "../thumbnail/thumbnail-execution-authority.js";
import { assertThumbnailCandidateFreezeV1, rehydrateThumbnailCandidateSetV1 } from "../thumbnail/thumbnail-candidate-set.js";
import { ThumbnailAuthorityError, thumbnailFailure, thumbnailInfrastructureFailure } from "../thumbnail/thumbnail-evidence-storage.js";

export interface ProductionReviewReadScope { readonly workspaceId: string; readonly channelProfileId: string; readonly productionRunId: string; }
export interface ProductionReviewReadAuthorityReader {
  findReviewReadScope(input: Readonly<{ workspaceId: string; productionRunId: string }>): Promise<ProductionReviewReadScope | null>;
  findForReviewRead(input: Readonly<{ workspaceId: string; productionRunId: string }>): Promise<HumanProductionReviewAuthority | null>;
}

export type ThumbnailPhysicalIntegrityV1 = Readonly<{
  status: "VERIFIED" | "MISSING" | "CORRUPT" | "UNAVAILABLE";
  code: "THUMBNAIL_RECONCILIATION_REQUIRED" | "THUMBNAIL_INTEGRITY_CONFLICT" | null;
}>;

/** Read-only: even missing GC rows are incidents, never repaired by a GET. */
export class ReadProductionReviewEvidenceV1 {
  public constructor(private readonly reader: ProductionReviewReadAuthorityReader, private readonly decisions: Pick<ProductionReviewDecisionRepository, "find">, private readonly freezes: Pick<ThumbnailExecutionAuthorityV1, "find">, private readonly renderer: Pick<ProductionObjectStorageThumbnailRenderer, "verify" | "find">) {}
  public async scope(input: Readonly<{ workspaceId: string; productionRunId: string }>): Promise<ProductionReviewReadScope> {
    try {
      const value = await this.reader.findReviewReadScope(input);
      if (!value) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "Production review is unavailable.");
      if (value.workspaceId !== input.workspaceId || value.productionRunId !== input.productionRunId) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Production scope is contradictory.");
      return value;
    } catch (error) { return thumbnailInfrastructureFailure(error, "Production review scope"); }
  }
  private async candidatesFor(authority: HumanProductionReviewAuthority, scope: ProductionReviewReadScope) {
    const candidates = rehydrateThumbnailCandidateSetV1(authority.candidates);
    if (authority.workspaceId !== scope.workspaceId || authority.productionRunId !== scope.productionRunId || candidates.workspaceId !== scope.workspaceId || candidates.productionRunId !== scope.productionRunId || candidates.channelProfileId !== scope.channelProfileId || candidates.workflowRunId !== authority.workflowRunId || candidates.storyId !== authority.storyId) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Review authority belongs to another production scope.");
    const freeze = await this.freezes.find(candidates, false);
    if (!freeze) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Candidate execution authority is missing.");
    assertThumbnailCandidateFreezeV1(candidates, freeze.inputs);
    return { authority, candidates };
  }
  private async load(scope: ProductionReviewReadScope) {
    const authority = await this.reader.findForReviewRead(scope);
    if (!authority) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "Verified review evidence is unavailable.");
    return this.candidatesFor(authority, scope);
  }
  /** Approval-only physical authority, also checked again before APPROVE finalization. */
  public async verifyAuthority(authority: HumanProductionReviewAuthority): Promise<void> {
    try {
      const { candidates } = await this.candidatesFor(authority, { workspaceId: authority.workspaceId, productionRunId: authority.productionRunId, channelProfileId: authority.candidates.channelProfileId });
      for (const item of candidates.variants) await this.renderer.verify(item.variant, candidates);
    } catch (error) { return thumbnailInfrastructureFailure(error, "Production review candidate authority"); }
  }
  public async metadata(scope: ProductionReviewReadScope) {
    try {
      const { authority, candidates } = await this.load(scope);
      const decision = await this.decisions.find(scope);
      if (decision && (decision.workspaceId !== scope.workspaceId || decision.productionRunId !== scope.productionRunId || decision.workflowRunId !== authority.workflowRunId || decision.finalMediaIdentity !== authority.finalMediaIdentity || decision.preThumbnailQualityEvidenceId !== authority.qualityEvidence.evidenceId || decision.preThumbnailQualityEvidenceHash !== authority.qualityEvidence.evidenceHash || canonicalThumbnailAuthorityV1(decision.thumbnailCandidateSet) !== canonicalThumbnailAuthorityV1(candidates))) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Existing review decision contradicts immutable evidence.");
      const variants = [];
      for (const item of candidates.variants) {
        let physicalIntegrity: ThumbnailPhysicalIntegrityV1;
        try {
          physicalIntegrity = await this.renderer.find(item.variant, scope)
            ? { status: "VERIFIED", code: null }
            : { status: "MISSING", code: "THUMBNAIL_RECONCILIATION_REQUIRED" };
        } catch (error) {
          // Durable receipts remain expected identities, never fake observations.
          // Only the bounded status/code is exposed, never provider internals.
          physicalIntegrity = error instanceof ThumbnailAuthorityError && error.code === "THUMBNAIL_INTEGRITY_CONFLICT"
            ? { status: "CORRUPT", code: "THUMBNAIL_INTEGRITY_CONFLICT" }
            : { status: "UNAVAILABLE", code: "THUMBNAIL_RECONCILIATION_REQUIRED" };
        }
        variants.push({ variantId: item.variant.variantId, variantIdentity: item.variant.variantIdentity, sha256: item.sha256, bytes: item.bytes, physicalIntegrity });
      }
      return { schemaVersion: "production-review-evidence.v1" as const, ...scope, workflowRunId: authority.workflowRunId, storyId: authority.storyId, finalMediaIdentity: authority.finalMediaIdentity, quality: { evidenceId: authority.qualityEvidence.evidenceId, evidenceHash: authority.qualityEvidence.evidenceHash }, thumbnail: { title: candidates.title, presentationProfileId: candidates.presentationProfileId, presentationProfileHash: candidates.presentationProfileHash, templateHash: candidates.templateHash, physicalIntegrity: variants.every((item) => item.physicalIntegrity.status === "VERIFIED") ? "VERIFIED" as const : "DEGRADED" as const, variants }, decision: decision ? { decisionId: decision.decisionId, outcome: decision.decision, selectedVariantId: decision.thumbnailSelection?.selectedVariantId ?? null } : null };
    } catch (error) { return thumbnailInfrastructureFailure(error, "Production review evidence"); }
  }
  public async bytes(scope: ProductionReviewReadScope, variantId: "thumbnail-a" | "thumbnail-b" | "thumbnail-c"): Promise<Uint8Array> {
    try {
      if (!["thumbnail-a", "thumbnail-b", "thumbnail-c"].includes(variantId)) return thumbnailFailure("THUMBNAIL_INVALID", "Unknown thumbnail variant.");
      const { candidates } = await this.load(scope);
      const selected = candidates.variants.find((item) => item.variant.variantId === variantId);
      if (!selected) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Canonical thumbnail variant is absent.");
      return (await this.renderer.verify(selected.variant, scope)).bytes;
    } catch (error) { return thumbnailInfrastructureFailure(error, "Production thumbnail read"); }
  }
}
