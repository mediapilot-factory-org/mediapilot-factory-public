import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";

import { computeSegmentRenderIdentityV1, prepareSegmentManifestV1, SegmentRenderError, type SegmentRenderRequestV1 } from "@mediapilot/application";
import { officialSegmentRenderPolicyV1, officialVideoRenderProfileV1 } from "@mediapilot/domain";
import { recordS9009ScenarioFragment } from "../application/tests/s9-009-result-recorder.js";
import {
  FfmpegSegmentRenderer,
  NodeVideoProcessRunner,
  officialVideoFfmpegRuntimeProofV1,
  PinnedVideoFfmpegDockerRunner,
  videoFfmpegDockerContainerNamePrefixes,
  videoFfmpegOciImage,
  type VideoFfmpegDockerContainerNamePrefix,
  type VideoProcessRunner,
} from "./src/index.js";

import { renderDocumentaryGraphic } from "./src/remotion-documentary-graphic.js";

const enabled = process.env.MEDIAPILOT_VIDEO_REAL_TESTS === "1";
const dockerDirect = process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT === "1";
const ffmpegPath = dockerDirect ? "ffmpeg" : process.env.MEDIAPILOT_VIDEO_FFMPEG_PATH ?? "";
const ffprobePath = dockerDirect ? "ffprobe" : process.env.MEDIAPILOT_VIDEO_FFPROBE_PATH ?? "";
const png = new Uint8Array(await readFile(resolve(import.meta.dirname, "../../docs/evidence/s9-001/reference.png")));
const pngHash = createHash("sha256").update(png).digest("hex");

async function runtimeWorkspace(prefix: string): Promise<string> {
  const cwd = await mkdtemp(`${tmpdir()}${sep}${prefix}`); await mkdir(join(cwd, "input")); await mkdir(join(cwd, "output")); return cwd;
}

function directRunner(containerNamePrefix: VideoFfmpegDockerContainerNamePrefix = videoFfmpegDockerContainerNamePrefixes.smoke): VideoProcessRunner {
  return new PinnedVideoFfmpegDockerRunner({ containerNamePrefix });
}

async function fullRangeJpeg(color = "0x7f3f1f"): Promise<Uint8Array> {
  const cwd = await runtimeWorkspace("mpf-video-full-range-jpeg-");
  const outputPath = join(cwd, "output", "full-range.jpg");
  const processRunner: VideoProcessRunner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  try {
    const generated = await processRunner.run({
      executable: ffmpegPath,
      arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=" + color + ":s=256x256:r=1", "-frames:v", "1", "-pix_fmt", "yuvj420p", "-y", outputPath],
      cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536,
    });
    assert.equal(generated.exitCode, 0, generated.stderr);
    return new Uint8Array(await readFile(outputPath));
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function inspectContainers(cwd: string, filter: string, runningOnly = false): Promise<string> {
  const inspected = await new NodeVideoProcessRunner().run({ executable: "docker", arguments: ["ps", runningOnly ? "-q" : "-aq", "--filter", filter], cwd, timeoutMs: 10_000, maximumCapturedOutputBytes: 16_384 });
  assert.equal(inspected.exitCode, 0, inspected.stderr); return inspected.stdout.trim();
}

async function waitForContainer(cwd: string, prefix: string): Promise<string> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const identifier = await inspectContainers(cwd, `name=${prefix}`, true);
    if (identifier !== "") return identifier.split(/\s+/u)[0]!;
    await new Promise<void>((resolvePromise) => { setTimeout(resolvePromise, 100); });
  }
  throw new Error(`Docker container with prefix ${prefix} did not become observable.`);
}

async function assertNoRuntimeContainers(cwd: string): Promise<void> {
  const deadline = Date.now() + 10_000; let remaining = "";
  while (Date.now() < deadline) {
    const inspected = await new NodeVideoProcessRunner().run({ executable: "docker", arguments: ["ps", "-aq", "--filter", "name=mpf-video-ffmpeg-", "--filter", "name=mpf-video-ffprobe-", "--filter", "name=mpf-video-sha256sum-", "--filter", "name=mpf-video-fc-match-", "--filter", "name=mpf-s9-001-evidence-", "--filter", "name=mpf-s9-001-smoke-", "--filter", "name=mpf-s9-001-crash-"], cwd, timeoutMs: 10_000, maximumCapturedOutputBytes: 16_384 });
    assert.equal(inspected.exitCode, 0, inspected.stderr); remaining = inspected.stdout.trim();
    if (remaining === "") return;
    await new Promise<void>((resolvePromise) => { setTimeout(resolvePromise, 100); });
  }
  assert.equal(remaining, "");
}

function renderer(traceTestFailure = false): FfmpegSegmentRenderer {
  const delegate = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  const runner: VideoProcessRunner = traceTestFailure ? { async run(input) {
    const result = await delegate.run(input);
    if (result.exitCode !== 0) console.error("Storyboard test process failed", result.stderr);
    return result;
  } } : delegate;
  return new FfmpegSegmentRenderer({ ffmpegPath, ffprobePath, runner });
}

