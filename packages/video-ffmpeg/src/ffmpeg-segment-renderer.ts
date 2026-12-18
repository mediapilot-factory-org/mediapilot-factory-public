import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";

import {
  computeSegmentRenderIdentityV1,
  rehydrateSegmentRenderRequestV1,
  SegmentRenderError,
  type SegmentMediaProbeV1,
  type SegmentRenderer,
  type SegmentRendererExecutionV1,
  type SegmentRenderRequestV1,
} from "@mediapilot/application";
import { computeSegmentFrameCountV1, officialSegmentRenderPolicyV1, officialVideoRenderProfileV1, selectSegmentMovementV1 } from "@mediapilot/domain";

import { withHostRenderSlot } from "./host-render-lock.js";
import { attestVideoFfmpegRuntimeV1 } from "./attest-video-ffmpeg-runtime.js";
import { officialVideoFfmpegRuntimeProofV1 } from "./video-ffmpeg-runtime.js";

export interface VideoProcessExecution { readonly exitCode: number; readonly stdout: string; readonly stderr: string }
export interface VideoProcessRunner {
  run(input: Readonly<{ readonly executable: string; readonly arguments: readonly string[]; readonly cwd: string; readonly timeoutMs: number; readonly maximumCapturedOutputBytes: number; readonly signal?: AbortSignal }>): Promise<VideoProcessExecution>;
}
export interface FfmpegSegmentRendererOptions {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly temporaryRoot?: string;
  readonly globalLockPath?: string;
  readonly chromiumExecutable?: string;
  readonly runner?: VideoProcessRunner;
}

function failure(code: ConstructorParameters<typeof SegmentRenderError>[0], classification: ConstructorParameters<typeof SegmentRenderError>[1], message: string, cause?: unknown): never {
  throw new SegmentRenderError(code, classification, message, cause);
}
function sha256(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }

async function terminateProcessTree(child: ReturnType<typeof spawn>, signal: "SIGTERM" | "SIGKILL"): Promise<void> {
  if (signal === "SIGKILL") { child.stdout?.destroy(); child.stderr?.destroy(); child.unref(); }
  const pid = child.pid;
  if (pid === undefined) { child.kill(signal); return; }
  if (process.platform === "win32") {
    await new Promise<void>((resolvePromise) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { shell: false, windowsHide: true, stdio: "ignore" });
      killer.once("error", () => { child.kill("SIGKILL"); resolvePromise(); });
      killer.once("close", (code) => { if (code !== 0) child.kill("SIGKILL"); resolvePromise(); });
    });
    return;
  }
  try { process.kill(-pid, signal); } catch { child.kill(signal); }
}

async function boundedDelay(milliseconds: number): Promise<void> {
  await new Promise<void>((resolvePromise) => { setTimeout(resolvePromise, milliseconds); });
}

function processEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { LC_ALL: "C", LANG: "C", TZ: "UTC" };
  for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "DOCKER_HOST", "USERPROFILE"] as const) {
    const value = process.env[key]; if (value !== undefined) env[key] = value;
  }
  return env;
}

