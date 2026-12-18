import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import {
  inspectPcmS16leWav,
  rehydrateAudioDuckingReportV1,
  rehydrateAudioMixManifestV1,
  rehydrateSegmentManifestV1,
  rehydrateSegmentRenderRequestV1,
  rehydrateVideoFfmpegRuntimeProofV1,
  rehydrateVideoMasterManifestV1,
} from "@mediapilot/application";
import {
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
  rehydrateAudioMixIdentityV1,
  rehydrateAudioMixMusicAssetVersionV1,
  rehydrateAudioMixPolicyV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  rehydrateRightsDecisionV1,
  rehydrateVideoMasterIdentityV1,
} from "@mediapilot/domain";

import {
  officialVideoFfmpegRuntimeProofV1,
  officialVideoFfmpegRuntimeReportV1,
} from "./src/index.js";

const evidence = resolve(import.meta.dirname, "../../docs/evidence/s9-004");
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}
const jsonSha = (value: unknown) => sha(new TextEncoder().encode(canonical(value)));
const expectedFiles = Object.freeze([
  "README.md",
  "audio-master.generation.json",
  "audio-master.manifest.json",
  "audio-master.quality-assessment.json",
  "audio-master.quality-manifest.json",
  "audio-master.wav",
  "audio-mix-policy.json",
  "audio-quality-policy.json",
  "music.asset-version.json",
  "music.rights-decision.json",
  "music.wav",
  "narration-only.ducking.json",
  "narration-only.identity.json",
  "narration-only.manifest.json",
  "narration-only.quality.json",
  "narration-only.wav",
  "narration-plus-music.ducking.json",
  "narration-plus-music.identity.json",
  "narration-plus-music.manifest.json",
  "narration-plus-music.quality.json",
  "narration-plus-music.wav",
  "promotion-retry.json",
  "render-plan.freeze.json",
  "render-plan.validation-report.json",
  "runtime-proof-ffmpeg-encoders.txt",
  "runtime-proof-ffmpeg-filters.txt",
  "runtime-proof-ffmpeg-formats.txt",
  "runtime-proof-ffmpeg-protocols.txt",
  "runtime-proof-ffmpeg-version.txt",
  "runtime-proof-ffprobe-version.txt",
  "segment.manifest.json",
  "segment.mp4",
  "segment.request.json",
  "video-master.manifest.json",
  "video-master.mp4",
  "video-runtime-proof.json",
  "video-runtime-report.json",
].sort());

async function bytes(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(resolve(evidence, name)));
}

async function json(name: string): Promise<unknown> {
  return JSON.parse(await readFile(resolve(evidence, name), "utf8"));
}

