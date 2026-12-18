import { createHash } from "node:crypto";

import {
  createAudioMixIdentityV1,
  createSubtitleTrackV1,
  createVideoMasterIdentityV1,
  DomainError,
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
  officialSubtitleRenderPolicyV1,
  officialVideoConcatPolicyV1,
  officialVideoRenderProfileV1,
  type RenderPlanValidationReportV1,
  type VideoMasterIdentityV1,
} from "@mediapilot/domain";

import type { ProductionObjectStorage } from "../object-storage/object-storage.js";
import type { ValidateRenderPlan } from "../render-plan/validate-render-plan.js";
import { createSegmentRenderRequestV1 } from "../video-rendering/segment-rendering.js";
import type { RenderSegmentInput, SegmentRenderer, VideoFfmpegRuntimeProofV1 } from "../video-rendering/segment-rendering.js";
import { RenderSegmentWithCache, verifySegmentCacheHitV1 } from "../video-rendering/segment-cache.js";
import { ConcatenateVideoMaster } from "../video-rendering/video-concatenation.js";
import { rehydrateVideoMasterManifestV1, type VideoConcatenator } from "../video-rendering/video-concatenation.js";
import { MixNarrationAndMusic, rehydrateAudioMixManifestV1, type AudioMixer } from "../video-rendering/audio-mixing.js";
import { BurnSubtitles, createSubtitleBurnIdentityV1, rehydrateSubtitleBurnManifestV1, type SubtitleBurner } from "../video-rendering/subtitle-burning.js";
import { createFinalMediaIdentityV1, MuxFinalMedia, rehydrateFinalMediaManifestV1, type FinalMediaMuxer } from "../video-rendering/final-media.js";
import type { StepHandler, StepHandlerInput, StepHandlerResult } from "../workflow/execute-step-job.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";
import { assertRenderPipelineStepAuthority, validateExactRenderPlanAuthority } from "./build-render-plan-step-handler.js";
import { ProductionVideoMasterStorage } from "./production-video-master-storage.js";
import type { RenderAssetPhysicalSource, RenderPipelineAuthorityReader, RenderVideoAuthority } from "./render-pipeline-authority.js";
import {
  RenderVideoArtifactReconciliationError,
  type ReadyRenderVideoArtifact,
  type RenderVideoArtifactIdentity,
  type RenderVideoArtifactRepository,
} from "./render-video-artifact.repository.js";

export const renderVideoStepKey = "render.video";

function fail(classification: "PERMANENT" | "TRANSIENT", code: string, message: string, cause?: unknown): never {
  throw new StepExecutionError({
    classification,
    code,
    message,
    ...(cause === undefined ? {} : { details: { cause: cause instanceof Error ? cause.message : String(cause) } }),
  });
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function hash(value: unknown): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function byteHash(value: Uint8Array): string { return createHash("sha256").update(value).digest("hex"); }

function artifactIdentity(authority: RenderVideoAuthority, report: RenderPlanValidationReportV1, runtime: VideoFfmpegRuntimeProofV1): RenderVideoArtifactIdentity {
  const plan = authority.freeze.frozenRenderPlan;
  const generationHash = hash({
    schemaVersion: "render-video-generation.v1",
    workspaceId: authority.runtime.workspaceId,
    productionRunId: authority.runtime.productionRunId,
    renderPlanId: authority.freeze.renderPlanId,
    frozenRenderPlanContentHash: authority.freeze.frozenRenderPlanContentHash,
    freezeIdentity: authority.freeze.freezeIdentity,
    freezeContentHash: authority.freeze.freezeContentHash,
    validationReportContentHash: report.contentHash,
    runtimeReportHash: runtime.reportHash,
  });
  return Object.freeze({
    generationKey: `render-video.v1:${generationHash}`,
    workspaceId: authority.runtime.workspaceId,
    productionRunId: authority.runtime.productionRunId,
    workflowRunId: authority.runtime.workflowRunId,
    stepRunId: authority.runtime.stepRunId,
    scriptVersionId: plan.scriptVersionId,
    voiceConfigVersion: authority.audioMaster.voiceConfigVersion,
    renderPlanId: authority.freeze.renderPlanId,
    frozenRenderPlanContentHash: authority.freeze.frozenRenderPlanContentHash,
    freezeIdentity: authority.freeze.freezeIdentity,
    freezeContentHash: authority.freeze.freezeContentHash,
    validationReportContentHash: report.contentHash,
    runtimeReportHash: runtime.reportHash,
  });
}

function result(artifact: ReadyRenderVideoArtifact, outcome: "CREATED" | "REPLAYED"): StepHandlerResult {
  return Object.freeze({
    outputRef: Object.freeze({
      schemaVersion: "render-video-step-result.v1",
      artifactId: artifact.artifactId,
      generationKey: artifact.generationKey,
      renderPlanId: artifact.renderPlanId,
      frozenRenderPlanContentHash: artifact.frozenRenderPlanContentHash,
      freezeIdentity: artifact.freezeIdentity,
      freezeContentHash: artifact.freezeContentHash,
      validationReportContentHash: artifact.validationReportContentHash,
      runtimeReportHash: artifact.runtimeReportHash,
      videoMasterIdentity: artifact.videoMasterIdentity,
      videoMasterManifestContentHash: artifact.videoMasterManifestContentHash,
      subtitleBurnIdentity: artifact.subtitleBurnIdentity,
      audioMixIdentity: artifact.audioMixIdentity,
      finalMediaIdentity: artifact.finalMediaIdentity,
      finalMediaManifestContentHash: artifact.finalMediaManifestContentHash,
      manifestObjectKey: artifact.manifestObjectKey,
      objectKey: artifact.objectKey,
      sizeBytes: artifact.sizeBytes,
      sha256: artifact.sha256,
      durationMs: artifact.durationMs,
      outcome,
    }),
  });
}

async function jsonObject(storage: ProductionVideoMasterStorage, objectKey: string): Promise<Readonly<{ bytes: Uint8Array; parsed: unknown }>> {
  const stored = await storage.get(objectKey);
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stored.bytes)); }
  catch (error) { throw new RenderVideoArtifactReconciliationError("A durable render manifest is corrupt.", error); }
  return Object.freeze({ bytes: stored.bytes, parsed });
}

