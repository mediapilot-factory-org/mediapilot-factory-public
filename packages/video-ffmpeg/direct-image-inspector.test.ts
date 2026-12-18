import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { SegmentRenderError } from "@mediapilot/application";
import { FfmpegClamAvDirectImageInspector, inspectDirectImageStructureV1 } from "./src/index.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
function crc32(bytes: Uint8Array): number { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (crc ^ 0xffffffff) >>> 0; }
test("validates a complete PNG and rejects trailing/polyglot bytes", () => {
  const valid = inspectDirectImageStructureV1(png); assert.equal(valid.parserStatus, "VALID"); assert.deepEqual(valid.dimensions, { width: 1, height: 1 });
  const trailing = inspectDirectImageStructureV1(Buffer.concat([png, Buffer.from("<script>")]));
  assert.equal(trailing.parserStatus, "INVALID"); assert.equal(trailing.trailing, true); assert.equal(trailing.polyglot, true);
});
test("rejects truncated supported containers and active/archive disguises", () => {
  assert.equal(inspectDirectImageStructureV1(png.subarray(0, png.length - 5)).parserStatus, "INVALID");
  assert.equal(inspectDirectImageStructureV1(Buffer.from([0xff,0xd8,0xff,0xda,0,2])).parserStatus, "INVALID");
  assert.equal(inspectDirectImageStructureV1(Buffer.from("RIFF\u0008\u0000\u0000\u0000WEBPVP8 ", "binary")).parserStatus, "INVALID");
  assert.equal(inspectDirectImageStructureV1(Buffer.from("<svg><script/></svg>")).active, true);
  assert.equal(inspectDirectImageStructureV1(Buffer.from([0x50,0x4b,0x03,0x04,0,0,1,0])).archive, true);
});
test("performs a real full FFmpeg decode and derives dimensions", { skip: process.env.MEDIAPILOT_VIDEO_REAL_TESTS !== "1" }, async () => {
  const inspector = new FfmpegClamAvDirectImageInspector({ clamAv: {
    async checkReadiness() {},
    async scan() { return { status: "CLEAN" as const, engineVersion: "test-boundary", signaturesVersion: "test-signatures" }; },
  }, ffmpegPath: "ffmpeg", ffprobePath: "ffprobe" });
  const fixtures = [
    png,
    execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","color=red:s=2x2","-frames:v","1","-f","image2pipe","-vcodec","mjpeg","pipe:1"], { maxBuffer: 1_048_576 }),
    execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","color=blue:s=2x2","-frames:v","1","-f","image2pipe","-vcodec","libwebp","pipe:1"], { maxBuffer: 1_048_576 }),
  ];
  for (const fixture of fixtures) { const observation = await inspector.inspect(fixture); assert.equal(observation.parserStatus, "VALID"); assert.ok(observation.dimensions); }
});

test("fails closed on MIME/decode mismatch and excessive dimensions", async () => {
  const clean = { async checkReadiness() {}, async scan() { return { status: "CLEAN" as const, engineVersion: "test", signaturesVersion: "test" }; } };
  const mismatch = new FfmpegClamAvDirectImageInspector({ clamAv: clean, runner: { async run() { return { exitCode: 0, stdout: '{"streams":[{"codec_name":"mjpeg","width":1,"height":1}]}', stderr: "" }; } } });
  assert.equal((await mismatch.inspect(png)).parserStatus, "AMBIGUOUS");
  const corrupt = new FfmpegClamAvDirectImageInspector({ clamAv: clean, runner: { async run(input) { return input.executable.includes("probe") ? { exitCode: 0, stdout: '{"streams":[{"codec_name":"png","width":1,"height":1}]}', stderr: "" } : { exitCode: 1, stdout: "", stderr: "corrupt" }; } } });
  assert.equal((await corrupt.inspect(png)).parserStatus, "AMBIGUOUS");
  const bomb = Buffer.from(png); bomb.writeUInt32BE(20_000, 16); bomb.writeUInt32BE(20_000, 20); bomb.writeUInt32BE(crc32(bomb.subarray(12, 29)), 29);
  assert.equal((await mismatch.inspect(bomb)).reasons.includes("IMAGE_DIMENSIONS_EXCEED_POLICY"), true);
});


