import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { computeSegmentRenderIdentityV1, rehydrateSegmentRenderRequestV1, SegmentRenderError, type SegmentRenderRequestV1 } from "@mediapilot/application";
import { officialSegmentRenderPolicyV1, officialVideoRenderProfileV1 } from "@mediapilot/domain";
import { buildSegmentFfmpegArgumentsV1, FfmpegSegmentRenderer, NodeVideoProcessRunner, officialVideoFfmpegRuntimeProofV1, officialVideoFfmpegRuntimeReportV1, parseSegmentFfprobeJsonV1, videoFfmpegRuntimeProofOutputs, type VideoProcessRunner } from "./src/index.js";

const evidenceDirectory = resolve(import.meta.dirname, "../../docs/evidence/s9-001");
const s9ExitEvidenceDirectory = resolve(import.meta.dirname, "../../docs/evidence/s9-exit");
const runtimeProofFixtures = new Map(await Promise.all(videoFfmpegRuntimeProofOutputs.map(async (proof) => [proof.name, await readFile(resolve(evidenceDirectory, `runtime-proof-${proof.name}.txt`), "utf8")] as const)));

function runtimeProofExecution(input: Parameters<VideoProcessRunner["run"]>[0], divergentCapability: string | null = null) {
  const executable = input.executable.includes("probe") ? "ffprobe" : "ffmpeg";
  const proof = videoFfmpegRuntimeProofOutputs.find((candidate) => candidate.executable === executable && candidate.arguments.length === input.arguments.length && candidate.arguments.every((argument, index) => argument === input.arguments[index]));
  if (proof === undefined) return null;
  const output = runtimeProofFixtures.get(proof.name)!;
  return { exitCode: 0, stdout: proof.name === divergentCapability ? `${output}divergent-capability\n` : output, stderr: "" };
}

function request(kind: "ASSET" | "TEMPLATE_ONLY" = "ASSET", movement: "STATIC" | "SLOW_ZOOM_IN" = "STATIC"): SegmentRenderRequestV1 {
  const source = kind === "ASSET"
    ? { kind: "ASSET" as const, fileName: "input.png", mediaType: "image/png" as const, assetId: "asset", assetVersionId: "asset-v1", assetSha256: "a".repeat(64), rightsDecisionId: "rights", rightsDecisionHash: "b".repeat(64), derivativeIdentity: null, derivativeContentHash: null, parentAssetVersionId: null, parentAssetSha256: null }
    : { kind: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const };
  const payload = { schemaVersion: "segment-render-request.v1" as const, workspaceId: "workspace", channelProfileId: "channel", storyId: "story", renderPlanId: "plan", productionRunId: "run", freezeIdentity: "freeze", freezeContentHash: "1".repeat(64), validationReportContentHash: "2".repeat(64), sourceRenderPlanContentHash: "3".repeat(64), frozenRenderPlanContentHash: "4".repeat(64), scene: { sceneId: "scene", position: movement === "SLOW_ZOOM_IN" ? 2 : 1, startMs: 0, endMs: 1000, durationMs: 1000, frameCount: 30, layoutId: null }, source, movement, templateVersionId: "template", templateVersion: "1", templateContentHash: "5".repeat(64), varietyPolicyVersion: "1", varietyPolicyHash: "6".repeat(64), varietyReportContentHash: "7".repeat(64), renderProfileVersion: officialVideoRenderProfileV1.profileVersion, renderProfileContentHash: officialVideoRenderProfileV1.contentHash, segmentPolicyVersion: officialSegmentRenderPolicyV1.policyVersion, segmentPolicyContentHash: officialSegmentRenderPolicyV1.contentHash, runtime: officialVideoFfmpegRuntimeProofV1 };
  return { ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) };
}
function probe(frameCount = 30): string { return JSON.stringify({ streams: [{ codec_name: "h264", profile: "High", codec_type: "video", width: 1920, height: 1080, pix_fmt: "yuv420p", level: 40, r_frame_rate: "30/1", avg_frame_rate: "30/1", time_base: "1/90000", duration: (frameCount / 30).toFixed(6), nb_read_frames: String(frameCount) }], format: { duration: (frameCount / 30).toFixed(6) } }); }

