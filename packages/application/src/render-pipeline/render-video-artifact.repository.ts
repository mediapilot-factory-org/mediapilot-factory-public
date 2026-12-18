export interface RenderVideoArtifactIdentity {
  readonly generationKey: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly scriptVersionId: string;
  readonly voiceConfigVersion: string;
  readonly renderPlanId: string;
  readonly frozenRenderPlanContentHash: string;
  readonly freezeIdentity: string;
  readonly freezeContentHash: string;
  readonly validationReportContentHash: string;
  readonly runtimeReportHash: string;
}

export interface ReadyRenderVideoArtifact extends RenderVideoArtifactIdentity {
  readonly artifactId: string;
  readonly objectKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly durationMs: number;
  readonly manifestObjectKey: string;
  readonly finalMediaIdentity: string;
  readonly finalMediaManifestContentHash: string;
  readonly videoMasterIdentity: string;
  readonly videoMasterManifestContentHash: string;
  readonly videoMasterObjectKey: string;
  readonly videoMasterManifestObjectKey: string;
  readonly videoMasterSha256: string;
  readonly videoMasterSizeBytes: number;
  readonly subtitleBurnIdentity: string;
  readonly subtitleBurnManifestContentHash: string;
  readonly subtitleBurnObjectKey: string;
  readonly subtitleBurnManifestObjectKey: string;
  readonly subtitleBurnSha256: string;
  readonly subtitleBurnSizeBytes: number;
  readonly audioMixIdentity: string;
  readonly audioMixManifestContentHash: string;
  readonly audioMixObjectKey: string;
  readonly audioMixManifestObjectKey: string;
  readonly audioMixSha256: string;
  readonly audioMixSizeBytes: number;
  readonly audioMixQualityAssessmentHash: string;
  readonly audioMixQualityDecision: "PASS" | "WARNING" | "FAIL";
  readonly audioMixEntirelySilent: boolean;
  readonly storageArtifactId: "final-media-video-v1";
  readonly createdAt: string;
  readonly readyAt: string;
}

export interface RenderVideoArtifactRepository {
  findReady(identity: RenderVideoArtifactIdentity): Promise<ReadyRenderVideoArtifact | null>;
  persistReady(artifact: ReadyRenderVideoArtifact): Promise<Readonly<{ readonly outcome: "CREATED" | "REPLAYED"; readonly artifact: ReadyRenderVideoArtifact }>>;
}

export class RenderVideoArtifactReconciliationError extends Error {
  public readonly code = "RENDER_VIDEO_RECONCILIATION_REQUIRED" as const;
  public constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = "RenderVideoArtifactReconciliationError";
  }
}