function request(input: Readonly<{ kind: "ASSET" | "TEMPLATE_ONLY"; movement?: "STATIC" | "SLOW_ZOOM_IN"; durationMs: number; derivative?: boolean }>): SegmentRenderRequestV1 {
  const frameCount = Math.ceil(input.durationMs * 30 / 1_000);
  const source = input.kind === "ASSET"
    ? { kind: "ASSET" as const, fileName: "reference.png", mediaType: "image/png" as const, assetId: input.derivative ? "derivative" : "asset", assetVersionId: input.derivative ? "derivative-v1" : "asset-v1", assetSha256: pngHash, rightsDecisionId: "rights", rightsDecisionHash: "b".repeat(64), derivativeIdentity: input.derivative ? "asset-derivative.v1:test" : null, derivativeContentHash: input.derivative ? "c".repeat(64) : null, parentAssetVersionId: input.derivative ? "parent-v1" : null, parentAssetSha256: input.derivative ? "d".repeat(64) : null }
    : { kind: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const };
  const movement = input.kind === "TEMPLATE_ONLY" ? "STATIC" as const : input.movement ?? "STATIC";
  const payload = { schemaVersion: "segment-render-request.v1" as const, workspaceId: "smoke-workspace", channelProfileId: "smoke-channel", storyId: "smoke-story", renderPlanId: "smoke-plan", productionRunId: "smoke-run", freezeIdentity: "smoke-freeze", freezeContentHash: "1".repeat(64), validationReportContentHash: "2".repeat(64), sourceRenderPlanContentHash: "3".repeat(64), frozenRenderPlanContentHash: "4".repeat(64), scene: { sceneId: "smoke-scene", position: movement === "SLOW_ZOOM_IN" ? 2 : 1, startMs: 0, endMs: input.durationMs, durationMs: input.durationMs, frameCount, layoutId: null }, source, movement, templateVersionId: "template", templateVersion: "1", templateContentHash: "5".repeat(64), varietyPolicyVersion: "1", varietyPolicyHash: "6".repeat(64), varietyReportContentHash: "7".repeat(64), renderProfileVersion: officialVideoRenderProfileV1.profileVersion, renderProfileContentHash: officialVideoRenderProfileV1.contentHash, segmentPolicyVersion: officialSegmentRenderPolicyV1.policyVersion, segmentPolicyContentHash: officialSegmentRenderPolicyV1.contentHash, runtime: officialVideoFfmpegRuntimeProofV1 };
  return { ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) };
}

test("pinned FFmpeg runtime renders static, movement, derivative, template, and duration boundaries", { skip: !enabled, timeout: 600_000 }, async () => {
  assert.notEqual(ffmpegPath, ""); assert.notEqual(ffprobePath, "");
  const rendererInstance = renderer();
  const cases = [
    { name: "short-static", request: request({ kind: "ASSET", durationMs: 250 }), bytes: png },
    { name: "movement", request: request({ kind: "ASSET", movement: "SLOW_ZOOM_IN", durationMs: 1_000 }), bytes: png },
    { name: "derivative", request: request({ kind: "ASSET", movement: "SLOW_ZOOM_IN", durationMs: 1_000, derivative: true }), bytes: png },
    { name: "template", request: request({ kind: "TEMPLATE_ONLY", durationMs: 1_000 }), bytes: null },
    { name: "long-boundary", request: request({ kind: "TEMPLATE_ONLY", durationMs: 30_000 }), bytes: null },
  ] as const;
  for (const candidate of cases) {
    const rendered = await rendererInstance.render({ request: candidate.request, sourceBytes: candidate.bytes });
    assert.equal(rendered.media.frameCount, candidate.request.scene.frameCount, candidate.name); assert.equal(rendered.media.width, 1920); assert.equal(rendered.media.height, 1080);
    assert.equal(rendered.media.codecName, "h264"); assert.equal(rendered.media.pixelFormat, "yuv420p"); assert.equal(rendered.media.frameRate, "30/1"); assert.equal(rendered.media.audioStreamCount, 0);
  }
});

test("pinned runtime normalizes full-range JPEG assets to published yuv420p", { skip: !enabled, timeout: 180_000 }, async () => {
  const jpeg = await fullRangeJpeg(); const jpegHash = createHash("sha256").update(jpeg).digest("hex");
  const base = request({ kind: "ASSET", movement: "SLOW_ZOOM_IN", durationMs: 4_730 });
  const { renderIdentity: _identity, ...basePayload } = base;
  const source = base.source as Extract<SegmentRenderRequestV1["source"], { kind: "ASSET" }>;
  const changed = {
    ...basePayload,
    scene: { ...base.scene, sceneId: "full-range-jpeg-scene", position: 16 },
    source: { ...source, fileName: "full-range.jpg", mediaType: "image/jpeg" as const, assetSha256: jpegHash },
  };
  const req = { ...changed, renderIdentity: computeSegmentRenderIdentityV1(changed) };
  const rendered = await renderer().render({ request: req, sourceBytes: jpeg });
  assert.equal(rendered.media.pixelFormat, "yuv420p");
});

