import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";

import {
  AudioMixError,
  inspectPcmS16leWav,
  prepareAudioDuckingReportV1,
  type AudioDuckingReportV1,
  type AudioMixer,
  type AudioMixQualityEvidenceV1,
} from "@mediapilot/application";
import {
  FfmpegAudioQualityProcessor,
  NodeAudioProcessRunner,
  type AudioProcessRunner,
} from "@mediapilot/audio-ffmpeg";
import { officialAudioMixPolicyV1, officialNarrationAudioQualityPolicyV1 } from "@mediapilot/domain";

import { attestVideoFfmpegRuntimeV1 } from "./attest-video-ffmpeg-runtime.js";
import { NodeVideoProcessRunner, type VideoProcessExecution, type VideoProcessRunner } from "./ffmpeg-segment-renderer.js";
import { withHostRenderSlot } from "./host-render-lock.js";
import { officialVideoFfmpegRuntimeProofV1 } from "./video-ffmpeg-runtime.js";

export interface FfmpegAudioMixerOptions {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly temporaryRoot?: string;
  readonly globalLockPath?: string;
  readonly runner?: VideoProcessRunner;
  readonly audioProcessRunner?: AudioProcessRunner;
}

function fail(code: ConstructorParameters<typeof AudioMixError>[0], classification: ConstructorParameters<typeof AudioMixError>[1], message: string, cause?: unknown): never {
  throw new AudioMixError(code, classification, message, cause);
}

function same(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

async function directory(path: string): Promise<string> {
  const absolute = resolve(path);
  const entry = await lstat(absolute);
  const real = await realpath(absolute);
  if (!entry.isDirectory() || entry.isSymbolicLink() || !same(absolute, real)) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Audio mix scratch root must be a canonical directory without links.");
  return real;
}

function leaf(path: string, parent: string, name: string): string {
  if (!isAbsolute(path) || resolve(path) !== path || path !== join(parent, name)) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Audio mix paths must be controlled scratch leaves.");
  return path;
}

function seconds(milliseconds: number): string {
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 1) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Audio mix target duration is invalid.");
  return (milliseconds / 1_000).toFixed(3);
}

/** Fixed policy literals and controlled scratch leaves only; no shell interpolation. */
export function buildAudioMixFfmpegArgumentsV1(
  workspace: string,
  narrationPath: string,
  musicPath: string | null,
  mixPath: string,
  baselineStemPath: string | null,
  duckedStemPath: string | null,
  targetDurationMs: number,
): readonly string[] {
  const input = join(workspace, "input");
  const output = join(workspace, "output");
  const narration = leaf(narrationPath, input, "narration.wav");
  const mix = leaf(mixPath, output, "mix.pre.wav");
  const duration = seconds(targetDurationMs);
  const commonOutput = ["-t", duration, "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", "-fs", String(officialAudioMixPolicyV1.bounds.maximumOutputBytes)];
  if (musicPath === null) {
    if (baselineStemPath !== null || duckedStemPath !== null) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Narration-only mixing cannot expose music proof stems.");
    const filter = `[0:a]aformat=sample_fmts=s16:sample_rates=24000:channel_layouts=mono,atrim=duration=${duration},asetpts=PTS-STARTPTS[mix]`;
    return Object.freeze(["-nostdin", "-hide_banner", "-loglevel", "error", "-filter_complex_threads", "1", "-i", narration, "-filter_complex", filter, "-map", "[mix]", ...commonOutput, "-y", mix]);
  }
  const music = leaf(musicPath, input, "music.wav");
  const baseline = baselineStemPath === null ? fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Music mixing requires the baseline proof stem.") : leaf(baselineStemPath, output, "music.baseline.wav");
  const ducked = duckedStemPath === null ? fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Music mixing requires the ducked proof stem.") : leaf(duckedStemPath, output, "music.ducked.wav");
  const p = officialAudioMixPolicyV1;
  const fadeOutStart = Math.max(0, targetDurationMs - p.music.fadeOutMs) / 1_000;
  const compressorFlushDuration = seconds(targetDurationMs + p.ducking.maximumObservedReleaseMs);
  const filter = [
    `[0:a]aformat=sample_fmts=s16:sample_rates=24000:channel_layouts=mono,atrim=duration=${duration},asetpts=PTS-STARTPTS,asplit=2[narration-mix][narration-control-source]`,
    `[narration-control-source]apad=whole_dur=${compressorFlushDuration},atrim=duration=${compressorFlushDuration},asetpts=PTS-STARTPTS[narration-control]`,
    `[1:a]aformat=sample_fmts=s16:sample_rates=24000:channel_layouts=mono,volume=${p.music.gainDb}dB,afade=t=in:st=0:d=${(p.music.fadeInMs / 1_000).toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${(p.music.fadeOutMs / 1_000).toFixed(3)},atrim=duration=${duration},asetpts=PTS-STARTPTS,asplit=2[music-control-source][baseline]`,
    `[music-control-source]apad=whole_dur=${compressorFlushDuration},atrim=duration=${compressorFlushDuration},asetpts=PTS-STARTPTS[music-control]`,
    `[music-control][narration-control]sidechaincompress=threshold=${p.ducking.threshold}:ratio=${p.ducking.ratio}:attack=${p.ducking.attackMs}:release=${p.ducking.releaseMs},atrim=duration=${duration},asetpts=PTS-STARTPTS[ducked]`,
    "[ducked]asplit=2[ducked-mix][ducked-proof]",
    "[narration-mix][ducked-mix]amix=inputs=2:duration=first:normalize=0[mix]",
  ].join(";");
  return Object.freeze([
    "-nostdin", "-hide_banner", "-loglevel", "error", "-filter_complex_threads", "1", "-i", narration, "-stream_loop", "-1", "-i", music,
    "-filter_complex", filter,
    "-map", "[mix]", ...commonOutput, "-y", mix,
    "-map", "[baseline]", ...commonOutput, "-y", baseline,
    "-map", "[ducked-proof]", ...commonOutput, "-y", ducked,
  ]);
}

