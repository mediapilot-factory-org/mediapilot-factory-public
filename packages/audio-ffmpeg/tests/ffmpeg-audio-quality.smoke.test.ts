import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import {
  inspectPcmS16leWav,
} from "@mediapilot/application";
import {
  officialNarrationAudioQualityPolicyV1,
} from "@mediapilot/domain";

import {
  FfmpegAudioQualityProcessor,
} from "../src/index.js";

const ffmpegPath =
  process.env["MEDIAPILOT_FFMPEG_PATH"];

function sineWav(): Uint8Array {
  const sampleRate = 24_000;
  const frames = sampleRate * 2;
  const buffer = Buffer.alloc(44 + frames * 2);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.byteLength - 8, 4);
  buffer.write("WAVEfmt ", 8, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame += 1) {
    const sample = Math.round(
      Math.sin(2 * Math.PI * 440 * frame / sampleRate) *
        2_000,
    );
    buffer.writeInt16LE(sample, 44 + frame * 2);
  }
  return new Uint8Array(buffer);
}

test(
  "normalizes a deterministic PCM fixture with local FFmpeg",
  {
    skip:
      typeof ffmpegPath !== "string" ||
      ffmpegPath.trim() === "",
    timeout: 30_000,
  },
  async () => {
    assert.ok(ffmpegPath);
    const processor =
      new FfmpegAudioQualityProcessor({
        ffmpegPath,
      });
    const limits = {
      timeoutMs: 10_000,
      maximumInputBytes: 1_000_000,
      maximumOutputBytes: 1_000_000,
      maximumCapturedOutputBytes: 262_144,
    };
    const input = sineWav();
    const before = await processor.analyze({
      bytes: input,
      policy: officialNarrationAudioQualityPolicyV1,
      limits,
    });
    const normalized = await processor.normalize({
      bytes: input,
      policy: officialNarrationAudioQualityPolicyV1,
      limits,
    });
    const after = await processor.analyze({
      bytes: normalized.bytes,
      policy: officialNarrationAudioQualityPolicyV1,
      limits,
    });
    const wav = inspectPcmS16leWav({
      bytes: normalized.bytes,
      expectedSampleRateHertz: 24_000,
      expectedChannels: 1,
    });

    assert.equal(normalized.normalizationMode, "TWO_PASS");
    assert.equal(wav.durationMs, 2_000);
    assert.equal(
      before.measurements.sampleFrames,
      after.measurements.sampleFrames,
    );
    assert.ok(
      after.measurements.integratedLoudnessLufs !== null,
    );
    assert.ok(
      Math.abs(
        after.measurements.integratedLoudnessLufs + 23,
      ) <= 1,
    );
    assert.ok(
      (after.measurements.truePeakDbtp ?? 0) <= -1,
    );
    assert.match(
      normalized.processorProof.implementationVersion,
      /^ffmpeg version /u,
    );
  },
);
