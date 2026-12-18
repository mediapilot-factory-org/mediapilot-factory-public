import {
  BuildRenderPlanStepHandler,
  RenderVideoStepHandler,
  ValidateRenderPlan,
  buildRenderPlanStepKey,
  renderVideoStepKey,
  type AudioMixer,
  type FinalMediaMuxer,
  type ProductionObjectStorage,
  type SegmentRenderer,
  type SubtitleBurner,
  type VideoConcatenator,
  type VideoFfmpegRuntimeProofV1,
} from "@mediapilot/application";
import {
  PostgresAssetUsageLedgerRepository,
  PostgresRenderPipelineAuthorityReader,
  PostgresRenderPlanFreezeRepository,
  PostgresRenderVideoArtifactRepository,
} from "@mediapilot/db";
import {
  FfmpegSegmentRenderer,
  FfmpegAudioMixer,
  FfmpegFinalMediaMuxer,
  FfmpegSubtitleBurner,
  FfmpegVideoConcatenator,
  PinnedVideoFfmpegDockerRunner,
  officialVideoFfmpegRuntimeProofV1,
  videoFfmpegDockerContainerNamePrefixes,
} from "@mediapilot/video-ffmpeg";

import type { StepJobHandlerRegistration } from "../bullmq/bullmq-pre-s11-step-worker.js";

type RenderPipelineDatabasePool = ConstructorParameters<typeof PostgresRenderPlanFreezeRepository>[0];

export interface CreateRenderPipelineHandlersInput {
  readonly pool: RenderPipelineDatabasePool;
  readonly storage: ProductionObjectStorage;
  readonly temporaryRoot?: string;
  readonly globalLockPath?: string;
  readonly mediaRuntime?: Readonly<{
    readonly segmentRenderer: SegmentRenderer;
    readonly videoConcatenator: VideoConcatenator;
    readonly audioMixer: AudioMixer;
    readonly subtitleBurner: SubtitleBurner;
    readonly finalMediaMuxer: FinalMediaMuxer;
    readonly runtimeProof: VideoFfmpegRuntimeProofV1;
  }>;
}

/**
 * The real S10BIS-013 production subset. It remains deliberately separate
 * from scheduler activation until the remaining PRE-S11 registrations exist.
 */
export function createRenderPipelineProductionHandlers(
  input: CreateRenderPipelineHandlersInput,
): readonly StepJobHandlerRegistration[] {
  const freezes = new PostgresRenderPlanFreezeRepository(input.pool);
  const validate = new ValidateRenderPlan(freezes, new PostgresAssetUsageLedgerRepository(input.pool));
  const authorities = new PostgresRenderPipelineAuthorityReader(input.pool);
  const mediaRuntime = input.mediaRuntime ?? (() => {
    const runner = new PinnedVideoFfmpegDockerRunner({
      containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.officialFfmpeg,
    });
    const adapterOptions = {
      ffmpegPath: "ffmpeg",
      ffprobePath: "ffprobe",
      runner,
      ...(input.temporaryRoot === undefined ? {} : { temporaryRoot: input.temporaryRoot }),
      ...(input.globalLockPath === undefined ? {} : { globalLockPath: input.globalLockPath }),
    };
    return Object.freeze({
      segmentRenderer: new FfmpegSegmentRenderer(adapterOptions),
      videoConcatenator: new FfmpegVideoConcatenator(adapterOptions),
      audioMixer: new FfmpegAudioMixer({ ...adapterOptions, audioProcessRunner: runner }),
      subtitleBurner: new FfmpegSubtitleBurner(adapterOptions),
      finalMediaMuxer: new FfmpegFinalMediaMuxer(adapterOptions),
      runtimeProof: officialVideoFfmpegRuntimeProofV1,
    });
  })();
  return Object.freeze([
    Object.freeze({
      jobType: buildRenderPlanStepKey,
      stepKey: buildRenderPlanStepKey,
      handler: new BuildRenderPlanStepHandler(authorities, freezes, validate),
    }),
    Object.freeze({
      jobType: renderVideoStepKey,
      stepKey: renderVideoStepKey,
      handler: new RenderVideoStepHandler(
        authorities,
        validate,
        new PostgresRenderVideoArtifactRepository(input.pool),
        input.storage,
        mediaRuntime.segmentRenderer,
        mediaRuntime.videoConcatenator,
        mediaRuntime.audioMixer,
        mediaRuntime.subtitleBurner,
        mediaRuntime.finalMediaMuxer,
        mediaRuntime.runtimeProof,
      ),
    }),
  ]);
}