type RenderScene = RenderVideoAuthority["freeze"]["frozenRenderPlan"]["scenes"][number];
function assetMismatch(message: string): never {
  return fail("PERMANENT", "RENDER_VIDEO_ASSET_MISMATCH", message);
}

function physicalSourcesByScene(authority: RenderVideoAuthority): ReadonlyMap<string, readonly RenderAssetPhysicalSource[]> {
  const key = (sceneId: string, slot: string) => sceneId + "\u0000" + slot;
  const sources = new Map(authority.physicalSources.map((source) => [key(source.sceneId, source.usageSlot ?? "primary"), source]));
  if (sources.size !== authority.physicalSources.length) return assetMismatch("Physical asset sources contain duplicate scene slots.");
  const freezeAssets = new Map(authority.freeze.assets.map((asset) => [key(asset.sceneId, asset.usageSlot), asset]));
  const selections = new Map(authority.freeze.sceneSelections.map((selection) => [selection.sceneId, selection]));
  const scenes = new Map<string, readonly RenderAssetPhysicalSource[]>();
  for (const scene of authority.freeze.frozenRenderPlan.scenes) {
    const selection = selections.get(scene.sceneId);
    if (selection === undefined) return assetMismatch("Frozen scene selection is absent.");
    const expected = scene.storyboard === undefined
      ? selection.asset === null ? [] : [{ slot: "primary", asset: selection.asset }]
      : scene.storyboard.shots.map(({ usageSlot }) => {
        const proof = freezeAssets.get(key(scene.sceneId, usageSlot));
        if (selection.outcome !== "ASSET" || proof === undefined) return assetMismatch("An approved storyboard shot is missing its frozen asset.");
        return { slot: usageSlot, asset: { ...proof, rightsDecisionId: proof.rightsDecision.decisionId, rightsDecisionHash: proof.rightsDecision.decisionHash } };
      });
    scenes.set(scene.sceneId, expected.map(({ slot, asset }) => {
      const id = key(scene.sceneId, slot);
      const source = sources.get(id);
      if (source === undefined || source.assetId !== asset.assetId || source.assetVersionId !== asset.assetVersionId ||
          source.assetSha256 !== asset.assetSha256 || source.rightsDecisionId !== asset.rightsDecisionId || source.rightsDecisionHash !== asset.rightsDecisionHash ||
          (scene.storyboard !== undefined && !source.attribution?.trim())) return assetMismatch("Physical asset source diverges from its exact frozen scene slot.");
      sources.delete(id);
      return source;
    }));
  }
  if (sources.size !== 0) return assetMismatch("Physical asset authority contains an unknown frozen slot.");
  return scenes;
}

