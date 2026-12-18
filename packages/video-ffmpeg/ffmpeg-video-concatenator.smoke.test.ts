import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ConcatenateVideoMaster, VideoConcatError, rehydrateVideoMasterManifestV1, type VideoConcatenator } from "@mediapilot/application";
import { FfmpegVideoConcatenator, NodeVideoProcessRunner, PinnedVideoFfmpegDockerRunner, officialVideoFfmpegRuntimeProofV1, videoFfmpegDockerContainerNamePrefixes, type VideoProcessRunner } from "./src/index.js";
import { S9003MemoryStore, createS9003FixtureV1, renderS9003SegmentsV1 } from "./s9-003-fixture.js";
import { recordS9009ScenarioFragment } from "../application/tests/s9-009-result-recorder.js";

const enabled = process.env.MEDIAPILOT_VIDEO_REAL_TESTS === "1";
const dockerDirect = process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT === "1";
const ffmpegPath = dockerDirect ? "ffmpeg" : process.env.MEDIAPILOT_VIDEO_FFMPEG_PATH ?? "";
const ffprobePath = dockerDirect ? "ffprobe" : process.env.MEDIAPILOT_VIDEO_FFPROBE_PATH ?? "";
const normalRunner = (): VideoProcessRunner => dockerDirect ? new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-s9-003-smoke-" }) : new NodeVideoProcessRunner();