test("S9-004 evidence is an exact replayable full-flow corpus with real measured media", async () => {
  const files = (await readdir(evidence)).filter((file) => file !== "SHA256SUMS").sort();
  assert.deepEqual(files, expectedFiles);
  const sums = (await readFile(resolve(evidence, "SHA256SUMS"), "utf8")).trim().split(/\r?\n/u).map((line) => line.split("  "));
  assert.deepEqual(sums.map(([, file]) => file).sort(), expectedFiles);
  for (const [digest, file] of sums) assert.equal(sha(await bytes(file!)), digest, file);

  const freeze = rehydrateRenderPlanFreezeV1(await json("render-plan.freeze.json"));
  const report = rehydrateRenderPlanValidationReportV1(await json("render-plan.validation-report.json"));
  assert.equal(report.verdict, "PASS");
  assert.equal(report.freezeIdentity, freeze.freezeIdentity);
  assert.equal(report.freezeContentHash, freeze.freezeContentHash);

  const runtime = rehydrateVideoFfmpegRuntimeProofV1(await json("video-runtime-proof.json"));
  assert.deepEqual(runtime, officialVideoFfmpegRuntimeProofV1);
  assert.deepEqual(await json("video-runtime-report.json"), officialVideoFfmpegRuntimeReportV1);
  for (const fingerprint of officialVideoFfmpegRuntimeReportV1.proofOutputFingerprints) {
    const proof = await bytes(`runtime-proof-${fingerprint.name}.txt`);
    assert.equal(proof.byteLength, fingerprint.normalizedOutputBytes);
    assert.equal(sha(proof), fingerprint.normalizedOutputSha256);
  }

  const request = rehydrateSegmentRenderRequestV1(await json("segment.request.json"));
  const segmentManifest = rehydrateSegmentManifestV1(await json("segment.manifest.json"));
  const segmentBytes = await bytes("segment.mp4");
  assert.equal(request.freezeContentHash, freeze.freezeContentHash);
  assert.equal(segmentManifest.requestContentHash, jsonSha(request));
  assert.equal(segmentManifest.outputSha256, sha(segmentBytes));
  assert.equal(segmentManifest.outputBytes, segmentBytes.byteLength);

  const videoValue = await json("video-master.manifest.json") as { identityContent?: unknown };
  const videoIdentity = rehydrateVideoMasterIdentityV1(videoValue.identityContent);
  const videoBytes = await bytes("video-master.mp4");
  const videoManifest = rehydrateVideoMasterManifestV1(videoValue, { identity: videoIdentity, sha256: sha(videoBytes), sizeBytes: videoBytes.byteLength });
  assert.equal(videoManifest.identityContent.freezeIdentity, freeze.freezeIdentity);
  assert.equal(videoManifest.identityContent.runtimeReportHash, runtime.reportHash);
  assert.equal(videoManifest.media.audioStreamCount, 0);
  assert.equal(videoManifest.media.timeline.presentationContinuous, true);

  assert.deepEqual(rehydrateAudioMixPolicyV1(await json("audio-mix-policy.json")), officialAudioMixPolicyV1);
  assert.deepEqual(await json("audio-quality-policy.json"), officialNarrationAudioQualityPolicyV1);
  const audioMasterBytes = await bytes("audio-master.wav");
  const audioMasterManifest = await json("audio-master.manifest.json") as Record<string, unknown>;
  const generation = await json("audio-master.generation.json") as Record<string, unknown>;
  const assessment = await json("audio-master.quality-assessment.json") as Record<string, unknown>;
  assert.equal(generation.status, "READY");
  assert.equal(audioMasterManifest.sha256, sha(audioMasterBytes));
  assert.equal(audioMasterManifest.sizeBytes, audioMasterBytes.byteLength);
  assert.deepEqual(await json("audio-master.quality-manifest.json"), assessment.manifest);
  assert.equal(audioMasterManifest.audioQualityAssessmentHash, assessment.assessmentHash);
  assert.equal(audioMasterManifest.audioQualityManifestSha256, assessment.manifestSha256);
  const audioMetadata = inspectPcmS16leWav({ bytes: audioMasterBytes, expectedSampleRateHertz: 24_000, expectedChannels: 1 });
  assert.equal(audioMetadata.durationMs, 3_000);
  assert.equal(audioMetadata.sampleFrames, 72_000);

  const musicVersion = rehydrateAudioMixMusicAssetVersionV1(await json("music.asset-version.json"));
  const rights = rehydrateRightsDecisionV1(await json("music.rights-decision.json"));
  const musicBytes = await bytes("music.wav");
  assert.equal(musicVersion.asset.metadata.sha256, sha(musicBytes));
  assert.equal(musicVersion.asset.metadata.sizeBytes, musicBytes.byteLength);
  assert.equal(rights.assetVersionId, musicVersion.assetVersionId);
  assert.equal(rights.assetSha256, musicVersion.asset.metadata.sha256);
  assert.equal(rights.decision, "ALLOW");

  for (const [name, expectedMode, expectedDucking] of [["narration-only", "NARRATION_ONLY", "NOT_APPLICABLE"], ["narration-plus-music", "NARRATION_WITH_MUSIC", "MEASURED"]] as const) {
    const identity = rehydrateAudioMixIdentityV1(await json(`${name}.identity.json`));
    const mixedBytes = await bytes(`${name}.wav`);
    const manifest = rehydrateAudioMixManifestV1(await json(`${name}.manifest.json`), { identity, bytes: mixedBytes });
    const ducking = rehydrateAudioDuckingReportV1(await json(`${name}.ducking.json`), 3_000);
    assert.equal(identity.mode, expectedMode);
    assert.equal(identity.videoMaster.manifestContentHash, videoManifest.contentHash);
    assert.equal(identity.narration.artifactSha256, sha(audioMasterBytes));
    assert.equal(identity.runtime.reportHash, runtime.reportHash);
    assert.deepEqual(manifest.media.quality, await json(`${name}.quality.json`));
    assert.deepEqual(manifest.media.ducking, ducking);
    assert.equal(ducking.mode, expectedDucking);
    assert.equal(ducking.verdict, expectedDucking === "MEASURED" ? "PASS" : "NOT_APPLICABLE");
    const metadata = inspectPcmS16leWav({ bytes: mixedBytes, expectedSampleRateHertz: 24_000, expectedChannels: 1 });
    assert.equal(metadata.durationMs, 3_000);
    assert.equal(metadata.sampleFrames, 72_000);
    assert.equal(manifest.media.quality.outputMeasurements.clippedSampleCount, 0);
    assert.equal(manifest.media.quality.outputMeasurements.entirelySilent, false);
  }

  const promotion = await json("promotion-retry.json") as { narrationOnly: Record<string, unknown>; narrationPlusMusic: Record<string, unknown> };
  for (const mode of [promotion.narrationOnly, promotion.narrationPlusMusic]) {
    assert.equal(mode.firstOutcome, "CREATED");
    assert.equal(mode.retryOutcome, "REUSED");
    assert.equal(mode.mixerCalls, 1);
    assert.equal(mode.storedObjectCount, 2);
  }
});