async function segmentAssets(storage: ProductionVideoMasterStorage, scene: RenderScene, sources: readonly RenderAssetPhysicalSource[]): Promise<Pick<RenderSegmentInput, "asset" | "storyboardAssets">> {
  const assets = [];
  for (const [index, source] of sources.entries()) {
    const stored = await storage.get(source.objectKey);
    if (stored.object.mimeType !== source.mimeType || stored.object.sizeBytes !== source.sizeBytes ||
        stored.object.sha256 !== source.assetSha256 || stored.bytes.byteLength !== source.sizeBytes || byteHash(stored.bytes) !== source.assetSha256) return assetMismatch("Physical asset bytes diverge from the frozen AssetVersion.");
    const extension = source.mimeType === "image/jpeg" ? "jpg" : source.mimeType.split("/")[1];
    assets.push({
      fileName: (scene.storyboard === undefined ? "source" : "shot-" + (index + 1)) + "." + extension,
      mediaType: source.mimeType,
      bytes: stored.bytes,
      usageSlot: source.usageSlot ?? "primary",
      attribution: source.attribution ?? "",
      ...(source.archiveVideo === undefined ? {} : { archiveVideo: source.archiveVideo }),
    });
  }
  if (scene.storyboard !== undefined) return { storyboardAssets: assets };
  const asset = assets[0];
  return asset === undefined ? {} : { asset: { fileName: asset.fileName, mediaType: asset.mediaType, bytes: asset.bytes } };
}

async function expectedVideoMasterIdentity(storage: ProductionVideoMasterStorage, authority: RenderVideoAuthority, report: RenderPlanValidationReportV1, runtime: VideoFfmpegRuntimeProofV1): Promise<VideoMasterIdentityV1> {
  const freeze = authority.freeze;
  const sources = physicalSourcesByScene(authority);
  const segments = [];
  for (const scene of freeze.frozenRenderPlan.scenes) {
    const inputs = await segmentAssets(storage, scene, sources.get(scene.sceneId)!);
    const request = createSegmentRenderRequestV1({ freeze, validationReport: report, sceneId: scene.sceneId, runtime, ...inputs }).request;
    const cached = await verifySegmentCacheHitV1(storage, request, freeze.renderPlanVersionNumber);
    const manifest = cached.result.manifest;
    if (manifest.renderIdentity !== request.renderIdentity || manifest.requestContentHash !== hash(request) || manifest.runtimeReportHash !== runtime.reportHash || manifest.media.frameCount !== request.scene.frameCount) throw new Error("Cached segment does not bind the exact current frozen scene graph.");
    segments.push({ sceneId: request.scene.sceneId, position: request.scene.position, frameCount: manifest.media.frameCount, durationMs: request.scene.durationMs, renderIdentity: request.renderIdentity, manifestContentHash: manifest.contentHash, outputSha256: manifest.outputSha256, outputBytes: manifest.outputBytes });
  }
  return createVideoMasterIdentityV1({ workspaceId: freeze.workspaceId, channelProfileId: freeze.channelProfileId, renderPlanId: freeze.renderPlanId, freezeIdentity: freeze.freezeIdentity, freezeContentHash: freeze.freezeContentHash, validationReportContentHash: report.contentHash, renderProfileContentHash: officialVideoRenderProfileV1.contentHash, concatPolicyContentHash: officialVideoConcatPolicyV1.contentHash, runtimeReportHash: runtime.reportHash, segments });
}