test("publishes an immutable digest-pinned FFmpeg 8.1 runtime report", () => {
  assert.equal(officialVideoFfmpegRuntimeProofV1.ffmpegVersion, "8.1"); assert.match(officialVideoFfmpegRuntimeProofV1.imageReference, /@sha256:[0-9a-f]{64}$/u);
  assert.equal(officialVideoFfmpegRuntimeProofV1.platform, "linux"); assert.equal(officialVideoFfmpegRuntimeProofV1.architecture, "amd64");
  assert.equal(officialVideoFfmpegRuntimeProofV1.reportHash, officialVideoFfmpegRuntimeReportV1.contentHash); assert(Object.isFrozen(officialVideoFfmpegRuntimeReportV1.proofCommands));
});

test("builds deterministic allowlisted commands and never asks for a shell", () => {
  const workspace = process.platform === "win32" ? "C:\\scratch" : "/scratch"; const input = join(workspace, "input", "input.png"); const output = join(workspace, "output", "segment.tmp.mp4");
  const first = buildSegmentFfmpegArgumentsV1(request(), workspace, input, output); const second = buildSegmentFfmpegArgumentsV1(request(), workspace, input, output);
  assert.deepEqual(first, second); assert(first.includes("libx264")); assert(first.includes("+bitexact")); assert(first.includes("90000")); assert(!first.some((argument) => argument.includes(";")));
  assert.match(NodeVideoProcessRunner.prototype.run.toString(), /shell:\s*false/u);
  const moving = buildSegmentFfmpegArgumentsV1(request("ASSET", "SLOW_ZOOM_IN"), workspace, input, output); assert(moving.some((argument) => argument.includes("zoompan=")));
  assert(moving.some((argument) => argument.includes("1.00+") && argument.includes("*on,1.08")));
  const template = buildSegmentFfmpegArgumentsV1(request("TEMPLATE_ONLY"), workspace, null, output); assert(template.includes("lavfi")); assert(template.some((argument) => argument.includes("color=c=0x101820")));
  for (const arguments_ of [first, moving, template]) {
    const cpuFlagIndices = arguments_.flatMap((argument, index) => argument === "-cpuflags" ? [index] : []);
    assert.deepEqual(cpuFlagIndices, [4]); assert.equal(arguments_[cpuFlagIndices[0]! + 1], "mmx2"); assert(cpuFlagIndices[0]! < arguments_.indexOf("-i"));
    const x264OptionIndices = arguments_.flatMap((argument, index) => argument === "-x264opts" ? [index] : []);
    assert.deepEqual(x264OptionIndices, [arguments_.indexOf("libx264") + 1]); assert.equal(arguments_[x264OptionIndices[0]! + 1], "asm=1007");
  }
  assert(!buildSegmentFfmpegArgumentsV1.toString().includes("process.env"));
});

test("keeps the published runtime report and historical S9 render identity unchanged", async () => {
  const historical = JSON.parse(await readFile(resolve(s9ExitEvidenceDirectory, "s9-001-movement-run.json"), "utf8")) as { segments: Array<{ request: unknown }> };
  const movement = rehydrateSegmentRenderRequestV1(historical.segments[1]!.request); const { renderIdentity, ...payload } = movement;
  assert.equal(officialVideoFfmpegRuntimeReportV1.runtimeVersion, "mediapilot.video-ffmpeg.8.1-ubuntu2404-amd64.v1");
  assert.equal(officialVideoFfmpegRuntimeReportV1.contentHash, "555aafed4f9353f2b264d8c602da4ee8255fcb3429255093fff7e373f2d71d30");
  assert.equal(movement.renderIdentity, "segment-render.v1:e50bd0e33a54cd33a590e035e7457ec0715462d22529e9cc8b438d038f5a1106");
  assert.equal(computeSegmentRenderIdentityV1(payload), renderIdentity);
  assert.equal(movement.runtime.reportHash, officialVideoFfmpegRuntimeReportV1.contentHash);
  assert.equal(movement.renderProfileContentHash, officialVideoRenderProfileV1.contentHash); assert.equal(movement.segmentPolicyContentHash, officialSegmentRenderPolicyV1.contentHash);
});