export class NodeVideoProcessRunner implements VideoProcessRunner {
  public async run(input: Parameters<VideoProcessRunner["run"]>[0]): Promise<VideoProcessExecution> {
    if (!isAbsolute(input.cwd)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Video process cwd must be absolute.");
    return await new Promise((resolvePromise, reject) => {
      const child = spawn(input.executable, [...input.arguments], {
        cwd: input.cwd, env: processEnvironment(), shell: false, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout: Buffer<ArrayBufferLike> = Buffer.alloc(0); let stderr: Buffer<ArrayBufferLike> = Buffer.alloc(0); let settled = false; let terminationError: unknown; let closed = false;
      let markClosed!: () => void; const closedPromise = new Promise<void>((resolveClosed) => { markClosed = resolveClosed; });
      const cleanup = (): void => { clearTimeout(timer); input.signal?.removeEventListener("abort", abort); };
      const rejectOnce = (error: unknown): void => { if (!settled) { settled = true; cleanup(); reject(error); } };
      const terminate = (error: unknown): void => {
        if (terminationError !== undefined || settled) return;
        terminationError = error;
        void (async () => {
          await terminateProcessTree(child, "SIGTERM");
          if (!closed) await Promise.race([closedPromise, boundedDelay(500)]);
          if (!closed) await terminateProcessTree(child, "SIGKILL");
          if (!closed) await Promise.race([closedPromise, boundedDelay(2_000)]);
          rejectOnce(error);
        })();
      };
      const capture = (current: Buffer<ArrayBufferLike>, chunk: Buffer<ArrayBufferLike>): Buffer<ArrayBufferLike> => {
        if (current.byteLength + chunk.byteLength > input.maximumCapturedOutputBytes) {
          terminate(new SegmentRenderError("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Video process output exceeded its capture bound.")); return current;
        }
        return Buffer.concat([current, chunk]);
      };
      child.stdout.on("data", (chunk: Buffer) => { stdout = capture(stdout, chunk); });
      child.stderr.on("data", (chunk: Buffer) => { stderr = capture(stderr, chunk); });
      const timer = setTimeout(() => terminate(new SegmentRenderError("SEGMENT_RENDER_PROCESS_TIMEOUT", "TRANSIENT", "Video process exceeded its bounded timeout.")), input.timeoutMs); timer.unref();
      const abort = (): void => terminate(new SegmentRenderError("SEGMENT_RENDER_PROCESS_CANCELLED", "TRANSIENT", "Video process was cancelled."));
      input.signal?.addEventListener("abort", abort, { once: true });
      child.once("error", (error) => { terminate(error); });
      child.once("close", (exitCode) => {
        closed = true; markClosed(); if (settled || terminationError !== undefined) return; settled = true; cleanup();
        resolvePromise({ exitCode: exitCode ?? -1, stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8") });
      });
      if (input.signal?.aborted === true) abort();
    });
  }
}

function canonicalInternalPath(path: string, parent: string, expectedLeaf: string): string {
  if (/[\u0000-\u001f\u007f]/u.test(path) || !isAbsolute(path) || basename(path) !== expectedLeaf || dirname(path) !== parent || resolve(path) !== path) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Renderer paths must be canonical controlled workspace leaves.");
  return path;
}

function samePath(first: string, second: string): boolean {
  return process.platform === "win32" ? first.toLowerCase() === second.toLowerCase() : first === second;
}

async function canonicalUnlinkedDirectory(path: string, field: string): Promise<string> {
  const absolute = resolve(path); const pathStat = await lstat(absolute); const resolved = await realpath(absolute);
  if (!pathStat.isDirectory() || pathStat.isSymbolicLink() || !samePath(absolute, resolved)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", `${field} must be a canonical directory without symlinks, junctions, or reparse-point aliases.`);
  return resolved;
}

function assertSourceLeaf(request: Extract<SegmentRenderRequestV1["source"], { readonly kind: "ASSET" }>): void {
  const extensions: Readonly<Record<typeof request.mediaType, readonly string[]>> = { "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"], "image/webp": [".webp"], "video/mp4": [".mp4"] };
  const leaf = request.fileName; const lower = leaf.toLowerCase();
  if (!Object.hasOwn(extensions, request.mediaType) || leaf.trim() === "" || leaf !== leaf.trim() || leaf.includes("/") || leaf.includes("\\") || /^[a-zA-Z]:/u.test(leaf) || /[\u0000-\u001f\u007f]/u.test(leaf) || !extensions[request.mediaType].some((extension) => lower.endsWith(extension))) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Asset source leaf or extension is not allowlisted.");
}

function assertOfficialRuntime(request: SegmentRenderRequestV1): void {
  const expected = officialVideoFfmpegRuntimeProofV1; const actual = request.runtime;
  if (request.renderProfileVersion !== officialVideoRenderProfileV1.profileVersion || request.renderProfileContentHash !== officialVideoRenderProfileV1.contentHash || request.segmentPolicyVersion !== officialSegmentRenderPolicyV1.policyVersion || request.segmentPolicyContentHash !== officialSegmentRenderPolicyV1.contentHash || actual.schemaVersion !== expected.schemaVersion || actual.runtimeVersion !== expected.runtimeVersion || actual.ffmpegVersion !== expected.ffmpegVersion || actual.ffprobeVersion !== expected.ffprobeVersion || actual.imageReference !== expected.imageReference || actual.imageDigest !== expected.imageDigest || actual.platform !== expected.platform || actual.architecture !== expected.architecture || actual.capabilitiesHash !== expected.capabilitiesHash || actual.reportHash !== expected.reportHash || actual.capabilities.length !== expected.capabilities.length || actual.capabilities.some((capability, index) => capability !== expected.capabilities[index])) return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "Render request does not name the published video policies and FFmpeg runtime proof.");
}

const storyboardFont = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

function creditLayout(shot: NonNullable<SegmentRenderRequestV1["storyboard"]>["shots"][number], width: number): { text: string; fontSize: number } {
  const credit = shot.scaleLabel === null ? shot.attribution : shot.scaleLabel + " — " + shot.attribution;
  for (let fontSize = 22; fontSize >= 8; fontSize -= 1) {
    const columns = Math.floor((width - 32) / (fontSize * 0.65));
    const text = wrapCredit(credit, columns);
    if (text.split("\n").length * (fontSize + 3) <= 84) return { text, fontSize };
  }
  return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Complete attribution cannot fit the approved storyboard layout.");
}

function holdStill(input: string, output: string, frameCount: number): string {
  return "[" + input + "]loop=loop=-1:size=1:start=0,trim=end_frame=" + frameCount + ",setpts=N/(30*TB)[" + output + "]";
}

function storyboardTextPath(workspace: string, fileName: string): string {
  const file = canonicalInternalPath(join(workspace, "input", fileName), join(workspace, "input"), fileName);
  return "'" + file.replaceAll("\\", "/").replaceAll("'", "'\\''").replaceAll(":", "\\:") + "'";
}

function cameraAxis(start: number, end: number, frameCount: number): string {
  return start.toFixed(12) + "+(" + (end - start).toFixed(12) + ")*on/" + Math.max(1, frameCount - 1);
}

function storyboardFrameCounts(
  shots: NonNullable<SegmentRenderRequestV1["storyboard"]>["shots"],
  frameCount: number,
  simultaneous: boolean,
): readonly number[] {
  if (simultaneous) return shots.map(() => frameCount);
  const totalWeight = shots.reduce((sum, shot) => sum + shot.durationMs, 0);
  let weight = 0;
  let previousFrame = 0;
  return shots.map((shot) => {
    weight += shot.durationMs;
    const endFrame = Math.round(frameCount * weight / totalWeight);
    const length = endFrame - previousFrame;
    previousFrame = endFrame;
    if (length < 1) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Narrative timing cannot allocate at least one frame to each approved shot.");
    return length;
  });
}

function storyboardFilter(request: SegmentRenderRequestV1 & { storyboard: NonNullable<SegmentRenderRequestV1["storyboard"]> }, workspace: string): string {
  const { shots, layout, manufactureDisclaimer, graphic, photoTransition } = request.storyboard;
  const simultaneous = layout === "PANELS_SIMULTANEOUS";
  const panelWidth = simultaneous ? 1920 / shots.length : 1920;
  const imageWidth = panelWidth - 32;
  const imageHeight = 758;
  const background = "0x" + officialSegmentRenderPolicyV1.templateBackgroundRgb;
  const frameCounts = storyboardFrameCounts(shots, request.scene.frameCount, simultaneous);
  const credits = shots.map((shot, index) => {
    const credit = creditLayout(shot, panelWidth);
    return ",drawtext=fontfile=" + storyboardFont + ":textfile=" + storyboardTextPath(workspace, "credit-" + (index + 1) + ".txt") +
      ":expansion=none:fontcolor=white:fontsize=" + credit.fontSize + ":line_spacing=3:x=(w-tw)/2:y=20";
  });
  const graphs = shots.map((shot, index) => {
    const [x, y, w, h] = shot.cropNormalizedXYWH;
    const crop = "crop=iw*" + w + ":ih*" + h + ":iw*" + x + ":ih*" + y + ":exact=1";
    const scale = (width: number, height: number) =>
      ",scale=" + width + ":" + height + ":force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv,setsar=1,format=yuv420p";
    let framing = scale(imageWidth, imageHeight);
    if (shot.motion !== undefined) {
      const { start, end } = shot.motion;
      const frameCount = frameCounts[index]!;
      framing = scale(imageWidth * 2, imageHeight * 2) +
        ",pad=" + imageWidth * 2 + ":" + imageHeight * 2 + ":(ow-iw)/2:(oh-ih)/2:color=" + background +
        ",zoompan=z='" + cameraAxis(start.zoom, end.zoom, frameCount) +
        "':x='(iw-iw/zoom)*(" + cameraAxis(start.focusX, end.focusX, frameCount) +
        ")':y='(ih-ih/zoom)*(" + cameraAxis(start.focusY, end.focusY, frameCount) +
        ")':d=" + frameCount + ":s=" + imageWidth + "x" + imageHeight + ":fps=30,setsar=1";
    }
    const timeline = shot.videoInterval === undefined ? "" : "setpts=PTS-STARTPTS,fps=30:start_time=0,";
    return "[" + index + ":v]" + timeline + crop + framing +
      ",pad=" + panelWidth + ":1080:(ow-iw)/2:145+(758-ih)/2:color=" + background +
      (photoTransition === undefined ? credits[index]! : "") + "[pic" + index + "]";
  });
  if (simultaneous && shots.every((shot) => shot.motion === undefined)) {
    graphs.push(shots.map((_, index) => "[pic" + index + "]").join("") + "hstack=inputs=" + shots.length + "[still]");
    graphs.push(holdStill("still", "storyboard", request.scene.frameCount));
  } else {
    const clips = shots.map((shot, index) => {
      const picture = "pic" + index;
      const clip = "clip" + index;
      const frames = frameCounts[index]!;
      const input = photoTransition === undefined ? clip : "fade-input" + index;
      if (shot.videoInterval !== undefined) {
        graphs.push("[" + picture + "]trim=end_frame=" + frames + ",setpts=N/(30*TB)[" + clip + "]");
      } else {
        graphs.push(shot.motion === undefined ? holdStill(picture, input, frames) : "[" + picture + "]null[" + input + "]");
      }
      if (photoTransition !== undefined) {
        const fadesIn = index > 0;
        const fadesOut = index + 1 < shots.length;
        const fadeLength = Math.min(6, Math.floor((frames - 1) / (Number(fadesIn) + Number(fadesOut))));
        if (fadeLength < 1) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Photo transition requires enough allocated shot frames.");
        const fadeIn = fadesIn ? ",fade=t=in:s=0:n=" + fadeLength : "";
        const fadeOut = fadesOut ? ",fade=t=out:s=" + (frames - 1 - fadeLength) + ":n=" + fadeLength : "";
        graphs.push("[" + input + "]null" + fadeIn + fadeOut + credits[index]! + "[" + clip + "]");
      }
      return "[" + clip + "]";
    });
    const assembly = simultaneous ? "hstack=inputs=" + clips.length : "concat=n=" + clips.length + ":v=1:a=0";
    graphs.push(clips.join("") + assembly + "[storyboard]");
  }
  const picture = graphic === undefined ? "[storyboard]" : "[documentary]";
  if (graphic !== undefined) {
    graphs.push("[storyboard][" + shots.length + ":v]overlay=W-w-48:H-h-144:shortest=1:eof_action=endall[documentary]");
  }
  graphs.push(manufactureDisclaimer === null
    ? picture + "null[render]"
    : picture + "drawtext=fontfile=" + storyboardFont + ":textfile=" + storyboardTextPath(workspace, "disclaimer.txt") + ":expansion=none:fontcolor=white:fontsize=24:x=(w-tw)/2:y=110[render]");
  return graphs.join(";");
}

export function buildSegmentFfmpegArgumentsV1(request: SegmentRenderRequestV1, workspace: string, inputPath: string | null | readonly string[], outputPath: string, graphicPath?: string): readonly string[] {
  const output = canonicalInternalPath(outputPath, join(workspace, "output"), "segment.tmp.mp4");
  let expectedFrames: number; let expectedMovement: SegmentRenderRequestV1["movement"];
  try { expectedFrames = computeSegmentFrameCountV1(request.scene.durationMs, officialVideoRenderProfileV1, request.scene.startMs); expectedMovement = request.storyboard === undefined ? selectSegmentMovementV1({ scenePosition: request.scene.position, templateOnly: request.source.kind === "TEMPLATE_ONLY" }) : "STATIC"; }
  catch (error) { return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Scene timing or position is outside the published policy.", error); }
  if (request.scene.frameCount !== expectedFrames || request.scene.endMs - request.scene.startMs !== request.scene.durationMs) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Scene timing and frame count do not match the published policy.");
  if (request.movement !== expectedMovement) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Movement does not match the published assignment policy.");
  const args: string[] = ["-nostdin", "-hide_banner", "-loglevel", "error", "-cpuflags", "mmx2"];
  let mappedVideo = "0:v:0";
  if ((request.storyboard?.graphic === undefined) !== (graphicPath === undefined)) {
    return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Graphic media must bind to an approved storyboard graphic.");
  }
  if (request.storyboard !== undefined) {
    const canonical = rehydrateSegmentRenderRequestV1(request);
    const storyboard = canonical.storyboard!;
    if (!Array.isArray(inputPath) || inputPath.length !== storyboard.shots.length) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard rendering requires one controlled input per shot.");
    if (storyboard.shots.some((shot) => shot.videoInterval !== undefined)) args.push("-max_alloc", "67108864");
    for (const [index, shot] of storyboard.shots.entries()) {
      assertSourceLeaf(shot.source);
      const input = canonicalInternalPath(inputPath[index]!, join(workspace, "input"), shot.source.fileName);
      if (shot.videoInterval === undefined) {
        args.push("-f", "image2", "-framerate", "30", "-pattern_type", "none", "-i", input);
      } else {
        const { startMs, endMs } = shot.videoInterval;
        args.push("-protocol_whitelist", "file", "-format_whitelist", "mov", "-enable_drefs", "0", "-use_absolute_path", "0",
          "-max_pixels", "2073600", "-an", "-sn", "-dn", "-ss", (startMs / 1000).toFixed(3),
          "-t", ((endMs - startMs) / 1000).toFixed(3), "-i", input);
      }
    }
    if (graphicPath !== undefined) {
      args.push("-f", "image2", "-framerate", "30", "-start_number", "0", "-i",
        canonicalInternalPath(graphicPath, join(workspace, "input"), "documentary-graphic-%04d.png"));
    }
    args.push("-filter_complex_threads", "1", "-filter_complex", storyboardFilter({ ...canonical, storyboard }, workspace));
    mappedVideo = "[render]";
  } else if (request.source.kind === "TEMPLATE_ONLY") {
    if (inputPath !== null || request.movement !== "STATIC") return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Template rendering accepts no local input or movement.");
    args.push("-f", "lavfi", "-i", `color=c=0x${officialSegmentRenderPolicyV1.templateBackgroundRgb}:s=1920x1080:r=30`);
  } else {
    if (typeof inputPath !== "string") return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Asset rendering requires a controlled local input.");
    assertSourceLeaf(request.source);
    const input = canonicalInternalPath(inputPath, join(workspace, "input"), request.source.fileName);
    args.push("-loop", "1", "-framerate", "30", "-i", input);
    const startZoom = officialSegmentRenderPolicyV1.slowZoom.startScalePpm / 1_000_000;
    const endZoom = officialSegmentRenderPolicyV1.slowZoom.endScalePpm / 1_000_000;
    const zoomStep = (endZoom - startZoom) / Math.max(1, request.scene.frameCount - 1);
    const filter = request.movement === "STATIC"
      ? "scale=1920:1080:force_original_aspect_ratio=increase:out_range=tv,crop=1920:1080,setsar=1,fps=30,format=yuv420p"
      : request.movement === "SLOW_ZOOM_IN"
        ? `scale=3840:2160:force_original_aspect_ratio=increase:out_range=tv,crop=3840:2160,zoompan=z='min(${startZoom.toFixed(2)}+${zoomStep.toFixed(12)}*on,${endZoom.toFixed(2)})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps=30,setsar=1,format=yuv420p`
        : failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Movement is outside the published allowlist.");
    args.push("-vf", filter);
  }
  args.push(
    "-map", mappedVideo, "-frames:v", String(request.scene.frameCount), "-an", "-c:v", "libx264", "-x264opts", "asm=1007", "-preset", "medium",
    "-profile:v", "high", "-level:v", "4.0", "-pix_fmt", "yuv420p", "-r", "30", "-fps_mode", "cfr",
    "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-threads", "1", "-map_metadata", "-1",
    "-fflags", "+bitexact", "-flags:v", "+bitexact", "-video_track_timescale", "90000", "-movflags", "+faststart",
    "-fs", String(officialSegmentRenderPolicyV1.bounds.maximumOutputBytes), "-y", output,
  );
  return Object.freeze(args);
}

function wrapCredit(value: string, columns: number): string {
  const lines: string[] = [];
  let line = "";
  for (const word of value.split(/\s+/u)) {
    const characters = Array.from(word);
    while (characters.length > columns) {
      if (line !== "") { lines.push(line); line = ""; }
      lines.push(characters.splice(0, columns).join(""));
    }
    const tail = characters.join("");
    if (line !== "" && Array.from(line + " " + tail).length > columns) { lines.push(line); line = ""; }
    if (tail !== "") line = line === "" ? tail : line + " " + tail;
  }
  if (line !== "") lines.push(line);
  return lines.join("\n");
}

async function materializeAsset(path: string, bytes: Uint8Array | null, expectedSha256: string): Promise<void> {
  if (bytes === null || bytes.byteLength < 1 || bytes.byteLength > officialSegmentRenderPolicyV1.bounds.maximumInputBytes || sha256(bytes) !== expectedSha256) return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "Materialized asset does not match render identity.");
  await writeFile(path, bytes, { flag: "wx", mode: 0o400 });
  await chmod(path, 0o400);
  const sourceStat = await lstat(path);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || !samePath(path, await realpath(path))) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Materialized asset is not a regular unlinked file.");
}

type JsonRecord = Record<string, unknown>;
function record(value: unknown, field: string): JsonRecord { if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", `${field} must be a plain object.`); return value as JsonRecord; }
function integerText(value: unknown, field: string): number { if (typeof value !== "string" || !/^[0-9]+$/u.test(value)) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", `${field} must be integer text.`); const number = Number(value); return Number.isSafeInteger(number) ? number : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", `${field} is unbounded.`); }

export function parseSegmentFfprobeJsonV1(output: string): SegmentMediaProbeV1 {
  if (typeof output !== "string" || output.length < 2 || output.length > officialSegmentRenderPolicyV1.bounds.maximumCapturedOutputBytes) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "ffprobe output is absent or unbounded.");
  let parsed: unknown; try { parsed = JSON.parse(output); } catch (error) { return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "ffprobe output is not JSON.", error); }
  const root = record(parsed, "ffprobe root");
  if (!Array.isArray(root.streams) || root.streams.length < 1 || root.streams.length > 8) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "ffprobe streams are invalid.");
  const streams = root.streams.map((value, index) => record(value, `ffprobe stream ${index}`));
  const video = streams.filter((stream) => stream.codec_type === "video"); const audio = streams.filter((stream) => stream.codec_type === "audio");
  if (video.length !== 1 || streams.length !== 1) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Rendered segment must contain exactly one video stream and no other streams.");
  const stream = video[0]!; const format = record(root.format, "ffprobe format");
  const duration = typeof stream.duration === "string" ? stream.duration : format.duration;
  if (typeof duration !== "string" || !/^[0-9]+(?:\.[0-9]+)?$/u.test(duration)) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "ffprobe duration is invalid.");
  const durationMs = Math.round(Number(duration) * 1_000);
  if (!Number.isSafeInteger(durationMs)) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "ffprobe duration is unbounded.");
  return Object.freeze({
    codecName: stream.codec_name === "h264" ? "h264" : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Video codec is not H.264."),
    profile: stream.profile === "High" || stream.profile === "100" || stream.profile === 100 ? "High" : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Video profile is not High."),
    level: stream.level === 40 ? 40 : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Video level is not 4.0."),
    pixelFormat: stream.pix_fmt === "yuv420p" ? "yuv420p" : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Pixel format is not yuv420p."),
    width: stream.width === 1920 ? 1920 : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Video width is invalid."),
    height: stream.height === 1080 ? 1080 : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Video height is invalid."),
    frameRate: stream.avg_frame_rate === "30/1" && stream.r_frame_rate === "30/1" ? "30/1" : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Video is not CFR 30."),
    timeBase: stream.time_base === "1/90000" ? "1/90000" : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Video timebase is invalid."),
    frameCount: integerText(stream.nb_read_frames, "ffprobe frame count"), durationMs, audioStreamCount: audio.length === 0 ? 0 : failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Rendered segment must be silent."),
  });
}