function wavData(bytes: Uint8Array): Int16Array {
  inspectPcmS16leWav({ bytes, expectedSampleRateHertz: 24_000, expectedChannels: 1 });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
    const size = view.getUint32(offset + 4, true);
    const dataOffset = offset + 8;
    if (id === "data") {
      const samples = new Int16Array(size / 2);
      for (let index = 0; index < samples.length; index += 1) samples[index] = view.getInt16(dataOffset + index * 2, true);
      return samples;
    }
    offset = dataOffset + size + (size % 2);
  }
  return fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Measured WAV has no PCM data chunk.");
}

function rmsDbfs(samples: Int16Array, startMs: number, endMs: number): number {
  const start = Math.max(0, Math.floor(startMs * 24));
  const end = Math.min(samples.length, Math.floor(endMs * 24));
  if (end <= start) return fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Ducking RMS window is empty.");
  let squares = 0;
  for (let index = start; index < end; index += 1) {
    const sample = samples[index]! / 32_768;
    squares += sample * sample;
  }
  const rms = Math.sqrt(squares / (end - start));
  return rms === 0 ? -120 : Math.max(-120, 20 * Math.log10(rms));
}

function measuredWindow(baseline: Int16Array, ducked: Int16Array, narration: Int16Array, startMs: number, endMs: number) {
  return Object.freeze({
    startMs,
    endMs,
    baselineMusicRmsDbfs: rmsDbfs(baseline, startMs, endMs),
    duckedMusicRmsDbfs: rmsDbfs(ducked, startMs, endMs),
    narrationRmsDbfs: rmsDbfs(narration, startMs, endMs),
  });
}

function activityWindows(narration: Int16Array, targetDurationMs: number): Readonly<{ readonly startMs: number; readonly endMs: number }> {
  const p = officialAudioMixPolicyV1.ducking;
  const windows = Math.floor(targetDurationMs / p.detectorWindowMs);
  const active = Array.from({ length: windows }, (_, index) => rmsDbfs(narration, index * p.detectorWindowMs, (index + 1) * p.detectorWindowMs) >= p.narrationActiveThresholdDbfs);
  const first = active.findIndex(Boolean);
  let last = active.length - 1;
  while (last >= 0 && !active[last]) last -= 1;
  if (first < 0 || last < first) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Narration contains no measurable ducking sidechain activity.");
  return Object.freeze({ startMs: first * p.detectorWindowMs, endMs: (last + 1) * p.detectorWindowMs });
}

function hasCanonical24KhzDuration(frames: number, targetDurationMs: number): boolean {
  return Number.isSafeInteger(frames) && frames > 0 && Math.ceil(frames / 24) === targetDurationMs;
}

