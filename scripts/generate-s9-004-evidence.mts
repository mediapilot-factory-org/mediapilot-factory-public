import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ConcatenateVideoMaster,
  createSegmentRenderRequestV1,
  MixNarrationAndMusic,
  RenderSegment,
  type AudioMixer,
} from "../packages/application/src/index.js";
import { FfmpegAudioQualityProcessor } from "../packages/audio-ffmpeg/src/index.js";
import {
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
} from "../packages/domain/src/index.js";
import {
  baseFixture,
  Store,
} from "../packages/application/tests/audio-mixing-test-fixtures.js";
import { S9003MemoryStore } from "../packages/video-ffmpeg/s9-003-fixture.js";
import {
  FfmpegAudioMixer,
  FfmpegSegmentRenderer,
  FfmpegVideoConcatenator,
  NodeVideoProcessRunner,
  officialVideoFfmpegRuntimeProofV1,
  officialVideoFfmpegRuntimeReportV1,
  PinnedVideoFfmpegDockerRunner,
  type AudioProcessRunner,
  type VideoProcessRunner,
} from "../packages/video-ffmpeg/src/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const officialEvidence = resolve(root, "docs/evidence/s9-004");
const reproducibilityRoot = resolve(root, ".tmp-s9-004-evidence-runs");
const evidence = process.env.MEDIAPILOT_S9_004_EVIDENCE_DIRECTORY === undefined
  ? officialEvidence
  : resolve(process.env.MEDIAPILOT_S9_004_EVIDENCE_DIRECTORY);
if (evidence !== officialEvidence && !evidence.startsWith(`${reproducibilityRoot}${sep}`)) throw new Error(`Unsafe evidence target: ${evidence}`);

const dockerDirect = process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT === "1";
const ffmpegPath = dockerDirect ? "ffmpeg" : process.env.MEDIAPILOT_VIDEO_FFMPEG_PATH;
const ffprobePath = dockerDirect ? "ffprobe" : process.env.MEDIAPILOT_VIDEO_FFPROBE_PATH;
if (ffmpegPath === undefined || ffmpegPath.trim() === "" || ffprobePath === undefined || ffprobePath.trim() === "") throw new Error("Pinned FFmpeg and ffprobe paths are required; host fallbacks are forbidden.");

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const jsonBytes = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
const json = async (name: string, value: unknown) => await writeFile(resolve(evidence, name), jsonBytes(value));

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

await rm(evidence, { recursive: true, force: true });
await mkdir(evidence, { recursive: true });
const temporaryRoot = evidence === officialEvidence
  ? resolve(root, ".tmp-s9-004-evidence")
  : resolve(reproducibilityRoot, `${basename(evidence)}-scratch`);
await rm(temporaryRoot, { recursive: true, force: true });
await mkdir(temporaryRoot, { recursive: true });