function expectedAudioMixIdentity(authority: RenderVideoAuthority, report: RenderPlanValidationReportV1, runtime: VideoFfmpegRuntimeProofV1, master: Readonly<{ readonly masterIdentity: string; readonly contentHash: string; readonly outputSha256: string; readonly outputBytes: number; readonly durationMs: number }>) {
  const freeze = authority.freeze;
  const narration = authority.audioMasterNarration;
  const audioMaster = authority.audioMaster;
  if (narration.generation.id !== audioMaster.generationId || narration.generation.artifactId !== audioMaster.artifactId || narration.artifact.id !== audioMaster.artifactId || narration.artifact.objectKey !== audioMaster.artifactObjectKey || narration.artifact.sha256 !== audioMaster.artifactSha256 || narration.artifact.sizeBytes !== audioMaster.artifactSizeBytes || narration.artifact.durationMs !== audioMaster.durationMs || narration.generation.manifestSha256 === null || (narration.assessment.decision !== "PASS" && narration.assessment.decision !== "WARNING")) throw new Error("Durable AudioMaster narration does not match current AudioMaster authority.");
  return createAudioMixIdentityV1({
    workspaceId: authority.runtime.workspaceId, channelProfileId: authority.runtime.channelProfileId, renderPlanId: freeze.renderPlanId, mode: "NARRATION_ONLY",
    renderPlanEvidence: { freezeIdentity: freeze.freezeIdentity, freezeContentHash: freeze.freezeContentHash, sourceRenderPlanContentHash: freeze.sourceRenderPlanContentHash, frozenRenderPlanContentHash: freeze.frozenRenderPlanContentHash, validationReportContentHash: report.contentHash },
    videoMaster: { identity: master.masterIdentity, manifestContentHash: master.contentHash, outputSha256: master.outputSha256, outputBytes: master.outputBytes, durationMs: master.durationMs, runtimeReportHash: runtime.reportHash },
    narration: { generationId: narration.generation.id, generationKey: narration.generation.generationKey, generationVersion: narration.generation.version, generationStatus: "READY", manifestSchemaVersion: narration.manifest.schemaVersion, manifestSha256: narration.generation.manifestSha256, artifactId: narration.artifact.id, artifactObjectKey: narration.artifact.objectKey, artifactSha256: narration.artifact.sha256, artifactBytes: narration.artifact.sizeBytes, durationMs: narration.artifact.durationMs, assessmentId: narration.assessment.assessmentId, assessmentHash: narration.assessment.assessmentHash, assessmentStatus: "READY", assessmentDecision: narration.assessment.decision, qualityManifestSha256: narration.assessment.manifestSha256, qualityPolicyId: narration.assessment.policyId, qualityPolicyVersion: narration.assessment.policyVersion, qualityPolicyHash: narration.assessment.policyHash },
    music: null, mixPolicy: officialAudioMixPolicyV1, qualityPolicy: officialNarrationAudioQualityPolicyV1, runtime, targetDurationMs: freeze.frozenRenderPlan.audioMaster.durationMs, outputFormat: officialAudioMixPolicyV1.output,
  });
}