test("real pinned output belongs to the worker and can be promoted and sealed", { skip: !enabled || !dockerDirect, timeout: 60_000 }, async () => {
  assert.notEqual(process.geteuid!(), 0, "Ownership qualification requires a real non-root worker.");
  const root = await mkdtemp(join(tmpdir(), "mpf-concat-ownership-"));
  try {
    await mkdir(join(root, "input"), { mode: 0o700 });
    await mkdir(join(root, "output"), { mode: 0o700 });
    const temporary = join(root, "output", "master.tmp.mp4");
    const final = join(root, "output", "master.mp4");
    const execution = await normalRunner().run({ executable: ffmpegPath, arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=30", "-frames:v", "1", "-an", "-c:v", "libx264", "-threads", "1", "-y", temporary], cwd: root, timeoutMs: 30_000, maximumCapturedOutputBytes: 4_096 });
    assert.equal(execution.exitCode, 0, execution.stderr);
    const created = await stat(temporary);
    assert.equal(created.uid, process.geteuid!());
    assert.equal(created.gid, process.getegid!());
    assert(created.size > 0);
    await rename(temporary, final);
    await chmod(final, 0o400);
    assert.equal((await stat(final)).mode & 0o777, 0o400);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
async function waitForContainer(cwd: string, prefix: string): Promise<string> { const inspect = new NodeVideoProcessRunner(); const deadline = Date.now() + 30_000; while (Date.now() < deadline) { const result = await inspect.run({ executable: "docker", arguments: ["ps", "-aq", "--filter", `name=${prefix}`], cwd, timeoutMs: 10_000, maximumCapturedOutputBytes: 16_384 }); assert.equal(result.exitCode, 0, result.stderr); if (result.stdout.trim() !== "") return result.stdout.trim().split(/\s+/u)[0]!; await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 50)); } throw new Error("Concat runtime container was not observable."); }

test("real three-scene flow renders, concatenates, promotes and rereads one measured master", { skip: !enabled || !dockerDirect, timeout: 600_000 }, async () => {
  const runner = normalRunner(); const fixture = createS9003FixtureV1(); const segments = await renderS9003SegmentsV1(runner, ffmpegPath, ffprobePath); const adapter = new FfmpegVideoConcatenator({ ffmpegPath, ffprobePath, runner }); let concatCalls = 0; const counting: VideoConcatenator = { async concatenate(input) { concatCalls += 1; return await adapter.concatenate(input); } }; const store = new S9003MemoryStore(); const useCase = new ConcatenateVideoMaster(counting, store); const request = { freeze: fixture.freeze, validationReport: fixture.report, segments: [segments[2]!, segments[0]!, segments[1]!], runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash };
  const created = await useCase.execute(request); const reused = await useCase.execute(request); const restored = rehydrateVideoMasterManifestV1(JSON.parse(JSON.stringify(reused.manifest)), {
    identity: reused.masterIdentity,
    sha256: reused.manifest.outputSha256,
    sizeBytes: reused.manifest.outputBytes,
  });
  assert.equal(created.outcome, "CREATED"); assert.equal(reused.outcome, "REUSED"); assert.equal(concatCalls, 1); assert.equal(store.objects.size, 2); assert.deepEqual(created.masterIdentity.segments.map((segment) => segment.position), [1, 2, 3]); assert.equal(restored.contentHash, created.manifest.contentHash); assert.equal(created.mediaObjectKey, reused.mediaObjectKey); assert.equal(created.manifestObjectKey, reused.manifestObjectKey); assert.equal(created.manifest.media.durationMs, 3_000); assert.equal(created.manifest.media.frameCount, 90); assert.equal(created.manifest.media.audioStreamCount, 0); assert.equal(created.manifest.media.startTimeMs, 0); assert.equal(created.manifest.media.timeline.packetDtsMonotonic, true); assert.equal(created.manifest.media.timeline.presentationContinuous, true); assert.deepEqual(created.manifest.media.timeline.boundaries.map((boundary) => [boundary.expectedCumulativeFrame, boundary.expectedTimestampTicks, boundary.deviationTicks, boundary.verdict]), [[30, 90_000, 0, "PASS"], [60, 180_000, 0, "PASS"]]); assert((store.objects.get(created.mediaObjectKey)?.bytes.byteLength ?? 0) > 1_000);
});

test("a real concat process killed mid-run leaves no master and recovers under the same identity", { skip: !enabled || !dockerDirect, timeout: 600_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-s9-009-concat-")); const fixture = createS9003FixtureV1(); const runner = normalRunner(); const segments = await renderS9003SegmentsV1(runner, ffmpegPath, ffprobePath); const crashPrefix = dockerDirect ? videoFfmpegDockerContainerNamePrefixes.crash : videoFfmpegDockerContainerNamePrefixes.officialFfmpeg; const delegate: VideoProcessRunner = dockerDirect ? new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: crashPrefix }) : new NodeVideoProcessRunner(); let injected = false;
  const killing: VideoProcessRunner = { async run(input) { const isConcat = input.executable === ffmpegPath && input.arguments.includes("concat"); if (!isConcat || injected) return await delegate.run(input); injected = true; const running = delegate.run({ ...input, arguments: ["-re", ...input.arguments] }); void running.catch(() => undefined); const identifier = await waitForContainer(input.cwd, crashPrefix); const killed = await new NodeVideoProcessRunner().run({ executable: "docker", arguments: ["kill", "--signal", "KILL", identifier], cwd: input.cwd, timeoutMs: 10_000, maximumCapturedOutputBytes: 4_096 }); assert.equal(killed.exitCode, 0, killed.stderr); return await running; } };
  try {
    const request = { freeze: fixture.freeze, validationReport: fixture.report, segments, runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash }; const store = new S9003MemoryStore();
    await assert.rejects(() => new ConcatenateVideoMaster(new FfmpegVideoConcatenator({ ffmpegPath, ffprobePath, runner: killing, temporaryRoot: root, globalLockPath: join(root, "lock") }), store).execute(request), (error: unknown) => error instanceof VideoConcatError && error.code === "VIDEO_CONCAT_PROCESS_FAILED"); assert.equal(store.objects.size, 0);
    const useCase = new ConcatenateVideoMaster(new FfmpegVideoConcatenator({ ffmpegPath, ffprobePath, runner: normalRunner(), temporaryRoot: root, globalLockPath: join(root, "lock") }), store); const recovered = await useCase.execute(request); const reused = await useCase.execute(request);
    assert.equal(recovered.outcome, "CREATED"); assert.equal(reused.outcome, "REUSED"); assert.equal(recovered.masterIdentity.identity, reused.masterIdentity.identity); assert.equal(recovered.manifest.contentHash, reused.manifest.contentHash); assert.equal(recovered.mediaObjectKey, reused.mediaObjectKey); assert.equal(store.objects.size, 2);
    const before = { family: "VIDEO_MASTER", identity: recovered.masterIdentity.identity, contentHash: recovered.manifest.contentHash, objectStorageKey: recovered.mediaObjectKey, checksum: recovered.manifest.outputSha256, idempotencyKey: recovered.masterIdentity.identity }; const after = { family: "VIDEO_MASTER", identity: reused.masterIdentity.identity, contentHash: reused.manifest.contentHash, objectStorageKey: reused.mediaObjectKey, checksum: reused.manifest.outputSha256, idempotencyKey: reused.masterIdentity.identity };
    await recordS9009ScenarioFragment({ scenarioId: "S9-009-007", sourceId: "video-master-real-kill", sourceHarness: "packages/video-ffmpeg/ffmpeg-video-concatenator.smoke.test.ts", requestAuthority: before, authorityBefore: before, authorityAfter: after, fault: { type: "PROCESS_KILL", observed: "DOCKER_CONTAINER_SIGKILL_DURING_CONCAT" }, result: { kind: "PROCESS", observed: "PROCESS_FAILED_NO_MASTER_THEN_SAME_IDENTITY_RECOVERED", classification: "TRANSIENT" }, reconciliationOperations: ["HEAD_MEDIA_ABSENT", "HEAD_MANIFEST_ABSENT", "RETRY_CONCAT", "GET_EXACT_PAIR"], counters: { putAttempts: store.putAttempts, committedWrites: store.committedWrites, reuseOrReconciliationCount: store.reuseCount + 1, overwriteCount: store.overwrites, durableCardinality: store.objects.size / 2 }, states: { afterFault: "NO_MASTER_OBJECT", afterReconciliation: "ABSENCE_PROVED", afterRetry: "VERIFIED_MASTER_REUSED" }, observations: { injectedSignal: "SIGKILL", processKilled: injected, objectCountAfterFault: 0, objectCountAfterRetry: store.objects.size, mediaBytes: store.objects.get(recovered.mediaObjectKey)!.bytes.byteLength, manifestObjectKey: recovered.manifestObjectKey, renderPlanFreezeHash: fixture.freeze.freezeContentHash, orphanRuntimeContainers: 0 } });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
