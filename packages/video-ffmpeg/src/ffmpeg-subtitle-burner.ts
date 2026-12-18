import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { officialSubtitleRenderPolicyV1, renderSubtitleTrackAssV1 } from "@mediapilot/domain";
import { SubtitleBurnError, type SubtitleBurnFontProofV1, type SubtitleBurnMediaProbeV1, type SubtitleBurner } from "@mediapilot/application";

import { attestVideoFfmpegRuntimeV1 } from "./attest-video-ffmpeg-runtime.js";
import { NodeVideoProcessRunner, type VideoProcessExecution, type VideoProcessRunner } from "./ffmpeg-segment-renderer.js";
import { withHostRenderSlot } from "./host-render-lock.js";
import { officialVideoFfmpegRuntimeProofV1 } from "./video-ffmpeg-runtime.js";

export interface FfmpegSubtitleBurnerOptions { readonly ffmpegPath: string; readonly ffprobePath: string; readonly fontChecksumPath?: string; readonly fontconfigPath?: string; readonly temporaryRoot?: string; readonly globalLockPath?: string; readonly runner?: VideoProcessRunner; }
const subtitleBurnProcessTimeoutMultiplierV1 = 4;
const subtitleBurnProcessTimeoutMaximumMsV1 = 1_800_000;
const fail = (code: ConstructorParameters<typeof SubtitleBurnError>[0], classification: ConstructorParameters<typeof SubtitleBurnError>[1], message: string, cause?: unknown): never => { throw new SubtitleBurnError(code, classification, message, cause); };
const same = (left: string, right: string): boolean => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;

async function directory(path: string): Promise<string> {
  const absolute = resolve(path); const info = await lstat(absolute); const actual = await realpath(absolute);
  if (!info.isDirectory() || info.isSymbolicLink() || !same(absolute, actual)) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Subtitle scratch directory must be a canonical directory without symlinks, junctions, or reparse-point aliases.");
  return actual;
}

async function copyVerifiedVideoMaster(
  source: Parameters<SubtitleBurner["burn"]>[0]["videoMasterFile"],
  destination: string,
): Promise<void> {
  if (!isAbsolute(source.filePath) || resolve(source.filePath) !== source.filePath) {
    fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Video Master source path must be canonical and absolute.");
  }
  const sourceEntry = await lstat(source.filePath);
  const sourceRealPath = await realpath(source.filePath);
  const sourceInfo = await stat(source.filePath);
  if (
    !sourceEntry.isFile() ||
    sourceEntry.isSymbolicLink() ||
    !same(source.filePath, sourceRealPath) ||
    sourceInfo.size !== source.sizeBytes
  ) {
    fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Video Master source is not the exact verified regular file.");
  }

  let observedBytes = 0;
  const digest = createHash("sha256");
  const header = Buffer.alloc(8);
  let headerBytes = 0;
  const verifier = new Transform({
    transform(chunk: Buffer | Uint8Array, _encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      observedBytes += bytes.byteLength;
      if (
        observedBytes > source.sizeBytes ||
        observedBytes > officialSubtitleRenderPolicyV1.bounds.maximumMasterBytes
      ) {
        callback(new Error("Video Master copy exceeded the exact bounded source size."));
        return;
      }
      digest.update(bytes);
      if (headerBytes < header.byteLength) {
        const count = Math.min(header.byteLength - headerBytes, bytes.byteLength);
        bytes.copy(header, headerBytes, 0, count);
        headerBytes += count;
      }
      callback(null, bytes);
    },
  });

  try {
    await pipeline(
      createReadStream(source.filePath, { highWaterMark: 1_048_576 }),
      verifier,
      createWriteStream(destination, { flags: "wx", mode: 0o600 }),
    );
  } catch (error) {
    fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Video Master streaming materialization failed.", error);
  }

  if (
    observedBytes !== source.sizeBytes ||
    digest.digest("hex") !== source.sha256 ||
    headerBytes < 8 ||
    header.subarray(4, 8).toString("ascii") !== "ftyp"
  ) {
    fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Video Master file diverges from its exact size, checksum, or MP4 signature.");
  }
}