async function verifyReady(storage: ProductionObjectStorage, mediaStorage: ProductionVideoMasterStorage, artifact: ReadyRenderVideoArtifact, authority: RenderVideoAuthority, report: RenderPlanValidationReportV1, runtime: VideoFfmpegRuntimeProofV1): Promise<void> {
  try {
    const [masterJson, subtitleMedia, subtitleJson, audioMedia, audioJson, finalMedia, finalJson] = await Promise.all([
      jsonObject(mediaStorage, artifact.videoMasterManifestObjectKey),
      mediaStorage.get(artifact.subtitleBurnObjectKey), jsonObject(mediaStorage, artifact.subtitleBurnManifestObjectKey),
      mediaStorage.get(artifact.audioMixObjectKey), jsonObject(mediaStorage, artifact.audioMixManifestObjectKey),
      mediaStorage.get(artifact.objectKey), jsonObject(mediaStorage, artifact.manifestObjectKey),
    ]);
    const freeze = authority.freeze;
    const targetDurationMs = freeze.frozenRenderPlan.audioMaster.durationMs;
    const expectedMasterIdentity = await expectedVideoMasterIdentity(mediaStorage, authority, report, runtime);
    const master = rehydrateVideoMasterManifestV1(masterJson.parsed, {
      identity: expectedMasterIdentity,
      sha256: artifact.videoMasterSha256,
      sizeBytes: artifact.videoMasterSizeBytes,
    });
    if (Math.abs(master.media.durationMs - targetDurationMs) > 1_000 / 30) throw new Error("VideoMaster duration exceeds the frame-bounded authoritative AudioMaster tolerance.");
    const track = createSubtitleTrackV1({ scriptVersion: authority.scriptVersion, narrativeTiming: authority.narrativeTiming, templateVersion: authority.template });
    const expectedSubtitleIdentity = createSubtitleBurnIdentityV1({ workspaceId: authority.runtime.workspaceId, channelProfileId: authority.runtime.channelProfileId, storyId: authority.runtime.storyId, renderPlanId: freeze.renderPlanId, renderPlanFreezeIdentity: freeze.freezeIdentity, renderPlanFreezeHash: freeze.freezeContentHash, validationReportHash: report.contentHash, videoMasterIdentity: master.masterIdentity, videoMasterManifestHash: master.contentHash, videoMasterSha256: master.outputSha256, videoMasterBytes: master.outputBytes, videoMasterDurationMs: master.media.durationMs, subtitleTrackHash: track.contentHash, policyContentHash: officialSubtitleRenderPolicyV1.contentHash, runtimeReportHash: runtime.reportHash });
    const subtitle = rehydrateSubtitleBurnManifestV1(subtitleJson.parsed);
    const expectedSubtitleTrack = { contentHash: track.contentHash, workspaceId: track.workspaceId, channelProfileId: track.channelProfileId, storyId: track.storyId, scriptVersionId: track.scriptVersionId, scriptVersionHash: track.scriptVersionHash, narrativeTimingId: track.narrativeTimingId, narrativeTimingHash: track.narrativeTimingHash, templateVersionId: track.templateVersionId, templateVersion: track.templateVersion, templateVersionHash: track.templateVersionHash, policyContentHash: track.policyContentHash };
    const expectedAudioIdentity = expectedAudioMixIdentity(authority, report, runtime, { masterIdentity: master.masterIdentity, contentHash: master.contentHash, outputSha256: master.outputSha256, outputBytes: master.outputBytes, durationMs: master.media.durationMs });
    const audio = rehydrateAudioMixManifestV1(audioJson.parsed, { identity: expectedAudioIdentity, bytes: audioMedia.bytes });
    if (
      master.masterIdentity !== artifact.videoMasterIdentity || master.contentHash !== artifact.videoMasterManifestContentHash || master.outputSha256 !== artifact.videoMasterSha256 || master.outputBytes !== artifact.videoMasterSizeBytes ||
      subtitle.identity.identity !== expectedSubtitleIdentity.identity || canonical(subtitle.identity) !== canonical(expectedSubtitleIdentity) || canonical(subtitle.subtitleTrack) !== canonical(expectedSubtitleTrack) || subtitle.contentHash !== artifact.subtitleBurnManifestContentHash || subtitle.outputSha256 !== artifact.subtitleBurnSha256 || subtitle.outputBytes !== artifact.subtitleBurnSizeBytes || subtitle.outputSha256 !== byteHash(subtitleMedia.bytes) || subtitle.media.durationMs !== master.media.durationMs ||
      audio.mixIdentity !== expectedAudioIdentity.identity || canonical(audio.identityContent) !== canonical(expectedAudioIdentity) || audio.contentHash !== artifact.audioMixManifestContentHash || audio.outputSha256 !== artifact.audioMixSha256 || audio.outputBytes !== artifact.audioMixSizeBytes || audio.outputSha256 !== byteHash(audioMedia.bytes) || audio.media.durationMs !== targetDurationMs || artifact.durationMs !== targetDurationMs
    ) throw new Error("Durable render media graph diverges from exact authority.");
    const expectedFinalIdentity = createFinalMediaIdentityV1({
      workspaceId: authority.runtime.workspaceId,
      productionRunId: authority.runtime.productionRunId,
      workflowRunId: authority.runtime.workflowRunId,
      renderPlanId: freeze.renderPlanId,
      renderPlanFreezeIdentity: freeze.freezeIdentity,
      renderPlanFreezeHash: freeze.freezeContentHash,
      validationReportHash: report.contentHash,
      videoMasterIdentity: expectedMasterIdentity.identity,
      videoMasterManifestHash: master.contentHash,
      videoMasterSha256: master.outputSha256,
      subtitleBurnIdentity: expectedSubtitleIdentity.identity,
      subtitleBurnManifestHash: subtitle.contentHash,
      subtitleBurnSha256: subtitle.outputSha256,
      audioMixIdentity: expectedAudioIdentity.identity,
      audioMixManifestHash: audio.contentHash,
      audioMixSha256: audio.outputSha256,
      runtimeReportHash: runtime.reportHash,
    });
    const finalManifest = rehydrateFinalMediaManifestV1(finalJson.parsed, { identity: expectedFinalIdentity, bytes: finalMedia.bytes, targetDurationMs });
    if (
      artifact.finalMediaIdentity !== expectedFinalIdentity.identity || finalManifest.finalMediaIdentity !== expectedFinalIdentity.identity ||
      finalManifest.contentHash !== artifact.finalMediaManifestContentHash || finalManifest.outputSha256 !== artifact.sha256 ||
      finalManifest.outputBytes !== artifact.sizeBytes || finalManifest.objectKey !== artifact.objectKey || finalManifest.outputSha256 !== byteHash(finalMedia.bytes)
    ) throw new Error("Durable final media diverges from the complete current authority graph.");
    await Promise.all([
      storage.verifyObject({ objectKey: artifact.videoMasterObjectKey, mimeType: "video/mp4", sizeBytes: artifact.videoMasterSizeBytes, sha256: artifact.videoMasterSha256, artifactId: "video-master-media-v1", generationKey: artifact.videoMasterIdentity }),
      storage.verifyObject({ objectKey: artifact.videoMasterManifestObjectKey, mimeType: "application/json", sizeBytes: masterJson.bytes.byteLength, sha256: byteHash(masterJson.bytes), artifactId: "video-master-manifest-v1", generationKey: artifact.videoMasterIdentity }),
      storage.verifyObject({ objectKey: artifact.subtitleBurnObjectKey, mimeType: "video/mp4", sizeBytes: artifact.subtitleBurnSizeBytes, sha256: artifact.subtitleBurnSha256, artifactId: "subtitle-burn-video-v1", generationKey: artifact.subtitleBurnIdentity }),
      storage.verifyObject({ objectKey: artifact.subtitleBurnManifestObjectKey, mimeType: "application/json", sizeBytes: subtitleJson.bytes.byteLength, sha256: byteHash(subtitleJson.bytes), artifactId: "subtitle-burn-manifest-v1", generationKey: artifact.subtitleBurnIdentity }),
      storage.verifyObject({ objectKey: artifact.audioMixObjectKey, mimeType: "audio/wav", sizeBytes: artifact.audioMixSizeBytes, sha256: artifact.audioMixSha256, artifactId: "audio-mix-media-v1", generationKey: artifact.audioMixIdentity }),
      storage.verifyObject({ objectKey: artifact.audioMixManifestObjectKey, mimeType: "application/json", sizeBytes: audioJson.bytes.byteLength, sha256: byteHash(audioJson.bytes), artifactId: "audio-mix-manifest-v1", generationKey: artifact.audioMixIdentity }),
      storage.verifyObject({ objectKey: artifact.objectKey, mimeType: "video/mp4", sizeBytes: artifact.sizeBytes, sha256: artifact.sha256, artifactId: artifact.storageArtifactId, generationKey: expectedFinalIdentity.identity }),
      storage.verifyObject({ objectKey: artifact.manifestObjectKey, mimeType: "application/json", sizeBytes: finalJson.bytes.byteLength, sha256: byteHash(finalJson.bytes), artifactId: "final-media-manifest-v1", generationKey: expectedFinalIdentity.identity }),
    ]);
  } catch (error) {
    throw new RenderVideoArtifactReconciliationError("The durable READY video artifact does not have exact physical Object Storage evidence.", error);
  }
}