test("renders storyboard cuts and panels with every authorized input", () => {
  const workspace = process.platform === "win32" ? "C:\\scratch" : "/scratch";
  const output = join(workspace, "output", "segment.tmp.mp4");
  const { renderIdentity: _identity, ...base } = request();
  assert.equal(base.source.kind, "ASSET");
  if (base.source.kind !== "ASSET") throw new Error("Fixture must carry an asset");
  const first = { ...base.source, fileName: "shot-1.png" };
  const second = { ...base.source, fileName: "shot-2.png", assetVersionId: "second-v1", assetSha256: "c".repeat(64) };
  const sources = [first, second].map(({ fileName }) => join(workspace, "input", fileName));
  const shots = [
    { usageSlot: "primary", durationMs: 250, cropNormalizedXYWH: [0, 0, 1, 1] as const, scaleLabel: null, attribution: "First source", source: first },
    { usageSlot: "shot-2", durationMs: 750, cropNormalizedXYWH: [0.1, 0.2, 0.8, 0.6] as const, scaleLabel: "DETAIL", attribution: "Second source", source: second },
  ];
  const make = (layout: "SUCCESSIVE_SHOTS" | "PANELS_SIMULTANEOUS") => {
    const payload = { ...base, source: first, storyboard: { layout, shots: layout === "SUCCESSIVE_SHOTS" ? shots : shots.map((shot) => ({ ...shot, durationMs: 1000 })), manufactureDisclaimer: null } };
    return rehydrateSegmentRenderRequestV1({ ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) });
  };
  const successive = buildSegmentFfmpegArgumentsV1(make("SUCCESSIVE_SHOTS"), workspace, sources, output);
  assert.equal(successive.filter((argument) => argument === "-i").length, 2);
  assert(successive.some((argument) => argument.includes("concat=n=2") && argument.includes("trim=end_frame=8") && argument.includes("trim=end_frame=22")));
  const simultaneous = buildSegmentFfmpegArgumentsV1(make("PANELS_SIMULTANEOUS"), workspace, sources, output);
  assert(simultaneous.some((argument) => argument.includes("hstack=inputs=2") && argument.includes("crop=iw*0.8:ih*0.6:iw*0.1:ih*0.2")));
  assert.throws(() => buildSegmentFfmpegArgumentsV1(make("SUCCESSIVE_SHOTS"), workspace, [sources[0]!], output), SegmentRenderError);
  const divergent = { ...base, source: first, storyboard: { layout: "PANELS_SIMULTANEOUS", shots, manufactureDisclaimer: null } };
  assert.throws(() => rehydrateSegmentRenderRequestV1({ ...divergent, renderIdentity: computeSegmentRenderIdentityV1(divergent as Omit<SegmentRenderRequestV1, "renderIdentity">) }), SegmentRenderError);
});