export function measureAudioDuckingFromPcmS16leStemsV1(narrationBytes: Uint8Array, baselineBytes: Uint8Array, duckedBytes: Uint8Array, targetDurationMs: number): AudioDuckingReportV1 {
  const narration = wavData(narrationBytes);
  const baseline = wavData(baselineBytes);
  const ducked = wavData(duckedBytes);
  if (
    !hasCanonical24KhzDuration(narration.length, targetDurationMs) ||
    baseline.length !== ducked.length ||
    !hasCanonical24KhzDuration(baseline.length, targetDurationMs)
  ) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", `Ducking proof stems do not match the canonical 24 kHz target duration (narration=${narration.length}, baseline=${baseline.length}, ducked=${ducked.length}, targetDurationMs=${targetDurationMs}).`);
  const p = officialAudioMixPolicyV1.ducking;
  const activity = activityWindows(narration, targetDurationMs);
  const stable = p.stableWindowMs;
  const beforeStart = activity.startMs - stable;
  const duringStart = activity.startMs + p.maximumObservedAttackMs;
  const afterStart = activity.endMs + p.maximumObservedReleaseMs;
  if (beforeStart < officialAudioMixPolicyV1.music.fadeInMs || duringStart + stable > activity.endMs || afterStart + stable > targetDurationMs - officialAudioMixPolicyV1.music.fadeOutMs) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Narration does not expose bounded pre-roll, active, and release windows required by the ducking policy.");
  const before = measuredWindow(baseline, ducked, narration, beforeStart, activity.startMs);
  const during = measuredWindow(baseline, ducked, narration, duringStart, duringStart + stable);
  let observedAttackMs = p.maximumObservedAttackMs + p.detectorWindowMs;
  for (let at = activity.startMs; at < activity.startMs + p.maximumObservedAttackMs; at += p.detectorWindowMs) {
    const attenuation = rmsDbfs(baseline, at, at + p.detectorWindowMs) - rmsDbfs(ducked, at, at + p.detectorWindowMs);
    if (attenuation >= p.minimumAttenuationDb) { observedAttackMs = at + p.detectorWindowMs - activity.startMs; break; }
  }
  let observedReleaseMs = p.maximumObservedReleaseMs + p.detectorWindowMs;
  let returnAt = afterStart;
  for (let at = activity.endMs; at < activity.endMs + p.maximumObservedReleaseMs; at += p.detectorWindowMs) {
    const delta = Math.abs(rmsDbfs(baseline, at, at + p.detectorWindowMs) - rmsDbfs(ducked, at, at + p.detectorWindowMs));
    if (delta <= p.returnToleranceDb) { observedReleaseMs = at + p.detectorWindowMs - activity.endMs; returnAt = at + p.detectorWindowMs; break; }
  }
  const after = measuredWindow(baseline, ducked, narration, returnAt, returnAt + stable);
  return prepareAudioDuckingReportV1({
    mode: "MEASURED",
    beforeNarration: before,
    narrationRise: { startMs: activity.startMs, endMs: duringStart },
    duringNarration: during,
    narrationEndMs: activity.endMs,
    afterNarration: after,
    observedAttackMs,
    observedReleaseMs,
  }, targetDurationMs);
}

function narrationOnlyReport(targetDurationMs: number): AudioDuckingReportV1 {
  return prepareAudioDuckingReportV1({
    mode: "NOT_APPLICABLE",
    beforeNarration: null,
    narrationRise: null,
    duringNarration: null,
    narrationEndMs: null,
    afterNarration: null,
    observedAttackMs: null,
    observedReleaseMs: null,
  }, targetDurationMs);
}

function assertOfficialRuntime(input: Parameters<AudioMixer["mix"]>[0]): void {
  const actual = input.identity.runtime;
  const expected = officialVideoFfmpegRuntimeProofV1;
  if (actual.schemaVersion !== expected.schemaVersion || actual.runtimeVersion !== expected.runtimeVersion || actual.ffmpegVersion !== expected.ffmpegVersion || actual.ffprobeVersion !== expected.ffprobeVersion || actual.imageReference !== expected.imageReference || actual.imageDigest !== expected.imageDigest || actual.platform !== expected.platform || actual.architecture !== expected.architecture || actual.capabilitiesHash !== expected.capabilitiesHash || actual.reportHash !== expected.reportHash || actual.capabilities.length !== expected.capabilities.length || actual.capabilities.some((capability, index) => capability !== expected.capabilities[index])) fail("AUDIO_MIX_EVIDENCE_INVALID", "PERMANENT", "Audio mix identity does not name the complete published FFmpeg runtime proof.");
}

