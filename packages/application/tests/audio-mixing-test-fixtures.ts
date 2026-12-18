import { createHash } from "node:crypto";
import {
  approvedVarietyPolicyV1,
  assessAudioQuality,
  createAsset,
  createAudioMixMusicAssetVersionV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  createVideoMasterIdentityV1,
  evaluateAssetRightsV1,
  evaluateVarietyV1,
  markAudioQualityAssessmentReady,
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
  officialVideoConcatPolicyV1,
  officialVideoRenderProfileV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRenderPlanFreezeV1,
  validateRightsSourceProfileV1,
  type AudioQualityMeasurements,
} from "@mediapilot/domain";

import {
  prepareAudioDuckingReportV1,
  prepareAudioMasterManifest,
  prepareAudioQualityManifest,
  prepareVideoMasterManifestV1,
  type AudioMixStorage,
  type AudioLoudnessPassEvidence,
  type AudioMixer,
  type AudioProcessorProof,
  type MixAudioInput,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentRequest,
  type VideoFfmpegRuntimeProofV1,
} from "../src/index.js";

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export const canonical = (value: Json): string => value === null || typeof value !== "object"
  ? JSON.stringify(value)
  : Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
export const sha = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");
export const jsonHash = (value: Json): string => createHash("sha256").update(canonical(value)).digest("hex");

export function wavFrames(frames: number, amplitude = 2_000): Uint8Array {
  const bytes = new Uint8Array(44 + frames * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, bytes.byteLength - 8, true); text(8, "WAVE"); text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 24_000, true); view.setUint32(28, 48_000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, frames * 2, true);
  for (let frame = 0; frame < frames; frame += 1) view.setInt16(44 + frame * 2, Math.round(Math.sin(2 * Math.PI * 440 * frame / 24_000) * amplitude), true);
  return bytes;
}

export function wav(durationMs: number, amplitude = 2_000): Uint8Array {
  return wavFrames(durationMs * 24, amplitude);
}

export function measurements(durationMs: number, changes: Partial<AudioQualityMeasurements> = {}): AudioQualityMeasurements {
  return { durationMs, sampleFrames: durationMs * 24, samplePeakDbfs: -12, truePeakDbtp: -2, integratedLoudnessLufs: -23, loudnessRangeLu: 1, silenceThresholdDbfs: -50, silenceWindowMs: 100, leadingSilenceMs: 0, trailingSilenceMs: 0, internalSilences: [], totalSilenceMs: 0, silenceRatio: 0, fullScaleSampleCount: 0, clippedSampleCount: 0, entirelySilent: false, ...changes };
}

export const processorProof = Object.freeze({ implementationVersion: "ffmpeg version 8.1 pinned", commandPolicyVersion: "ffmpeg-audio-quality-command-v1", measurementStandard: "ITU-R BS.1770-4 / EBU R128" });
export const pass = Object.freeze({ integratedLoudnessLufs: -23, truePeakDbtp: -2, loudnessRangeLu: 1, thresholdLufs: -33, targetOffsetLu: 0 });

export interface NarrationEvidenceFixture {
  readonly bytes: Uint8Array;
  readonly inputMeasurements: AudioQualityMeasurements;
  readonly outputMeasurements: AudioQualityMeasurements;
  readonly processorProof: AudioProcessorProof;
  readonly firstPass: AudioLoudnessPassEvidence;
  readonly secondPass: AudioLoudnessPassEvidence;
}

