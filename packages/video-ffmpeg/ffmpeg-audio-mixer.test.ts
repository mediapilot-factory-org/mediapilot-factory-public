import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { AudioMixError, type AudioMixer } from "@mediapilot/application";

import {
  FfmpegAudioMixer,
  buildAudioMixFfmpegArgumentsV1,
  measureAudioDuckingFromPcmS16leStemsV1,
  officialVideoFfmpegRuntimeProofV1,
  videoFfmpegRuntimeProofOutputs,
  type AudioProcessRunner,
  type VideoProcessRunner,
} from "./src/index.js";

function wav(durationMs = 4_000, amplitudeAtMs: (milliseconds: number) => number = () => 2_000, frames = durationMs * 24): Uint8Array {
  const bytes = new Uint8Array(44 + frames * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, bytes.byteLength - 8, true); text(8, "WAVE"); text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 24_000, true); view.setUint32(28, 48_000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, frames * 2, true);
  for (let frame = 0; frame < frames; frame += 1) view.setInt16(44 + frame * 2, Math.round(Math.sin(2 * Math.PI * 440 * frame / 24_000) * amplitudeAtMs(frame / 24)), true);
  return bytes;
}

const narrationActivity = (milliseconds: number) => milliseconds >= 600 && milliseconds < 1_800 ? 8_000 : 0;
const dynamicMusic = (milliseconds: number) => milliseconds < 600 ? 8_000 : milliseconds < 1_800 ? 2_000 : 6_000;

const loudnorm = JSON.stringify({
  input_i: "-23.00", input_tp: "-2.00", input_lra: "1.00", input_thresh: "-33.00",
  output_i: "-23.00", output_tp: "-2.00", output_lra: "1.00", output_thresh: "-33.00",
  normalization_type: "linear", target_offset: "0.00",
});

class QualityRunner implements AudioProcessRunner {
  public constructor(private readonly bytes: Uint8Array) {}
  public async run(input: Parameters<AudioProcessRunner["run"]>[0]) {
    if (input.arguments[0] === "-version") return { exitCode: 0, stdout: "ffmpeg version 8.1 pinned-fixture\n", stderr: "" };
    const output = input.arguments.at(-1);
    if (output?.endsWith("output.wav")) await writeFile(output, this.bytes);
    return { exitCode: 0, stdout: "", stderr: loudnorm };
  }
}

const evidenceRoot = resolve(import.meta.dirname, "../../docs/evidence/s9-001");
const proofFile: Record<string, string> = {
  "ffmpeg-version": "runtime-proof-ffmpeg-version.txt",
  "ffprobe-version": "runtime-proof-ffprobe-version.txt",
  "ffmpeg-encoders": "runtime-proof-ffmpeg-encoders.txt",
  "ffmpeg-filters": "runtime-proof-ffmpeg-filters.txt",
  "ffmpeg-formats": "runtime-proof-ffmpeg-formats.txt",
  "ffmpeg-protocols": "runtime-proof-ffmpeg-protocols.txt",
};

class RuntimeRunner implements VideoProcessRunner {
  public mixCalls = 0;
  public constructor(private readonly badProof: string | null = null, private readonly unavailable = false) {}
  public async run(input: Parameters<VideoProcessRunner["run"]>[0]) {
    if (this.unavailable) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    const expectedExecutable = input.executable.includes("ffprobe") ? "ffprobe" : "ffmpeg";
    const proof = videoFfmpegRuntimeProofOutputs.find((candidate) => candidate.executable === expectedExecutable && candidate.arguments.length === input.arguments.length && candidate.arguments.every((argument, index) => argument === input.arguments[index]));
    if (proof !== undefined) {
      const output = this.badProof === proof.name ? "divergent runtime\n" : await readFile(join(evidenceRoot, proofFile[proof.name]!), "utf8");
      return { exitCode: 0, stdout: output, stderr: "" };
    }
    this.mixCalls += 1;
    const target = input.arguments.at(-1)!;
    const narrationPath = input.arguments[input.arguments.indexOf("-i") + 1]!;
    await writeFile(target, await readFile(narrationPath));
    return { exitCode: 0, stdout: "", stderr: "" };
  }
}

