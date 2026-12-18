import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";

import { DirectImageQuarantineError, SegmentRenderError } from "@mediapilot/application";
import { join, resolve, sep } from "node:path";

import { directImageMaximumBytesV1, normalizeQuarantineVideoProbeV1, type QuarantineVideoProbeV1 } from "@mediapilot/domain";
import type { VideoProcessRunner } from "./ffmpeg-segment-renderer.js";

const mp4Brands = new Set(["isom", "iso2", "mp41", "mp42", "avc1"]);
const mp4Boxes = new Set(["ftyp", "moov", "mdat", "free", "skip"]);
const maxProbeSeconds = 120;
const maxFrameRate = 60;
const maxDimension = 1920;
const maxPixelCount = 1920 * 1080;
const maxAllocationBytes = 64 * 1024 * 1024;
const processBudgetMs = 30_000;

function hasBoundedMp4Boxes(bytes: Uint8Array): boolean {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let movie = false;
  let media = false;
  let offset = 0;
  let count = 0;
  while (offset + 8 <= view.length && count < 64) {
    const size = view.readUInt32BE(offset);
    const type = view.toString("latin1", offset + 4, offset + 8);
    if (size < 8 || size > view.length - offset || !mp4Boxes.has(type)) return false;
    if (count === 0) {
      if (type !== "ftyp" || size < 16 || size % 4 !== 0 || !mp4Brands.has(view.toString("latin1", offset + 8, offset + 12))) return false;
    } else if (type === "ftyp") return false;
    if (type === "moov") {
      if (movie) return false;
      movie = true;
    }
    if (type === "mdat" && size > 8) media = true;
    offset += size;
    count += 1;
  }
  return offset === view.length && movie && media;
}

interface ProbedStream {
  readonly index?: unknown;
  readonly codec_type?: unknown;
  readonly codec_name?: unknown;
  readonly codec_tag_string?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly time_base?: unknown;
  readonly start_pts?: unknown;
  readonly duration_ts?: unknown;
  readonly nb_read_frames?: unknown;
  readonly nb_frames?: unknown;
  readonly avg_frame_rate?: unknown;
  readonly r_frame_rate?: unknown;
  readonly disposition?: Readonly<{ attached_pic?: unknown }>;
}

function rational(value: unknown): readonly [number, number] | null {
  if (typeof value !== "string") return null;
  const match = /^([1-9]\d{0,9})\/([1-9]\d{0,9})$/u.exec(value);
  return match === null ? null : [Number(match[1]), Number(match[2])];
}

function withinFrameRate(value: unknown): boolean {
  const ratio = rational(value);
  return ratio !== null && ratio[0] <= maxFrameRate * ratio[1];
}

function readTrack(stdout: string, countFrames: boolean): QuarantineVideoProbeV1 | null {
  try {
    const { streams } = JSON.parse(stdout) as { streams?: ProbedStream[] };
    if (!Array.isArray(streams) || streams.length < 1 || streams.length > 2) return null;
    const videos = streams.filter((stream) => stream.codec_type === "video");
    if (videos.length !== 1 || streams.some((stream) => stream.codec_type !== "video" &&
      !(stream.codec_type === "audio" && stream.codec_name === "aac" && stream.codec_tag_string === "mp4a"))) return null;
    const stream = videos[0]!;
    const frames = countFrames ? stream.nb_read_frames : stream.nb_frames;
    const timeBase = rational(stream.time_base);
    if (stream.codec_name !== "h264" || stream.codec_tag_string !== "avc1" ||
      stream.disposition?.attached_pic !== 0 || stream.start_pts !== 0 || timeBase === null ||
      !withinFrameRate(stream.avg_frame_rate) || !withinFrameRate(stream.r_frame_rate) ||
      typeof frames !== "string" || !/^[1-9]\d{0,3}$/u.test(frames) || Number(frames) > maxProbeSeconds * maxFrameRate) return null;
    const track = normalizeQuarantineVideoProbeV1({
      schemaVersion: "quarantine-video-probe.v1",
      mimeType: "video/mp4",
      codec: "h264",
      streamIndex: stream.index,
      width: stream.width,
      height: stream.height,
      timeBaseNumerator: timeBase[0],
      timeBaseDenominator: timeBase[1],
      durationTicks: stream.duration_ts,
      decodedFrames: Number(frames),
    });
    if (track.width > maxDimension || track.height > maxDimension || track.width * track.height > maxPixelCount ||
      BigInt(track.durationTicks) * BigInt(track.timeBaseNumerator) > BigInt(maxProbeSeconds * track.timeBaseDenominator)) return null;
    return track;
  } catch {
    return null;
  }
}

