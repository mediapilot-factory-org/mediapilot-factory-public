import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

import { buildFinalMediaMuxFfmpegArgumentsV1, parseFinalMediaFfprobeJsonV1 } from "./src/index.js";

test("final mux arguments map exact video/audio inputs and pin deterministic playable output", () => {
  const root = resolve("/tmp/mpf-final-mux-unit"); const video = resolve(root, "input/subtitle.mp4"); const audio = resolve(root, "input/mix.wav"); const output = resolve(root, "output/final.tmp.mp4");
  const args = buildFinalMediaMuxFfmpegArgumentsV1(root, video, audio, output, 3_000);
  assert.deepEqual(args.slice(args.indexOf("-map"), args.indexOf("-c:v")), ["-map", "0:v:0", "-map", "1:a:0"]);
  assert.equal(args[args.indexOf("-c:v") + 1], "copy"); assert.equal(args[args.indexOf("-c:a") + 1], "aac");
  assert.equal(args.includes("-shortest"), true);
  assert.equal(args.includes("-t"), false);
  assert.throws(() => buildFinalMediaMuxFfmpegArgumentsV1(root, resolve(root, "foreign.mp4"), audio, output, 3_000));
});

test("final mux ffprobe parser requires one exact H.264 video and one AAC audio stream", () => {
  const valid = { streams: [{ codec_type: "video", codec_name: "h264", profile: "High", pix_fmt: "yuv420p", width: 1920, height: 1080, r_frame_rate: "30/1", avg_frame_rate: "30/1", time_base: "1/90000" }, { codec_type: "audio", codec_name: "aac", profile: "LC", sample_rate: "48000", channels: 2, channel_layout: "stereo" }], format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "3.000000" } };
  const media = parseFinalMediaFfprobeJsonV1(JSON.stringify(valid), 3_000);
  assert.equal(media.videoStreamCount, 1); assert.equal(media.audioStreamCount, 1); assert.equal(media.durationMs, 3_000);
  assert.equal(parseFinalMediaFfprobeJsonV1(JSON.stringify({ ...valid, streams: [valid.streams[0], { ...valid.streams[1], profile: 1 }] }), 3_000).audio.profile, "LC");
  const silent = { ...valid, streams: [valid.streams[0]] }; assert.throws(() => parseFinalMediaFfprobeJsonV1(JSON.stringify(silent), 3_000));
  const wrongDuration = { ...valid, format: { ...valid.format, duration: "2.999000" } }; assert.throws(() => parseFinalMediaFfprobeJsonV1(JSON.stringify(wrongDuration), 3_000));
});