try {
  const runner = dockerDirect ? new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-s9-001-evidence-" }) : new NodeVideoProcessRunner();
  const audioRunner: AudioProcessRunner = runner;
  const limits = {
    timeoutMs: officialAudioMixPolicyV1.bounds.processTimeoutMs,
    maximumInputBytes: officialAudioMixPolicyV1.bounds.maximumInputBytes,
    maximumOutputBytes: officialAudioMixPolicyV1.bounds.maximumOutputBytes,
    maximumCapturedOutputBytes: officialAudioMixPolicyV1.bounds.maximumCapturedOutputBytes,
  };
  const processor = new FfmpegAudioQualityProcessor({ ffmpegPath, runner: audioRunner, temporaryRoot });
  const rawNarration = narrationWithMeasuredActivity();
  const narrationInput = await processor.analyze({ bytes: rawNarration, policy: officialNarrationAudioQualityPolicyV1, limits });
  const normalizedNarration = await processor.normalize({ bytes: rawNarration, policy: officialNarrationAudioQualityPolicyV1, limits });
  if (normalizedNarration.normalizationMode !== "TWO_PASS" || normalizedNarration.firstPass === null || normalizedNarration.secondPass === null) throw new Error("Evidence narration did not produce two-pass evidence.");
  const narrationOutput = await processor.analyze({ bytes: normalizedNarration.bytes, policy: officialNarrationAudioQualityPolicyV1, limits });
  const seed = await baseFixture(true, 1_000, {
    bytes: normalizedNarration.bytes,
    inputMeasurements: narrationInput.measurements,
    outputMeasurements: narrationOutput.measurements,
    processorProof: narrationOutput.processorProof,
    firstPass: normalizedNarration.firstPass,
    secondPass: normalizedNarration.secondPass,
  }, officialVideoFfmpegRuntimeProofV1);

  const rendered = await new RenderSegment(new FfmpegSegmentRenderer({ ffmpegPath, ffprobePath, runner, temporaryRoot, globalLockPath: join(temporaryRoot, "segment.lock") })).execute({ freeze: seed.freeze, validationReport: seed.validationReport, sceneId: seed.freeze.frozenRenderPlan.scenes[0]!.sceneId, runtime: officialVideoFfmpegRuntimeProofV1 });
  const segmentRequest = createSegmentRenderRequestV1({ freeze: seed.freeze, validationReport: seed.validationReport, sceneId: seed.freeze.frozenRenderPlan.scenes[0]!.sceneId, runtime: officialVideoFfmpegRuntimeProofV1 }).request;
  const videoMaster = await new ConcatenateVideoMaster(new FfmpegVideoConcatenator({ ffmpegPath, ffprobePath, runner, temporaryRoot, globalLockPath: join(temporaryRoot, "concat.lock") }), new S9003MemoryStore()).execute({ freeze: seed.freeze, validationReport: seed.validationReport, segments: [{ request: segmentRequest, result: rendered.result, bytes: rendered.bytes }], runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash });
  const common = { ...seed, videoMaster: { manifest: videoMaster.manifest, bytes: videoMaster.bytes } };

  async function executeMode(name: "narration-only" | "narration-plus-music", input: typeof common) {
    const tracingRunner = new StageTracingRunner(runner);
    const tracingAudioRunner: AudioProcessRunner = tracingRunner;
    const adapter = new FfmpegAudioMixer({ ffmpegPath, ffprobePath, runner: tracingRunner, audioProcessRunner: tracingAudioRunner, temporaryRoot, globalLockPath: join(temporaryRoot, `${name}.lock`) });
    let calls = 0;
    const counting: AudioMixer = { async mix(request) { calls += 1; return await adapter.mix(request); } };
    const storage = new Store();
    const useCase = new MixNarrationAndMusic(counting, storage);
    const created = await useCase.execute(input);
    const reused = await useCase.execute(input);
    if (created.outcome !== "CREATED" || reused.outcome !== "REUSED" || calls !== 1) throw new Error(`${name} promotion/retry evidence diverged.`);
    await json(`${name}.identity.json`, created.mixIdentity);
    await json(`${name}.manifest.json`, created.manifest);
    await json(`${name}.quality.json`, created.manifest.media.quality);
    await json(`${name}.ducking.json`, created.manifest.media.ducking);
    await writeFile(resolve(evidence, `${name}.wav`), created.bytes);
    return { created, reused, calls, storedObjectCount: storage.values.size, stages: tracingRunner.stages };
  }

  const narrationOnly = await executeMode("narration-only", { ...common, music: null });
  const withMusic = await executeMode("narration-plus-music", common);
  process.stdout.write(`S9-004 evidence mix stages: ${JSON.stringify({
    mixPreSha256: sha(withMusic.stages.get("mix.pre.wav")!),
    baselineSha256: sha(withMusic.stages.get("music.baseline.wav")!),
    duckedSha256: sha(withMusic.stages.get("music.ducked.wav")!),
    normalizedSha256: sha(withMusic.stages.get("output.wav")!),
    finalSha256: sha(withMusic.created.bytes),
  })}\n`);

  await json("render-plan.freeze.json", seed.freeze);
  await json("render-plan.validation-report.json", seed.validationReport);
  await json("segment.request.json", segmentRequest);
  await json("segment.manifest.json", rendered.result.manifest);
  await writeFile(resolve(evidence, "segment.mp4"), rendered.bytes);
  await json("video-master.manifest.json", videoMaster.manifest);
  await writeFile(resolve(evidence, "video-master.mp4"), videoMaster.bytes);
  await json("audio-master.generation.json", seed.narration.generation);
  await json("audio-master.manifest.json", seed.narration.manifest);
  await json("audio-master.quality-assessment.json", seed.narration.assessment);
  await json("audio-master.quality-manifest.json", seed.narration.assessment.manifest);
  await writeFile(resolve(evidence, "audio-master.wav"), seed.narration.bytes);
  await json("music.asset-version.json", seed.music!.assetVersion);
  await json("music.rights-decision.json", seed.music!.rightsDecision);
  await writeFile(resolve(evidence, "music.wav"), seed.music!.bytes);
  await json("audio-mix-policy.json", officialAudioMixPolicyV1);
  await json("audio-quality-policy.json", officialNarrationAudioQualityPolicyV1);
  await json("video-runtime-proof.json", officialVideoFfmpegRuntimeProofV1);
  await json("video-runtime-report.json", officialVideoFfmpegRuntimeReportV1);
  for (const name of ["runtime-proof-ffmpeg-version.txt", "runtime-proof-ffprobe-version.txt", "runtime-proof-ffmpeg-encoders.txt", "runtime-proof-ffmpeg-filters.txt", "runtime-proof-ffmpeg-formats.txt", "runtime-proof-ffmpeg-protocols.txt"] as const) await writeFile(resolve(evidence, name), await readFile(resolve(root, "docs/evidence/s9-001", name)));
  await json("promotion-retry.json", {
    schemaVersion: "s9-004-promotion-retry.v1",
    narrationOnly: { firstOutcome: narrationOnly.created.outcome, retryOutcome: narrationOnly.reused.outcome, mixerCalls: narrationOnly.calls, storedObjectCount: narrationOnly.storedObjectCount, mediaObjectKey: narrationOnly.created.mediaObjectKey, manifestObjectKey: narrationOnly.created.manifestObjectKey },
    narrationPlusMusic: { firstOutcome: withMusic.created.outcome, retryOutcome: withMusic.reused.outcome, mixerCalls: withMusic.calls, storedObjectCount: withMusic.storedObjectCount, mediaObjectKey: withMusic.created.mediaObjectKey, manifestObjectKey: withMusic.created.manifestObjectKey },
  });
  await writeFile(resolve(evidence, "README.md"), "# S9-004 deterministic evidence\n\nThis corpus is generated only through the published application use cases and the digest-pinned FFmpeg 8.1.2 runtime. It traverses a PASS RenderPlan freeze, real segment rendering, real Video Master concatenation, measured/two-pass Audio Master preparation, the exact licensed synthetic music AssetVersion and RightsDecision, both audio-mix modes, immutable promotion, verified reread, and deterministic retry. The synthetic music and narration waveforms are test fixtures only.\n", "utf8");

  const files = (await readdir(evidence)).filter((file) => file !== "SHA256SUMS").sort();
  const sums = await Promise.all(files.map(async (file) => `${sha(new Uint8Array(await readFile(resolve(evidence, file))))}  ${file}`));
  await writeFile(resolve(evidence, "SHA256SUMS"), `${sums.join("\n")}\n`, "utf8");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
