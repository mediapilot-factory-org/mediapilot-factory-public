import { assertThumbnailUseAtV1, canonicalThumbnailAuthorityV1, DomainError, projectThumbnailTitleV1, type ThumbnailExecutionInputsV1, type ThumbnailRuntimeScopeV1 } from "@mediapilot/domain";
import type { StepHandler, StepHandlerInput, StepHandlerResult } from "../workflow/execute-step-job.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";
import { GenerateThumbnailVariants, ThumbnailGenerationError, thumbnailObjectKeyV1, type GeneratedThumbnailVariantV1, type ThumbnailAssetReader } from "./generate-thumbnail-variants.js";
import type { ProductionObjectStorageThumbnailRenderer } from "./production-thumbnail-storage.js";
import { assertThumbnailCandidateFreezeV1, rehydrateThumbnailCandidateSetV1 } from "./thumbnail-candidate-set.js";
import { ThumbnailAuthorityError, thumbnailBytesShaV1, thumbnailFailure } from "./thumbnail-evidence-storage.js";
import type { ThumbnailExecutionAuthorityV1 } from "./thumbnail-execution-authority.js";

export const mediaThumbnailStepKey = "media.thumbnail";
export type ThumbnailProductionAuthority = ThumbnailExecutionInputsV1;
export interface ThumbnailProductionAuthorityReader {
  findRuntimeForThumbnail(input: Readonly<{ workflowRunId: string; stepRunId: string }>): Promise<ThumbnailRuntimeScopeV1 | null>;
  findForThumbnail(input: Readonly<{ workflowRunId: string; stepRunId: string; at: string }>): Promise<ThumbnailProductionAuthority | null>;
}
export interface ThumbnailCandidateSetV1 {
  readonly schemaVersion: "thumbnail-candidate-set.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly storyId: string;
  readonly title: string;
  readonly presentationProfileId: string;
  readonly presentationProfileHash: string;
  readonly templateHash: string;
  readonly variants: readonly GeneratedThumbnailVariantV1[];
}
export interface ThumbnailCandidateSetRepository {
  find(input: Readonly<{ workspaceId: string; productionRunId: string }>): Promise<ThumbnailCandidateSetV1 | null>;
  persist(value: ThumbnailCandidateSetV1): Promise<ThumbnailCandidateSetV1>;
}
function output(value: ThumbnailCandidateSetV1): StepHandlerResult {
  return Object.freeze({ outputRef: Object.freeze({ schemaVersion: "thumbnail-candidate-set-ref.v1", productionRunId: value.productionRunId, presentationProfileId: value.presentationProfileId, presentationProfileHash: value.presentationProfileHash, variants: value.variants.map((item) => Object.freeze({ variantId: item.variant.variantId, variantIdentity: item.variant.variantIdentity, objectKey: item.objectKey, sha256: item.sha256, bytes: item.bytes })) }) });
}