export class RenderVideoStepHandler implements StepHandler {
  public readonly stepKey = renderVideoStepKey;
  private readonly segmentCache: RenderSegmentWithCache;
  private readonly concatenate: ConcatenateVideoMaster;
  private readonly mix: MixNarrationAndMusic;
  private readonly burn: BurnSubtitles;
  private readonly finalMux: MuxFinalMedia;
  private readonly mediaStorage: ProductionVideoMasterStorage;

  public constructor(
    private readonly authorities: RenderPipelineAuthorityReader,
    private readonly validateRenderPlan: Pick<ValidateRenderPlan, "execute">,
    private readonly artifacts: RenderVideoArtifactRepository,
    private readonly storage: ProductionObjectStorage,
    renderer: SegmentRenderer,
    concatenator: VideoConcatenator,
    mixer: AudioMixer,
    burner: SubtitleBurner,
    finalMuxer: FinalMediaMuxer,
    private readonly runtime: VideoFfmpegRuntimeProofV1,
  ) {
    this.mediaStorage = new ProductionVideoMasterStorage(storage);
    this.segmentCache = new RenderSegmentWithCache(renderer, this.mediaStorage);
    this.concatenate = new ConcatenateVideoMaster(concatenator, this.mediaStorage);
    this.mix = new MixNarrationAndMusic(mixer, this.mediaStorage);
    this.burn = new BurnSubtitles(burner, this.mediaStorage);
    this.finalMux = new MuxFinalMedia(finalMuxer, this.mediaStorage);
  }