export async function inspectQuarantinedMp4V1(bytes: Uint8Array, input: Readonly<{
  runner: VideoProcessRunner;
  executable: string;
  temporaryRoot?: string;
}>): Promise<QuarantineVideoProbeV1 | null | undefined> {
  if (Buffer.from(bytes.subarray(4, 8)).toString("latin1") !== "ftyp") return undefined;
  if (bytes.byteLength > directImageMaximumBytesV1 || !hasBoundedMp4Boxes(bytes)) return null;
  try {
    return await inspectMp4(bytes, input);
  } catch (error) {
    if (error instanceof SegmentRenderError &&
      (error.code === "SEGMENT_RENDER_PROCESS_TIMEOUT" || error.code === "SEGMENT_RENDER_OUTPUT_INVALID")) return null;
    throw new DirectImageQuarantineError("DIRECT_VIDEO_INSPECTION_DEFERRED", "The video probe runtime is unavailable; the upload remains quarantined.");
  }
}

async function inspectMp4(bytes: Uint8Array, input: Readonly<{
  runner: VideoProcessRunner;
  executable: string;
  temporaryRoot?: string;
}>): Promise<QuarantineVideoProbeV1 | null> {
  const root = await realpath(resolve(input.temporaryRoot ?? tmpdir()));
  const workspace = await mkdtemp(join(root, "mpf-quarantine-video-"));
  if (!resolve(workspace).startsWith(root + sep)) return null;
  try {
    const inputDirectory = join(workspace, "input");
    await mkdir(inputDirectory, { mode: 0o700 });
    await mkdir(join(workspace, "output"), { mode: 0o700 });
    const path = join(inputDirectory, "quarantine.mp4");
    await writeFile(path, bytes, { flag: "wx", mode: 0o400 });
    await chmod(path, 0o400);
    const started = performance.now();
    async function read(countFrames: boolean): Promise<QuarantineVideoProbeV1 | null> {
      const remaining = Math.floor(processBudgetMs - (performance.now() - started));
      if (remaining <= 0) return null;
      // Stream discovery can decode frames. Apply both limits before the full frame count.
      const result = await input.runner.run({
        executable: input.executable,
        arguments: [
          "-v", "error", "-max_pixels", String(maxPixelCount), "-max_alloc", String(maxAllocationBytes),
          "-protocol_whitelist", "file", "-format_whitelist", "mov", "-enable_drefs", "0",
          "-use_absolute_path", "0", ...(countFrames ? ["-count_frames"] : []), "-show_entries",
          "stream=index,codec_type,codec_name,codec_tag_string,width,height,time_base,start_pts,duration_ts,avg_frame_rate,r_frame_rate,nb_frames,nb_read_frames:stream_disposition=attached_pic",
          "-of", "json", path,
        ],
        cwd: workspace,
        timeoutMs: remaining,
        maximumCapturedOutputBytes: 16_384,
      });
      // FFprobe reports invalid media with code 1. Docker's other exit codes are uncertain.
      if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error("Uncertain video probe exit.");
      return result.exitCode === 0 && result.stderr.trim() === "" ? readTrack(result.stdout, countFrames) : null;
    }
    const declared = await read(false);
    if (declared === null) return null;
    const decoded = await read(true);
    return isDeepStrictEqual(declared, decoded) ? decoded : null;
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}
