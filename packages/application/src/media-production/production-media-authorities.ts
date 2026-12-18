import type {
  Asset,
  AssetCatalogIngestionDecisionV1,
  AssetDerivativeV1,
  RightsDecisionV1,
} from "@mediapilot/domain";
import type { ApprovedStoryboardV1 } from "./approved-storyboard.js";
import type {
  ResolvedAssetsOutputV1,
} from "./resolved-assets-output.js";

export interface ProductionScriptUnitAuthority {
  readonly id: string;
  readonly position: number;
  readonly visualIntent: string;
  readonly text?: string;
  readonly factIds: readonly string[];
}

export interface ProductionApprovedScriptAuthority {
  readonly id: string;
  readonly storyId: string;
  readonly storyVersion: number;
  readonly factsVersion: number;
  readonly outputHash: string;
  readonly providerRunId: string;
  readonly approvedBy: string;
  readonly approvedAt: Date;
  readonly units: readonly ProductionScriptUnitAuthority[];
  readonly storyboard?: ApprovedStoryboardV1;
}

export interface FindProductionApprovedScriptInput {
  readonly workflowRunId: string;
  readonly storyId: string;
  readonly correlationId: string;
}

export interface ProductionApprovedScriptAuthorityReader {
  findForWorkflow(
    input: FindProductionApprovedScriptInput,
  ): Promise<ProductionApprovedScriptAuthority | null>;
}

export type ProductionTTSProviderRunStatus =
  | "STARTED"
  | "SUCCEEDED"
  | "FAILED"
  | "UNKNOWN";

export interface ProductionTTSProviderRunEvidence {
  readonly id: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly generationId: string;
  readonly generationStatus: "CREATING" | "READY" | "INVALID";
  readonly winnerProviderRunId: string | null;
  readonly providerName: string;
  readonly operation: string;
  readonly status: ProductionTTSProviderRunStatus;
  readonly errorClassification: string | null;
  readonly correlationId: string;
  readonly scriptVersionId: string;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly ssmlHash: string;
  readonly voiceConfigVersion: string;
  readonly voiceConfigHash: string;
  readonly reconciledPiperArtifactId?: string;
  readonly reconciledNativeArtifactId?: string;
  readonly reconciledSupertonicReceiptId?: string;
}

export interface FindProductionTTSProviderRunsInput {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly correlationId: string;
  readonly scriptVersionId: string;
  readonly replayJobAttemptId?: string;
}

export interface ProductionTTSProviderRunReader {
  findForVoice(
    input: FindProductionTTSProviderRunsInput,
  ): Promise<readonly ProductionTTSProviderRunEvidence[]>;
}

export interface AssetCatalogVersionV1 {
  readonly assetVersionId: string;
  readonly asset: Asset;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  readonly provenanceComplete: boolean;
  readonly ingestionDecision: AssetCatalogIngestionDecisionV1 | null;
  readonly rightsDecisions: readonly RightsDecisionV1[];
  readonly derivative: AssetDerivativeV1 | null;
}

export interface ListAssetCatalogVersionsInput {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly rightsUseContext: Readonly<{
    readonly platform: string;
    readonly territory: string;
    readonly transformations: readonly string[];
    readonly attributionApplied: boolean;
  }>;
  readonly maximumVersions: number;
  readonly maximumRightsDecisionsPerScope: 2;
}

export interface AssetCatalogReader {
  listKnownVersions(
    input: ListAssetCatalogVersionsInput,
  ): Promise<readonly AssetCatalogVersionV1[]>;
}

export interface AssetCatalogProvisioner {
  recordKnownVersion(input: AssetCatalogVersionV1): Promise<void>;
}

/** Proven immutable divergence, not a connection failure or unknown COMMIT. */
export class AssetCatalogIntegrityError extends Error {
  public readonly code = "ASSET_CATALOG_INTEGRITY_CONFLICT" as const;

  public constructor(message: string) {
    super(message);
    this.name = "AssetCatalogIntegrityError";
  }
}

export interface AssetResolutionSnapshotReader {
  findByStepRun(
    input: Readonly<{ stepRunId: string }>,
  ): Promise<ResolvedAssetsOutputV1 | null>;
}

export interface AssetResolutionSnapshotRepository
  extends AssetResolutionSnapshotReader {
  /** First immutable insert wins; concurrent crash replays reuse that winner. */
  record(
    snapshot: ResolvedAssetsOutputV1,
  ): Promise<ResolvedAssetsOutputV1>;
}