function mixInput(bytes: Uint8Array, runtime = officialVideoFfmpegRuntimeProofV1): Parameters<AudioMixer["mix"]>[0] {
  return {
    identity: { targetDurationMs: 4_000, runtime } as Parameters<AudioMixer["mix"]>[0]["identity"],
    narration: { bytes } as Parameters<AudioMixer["mix"]>[0]["narration"],
    music: null,
  };
}

test("audio mix graph scopes both fades to the music stem and normalizes only after amix", () => {
  const workspace = resolve(process.platform === "win32" ? "C:/scratch/mix" : "/tmp/mpf-mix");
  const narration = join(workspace, "input", "narration.wav");
  const music = join(workspace, "input", "music.wav");
  const mix = join(workspace, "output", "mix.pre.wav");
  const baseline = join(workspace, "output", "music.baseline.wav");
  const ducked = join(workspace, "output", "music.ducked.wav");
  const args = buildAudioMixFfmpegArgumentsV1(workspace, narration, music, mix, baseline, ducked, 4_000);
  const graph = args[args.indexOf("-filter_complex") + 1]!;
  assert.deepEqual(args.slice(args.indexOf("-filter_complex_threads"), args.indexOf("-filter_complex_threads") + 2), ["-filter_complex_threads", "1"]);
  assert.match(graph, /asplit=2\[narration-mix\]\[narration-control-source\]/u);
  assert.match(graph, /\[narration-control-source\]apad=whole_dur=4\.500,atrim=duration=4\.500[^;]+\[narration-control\]/u);
  assert.match(graph, /afade=t=in[^;]+afade=t=out[^;]+asplit=2\[music-control-source\]\[baseline\]/u);
  assert.match(graph, /\[music-control-source\]apad=whole_dur=4\.500,atrim=duration=4\.500[^;]+\[music-control\]/u);
  assert.match(graph, /\[music-control\]\[narration-control\]sidechaincompress[^;]+atrim=duration=4\.000/u);
  assert.match(graph, /\[narration-mix\]\[ducked-mix\]amix/u);
  assert.doesNotMatch(graph, /amix[^;]*afade/u);
  assert.doesNotMatch(graph, /loudnorm/u);
  assert.throws(() => buildAudioMixFfmpegArgumentsV1(workspace, resolve(workspace, "..", "escape.wav"), null, mix, null, null, 4_000));
});

test("dynamic music level drop without ducking fails same-window attenuation proof", () => {
  const narration = wav(3_000, narrationActivity);
  const baseline = wav(3_000, dynamicMusic);
  const report = measureAudioDuckingFromPcmS16leStemsV1(narration, baseline, baseline, 3_000);
  const historicalBeforeVsDuring = report.beforeNarration!.duckedMusicRmsDbfs - report.duringNarration!.duckedMusicRmsDbfs;
  assert(historicalBeforeVsDuring >= 6, "The dynamic source must reproduce the historical false-positive metric.");
  assert(Math.abs(report.attenuationDb!) < 0.01);
  assert.equal(report.preNarrationDeltaDb, 0);
  assert.equal(report.returnDeltaDb, 0);
  assert.equal(report.verdict, "FAIL");
});

test("real ducking on dynamic music passes baseline-versus-ducked same-window proof", () => {
  const narration = wav(3_000, narrationActivity);
  const baseline = wav(3_000, dynamicMusic);
  const ducked = wav(3_000, (milliseconds) => milliseconds >= 600 && milliseconds < 1_800 ? dynamicMusic(milliseconds) / 4 : dynamicMusic(milliseconds));
  const report = measureAudioDuckingFromPcmS16leStemsV1(narration, baseline, ducked, 3_000);
  assert(report.attenuationDb! >= 11.9 && report.attenuationDb! <= 12.2);
  assert.equal(report.preNarrationDeltaDb, 0);
  assert.equal(report.returnDeltaDb, 0);
  assert.equal(report.observedAttackMs, 20);
  assert.equal(report.observedReleaseMs, 20);
  assert.equal(report.verdict, "PASS");
});