test("renders bounded editorial camera keyframes on the approved shot timeline", () => {
  const workspace = process.platform === "win32" ? "C:\\scratch" : "/scratch";
  const output = join(workspace, "output", "segment.tmp.mp4");
  const { renderIdentity: _identity, ...base } = request();
  if (base.source.kind !== "ASSET") throw new Error("Asset fixture required");
  const source = { ...base.source, fileName: "shot-1.png" };
  const still = {
    usageSlot: "primary", durationMs: 1_000, cropNormalizedXYWH: [0, 0, 1, 1] as const,
    scaleLabel: null, attribution: "Archive fixture", source,
  };
  const motion = {
    schemaVersion: "documentary-shot-motion.v1" as const,
    start: { zoom: 1.5, focusX: 0.1, focusY: 0.5 },
    end: { zoom: 1.2, focusX: 0.9, focusY: 0.5 },
  };
  const payload = (shot: typeof still & { motion?: typeof motion }) => ({
    ...base, source,
    storyboard: { layout: "SUCCESSIVE_SHOTS" as const, shots: [shot], manufactureDisclaimer: null },
  });
  const withMotion = payload({ ...still, motion });
  const withoutMotion = payload(still);
  const identity = computeSegmentRenderIdentityV1(withMotion);
  assert.notEqual(identity, computeSegmentRenderIdentityV1(withoutMotion));
  const sources = [join(workspace, "input", source.fileName)];
  const arguments_ = buildSegmentFfmpegArgumentsV1({ ...withMotion, renderIdentity: identity }, workspace, sources, output);
  const filter = arguments_[arguments_.indexOf("-filter_complex") + 1]!;
  assert.match(filter, /zoompan=/u);
  assert.match(filter, /:d=30:s=1888x758:fps=30/u);
  assert(filter.indexOf("zoompan=") < filter.indexOf("drawtext="), "archive credit must remain fixed");
  const outOfBounds = payload({ ...still, motion: { ...motion, end: { ...motion.end, zoom: 2 } } });
  assert.throws(() => buildSegmentFfmpegArgumentsV1({
    ...outOfBounds, renderIdentity: computeSegmentRenderIdentityV1(outOfBounds),
  }, workspace, sources, output), SegmentRenderError);
});

test("rejects traversal, absolute/foreign leaves, control characters, and forbidden extensions before spawn", () => {
  const workspace = process.platform === "win32" ? "C:\\scratch" : "/scratch"; const output = join(workspace, "output", "segment.tmp.mp4");
  for (const bad of [join(workspace, "input.png"), join(workspace, "input", "other.png"), join(workspace, "input", "input.png\u0000")]) assert.throws(() => buildSegmentFfmpegArgumentsV1(request(), workspace, bad, output), SegmentRenderError);
  assert.throws(() => buildSegmentFfmpegArgumentsV1({ ...request(), source: { ...request().source as Extract<SegmentRenderRequestV1["source"], { kind: "ASSET" }>, fileName: "input.exe" } }, workspace, join(workspace, "input", "input.exe"), output), SegmentRenderError);
  assert.throws(() => buildSegmentFfmpegArgumentsV1({ ...request(), source: { ...request().source as Extract<SegmentRenderRequestV1["source"], { kind: "ASSET" }>, mediaType: "image/gif" as "image/png" } }, workspace, join(workspace, "input", "input.png"), output), SegmentRenderError);
  assert.throws(() => buildSegmentFfmpegArgumentsV1(request(), workspace, join(workspace, "input", "input.png"), join(workspace, "segment.tmp.mp4")), SegmentRenderError);
});

