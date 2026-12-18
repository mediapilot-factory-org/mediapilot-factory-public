import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  access,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  AudioProcessingError,
} from "@mediapilot/application";
import {
  officialNarrationAudioQualityPolicyV1,
} from "@mediapilot/domain";

import {
  buildLoudnessAnalysisArguments,
  buildLoudnessNormalizationArguments,
  FfmpegAudioQualityProcessor,
  NodeAudioProcessRunner,
  parseLoudnormEvidence,
  type AudioProcessRunner,
} from "../src/index.js";

const validJson = JSON.stringify({
  input_i: "-20.10",
  input_tp: "-2.00",
  input_lra: "6.90",
  input_thresh: "-30.20",
  output_i: "-23.00",
  output_tp: "-4.90",
  output_lra: "6.80",
  output_thresh: "-33.10",
  normalization_type: "linear",
  target_offset: "0.00",
});

function wav(sample: number): Uint8Array {
  const frames = 2_400;
  const buffer = Buffer.alloc(44 + frames * 2);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.byteLength - 8, 4);
  buffer.write("WAVEfmt ", 8, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(24_000, 24);
  buffer.writeUInt32LE(48_000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(frames * 2, 40);
  for (let index = 0; index < frames; index += 1) {
    buffer.writeInt16LE(sample, 44 + index * 2);
  }
  return new Uint8Array(buffer);
}

function wavSamples(samples: readonly number[]): Uint8Array {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.byteLength - 8, 4);
  buffer.write("WAVEfmt ", 8, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(24_000, 24);
  buffer.writeUInt32LE(48_000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, index) => {
    buffer.writeInt16LE(sample, 44 + index * 2);
  });
  return new Uint8Array(buffer);
}

const limits = {
  timeoutMs: 2_000,
  maximumInputBytes: 100_000,
  maximumOutputBytes: 100_000,
  maximumCapturedOutputBytes: 64_000,
};

class EvidenceRunner implements AudioProcessRunner {
  public calls = 0;

  public async run(
    input: Parameters<AudioProcessRunner["run"]>[0],
  ) {
    this.calls += 1;
    return input.arguments[0] === "-version"
      ? {
          exitCode: 0,
          stdout: "ffmpeg version unit-fixture\n",
          stderr: "",
        }
      : {
          exitCode: 0,
          stdout: "",
          stderr: validJson,
        };
  }
}

test("parses one strict finite loudnorm evidence object", () => {
  const parsed = parseLoudnormEvidence(
    `ffmpeg diagnostics\n${validJson}\n`,
  );
  assert.deepEqual(parsed, {
    inputIntegratedLoudnessLufs: -20.1,
    inputTruePeakDbtp: -2,
    inputLoudnessRangeLu: 6.9,
    inputThresholdLufs: -30.2,
    outputIntegratedLoudnessLufs: -23,
    outputTruePeakDbtp: -4.9,
    outputLoudnessRangeLu: 6.8,
    outputThresholdLufs: -33.1,
    targetOffsetLu: 0,
    normalizationType: "linear",
  });
});

test("rejects unknown, missing, non-finite, or unbounded loudnorm evidence", () => {
  for (const stderr of [
    "",
    "{}",
    validJson.replace(
      '"target_offset":"0.00"',
      '"target_offset":"NaN"',
    ),
    validJson.replace(
      '"target_offset":"0.00"',
      '"target_offset":"0.00","extra":"unsafe"',
    ),
    "x".repeat(1_048_577),
  ]) {
    assert.throws(
      () => parseLoudnormEvidence(stderr),
      (error: unknown) =>
        error instanceof AudioProcessingError &&
        error.code ===
          "AUDIO_QUALITY_METRICS_INVALID",
    );
  }
});

test("builds bounded two-pass arguments without a shell or provider identity", () => {
  const analysis = buildLoudnessAnalysisArguments(
    "input.wav",
    officialNarrationAudioQualityPolicyV1,
  );
  const normalization =
    buildLoudnessNormalizationArguments(
      "input.wav",
      "output.wav",
      officialNarrationAudioQualityPolicyV1,
      parseLoudnormEvidence(validJson),
      limits.maximumOutputBytes,
    );
  assert.ok(analysis.includes("-nostdin"));
  assert.ok(
    analysis.includes(
      "loudnorm=I=-23.0:LRA=7.0:TP=-1.0:print_format=json",
    ),
  );
  assert.ok(normalization.includes("pcm_s16le"));
  assert.ok(normalization.includes("+bitexact"));
  assert.ok(normalization.includes("-map_metadata"));
  assert.equal(
    normalization[
      normalization.indexOf("-fs") + 1
    ],
    String(limits.maximumOutputBytes),
  );
  assert.equal(
    [...analysis, ...normalization].some((value) =>
      /google|neural|provider/iu.test(value),
    ),
    false,
  );
});

test("keeps exact non-millisecond-aligned silence durations on strict boundaries", async () => {
  for (const durationMs of [500, 1_000, 1_500]) {
    const samples = [
      1_000,
      ...new Array<number>(durationMs * 24).fill(0),
      1_000,
    ];
    const processor = new FfmpegAudioQualityProcessor({
      ffmpegPath: "ffmpeg-fixture",
      runner: new EvidenceRunner(),
    });
    const analyzed = await processor.analyze({
      bytes: wavSamples(samples),
      policy: officialNarrationAudioQualityPolicyV1,
      limits: {
        ...limits,
        maximumInputBytes: 200_000,
        maximumOutputBytes: 200_000,
      },
    });
    assert.equal(
      analyzed.measurements.internalSilences[0]?.durationMs,
      durationMs,
    );
  }
});