  public async execute(input: StepHandlerInput): Promise<StepHandlerResult> {
    try {
      const authority = await this.authorities.findForVideoStep({ workflowRunId: input.stepRun.workflowRunId, stepRunId: input.stepRun.id });
      if (authority === null) return fail("PERMANENT", "RENDER_VIDEO_AUTHORITY_NOT_FOUND", "Durable render-video authority was not found.");
      assertRenderPipelineStepAuthority(input, authority.runtime, this.stepKey);
      const report = await this.validateRenderPlan.execute({ workspaceId: authority.runtime.workspaceId, renderPlanId: authority.freeze.renderPlanId });
      if (
        report.verdict !== "PASS" || report.freezeIdentity !== authority.freeze.freezeIdentity ||
        report.freezeContentHash !== authority.freeze.freezeContentHash || report.productionRunId !== authority.runtime.productionRunId
      ) {
        return fail("PERMANENT", "RENDER_VIDEO_PLAN_NOT_AUTHORIZED", "Only the exact frozen RenderPlan with its exact PASS report may render.");
      }
      const identity = artifactIdentity(authority, report, this.runtime);
      const ready = await this.artifacts.findReady(identity);
      if (ready !== null) {
        validateExactRenderPlanAuthority(authority);
        await verifyReady(this.storage, this.mediaStorage, ready, authority, report, this.runtime);
        return result(ready, "REPLAYED");
      }

      const sources = physicalSourcesByScene(authority);
      validateExactRenderPlanAuthority(authority);

      const narrationStored = await this.mediaStorage.get(authority.audioMaster.artifactObjectKey);
      if (narrationStored.bytes.byteLength !== authority.audioMaster.artifactSizeBytes || byteHash(narrationStored.bytes) !== authority.audioMaster.artifactSha256) {
        return fail("PERMANENT", "RENDER_VIDEO_AUDIO_MASTER_MISMATCH", "Physical AudioMaster diverges from durable authority.");
      }
      await this.storage.verifyObject({
        objectKey: authority.audioMaster.artifactObjectKey,
        mimeType: "audio/wav",
        sizeBytes: authority.audioMaster.artifactSizeBytes,
        sha256: authority.audioMaster.artifactSha256,
        artifactId: authority.audioMaster.artifactId,
        generationKey: authority.audioMasterNarration.generation.generationKey,
      });

      let predecessor: Readonly<{ freeze: RenderVideoAuthority["freeze"]; validationReport: RenderPlanValidationReportV1 }> | undefined;
      const previousFreeze = authority.predecessorFreeze;
      if (previousFreeze !== undefined) {
        const previousReport = await this.validateRenderPlan.execute({ workspaceId: authority.runtime.workspaceId, renderPlanId: previousFreeze.renderPlanId });
        if (previousReport.verdict === "PASS") predecessor = { freeze: previousFreeze, validationReport: previousReport };
      }

      const segments = [];
      for (const scene of authority.freeze.frozenRenderPlan.scenes) {
        const inputs = await segmentAssets(this.mediaStorage, scene, sources.get(scene.sceneId)!);
        const renderInput = {
          freeze: authority.freeze,
          validationReport: report,
          sceneId: scene.sceneId,
          runtime: this.runtime,
          ...inputs,
          signal: input.signal,
        } as const;
        const request = createSegmentRenderRequestV1(renderInput).request;
        const rendered = await this.segmentCache.execute({ ...renderInput, ...(predecessor === undefined ? {} : { predecessor }) });
        segments.push({ request, result: rendered.result, bytes: rendered.bytes });
      }

      const master = await this.concatenate.execute({
        freeze: authority.freeze,
        validationReport: report,
        segments,
        runtimeReportHash: this.runtime.reportHash,
        signal: input.signal,
      });
      const [audioMix, subtitleBurn] = await (async () => {
        const materializedMaster = await this.mediaStorage.materialize(master.mediaObjectKey);
        if (
          materializedMaster.object.mimeType !== "video/mp4" ||
          materializedMaster.object.sizeBytes !== master.manifest.outputBytes ||
          materializedMaster.object.sha256 !== master.manifest.outputSha256
        ) {
          await materializedMaster.file.cleanup();
          return fail("PERMANENT", "RENDER_VIDEO_MASTER_MISMATCH", "Materialized VideoMaster diverges from its exact manifest.");
        }
        try {
          return await Promise.all([
            this.mix.execute({
              freeze: authority.freeze,
              validationReport: report,
              videoMaster: { manifest: master.manifest },
              narration: { ...authority.audioMasterNarration, bytes: narrationStored.bytes },
              music: null,
              runtime: this.runtime,
              signal: input.signal,
            }),
            this.burn.execute({
              freeze: authority.freeze,
              validationReport: report,
              scriptVersion: authority.scriptVersion,
              narrativeTiming: authority.narrativeTiming,
              templateVersion: authority.template,
              videoMaster: {
                manifest: master.manifest,
                file: {
                  filePath: materializedMaster.file.filePath,
                  sizeBytes: materializedMaster.file.sizeBytes,
                  sha256: materializedMaster.file.sha256,
                },
              },
              runtime: this.runtime,
              signal: input.signal,
            }),
          ]);
        } finally {
          await materializedMaster.file.cleanup();
        }
      })();
      const finalMedia = await this.finalMux.execute({
        workspaceId: authority.runtime.workspaceId,
        productionRunId: authority.runtime.productionRunId,
        workflowRunId: authority.runtime.workflowRunId,
        freeze: authority.freeze,
        validationReport: report,
        videoMaster: master,
        subtitleBurn,
        audioMix,
        runtime: this.runtime,
        signal: input.signal,
      });
      if (finalMedia.outcome === "REUSED") {
        return fail("PERMANENT", "RENDER_VIDEO_RECONCILIATION_REQUIRED", "Exact final media exists without a durable READY render artifact; S10BIS-015 reconciliation is required before promotion.");
      }
      const now = new Date().toISOString();
      const artifactId = deterministicArtifactUuid(identity.generationKey);
      const persisted = await this.artifacts.persistReady(Object.freeze({
        ...identity,
        artifactId,
        objectKey: finalMedia.mediaObjectKey,
        manifestObjectKey: finalMedia.manifestObjectKey,
        sizeBytes: finalMedia.manifest.outputBytes,
        sha256: finalMedia.manifest.outputSha256,
        durationMs: finalMedia.manifest.media.durationMs,
        finalMediaIdentity: finalMedia.identity.identity,
        finalMediaManifestContentHash: finalMedia.manifest.contentHash,
        videoMasterIdentity: master.masterIdentity.identity,
        videoMasterManifestContentHash: master.manifest.contentHash,
        videoMasterObjectKey: master.mediaObjectKey,
        videoMasterManifestObjectKey: master.manifestObjectKey,
        videoMasterSha256: master.manifest.outputSha256,
        videoMasterSizeBytes: master.manifest.outputBytes,
        subtitleBurnIdentity: subtitleBurn.identity.identity,
        subtitleBurnManifestContentHash: subtitleBurn.manifest.contentHash,
        subtitleBurnObjectKey: subtitleBurn.mediaObjectKey,
        subtitleBurnManifestObjectKey: subtitleBurn.manifestObjectKey,
        subtitleBurnSha256: subtitleBurn.manifest.outputSha256,
        subtitleBurnSizeBytes: subtitleBurn.manifest.outputBytes,
        audioMixIdentity: audioMix.mixIdentity.identity,
        audioMixManifestContentHash: audioMix.manifest.contentHash,
        audioMixObjectKey: audioMix.mediaObjectKey,
        audioMixManifestObjectKey: audioMix.manifestObjectKey,
        audioMixSha256: audioMix.manifest.outputSha256,
        audioMixSizeBytes: audioMix.manifest.outputBytes,
        audioMixQualityAssessmentHash: audioMix.manifest.media.quality.assessmentHash,
        audioMixQualityDecision: audioMix.manifest.media.quality.decision,
        audioMixEntirelySilent: audioMix.manifest.media.quality.outputMeasurements.entirelySilent,
        storageArtifactId: "final-media-video-v1" as const,
        createdAt: now,
        readyAt: now,
      }));
      await verifyReady(this.storage, this.mediaStorage, persisted.artifact, authority, report, this.runtime);
      return result(persisted.artifact, persisted.outcome);
    } catch (error) {
      if (error instanceof StepExecutionError) throw error;
      if (error instanceof RenderVideoArtifactReconciliationError) return fail("PERMANENT", error.code, error.message, error.cause);
      if (error instanceof DomainError) return fail("PERMANENT", error.code, error.message, error);
      const classified = error as { readonly classification?: unknown; readonly code?: unknown; readonly message?: unknown };
      if (classified.classification === "TRANSIENT") return fail("TRANSIENT", typeof classified.code === "string" ? classified.code : "RENDER_VIDEO_TRANSIENT", typeof classified.message === "string" ? classified.message : "Render video failed transiently.", error);
      if (classified.classification === "RECONCILIATION_REQUIRED") return fail("PERMANENT", "RENDER_VIDEO_RECONCILIATION_REQUIRED", "Render video has an uncertain physical result and requires later reconciliation.", error);
      return fail("PERMANENT", typeof classified.code === "string" ? classified.code : "RENDER_VIDEO_FAILED", "Render video failed closed.", error);
    }
  }
}

function deterministicArtifactUuid(generationKey: string): string {
  const bytes = createHash("sha256").update("mediapilot-factory:render-video-artifact:v1\0", "utf8").update(generationKey, "utf8").digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
