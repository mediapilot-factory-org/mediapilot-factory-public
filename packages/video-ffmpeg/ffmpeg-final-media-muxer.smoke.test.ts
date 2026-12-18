import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import type { FinalMediaIdentityV1 } from "@mediapilot/application";
import { FfmpegFinalMediaMuxer, PinnedVideoFfmpegDockerRunner, officialVideoFfmpegRuntimeProofV1, videoFfmpegDockerContainerNamePrefixes } from "./src/index.js";

const enabled = process.env.MEDIAPILOT_VIDEO_REAL_TESTS === "1" && process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT === "1";
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

// A canonical duration is ceil(PCM sample frames * 1000 / sample rate).
// 29,027 frames at 24 kHz occupy 1,209.458... ms but name a 1,210 ms target.
function narrationFixture(sampleFrames: number): Uint8Array {
  const bytes = Buffer.alloc(44 + sampleFrames * 2);
  bytes.write("RIFF", 0); bytes.writeUInt32LE(bytes.byteLength - 8, 4);
  bytes.write("WAVEfmt ", 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(24_000, 24); bytes.writeUInt32LE(48_000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(sampleFrames * 2, 40);
  for (let index = 0; index < sampleFrames; index += 1) {
    bytes.writeInt16LE(Math.round(Math.sin(index * 2 * Math.PI * 440 / 24_000) * 1_200), 44 + index * 2);
  }
  return bytes;
}

test("the pinned final mux preserves the exact canonical millisecond for fractional and aligned PCM endings", { skip: !enabled, timeout: 180_000 }, async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "mpf-final-mux-duration-"));
  const runner = new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.smoke });
  const muxer = new FfmpegFinalMediaMuxer({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, temporaryRoot: scratch, globalLockPath: join(scratch, "lock") });
  const identity = { runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash } as FinalMediaIdentityV1;
  try {
    await mkdir(join(scratch, "input")); await mkdir(join(scratch, "output"));
    const videoPath = join(scratch, "output", "silent.mp4");
    const generated = await runner.run({
      executable: "ffmpeg", cwd: scratch, timeoutMs: 60_000, maximumCapturedOutputBytes: 65_536,
      arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=1920x1080:r=30", "-frames:v", "37", "-an", "-c:v", "libx264", "-preset", "medium", "-profile:v", "high", "-pix_fmt", "yuv420p", "-threads", "1", "-video_track_timescale", "90000", "-y", videoPath],
    });
    assert.equal(generated.exitCode, 0, generated.stderr);
    const video = await readFile(videoPath);
    for (const sampleFrames of [29_027, 29_040]) {
      await context.test(`${sampleFrames} PCM sample frames`, async () => {
        const audio = narrationFixture(sampleFrames);
        const targetDurationMs = Math.ceil(sampleFrames * 1_000 / 24_000);
        const input = { identity, videoBytes: video, audioBytes: audio, targetDurationMs };
        const first = await muxer.mux(input);
        const replay = await muxer.mux(input);
        assert.equal(first.media.durationMs, 1_210);
        assert.equal(first.media.videoStreamCount, 1); assert.equal(first.media.audioStreamCount, 1);
        assert.equal(sha(first.bytes), sha(replay.bytes));
      });
    }
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("the qualified pinned FFmpeg runtime deterministically muxes S9 SubtitleBurn and AudioMix into playable AV", { skip: !enabled, timeout: 600_000 }, async () => {
  const evidence = resolve(import.meta.dirname, "../../docs/evidence/s9-007");
  const [video, audio, subtitleText] = await Promise.all([readFile(resolve(evidence, "subtitle-burn.mp4")), readFile(resolve(evidence, "audio-mix.wav")), readFile(resolve(evidence, "subtitle-burn.manifest.json"), "utf8")]);
  const durationMs = (JSON.parse(subtitleText) as { media: { durationMs: number } }).media.durationMs;
  const scratch = await mkdtemp(join(tmpdir(), "mpf-final-mux-smoke-"));
  const runner = new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.smoke });
  const muxer = new FfmpegFinalMediaMuxer({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, temporaryRoot: scratch, globalLockPath: join(scratch, "lock") });
  const identity = { runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash } as FinalMediaIdentityV1;
  try {
    const first = await muxer.mux({ identity, videoBytes: video, audioBytes: audio, targetDurationMs: durationMs });
    const replay = await muxer.mux({ identity, videoBytes: video, audioBytes: audio, targetDurationMs: durationMs });
    assert.equal(first.media.videoStreamCount, 1); assert.equal(first.media.audioStreamCount, 1);
    assert.equal(first.media.video.codecName, "h264"); assert.equal(first.media.audio.codecName, "aac");
    assert.equal(first.media.durationMs, durationMs); assert.equal(sha(first.bytes), sha(replay.bytes));
    assert.equal(first.bytes.byteLength, replay.bytes.byteLength);
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
