import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";

import {
  AudioMixError,
  MixNarrationAndMusic,
  prepareAudioMixManifestV1,
  rehydrateAudioMixManifestV1,
  type AudioMixer,
  rehydrateVideoMasterManifestV1,
} from "@mediapilot/application";
import { FfmpegAudioQualityProcessor } from "@mediapilot/audio-ffmpeg";
import {
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
  rehydrateVideoMasterIdentityV1,
} from "@mediapilot/domain";

import {
  baseFixture,
  Store,
} from "../application/tests/audio-mixing-test-fixtures.js";
import { recordS9009ScenarioFragment } from "../application/tests/s9-009-result-recorder.js";
import {
  FfmpegAudioMixer,
  NodeVideoProcessRunner,
  officialVideoFfmpegRuntimeProofV1,
  PinnedVideoFfmpegDockerRunner,
  type AudioProcessRunner,
  type VideoProcessRunner,
} from "./src/index.js";

const enabled = process.env.MEDIAPILOT_AUDIO_REAL_TESTS === "1";
const dockerDirect = process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT === "1";
const ffmpegPath = dockerDirect ? "ffmpeg" : process.env.MEDIAPILOT_VIDEO_FFMPEG_PATH;
const ffprobePath = dockerDirect ? "ffprobe" : process.env.MEDIAPILOT_VIDEO_FFPROBE_PATH;
const evidenceRoot = resolve(import.meta.dirname, "../../docs/evidence/s9-004");

type MixStageName = "mix.pre.wav" | "music.baseline.wav" | "music.ducked.wav" | "output.wav";

class StageTracingRunner implements VideoProcessRunner {
  public readonly stages = new Map<MixStageName, Uint8Array>();

  public constructor(private readonly delegate: VideoProcessRunner) {}

  public async run(input: Parameters<VideoProcessRunner["run"]>[0]) {
    const execution = await this.delegate.run(input);
    if (execution.exitCode === 0) {
      for (const name of ["mix.pre.wav", "music.baseline.wav", "music.ducked.wav", "output.wav"] as const) {
        const path = input.arguments.find((argument) => basename(argument) === name);
        if (path !== undefined) this.stages.set(name, new Uint8Array(await readFile(path)));
      }
    }
    return execution;
  }
}

function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function narrationWithMeasuredActivity(): Uint8Array {
  const durationMs = 3_000;
  const frames = durationMs * 24;
  const bytes = new Uint8Array(44 + frames * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, bytes.byteLength - 8, true); text(8, "WAVE"); text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 24_000, true); view.setUint32(28, 48_000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, frames * 2, true);
  for (let frame = 0; frame < frames; frame += 1) {
    const milliseconds = frame / 24;
    const amplitude = milliseconds >= 600 && milliseconds < 1_800 ? 8_000 : 220;
    view.setInt16(44 + frame * 2, Math.round(Math.sin(2 * Math.PI * 440 * frame / 24_000) * amplitude), true);
  }
  return bytes;
}

