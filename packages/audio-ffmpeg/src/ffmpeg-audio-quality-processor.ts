import { spawn } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AudioProcessingError,
  inspectPcmS16leWav,
  type AnalyzeAudioQualityInput,
  type AnalyzeAudioQualityResult,
  type AudioLoudnessPassEvidence,
  type AudioProcessingLimits,
  type AudioProcessorProof,
  type AudioQualityProcessor,
  type NormalizeAudioQualityInput,
  type NormalizeAudioQualityResult,
  type PcmWavMetadata,
} from "@mediapilot/application";
import type {
  AudioQualityMeasurements,
  AudioQualityPolicyV1,
  AudioQualitySilenceInterval,
} from "@mediapilot/domain";

export const ffmpegAudioCommandPolicyVersion =
  "ffmpeg-audio-quality-command-v1";

export interface AudioProcessExecution {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface AudioProcessRunner {
  run(input: Readonly<{
    executable: string;
    arguments: readonly string[];
    cwd: string;
    timeoutMs: number;
    maximumCapturedOutputBytes: number;
  }>): Promise<AudioProcessExecution>;
}

export interface FfmpegAudioQualityProcessorOptions {
  readonly ffmpegPath: string;
  readonly runner?: AudioProcessRunner;
  readonly temporaryRoot?: string;
}

export interface LoudnormJsonEvidence {
  readonly inputIntegratedLoudnessLufs: number;
  readonly inputTruePeakDbtp: number;
  readonly inputLoudnessRangeLu: number;
  readonly inputThresholdLufs: number;
  readonly outputIntegratedLoudnessLufs: number;
  readonly outputTruePeakDbtp: number;
  readonly outputLoudnessRangeLu: number;
  readonly outputThresholdLufs: number;
  readonly targetOffsetLu: number;
  readonly normalizationType: "linear" | "dynamic";
}

const loudnormKeys = Object.freeze([
  "input_i",
  "input_tp",
  "input_lra",
  "input_thresh",
  "output_i",
  "output_tp",
  "output_lra",
  "output_thresh",
  "normalization_type",
  "target_offset",
] as const);

function processingFailure(
  code: AudioProcessingError["code"],
  classification:
    AudioProcessingError["classification"],
  message: string,
): never {
  throw new AudioProcessingError(
    code,
    classification,
    message,
  );
}

function finiteMetric(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
): number {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u.test(value)
  ) {
    return processingFailure(
      "AUDIO_QUALITY_METRICS_INVALID",
      "PERMANENT",
      `Audio metric ${field} is not a finite decimal.`,
    );
  }
  const number = Number(value);
  if (
    !Number.isFinite(number) ||
    number < minimum ||
    number > maximum
  ) {
    return processingFailure(
      "AUDIO_QUALITY_METRICS_INVALID",
      "PERMANENT",
      `Audio metric ${field} is outside its valid range.`,
    );
  }
  return number;
}

export function parseLoudnormEvidence(
  stderr: string,
): LoudnormJsonEvidence {
  if (
    typeof stderr !== "string" ||
    stderr.length === 0 ||
    stderr.length > 1_048_576
  ) {
    return processingFailure(
      "AUDIO_QUALITY_METRICS_INVALID",
      "PERMANENT",
      "Loudness output is absent or unbounded.",
    );
  }
  const candidates = stderr.match(/\{[^{}]*\}/gu) ?? [];
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index];
    if (candidate === undefined) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      Object.getPrototypeOf(parsed) !== Object.prototype
    ) {
      continue;
    }
    const record = parsed as Record<string, unknown>;
    if (
      Object.keys(record).length !== loudnormKeys.length ||
      !loudnormKeys.every((key) =>
        Object.hasOwn(record, key),
      ) ||
      !(
        record.normalization_type === "linear" ||
        record.normalization_type === "dynamic"
      )
    ) {
      continue;
    }
    return Object.freeze({
      inputIntegratedLoudnessLufs: finiteMetric(
        record.input_i,
        "input_i",
        -120,
        12,
      ),
      inputTruePeakDbtp: finiteMetric(
        record.input_tp,
        "input_tp",
        -120,
        12,
      ),
      inputLoudnessRangeLu: finiteMetric(
        record.input_lra,
        "input_lra",
        0,
        100,
      ),
      inputThresholdLufs: finiteMetric(
        record.input_thresh,
        "input_thresh",
        -120,
        12,
      ),
      outputIntegratedLoudnessLufs: finiteMetric(
        record.output_i,
        "output_i",
        -120,
        12,
      ),
      outputTruePeakDbtp: finiteMetric(
        record.output_tp,
        "output_tp",
        -120,
        12,
      ),
      outputLoudnessRangeLu: finiteMetric(
        record.output_lra,
        "output_lra",
        0,
        100,
      ),
      outputThresholdLufs: finiteMetric(
        record.output_thresh,
        "output_thresh",
        -120,
        12,
      ),
      targetOffsetLu: finiteMetric(
        record.target_offset,
        "target_offset",
        -100,
        100,
      ),
      normalizationType: record.normalization_type,
    });
  }
  return processingFailure(
    "AUDIO_QUALITY_METRICS_INVALID",
    "PERMANENT",
    "Loudness output does not contain one strict evidence object.",
  );
}

