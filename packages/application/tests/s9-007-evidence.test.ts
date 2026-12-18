import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import {
  artifactManifestObjectKeyV1,
  assertArtifactManifestSafeJsonV1,
  audioMixObjectKeysV1,
  buildAudioMasterSsml,
  computeNarrativeTimingManifestSha256,
  createApprovedScriptForAudio,
  inspectPcmS16leWav,
  officialFrenchMvpVoiceConfigV1,
  prepareArtifactManifestV1,
  prepareAudioMasterManifest,
  prepareAudioQualityManifest,
  prepareNarrativeTiming,
  rehydrateArtifactManifestV1,
  rehydrateAudioMixManifestV1,
  rehydrateSegmentManifestV1,
  rehydrateSegmentRenderRequestV1,
  rehydrateSegmentRenderResultV1,
  rehydrateSubtitleBurnManifestV1,
  rehydrateVideoFfmpegRuntimeProofV1,
  rehydrateVideoMasterManifestV1,
  renderPlanFreezeMatchesPassReportV1,
  subtitleBurnObjectKeysV1,
  type AudioMasterArtifactEvidenceRecord,
  type AudioMasterGenerationRecord,
  type AudioQualityAssessmentEvidenceRecord,
  videoMasterObjectKeysV1,
} from "../src/index.js";
import {
  computeNarrativeTimingContentHashV1,
  createNarrativeTiming,
  createRenderPlanV1,
  createScriptVersion,
  createSubtitleTrackV1,
  createTemplateVersionV1,
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
  officialSubtitleRenderPolicyV1,
  officialVideoConcatPolicyV1,
  officialVideoRenderProfileV1,
  rehydrateAudioMixIdentityV1,
  rehydrateFfprobeQualityReportV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  rehydrateSubtitleTrackV1,
  renderSubtitleTrackAssV1,
  type NarrativeTiming,
  type ScriptVersion,
} from "../../domain/src/index.js";
const evidence = resolve(import.meta.dirname, "../../../docs/evidence/s9-007");
const sha = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");
const expectedFiles = Object.freeze([
  "README.md",
  "artifact-manifest.json",
  "artifact-manifest.promotion.json",
  "audio-master.artifact.json",
  "audio-master.generation.json",
  "audio-master.manifest.json",
  "audio-master.promotion.json",
  "audio-master.quality-assessment.json",
  "audio-master.quality-manifest.json",
  "audio-master.wav",
  "audio-mix.manifest.json",
  "audio-mix.wav",
  "bundle.json",
  "narrative-timing.json",
  "narrative-timing.evidence.json",
  "qc.observations.json",
  "qc.policy.json",
  "qc.report.json",
  "render-plan.freeze.json",
  "render-plan.json",
  "render-plan.validation-report.json",
  "runtime-proof-ffmpeg-encoders.txt",
  "runtime-proof-ffmpeg-filters.txt",
  "runtime-proof-ffmpeg-formats.txt",
  "runtime-proof-ffmpeg-protocols.txt",
  "runtime-proof-ffmpeg-version.txt",
  "runtime-proof-ffprobe-version.txt",
  "script-version.json",
  "security-scan.json",
  "segment-01.manifest.json",
  "segment-01.mp4",
  "segment-01.request.json",
  "segment-02.manifest.json",
  "segment-02.mp4",
  "segment-02.request.json",
  "segment-03.manifest.json",
  "segment-03.mp4",
  "segment-03.request.json",
  "subtitle-burn.manifest.json",
  "subtitle-burn.mp4",
  "subtitle-track.json",
  "subtitles.ass",
  "template-version.json",
  "video-master.manifest.json",
  "video-master.mp4",
  "video-runtime-proof.json",
  "video-runtime-report.json",
].sort());

const bytes = async (name: string): Promise<Uint8Array> => new Uint8Array(await readFile(resolve(evidence, name)));
const json = async <T = unknown>(name: string): Promise<T> => JSON.parse(await readFile(resolve(evidence, name), "utf8")) as T;

test("S9-007 corpus is an exact, completely ledgered evidence set", async () => {
  const actual = (await readdir(evidence)).filter((name) => name !== "SHA256SUMS").sort();
  assert.deepEqual(actual, expectedFiles);
  const ledger = (await readFile(resolve(evidence, "SHA256SUMS"), "utf8")).trim().split(/\r?\n/u).map((line) => line.split("  "));
  assert.deepEqual(ledger.map((entry) => entry[1]).sort(), expectedFiles);
  assert.equal(new Set(ledger.map((entry) => entry[1])).size, expectedFiles.length);
  for (const [digest, name] of ledger) {
    assert.match(digest!, /^[0-9a-f]{64}$/u);
    assert.equal(sha(await bytes(name!)), digest, name);
  }
});