export class FfmpegSegmentRenderer implements SegmentRenderer {
  private readonly runner: VideoProcessRunner; private readonly temporaryRoot: string; private readonly globalLockPath: string; private proofPromise: Promise<void> | null = null;
  public constructor(private readonly options: FfmpegSegmentRendererOptions) {
    if (options.ffmpegPath.trim() === "" || options.ffprobePath.trim() === "") failure("SEGMENT_RENDER_PROCESS_UNAVAILABLE", "PERMANENT", "FFmpeg and ffprobe paths are required.");
    this.runner = options.runner ?? new NodeVideoProcessRunner(); this.temporaryRoot = options.temporaryRoot ?? tmpdir(); this.globalLockPath = options.globalLockPath ?? join(tmpdir(), "mediapilot-video-render-global.lock");
    if (!isAbsolute(this.globalLockPath) || resolve(this.globalLockPath) !== this.globalLockPath || /[\u0000-\u001f\u007f]/u.test(this.globalLockPath)) failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "The host-wide render lock path must be canonical and absolute.");
  }
  public async render(input: Parameters<SegmentRenderer["render"]>[0]): Promise<SegmentRendererExecutionV1> {
    return await withHostRenderSlot(this.globalLockPath, input.signal, async () => await this.renderWithSlot(input));
  }
  private async renderWithSlot(input: Parameters<SegmentRenderer["render"]>[0]): Promise<SegmentRendererExecutionV1> {
    assertOfficialRuntime(input.request);
    const { renderIdentity: _identity, ...identityPayload } = input.request;
    if (input.request.renderIdentity !== computeSegmentRenderIdentityV1(identityPayload)) return failure("SEGMENT_RENDER_IDENTITY_MISMATCH", "PERMANENT", "Render request identity changed before FFmpeg execution.");
    const root = await canonicalUnlinkedDirectory(this.temporaryRoot, "Renderer temporary root"); const workspace = await mkdtemp(join(root, "mpf-segment-"));
    try {
      const resolvedWorkspace = await canonicalUnlinkedDirectory(workspace, "Renderer scratch workspace"); if (!resolvedWorkspace.startsWith(`${root}${sep}`)) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Scratch workspace escaped its controlled root.");
      const inputDirectory = join(resolvedWorkspace, "input"); const outputDirectory = join(resolvedWorkspace, "output");
      await mkdir(inputDirectory, { mode: 0o700 }); await mkdir(outputDirectory, { mode: 0o700 });
      await this.proof(resolvedWorkspace, input.signal);
      let sourcePath: string | null | readonly string[] = null;
      let graphicPath: string | undefined;
      if (input.request.storyboard !== undefined) {
        const { storyboard } = rehydrateSegmentRenderRequestV1(input.request);
        const supplied = input.storyboardSourceBytes;
        if (storyboard === undefined || supplied?.length !== storyboard.shots.length || input.sourceBytes === null || sha256(input.sourceBytes) !== storyboard.shots[0]!.source.assetSha256) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard assets are incomplete.");
        if (supplied.reduce((total, bytes) => total + bytes.byteLength, 0) > officialSegmentRenderPolicyV1.bounds.maximumInputBytes) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard media bytes exceed the bounded scene input.");
        const paths: string[] = [];
        const width = storyboard.layout === "PANELS_SIMULTANEOUS" ? 1920 / storyboard.shots.length : 1920;
        for (const [index, shot] of storyboard.shots.entries()) {
          assertSourceLeaf(shot.source);
          const path = canonicalInternalPath(join(inputDirectory, shot.source.fileName), inputDirectory, shot.source.fileName);
          await materializeAsset(path, supplied[index] ?? null, shot.source.assetSha256);
          await writeFile(join(inputDirectory, "credit-" + (index + 1) + ".txt"), creditLayout(shot, width).text, { flag: "wx", mode: 0o400 });
          paths.push(path);
        }
        if (storyboard.manufactureDisclaimer !== null) await writeFile(join(inputDirectory, "disclaimer.txt"), wrapCredit(storyboard.manufactureDisclaimer, 110), { flag: "wx", mode: 0o400 });
        if (storyboard.graphic !== undefined) {
          graphicPath = canonicalInternalPath(join(inputDirectory, "documentary-graphic-%04d.png"), inputDirectory, "documentary-graphic-%04d.png");
          const { renderDocumentaryGraphic } = await import("./remotion-documentary-graphic.js");
          await renderDocumentaryGraphic(storyboard.graphic, input.request.scene.frameCount, inputDirectory,
            this.options.chromiumExecutable ?? process.env.MEDIAPILOT_REMOTION_CHROMIUM_PATH, input.signal);
        }
        sourcePath = paths;
      } else if (input.storyboardSourceBytes !== undefined) {
        return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Storyboard bytes require exact storyboard authority.");
      } else if (input.request.source.kind === "ASSET") {
        assertSourceLeaf(input.request.source);
        sourcePath = canonicalInternalPath(join(inputDirectory, input.request.source.fileName), inputDirectory, input.request.source.fileName);
        await materializeAsset(sourcePath, input.sourceBytes, input.request.source.assetSha256);
      } else if (input.sourceBytes !== null) return failure("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Template rendering cannot materialize an asset.");
      const temporaryOutput = join(outputDirectory, "segment.tmp.mp4"); const finalOutput = join(outputDirectory, "segment.mp4");
      await this.execute(this.options.ffmpegPath, buildSegmentFfmpegArgumentsV1(input.request, resolvedWorkspace, sourcePath, temporaryOutput, graphicPath), resolvedWorkspace, input.signal);
      const temporaryStat = await stat(temporaryOutput); if (!temporaryStat.isFile() || temporaryStat.size < 32 || temporaryStat.size > officialSegmentRenderPolicyV1.bounds.maximumOutputBytes) return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "FFmpeg output is absent or outside bounds.");
      const temporaryBytes = new Uint8Array(await readFile(temporaryOutput)); if (temporaryBytes.byteLength !== temporaryStat.size || Buffer.from(temporaryBytes.slice(4, 8)).toString("ascii") !== "ftyp") return failure("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "FFmpeg output is truncated or not an MP4.");
      try { await rename(temporaryOutput, finalOutput); } catch (error) { return failure("SEGMENT_RENDER_RESULT_UNCERTAIN", "RECONCILIATION_REQUIRED", "Segment promotion outcome is uncertain.", error); }
      const probe = await this.execute(this.options.ffprobePath, ["-v", "error", "-count_frames", "-show_entries", "stream=codec_type,codec_name,profile,level,pix_fmt,width,height,r_frame_rate,avg_frame_rate,time_base,nb_read_frames,duration:format=duration", "-of", "json", finalOutput], resolvedWorkspace, input.signal);
      const finalBytes = new Uint8Array(await readFile(finalOutput)); if (sha256(finalBytes) !== sha256(temporaryBytes)) return failure("SEGMENT_RENDER_RESULT_UNCERTAIN", "RECONCILIATION_REQUIRED", "Promoted segment changed after atomic rename.");
      return Object.freeze({ bytes: finalBytes, media: parseSegmentFfprobeJsonV1(probe.stdout) });
    } finally { await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  }
  private async execute(executable: string, args: readonly string[], cwd: string, signal?: AbortSignal): Promise<VideoProcessExecution> {
    let result: VideoProcessExecution;
    try { result = await this.runner.run({ executable, arguments: args, cwd, timeoutMs: officialSegmentRenderPolicyV1.bounds.processTimeoutMs, maximumCapturedOutputBytes: officialSegmentRenderPolicyV1.bounds.maximumCapturedOutputBytes, ...(signal === undefined ? {} : { signal }) }); }
    catch (error) {
      if (error instanceof SegmentRenderError) throw error;
      const unavailable = error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";
      return failure(unavailable ? "SEGMENT_RENDER_PROCESS_UNAVAILABLE" : "SEGMENT_RENDER_PROCESS_FAILED", unavailable ? "PERMANENT" : "TRANSIENT", unavailable ? "Video process executable is unavailable." : "Video process could not be executed safely.", error);
    }
    if (result.exitCode !== 0) {
      const codecAbsent = /unknown encoder|encoder .* not found|no such filter/iu.test(result.stderr);
      return failure(codecAbsent ? "SEGMENT_RENDER_CODEC_UNAVAILABLE" : "SEGMENT_RENDER_PROCESS_FAILED", "PERMANENT", codecAbsent ? "Pinned video runtime lacks a required codec or filter." : "Video process exited unsuccessfully.");
    }
    return result;
  }
  private async proof(cwd: string, signal?: AbortSignal): Promise<void> {
    if (this.proofPromise === null) this.proofPromise = (async () => {
      try { await attestVideoFfmpegRuntimeV1({ ffmpegPath: this.options.ffmpegPath, ffprobePath: this.options.ffprobePath, cwd, timeoutMs: officialSegmentRenderPolicyV1.bounds.processTimeoutMs, maximumCapturedOutputBytes: officialSegmentRenderPolicyV1.bounds.maximumCapturedOutputBytes, ...(signal === undefined ? {} : { signal }), execute: async ({ executable, arguments: args, cwd: proofCwd, signal: proofSignal }) => await this.execute(executable, args, proofCwd, proofSignal) }); }
      catch (error) { return failure("SEGMENT_RENDER_PROCESS_UNAVAILABLE", "PERMANENT", "Executed binaries do not match the complete published OCI build and capability fingerprints.", error); }
    })();
    const proof = this.proofPromise;
    try { return await proof; }
    catch (error) { if (this.proofPromise === proof) this.proofPromise = null; throw error; }
  }
}