export class Store implements AudioMixStorage {
  public readonly values = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>();
  public throwAfterWrite = false;
  public uncertainAcksRemaining = 0;
  public failManifestOnce = false;
  public putAttempts = 0;
  public committedWrites = 0;
  public reuseCount = 0;
  public overwrites = 0;
  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    this.putAttempts += 1;
    if (this.failManifestOnce && request.objectKey.endsWith("mix-manifest.json")) { this.failManifestOnce = false; throw new Error("crash-before-manifest"); }
    const existing = this.values.get(request.objectKey);
    if (existing !== undefined) { this.reuseCount += 1; return { outcome: "ALREADY_EXISTS" as const, object: existing.object }; }
    const object = { objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: request.bytes.byteLength, sha256: request.sha256, metadata: request.metadata };
    this.values.set(request.objectKey, { object, bytes: Uint8Array.from(request.bytes) });
    this.committedWrites += 1;
    if (this.throwAfterWrite || this.uncertainAcksRemaining > 0) { if (this.uncertainAcksRemaining > 0) this.uncertainAcksRemaining -= 1; throw new Error("uncertain-ack"); }
    return { outcome: "CREATED" as const, object };
  }
  public async head(key: string) { const stored = this.values.get(key); return stored === undefined ? { exists: false as const } : { exists: true as const, object: stored.object }; }
  public async get(key: string) { const stored = this.values.get(key); if (stored === undefined) throw new Error("missing"); return { object: stored.object, bytes: Uint8Array.from(stored.bytes) }; }
}

function runtime(reportHash: string): VideoFfmpegRuntimeProofV1 {
  const capabilities = ["filter:amix"];
  const imageDigest = sha("image");
  return { schemaVersion: "video-ffmpeg-runtime-proof.v1", runtimeVersion: "test-runtime-v1", ffmpegVersion: "8.1", ffprobeVersion: "8.1", imageReference: `registry.invalid/runtime@sha256:${imageDigest}`, imageDigest, platform: "linux", architecture: "amd64", capabilities, capabilitiesHash: jsonHash(capabilities), reportHash };
}

