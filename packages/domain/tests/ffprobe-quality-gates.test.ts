import assert from "node:assert/strict";
import test from "node:test";
import { createFfprobeQualityPolicyV1, createFfprobeQualityReportV1, rehydrateFfprobeQualityReportV1 } from "../src/index.js";

const policy = () => createFfprobeQualityPolicyV1({ schemaVersion: "ffprobe-quality-policy.v1", policyId: "s9-video", policyVersion: "1", allowedContainers: ["mp4"], videoStreamCount: { minimum: 1, maximum: 1 }, video: { codecs: ["h264"], profiles: ["High"], pixelFormats: ["yuv420p"], width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" }, audioStreamCount: { minimum: 0, maximum: 0 }, subtitleStreamCount: { minimum: 0, maximum: 0 }, duration: { expectedMs: 1_000, toleranceMs: 34 } });
const observation = () => ({ schemaVersion: "ffprobe-media-observations.v1" as const, container: "mp4", durationMs: 1_000, videoStreamCount: 1, audioStreamCount: 0, subtitleStreamCount: 0, video: { codec: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" } });
const report = () => createFfprobeQualityReportV1({ workspaceId: "workspace-1", mediaSha256: "a".repeat(64), mediaBytes: 100, runtimeReportHash: "b".repeat(64), policy: policy(), observations: observation() });
test("quality policy produces canonical deterministic PASS report", () => { const first = report(), second = report(); assert.equal(first.verdict, "PASS"); assert.equal(first.contentHash, second.contentHash); assert.deepEqual(first.gates.map(x => x.gateKey), ["MEDIA_CONTAINER", "VIDEO_STREAM_COUNT", "VIDEO_CODEC", "VIDEO_PROFILE", "VIDEO_PIXEL_FORMAT", "VIDEO_RESOLUTION", "VIDEO_FRAME_RATE", "VIDEO_TIME_BASE", "MEDIA_DURATION", "AUDIO_STREAM_COUNT", "SUBTITLE_STREAM_COUNT"]); assert.equal(rehydrateFfprobeQualityReportV1(JSON.parse(JSON.stringify(first))).contentHash, first.contentHash); });
test("quality gates return every deterministic violation without crashing", () => { const bad = { ...observation(), durationMs: 1_100, audioStreamCount: 1, subtitleStreamCount: 1, video: { ...observation().video!, codec: "hevc", profile: "Main", pixelFormat: "yuv444p", width: 1280, height: 720, frameRate: "25/1", timeBase: "1/25" } }; const value = createFfprobeQualityReportV1({ workspaceId: "workspace-1", mediaSha256: "a".repeat(64), mediaBytes: 100, runtimeReportHash: "b".repeat(64), policy: policy(), observations: bad }); assert.equal(value.verdict, "FAIL"); assert.equal(value.gates.filter(x => x.verdict === "FAIL").length, 9); });
test("foreign observation properties and tampered report hashes are rejected", () => { assert.throws(() => createFfprobeQualityReportV1({ workspaceId: "workspace-1", mediaSha256: "a".repeat(64), mediaBytes: 100, runtimeReportHash: "b".repeat(64), policy: policy(), observations: { ...observation(), unexpected: true } as never })); const tampered = JSON.parse(JSON.stringify(report())); tampered.contentHash = "0".repeat(64); assert.throws(() => rehydrateFfprobeQualityReportV1(tampered)); });
test("video policy lists are bounded, unique, and canonically ordered", () => {
  const base = policy();
  for (const video of [
    { ...base.video, codecs: ["h264", "h264"] },
    { ...base.video, profiles: ["High", "Baseline"] },
    { ...base.video, pixelFormats: Array.from({ length: 9 }, (_, index) => `format-${index}`) },
  ]) assert.throws(() => createFfprobeQualityPolicyV1({ ...base, video }));
});