test("parses exact ffprobe evidence and rejects corruption, audio, truncation, and unsupported media", () => {
  assert.deepEqual(parseSegmentFfprobeJsonV1(probe()), { codecName: "h264", profile: "High", level: 40, pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", frameCount: 30, durationMs: 1000, audioStreamCount: 0 });
  assert.throws(() => parseSegmentFfprobeJsonV1("{"), SegmentRenderError);
  const audio = JSON.parse(probe()) as { streams: Array<Record<string, unknown>> }; audio.streams.push({ codec_type: "audio" }); assert.throws(() => parseSegmentFfprobeJsonV1(JSON.stringify(audio)), SegmentRenderError);
  const codec = JSON.parse(probe()) as { streams: Array<Record<string, unknown>> }; codec.streams[0]!.codec_name = "vp9"; assert.throws(() => parseSegmentFfprobeJsonV1(JSON.stringify(codec)), SegmentRenderError);
  const ffprobe81 = JSON.parse(probe()) as { streams: Array<Record<string, unknown>> }; ffprobe81.streams[0]!.profile = 100; assert.equal(parseSegmentFfprobeJsonV1(JSON.stringify(ffprobe81)).profile, "High");
});

test("materializes read-only input, promotes atomically, probes, and cleans scratch", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-video-unit-")); const bytes = new Uint8Array([1, 2, 3]); const base = request(); const { renderIdentity: _identity, ...basePayload } = base; const changed = { ...basePayload, source: { ...base.source as Extract<SegmentRenderRequestV1["source"], { kind: "ASSET" }>, assetSha256: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81" } }; const req = { ...changed, renderIdentity: computeSegmentRenderIdentityV1(changed) };
  const calls: Array<readonly string[]> = [];
  const runner: VideoProcessRunner = { async run(input) {
    calls.push(input.arguments);
    const proof = runtimeProofExecution(input); if (proof !== null) return proof;
    if (input.executable.includes("probe")) return { exitCode: 0, stdout: probe(), stderr: "" };
    const output = input.arguments.at(-1)!; const mp4 = Buffer.alloc(64); mp4.write("ftyp", 4, "ascii"); await writeFile(output, mp4); return { exitCode: 0, stdout: "", stderr: "" };
  } };
  try {
    const result = await new FfmpegSegmentRenderer({ ffmpegPath: "fake-ffmpeg", ffprobePath: "fake-ffprobe", temporaryRoot: root, runner }).render({ request: req, sourceBytes: bytes });
    assert.equal(result.bytes.byteLength, 64); assert.equal(result.media.frameCount, 30); assert.equal(calls.length, 8); assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("refuses a truncated FFmpeg output before ffprobe", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-video-truncated-")); const bytes = new Uint8Array([1, 2, 3]);
  const base = request(); const { renderIdentity: _identity, ...basePayload } = base; const changed = { ...basePayload, source: { ...base.source as Extract<SegmentRenderRequestV1["source"], { kind: "ASSET" }>, assetSha256: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81" } }; const req = { ...changed, renderIdentity: computeSegmentRenderIdentityV1(changed) };
  let probeCalled = false;
  const runner: VideoProcessRunner = { async run(input) {
    const proof = runtimeProofExecution(input); if (proof !== null) return proof;
    if (input.executable.includes("probe")) { probeCalled = true; return { exitCode: 0, stdout: probe(), stderr: "" }; }
    await writeFile(input.arguments.at(-1)!, Buffer.from("not-mp4")); return { exitCode: 0, stdout: "", stderr: "" };
  } };
  try {
    await assert.rejects(() => new FfmpegSegmentRenderer({ ffmpegPath: "fake-ffmpeg", ffprobePath: "fake-ffprobe", temporaryRoot: root, runner }).render({ request: req, sourceBytes: bytes }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_OUTPUT_INVALID");
    assert.equal(probeCalled, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects a fake FFmpeg 8.1 and divergent capabilities before rendering", async () => {
  for (const divergentCapability of ["version-only", "ffmpeg-encoders"] as const) {
    const root = await mkdtemp(join(tmpdir(), `mpf-video-runtime-${divergentCapability}-`)); let rendered = false;
    const runner: VideoProcessRunner = { async run(input) {
      if (divergentCapability === "version-only" && input.arguments[0] === "-version") return { exitCode: 0, stdout: input.executable.includes("probe") ? "ffprobe version 8.1 Copyright\n" : "ffmpeg version 8.1 Copyright\n", stderr: "" };
      const proof = runtimeProofExecution(input, divergentCapability === "ffmpeg-encoders" ? divergentCapability : null); if (proof !== null) return proof;
      rendered = true; return { exitCode: 0, stdout: "", stderr: "" };
    } };
    try {
      await assert.rejects(() => new FfmpegSegmentRenderer({ ffmpegPath: "fake-ffmpeg", ffprobePath: "fake-ffprobe", temporaryRoot: root, globalLockPath: join(root, "lock"), runner }).render({ request: request("TEMPLATE_ONLY"), sourceBytes: null }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_UNAVAILABLE");
      assert.equal(rendered, false); assert.deepEqual(await readdir(root), []);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test("refuses an actually oversized output before promotion and cleans scratch", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-video-oversized-"));
  const runner: VideoProcessRunner = { async run(input) {
    const proof = runtimeProofExecution(input); if (proof !== null) return proof;
    const handle = await open(input.arguments.at(-1)!, "w"); try { await handle.truncate(officialSegmentRenderPolicyV1.bounds.maximumOutputBytes + 1); } finally { await handle.close(); }
    return { exitCode: 0, stdout: "", stderr: "" };
  } };
  try {
    await assert.rejects(() => new FfmpegSegmentRenderer({ ffmpegPath: "fake-ffmpeg", ffprobePath: "fake-ffprobe", temporaryRoot: root, globalLockPath: join(root, "lock"), runner }).render({ request: request("TEMPLATE_ONLY"), sourceBytes: null }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_OUTPUT_INVALID");
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("maps an abnormal FFmpeg exit to a stable failure and removes partial output", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-video-crash-")); let probeCalled = false;
  const runner: VideoProcessRunner = { async run(input) {
    const proof = runtimeProofExecution(input); if (proof !== null) return proof;
    if (input.executable.includes("probe")) { probeCalled = true; return { exitCode: 0, stdout: probe(), stderr: "" }; }
    await writeFile(input.arguments.at(-1)!, Buffer.from("partial-crash-output")); return { exitCode: 137, stdout: "", stderr: "abnormal termination" };
  } };
  try {
    await assert.rejects(() => new FfmpegSegmentRenderer({ ffmpegPath: "fake-ffmpeg", ffprobePath: "fake-ffprobe", temporaryRoot: root, globalLockPath: join(root, "lock"), runner }).render({ request: request("TEMPLATE_ONLY"), sourceBytes: null }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_FAILED");
    assert.equal(probeCalled, false); assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects a real symlink temporary root before spawning", async (context) => {
  const parent = await mkdtemp(join(tmpdir(), "mpf-video-symlink-")); const target = join(parent, "target"); const linked = join(parent, "linked"); await mkdir(target);
  try {
    try { await symlink(target, linked, "dir"); }
    catch (error) { if (error instanceof Error && "code" in error && ["EPERM", "EACCES", "ENOTSUP"].includes(String((error as NodeJS.ErrnoException).code))) { context.skip("Platform privileges do not allow directory symlink creation."); return; } throw error; }
    let calls = 0; const runner: VideoProcessRunner = { async run() { calls += 1; return { exitCode: 0, stdout: "", stderr: "" }; } };
    await assert.rejects(() => new FfmpegSegmentRenderer({ ffmpegPath: "fake-ffmpeg", ffprobePath: "fake-ffprobe", temporaryRoot: linked, globalLockPath: join(parent, "lock"), runner }).render({ request: request("TEMPLATE_ONLY"), sourceBytes: null }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_INPUT_INVALID");
    assert.equal(calls, 0);
  } finally { await rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("rejects a Windows junction/reparse point before spawning", { skip: process.platform !== "win32" }, async (context) => {
  const parent = await mkdtemp(join(tmpdir(), "mpf-video-junction-")); const target = join(parent, "target"); const linked = join(parent, "junction"); await mkdir(target);
  try {
    try { await symlink(target, linked, "junction"); }
    catch (error) { if (error instanceof Error && "code" in error && ["EPERM", "EACCES", "ENOTSUP"].includes(String((error as NodeJS.ErrnoException).code))) { context.skip("Platform privileges do not allow junction creation."); return; } throw error; }
    let calls = 0; const runner: VideoProcessRunner = { async run() { calls += 1; return { exitCode: 0, stdout: "", stderr: "" }; } };
    await assert.rejects(() => new FfmpegSegmentRenderer({ ffmpegPath: "fake-ffmpeg", ffprobePath: "fake-ffprobe", temporaryRoot: linked, globalLockPath: join(parent, "lock"), runner }).render({ request: request("TEMPLATE_ONLY"), sourceBytes: null }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_INPUT_INVALID");
    assert.equal(calls, 0);
  } finally { await rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("serializes rendering across separate Node processes with one host lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-video-global-lock-")); const lockPath = join(root, "lock"); const logPath = join(root, "order.log");
  const moduleUrl = pathToFileURL(resolve(import.meta.dirname, "src/host-render-lock.ts")).href;
  const script = `import {appendFile} from "node:fs/promises";import {withHostRenderSlot} from ${JSON.stringify(moduleUrl)};await withHostRenderSlot(${JSON.stringify(lockPath)},undefined,async()=>{await appendFile(${JSON.stringify(logPath)},"start:"+process.pid+"\\n");await new Promise(r=>setTimeout(r,200));await appendFile(${JSON.stringify(logPath)},"end:"+process.pid+"\\n");});`;
  const run = async (): Promise<void> => await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], { cwd: import.meta.dirname, shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] }); let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); }); child.once("error", reject); child.once("close", (code) => code === 0 ? resolvePromise() : reject(new Error(`Lock subprocess failed (${code}): ${stderr}`)));
  });
  try {
    await Promise.all([run(), run()]); const lines = (await readFile(logPath, "utf8")).trim().split("\n");
    assert.equal(lines.length, 4); assert.match(lines[0]!, /^start:\d+$/u); assert.equal(lines[1], lines[0]!.replace("start:", "end:")); assert.match(lines[2]!, /^start:\d+$/u); assert.equal(lines[3], lines[2]!.replace("start:", "end:"));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("real process timeout kills the complete process tree without a shell", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-video-timeout-")); const pidFile = join(root, "child.pid");
  const script = `const {spawn}=require('node:child_process');const fs=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.argv[1],String(c.pid));setInterval(()=>{},1000);`;
  try {
    await assert.rejects(() => new NodeVideoProcessRunner().run({ executable: process.execPath, arguments: ["-e", script, pidFile], cwd: root, timeoutMs: 2_000, maximumCapturedOutputBytes: 1024 }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_TIMEOUT");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 800)); const childPid = Number(await readFile(pidFile, "utf8"));
    assert.throws(() => process.kill(childPid, 0));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("AbortSignal cancels an active process and its complete child tree", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-video-cancel-")); const pidFile = join(root, "child.pid");
  const script = `const {spawn}=require('node:child_process');const fs=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.argv[1],String(c.pid));setInterval(()=>{},1000);`;
  const controller = new AbortController(); let childPid = 0;
  try {
    const running = new NodeVideoProcessRunner().run({ executable: process.execPath, arguments: ["-e", script, pidFile], cwd: root, timeoutMs: 10_000, maximumCapturedOutputBytes: 1_024, signal: controller.signal });
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline && childPid === 0) { try { childPid = Number(await readFile(pidFile, "utf8")); } catch { await new Promise((resolvePromise) => setTimeout(resolvePromise, 10)); } }
    assert.notEqual(childPid, 0, "fixture child must start before cancellation"); controller.abort();
    await assert.rejects(running, (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_CANCELLED");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 800)); assert.throws(() => process.kill(childPid, 0));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("Freezes editorial graphics and puts the Remotion clip in the same FFmpeg graph", () => {
  const workspace = process.platform === "win32" ? "C:\\scratch" : "/scratch";
  const { renderIdentity: _identity, ...base } = request();
  if (base.source.kind !== "ASSET") throw new Error("Asset fixture required");
  const source = { ...base.source, fileName: "shot-1.png" };
  const graphic = {
    schemaVersion: "documentary-graphic.remotion-4.0.548.v1" as const,
    family: "TIMELINE" as const,
    title: "L’alarme 1202",
    items: [{ label: "1969", detail: "Descente d’Apollo 11" }, { label: "1202", detail: "Ordonnancement des tâches" }],
  };
  const storyboard = {
    layout: "SUCCESSIVE_SHOTS" as const,
    manufactureDisclaimer: null,
    shots: [{ usageSlot: "primary", durationMs: 1000, cropNormalizedXYWH: [0, 0, 1, 1] as const,
      scaleLabel: null, attribution: "Archive fixture", source }],
    graphic,
  };
  const payload = { ...base, source, storyboard };
  const requestWithGraphic = { ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) };
  assert.deepEqual(rehydrateSegmentRenderRequestV1(requestWithGraphic), requestWithGraphic);
  const input = join(workspace, "input", source.fileName);
  const output = join(workspace, "output", "segment.tmp.mp4");
  const clip = join(workspace, "input", "documentary-graphic-%04d.png");
  const arguments_ = Reflect.apply(buildSegmentFfmpegArgumentsV1, undefined, [requestWithGraphic, workspace, [input], output, clip]) as readonly string[];
  assert(arguments_.includes(clip));
  assert.match(arguments_.find((argument) => argument.includes("[storyboard]")) ?? "", /overlay=/u);
  const correction = { ...payload, storyboard: { ...storyboard, graphic: { ...graphic, title: "L’alarme 1201" } } };
  assert.notEqual(computeSegmentRenderIdentityV1(correction), requestWithGraphic.renderIdentity);
});

test("binds and decodes the exact archive video interval with bounded local input", () => {
  const { renderIdentity: _identity, ...base } = request();
  if (base.source.kind !== "ASSET") throw new Error("Asset fixture required");
  const source = { ...base.source, fileName: "shot-1.mp4", mediaType: "video/mp4" as const };
  const shot = { usageSlot: "primary", durationMs: 1000, cropNormalizedXYWH: [0,0,1,1] as const,
    scaleLabel: null, attribution: "Authoritative credit", videoInterval: { startMs: 500, endMs: 1500 }, source };
  const payload = { ...base, source, storyboard: { layout: "SUCCESSIVE_SHOTS" as const, manufactureDisclaimer: null, shots: [shot] } };
  const workspace = resolve("archive-video-segment-fixture");
  const args = buildSegmentFfmpegArgumentsV1({ ...payload, renderIdentity: computeSegmentRenderIdentityV1(payload) }, workspace,
    [join(workspace, "input", source.fileName)], join(workspace, "output", "segment.tmp.mp4"));
  assert.deepEqual(args.slice(args.indexOf("-ss"), args.indexOf("-ss") + 4), ["-ss", "0.500", "-t", "1.000"]);
  assert.deepEqual(args.slice(args.indexOf("-protocol_whitelist"), args.indexOf("-protocol_whitelist") + 6),
    ["-protocol_whitelist", "file", "-format_whitelist", "mov", "-enable_drefs", "0"]);
  const graph = args[args.indexOf("-filter_complex") + 1]!;
  assert.match(graph, /fps=30:start_time=0/u);
  assert.match(graph, /trim=end_frame=30/u);
  assert.match(graph, /drawtext/u);
  assert.doesNotMatch(graph, /loop=loop/u);
  assert.notEqual(computeSegmentRenderIdentityV1(payload), computeSegmentRenderIdentityV1({ ...payload,
    storyboard: { ...payload.storyboard, shots: [{ ...shot, videoInterval: { startMs: 600, endMs: 1600 } }] } }));
  const unapproved = { ...base, source };
  assert.throws(() => rehydrateSegmentRenderRequestV1({ ...unapproved, renderIdentity: computeSegmentRenderIdentityV1(unapproved) }), SegmentRenderError);
});
