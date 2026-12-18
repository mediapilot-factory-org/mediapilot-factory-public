import {
  ProductionObjectStorageThumbnailAssetReader,
  ProductionObjectStorageThumbnailRenderer,
  ProductionThumbnailStepHandler,
  ThumbnailExecutionAuthorityV1,
  ReadProductionReviewEvidenceV1,
  QualityRunStepHandler,
  ReviewProductionStepHandler,
  type PreThumbnailQualityEvidenceRepository,
  type ProductionObjectStorage,
  type ProductionReviewAuthorityReader,
  type ProductionReviewDecisionRepository,
  type QualityRunAuthorityReader,
  type QualityRunPolicyAuthorityMaterializer,
  type QualityRunPolicyAuthorityReader,
  type ThumbnailCandidateSetRepository,
  type ThumbnailProductionAuthorityReader,
  type FfprobeQualityInspector,
} from "@mediapilot/application";
import {
  PostgresPreThumbnailQualityEvidenceRepository,
  PostgresProductionReviewAuthorityReader,
  PostgresProductionReviewDecisionRepository,
  PostgresThumbnailCandidateSetRepository,
  PostgresAssetGcRepository,
} from "@mediapilot/db";
import {
  FfmpegQualityInspector,
  PinnedVideoFfmpegDockerRunner,
  videoFfmpegDockerContainerNamePrefixes,
} from "@mediapilot/video-ffmpeg";

import type { StepJobHandlerRegistration } from "../bullmq/bullmq-pre-s11-step-worker.js";
import {
  PostgresQualityRunAuthorityReader,
  PostgresThumbnailProductionAuthorityReader,
} from "./postgres-qc-thumbnail-authority-readers.js";

type DatabasePool = ConstructorParameters<typeof PostgresPreThumbnailQualityEvidenceRepository>[0];

export interface CreateQcThumbnailProductionReviewHandlersInput {
  readonly pool: DatabasePool;
  readonly storage: ProductionObjectStorage;
  readonly qualityAuthorities?: QualityRunAuthorityReader;
  readonly qualityPolicyMaterializer: QualityRunPolicyAuthorityMaterializer;
  readonly qualityPolicyAuthorities: QualityRunPolicyAuthorityReader;
  readonly thumbnailAuthorities?: ThumbnailProductionAuthorityReader;
  readonly thumbnailClock?: () => Date;
  readonly reviewAuthorities?: ProductionReviewAuthorityReader;
  readonly temporaryRoot?: string;
  readonly qualityInspector?: FfprobeQualityInspector;
}

/**
 * S10BIS-014's real production subset. QC and thumbnail readers are durable
 * PostgreSQL/Object-Storage implementations by default; tests may substitute
 * a reader only to isolate a handler's business behavior.
 */
export function createQcThumbnailProductionReviewHandlers(
  input: CreateQcThumbnailProductionReviewHandlersInput,
): readonly StepJobHandlerRegistration[] {
  const evidence: PreThumbnailQualityEvidenceRepository = new PostgresPreThumbnailQualityEvidenceRepository(input.pool);
  const candidates: ThumbnailCandidateSetRepository = new PostgresThumbnailCandidateSetRepository(input.pool);
  const decisions: ProductionReviewDecisionRepository = new PostgresProductionReviewDecisionRepository(input.pool);
  const qualityAuthorities = input.qualityAuthorities ?? new PostgresQualityRunAuthorityReader(input.pool, input.storage, input.temporaryRoot);
  const thumbnailAuthorities = input.thumbnailAuthorities ?? new PostgresThumbnailProductionAuthorityReader(input.pool);
  const reviewAuthorities = input.reviewAuthorities ?? new PostgresProductionReviewAuthorityReader(input.pool);
  const inspector = input.qualityInspector ?? (() => {
    const runner = new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.officialFfmpeg });
    return new FfmpegQualityInspector({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, ...(input.temporaryRoot === undefined ? {} : { temporaryRoot: input.temporaryRoot }) });
  })();
  return Object.freeze([
    Object.freeze({ jobType: "quality.run", stepKey: "quality.run", handler: new QualityRunStepHandler(qualityAuthorities, evidence, inspector, input.qualityPolicyAuthorities, input.qualityPolicyMaterializer) }),
    Object.freeze({ jobType: "media.thumbnail", stepKey: "media.thumbnail", handler: new ProductionThumbnailStepHandler(thumbnailAuthorities, candidates, new ProductionObjectStorageThumbnailRenderer(input.storage), new ProductionObjectStorageThumbnailAssetReader(input.storage), new ThumbnailExecutionAuthorityV1(input.storage, new PostgresAssetGcRepository(input.pool)), input.thumbnailClock ?? (() => new Date())) }),
    Object.freeze({ jobType: "review.production", stepKey: "review.production", handler: new ReviewProductionStepHandler(reviewAuthorities, decisions, new ReadProductionReviewEvidenceV1(new PostgresProductionReviewAuthorityReader(input.pool), decisions, new ThumbnailExecutionAuthorityV1(input.storage, new PostgresAssetGcRepository(input.pool)), new ProductionObjectStorageThumbnailRenderer(input.storage))) }),
  ]);
}