export async function baseFixture(
  withMusic = false,
  musicDurationMs = 1_000,
  narrationEvidence?: NarrationEvidenceFixture,
  runtimeOverride?: VideoFfmpegRuntimeProofV1,
): Promise<MixAudioInput> {
  const durationMs = 3_000;
  const narrationBytes = narrationEvidence?.bytes ?? wav(durationMs);
  const plan = createRenderPlanV1({ renderPlanId: "mix-plan", workspaceId: "mix-workspace", channelProfileId: "mix-channel", productionRunId: "mix-run", versionNumber: 1, status: "VALIDATED", scriptVersionId: "mix-script", scriptContentHash: sha("script"), audioMaster: { generationId: "mix-audio-generation", artifactId: "mix-audio-artifact", artifactSha256: sha(narrationBytes), durationMs }, narrativeTiming: { timingId: "mix-timing", timingHash: sha("timing"), scriptVersionId: "mix-script", generationId: "mix-audio-generation", artifactId: "mix-audio-artifact", durationMs, units: [{ scriptUnitId: "mix-unit", position: 1, startMs: 0, endMs: durationMs }] }, templateVersion: { templateVersionId: "mix-template", templateVersion: "1", contentHash: sha("template") }, varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds }, scenes: [{ sceneId: "mix-scene", position: 1, startMs: 0, endMs: durationMs, durationMs, narrativeUnitIds: ["mix-unit"], layoutId: null, assets: [] }], createdAt: "2026-08-06T09:59:58.000Z", validatedAt: "2026-08-06T09:59:59.000Z", frozenAt: null, supersededAt: null });
  const selections = [{ sceneId: "mix-scene", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }];
  const variety = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: plan, sceneSelections: selections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan: plan, varietyReport: variety, sceneSelections: selections, historicalRenderPlans: [], assets: [], storyId: "mix-story", frozenAt: "2026-08-06T10:00:00.000Z" });
  const validationReport = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: [] });
  if (validationReport.verdict !== "PASS") throw new Error("Audio mix fixture RenderPlan is invalid.");
  const runtimeReportHash = runtimeOverride?.reportHash ?? sha("runtime-report");
  const videoIdentity = createVideoMasterIdentityV1({ workspaceId: freeze.workspaceId, channelProfileId: freeze.channelProfileId, renderPlanId: freeze.renderPlanId, freezeIdentity: freeze.freezeIdentity, freezeContentHash: freeze.freezeContentHash, validationReportContentHash: validationReport.contentHash, renderProfileContentHash: officialVideoRenderProfileV1.contentHash, concatPolicyContentHash: officialVideoConcatPolicyV1.contentHash, runtimeReportHash, segments: [{ sceneId: "mix-scene", position: 1, frameCount: 90, durationMs, renderIdentity: "segment-render.v1:fixture", manifestContentHash: sha("segment-manifest"), outputSha256: sha("segment"), outputBytes: 1_024 }] });
  const videoBytes = new Uint8Array([1, 2, 3, 4]);
  const videoManifest = prepareVideoMasterManifestV1(videoIdentity, { file: { sizeBytes: videoBytes.byteLength, sha256: sha(videoBytes) }, media: { codecName: "h264", profile: "High", level: 40, pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", frameCount: 90, durationMs, audioStreamCount: 0, startTimeMs: 0, timeline: { schemaVersion: "video-master-timeline-proof.v1", timeBase: "1/90000", packetCount: 90, firstDtsTicks: 0, lastDtsTicks: 267_000, packetDtsMonotonic: true, frameDurationTicks: 3_000, frameCount: 90, firstFrame: { index: 0, timestampTicks: 0, durationTicks: 3_000 }, lastFrame: { index: 89, timestampTicks: 267_000, durationTicks: 3_000 }, presentationContinuous: true, boundaries: [] } } });
  const inputMeasurements = narrationEvidence?.inputMeasurements ?? measurements(durationMs);
  const outputMeasurements = narrationEvidence?.outputMeasurements ?? measurements(durationMs);
  const assessed = assessAudioQuality({ assessmentId: "mix-input-assessment", workspaceId: freeze.workspaceId, generationId: freeze.frozenRenderPlan.audioMaster.generationId, artifactId: freeze.frozenRenderPlan.audioMaster.artifactId, policy: officialNarrationAudioQualityPolicyV1, inputMeasurements, outputMeasurements, scriptEstimatedDurationMs: durationMs, normalizationApplied: true, createdAt: new Date("2026-08-06T10:00:00.000Z") });
  const ready = markAudioQualityAssessmentReady(assessed, new Date("2026-08-06T10:00:01.000Z"));
  const quality = prepareAudioQualityManifest({ assessmentId: ready.assessmentId, assessmentSchemaVersion: ready.schemaVersion, assessmentHash: ready.assessmentHash, workspaceId: ready.workspaceId, generationId: ready.generationId, artifactId: ready.artifactId, policyId: ready.policyId, policyVersion: ready.policyVersion, policyHash: ready.policyHash, inputMeasurements: ready.inputMeasurements, outputMeasurements: ready.outputMeasurements, scriptEstimatedDurationMs: ready.scriptEstimatedDurationMs, normalizationApplied: ready.normalizationApplied, normalizationMode: "TWO_PASS", processorProof: narrationEvidence?.processorProof ?? processorProof, firstPass: narrationEvidence?.firstPass ?? pass, secondPass: narrationEvidence?.secondPass ?? pass, ruleResults: ready.ruleResults, decision: ready.decision, requiresReview: ready.requiresReview, audioSha256: sha(narrationBytes), audioSizeBytes: narrationBytes.byteLength, audioDurationMs: durationMs, correlationId: "correlation", stepRunId: "step", attemptNumber: 1, createdAt: "2026-08-06T10:00:00.000Z" });
  const master = prepareAudioMasterManifest({ artifactId: ready.artifactId, workspaceId: freeze.workspaceId, productionRunId: freeze.productionRunId, workflowRunId: "workflow", stepRunId: "step", scriptVersionId: freeze.frozenRenderPlan.scriptVersionId, scriptOutputHash: freeze.frozenRenderPlan.scriptContentHash, generationKey: "audio-generation-key", voiceConfigVersion: "voice-v1", voiceConfigContentHash: sha("voice"), voiceProfileKey: "voice-profile", ssmlBuilderVersion: "ssml-v1", ssmlHash: sha("ssml"), inputCharacters: 100, billableCharacters: 100, providerRequestId: null, providerAudioSha256: sha(narrationBytes), audioQualityAssessmentId: ready.assessmentId, audioQualityAssessmentHash: ready.assessmentHash, audioQualityPolicyId: ready.policyId, audioQualityPolicyVersion: ready.policyVersion, audioQualityPolicyHash: ready.policyHash, audioQualityManifestSha256: quality.sha256, audioQualityDecision: ready.decision, audioQualityRequiresReview: ready.requiresReview, normalizationMode: "TWO_PASS", objectKey: `workspaces/${freeze.workspaceId}/audio/${ready.artifactId}.wav`, mimeType: "audio/wav", encoding: "WAV_PCM_S16LE", sizeBytes: narrationBytes.byteLength, sha256: sha(narrationBytes), durationMs, sampleRateHertz: 24_000, channels: 1, bitsPerSample: 16, sampleFrames: narrationEvidence?.outputMeasurements.sampleFrames ?? durationMs * 24, correlationId: "correlation", attemptNumber: 1, createdAt: "2026-08-06T10:00:00.000Z" });
  const narration = {
    generation: { id: ready.generationId, workspaceId: freeze.workspaceId, artifactId: ready.artifactId, generationKey: master.manifest.generationKey, stepRunId: "step", correlationId: "correlation", attemptNumber: 1, status: "READY" as const, leaseOwner: null, leaseExpiresAt: null, version: 1, invalidCode: null, manifestSha256: master.sha256, readyAt: new Date("2026-08-06T10:00:01.000Z") },
    manifest: master.manifest,
    artifact: { id: ready.artifactId, objectKey: master.manifest.objectKey, sizeBytes: narrationBytes.byteLength, sha256: sha(narrationBytes), durationMs },
    assessment: { assessmentId: ready.assessmentId, schemaVersion: ready.schemaVersion, workspaceId: ready.workspaceId, generationId: ready.generationId, artifactId: ready.artifactId, policyId: ready.policyId, policyVersion: ready.policyVersion, policyHash: ready.policyHash, assessmentHash: ready.assessmentHash, decision: ready.decision, requiresReview: ready.requiresReview, status: "READY" as const, inputMeasurements: ready.inputMeasurements, outputMeasurements: ready.outputMeasurements, scriptEstimatedDurationMs: ready.scriptEstimatedDurationMs, normalizationApplied: ready.normalizationApplied, ruleResults: ready.ruleResults, manifestSchemaVersion: quality.manifest.schemaVersion, manifest: quality.manifest, manifestSha256: quality.sha256 },
    bytes: narrationBytes,
  };
  let music: MixAudioInput["music"] = null;
  if (withMusic) {
    const musicBytes = wav(musicDurationMs, 1_000);
    const musicAsset = createAsset({ id: "music", workspaceId: freeze.workspaceId, assetType: "MUSIC", title: "Licensed music", metadata: { objectKey: `workspaces/${freeze.workspaceId}/assets/music.wav`, mimeType: "audio/wav", sizeBytes: musicBytes.byteLength, sha256: sha(musicBytes), dimensions: null, durationMs: musicDurationMs }, provenance: { source: { status: "KNOWN", value: "licensed-library" }, sourceUrl: { status: "NOT_APPLICABLE", value: null }, sourceIdentifier: { status: "KNOWN", value: "music-1" }, occurredAt: { status: "KNOWN", value: new Date("2026-08-01T00:00:00.000Z") }, author: { status: "KNOWN", value: "Composer" } }, createdAt: new Date("2026-08-02T00:00:00.000Z") });
    const profile = validateRightsSourceProfileV1({ schemaVersion: "rights-source-profile.v1", profileId: "music-profile", profileVersion: "1.0.0", workspaceId: freeze.workspaceId, scope: "WORKSPACE", channelProfileId: null, sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: "ALLOW", requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source", "sourceIdentifier", "occurredAt", "author"], restrictions: [], validatedBy: "rights-owner", validatedAt: "2026-08-01T00:00:00.000Z", validFrom: "2026-08-01T00:00:01.000Z", validUntil: null });
    const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: "rights-policy", policyVersion: "1.0.0", workspaceId: freeze.workspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: "rights-owner", publishedAt: "2026-08-02T00:00:00.000Z" });
    const rightsDecision = evaluateAssetRightsV1({ decisionId: "music-rights", assetVersionId: "music-v1", asset: musicAsset, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null, evidence: [{ evidenceId: "license", assetVersionId: "music-v1", evidenceKind: "LICENSE_MANIFEST", contentHash: sha("license"), evidenceObjectKey: `workspaces/${freeze.workspaceId}/rights/license`, status: "VERIFIED", verifiedAt: "2026-08-03T00:00:00.000Z", validFrom: "2026-08-03T00:00:01.000Z", validUntil: "2026-09-01T00:00:00.000Z" }], humanDecision: null, parentDecisions: [], context: { workspaceId: freeze.workspaceId, channelProfileId: freeze.channelProfileId, usePurpose: "PUBLICATION", useContext: { platform: "YOUTUBE", territory: "WORLDWIDE", transformations: officialAudioMixPolicyV1.rights.transformations, attributionApplied: false }, evaluatedAt: "2026-08-06T10:00:00.000Z" } });
    const metadata = musicAsset.metadata;
    const assetVersion = createAudioMixMusicAssetVersionV1({ assetVersionId: "music-v1", asset: { id: musicAsset.id, workspaceId: musicAsset.workspaceId, assetType: "MUSIC", title: musicAsset.title, metadata: { objectKey: metadata.objectKey, mimeType: "audio/wav", sizeBytes: metadata.sizeBytes, sha256: metadata.sha256, dimensions: null, durationMs: metadata.durationMs! }, provenance: { source: musicAsset.provenance.source, sourceUrl: musicAsset.provenance.sourceUrl, sourceIdentifier: musicAsset.provenance.sourceIdentifier, occurredAt: { status: musicAsset.provenance.occurredAt.status, value: musicAsset.provenance.occurredAt.value?.toISOString() ?? null }, author: musicAsset.provenance.author }, createdAt: musicAsset.createdAt.toISOString() } });
    music = { assetVersion, rightsDecision, authorizedAt: "2026-08-06T10:00:00.000Z", bytes: musicBytes };
  }
  return { freeze, validationReport, videoMaster: { manifest: videoManifest }, narration, music, runtime: runtimeOverride ?? runtime(runtimeReportHash) };
}

export function output(input: MixAudioInput, changes: Partial<AudioQualityMeasurements> = {}) {
  const durationMs = input.freeze.frozenRenderPlan.audioMaster.durationMs;
  const music = input.music !== null;
  return {
    bytes: wavFrames(changes.sampleFrames ?? durationMs * 24, 1_500),
    quality: { inputMeasurements: measurements(durationMs), outputMeasurements: measurements(durationMs, changes), processorProof, normalizationMode: "TWO_PASS" as const, firstPass: pass, secondPass: { ...pass, integratedLoudnessLufs: changes.integratedLoudnessLufs ?? -23, truePeakDbtp: changes.truePeakDbtp ?? -2, loudnessRangeLu: changes.loudnessRangeLu ?? 1 } },
    ducking: music ? prepareAudioDuckingReportV1({ mode: "MEASURED", beforeNarration: { startMs: 300, endMs: 400, baselineMusicRmsDbfs: -20, duckedMusicRmsDbfs: -20, narrationRmsDbfs: -80 }, narrationRise: { startMs: 400, endMs: 500 }, duringNarration: { startMs: 600, endMs: 700, baselineMusicRmsDbfs: -20, duckedMusicRmsDbfs: -30, narrationRmsDbfs: -10 }, narrationEndMs: 2_000, afterNarration: { startMs: 2_600, endMs: 2_700, baselineMusicRmsDbfs: -20, duckedMusicRmsDbfs: -20.5, narrationRmsDbfs: -80 }, observedAttackMs: 40, observedReleaseMs: 300 }, durationMs) : prepareAudioDuckingReportV1({ mode: "NOT_APPLICABLE", beforeNarration: null, narrationRise: null, duringNarration: null, narrationEndMs: null, afterNarration: null, observedAttackMs: null, observedReleaseMs: null }, durationMs),
  };
}

export function mixerFor(input: MixAudioInput, calls: { value: number }, changes: Partial<AudioQualityMeasurements> = {}): AudioMixer {
  return { async mix() { calls.value += 1; return output(input, changes); } };
}