test("accepts canonical sub-millisecond narration quantization while rejecting a full-millisecond deficit", () => {
  const targetDurationMs = 3_000;
  const exactFrames = targetDurationMs * 24;
  const baseline = wav(targetDurationMs, dynamicMusic);
  const ducked = wav(targetDurationMs, (milliseconds) => milliseconds >= 600 && milliseconds < 1_800 ? dynamicMusic(milliseconds) / 4 : dynamicMusic(milliseconds));

  const canonicalNarration = wav(targetDurationMs, narrationActivity, exactFrames - 4);
  assert.equal(Math.ceil((exactFrames - 4) / 24), targetDurationMs);
  const report = measureAudioDuckingFromPcmS16leStemsV1(canonicalNarration, baseline, ducked, targetDurationMs);
  assert.equal(report.verdict, "PASS");

  const oneMillisecondShort = wav(targetDurationMs, narrationActivity, exactFrames - 24);
  assert.throws(
    () => measureAudioDuckingFromPcmS16leStemsV1(oneMillisecondShort, baseline, ducked, targetDurationMs),
    (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_OUTPUT_INVALID",
  );
});

test("accepts exact FFmpeg and ffprobe fingerprints once before a real processor-backed mix", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-audio-mixer-test-"));
  try {
    const bytes = wav();
    const runner = new RuntimeRunner();
    const mixer = new FfmpegAudioMixer({ ffmpegPath: "ffmpeg-pinned", ffprobePath: "ffprobe-pinned", temporaryRoot: root, globalLockPath: join(root, "lock"), runner, audioProcessRunner: new QualityRunner(bytes) });
    const first = await mixer.mix(mixInput(bytes));
    const second = await mixer.mix(mixInput(bytes));
    assert.equal(first.quality.outputMeasurements.integratedLoudnessLufs, -23);
    assert.equal(first.ducking.mode, "NOT_APPLICABLE");
    assert.equal(second.bytes.byteLength, bytes.byteLength);
    assert.equal(runner.mixCalls, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects false version, divergent capabilities, wrong report hash, and missing executable before mix", async () => {
  const bytes = wav();
  const variants = [
    { runner: new RuntimeRunner("ffmpeg-version"), runtime: officialVideoFfmpegRuntimeProofV1 },
    { runner: new RuntimeRunner(), runtime: { ...officialVideoFfmpegRuntimeProofV1, capabilities: [...officialVideoFfmpegRuntimeProofV1.capabilities, "filter:divergent"] } },
    { runner: new RuntimeRunner(), runtime: { ...officialVideoFfmpegRuntimeProofV1, reportHash: "0".repeat(64) } },
    { runner: new RuntimeRunner(null, true), runtime: officialVideoFfmpegRuntimeProofV1 },
  ];
  for (const [index, variant] of variants.entries()) {
    const root = await mkdtemp(join(tmpdir(), `mpf-audio-runtime-${index}-`));
    try {
      const mixer = new FfmpegAudioMixer({ ffmpegPath: "ffmpeg-pinned", ffprobePath: "ffprobe-pinned", temporaryRoot: root, globalLockPath: join(root, "lock"), runner: variant.runner, audioProcessRunner: new QualityRunner(bytes) });
      await assert.rejects(() => mixer.mix(mixInput(bytes, variant.runtime)), (error: unknown) => error instanceof AudioMixError && (error.code === "AUDIO_MIX_EVIDENCE_INVALID" || error.code === "AUDIO_MIX_PROCESS_UNAVAILABLE"));
      assert.equal(variant.runner.mixCalls, 0);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});
