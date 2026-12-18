import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";

import { InspectMediaQuality } from "@mediapilot/application";
import { FfmpegClamAvDirectImageInspector, FfmpegQualityInspector, NodeVideoProcessRunner, PinnedVideoFfmpegDockerRunner, officialVideoFfmpegRuntimeProofV1, type VideoProcessRunner } from "./src/index.js";
import { recordS9009ScenarioFragment } from "../application/tests/s9-009-result-recorder.js";

const enabled = process.env.MEDIAPILOT_VIDEO_REAL_TESTS === "1";
const dockerDirect = process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT === "1";
test("real pinned ffprobe rejects deliberately corrupted media for the S9-009 corruption proof", { skip: !enabled, timeout: 600_000 }, async () => {
  const evidence = resolve(import.meta.dirname, "../../docs/evidence/s9-006"); const original = new Uint8Array(await readFile(resolve(evidence, "media.mp4"))); const corrupt = Uint8Array.from(original); corrupt.fill(0, 0, Math.min(64, corrupt.byteLength)); const checksum = createHash("sha256").update(corrupt).digest("hex"); const scratch = resolve(import.meta.dirname, "../../.tmp-s9-009-ffprobe-corrupt"); await mkdir(scratch, { recursive: true }); const requestIdentity = `ffprobe-corrupt-request.v1:${createHash("sha256").update(JSON.stringify({ checksum, runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash })).digest("hex")}`; let observedCode = "";
  try { const inspector = new FfmpegQualityInspector({ ffmpegPath: dockerDirect ? "ffmpeg" : process.env.MEDIAPILOT_VIDEO_FFMPEG_PATH ?? "", ffprobePath: dockerDirect ? "ffprobe" : process.env.MEDIAPILOT_VIDEO_FFPROBE_PATH ?? "", ...(dockerDirect ? { runner: new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-s9-006-quality-" }) } : {}), temporaryRoot: scratch }); await assert.rejects(() => inspector.inspect({ bytes: corrupt, mediaSha256: checksum, runtime: officialVideoFfmpegRuntimeProofV1 }), (error: unknown) => { if (error instanceof Error && "code" in error && typeof error.code === "string") observedCode = error.code; return observedCode.startsWith("FFPROBE_QUALITY_"); }); const authority = { family: "SEGMENT_CORRUPTION_INSPECTION", identity: requestIdentity, contentHash: null, objectStorageKey: null, checksum, idempotencyKey: requestIdentity }; await recordS9009ScenarioFragment({ scenarioId: "S9-009-006", sourceId: "ffprobe-corrupt-media", sourceHarness: "packages/video-ffmpeg/ffprobe-quality-inspector.smoke.test.ts", requestAuthority: authority, authorityBefore: authority, authorityAfter: authority, fault: { type: "CORRUPT_MEDIA", observed: "CONTAINER_FFPROBE_RECEIVED_CORRUPTED_BYTES" }, result: { kind: "PROCESS", observed: observedCode, classification: "PERMANENT" }, reconciliationOperations: ["FFPROBE_PARSE_ATTEMPT", "NO_PROMOTION"], counters: { putAttempts: 0, committedWrites: 0, reuseOrReconciliationCount: 1, overwriteCount: 0, durableCardinality: 0 }, states: { afterFault: "CORRUPT_BYTES_PRESENT_IN_CONTROLLED_COPY", afterReconciliation: "FFPROBE_REJECTED", afterRetry: "CORRUPT_COPY_NOT_ACCEPTED" }, observations: { corruptionDetectedBy: ["FFPROBE"], originalChecksum: createHash("sha256").update(original).digest("hex"), corruptChecksum: checksum, acceptedAsHit: false, promoted: false, observedCode } }); } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
test("real pinned ffprobe reproduces the complete S9-006 corpus chain", { skip: !enabled, timeout: 600_000 }, async () => {
  const evidence = resolve(import.meta.dirname, "../../docs/evidence/s9-006"); const bytes = new Uint8Array(await readFile(resolve(evidence, "media.mp4"))); const manifest = JSON.parse(await readFile(resolve(evidence, "subtitle-burn.manifest.json"), "utf8")); const policy = JSON.parse(await readFile(resolve(evidence, "nominal.policy.json"), "utf8")); const expectedObservations = JSON.parse(await readFile(resolve(evidence, "nominal.observations.json"), "utf8")); const expectedReport = JSON.parse(await readFile(resolve(evidence, "nominal.report.json"), "utf8")); const scratch = resolve(import.meta.dirname, "../../.tmp-s9-006-smoke"); await mkdir(scratch, { recursive: true });
  try { const inspector = new FfmpegQualityInspector({ ffmpegPath: dockerDirect ? "ffmpeg" : process.env.MEDIAPILOT_VIDEO_FFMPEG_PATH ?? "", ffprobePath: dockerDirect ? "ffprobe" : process.env.MEDIAPILOT_VIDEO_FFPROBE_PATH ?? "", ...(dockerDirect ? { runner: new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-s9-006-quality-" }) } : {}), temporaryRoot: scratch }); const mediaSha256 = createHash("sha256").update(bytes).digest("hex"); const observed = await inspector.inspect({ bytes, mediaSha256, runtime: officialVideoFfmpegRuntimeProofV1 }); assert.deepEqual(observed, expectedObservations); const report = await new InspectMediaQuality(inspector).execute({ workspaceId: manifest.identity.workspaceId, bytes, mediaSha256, runtime: officialVideoFfmpegRuntimeProofV1, policy, authority: { kind: "SUBTITLE_BURN", manifest } }); assert.deepEqual(report, expectedReport); } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("real pinned ffprobe timeout is never PASS and the same-media retry succeeds", { skip: !enabled, timeout: 600_000 }, async () => {
  const evidence = resolve(import.meta.dirname, "../../docs/evidence/s9-006"); const bytes = new Uint8Array(await readFile(resolve(evidence, "media.mp4"))); const expected = JSON.parse(await readFile(resolve(evidence, "nominal.observations.json"), "utf8")); const manifest = JSON.parse(await readFile(resolve(evidence, "subtitle-burn.manifest.json"), "utf8")); const policy = JSON.parse(await readFile(resolve(evidence, "nominal.policy.json"), "utf8")); const mediaSha256 = createHash("sha256").update(bytes).digest("hex"); const scratch = resolve(import.meta.dirname, "../../.tmp-s9-009-ffprobe-timeout"); await mkdir(scratch, { recursive: true }); const ffprobePath = dockerDirect ? "ffprobe" : process.env.MEDIAPILOT_VIDEO_FFPROBE_PATH ?? ""; const delegate: VideoProcessRunner = dockerDirect ? new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-s9-006-quality-" }) : new NodeVideoProcessRunner(); let inject = true;
  const timingOut: VideoProcessRunner = { async run(input) { const target = inject && input.executable === ffprobePath && input.arguments.includes("-show_entries"); if (target) { inject = false; return await delegate.run({ ...input, timeoutMs: 1 }); } return await delegate.run(input); } };
  try { const inspector = new FfmpegQualityInspector({ ffmpegPath: dockerDirect ? "ffmpeg" : process.env.MEDIAPILOT_VIDEO_FFMPEG_PATH ?? "", ffprobePath, runner: timingOut, temporaryRoot: scratch }); await assert.rejects(() => inspector.inspect({ bytes, mediaSha256, runtime: officialVideoFfmpegRuntimeProofV1 }), (error: unknown) => error instanceof Error && "code" in error && error.code === "FFPROBE_QUALITY_PROCESS_TIMEOUT"); const recovered = await inspector.inspect({ bytes, mediaSha256, runtime: officialVideoFfmpegRuntimeProofV1 }); assert.deepEqual(recovered, expected); const report = await new InspectMediaQuality(inspector).execute({ workspaceId: manifest.identity.workspaceId, bytes, mediaSha256, runtime: officialVideoFfmpegRuntimeProofV1, policy, authority: { kind: "SUBTITLE_BURN", manifest } }); assert.equal(report.verdict, "PASS"); assert.equal(createHash("sha256").update(bytes).digest("hex"), mediaSha256); const requestIdentity = `ffprobe-quality-report.v1:${report.contentHash}`; const authority = { family: "QUALITY_REPORT", identity: requestIdentity, contentHash: report.contentHash, objectStorageKey: null, checksum: mediaSha256, idempotencyKey: `${mediaSha256}:${policy.contentHash}:${officialVideoFfmpegRuntimeProofV1.reportHash}` }; await recordS9009ScenarioFragment({ scenarioId: "S9-009-010", sourceId: "ffprobe-real-timeout", sourceHarness: "packages/video-ffmpeg/ffprobe-quality-inspector.smoke.test.ts", requestAuthority: authority, authorityBefore: authority, authorityAfter: authority, fault: { type: "PROCESS_TIMEOUT", observed: "REAL_FFPROBE_TIMEOUT_AT_1_MS" }, result: { kind: "PROCESS", observed: "TIMEOUT_NOT_PASS_THEN_SAME_MEDIA_REPORT_PASS", classification: "TRANSIENT" }, reconciliationOperations: ["MEDIA_SHA256_RECHECK", "SAME_REQUEST_RETRY", "QUALITY_REPORT_BUILD"], counters: { putAttempts: 0, committedWrites: 0, reuseOrReconciliationCount: 1, overwriteCount: 0, durableCardinality: 0 }, states: { afterFault: "NO_QUALITY_PASS", afterReconciliation: "MEDIA_UNCHANGED", afterRetry: "QUALITY_REPORT_PASS" }, observations: { timeoutMs: 1, timeoutCode: "FFPROBE_QUALITY_PROCESS_TIMEOUT", retryObservationHash: createHash("sha256").update(JSON.stringify(recovered)).digest("hex"), mediaMutationCount: 0, verdictAfterEachFailure: "NOT_PASS", retryVerdict: report.verdict, mediaBytes: bytes.byteLength } }); } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("real pinned ffprobe observes the synthetic MP4 while it stays in quarantine", {
  skip: !enabled || !dockerDirect,
  timeout: 60_000,
}, async () => {
  const bytes = await readFile(new URL("../../docs/evidence/s9-001/template-only.mp4", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "73e5153647f92b381f5dcfc6a5eee63eeae12685a8172ed3b62fce377fa425ac");
  const scratch = await mkdtemp(resolve(tmpdir(), "mpf-m1-b1-probe-"));
  try {
    const inspector = new FfmpegClamAvDirectImageInspector({
      videoProbeEnabled: true,
      runner: new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-s9-006-quality-" }),
      temporaryRoot: scratch,
      clamAv: {
        async checkReadiness() {},
        async scan() { return { status: "CLEAN", engineVersion: "fixture", signaturesVersion: "fixture" }; },
      },
    });
    const observed = await inspector.inspect(bytes);
    assert.deepEqual(observed.videoProbe, {
      schemaVersion: "quarantine-video-probe.v1",
      mimeType: "video/mp4",
      codec: "h264",
      streamIndex: 0,
      width: 1920,
      height: 1080,
      timeBaseNumerator: 1,
      timeBaseDenominator: 90000,
      durationTicks: 90000,
      decodedFrames: 30,
    });
    assert.equal(observed.parserStatus, "INVALID");
    assert.equal(observed.detectedMimeType, null);
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