function loudnormBase(policy: AudioQualityPolicyV1): string {
  return [
    `I=${policy.loudness.integratedTargetLufs.toFixed(1)}`,
    `LRA=${policy.loudness.loudnessRangeTargetLu.toFixed(1)}`,
    `TP=${policy.loudness.maximumTruePeakDbtp.toFixed(1)}`,
  ].join(":");
}

export function buildLoudnessAnalysisArguments(
  inputPath: string,
  policy: AudioQualityPolicyV1,
): readonly string[] {
  return Object.freeze([
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "info",
    "-i",
    inputPath,
    "-map",
    "0:a:0",
    "-af",
    `loudnorm=${loudnormBase(policy)}:print_format=json`,
    "-f",
    "null",
    "-",
  ]);
}

export function buildLoudnessNormalizationArguments(
  inputPath: string,
  outputPath: string,
  policy: AudioQualityPolicyV1,
  measured: LoudnormJsonEvidence,
  maximumOutputBytes: number,
): readonly string[] {
  if (
    !Number.isSafeInteger(maximumOutputBytes) ||
    maximumOutputBytes < 1
  ) {
    return processingFailure(
      "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
      "PERMANENT",
      "Audio process output bound is invalid.",
    );
  }
  const filter = [
    loudnormBase(policy),
    `measured_I=${measured.inputIntegratedLoudnessLufs}`,
    `measured_LRA=${measured.inputLoudnessRangeLu}`,
    `measured_TP=${measured.inputTruePeakDbtp}`,
    `measured_thresh=${measured.inputThresholdLufs}`,
    `offset=${measured.targetOffsetLu}`,
    "linear=true",
    "print_format=json",
  ].join(":");
  return Object.freeze([
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "info",
    "-i",
    inputPath,
    "-map",
    "0:a:0",
    "-af",
    `loudnorm=${filter}`,
    "-ar",
    String(policy.expectedFormat.sampleRateHertz),
    "-ac",
    String(policy.expectedFormat.channels),
    "-c:a",
    "pcm_s16le",
    "-map_metadata",
    "-1",
    "-fflags",
    "+bitexact",
    "-flags:a",
    "+bitexact",
    "-fs",
    String(maximumOutputBytes),
    "-y",
    outputPath,
  ]);
}