test("pinned runtime normalizes full-range JPEG assets on the static path", { skip: !enabled, timeout: 180_000 }, async () => {
  const jpeg = await fullRangeJpeg(); const jpegHash = createHash("sha256").update(jpeg).digest("hex");
  const base = request({ kind: "ASSET", movement: "STATIC", durationMs: 4_730 });
  const { renderIdentity: _identity, ...basePayload } = base;
  const source = base.source as Extract<SegmentRenderRequestV1["source"], { kind: "ASSET" }>;
  const changed = {
    ...basePayload,
    scene: { ...base.scene, sceneId: "full-range-jpeg-static-scene", position: 15 },
    source: { ...source, fileName: "full-range.jpg", mediaType: "image/jpeg" as const, assetSha256: jpegHash },
  };
  const req = { ...changed, renderIdentity: computeSegmentRenderIdentityV1(changed) };
  const rendered = await renderer().render({ request: req, sourceBytes: jpeg });
  assert.equal(rendered.media.pixelFormat, "yuv420p");
});

test("pinned runtime is binary and manifest reproducible for the same request", { skip: !enabled, timeout: 300_000 }, async () => {
  const rendererInstance = renderer(); const req = request({ kind: "ASSET", durationMs: 1_000 });
  const first = await rendererInstance.render({ request: req, sourceBytes: png }); const second = await rendererInstance.render({ request: req, sourceBytes: png });
  assert.equal(createHash("sha256").update(first.bytes).digest("hex"), createHash("sha256").update(second.bytes).digest("hex"));
  assert.deepEqual(prepareSegmentManifestV1(req, first), prepareSegmentManifestV1(req, second));
});