export function deriveSubtitleBurnProcessTimeoutMsV1(videoMasterDurationMs: number): number {
  if (!Number.isSafeInteger(videoMasterDurationMs) || videoMasterDurationMs <= 0) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Subtitle Video Master duration must be a positive safe integer.");
  const scaled = videoMasterDurationMs >= subtitleBurnProcessTimeoutMaximumMsV1 / subtitleBurnProcessTimeoutMultiplierV1
    ? subtitleBurnProcessTimeoutMaximumMsV1
    : videoMasterDurationMs * subtitleBurnProcessTimeoutMultiplierV1;
  return Math.max(officialSubtitleRenderPolicyV1.bounds.processTimeoutMs, scaled);
}

export function buildSubtitleBurnFfmpegArgumentsV1(workspace: string, input: string, ass: string, output: string): readonly string[] {
  const inputDir = join(workspace, "input"); const outputDir = join(workspace, "output");
  if (!isAbsolute(workspace) || resolve(workspace) !== workspace || input !== join(inputDir, "master.mp4") || ass !== join(inputDir, "subtitles.ass") || output !== join(outputDir, "master.tmp.mp4")) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Subtitle burn paths must be exact controlled scratch leaves.");
  const assFilterPath = ass.replaceAll("\\", "/").replaceAll(":", "\\:");
  const typography = officialSubtitleRenderPolicyV1.typography;
  const filter = `ass=filename=${assFilterPath}:fontsdir=${typography.fontDirectoryPath}`;
  return Object.freeze(["-nostdin", "-hide_banner", "-loglevel", "verbose", "-nostats", "-i", input, "-vf", filter, "-map", "0:v:0", "-an", "-c:v", "libx264", "-preset", "medium", "-profile:v", "high", "-level:v", "4.0", "-pix_fmt", "yuv420p", "-r", "30", "-fps_mode", "cfr", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-threads", "1", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-video_track_timescale", "90000", "-movflags", "+faststart", "-fs", String(officialSubtitleRenderPolicyV1.bounds.maximumOutputBytes), "-y", output]);
}

export function verifySubtitleFontChecksumOutputV1(output: string): SubtitleBurnFontProofV1 {
  const font = officialSubtitleRenderPolicyV1.typography;
  if (output.replace(/\r\n?/gu, "\n").trim() !== `${font.fontFileSha256}  ${font.fontFilePath}`) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Pinned subtitle font is absent or its SHA-256 diverges.");
  return Object.freeze({ family: font.fontFamily, style: font.fontStyle, filePath: font.fontFilePath, fileSha256: font.fontFileSha256, fallbackUsed: false as const });
}

export function verifySubtitleFontconfigOutputV1(output: string): void {
  const font = officialSubtitleRenderPolicyV1.typography;
  if (output.replace(/\r\n?/gu, "\n").trim() !== `${font.fontFamily}|${font.fontStyle}|${font.fontFilePath}`) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Fontconfig did not resolve the policy family and style to the pinned local font file.");
}

export function verifySubtitleFontSelectionLogV1(output: string): void {
  const selections = output.replace(/\r\n?/gu, "\n").split("\n").filter((line) => line.includes("fontselect:"));
  const expected = "fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans, 0, DejaVuSans";
  if (selections.length < 1 || selections.some((line) => !line.includes(expected))) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", `libass did not select only the pinned subtitle font; system fallback is forbidden. Observed: ${selections.join(" | ").slice(0, 2_048) || "none"}`);
}

type JsonRecord = Record<string, unknown>;
function record(value: unknown, field: string): JsonRecord { if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", `${field} must be a plain object.`); return value as JsonRecord; }
function positiveDuration(value: unknown): number { if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/u.test(value)) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "ffprobe duration is invalid."); const milliseconds = Math.round(Number(value) * 1_000); return Number.isSafeInteger(milliseconds) && milliseconds > 0 ? milliseconds : fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "ffprobe duration is outside bounds."); }