test("kills the bounded process tree when execution times out", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "mpf-audio-runner-test-"),
  );
  const marker = join(directory, "descendant-survived.txt");
  const descendant = [
    "setTimeout(() =>",
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'),`,
    "1200);",
  ].join(" ");
  const parent = [
    "require('node:child_process').spawn(",
    "process.execPath,",
    `['-e', ${JSON.stringify(descendant)}],`,
    "{ stdio: 'ignore' });",
    "setInterval(() => {}, 1000);",
  ].join(" ");
  try {
    const runner = new NodeAudioProcessRunner();
    await assert.rejects(
      runner.run({
        executable: process.execPath,
        arguments: ["-e", parent],
        cwd: directory,
        timeoutMs: 200,
        maximumCapturedOutputBytes: 1_024,
      }),
      (error: unknown) =>
        error instanceof AudioProcessingError &&
        error.code === "AUDIO_QUALITY_PROCESS_TIMEOUT",
    );
    await delay(1_400);
    await assert.rejects(access(marker));
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("measures bounded silence, sample peak, and full-scale samples", async () => {
  const silentRunner = new EvidenceRunner();
  const silentProcessor =
    new FfmpegAudioQualityProcessor({
      ffmpegPath: "ffmpeg-fixture",
      runner: silentRunner,
    });
  const silent = await silentProcessor.analyze({
    bytes: wav(0),
    policy: officialNarrationAudioQualityPolicyV1,
    limits,
  });
  assert.equal(silent.measurements.entirelySilent, true);
  assert.equal(silent.measurements.leadingSilenceMs, 100);
  assert.equal(silent.measurements.trailingSilenceMs, 100);
  assert.equal(silent.measurements.totalSilenceMs, 100);
  assert.equal(
    silent.measurements.integratedLoudnessLufs,
    null,
  );
  assert.equal(silentRunner.calls, 1);

  const peakProcessor =
    new FfmpegAudioQualityProcessor({
      ffmpegPath: "ffmpeg-fixture",
      runner: new EvidenceRunner(),
    });
  const peak = await peakProcessor.analyze({
    bytes: wav(32_767),
    policy: officialNarrationAudioQualityPolicyV1,
    limits,
  });
  assert.equal(
    peak.measurements.fullScaleSampleCount,
    2_400,
  );
  assert.equal(peak.measurements.clippedSampleCount, 2_400);
  assert.ok(
    (peak.measurements.samplePeakDbfs ?? -1) > -0.001,
  );
});

test("classifies timeout, non-zero exit, and corrupt normalized output", async () => {
  const timeoutProcessor =
    new FfmpegAudioQualityProcessor({
      ffmpegPath: "ffmpeg-fixture",
      runner: {
        async run() {
          throw new AudioProcessingError(
            "AUDIO_QUALITY_PROCESS_TIMEOUT",
            "TRANSIENT",
            "timeout",
          );
        },
      },
    });
  await assert.rejects(
    timeoutProcessor.analyze({
      bytes: wav(1_000),
      policy: officialNarrationAudioQualityPolicyV1,
      limits,
    }),
    (error: unknown) =>
      error instanceof AudioProcessingError &&
      error.code === "AUDIO_QUALITY_PROCESS_TIMEOUT" &&
      error.classification === "TRANSIENT",
  );

  const nonZeroProcessor =
    new FfmpegAudioQualityProcessor({
      ffmpegPath: "ffmpeg-fixture",
      runner: {
        async run(input) {
          return input.arguments[0] === "-version"
            ? {
                exitCode: 0,
                stdout: "ffmpeg version unit-fixture\n",
                stderr: "",
              }
            : { exitCode: 7, stdout: "", stderr: "" };
        },
      },
    });
  await assert.rejects(
    nonZeroProcessor.analyze({
      bytes: wav(1_000),
      policy: officialNarrationAudioQualityPolicyV1,
      limits,
    }),
    (error: unknown) =>
      error instanceof AudioProcessingError &&
      error.code === "AUDIO_QUALITY_PROCESS_FAILED",
  );

  const corruptProcessor =
    new FfmpegAudioQualityProcessor({
      ffmpegPath: "ffmpeg-fixture",
      runner: {
        async run(input) {
          if (input.arguments[0] === "-version") {
            return {
              exitCode: 0,
              stdout: "ffmpeg version unit-fixture\n",
              stderr: "",
            };
          }
          const outputPath = input.arguments.at(-1);
          if (outputPath?.endsWith(".wav")) {
            await writeFile(
              outputPath,
              new Uint8Array([1, 2, 3]),
            );
          }
          return {
            exitCode: 0,
            stdout: "",
            stderr: validJson,
          };
        },
      },
    });
  await assert.rejects(
    corruptProcessor.normalize({
      bytes: wav(1_000),
      policy: officialNarrationAudioQualityPolicyV1,
      limits,
    }),
    (error: unknown) =>
      error instanceof AudioProcessingError &&
      error.code ===
        "AUDIO_QUALITY_NORMALIZATION_FAILED",
  );
});