export class FfmpegAudioMixer implements AudioMixer {
  private readonly runner: VideoProcessRunner;
  private readonly temporaryRoot: string;
  private readonly lockPath: string;
  private readonly qualityProcessor: FfmpegAudioQualityProcessor;
  private proofPromise: Promise<void> | null = null;

  public constructor(private readonly options: FfmpegAudioMixerOptions) {
    if (options.ffmpegPath.trim() === "" || options.ffprobePath.trim() === "") fail("AUDIO_MIX_PROCESS_UNAVAILABLE", "PERMANENT", "FFmpeg and ffprobe paths are required.");
    this.runner = options.runner ?? new NodeVideoProcessRunner();
    this.temporaryRoot = options.temporaryRoot ?? tmpdir();
    this.lockPath = options.globalLockPath ?? join(tmpdir(), "mediapilot-video-render-global.lock");
    if (!isAbsolute(this.lockPath) || resolve(this.lockPath) !== this.lockPath) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Global render lock must be canonical and absolute.");
    this.qualityProcessor = new FfmpegAudioQualityProcessor({ ffmpegPath: options.ffmpegPath, runner: options.audioProcessRunner ?? new NodeAudioProcessRunner(), temporaryRoot: this.temporaryRoot });
  }

  public async mix(input: Parameters<AudioMixer["mix"]>[0]) {
    assertOfficialRuntime(input);
    return await withHostRenderSlot(this.lockPath, input.signal, async () => await this.mixWithSlot(input));
  }

  private async mixWithSlot(input: Parameters<AudioMixer["mix"]>[0]) {
    const root = await directory(this.temporaryRoot);
    const workspace = await mkdtemp(join(root, "mpf-mix-"));
    try {
      const resolved = await directory(workspace);
      if (!resolved.startsWith(`${root}${sep}`)) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Audio mix scratch escaped its controlled root.");
      const inputDirectory = join(resolved, "input");
      const outputDirectory = join(resolved, "output");
      await mkdir(inputDirectory, { mode: 0o700 });
      await mkdir(outputDirectory, { mode: 0o700 });
      await this.proof(resolved, input.signal);
      const narration = join(inputDirectory, "narration.wav");
      await writeFile(narration, input.narration.bytes, { flag: "wx", mode: 0o400 });
      await chmod(narration, 0o400);
      let music: string | null = null;
      if (input.music !== null) {
        music = join(inputDirectory, "music.wav");
        await writeFile(music, input.music.bytes, { flag: "wx", mode: 0o400 });
        await chmod(music, 0o400);
      }
      const preMixPath = join(outputDirectory, "mix.pre.wav");
      const baselinePath = music === null ? null : join(outputDirectory, "music.baseline.wav");
      const duckedPath = music === null ? null : join(outputDirectory, "music.ducked.wav");
      await this.execute(this.options.ffmpegPath, buildAudioMixFfmpegArgumentsV1(resolved, narration, music, preMixPath, baselinePath, duckedPath, input.identity.targetDurationMs), resolved, input.signal);
      const preMixBytes = await this.readBounded(preMixPath);
      const limits = {
        timeoutMs: officialAudioMixPolicyV1.bounds.processTimeoutMs,
        maximumInputBytes: officialAudioMixPolicyV1.bounds.maximumInputBytes,
        maximumOutputBytes: officialAudioMixPolicyV1.bounds.maximumOutputBytes,
        maximumCapturedOutputBytes: officialAudioMixPolicyV1.bounds.maximumCapturedOutputBytes,
      };
      const inputAnalysis = await this.qualityProcessor.analyze({ bytes: preMixBytes, policy: officialNarrationAudioQualityPolicyV1, limits });
      const normalized = await this.qualityProcessor.normalize({ bytes: preMixBytes, policy: officialNarrationAudioQualityPolicyV1, limits });
      if (normalized.normalizationMode !== "TWO_PASS" || normalized.firstPass === null || normalized.secondPass === null) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Final audio mix requires measured two-pass loudness normalization.");
      const outputAnalysis = await this.qualityProcessor.analyze({ bytes: normalized.bytes, policy: officialNarrationAudioQualityPolicyV1, limits });
      const quality: AudioMixQualityEvidenceV1 = Object.freeze({
        inputMeasurements: inputAnalysis.measurements,
        outputMeasurements: outputAnalysis.measurements,
        processorProof: outputAnalysis.processorProof,
        normalizationMode: "TWO_PASS",
        firstPass: normalized.firstPass,
        secondPass: normalized.secondPass,
      });
      const ducking = music === null
        ? narrationOnlyReport(input.identity.targetDurationMs)
        : measureAudioDuckingFromPcmS16leStemsV1(input.narration.bytes, await this.readBounded(baselinePath!), await this.readBounded(duckedPath!), input.identity.targetDurationMs);
      return Object.freeze({ bytes: Uint8Array.from(normalized.bytes), quality, ducking });
    } catch (error) {
      if (error instanceof AudioMixError) throw error;
      const code = error instanceof Error && "code" in error ? (error as { code?: unknown }).code : undefined;
      if (code === "SEGMENT_RENDER_PROCESS_TIMEOUT" || code === "AUDIO_QUALITY_PROCESS_TIMEOUT") return fail("AUDIO_MIX_PROCESS_TIMEOUT", "TRANSIENT", "FFmpeg audio mix timed out.", error);
      if (code === "SEGMENT_RENDER_PROCESS_CANCELLED") return fail("AUDIO_MIX_PROCESS_CANCELLED", "TRANSIENT", "FFmpeg audio mix was cancelled.", error);
      if (code === "ENOENT" || code === "AUDIO_QUALITY_PROCESS_UNAVAILABLE") return fail("AUDIO_MIX_PROCESS_UNAVAILABLE", "PERMANENT", "FFmpeg or ffprobe executable is unavailable.", error);
      return fail("AUDIO_MIX_PROCESS_FAILED", "TRANSIENT", "FFmpeg audio mix failed before promotion.", error);
    } finally {
      await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  private async readBounded(path: string): Promise<Uint8Array> {
    const outputStat = await stat(path);
    if (!outputStat.isFile() || outputStat.size < 44 || outputStat.size > officialAudioMixPolicyV1.bounds.maximumOutputBytes) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "FFmpeg mix output is absent or outside the published bound.");
    const bytes = new Uint8Array(await readFile(path));
    if (bytes.byteLength !== outputStat.size) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "FFmpeg mix output changed while being read.");
    inspectPcmS16leWav({ bytes, expectedSampleRateHertz: 24_000, expectedChannels: 1 });
    return bytes;
  }

