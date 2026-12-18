import type {
  AssetDerivativeV1,
  NarrativeTiming,
  RenderPlanFreezeAssetV1,
  RenderPlanFreezeV1,
  RenderPlanSceneV1,
  RightsDecisionV1,
  SceneAssetSelectionV1,
  ScriptVersion,
  TemplateVersionV1,
  VarietyComparableRenderPlanV1,
  VarietyEditorialReviewV1,
} from "@mediapilot/domain";
import type { AudioMixNarrationV1 } from "../video-rendering/audio-mixing.js";
import type { ArchiveVideoRenderAuthorityV1 } from "../video-rendering/segment-rendering.js";

export interface RenderPipelineRuntimeAuthority {
  readonly workflowRunId: string;
  readonly productionRunId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly stepRunId: string;
  readonly stepKey: "render.build_plan" | "render.video";
  readonly correlationId: string;
  readonly frozenStrategyVersionId: string;
  readonly frozenTemplateVersionId: string;
  readonly productionCreatedAt: string;
  readonly workflowStatus: "RUNNING";
  readonly productionStatus: "RUNNING";
}

export interface ApprovedRenderScriptAuthority {
  readonly id: string;
  readonly workspaceId: string;
  readonly storyId: string;
  readonly status: "APPROVED";
  readonly outputHash: string;
  readonly units: readonly Readonly<{
    readonly id: string;
    readonly position: number;
  }>[];
}

export interface ReadyRenderAudioMasterAuthority {
  readonly status: "READY";
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly scriptVersionId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly artifactSha256: string;
  readonly artifactObjectKey: string;
  readonly artifactSizeBytes: number;
  readonly durationMs: number;
  readonly voiceConfigVersion: string;
}

/**
 * Existing RenderPlan v1 pieces materialized from the immutable S10BIS-012
 * ResolvedAssets snapshot and independently rebound catalog evidence. SEARCH
 * authority remains distinct in that durable source snapshot; it is never
 * substituted for the RENDER_PLAN_FREEZE authority retained by RenderPlan v1.
 */
export interface ResolvedRenderPlanAssetAuthority {
  readonly resolvedAt: string;
  readonly scenes: readonly RenderPlanSceneV1[];
  readonly sceneSelections: readonly SceneAssetSelectionV1[];
  readonly assets: readonly RenderPlanFreezeAssetV1[];
}

export interface RenderAssetPhysicalSource {
  readonly sceneId: string;
  readonly usageSlot?: string;
  readonly attribution?: string;
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly rightsDecisionId: string;
  readonly rightsDecisionHash: string;
  readonly objectKey: string;
  readonly mimeType: "image/jpeg" | "image/png" | "image/webp" | "video/mp4";
  readonly archiveVideo?: ArchiveVideoRenderAuthorityV1;
  readonly sizeBytes: number;
}

export interface FindResolvedRenderPlanAssetsInput {
  readonly runtime: RenderPipelineRuntimeAuthority;
  readonly script: ApprovedRenderScriptAuthority;
  readonly audioMaster: ReadyRenderAudioMasterAuthority;
  readonly narrativeTiming: NarrativeTiming;
  readonly template: TemplateVersionV1;
}

export interface FindRenderAssetSourcesInput {
  readonly runtime: RenderPipelineRuntimeAuthority;
  readonly freeze: RenderPlanFreezeV1;
}

export interface RenderAssetAuthorityReader {
  findResolvedForBuild(
    input: FindResolvedRenderPlanAssetsInput,
  ): Promise<ResolvedRenderPlanAssetAuthority | null>;

  findPhysicalSourcesForRender(
    input: FindRenderAssetSourcesInput,
  ): Promise<readonly RenderAssetPhysicalSource[]>;
}

export type RenderPlanBuildAuthority =
  | Readonly<{
      readonly outcome: "FROZEN";
      readonly runtime: RenderPipelineRuntimeAuthority;
      readonly freeze: RenderPlanFreezeV1;
      readonly script: ApprovedRenderScriptAuthority;
      readonly audioMaster: ReadyRenderAudioMasterAuthority;
      readonly narrativeTiming: NarrativeTiming;
      readonly template: TemplateVersionV1;
    }>
  | Readonly<{
      readonly outcome: "READY_TO_BUILD";
      readonly varietyReview?: VarietyEditorialReviewV1;
      readonly freezeAt?: string;
      readonly runtime: RenderPipelineRuntimeAuthority;
      readonly script: ApprovedRenderScriptAuthority;
      readonly audioMaster: ReadyRenderAudioMasterAuthority;
      readonly narrativeTiming: NarrativeTiming;
      readonly template: TemplateVersionV1;
      readonly resolvedAssets: ResolvedRenderPlanAssetAuthority;
      readonly historicalRenderPlans: readonly VarietyComparableRenderPlanV1[];
    }>;

export interface RenderVideoAuthority {
  readonly runtime: RenderPipelineRuntimeAuthority;
  readonly freeze: RenderPlanFreezeV1;
  readonly script: ApprovedRenderScriptAuthority;
  readonly scriptVersion: ScriptVersion;
  readonly audioMaster: ReadyRenderAudioMasterAuthority;
  readonly audioMasterNarration: Omit<AudioMixNarrationV1, "bytes">;
  readonly narrativeTiming: NarrativeTiming;
  readonly template: TemplateVersionV1;
  readonly physicalSources: readonly RenderAssetPhysicalSource[];
  readonly predecessorFreeze?: RenderPlanFreezeV1;
}

export interface RenderPipelineAuthorityReader {
  findForBuildStep(input: Readonly<{
    readonly workflowRunId: string;
    readonly stepRunId: string;
  }>): Promise<RenderPlanBuildAuthority | null>;

  findForVideoStep(input: Readonly<{
    readonly workflowRunId: string;
    readonly stepRunId: string;
  }>): Promise<RenderVideoAuthority | null>;
}

// Retained imports document the exact existing evidence graph accepted at the
// 012/013 seam and prevent it from drifting into a second asset model.
export type RenderPipelineExistingAssetEvidence = Readonly<{
  readonly rightsDecision: RightsDecisionV1;
  readonly derivative: AssetDerivativeV1 | null;
}>;
