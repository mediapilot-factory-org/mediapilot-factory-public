import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { SubtitleBurnError } from "@mediapilot/application";

import { FfmpegSubtitleBurner, buildSubtitleBurnFfmpegArgumentsV1, deriveSubtitleBurnProcessTimeoutMsV1, officialVideoFfmpegRuntimeProofV1, parseSubtitleBurnFfprobeJsonV1, verifySubtitleFontChecksumOutputV1, verifySubtitleFontconfigOutputV1, verifySubtitleFontSelectionLogV1 } from "./src/index.js";
import { createS9005SubtitleTrackV1 } from "./s9-005-fixture.js";

const fontPath = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
const fontSha = "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280";

test("FFmpeg arguments bind exact controlled leaves, fontsdir, deterministic encoding and no shell", () => {
  const workspace = resolve(".tmp-subtitle-arguments"); const input = join(workspace, "input", "master.mp4"); const ass = join(workspace, "input", "subtitles.ass"); const output = join(workspace, "output", "master.tmp.mp4");
  const args = buildSubtitleBurnFfmpegArgumentsV1(workspace, input, ass, output); const filter = args[args.indexOf("-vf") + 1]!;
  assert.match(filter, /^ass=filename=.*subtitles\.ass:fontsdir=\/usr\/share\/fonts\/truetype\/dejavu$/u); assert(args.includes("+bitexact")); assert(args.includes("90000")); assert(args.includes("-an")); assert(args.includes("-nostats")); assert.equal(args[args.indexOf("-loglevel") + 1], "verbose"); assert(!args.includes("0:a?")); assert.equal(args.at(-1), output); assert(!args.some((argument) => /(?:^|\s)(?:sh|cmd|powershell)(?:\s|$)/iu.test(argument)));
  assert.throws(() => buildSubtitleBurnFfmpegArgumentsV1(workspace, join(workspace, "input", "..", "foreign.mp4"), ass, output), SubtitleBurnError);
  assert.throws(() => buildSubtitleBurnFfmpegArgumentsV1(workspace, input, join(workspace, "subtitles.ass"), output), SubtitleBurnError);
});

test("full-master subtitle burn timeout scales with duration without mutating the published policy", () => {
  assert.equal(deriveSubtitleBurnProcessTimeoutMsV1(30_000), 120_000);
  assert.equal(deriveSubtitleBurnProcessTimeoutMsV1(323_120), 1_292_480);
  assert.equal(deriveSubtitleBurnProcessTimeoutMsV1(630_000), 1_800_000);
  assert.throws(() => deriveSubtitleBurnProcessTimeoutMsV1(0), SubtitleBurnError);
});

test("font checksum and libass selection require the exact local file without fallback", () => {
  assert.deepEqual(verifySubtitleFontChecksumOutputV1(`${fontSha}  ${fontPath}\n`), { family: "DejaVu Sans", style: "Book", filePath: fontPath, fileSha256: fontSha, fallbackUsed: false });
  assert.doesNotThrow(() => verifySubtitleFontconfigOutputV1(`DejaVu Sans|Book|${fontPath}\n`));
  const pinnedSelection = "[Parsed_ass_0] fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans, 0, DejaVuSans";
  assert.doesNotThrow(() => verifySubtitleFontSelectionLogV1(`${pinnedSelection}\n`));
  assert.doesNotThrow(() => verifySubtitleFontSelectionLogV1(`${pinnedSelection}\n[Parsed_ass_0 @ 0x2] fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans, 0, DejaVuSans\n`));
  for (const output of ["", `${"0".repeat(64)}  ${fontPath}\n`, `${fontSha}  /tmp/DejaVuSans.ttf\n`]) assert.throws(() => verifySubtitleFontChecksumOutputV1(output), SubtitleBurnError);
  assert.throws(() => verifySubtitleFontSelectionLogV1("no font selection"), SubtitleBurnError);
  assert.throws(() => verifySubtitleFontSelectionLogV1(`[Parsed_ass_0] fontselect: (DejaVu Sans, 400, 0) -> /usr/share/fonts/foreign.ttf\n`), SubtitleBurnError);
  assert.throws(() => verifySubtitleFontSelectionLogV1(`${pinnedSelection}\n[Parsed_ass_1] fontselect: (DejaVu Sans, 400, 0) -> /usr/share/fonts/foreign.ttf\n`), SubtitleBurnError);
  assert.throws(() => verifySubtitleFontconfigOutputV1(`DejaVu Sans|Book|/usr/share/fonts/foreign.ttf\n`), SubtitleBurnError);
});

test("ffprobe parser proves the exact 1080p output contract and rejects divergence", () => {
  const valid = { streams: [{ codec_type: "video", codec_name: "h264", profile: "High", pix_fmt: "yuv420p", width: 1920, height: 1080, r_frame_rate: "30/1", avg_frame_rate: "30/1", time_base: "1/90000", duration: "2.000000" }], format: { duration: "2.000000" } };
  assert.deepEqual(parseSubtitleBurnFfprobeJsonV1(JSON.stringify(valid)), { codecName: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", durationMs: 2_000, audioStreamCount: 0 });
  for (const mutate of [(value: typeof valid) => { value.streams[0]!.width = 1280; }, (value: typeof valid) => { value.streams[0]!.time_base = "1/1000"; }, (value: typeof valid) => { value.streams[0]!.profile = "Main"; }]) { const candidate = structuredClone(valid); mutate(candidate); assert.throws(() => parseSubtitleBurnFfprobeJsonV1(JSON.stringify(candidate)), SubtitleBurnError); }
  const withAudio = { ...valid, streams: [...valid.streams, { codec_type: "audio", codec_name: "aac" }] }; assert.throws(() => parseSubtitleBurnFfprobeJsonV1(JSON.stringify(withAudio)), SubtitleBurnError);
});

test("a symlink or junction scratch root is rejected before any runtime call", async () => {
  const parent = await mkdtemp(join(tmpdir(), "mpf-s9-005-path-")); const actual = join(parent, "actual"); const alias = join(parent, "alias"); await mkdir(actual); await symlink(actual, alias, process.platform === "win32" ? "junction" : "dir"); let calls = 0;
  const runner = { async run() { calls += 1; return { exitCode: 0, stdout: "", stderr: "" }; } };
  const track = createS9005SubtitleTrackV1(); const bytes = new Uint8Array(64); bytes.set(new TextEncoder().encode("ftyp"), 4);
  const source = join(actual, "master.mp4"); await writeFile(source, bytes);
  try { await assert.rejects(() => new FfmpegSubtitleBurner({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", temporaryRoot: alias, globalLockPath: join(parent, "render.lock"), runner }).burn({ identity: { runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash } as never, track, videoMasterFile: { filePath: source, sizeBytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") } }), (error: unknown) => error instanceof SubtitleBurnError && error.code === "SUBTITLE_BURN_EVIDENCE_INVALID"); assert.equal(calls, 0); }
  finally { await rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