function terminateProcessTree(
  child: ReturnType<typeof spawn>,
): void {
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
  const pid = child.pid;
  if (pid === undefined) {
    child.kill("SIGKILL");
    return;
  }
  if (process.platform === "win32") {
    const killer = spawn(
      "taskkill",
      ["/pid", String(pid), "/T", "/F"],
      {
        shell: false,
        windowsHide: true,
        stdio: "ignore",
      },
    );
    killer.once("error", () => {
      child.kill("SIGKILL");
    });
    killer.once("close", (exitCode) => {
      if (exitCode !== 0) {
        child.kill("SIGKILL");
      }
    });
    killer.unref();
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

export class NodeAudioProcessRunner implements AudioProcessRunner {
  public async run(
    input: Parameters<AudioProcessRunner["run"]>[0],
  ): Promise<AudioProcessExecution> {
    return await new Promise((resolve, reject) => {
      const child = spawn(
        input.executable,
        [...input.arguments],
        {
          cwd: input.cwd,
          shell: false,
          detached: process.platform !== "win32",
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout: Buffer<ArrayBufferLike> =
        Buffer.alloc(0);
      let stderr: Buffer<ArrayBufferLike> =
        Buffer.alloc(0);
      let timedOut = false;
      let overflowed = false;
      let spawnFailed = false;
      let settled = false;
      let terminationRequested = false;
      const terminate = (): void => {
        if (terminationRequested) return;
        terminationRequested = true;
        terminateProcessTree(child);
      };
      const capture = (
        current: Buffer<ArrayBufferLike>,
        chunk: Buffer<ArrayBufferLike>,
      ): Buffer<ArrayBufferLike> => {
        const next = Buffer.concat([current, chunk]);
        if (
          next.byteLength >
          input.maximumCapturedOutputBytes
        ) {
          overflowed = true;
          terminate();
          if (!settled) {
            settled = true;
            reject(
              new AudioProcessingError(
                "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
                "PERMANENT",
                "Audio process output exceeded its bound.",
              ),
            );
          }
          return current;
        }
        return next;
      };
      child.stdout.on("data", (chunk: Buffer) => {
        stdout = capture(stdout, chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = capture(stderr, chunk);
      });
      child.once("error", (error) => {
        spawnFailed = true;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      const timer = setTimeout(() => {
        timedOut = true;
        terminate();
        if (!settled) {
          settled = true;
          reject(
            new AudioProcessingError(
              "AUDIO_QUALITY_PROCESS_TIMEOUT",
              "TRANSIENT",
              "Audio process exceeded its bounded timeout.",
            ),
          );
        }
      }, input.timeoutMs);
      timer.unref();
      child.once("close", (exitCode) => {
        clearTimeout(timer);
        if (spawnFailed || settled) return;
        if (timedOut) {
          settled = true;
          reject(
            new AudioProcessingError(
              "AUDIO_QUALITY_PROCESS_TIMEOUT",
              "TRANSIENT",
              "Audio process exceeded its bounded timeout.",
            ),
          );
          return;
        }
        if (overflowed) {
          settled = true;
          reject(
            new AudioProcessingError(
              "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
              "PERMANENT",
              "Audio process output exceeded its bound.",
            ),
          );
          return;
        }
        settled = true;
        resolve({
          exitCode: exitCode ?? -1,
          stdout: stdout.toString("utf8"),
          stderr: stderr.toString("utf8"),
        });
      });
    });
  }
}

function validateLimits(
  bytes: Uint8Array,
  limits: AudioProcessingLimits,
): void {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength < 1 ||
    !Number.isSafeInteger(limits.timeoutMs) ||
    limits.timeoutMs < 1 ||
    !Number.isSafeInteger(limits.maximumInputBytes) ||
    bytes.byteLength > limits.maximumInputBytes ||
    !Number.isSafeInteger(limits.maximumOutputBytes) ||
    limits.maximumOutputBytes < 1 ||
    !Number.isSafeInteger(
      limits.maximumCapturedOutputBytes,
    ) ||
    limits.maximumCapturedOutputBytes < 1 ||
    limits.maximumCapturedOutputBytes > 1_048_576
  ) {
    return processingFailure(
      "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
      "PERMANENT",
      "Audio process input or limits are invalid.",
    );
  }
}

function dataSamples(bytes: Uint8Array): Int16Array {
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  );
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const size = view.getUint32(offset + 4, true);
    if (id === "data") {
      const copy = bytes.slice(offset + 8, offset + 8 + size);
      return new Int16Array(
        copy.buffer,
        copy.byteOffset,
        copy.byteLength / 2,
      );
    }
    offset += 8 + size + (size % 2);
  }
  return processingFailure(
    "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
    "PERMANENT",
    "Validated WAV data chunk cannot be located.",
  );
}

function dbfs(absoluteSample: number): number | null {
  return absoluteSample === 0
    ? null
    : 20 * Math.log10(absoluteSample / 32_768);
}

function interval(
  startFrame: number,
  endFrame: number,
  sampleRateHertz: number,
): AudioQualitySilenceInterval {
  const startMs = Math.round(
    startFrame * 1_000 / sampleRateHertz,
  );
  const endMs = Math.round(
    endFrame * 1_000 / sampleRateHertz,
  );
  return Object.freeze({
    startMs,
    endMs,
    durationMs: endMs - startMs,
  });
}

function pcmEvidence(
  bytes: Uint8Array,
  wav: PcmWavMetadata,
  policy: AudioQualityPolicyV1,
): Readonly<{
  samplePeakDbfs: number | null;
  fullScaleSampleCount: number;
  clippedSampleCount: number;
  runs: readonly Readonly<{
    startFrame: number;
    endFrame: number;
    interval: AudioQualitySilenceInterval;
  }>[];
  entirelySilent: boolean;
}> {
  const samples = dataSamples(bytes);
  const threshold = Math.floor(
    32_768 *
      10 ** (policy.silence.thresholdDbfs / 20),
  );
  const minimumFrames = Math.ceil(
    policy.silence.minimumWindowMs *
      wav.sampleRateHertz /
      1_000,
  );
  let maximumAbsolute = 0;
  let fullScaleSampleCount = 0;
  const raw: Array<readonly [number, number]> = [];
  let silenceStart: number | null = null;
  for (let frame = 0; frame < samples.length; frame += 1) {
    const sample = samples[frame] ?? 0;
    const absolute = Math.abs(sample);
    maximumAbsolute = Math.max(maximumAbsolute, absolute);
    if (sample === -32_768 || sample === 32_767) {
      fullScaleSampleCount += 1;
    }
    if (absolute <= threshold) {
      silenceStart ??= frame;
    } else if (silenceStart !== null) {
      if (frame - silenceStart >= minimumFrames) {
        raw.push([silenceStart, frame]);
      }
      silenceStart = null;
    }
  }
  if (
    silenceStart !== null &&
    samples.length - silenceStart >= minimumFrames
  ) {
    raw.push([silenceStart, samples.length]);
  }
  const runs = raw.map(([startFrame, endFrame]) =>
    Object.freeze({
      startFrame,
      endFrame,
      interval: interval(
        startFrame,
        endFrame,
        wav.sampleRateHertz,
      ),
    }),
  );
  return Object.freeze({
    samplePeakDbfs: dbfs(maximumAbsolute),
    fullScaleSampleCount,
    clippedSampleCount: fullScaleSampleCount,
    runs: Object.freeze(runs),
    entirelySilent:
      raw.length === 1 &&
      raw[0]?.[0] === 0 &&
      raw[0]?.[1] === samples.length,
  });
}

function measurements(
  wav: PcmWavMetadata,
  policy: AudioQualityPolicyV1,
  pcm: ReturnType<typeof pcmEvidence>,
  loudness: LoudnormJsonEvidence | null,
): AudioQualityMeasurements {
  const leading =
    pcm.runs[0]?.startFrame === 0
      ? pcm.runs[0]
      : undefined;
  const trailingCandidate = pcm.runs.at(-1);
  const trailing =
    trailingCandidate?.endFrame === wav.sampleFrames
      ? trailingCandidate
      : undefined;
  const internal = pcm.runs
    .filter(
      (candidate) =>
        candidate !== leading && candidate !== trailing,
    )
    .sort(
      (left, right) =>
        right.interval.durationMs -
          left.interval.durationMs ||
        left.startFrame - right.startFrame,
    )
    .slice(
      0,
      policy.silence.maximumPersistedInternalSilences,
    )
    .sort((left, right) => left.startFrame - right.startFrame)
    .map((run) => run.interval);
  const totalSilenceMs = Math.min(
    wav.durationMs,
    pcm.runs.reduce(
      (sum, candidate) =>
        sum + candidate.interval.durationMs,
      0,
    ),
  );
  return Object.freeze({
    durationMs: wav.durationMs,
    sampleFrames: wav.sampleFrames,
    samplePeakDbfs: pcm.samplePeakDbfs,
    truePeakDbtp:
      loudness?.inputTruePeakDbtp ?? null,
    integratedLoudnessLufs:
      loudness?.inputIntegratedLoudnessLufs ?? null,
    loudnessRangeLu:
      loudness?.inputLoudnessRangeLu ?? null,
    silenceThresholdDbfs: policy.silence.thresholdDbfs,
    silenceWindowMs: policy.silence.minimumWindowMs,
    leadingSilenceMs: leading?.interval.durationMs ?? 0,
    trailingSilenceMs: trailing?.interval.durationMs ?? 0,
    internalSilences: Object.freeze(internal),
    totalSilenceMs,
    silenceRatio: totalSilenceMs / wav.durationMs,
    fullScaleSampleCount: pcm.fullScaleSampleCount,
    clippedSampleCount: pcm.clippedSampleCount,
    entirelySilent: pcm.entirelySilent,
  });
}

function passEvidence(
  evidence: LoudnormJsonEvidence,
  output: boolean,
): AudioLoudnessPassEvidence {
  return Object.freeze({
    integratedLoudnessLufs: output
      ? evidence.outputIntegratedLoudnessLufs
      : evidence.inputIntegratedLoudnessLufs,
    truePeakDbtp: output
      ? evidence.outputTruePeakDbtp
      : evidence.inputTruePeakDbtp,
    loudnessRangeLu: output
      ? evidence.outputLoudnessRangeLu
      : evidence.inputLoudnessRangeLu,
    thresholdLufs: output
      ? evidence.outputThresholdLufs
      : evidence.inputThresholdLufs,
    targetOffsetLu: evidence.targetOffsetLu,
  });
}

export class FfmpegAudioQualityProcessor
  implements AudioQualityProcessor {
  private readonly runner: AudioProcessRunner;
  private readonly temporaryRoot: string;
  private proofPromise: Promise<AudioProcessorProof> | null =
    null;

  public constructor(
    private readonly options:
      FfmpegAudioQualityProcessorOptions,
  ) {
    if (
      options.ffmpegPath.trim() === "" ||
      options.ffmpegPath !== options.ffmpegPath.trim()
    ) {
      processingFailure(
        "AUDIO_QUALITY_PROCESS_UNAVAILABLE",
        "PERMANENT",
        "Audio process executable is not configured.",
      );
    }
    this.runner = options.runner ?? new NodeAudioProcessRunner();
    this.temporaryRoot = options.temporaryRoot ?? tmpdir();
  }

  public async analyze(
    input: AnalyzeAudioQualityInput,
  ): Promise<AnalyzeAudioQualityResult> {
    validateLimits(input.bytes, input.limits);
    const bytes = Uint8Array.from(input.bytes);
    const wav = inspectPcmS16leWav({
      bytes,
      expectedSampleRateHertz:
        input.policy.expectedFormat.sampleRateHertz,
      expectedChannels:
        input.policy.expectedFormat.channels,
    });
    const pcm = pcmEvidence(bytes, wav, input.policy);
    const proof = await this.proof(input.limits);
    if (pcm.entirelySilent) {
      return Object.freeze({
        measurements: measurements(
          wav,
          input.policy,
          pcm,
          null,
        ),
        processorProof: proof,
      });
    }
    const directory = await mkdtemp(
      join(this.temporaryRoot, "mpf-audio-analysis-"),
    );
    try {
      const inputDirectory = join(directory, "input");
      const outputDirectory = join(directory, "output");
      await mkdir(inputDirectory, { mode: 0o700 });
      await mkdir(outputDirectory, { mode: 0o700 });
      const inputPath = join(inputDirectory, "input.wav");
      await writeFile(inputPath, bytes);
      const execution = await this.execute(
        buildLoudnessAnalysisArguments(
          inputPath,
          input.policy,
        ),
        input.limits,
        directory,
      );
      const loudness = parseLoudnormEvidence(
        execution.stderr,
      );
      return Object.freeze({
        measurements: measurements(
          wav,
          input.policy,
          pcm,
          loudness,
        ),
        processorProof: proof,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  public async normalize(
    input: NormalizeAudioQualityInput,
  ): Promise<NormalizeAudioQualityResult> {
    validateLimits(input.bytes, input.limits);
    const bytes = Uint8Array.from(input.bytes);
    const wav = inspectPcmS16leWav({
      bytes,
      expectedSampleRateHertz:
        input.policy.expectedFormat.sampleRateHertz,
      expectedChannels:
        input.policy.expectedFormat.channels,
    });
    const pcm = pcmEvidence(bytes, wav, input.policy);
    const proof = await this.proof(input.limits);
    if (pcm.entirelySilent) {
      return Object.freeze({
        bytes,
        processorProof: proof,
        normalizationMode: "SKIPPED_SILENT_INPUT",
        firstPass: null,
        secondPass: null,
      });
    }
    const directory = await mkdtemp(
      join(this.temporaryRoot, "mpf-audio-normalize-"),
    );
    try {
      const inputDirectory = join(directory, "input");
      const outputDirectory = join(directory, "output");
      await mkdir(inputDirectory, { mode: 0o700 });
      await mkdir(outputDirectory, { mode: 0o700 });
      const inputPath = join(inputDirectory, "input.wav");
      const outputPath = join(outputDirectory, "output.wav");
      await writeFile(inputPath, bytes);
      const first = parseLoudnormEvidence(
        (
          await this.execute(
            buildLoudnessAnalysisArguments(
              inputPath,
              input.policy,
            ),
            input.limits,
            directory,
          )
        ).stderr,
      );
      const secondExecution = await this.execute(
        buildLoudnessNormalizationArguments(
          inputPath,
          outputPath,
          input.policy,
          first,
          input.limits.maximumOutputBytes,
        ),
        input.limits,
        directory,
      );
      const outputStat = await stat(outputPath);
      if (
        !outputStat.isFile() ||
        outputStat.size < 1 ||
        outputStat.size >
          input.limits.maximumOutputBytes
      ) {
        return processingFailure(
          "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
          "PERMANENT",
          "Normalized audio output is absent or unbounded.",
        );
      }
      const output = new Uint8Array(
        await readFile(outputPath),
      );
      if (
        output.byteLength !== outputStat.size ||
        output.byteLength >
          input.limits.maximumOutputBytes
      ) {
        return processingFailure(
          "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
          "PERMANENT",
          "Normalized audio output changed while being read.",
        );
      }
      inspectPcmS16leWav({
        bytes: output,
        expectedSampleRateHertz:
          input.policy.expectedFormat.sampleRateHertz,
        expectedChannels:
          input.policy.expectedFormat.channels,
      });
      const second = parseLoudnormEvidence(
        secondExecution.stderr,
      );
      return Object.freeze({
        bytes: output,
        processorProof: proof,
        normalizationMode: "TWO_PASS",
        firstPass: passEvidence(first, false),
        secondPass: passEvidence(second, true),
      });
    } catch (error) {
      if (error instanceof AudioProcessingError) throw error;
      return processingFailure(
        "AUDIO_QUALITY_NORMALIZATION_FAILED",
        "PERMANENT",
        "Audio normalization did not produce a valid WAV.",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async execute(
    args: readonly string[],
    limits: AudioProcessingLimits,
    cwd: string,
  ): Promise<AudioProcessExecution> {
    let execution: AudioProcessExecution;
    try {
      execution = await this.runner.run({
        executable: this.options.ffmpegPath,
        arguments: args,
        cwd,
        timeoutMs: limits.timeoutMs,
        maximumCapturedOutputBytes:
          limits.maximumCapturedOutputBytes,
      });
    } catch (error) {
      if (error instanceof AudioProcessingError) throw error;
      const unavailable =
        error instanceof Error &&
        "code" in error &&
        (error as NodeJS.ErrnoException).code === "ENOENT";
      return processingFailure(
        unavailable
          ? "AUDIO_QUALITY_PROCESS_UNAVAILABLE"
          : "AUDIO_QUALITY_PROCESS_FAILED",
        unavailable ? "PERMANENT" : "TRANSIENT",
        unavailable
          ? "Audio process executable is unavailable."
          : "Audio process could not be executed safely.",
      );
    }
    if (execution.exitCode !== 0) {
      return processingFailure(
        "AUDIO_QUALITY_PROCESS_FAILED",
        "PERMANENT",
        "Audio process exited unsuccessfully.",
      );
    }
    return execution;
  }

  private async proof(
    limits: AudioProcessingLimits,
  ): Promise<AudioProcessorProof> {
    this.proofPromise ??= (async () => {
      const directory = await mkdtemp(join(this.temporaryRoot, "mpf-audio-proof-"));
      try {
        await mkdir(join(directory, "input"), { mode: 0o700 });
        await mkdir(join(directory, "output"), { mode: 0o700 });
        const result = await this.execute(["-version"], limits, directory);
        const firstLine = result.stdout.split(/\r?\n/u)[0]?.trim();
        if (firstLine === undefined || firstLine === "" || firstLine.length > 256) {
          return processingFailure(
            "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
            "PERMANENT",
            "Audio process version proof is invalid.",
          );
        }
        return Object.freeze({
          implementationVersion: firstLine,
          commandPolicyVersion: ffmpegAudioCommandPolicyVersion,
          measurementStandard: "ITU-R BS.1770-4 / EBU R128",
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    })();
    return await this.proofPromise;
  }
}