test("S9-007 rehydrates every authority and independently recreates the exact Artifact Manifest", async () => {
  const rawScript = await json<Record<string, unknown>>("script-version.json");
  const script = createScriptVersion({
    ...rawScript,
    createdAt: new Date(rawScript.createdAt as string),
    approvedAt: rawScript.approvedAt === null ? null : new Date(rawScript.approvedAt as string),
  } as unknown as Parameters<typeof createScriptVersion>[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(script)), rawScript);
  assert.equal(script.id, "s9-007-script");
  assert.equal(script.storyId, "s9-007-story");
  assert.equal(script.status, "APPROVED");

  const rawTiming = await json<Record<string, unknown>>("narrative-timing.json");
  const narrativeTiming = createNarrativeTiming({
    ...rawTiming,
    createdAt: new Date(rawTiming.createdAt as string),
    readyAt: rawTiming.readyAt === null ? null : new Date(rawTiming.readyAt as string),
    invalidAt: rawTiming.invalidAt === null ? null : new Date(rawTiming.invalidAt as string),
  } as unknown as NarrativeTiming);
  assert.deepEqual(JSON.parse(JSON.stringify(narrativeTiming)), rawTiming);
  assert.equal(narrativeTiming.timingHash, computeNarrativeTimingContentHashV1(narrativeTiming));
  assert.equal(narrativeTiming.workspaceId, "s9-007-workspace");
  assert.equal(narrativeTiming.scriptVersionId, script.id);
  assert.equal(narrativeTiming.status, "READY");
  const timingEvidence = await json<{ timingId: string; generationId: string; artifactId: string; scriptVersionId: string; timingHash: string; status: string; manifest: Parameters<typeof computeNarrativeTimingManifestSha256>[0]; manifestSha256: string }>("narrative-timing.evidence.json");
  assert.equal(timingEvidence.timingId, narrativeTiming.timingId);
  assert.equal(timingEvidence.generationId, narrativeTiming.generationId);
  assert.equal(timingEvidence.artifactId, narrativeTiming.artifactId);
  assert.equal(timingEvidence.scriptVersionId, script.id);
  assert.equal(timingEvidence.timingHash, narrativeTiming.timingHash);
  assert.equal(timingEvidence.status, "READY");
  assert.equal(computeNarrativeTimingManifestSha256(timingEvidence.manifest), timingEvidence.manifestSha256);

  const rawTemplate = await json<Record<string, unknown>>("template-version.json");
  const { schemaVersion: _templateSchema, contentHash: _templateHash, ...templateInput } = rawTemplate;
  const templateVersion = createTemplateVersionV1(templateInput as Parameters<typeof createTemplateVersionV1>[0]);
  assert.deepEqual(templateVersion, rawTemplate);
  assert.equal(templateVersion.workspaceId, narrativeTiming.workspaceId);
  assert.deepEqual(templateVersion.zones.map((zone) => ({ zone: zone.name, layoutId: zone.layoutId, typographyId: zone.typographyId })), officialSubtitleRenderPolicyV1.templateBindings);

  const rawPlan = await json<Record<string, unknown>>("render-plan.json");
  const { schemaVersion: _planSchema, contentHash: _planHash, ...planInput } = rawPlan;
  const renderPlan = createRenderPlanV1(planInput as Parameters<typeof createRenderPlanV1>[0]);
  assert.deepEqual(renderPlan, rawPlan);
  const freeze = rehydrateRenderPlanFreezeV1(await json("render-plan.freeze.json"));
  const validationReport = rehydrateRenderPlanValidationReportV1(await json("render-plan.validation-report.json"));
  assert(renderPlanFreezeMatchesPassReportV1(freeze, validationReport));
  assert.equal(validationReport.verdict, "PASS");
  assert.equal(freeze.sourceRenderPlanContentHash, renderPlan.contentHash);
  assert.equal(freeze.workspaceId, narrativeTiming.workspaceId);
  assert.equal(freeze.productionRunId, "s9-007-run");
  assert.equal(freeze.frozenRenderPlan.scriptVersionId, script.id);
  assert.equal(freeze.frozenRenderPlan.scriptContentHash, script.outputHash);
  assert.equal(freeze.frozenRenderPlan.narrativeTiming.timingHash, narrativeTiming.timingHash);
  assert.equal(freeze.frozenRenderPlan.templateVersion.contentHash, templateVersion.contentHash);

  const audioBytes = await bytes("audio-master.wav");
  const artifact = await json<AudioMasterArtifactEvidenceRecord>("audio-master.artifact.json");
  const rawGeneration = await json<Record<string, unknown>>("audio-master.generation.json");
  const generation: AudioMasterGenerationRecord = {
    ...rawGeneration,
    leaseExpiresAt: rawGeneration.leaseExpiresAt === null ? null : new Date(rawGeneration.leaseExpiresAt as string),
    readyAt: rawGeneration.readyAt === null ? null : new Date(rawGeneration.readyAt as string),
  } as unknown as AudioMasterGenerationRecord;
  const rawAudioManifest = await json<Record<string, unknown>>("audio-master.manifest.json");
  const { schemaVersion: _audioSchema, ...audioManifestInput } = rawAudioManifest;
  const preparedAudio = prepareAudioMasterManifest(audioManifestInput as Parameters<typeof prepareAudioMasterManifest>[0]);
  assert.deepEqual(preparedAudio.manifest, rawAudioManifest);
  assert.equal(preparedAudio.sha256, generation.manifestSha256);
  assert.equal(generation.status, "READY");
  assert.equal(generation.artifactId, artifact.id);
  assert.equal(rawAudioManifest.generationKey, generation.generationKey);
  assert.equal(artifact.sha256, sha(audioBytes));
  assert.equal(artifact.sizeBytes, audioBytes.byteLength);
  assert.equal(artifact.durationMs, narrativeTiming.audioDurationMs);
  assert.equal(rawAudioManifest.sha256, artifact.sha256);
  assert.equal(rawAudioManifest.sizeBytes, artifact.sizeBytes);
  assert.equal(rawAudioManifest.durationMs, artifact.durationMs);
  const audioMetadata = inspectPcmS16leWav({ bytes: audioBytes, expectedSampleRateHertz: 24_000, expectedChannels: 1 });
  assert.equal(audioMetadata.durationMs, artifact.durationMs);
  const approvedScript = createApprovedScriptForAudio({
    id: script.id,
    workspaceId: narrativeTiming.workspaceId,
    outputHash: script.outputHash,
    language: officialFrenchMvpVoiceConfigV1.languageCode,
    scriptText: script.scriptText,
    estimatedDurationMs: script.estimatedDurationMs,
    units: script.units.map(({ id, position, unitType, text }) => ({ id, position, unitType, text })),
  });
  const preparedSsml = buildAudioMasterSsml({
    scriptVersion: approvedScript,
    voiceConfig: officialFrenchMvpVoiceConfigV1,
    maxInputCharacters: rawAudioManifest.inputCharacters as number,
  });
  const replayedTiming = prepareNarrativeTiming({
    timingId: narrativeTiming.timingId,
    workspaceId: narrativeTiming.workspaceId,
    generationId: generation.id,
    artifactId: artifact.id,
    script: approvedScript,
    preparedSsml,
    timepoints: narrativeTiming.units.map(({ markName, providerTimeMs }) => ({ markName, timeMs: providerTimeMs as number })),
    audioDurationMs: audioMetadata.durationMs,
    correlationId: rawAudioManifest.correlationId as string,
    stepRunId: rawAudioManifest.stepRunId as string,
    attemptNumber: rawAudioManifest.attemptNumber as number,
    createdAt: narrativeTiming.createdAt,
  });
  assert.deepEqual(replayedTiming.manifest, timingEvidence.manifest);
  assert.equal(replayedTiming.manifestSha256, timingEvidence.manifestSha256);
  assert.equal(replayedTiming.timing.timingHash, narrativeTiming.timingHash);
  assert.deepEqual(timingEvidence, {
    timingId: narrativeTiming.timingId,
    workspaceId: narrativeTiming.workspaceId,
    generationId: narrativeTiming.generationId,
    artifactId: narrativeTiming.artifactId,
    scriptVersionId: narrativeTiming.scriptVersionId,
    schemaVersion: narrativeTiming.schemaVersion,
    mapperVersion: narrativeTiming.mapperVersion,
    estimationAlgorithmVersion: narrativeTiming.estimationAlgorithmVersion,
    ssmlBuilderVersion: narrativeTiming.ssmlBuilderVersion,
    provenance: narrativeTiming.provenance,
    audioDurationMs: narrativeTiming.audioDurationMs,
    unitCount: narrativeTiming.unitCount,
    timingHash: narrativeTiming.timingHash,
    status: narrativeTiming.status,
    manifestSchemaVersion: replayedTiming.manifest.schemaVersion,
    manifest: replayedTiming.manifest,
    manifestSha256: replayedTiming.manifestSha256,
    units: narrativeTiming.units,
  });

  const qualityAssessment = await json<AudioQualityAssessmentEvidenceRecord>("audio-master.quality-assessment.json");
  const rawQualityManifest = await json<Record<string, unknown>>("audio-master.quality-manifest.json");
  const { schemaVersion: _qualitySchema, ...qualityManifestInput } = rawQualityManifest;
  const preparedQuality = prepareAudioQualityManifest(qualityManifestInput as Parameters<typeof prepareAudioQualityManifest>[0]);
  assert.deepEqual(preparedQuality.manifest, rawQualityManifest);
  assert.equal(preparedQuality.sha256, qualityAssessment.manifestSha256);
  assert.deepEqual(qualityAssessment.manifest, rawQualityManifest);
  assert.equal(qualityAssessment.status, "READY");
  assert.equal(qualityAssessment.assessmentHash, rawAudioManifest.audioQualityAssessmentHash);
  assert.equal(qualityAssessment.manifestSha256, rawAudioManifest.audioQualityManifestSha256);
  const audioPromotion = await json<{ firstDisposition: string; retryDisposition: string; generationId: string; artifactId: string; generationKey: string; objectKey: string; manifestSha256: string; audioSha256: string; storage: { putCalls: number; headCalls: number; objectKeys: string[]; objectKey: string; object: { objectKey: string; sizeBytes: number; sha256: string }; bytesSha256: string }; repository: { acquireCalls: number; prepareCalls: number; finalizeCalls: number; reconcileTimingCalls: number; invalidateCalls: number; qualityFailureCalls: number }; providerCalls: number }>("audio-master.promotion.json");
  assert.deepEqual({ first: audioPromotion.firstDisposition, retry: audioPromotion.retryDisposition }, { first: "CREATED", retry: "REUSED" });
  assert.equal(audioPromotion.generationId, generation.id);
  assert.equal(audioPromotion.artifactId, artifact.id);
  assert.equal(audioPromotion.generationKey, generation.generationKey);
  assert.equal(audioPromotion.objectKey, artifact.objectKey);
  assert.equal(audioPromotion.manifestSha256, generation.manifestSha256);
  assert.equal(audioPromotion.audioSha256, artifact.sha256);
  assert.equal(audioPromotion.storage.putCalls, 1);
  assert(audioPromotion.storage.headCalls >= 1);
  assert.deepEqual(audioPromotion.storage.objectKeys, [artifact.objectKey]);
  assert.equal(audioPromotion.storage.objectKey, artifact.objectKey);
  assert.equal(audioPromotion.storage.object.objectKey, artifact.objectKey);
  assert.equal(audioPromotion.storage.object.sizeBytes, artifact.sizeBytes);
  assert.equal(audioPromotion.storage.object.sha256, artifact.sha256);
  assert.equal(audioPromotion.storage.bytesSha256, artifact.sha256);
  assert.equal(audioPromotion.repository.acquireCalls, 2);
  assert.equal(audioPromotion.repository.prepareCalls, 1);
  assert.equal(audioPromotion.repository.finalizeCalls, 1);
  assert.equal(audioPromotion.repository.invalidateCalls, 0);
  assert.equal(audioPromotion.repository.qualityFailureCalls, 0);
  assert.equal(audioPromotion.providerCalls, 1);

  const runtime = rehydrateVideoFfmpegRuntimeProofV1(await json("video-runtime-proof.json"));
  const runtimeReport = await json<{
    schemaVersion: string;
    runtimeVersion: string;
    ffmpegVersion: string;
    ffprobeVersion: string;
    imageReference: string;
    imageDigest: string;
    platform: string;
    architecture: string;
    capabilities: readonly string[];
    capabilitiesHash: string;
    contentHash: string;
    proofOutputFingerprints: readonly Readonly<{ name: string; normalizedOutputBytes: number; normalizedOutputSha256: string }>[];
  }>("video-runtime-report.json");
  const publishedRuntimeReport = JSON.parse(
    await readFile(resolve(evidence, "../s9-001/runtime-policy.json"), "utf8"),
  ) as unknown;
  assert.deepEqual(runtimeReport, publishedRuntimeReport);
  assert.deepEqual(runtime, {
    schemaVersion: "video-ffmpeg-runtime-proof.v1",
    runtimeVersion: runtimeReport.runtimeVersion,
    ffmpegVersion: runtimeReport.ffmpegVersion,
    ffprobeVersion: runtimeReport.ffprobeVersion,
    imageReference: runtimeReport.imageReference,
    imageDigest: runtimeReport.imageDigest.replace(/^sha256:/u, ""),
    platform: runtimeReport.platform,
    architecture: runtimeReport.architecture,
    capabilities: runtimeReport.capabilities,
    capabilitiesHash: runtimeReport.capabilitiesHash,
    reportHash: runtimeReport.contentHash,
  });
  assert.equal(runtimeReport.schemaVersion, "video-ffmpeg-runtime-report.v1");
  assert.equal(runtimeReport.contentHash, runtime.reportHash);
  assert.equal(runtimeReport.runtimeVersion, runtime.runtimeVersion);
  assert.equal(runtimeReport.ffmpegVersion, runtime.ffmpegVersion);
  assert.equal(runtimeReport.ffprobeVersion, runtime.ffprobeVersion);
  assert.equal(runtimeReport.imageReference, runtime.imageReference);
  assert.equal(runtimeReport.imageDigest.replace(/^sha256:/u, ""), runtime.imageDigest);
  assert.equal(runtimeReport.platform, runtime.platform);
  assert.equal(runtimeReport.architecture, runtime.architecture);
  assert.deepEqual(runtimeReport.capabilities, runtime.capabilities);
  assert.equal(runtimeReport.capabilitiesHash, runtime.capabilitiesHash);
  for (const fingerprint of runtimeReport.proofOutputFingerprints) {
    const proof = await bytes(`runtime-proof-${fingerprint.name}.txt`);
    assert.equal(proof.byteLength, fingerprint.normalizedOutputBytes);
    assert.equal(sha(proof), fingerprint.normalizedOutputSha256);
    assert.deepEqual(
      proof,
      new Uint8Array(await readFile(resolve(evidence, `../s9-001/runtime-proof-${fingerprint.name}.txt`))),
    );
  }

  const segmentAuthorities = [] as Array<{ request: ReturnType<typeof rehydrateSegmentRenderRequestV1>; result: ReturnType<typeof rehydrateSegmentRenderResultV1>; manifest: ReturnType<typeof rehydrateSegmentManifestV1>; bytes: Uint8Array }>;
  for (const position of [1, 2, 3]) {
    const suffix = String(position).padStart(2, "0");
    const request = rehydrateSegmentRenderRequestV1(await json(`segment-${suffix}.request.json`));
    const manifest = rehydrateSegmentManifestV1(await json(`segment-${suffix}.manifest.json`));
    const media = await bytes(`segment-${suffix}.mp4`);
    const result = rehydrateSegmentRenderResultV1({ schemaVersion: "segment-render-result.v1", renderIdentity: manifest.renderIdentity, manifest });
    assert.equal(request.scene.position, position);
    assert.equal(request.freezeIdentity, freeze.freezeIdentity);
    assert.equal(request.freezeContentHash, freeze.freezeContentHash);
    assert.equal(request.validationReportContentHash, validationReport.contentHash);
    assert.equal(request.runtime.reportHash, runtime.reportHash);
    assert.equal(manifest.renderIdentity, request.renderIdentity);
    assert.equal(manifest.outputSha256, sha(media));
    assert.equal(manifest.outputBytes, media.byteLength);
    assert.equal(manifest.media.durationMs, freeze.frozenRenderPlan.scenes[position - 1]!.durationMs);
    segmentAuthorities.push({ request, result, manifest, bytes: media });
  }

  const videoBytes = await bytes("video-master.mp4");
  const rawVideo = await json<{ identityContent: Parameters<typeof rehydrateVideoMasterManifestV1>[1]["identity"] }>("video-master.manifest.json");
  const videoMaster = rehydrateVideoMasterManifestV1(rawVideo, { identity: rawVideo.identityContent, sha256: sha(videoBytes), sizeBytes: videoBytes.byteLength });
  assert.equal(videoMaster.outputSha256, sha(videoBytes));
  assert.equal(videoMaster.outputBytes, videoBytes.byteLength);
  assert.equal(videoMaster.media.durationMs, artifact.durationMs);
  assert.equal(videoMaster.identityContent.freezeIdentity, freeze.freezeIdentity);
  assert.equal(videoMaster.identityContent.validationReportContentHash, validationReport.contentHash);
  assert.equal(videoMaster.identityContent.runtimeReportHash, runtime.reportHash);
  assert.equal(videoMaster.identityContent.renderProfileContentHash, officialVideoRenderProfileV1.contentHash);
  assert.equal(videoMaster.identityContent.concatPolicyContentHash, officialVideoConcatPolicyV1.contentHash);
  assert.deepEqual(videoMaster.identityContent.segments.map((segment) => segment.position), [1, 2, 3]);
  assert.deepEqual(videoMaster.identityContent.segments.map((segment) => segment.manifestContentHash), segmentAuthorities.map(({ manifest }) => manifest.contentHash));

  const mixBytes = await bytes("audio-mix.wav");
  const rawMix = await json<{ identityContent: Parameters<typeof rehydrateAudioMixIdentityV1>[0] }>("audio-mix.manifest.json");
  const mixIdentity = rehydrateAudioMixIdentityV1(rawMix.identityContent);
  const audioMix = rehydrateAudioMixManifestV1(rawMix, { identity: mixIdentity, bytes: mixBytes });
  assert.equal(audioMix.outputSha256, sha(mixBytes));
  assert.equal(audioMix.outputBytes, mixBytes.byteLength);
  assert.equal(audioMix.media.durationMs, artifact.durationMs);
  assert.equal(audioMix.identityContent.renderPlanEvidence.freezeIdentity, freeze.freezeIdentity);
  assert.equal(audioMix.identityContent.videoMaster.identity, videoMaster.masterIdentity);
  assert.equal(audioMix.identityContent.narration.artifactSha256, artifact.sha256);
  assert.equal(audioMix.identityContent.mixPolicy.contentHash, officialAudioMixPolicyV1.contentHash);
  assert.equal(audioMix.identityContent.qualityPolicy.contentHash, officialNarrationAudioQualityPolicyV1.contentHash);
  assert.equal(audioMix.runtimeReportHash, runtime.reportHash);

  const track = rehydrateSubtitleTrackV1(await json("subtitle-track.json"));
  assert.deepEqual(track, createSubtitleTrackV1({ scriptVersion: script as ScriptVersion, narrativeTiming, templateVersion }));
  const subtitleAss = await readFile(resolve(evidence, "subtitles.ass"), "utf8");
  assert.equal(subtitleAss, renderSubtitleTrackAssV1(track));
  const subtitleBytes = await bytes("subtitle-burn.mp4");
  const subtitleBurn = rehydrateSubtitleBurnManifestV1(await json("subtitle-burn.manifest.json"));
  assert.equal(subtitleBurn.outputSha256, sha(subtitleBytes));
  assert.equal(subtitleBurn.outputBytes, subtitleBytes.byteLength);
  assert.equal(subtitleBurn.media.durationMs, artifact.durationMs);
  assert.equal(subtitleBurn.identity.videoMasterIdentity, videoMaster.masterIdentity);
  assert.equal(subtitleBurn.identity.renderPlanFreezeIdentity, freeze.freezeIdentity);
  assert.equal(subtitleBurn.subtitleTrack.contentHash, track.contentHash);

  const qualityReport = rehydrateFfprobeQualityReportV1(await json("qc.report.json"));
  assert.deepEqual(qualityReport.policy, await json("qc.policy.json"));
  assert.deepEqual(qualityReport.observations, await json("qc.observations.json"));
  assert.equal(qualityReport.verdict, "PASS");
  assert.equal(qualityReport.workspaceId, freeze.workspaceId);
  assert.equal(qualityReport.mediaSha256, subtitleBurn.outputSha256);
  assert.equal(qualityReport.mediaBytes, subtitleBurn.outputBytes);
  assert.equal(qualityReport.runtimeReportHash, runtime.reportHash);

  const input = {
    freeze,
    validationReport,
    scriptVersion: script,
    narrativeTiming,
    templateVersion,
    audioMaster: { generation, manifest: preparedAudio.manifest, artifact, assessment: qualityAssessment, bytes: audioBytes },
    segments: segmentAuthorities.map(({ request, result, bytes: segmentBytes }) => ({ request, result, bytes: segmentBytes })),
    videoMaster: { manifest: videoMaster },
    audioMix: { manifest: audioMix, bytes: mixBytes },
    subtitleBurn: { manifest: subtitleBurn, bytes: subtitleBytes },
    qualityReport,
  };
  const reconstructed = prepareArtifactManifestV1(input);
  const rawArtifactManifest = await json("artifact-manifest.json");
  assert.deepEqual(reconstructed, rawArtifactManifest);
  assert.deepEqual(rehydrateArtifactManifestV1(rawArtifactManifest, input), reconstructed);
  assertArtifactManifestSafeJsonV1(rawArtifactManifest);
  assert.deepEqual(reconstructed.segments.map((segment) => segment.position), [1, 2, 3]);
  assert.deepEqual(reconstructed.artifacts.map((artifactEntry) => artifactEntry.role), ["AUDIO_MIX", "SUBTITLE_BURN", "VIDEO_MASTER"]);
  assert.equal(reconstructed.runtimeReportHash, runtime.reportHash);

  const firstSegmentRequest = segmentAuthorities[0]!.request;
  assert.deepEqual(reconstructed.renderPlan, {
    workspaceId: freeze.workspaceId,
    channelProfileId: freeze.channelProfileId,
    storyId: freeze.storyId,
    productionRunId: freeze.productionRunId,
    renderPlanId: freeze.renderPlanId,
    version: freeze.renderPlanVersionNumber,
    sourceContentHash: freeze.sourceRenderPlanContentHash,
    contentHash: freeze.frozenRenderPlanContentHash,
    freezeIdentity: freeze.freezeIdentity,
    freezeContentHash: freeze.freezeContentHash,
    validationReportContentHash: validationReport.contentHash,
    scriptVersionId: script.id,
    scriptVersionNumber: script.versionNumber,
    scriptContentHash: script.outputHash,
    narrativeTimingId: narrativeTiming.timingId,
    narrativeTimingGenerationId: narrativeTiming.generationId,
    narrativeTimingArtifactId: narrativeTiming.artifactId,
    narrativeTimingSchemaVersion: narrativeTiming.schemaVersion,
    narrativeTimingMapperVersion: narrativeTiming.mapperVersion,
    narrativeTimingEstimationAlgorithmVersion: narrativeTiming.estimationAlgorithmVersion,
    narrativeTimingSsmlBuilderVersion: narrativeTiming.ssmlBuilderVersion,
    narrativeTimingManifestSchemaVersion: replayedTiming.manifest.schemaVersion,
    narrativeTimingManifestSha256: replayedTiming.manifestSha256,
    narrativeTimingProvenance: narrativeTiming.provenance,
    narrativeTimingUnitCount: narrativeTiming.unitCount,
    narrativeTimingDurationMs: narrativeTiming.audioDurationMs,
    narrativeTimingHash: narrativeTiming.timingHash,
    templateSchemaVersion: templateVersion.schemaVersion,
    templateVersionId: templateVersion.templateVersionId,
    templateVersionNumber: templateVersion.versionNumber,
    templateVersion: templateVersion.templateVersion,
    templateVersionContentHash: templateVersion.contentHash,
  });
  assert.deepEqual(reconstructed.audioMaster, {
    generationId: generation.id,
    generationKey: generation.generationKey,
    generationVersion: generation.version,
    status: generation.status,
    artifactId: artifact.id,
    artifactObjectKey: artifact.objectKey,
    artifactSha256: artifact.sha256,
    artifactBytes: artifact.sizeBytes,
    durationMs: artifact.durationMs,
    manifestSchemaVersion: preparedAudio.manifest.schemaVersion,
    manifestSha256: preparedAudio.sha256,
    qualityAssessmentSchemaVersion: qualityAssessment.schemaVersion,
    qualityAssessmentId: qualityAssessment.assessmentId,
    qualityAssessmentHash: qualityAssessment.assessmentHash,
    qualityAssessmentStatus: qualityAssessment.status,
    qualityDecision: qualityAssessment.decision,
    qualityManifestSchemaVersion: preparedQuality.manifest.schemaVersion,
    qualityManifestSha256: preparedQuality.sha256,
    qualityPolicyId: qualityAssessment.policyId,
    qualityPolicyVersion: qualityAssessment.policyVersion,
    qualityPolicyContentHash: qualityAssessment.policyHash,
  });
  assert.deepEqual(reconstructed.policies, {
    variety: {
      schemaVersion: "variety-policy.v1",
      policyVersion: freeze.frozenRenderPlan.varietyPolicy.policyVersion,
      contentHash: freeze.frozenRenderPlan.varietyPolicy.policyHash,
    },
    videoRenderProfile: {
      schemaVersion: "video-render-profile.v1",
      profileVersion: firstSegmentRequest.renderProfileVersion,
      contentHash: firstSegmentRequest.renderProfileContentHash,
    },
    segmentRender: {
      schemaVersion: "segment-render-policy.v1",
      policyVersion: firstSegmentRequest.segmentPolicyVersion,
      contentHash: firstSegmentRequest.segmentPolicyContentHash,
    },
    videoConcat: {
      schemaVersion: officialVideoConcatPolicyV1.schemaVersion,
      policyVersion: officialVideoConcatPolicyV1.policyVersion,
      contentHash: officialVideoConcatPolicyV1.contentHash,
    },
    audioMix: {
      schemaVersion: officialAudioMixPolicyV1.schemaVersion,
      policyVersion: officialAudioMixPolicyV1.policyVersion,
      contentHash: officialAudioMixPolicyV1.contentHash,
    },
    audioQuality: {
      schemaVersion: officialNarrationAudioQualityPolicyV1.schemaVersion,
      policyId: officialNarrationAudioQualityPolicyV1.policyId,
      policyVersion: officialNarrationAudioQualityPolicyV1.policyVersion,
      contentHash: officialNarrationAudioQualityPolicyV1.contentHash,
    },
    subtitleRender: {
      schemaVersion: officialSubtitleRenderPolicyV1.schemaVersion,
      policyVersion: officialSubtitleRenderPolicyV1.policyVersion,
      contentHash: officialSubtitleRenderPolicyV1.contentHash,
    },
    ffprobeQuality: {
      schemaVersion: qualityReport.policy.schemaVersion,
      policyId: qualityReport.policy.policyId,
      policyVersion: qualityReport.policy.policyVersion,
      contentHash: qualityReport.policy.contentHash,
    },
  });
  assert.deepEqual(reconstructed.audioMixEvidence, {
    manifestSchemaVersion: audioMix.schemaVersion,
    identitySchemaVersion: audioMix.identityContent.schemaVersion,
    quality: {
      assessmentHash: audioMix.media.quality.assessmentHash,
      policyId: audioMix.media.quality.policyId,
      policyVersion: audioMix.media.quality.policyVersion,
      policyContentHash: audioMix.media.quality.policyHash,
      processorProof: {
        implementationVersion: audioMix.media.quality.processorProof.implementationVersion,
        commandPolicyVersion: audioMix.media.quality.processorProof.commandPolicyVersion,
        measurementStandard: audioMix.media.quality.processorProof.measurementStandard,
      },
      normalizationMode: audioMix.media.quality.normalizationMode,
      decision: audioMix.media.quality.decision,
      requiresReview: audioMix.media.quality.requiresReview,
    },
    ducking: {
      schemaVersion: audioMix.media.ducking.schemaVersion,
      mode: audioMix.media.ducking.mode,
      measurementMethod: audioMix.media.ducking.measurementMethod,
      policyContentHash: audioMix.media.ducking.policyContentHash,
      contentHash: audioMix.media.ducking.contentHash,
      verdict: audioMix.media.ducking.verdict,
    },
    music: null,
    runtimeReportHash: audioMix.runtimeReportHash,
  });
  assert.deepEqual(reconstructed.subtitleEvidence, {
    manifestSchemaVersion: subtitleBurn.schemaVersion,
    track: { schemaVersion: track.schemaVersion, contentHash: track.contentHash },
    policy: {
      schemaVersion: officialSubtitleRenderPolicyV1.schemaVersion,
      policyVersion: officialSubtitleRenderPolicyV1.policyVersion,
      contentHash: officialSubtitleRenderPolicyV1.contentHash,
    },
    template: {
      schemaVersion: templateVersion.schemaVersion,
      templateVersionId: templateVersion.templateVersionId,
      versionNumber: templateVersion.versionNumber,
      templateVersion: templateVersion.templateVersion,
      contentHash: templateVersion.contentHash,
    },
    fontFileSha256: subtitleBurn.font.fileSha256,
    assSha256: sha(subtitleAss),
    assBytes: Buffer.byteLength(subtitleAss, "utf8"),
    runtimeReportHash: subtitleBurn.identity.runtimeReportHash,
  });
  assert.deepEqual(reconstructed.quality, {
    report: { schemaVersion: qualityReport.schemaVersion, contentHash: qualityReport.contentHash },
    policy: {
      schemaVersion: qualityReport.policy.schemaVersion,
      policyId: qualityReport.policy.policyId,
      policyVersion: qualityReport.policy.policyVersion,
      contentHash: qualityReport.policy.contentHash,
    },
    gates: qualityReport.gates.map(({ gateKey, gateVersion, verdict, explanationCode }) => ({
      gateKey,
      gateVersion,
      verdict,
      explanationCode,
    })),
    runtimeReportHash: qualityReport.runtimeReportHash,
    mediaSha256: qualityReport.mediaSha256,
    mediaBytes: qualityReport.mediaBytes,
    verdict: "PASS",
  });

  const expectedAudioMasterObjectKey = ["workspaces", freeze.workspaceId, "productions", freeze.productionRunId, "audio-masters", `${artifact.id}.wav`].join("/");
  const videoKeys = videoMasterObjectKeysV1(videoMaster.identityContent);
  const audioKeys = audioMixObjectKeysV1(audioMix.identityContent);
  const subtitleKeys = subtitleBurnObjectKeysV1(subtitleBurn.identity);
  const expectedArtifactManifestObjectKey = artifactManifestObjectKeyV1(freeze.workspaceId, reconstructed.bundleIdentity);
  assert.equal(artifact.objectKey, expectedAudioMasterObjectKey);
  assert.deepEqual(
    Object.fromEntries(reconstructed.artifacts.map(({ role, mediaObjectKey, manifestObjectKey }) => [role, { mediaObjectKey, manifestObjectKey }])),
    {
      AUDIO_MIX: { mediaObjectKey: audioKeys.media, manifestObjectKey: audioKeys.manifest },
      SUBTITLE_BURN: { mediaObjectKey: subtitleKeys.media, manifestObjectKey: subtitleKeys.manifest },
      VIDEO_MASTER: { mediaObjectKey: videoKeys.media, manifestObjectKey: videoKeys.manifest },
    },
  );

  const promotion = await json<{ firstOutcome: string; retryOutcome: string; objectKey: string; storedSha256: string; uncertainWriteThenExactHeadGet: { outcome: string; storedObjectCount: number }; uncertainWriteThenAbsent: { code: string; classification: string }; stages: Record<string, { firstOutcome: string; retryOutcome: string; processCalls: number; mediaObjectKey: string; manifestObjectKey: string }> }>("artifact-manifest.promotion.json");
  assert.deepEqual({ first: promotion.firstOutcome, retry: promotion.retryOutcome }, { first: "CREATED", retry: "REUSED" });
  assert.equal(promotion.objectKey, expectedArtifactManifestObjectKey);
  assert.equal(promotion.storedSha256, sha(await bytes("artifact-manifest.json")));
  assert.deepEqual(promotion.uncertainWriteThenExactHeadGet, { outcome: "REUSED", storedObjectCount: 1 });
  assert.deepEqual(promotion.uncertainWriteThenAbsent, { code: "ARTIFACT_MANIFEST_RECONCILIATION_REQUIRED", classification: "RECONCILIATION_REQUIRED" });
  assert.deepEqual(promotion.stages, {
    videoMaster: { firstOutcome: "CREATED", retryOutcome: "REUSED", processCalls: 1, mediaObjectKey: videoKeys.media, manifestObjectKey: videoKeys.manifest },
    audioMix: { firstOutcome: "CREATED", retryOutcome: "REUSED", processCalls: 1, mediaObjectKey: audioKeys.media, manifestObjectKey: audioKeys.manifest },
    subtitleBurn: { firstOutcome: "CREATED", retryOutcome: "REUSED", processCalls: 1, mediaObjectKey: subtitleKeys.media, manifestObjectKey: subtitleKeys.manifest },
  });

  const bundle = await json<{ bundleIdentity: string; contentHash: string; artifactManifestObjectKey: string; authorities: Record<string, string>; objectStorageKeys: Record<string, string> }>("bundle.json");
  assert.equal(bundle.bundleIdentity, reconstructed.bundleIdentity);
  assert.equal(bundle.contentHash, reconstructed.contentHash);
  assert.equal(bundle.artifactManifestObjectKey, expectedArtifactManifestObjectKey);
  assert.deepEqual(bundle.authorities, {
    renderPlanId: renderPlan.renderPlanId,
    freezeIdentity: freeze.freezeIdentity,
    validationReportContentHash: validationReport.contentHash,
    scriptVersionId: script.id,
    narrativeTimingId: narrativeTiming.timingId,
    templateVersionId: templateVersion.templateVersionId,
    videoMasterIdentity: videoMaster.masterIdentity,
    audioMixIdentity: audioMix.mixIdentity,
    subtitleBurnIdentity: subtitleBurn.identity.identity,
    qualityReportContentHash: qualityReport.contentHash,
  });
  assert.deepEqual(bundle.objectStorageKeys, {
    audioMaster: expectedAudioMasterObjectKey,
    videoMaster: videoKeys.media,
    videoMasterManifest: videoKeys.manifest,
    audioMix: audioKeys.media,
    audioMixManifest: audioKeys.manifest,
    subtitleBurn: subtitleKeys.media,
    subtitleBurnManifest: subtitleKeys.manifest,
    artifactManifest: expectedArtifactManifestObjectKey,
  });
  for (const objectKey of Object.values(bundle.objectStorageKeys)) {
    assert.equal(objectKey, objectKey.trim());
    assert(!/^[A-Za-z]:[\\/]/u.test(objectKey));
    assert(!objectKey.startsWith("/"));
    assert(!objectKey.includes("\\"));
  }
  const historical = JSON.stringify({ renderPlan, freeze, validationReport, reconstructed });
  assert(!historical.includes("s9-005-"));
  assert(!historical.includes("mix-workspace"));
  assert(!historical.includes("mix-channel"));
  assert(!historical.includes("mix-plan"));
  assert.deepEqual(await json("security-scan.json"), { schemaVersion: "s9-007-security-scan.v1", verdict: "PASS", scanner: "assertArtifactManifestSafeJsonV1", manifestContentHash: reconstructed.contentHash });
});