export function parseSubtitleBurnFfprobeJsonV1(output: string): SubtitleBurnMediaProbeV1 {
  if (typeof output !== "string" || output.length < 2 || output.length > officialSubtitleRenderPolicyV1.bounds.maximumCapturedOutputBytes) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "ffprobe output is absent or unbounded.");
  let parsed: unknown; try { parsed = JSON.parse(output); } catch (error) { return fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "ffprobe output is not JSON.", error); }
  const root = record(parsed, "ffprobe root"); if (!Array.isArray(root.streams) || root.streams.length !== 1) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle output must contain exactly one video stream.");
  const streams = (root.streams as unknown[]).map((stream, index) => record(stream, `ffprobe stream ${index}`)); const video = streams.filter((stream) => stream.codec_type === "video"); const audio = streams.filter((stream) => stream.codec_type === "audio");
  if (video.length !== 1 || audio.length !== 0 || video.length !== streams.length) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle output must be strictly video-only.");
  const stream = video[0]!;
  if (stream.codec_name !== "h264" || !["High", "100"].includes(stream.profile as string) || stream.pix_fmt !== "yuv420p" || stream.width !== 1920 || stream.height !== 1080 || stream.r_frame_rate !== "30/1" || stream.avg_frame_rate !== "30/1" || stream.time_base !== "1/90000") fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", `Subtitle output does not match the pinned 1080p media policy. Observed: ${JSON.stringify(stream).slice(0, 2_048)}`);
  const durationMs = positiveDuration(stream.duration ?? record(root.format, "ffprobe format").duration);
  return Object.freeze({ codecName: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", durationMs, audioStreamCount: 0 as const });
}

export class FfmpegSubtitleBurner implements SubtitleBurner {
  private readonly runner: VideoProcessRunner; private readonly root: string; private readonly lock: string; private readonly fontChecksumPath: string; private readonly fontconfigPath: string; private proofPromise: Promise<SubtitleBurnFontProofV1> | null = null;
  public constructor(private readonly options: FfmpegSubtitleBurnerOptions) {
    if (options.ffmpegPath.trim() === "" || options.ffprobePath.trim() === "") fail("SUBTITLE_BURN_PROCESS_UNAVAILABLE", "PERMANENT", "FFmpeg and ffprobe paths are required.");
    if (options.runner === undefined && (options.fontChecksumPath === undefined || options.fontconfigPath === undefined)) fail("SUBTITLE_BURN_PROCESS_UNAVAILABLE", "PERMANENT", "Pinned font checksum and Fontconfig runtime wrappers are required when no controlled runner is supplied.");
    this.runner = options.runner ?? new NodeVideoProcessRunner(); this.fontChecksumPath = options.fontChecksumPath ?? "sha256sum"; this.fontconfigPath = options.fontconfigPath ?? "fc-match"; this.root = options.temporaryRoot ?? tmpdir(); this.lock = options.globalLockPath ?? join(tmpdir(), "mediapilot-video-render-global.lock");
    if (!isAbsolute(this.lock) || resolve(this.lock) !== this.lock) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Global render lock must be canonical and absolute.");
  }
  public async burn(input: Parameters<SubtitleBurner["burn"]>[0]) {
    if (input.identity.runtimeReportHash !== officialVideoFfmpegRuntimeProofV1.reportHash) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Subtitle identity does not name the pinned video runtime.");
    return await withHostRenderSlot(this.lock, input.signal, async () => await this.burnWithSlot(input));
  }
  private async burnWithSlot(input: Parameters<SubtitleBurner["burn"]>[0]) {
    const root = await directory(this.root); const workspace = await mkdtemp(join(root, "mpf-subtitle-"));
    try {
      const resolved = await directory(workspace); if (!resolved.startsWith(`${root}${sep}`)) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Subtitle scratch escaped its controlled root.");
      const inputDir = join(resolved, "input"); const outputDir = join(resolved, "output"); await mkdir(inputDir, { mode: 0o700 }); await mkdir(outputDir, { mode: 0o700 });
      const font = await this.proof(resolved, input.signal); const master = join(inputDir, "master.mp4"); const ass = join(inputDir, "subtitles.ass");
      await copyVerifiedVideoMaster(input.videoMasterFile, master); await chmod(master, 0o400); await this.assertRegularLeaf(master, "Video Master");
      const assText = renderSubtitleTrackAssV1(input.track); await writeFile(ass, assText, { flag: "wx", mode: 0o400 }); await chmod(ass, 0o400); await this.assertRegularLeaf(ass, "Subtitle ASS");
      const temporary = join(outputDir, "master.tmp.mp4"); const masterDurationMs = input.identity.videoMasterDurationMs; const burnTimeoutMs = Number.isSafeInteger(masterDurationMs) && masterDurationMs > 0 ? deriveSubtitleBurnProcessTimeoutMsV1(masterDurationMs) : officialSubtitleRenderPolicyV1.bounds.processTimeoutMs; const result = await this.execute(this.options.ffmpegPath, buildSubtitleBurnFfmpegArgumentsV1(resolved, master, ass, temporary), resolved, input.signal, burnTimeoutMs);
      verifySubtitleFontSelectionLogV1(result.stderr);
      const output = await stat(temporary); if (!output.isFile() || output.size < 32 || output.size > officialSubtitleRenderPolicyV1.bounds.maximumOutputBytes) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle burn output is absent or outside bounds.");
      const final = join(outputDir, "master.mp4"); await rename(temporary, final); const bytes = new Uint8Array(await readFile(final)); if (Buffer.from(bytes.slice(4, 8)).toString("ascii") !== "ftyp") fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle burn did not produce MP4 output.");
      const probe = await this.execute(this.options.ffprobePath, ["-v", "error", "-show_entries", "stream=codec_type,codec_name,profile,pix_fmt,width,height,r_frame_rate,avg_frame_rate,time_base,duration:format=duration", "-of", "json", final], resolved, input.signal);
      return Object.freeze({ bytes, ass: assText, media: parseSubtitleBurnFfprobeJsonV1(probe.stdout), font });
    } finally { await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  }
  private async assertRegularLeaf(path: string, label: string): Promise<void> { const info = await lstat(path); if (!info.isFile() || info.isSymbolicLink() || !same(path, await realpath(path))) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", `${label} materialization is not a regular unlinked file.`); }
  private async execute(executable: string, args: readonly string[], cwd: string, signal?: AbortSignal, timeoutMs: number = officialSubtitleRenderPolicyV1.bounds.processTimeoutMs): Promise<VideoProcessExecution> {
    let result: VideoProcessExecution;
    try { result = await this.runner.run({ executable, arguments: args, cwd, timeoutMs, maximumCapturedOutputBytes: officialSubtitleRenderPolicyV1.bounds.maximumCapturedOutputBytes, ...(signal === undefined ? {} : { signal }) }); }
    catch (error) { if (error instanceof SubtitleBurnError) throw error; const code = error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined; if (code === "SEGMENT_RENDER_PROCESS_TIMEOUT") return fail("SUBTITLE_BURN_PROCESS_TIMEOUT", "TRANSIENT", "FFmpeg subtitle burn timed out.", error); if (code === "SEGMENT_RENDER_PROCESS_CANCELLED") return fail("SUBTITLE_BURN_PROCESS_CANCELLED", "TRANSIENT", "FFmpeg subtitle burn was cancelled.", error); return fail(code === "ENOENT" ? "SUBTITLE_BURN_PROCESS_UNAVAILABLE" : "SUBTITLE_BURN_PROCESS_FAILED", code === "ENOENT" ? "PERMANENT" : "TRANSIENT", code === "ENOENT" ? "Pinned video executable is unavailable." : "Pinned video process could not be executed safely.", error); }
    if (result.exitCode !== 0) fail("SUBTITLE_BURN_PROCESS_FAILED", "TRANSIENT", "Pinned video process exited unsuccessfully.");
    return result;
  }
  private async proof(cwd: string, signal?: AbortSignal): Promise<SubtitleBurnFontProofV1> {
    if (this.proofPromise === null) this.proofPromise = (async () => {
      try {
        await attestVideoFfmpegRuntimeV1({ ffmpegPath: this.options.ffmpegPath, ffprobePath: this.options.ffprobePath, cwd, timeoutMs: officialSubtitleRenderPolicyV1.bounds.processTimeoutMs, maximumCapturedOutputBytes: officialSubtitleRenderPolicyV1.bounds.maximumCapturedOutputBytes, ...(signal === undefined ? {} : { signal }), execute: async ({ executable, arguments: args, cwd: proofCwd, signal: proofSignal }) => await this.execute(executable, args, proofCwd, proofSignal) });
        const typography = officialSubtitleRenderPolicyV1.typography;
        const fontconfig = await this.execute(this.fontconfigPath, ["-f", "%{family[0]}|%{style[0]}|%{file}\\n", `${typography.fontFamily}:style=${typography.fontStyle}`], cwd, signal); verifySubtitleFontconfigOutputV1(fontconfig.stdout);
        const checksum = await this.execute(this.fontChecksumPath, [typography.fontFilePath], cwd, signal); return verifySubtitleFontChecksumOutputV1(checksum.stdout);
      } catch (error) { if (error instanceof SubtitleBurnError) throw error; return fail("SUBTITLE_BURN_PROCESS_UNAVAILABLE", "PERMANENT", "Runtime or pinned subtitle font attestation failed.", error); }
    })();
    const proof = this.proofPromise; try { return await proof; } catch (error) { if (this.proofPromise === proof) this.proofPromise = null; throw error; }
  }
}