test("opt-in quarantine probing observes one CLEAN MP4 track without passing raster inspection", async () => {
  const fixture = readFileSync(new URL("../../docs/evidence/s9-001/template-only.mp4", import.meta.url));
  const clean = { async checkReadiness() {}, async scan() { return { status: "CLEAN" as const, engineVersion: "fixture", signaturesVersion: "fixture" }; } };
  const stdout = JSON.stringify({ streams: [
    { index: 0, codec_type: "video", codec_name: "h264", codec_tag_string: "avc1", width: 1920, height: 1080,
      time_base: "1/90000", start_pts: 0, duration_ts: 90000, avg_frame_rate: "30/1", r_frame_rate: "30/1",
      nb_frames: "30", nb_read_frames: "30", disposition: { attached_pic: 0 } },
    { index: 1, codec_type: "audio", codec_name: "aac", codec_tag_string: "mp4a", duration_ts: 96000, time_base: "1/48000" },
  ], format: { duration: "2.0" } });
  let calls = 0;
  const argumentsByCall: (readonly string[])[] = [];
  const runner = { async run(input: { arguments: readonly string[] }) {
    calls++;
    assert.equal(input.arguments.includes("-count_frames"), calls === 2);
    argumentsByCall.push(input.arguments);
    assert.deepEqual(input.arguments.slice(input.arguments.indexOf("-protocol_whitelist"), input.arguments.indexOf("-protocol_whitelist") + 2), ["-protocol_whitelist", "file"]);
    assert.deepEqual(input.arguments.slice(input.arguments.indexOf("-enable_drefs"), input.arguments.indexOf("-enable_drefs") + 2), ["-enable_drefs", "0"]);
    return { exitCode: 0, stdout, stderr: "" };
  } };
  const disabled = new FfmpegClamAvDirectImageInspector({ clamAv: clean, runner });
  assert.equal((await disabled.inspect(fixture)).videoProbe, undefined);
  const enabled = new FfmpegClamAvDirectImageInspector({ clamAv: clean, runner, videoProbeEnabled: true });
  const result = await enabled.inspect(fixture);
  assert.equal(result.parserStatus, "INVALID");
  assert.equal(result.detectedMimeType, null);
  assert.deepEqual(result.videoProbe, {
    schemaVersion: "quarantine-video-probe.v1", mimeType: "video/mp4", codec: "h264", streamIndex: 0,
    width: 1920, height: 1080, timeBaseNumerator: 1, timeBaseDenominator: 90000,
    durationTicks: 90000, decodedFrames: 30,
  });
  assert.equal((await enabled.inspect(Buffer.concat([fixture, Buffer.from("trailing")]))).videoProbe, undefined);
  const unsafeScanner = { ...clean, async scan() { return { status: "SUSPECTED" as const, engineVersion: "fixture", signaturesVersion: "fixture" }; } };
  const suspected = new FfmpegClamAvDirectImageInspector({ clamAv: unsafeScanner, runner, videoProbeEnabled: true });
  assert.equal((await suspected.inspect(fixture)).videoProbe, undefined);
  assert.equal(calls, 2);
  for (const args of argumentsByCall) {
    assert.deepEqual(args.slice(2, 6), ["-max_pixels", "2073600", "-max_alloc", "67108864"]);
  }
});

test("observes the actual H.264 stream of the existing synthetic MP4 with FFprobe", { skip: process.env.MEDIAPILOT_VIDEO_REAL_TESTS !== "1" }, async () => {
  const fixture = readFileSync(new URL("../../docs/evidence/s9-001/template-only.mp4", import.meta.url));
  const inspector = new FfmpegClamAvDirectImageInspector({ videoProbeEnabled: true, clamAv: {
    async checkReadiness() {},
    async scan() { return { status: "CLEAN" as const, engineVersion: "fixture", signaturesVersion: "fixture" }; },
  } });
  const result = await inspector.inspect(fixture);
  assert.equal(result.videoProbe?.durationTicks, 90000);
  assert.equal(result.videoProbe?.decodedFrames, 30);
  assert.equal(result.parserStatus, "INVALID");
});

test("rejects physical bounds and non-ASCII box tags before the full frame count", async () => {
  const fixture = readFileSync(new URL("../../docs/evidence/s9-001/template-only.mp4", import.meta.url));
  const clean = { async checkReadiness() {}, async scan() { return { status: "CLEAN" as const, engineVersion: "fixture", signaturesVersion: "fixture" }; } };
  const declared = {
    index: 0, codec_type: "video", codec_name: "h264", codec_tag_string: "avc1", width: 1920, height: 1080,
    time_base: "1/90000", start_pts: 0, duration_ts: 90000, avg_frame_rate: "30/1", r_frame_rate: "30/1",
    nb_frames: "30", disposition: { attached_pic: 0 },
  };
  let calls = 0;
  let metadata = declared;
  const inspector = new FfmpegClamAvDirectImageInspector({ clamAv: clean, videoProbeEnabled: true, runner: {
    async run(input) {
      calls++;
      assert.equal(input.arguments.includes("-count_frames"), false);
      return { exitCode: 0, stdout: JSON.stringify({ streams: [metadata] }), stderr: "" };
    },
  } });
  for (const invalid of [{ duration_ts: 90000 * 121 }, { r_frame_rate: "61/1" }, { width: 3840 }]) {
    metadata = { ...declared, ...invalid };
    const result = await inspector.inspect(fixture);
    assert.equal(result.videoProbe, undefined);
    assert.ok(result.reasons.includes("VIDEO_PROBE_REJECTED"));
  }
  const changedTag = Buffer.from(fixture);
  changedTag[4] = changedTag[4]! | 0x80;
  assert.equal((await inspector.inspect(changedTag)).videoProbe, undefined);
  assert.equal(calls, 3);
});

test("marks process bounds as rejected evidence and defers infrastructure errors", async () => {
  const fixture = readFileSync(new URL("../../docs/evidence/s9-001/template-only.mp4", import.meta.url));
  const clean = { async checkReadiness() {}, async scan() { return { status: "CLEAN" as const, engineVersion: "fixture", signaturesVersion: "fixture" }; } };
  let failure: Error = new SegmentRenderError("SEGMENT_RENDER_PROCESS_TIMEOUT", "TRANSIENT", "fixture timeout");
  const inspector = new FfmpegClamAvDirectImageInspector({ clamAv: clean, videoProbeEnabled: true, runner: {
    async run() { throw failure; },
  } });
  const result = await inspector.inspect(fixture);
  assert.equal(result.parserStatus, "INVALID");
  assert.ok(result.reasons.includes("VIDEO_PROBE_REJECTED"));
  failure = new SegmentRenderError("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "fixture overrun");
  assert.ok((await inspector.inspect(fixture)).reasons.includes("VIDEO_PROBE_REJECTED"));
  failure = new SegmentRenderError("SEGMENT_RENDER_RESULT_UNCERTAIN", "RECONCILIATION_REQUIRED", "fixture runtime uncertain");
  await assert.rejects(inspector.inspect(fixture), { code: "DIRECT_VIDEO_INSPECTION_DEFERRED" });
});