/** Freeze first; reconcile sequentially; never infer physical success from DB receipts. */
export class ProductionThumbnailStepHandler implements StepHandler {
  public readonly stepKey = mediaThumbnailStepKey;
  public constructor(
    private readonly authorities: ThumbnailProductionAuthorityReader,
    private readonly candidates: ThumbnailCandidateSetRepository,
    private readonly renderer: Pick<ProductionObjectStorageThumbnailRenderer, "find" | "verify" | "render">,
    private readonly assets: ThumbnailAssetReader,
    private readonly freezes: Pick<ThumbnailExecutionAuthorityV1, "find" | "record">,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async execute(input: StepHandlerInput): Promise<StepHandlerResult> {
    const notAborted = () => { if (input.signal.aborted) throw new StepExecutionError({ classification: "TRANSIENT", code: "THUMBNAIL_STEP_ABORTED", message: "media.thumbnail was aborted." }); };
    try {
      if (input.stepRun.stepKey !== mediaThumbnailStepKey) thumbnailFailure("THUMBNAIL_INVALID", "media.thumbnail received another step.");
      notAborted();
      const runtime = { workflowRunId: input.stepRun.workflowRunId, stepRunId: input.stepRun.id };
      const scope = await this.authorities.findRuntimeForThumbnail(runtime);
      if (!scope) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "Thumbnail runtime scope is unavailable.");
      let freeze = await this.freezes.find(scope);
      const previous = await this.candidates.find(scope);
      if (!freeze) {
        if (previous) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Candidates exist without their immutable execution authority.");
        const at = this.now().toISOString();
        const authority = await this.authorities.findForThumbnail({ ...runtime, at });
        if (!authority) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "Exact eligible thumbnail inputs are unavailable.");
        for (const key of ["workspaceId", "channelProfileId", "productionRunId", "workflowRunId", "stepRunId", "storyId"] as const) if (authority[key] !== scope[key]) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail authority escapes its runtime scope.");
        freeze = await this.freezes.record(authority, at);
      }
      const authority = freeze.inputs;
      const displayTitle = projectThumbnailTitleV1(authority.approvedStoryTitle, authority.template);
      // Historical pure derivation is not a new physical use. Each absent SVG
      // requires actual-clock permission below, without rewriting legal history.
      const visual = authority.asset === null
        ? { mode: "TEMPLATE_ONLY" as const, useContext: authority.useContext }
        : { assetId: authority.asset.assetId, assetVersionId: authority.asset.assetVersionId, assetSha256: authority.asset.assetSha256, objectKey: authority.asset.objectKey, mimeType: authority.asset.mimeType, rightsDecision: authority.asset.rightsDecision, useContext: authority.useContext, evaluatedAt: freeze.frozenAt };
      const variants = await new GenerateThumbnailVariants(this.renderer, this.assets).compose({ schemaVersion: "thumbnail-request.v1", workspaceId: authority.workspaceId, channelProfileId: authority.channelProfileId, template: authority.template, title: displayTitle, foreground: authority.presentation.foreground, background: authority.presentation.background, visual });
      const expected = rehydrateThumbnailCandidateSetV1({ schemaVersion: "thumbnail-candidate-set.v1", ...scope, title: displayTitle, presentationProfileId: authority.presentation.profileId, presentationProfileHash: authority.presentation.contentHash, templateHash: authority.template.contentHash, variants: variants.map((variant) => ({ variant, objectKey: thumbnailObjectKeyV1(scope.workspaceId, scope.channelProfileId, variant), sha256: thumbnailBytesShaV1(Buffer.from(variant.svg)), bytes: Buffer.byteLength(variant.svg) })) });
      const exact = (value: ThumbnailCandidateSetV1) => {
        const validated = rehydrateThumbnailCandidateSetV1(value);
        assertThumbnailCandidateFreezeV1(validated, authority);
        if (canonicalThumbnailAuthorityV1(validated) !== canonicalThumbnailAuthorityV1(expected)) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Candidate winner diverges from exact frozen composition.");
        return validated;
      };
      const verifyAll = async () => { for (const variant of variants) await this.renderer.verify(variant, scope); };
      if (previous) {
        exact(previous);
        // Missing historical SVG is an incident, never an implicit repair of DB success.
        await verifyAll();
        return output(previous);
      }
      for (const variant of variants) {
        notAborted();
        await this.renderer.render(variant, scope, () => { notAborted(); assertThumbnailUseAtV1(authority, this.now().toISOString()); });
      }
      await verifyAll();
      let winner: ThumbnailCandidateSetV1;
      try { winner = await this.candidates.persist(expected); }
      catch (error) {
        if (error instanceof ThumbnailAuthorityError && error.code === "THUMBNAIL_INTEGRITY_CONFLICT") throw error;
        const reconciled = await this.candidates.find(scope);
        if (!reconciled) return thumbnailFailure("THUMBNAIL_RECONCILIATION_REQUIRED", "Candidate persistence has no confirmed winner.");
        winner = reconciled;
      }
      exact(winner);
      await verifyAll();
      return output(winner);
    } catch (error) {
      if (error instanceof StepExecutionError) throw error;
      const permanent = error instanceof DomainError || error instanceof ThumbnailGenerationError || (error instanceof ThumbnailAuthorityError && !["THUMBNAIL_RECONCILIATION_REQUIRED", "THUMBNAIL_TRANSIENT"].includes(error.code));
      throw new StepExecutionError({ classification: permanent ? "PERMANENT" : "TRANSIENT", code: error instanceof ThumbnailAuthorityError || error instanceof DomainError || error instanceof ThumbnailGenerationError ? error.code : "THUMBNAIL_RECONCILIATION_REQUIRED", message: permanent ? "Thumbnail authority or immutable output is invalid." : "Thumbnail effects require read-first reconciliation." });
    }
  }
}