test("pinned runtime really displays successive images and every simultaneous panel", { skip: !enabled, timeout: 300_000 }, async () => {
  const images = await Promise.all(["0xff0000", "0x0000ff", "0x00ff00"].map((color) => fullRangeJpeg(color)));
  const base = request({ kind: "ASSET", durationMs: 1_000 });
  if (base.source.kind !== "ASSET") throw new Error("Asset fixture required");
  const primary = base.source;
  const cwd = await runtimeWorkspace("mpf-storyboard-pixels-");
  const runner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  try {
    for (const [layout, count] of [["SUCCESSIVE_SHOTS", 2], ["PANELS_SIMULTANEOUS", 2], ["PANELS_SIMULTANEOUS", 3]] as const) {
      const shots = images.slice(0, count).map((image, index) => ({
        usageSlot: index === 0 ? "primary" : "shot-" + (index + 1),
        durationMs: layout === "PANELS_SIMULTANEOUS" ? 1000 : index === 0 ? 250 : 750,
        cropNormalizedXYWH: [0, 0, 1, 1] as const,
        scaleLabel: index === 0 ? "OBJET" : "DETAIL",
        attribution: "Institutional test fixture " + (index + 1),
        source: { ...primary, fileName: "shot-" + (index + 1) + ".jpg", mediaType: "image/jpeg" as const,
          assetId: "test-image-" + index, assetVersionId: "test-version-" + index,
          assetSha256: createHash("sha256").update(image).digest("hex") },
      }));
      const { renderIdentity: _identity, ...old } = base;
      const payload = { ...old, source: shots[0]!.source,
        storyboard: { layout, shots, manufactureDisclaimer: "Images documentaires illustratives." } };
      const req = { ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) };
      const rendered = await renderer(true).render({ request: req, sourceBytes: images[0]!, storyboardSourceBytes: images.slice(0, count) });
      assert.equal(rendered.media.frameCount, 30);
      const video = join(cwd, "input", "storyboard.mp4");
      await writeFile(video, rendered.bytes);
      for (let index = 0; index < count; index += 1) {
        const pixelFile = join(cwd, "output", "sample-" + index + ".rgb");
        const x = layout === "SUCCESSIVE_SHOTS" ? 960 : Math.round(1920 * (index + 0.5) / count);
        const at = layout === "SUCCESSIVE_SHOTS" && index === 1 ? "0.75" : "0.10";
        const sampled = await runner.run({
          executable: ffmpegPath,
          arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-ss", at, "-i", video,
            "-vf", "crop=32:32:" + (x - 16) + ":484,scale=1:1,format=rgb24",
            "-frames:v", "1", "-f", "rawvideo", "-y", pixelFile],
          cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536,
        });
        assert.equal(sampled.exitCode, 0, sampled.stderr);
        const pixel = await readFile(pixelFile);
        assert.equal(pixel.length, 3);
        const channel = [0, 2, 1][index]!;
        assert(pixel[channel]! > 180 && pixel.every((value, component) => component === channel || value < 70),
          layout + " panel/shot " + index + " must display its real colored image, got " + [...pixel].join(","));
      }
    }
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("pinned runtime refuses a corrupt asset", { skip: !enabled, timeout: 120_000 }, async () => {
  const corrupt = new Uint8Array([1, 2, 3, 4]); const corruptHash = createHash("sha256").update(corrupt).digest("hex");
  const base = request({ kind: "ASSET", durationMs: 250 }); const { renderIdentity: _identity, ...basePayload } = base; const changed = { ...basePayload, source: { ...base.source as Extract<SegmentRenderRequestV1["source"], { kind: "ASSET" }>, assetSha256: corruptHash } }; const req = { ...changed, renderIdentity: computeSegmentRenderIdentityV1(changed) };
  await assert.rejects(() => renderer().render({ request: req, sourceBytes: corrupt }), (error: unknown) => error instanceof SegmentRenderError && ["SEGMENT_RENDER_PROCESS_FAILED", "SEGMENT_RENDER_OUTPUT_INVALID"].includes(error.code));
});

test("pinned runtime output truncated after a real encode is refused before ffprobe", { skip: !enabled, timeout: 120_000 }, async () => {
  const delegate: VideoProcessRunner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  const truncating: VideoProcessRunner = { async run(input) {
    const result = await delegate.run(input);
    const outputPath = input.arguments.at(-1);
    if (input.executable === ffmpegPath && outputPath?.endsWith(`${sep}segment.tmp.mp4`) === true) {
      await rm(outputPath, { force: true });
      await writeFile(outputPath, Buffer.from("truncated-real-ffmpeg-output"));
    }
    return result;
  } };
  const instance = new FfmpegSegmentRenderer({ ffmpegPath, ffprobePath, runner: truncating });
  await assert.rejects(() => instance.render({ request: request({ kind: "ASSET", durationMs: 250 }), sourceBytes: png }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_OUTPUT_INVALID");
});

test("pinned FFmpeg timeout is bounded and terminates its runtime process", { skip: !enabled, timeout: 60_000 }, async () => {
  const cwd = await runtimeWorkspace("mpf-video-real-timeout-");
  const prefix = dockerDirect ? videoFfmpegDockerContainerNamePrefixes.smoke : videoFfmpegDockerContainerNamePrefixes.officialFfmpeg;
  const processRunner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  const running = processRunner.run({
    executable: ffmpegPath,
    arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "nullsrc=s=1920x1080:r=30", "-t", "300", "-f", "null", "-"],
    cwd, timeoutMs: 8_000, maximumCapturedOutputBytes: 65_536,
  });
  void running.catch(() => undefined);
  try {
    await waitForContainer(cwd, prefix);
    await assert.rejects(running, (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_TIMEOUT");
    await assertNoRuntimeContainers(cwd);
  } finally {
    await running.catch(() => undefined);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("pinned runtime input mount is truly read-only and preserves the asset checksum", { skip: !enabled, timeout: 60_000 }, async () => {
  const cwd = await runtimeWorkspace("mpf-video-read-only-"); const inputPath = join(cwd, "input", "reference.png"); const processRunner: VideoProcessRunner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  try {
    await writeFile(inputPath, png); const before = createHash("sha256").update(await readFile(inputPath)).digest("hex");
    const execution = await processRunner.run({ executable: ffmpegPath, arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=16x16", "-frames:v", "1", "-y", inputPath], cwd, timeoutMs: 10_000, maximumCapturedOutputBytes: 65_536 });
    assert.notEqual(execution.exitCode, 0); assert.equal(createHash("sha256").update(await readFile(inputPath)).digest("hex"), before); await assertNoRuntimeContainers(cwd);
  } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("AbortSignal cancels active pinned FFmpeg and leaves no runtime container", { skip: !enabled, timeout: 60_000 }, async () => {
  const cwd = await runtimeWorkspace("mpf-video-real-cancel-");
  const prefix = dockerDirect ? videoFfmpegDockerContainerNamePrefixes.smoke : videoFfmpegDockerContainerNamePrefixes.officialFfmpeg;
  const processRunner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  const controller = new AbortController();
  const running = processRunner.run({
    executable: ffmpegPath,
    arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "nullsrc=s=1920x1080:r=30", "-t", "300", "-f", "null", "-"],
    cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536, signal: controller.signal,
  });
  void running.catch(() => undefined);
  try {
    await waitForContainer(cwd, prefix);
    controller.abort();
    await assert.rejects(running, (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_CANCELLED");
    await assertNoRuntimeContainers(cwd);
  } finally {
    controller.abort();
    await running.catch(() => undefined);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("evidence runner cancellation removes its named container and pinned-image instance", { skip: !enabled || !dockerDirect, timeout: 60_000 }, async () => {
  const cwd = await runtimeWorkspace("mpf-video-evidence-cleanup-");
  const controller = new AbortController();
  const processRunner = directRunner(videoFfmpegDockerContainerNamePrefixes.evidence);
  const running = processRunner.run({
    executable: "ffmpeg",
    arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "nullsrc=s=1920x1080:r=30", "-t", "300", "-f", "null", "-"],
    cwd,
    timeoutMs: 45_000,
    maximumCapturedOutputBytes: 65_536,
    signal: controller.signal,
  });
  void running.catch(() => undefined);
  try {
    await waitForContainer(cwd, videoFfmpegDockerContainerNamePrefixes.evidence);
    controller.abort();
    await assert.rejects(running, (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_CANCELLED");
    assert.equal(await inspectContainers(cwd, `name=${videoFfmpegDockerContainerNamePrefixes.evidence}`), "");
    assert.equal(await inspectContainers(cwd, `ancestor=${videoFfmpegOciImage}`), "");
  } finally {
    controller.abort(); await running.catch(() => undefined);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("an actual abnormal FFmpeg-container termination cleans scratch and a same-identity retry succeeds", { skip: !enabled, timeout: 180_000 }, async () => {
  const root = await mkdtemp(`${tmpdir()}${sep}mpf-video-real-crash-`);
  const crashPrefix = dockerDirect ? videoFfmpegDockerContainerNamePrefixes.crash : videoFfmpegDockerContainerNamePrefixes.officialFfmpeg;
  const delegate: VideoProcessRunner = dockerDirect ? directRunner(crashPrefix) : new NodeVideoProcessRunner();
  const crashing: VideoProcessRunner = { async run(input) {
    const isProof = input.arguments[0] === "-version" || input.arguments[0] === "-hide_banner";
    if (input.executable !== ffmpegPath || isProof) return await delegate.run(input);
    const running = delegate.run({ ...input, arguments: ["-re", ...input.arguments] });
    void running.catch(() => undefined);
    const identifier = await waitForContainer(input.cwd, crashPrefix);
    const killed = await new NodeVideoProcessRunner().run({ executable: "docker", arguments: ["kill", "--signal", "KILL", identifier], cwd: input.cwd, timeoutMs: 10_000, maximumCapturedOutputBytes: 4_096 });
    assert.equal(killed.exitCode, 0, killed.stderr);
    return await running;
  } };
  try {
    const stableRequest = request({ kind: "TEMPLATE_ONLY", durationMs: 1_000 });
    await assert.rejects(() => new FfmpegSegmentRenderer({ ffmpegPath, ffprobePath, temporaryRoot: root, globalLockPath: join(root, "lock"), runner: crashing }).render({ request: stableRequest, sourceBytes: null }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_FAILED");
    const scratchEntriesAfterFault = await readdir(root); assert.deepEqual(scratchEntriesAfterFault, []); await assertNoRuntimeContainers(root);
    const retryRenderer = new FfmpegSegmentRenderer({ ffmpegPath, ffprobePath, temporaryRoot: root, globalLockPath: join(root, "lock"), ...(dockerDirect ? { runner: directRunner() } : {}) });
    const recovered = await retryRenderer.render({ request: stableRequest, sourceBytes: null });
    const replayed = await retryRenderer.render({ request: stableRequest, sourceBytes: null });
    assert.equal(stableRequest.renderIdentity, request({ kind: "TEMPLATE_ONLY", durationMs: 1_000 }).renderIdentity);
    assert.equal(createHash("sha256").update(recovered.bytes).digest("hex"), createHash("sha256").update(replayed.bytes).digest("hex"));
    assert.deepEqual(recovered.media, replayed.media); await assertNoRuntimeContainers(root);
    const beforeManifest = prepareSegmentManifestV1(stableRequest, recovered); const afterManifest = prepareSegmentManifestV1(stableRequest, replayed); const before = { family: "SEGMENT_PROCESS", identity: stableRequest.renderIdentity, contentHash: beforeManifest.contentHash, objectStorageKey: null, checksum: beforeManifest.outputSha256, idempotencyKey: stableRequest.renderIdentity }; const after = { family: "SEGMENT_PROCESS", identity: stableRequest.renderIdentity, contentHash: afterManifest.contentHash, objectStorageKey: null, checksum: afterManifest.outputSha256, idempotencyKey: stableRequest.renderIdentity };
    await recordS9009ScenarioFragment({ scenarioId: "S9-009-001", sourceId: "segment-real-kill", sourceHarness: "packages/video-ffmpeg/ffmpeg-segment-renderer.smoke.test.ts", requestAuthority: before, authorityBefore: before, authorityAfter: after, fault: { type: "PROCESS_KILL", observed: "DOCKER_CONTAINER_SIGKILL_DURING_FFMPEG" }, result: { kind: "PROCESS", observed: "PROCESS_FAILED_SCRATCH_CLEANED_SAME_REQUEST_RETRY_REPRODUCED", classification: "TRANSIENT" }, reconciliationOperations: ["SCRATCH_LIST", "RUNTIME_CONTAINER_LIST", "SAME_REQUEST_RETRY"], counters: { putAttempts: 0, committedWrites: 0, reuseOrReconciliationCount: 1, overwriteCount: 0, durableCardinality: 0 }, states: { afterFault: "NO_READY_RESULT", afterReconciliation: "SCRATCH_AND_RUNTIME_ABSENT", afterRetry: "EXACT_PROCESS_OUTPUT_REPRODUCED" }, observations: { injectedSignal: "SIGKILL", scratchEntriesAfterFault, orphanRuntimeContainers: 0, outputBytes: recovered.bytes.byteLength, mediaFrameCount: recovered.media.frameCount } });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("pinned runtime pans a document photograph between exact frames", { skip: !enabled, timeout: 180_000 }, async () => {
  const cwd = await runtimeWorkspace("mpf-storyboard-pan-");
  const runner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  try {
    const photograph = join(cwd, "output", "pan-input.png");
    const generated = await runner.run({
      executable: ffmpegPath,
      arguments: ["-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
        "color=red:s=944x380:r=1,drawbox=x=472:y=0:w=472:h=380:color=blue:t=fill",
        "-frames:v", "1", "-threads", "1", "-y", photograph],
      cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536,
    });
    assert.equal(generated.exitCode, 0, generated.stderr);
    const image = new Uint8Array(await readFile(photograph));
    const { renderIdentity: _identity, ...base } = request({ kind: "ASSET", durationMs: 1_000 });
    if (base.source.kind !== "ASSET") throw new Error("Asset fixture required");
    const source = { ...base.source, fileName: "shot-1.png", assetSha256: createHash("sha256").update(image).digest("hex") };
    const payload = { ...base, source, storyboard: {
      layout: "SUCCESSIVE_SHOTS" as const, manufactureDisclaimer: null,
      shots: [{
        usageSlot: "primary", durationMs: 1_000, cropNormalizedXYWH: [0, 0, 1, 1] as const,
        scaleLabel: null, attribution: "Synthetic camera test source", source,
        motion: {
          schemaVersion: "documentary-shot-motion.v1" as const,
          start: { zoom: 1.6, focusX: 0, focusY: 0.5 },
          end: { zoom: 1.6, focusX: 1, focusY: 0.5 },
        },
      }],
    } };
    const rendered = await renderer(true).render({
      request: { ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) },
      sourceBytes: image, storyboardSourceBytes: [image],
    });
    assert.equal(rendered.media.frameCount, 30);
    const video = join(cwd, "input", "pan.mp4");
    await writeFile(video, rendered.bytes);
    for (const [time, dominant] of [["0.00", 0], ["0.93", 2]] as const) {
      const sample = join(cwd, "output", "sample-" + dominant + ".rgb");
      const sampled = await runner.run({
        executable: ffmpegPath,
        arguments: ["-nostdin", "-loglevel", "error", "-ss", time, "-i", video,
          "-vf", "crop=32:32:944:484,scale=1:1,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-y", sample],
        cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536,
      });
      assert.equal(sampled.exitCode, 0, sampled.stderr);
      const pixel = await readFile(sample);
      assert.equal(pixel.length, 3);
      assert(pixel[dominant]! > 175 && pixel.every((value, channel) => channel === dominant || value < 75),
        "The camera must move from the left red region to the right blue region, got " + [...pixel].join(","));
    }
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const documentaryChromium = process.env.MEDIAPILOT_REMOTION_CHROMIUM_PATH;
test("renders animated Remotion graphics inside the pinned FFmpeg production segment", {
  skip: !enabled || documentaryChromium === undefined, timeout: 240_000,
}, async () => {
  const photograph = await fullRangeJpeg("0xff0000");
  const { renderIdentity: _identity, ...base } = request({ kind: "ASSET", durationMs: 1_000 });
  if (base.source.kind !== "ASSET") throw new Error("Asset fixture required");
  const source = { ...base.source, fileName: "shot-1.jpg", mediaType: "image/jpeg" as const,
    assetSha256: createHash("sha256").update(photograph).digest("hex") };
  const payload = { ...base, source, storyboard: {
    layout: "SUCCESSIVE_SHOTS" as const, manufactureDisclaimer: null,
    shots: [{ usageSlot: "primary", durationMs: 1_000, cropNormalizedXYWH: [0, 0, 1, 1] as const,
      scaleLabel: null, attribution: "Synthetic proof archive", source }],
    graphic: { schemaVersion: "documentary-graphic.remotion-4.0.548.v1" as const, family: "TIMELINE" as const,
      title: "L’alarme 1202", items: [{ label: "1969", detail: "Descente d’Apollo 11" }, { label: "1202", detail: "Tâches prioritaires" }] },
  } };
  const rendered = await renderer(true).render({ request: { ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) },
    sourceBytes: photograph, storyboardSourceBytes: [photograph] });
  assert.equal(rendered.media.frameCount, 30);
  assert.equal(rendered.media.width, 1920);
  assert.equal(rendered.media.height, 1080);
  const cwd = await runtimeWorkspace("mpf-remotion-pixels-");
  try {
    const video = join(cwd, "input", "graphic-qualification.mp4");
    await writeFile(video, rendered.bytes);
    const runner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
    const samples = [];
    for (const [index, time] of ["0.00", "0.93"].entries()) {
      const sample = join(cwd, "output", "graphic-pixel-" + index + ".rgb");
      const sampled = await runner.run({ executable: ffmpegPath,
        arguments: ["-nostdin", "-loglevel", "error", "-ss", time, "-i", video,
          "-vf", "crop=4:4:1500:910,scale=1:1,format=rgb24", "-frames:v", "1",
          "-f", "rawvideo", "-y", sample],
        cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536,
      });
      assert.equal(sampled.exitCode, 0, sampled.stderr);
      const pixel = await readFile(sample);
      assert.equal(pixel.length, 3);
      samples.push([...pixel]);
    }
    const [opening, closing] = samples;
    assert(opening && opening.every((value) => value < 120), "The progress rail starts dark: " + JSON.stringify(opening));
    assert(closing && closing[0]! > 200 && closing[1]! > 135 && closing[2]! < 140, "The progress rail ends golden: " + JSON.stringify(closing));
    const evidenceDirectory = process.env.MEDIAPILOT_REMOTION_EVIDENCE_DIRECTORY;
    if (evidenceDirectory) {
      await mkdir(evidenceDirectory, { recursive: true });
      await writeFile(join(evidenceDirectory, "graphic-qualification.mp4"), rendered.bytes);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test("keeps all documentary timeline cards above the progress rail at the text limits", {
  skip: !enabled || documentaryChromium === undefined, timeout: 120_000,
}, async () => {
  const cwd = await runtimeWorkspace("mpf-remotion-layout-");
  try {
    await renderDocumentaryGraphic({
      schemaVersion: "documentary-graphic.remotion-4.0.548.v1", family: "TIMELINE", title: "W".repeat(64),
      items: Array.from({ length: 3 }, () => ({ label: "W".repeat(16), detail: "W".repeat(74) })),
    }, 1, join(cwd, "input"), documentaryChromium);

    const png = join(cwd, "input", "documentary-graphic-0000.png");
    const pixels = join(cwd, "output", "graphic-card-borders.rgb");
    const runner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
    const extracted = await runner.run({
      executable: ffmpegPath,
      arguments: ["-nostdin", "-loglevel", "error", "-i", png, "-vf", "crop=2:370:34:0,format=rgb24",
        "-frames:v", "1", "-f", "rawvideo", "-y", pixels],
      cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536,
    });
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    const column = await readFile(pixels);
    assert.equal(column.length, 2 * 370 * 3);
    let bars = 0;
    let lastBorderRow = 0;
    let previousRowHasBorder = false;
    for (let row = 0; row < 370; row += 1) {
      const offset = row * 6 + 3;
      const hasBorder = column[offset]! > 170 && column[offset + 1]! > 130 && column[offset + 2]! < 130;
      if (hasBorder && !previousRowHasBorder) bars += 1;
      if (hasBorder) lastBorderRow = row;
      previousRowHasBorder = hasBorder;
    }
    assert.equal(bars, 3, "All three card borders must be visible.");
    assert(lastBorderRow <= 357, "The last card must leave at least 13 pixels before the progress rail.");
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("fades through black between successive photographs without losing frames or credits", {
  skip: !enabled, timeout: 240_000,
}, async () => {
  const images = [await fullRangeJpeg("0xff0000"), await fullRangeJpeg("0x0000ff")];
  const { renderIdentity: _identity, ...base } = request({ kind: "ASSET", durationMs: 1_000 });
  const asset = base.source;
  if (asset.kind !== "ASSET") throw new Error("Asset fixture required");
  const shots = images.map((bytes, index) => ({
    usageSlot: index === 0 ? "primary" : "shot-2", durationMs: 500, cropNormalizedXYWH: [0, 0, 1, 1] as const,
    scaleLabel: null, attribution: "Synthetic credit " + (index + 1),
    source: { ...asset, fileName: "shot-" + (index + 1) + ".jpg", mediaType: "image/jpeg" as const,
      assetSha256: createHash("sha256").update(bytes).digest("hex") },
  }));
  const storyboard = { layout: "SUCCESSIVE_SHOTS" as const, manufactureDisclaimer: null, shots };
  const payload = { ...base, source: shots[0]!.source,
    storyboard: { ...storyboard, photoTransition: "FADE_THROUGH_BLACK" as const } };
  const renderIdentity = computeSegmentRenderIdentityV1(payload);
  assert.notEqual(renderIdentity, computeSegmentRenderIdentityV1({ ...payload, storyboard }));
  const rendered = await renderer(true).render({ request: { ...payload, renderIdentity },
    sourceBytes: images[0]!, storyboardSourceBytes: images });
  assert.equal(rendered.media.frameCount, 30);
  const cwd = await runtimeWorkspace("mpf-photo-fade-pixels-");
  try {
    const video = join(cwd, "input", "fade.mp4");
    await writeFile(video, rendered.bytes);
    const runner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
    async function pixels(name: string, filter: string): Promise<Buffer> {
      const output = join(cwd, "output", name);
      const result = await runner.run({ executable: ffmpegPath,
        arguments: ["-nostdin", "-loglevel", "error", "-i", video, "-vf", filter, "-fps_mode", "vfr", "-f", "rawvideo", "-y", output],
        cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536 });
      assert.equal(result.exitCode, 0, result.stderr);
      return readFile(output);
    }
    const centers = await pixels("centers.rgb",
      "select='eq(n,0)+eq(n,14)+eq(n,15)+eq(n,29)',crop=32:32:944:508,scale=1:1,format=rgb24");
    assert.equal(centers.length, 12);
    assert(centers[0]! > 175 && centers[1]! < 75 && centers[2]! < 75);
    assert(centers.subarray(3, 9).every((channel) => channel < 15));
    assert(centers[9]! < 75 && centers[10]! < 75 && centers[11]! > 175);
    const credits = await pixels("credits.rgb", "select='eq(n,14)+eq(n,15)',crop=720:52:600:16,format=rgb24");
    const creditFrameBytes = 720 * 52 * 3;
    assert.equal(credits.length, 2 * creditFrameBytes);
    for (const credit of [credits.subarray(0, creditFrameBytes), credits.subarray(creditFrameBytes)]) {
      assert(credit.filter((channel) => channel > 230).length > 500, "Both credits must remain visible over black.");
    }
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("renders only the approved moving archive interval with a visible credit and silent output", { skip: !enabled, timeout: 240_000 }, async () => {
  const cwd = await runtimeWorkspace("mpf-archive-video-segment-");
  const runner = dockerDirect ? directRunner() : new NodeVideoProcessRunner();
  try {
    const fixture = join(cwd, "output", "synthetic-archive.mp4");
    const generated = await runner.run({ executable: ffmpegPath, arguments: ["-nostdin", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=red:s=256x256:r=30:d=3,drawbox=color=blue:t=fill:enable='between(t,1.30,1.60)'",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
      "-threads", "1", "-movflags", "+faststart", "-y", fixture], cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536 });
    assert.equal(generated.exitCode, 0, generated.stderr);
    const bytes = await readFile(fixture);
    const { renderIdentity: _identity, ...base } = request({ kind: "ASSET", durationMs: 1_000 });
    if (base.source.kind !== "ASSET") throw new Error("Asset fixture required");
    const source = { ...base.source, fileName: "shot-1.mp4", mediaType: "video/mp4" as const,
      assetSha256: createHash("sha256").update(bytes).digest("hex") };
    const shot = { usageSlot: "primary", durationMs: 1_000, videoInterval: { startMs: 800, endMs: 1_800 },
      cropNormalizedXYWH: [0,0,1,1] as const, scaleLabel: null, attribution: "Synthetic archive credit", source };
    const payload = { ...base, source, storyboard: { layout: "SUCCESSIVE_SHOTS" as const, manufactureDisclaimer: null, shots: [shot] } };
    const rendered = await renderer(true).render({ request: { ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) },
      sourceBytes: bytes, storyboardSourceBytes: [bytes] });
    assert.equal(rendered.media.frameCount, 30);
    assert.equal(rendered.media.audioStreamCount, 0);
    const video = join(cwd, "input", "archive-segment.mp4");
    await writeFile(video, rendered.bytes);
    async function readPixels(name: string, filter: string): Promise<Buffer> {
      const output = join(cwd, "output", name);
      const sampled = await runner.run({ executable: ffmpegPath, arguments: ["-nostdin", "-loglevel", "error", "-i", video,
        "-vf", filter, "-fps_mode", "vfr", "-f", "rawvideo", "-y", output], cwd, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536 });
      assert.equal(sampled.exitCode, 0, sampled.stderr);
      return readFile(output);
    }
    const rgb = await readPixels("archive-colors.rgb", "select='eq(n,0)+eq(n,18)+eq(n,29)',crop=32:32:944:508,scale=1:1,format=rgb24");
    assert.equal(rgb.length, 9);
    for (const [index, dominant] of [0,2,0].entries()) {
      const pixel = rgb.subarray(index * 3, index * 3 + 3);
      assert(pixel[dominant]! > 175 && pixel.every((value, channel) => channel === dominant || value < 75),
        "The approved interval must preserve the red/blue/red motion at the measured frames.");
    }
    const credits = await readPixels("archive-credit.rgb", "select='eq(n,0)+eq(n,29)',crop=720:52:600:16,format=rgb24");
    const creditBytes = 720 * 52 * 3;
    assert.equal(credits.length, 2 * creditBytes);
    for (const frame of [credits.subarray(0, creditBytes), credits.subarray(creditBytes)]) {
      assert(frame.filter((value) => value > 230).length > 500, "The archive credit must be visible at both boundaries.");
    }
  } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