  private async execute(executable: string, args: readonly string[], cwd: string, signal?: AbortSignal): Promise<VideoProcessExecution> {
    let result: VideoProcessExecution;
    try {
      result = await this.runner.run({ executable, arguments: args, cwd, timeoutMs: officialAudioMixPolicyV1.bounds.processTimeoutMs, maximumCapturedOutputBytes: officialAudioMixPolicyV1.bounds.maximumCapturedOutputBytes, ...(signal === undefined ? {} : { signal }) });
    } catch (error) {
      if (error instanceof AudioMixError) throw error;
      const unavailable = error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";
      return fail(unavailable ? "AUDIO_MIX_PROCESS_UNAVAILABLE" : "AUDIO_MIX_PROCESS_FAILED", unavailable ? "PERMANENT" : "TRANSIENT", unavailable ? "Audio process executable is unavailable." : "Audio process could not be executed safely.", error);
    }
    if (result.exitCode !== 0) fail("AUDIO_MIX_PROCESS_FAILED", "PERMANENT", "Pinned FFmpeg audio process exited unsuccessfully.");
    return result;
  }

  private async proof(cwd: string, signal?: AbortSignal): Promise<void> {
    this.proofPromise ??= (async () => {
      try {
        await attestVideoFfmpegRuntimeV1({
          ffmpegPath: this.options.ffmpegPath,
          ffprobePath: this.options.ffprobePath,
          cwd,
          timeoutMs: officialAudioMixPolicyV1.bounds.processTimeoutMs,
          maximumCapturedOutputBytes: officialAudioMixPolicyV1.bounds.maximumCapturedOutputBytes,
          ...(signal === undefined ? {} : { signal }),
          execute: async ({ executable, arguments: args, cwd: proofCwd, signal: proofSignal }) => await this.execute(executable, args, proofCwd, proofSignal),
        });
      } catch (error) {
        return fail("AUDIO_MIX_PROCESS_UNAVAILABLE", "PERMANENT", "Executed FFmpeg and ffprobe binaries diverge from the complete published runtime fingerprints.", error);
      }
    })();
    const proof = this.proofPromise;
    try { await proof; }
    catch (error) { if (this.proofPromise === proof) this.proofPromise = null; throw error; }
  }
}