test("pinned FFmpeg executes the complete audio-mix use case, measures quality and ducking, then reuses the immutable pair", { skip: !enabled, timeout: 600_000 }, async () => {
  assert(ffmpegPath !== undefined && ffmpegPath.trim() !== "", "MEDIAPILOT_VIDEO_FFMPEG_PATH is required");
  assert(ffprobePath !== undefined && ffprobePath.trim() !== "", "MEDIAPILOT_VIDEO_FFPROBE_PATH is required");
  const root = await mkdtemp(join(tmpdir(), "mpf-mix-smoke-"));
  try {
    const fixtureRunner = dockerDirect
      ? new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-video-ffmpeg-" })
      : new NodeVideoProcessRunner();
    const fixtureAudioRunner: AudioProcessRunner = fixtureRunner;
    const limits = {
      timeoutMs: officialAudioMixPolicyV1.bounds.processTimeoutMs,
      maximumInputBytes: officialAudioMixPolicyV1.bounds.maximumInputBytes,
      maximumOutputBytes: officialAudioMixPolicyV1.bounds.maximumOutputBytes,
      maximumCapturedOutputBytes: officialAudioMixPolicyV1.bounds.maximumCapturedOutputBytes,
    };
    const processor = new FfmpegAudioQualityProcessor({ ffmpegPath, runner: fixtureAudioRunner, temporaryRoot: root });
    const rawNarration = narrationWithMeasuredActivity();
    const inputAnalysis = await processor.analyze({ bytes: rawNarration, policy: officialNarrationAudioQualityPolicyV1, limits });
    const normalized = await processor.normalize({ bytes: rawNarration, policy: officialNarrationAudioQualityPolicyV1, limits });
    assert.equal(normalized.normalizationMode, "TWO_PASS");
    assert(normalized.firstPass !== null && normalized.secondPass !== null);
    const outputAnalysis = await processor.analyze({ bytes: normalized.bytes, policy: officialNarrationAudioQualityPolicyV1, limits });
    const seed = await baseFixture(true, 1_000, {
      bytes: normalized.bytes,
      inputMeasurements: inputAnalysis.measurements,
      outputMeasurements: outputAnalysis.measurements,
      processorProof: outputAnalysis.processorProof,
      firstPass: normalized.firstPass,
      secondPass: normalized.secondPass,
    }, officialVideoFfmpegRuntimeProofV1);

    const videoManifestValue = JSON.parse(await readFile(resolve(evidenceRoot, "video-master.manifest.json"), "utf8")) as { readonly identityContent?: unknown };
    const videoMasterBytes = new Uint8Array(await readFile(resolve(evidenceRoot, "video-master.mp4")));
    const videoMasterIdentity = rehydrateVideoMasterIdentityV1(videoManifestValue.identityContent);
    const videoMasterManifest = rehydrateVideoMasterManifestV1(videoManifestValue, { identity: videoMasterIdentity, sha256: createHash("sha256").update(videoMasterBytes).digest("hex"), sizeBytes: videoMasterBytes.byteLength });
    assert.equal(videoMasterIdentity.freezeIdentity, seed.freeze.freezeIdentity);
    assert.equal(videoMasterIdentity.freezeContentHash, seed.freeze.freezeContentHash);
    assert.equal(videoMasterIdentity.validationReportContentHash, seed.validationReport.contentHash);
    assert.equal(videoMasterIdentity.runtimeReportHash, officialVideoFfmpegRuntimeProofV1.reportHash);
    assert.equal(videoMasterIdentity.segments.length, seed.freeze.frozenRenderPlan.scenes.length);
    assert.equal(videoMasterManifest.media.durationMs, seed.freeze.frozenRenderPlan.audioMaster.durationMs);
    assert.equal(videoMasterManifest.media.audioStreamCount, 0);
    const input = { ...seed, videoMaster: { manifest: videoMasterManifest } };

    const runRoots = await Promise.all([1, 2, 3].map(async (index) => await mkdtemp(join(root, `run-${index}-`))));
    const traces: StageTracingRunner[] = [];
    const adapters = runRoots.map((runRoot) => {
      const runtimeRunner = dockerDirect
        ? new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-video-ffmpeg-" })
        : new NodeVideoProcessRunner();
      const tracingRunner = new StageTracingRunner(runtimeRunner);
      traces.push(tracingRunner);
      const audioRunner: AudioProcessRunner = tracingRunner;
      return new FfmpegAudioMixer({ ffmpegPath, ffprobePath, runner: tracingRunner, audioProcessRunner: audioRunner, temporaryRoot: runRoot, globalLockPath: join(runRoot, "audio-mix.lock") });
    });
    let mixCalls = 0; let interruptOnce = true;
    const captured: { request?: Parameters<AudioMixer["mix"]>[0]; output?: Awaited<ReturnType<AudioMixer["mix"]>> } = {};
    const counting: AudioMixer = { async mix(request) { mixCalls += 1; captured.request = request; captured.output = await adapters[0]!.mix(request); if (interruptOnce) { interruptOnce = false; throw new Error("INJECTED_CRASH_AFTER_EXACT_AUDIO_MIX_BEFORE_PROMOTION"); } return captured.output; } };
    const store = new Store(); store.throwAfterWrite = true; const useCase = new MixNarrationAndMusic(counting, store);
    await assert.rejects(() => useCase.execute(input), (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_PROCESS_FAILED" && error.cause instanceof Error && error.cause.message === "INJECTED_CRASH_AFTER_EXACT_AUDIO_MIX_BEFORE_PROMOTION"); assert.equal(store.values.size, 0);
    const created = await useCase.execute(input);
    assert(captured.request !== undefined && captured.output !== undefined);
    const outputs = [captured.output];
    outputs.push(await adapters[1]!.mix(captured.request));
    outputs.push(await adapters[2]!.mix(captured.request));
    const manifests = [created.manifest, ...outputs.slice(1).map((output) => prepareAudioMixManifestV1(created.mixIdentity, output))];
    const snapshots = outputs.map((output, index) => ({
      mixPreSha256: sha256(traces[index]!.stages.get("mix.pre.wav")!),
      baselineSha256: sha256(traces[index]!.stages.get("music.baseline.wav")!),
      duckedSha256: sha256(traces[index]!.stages.get("music.ducked.wav")!),
      normalizedSha256: sha256(traces[index]!.stages.get("output.wav")!),
      finalSha256: sha256(output.bytes),
      firstPassSha256: sha256(canonical(output.quality.firstPass)),
      secondPassSha256: sha256(canonical(output.quality.secondPass)),
      manifestSha256: sha256(canonical(manifests[index])),
    }));
    process.stdout.write(`S9-004 pinned reproducibility snapshots: ${JSON.stringify(snapshots)}\n`);
    for (const [index, snapshot] of snapshots.entries()) {
      assert.deepEqual(snapshot, snapshots[0], `Pinned mix run ${index + 1} diverged by stage.`);
      assert.deepEqual(outputs[index]!.bytes, outputs[0]!.bytes, `Pinned mix run ${index + 1} diverged byte-for-byte.`);
      assert.deepEqual(manifests[index], manifests[0], `Pinned mix run ${index + 1} produced a divergent manifest.`);
    }
    const reused = await useCase.execute(input);

    assert.equal(created.outcome, "REUSED");
    assert.equal(reused.outcome, "REUSED");
    assert.equal(mixCalls, 2);
    assert.deepEqual(reused.bytes, created.bytes);
    assert.equal(created.manifest.media.durationMs, 3_000);
    assert.equal(created.manifest.media.sampleFrames, 72_000);
    assert.equal(created.manifest.media.encoding, "WAV_PCM_S16LE");
    assert.equal(created.manifest.media.sampleRateHertz, 24_000);
    assert.equal(created.manifest.media.channels, 1);
    assert.equal(created.manifest.media.quality.normalizationMode, "TWO_PASS");
    assert.equal(created.manifest.media.quality.outputMeasurements.clippedSampleCount, 0);
    assert.equal(created.manifest.media.quality.outputMeasurements.entirelySilent, false);
    assert.equal(created.manifest.media.ducking.mode, "MEASURED");
    assert.equal(created.manifest.media.ducking.verdict, "PASS");
    assert(created.manifest.media.ducking.attenuationDb! >= officialAudioMixPolicyV1.ducking.minimumAttenuationDb);
    assert(created.manifest.media.ducking.observedAttackMs! <= officialAudioMixPolicyV1.ducking.maximumObservedAttackMs);
    assert(created.manifest.media.ducking.observedReleaseMs! <= officialAudioMixPolicyV1.ducking.maximumObservedReleaseMs);
    assert(created.manifest.media.ducking.returnDeltaDb! <= officialAudioMixPolicyV1.ducking.returnToleranceDb);
    assert.equal(rehydrateAudioMixManifestV1(structuredClone(created.manifest), { identity: created.mixIdentity, bytes: created.bytes }).contentHash, created.manifest.contentHash);
    const before = { family: "AUDIO_MIX", identity: created.mixIdentity.identity, contentHash: created.manifest.contentHash, objectStorageKey: created.mediaObjectKey, checksum: created.manifest.outputSha256, idempotencyKey: created.mixIdentity.identity }; const after = { family: "AUDIO_MIX", identity: reused.mixIdentity.identity, contentHash: reused.manifest.contentHash, objectStorageKey: reused.mediaObjectKey, checksum: reused.manifest.outputSha256, idempotencyKey: reused.mixIdentity.identity };
    await recordS9009ScenarioFragment({ scenarioId: "S9-009-008", sourceId: "audio-mix-real-boundary", sourceHarness: "packages/video-ffmpeg/ffmpeg-audio-mixer.smoke.test.ts", requestAuthority: before, authorityBefore: before, authorityAfter: after, fault: { type: "PROCESS_CRASH_AND_UNKNOWN_ACK", observed: "CRASH_AFTER_EXACT_FFMPEG_BEFORE_PROMOTION_THEN_PUT_ACK_LOST_AFTER_COMMIT" }, result: { kind: "PROCESS", observed: "REAL_MIX_REEXECUTED_EXACT_PAIR_RECONCILED_AS_REUSED", classification: "RECONCILIATION_REQUIRED" }, reconciliationOperations: ["HEAD_MEDIA_EXACT", "HEAD_MANIFEST_EXACT", "GET_EXACT_PAIR"], counters: { putAttempts: store.putAttempts, committedWrites: store.committedWrites, reuseOrReconciliationCount: store.reuseCount + 2, overwriteCount: store.overwrites, durableCardinality: store.values.size / 2 }, states: { afterFault: "NO_DURABLE_AFTER_PROCESS_CRASH", afterReconciliation: "UNKNOWN_ACK_EXACT_PAIR_PROVED", afterRetry: "VERIFIED_PAIR_REUSED" }, observations: { processCalls: mixCalls, firstTerminalOutcome: created.outcome, retryOutcome: reused.outcome, objectCount: store.values.size, outputBytes: created.bytes.byteLength, manifestObjectKey: created.manifestObjectKey, audioMasterAuthority: { family: "AUDIO_MASTER", identity: input.narration.generation.generationKey, contentHash: input.narration.generation.manifestSha256, objectStorageKey: input.narration.artifact.objectKey, checksum: input.narration.artifact.sha256, idempotencyKey: input.narration.generation.generationKey, observedAuthorityCardinality: 1, committedWritesInScenario: 0 }, realFfmpegSnapshots: snapshots } });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
