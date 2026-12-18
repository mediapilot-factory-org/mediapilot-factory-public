import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";

import { VideoConcatError, type VideoConcatenator, type VideoMasterMediaProbeV1, type VideoTimelineFrameV1 } from "@mediapilot/application";
import { officialVideoConcatPolicyV1, type VideoMasterIdentityV1 } from "@mediapilot/domain";

import { attestVideoFfmpegRuntimeV1 } from "./attest-video-ffmpeg-runtime.js";
import { NodeVideoProcessRunner, parseSegmentFfprobeJsonV1, type VideoProcessExecution, type VideoProcessRunner } from "./ffmpeg-segment-renderer.js";
import { withHostRenderSlot } from "./host-render-lock.js";
import { officialVideoFfmpegRuntimeProofV1 } from "./video-ffmpeg-runtime.js";

export interface FfmpegVideoConcatenatorOptions { readonly ffmpegPath: string; readonly ffprobePath: string; readonly temporaryRoot?: string; readonly globalLockPath?: string; readonly runner?: VideoProcessRunner }
type JsonRecord = Record<string, unknown>;
function fail(code: ConstructorParameters<typeof VideoConcatError>[0], classification: ConstructorParameters<typeof VideoConcatError>[1], message: string, cause?: unknown): never { throw new VideoConcatError(code, classification, message, cause); }
async function hashFile(filePath: string): Promise<Readonly<{ readonly sizeBytes: number; readonly sha256: string }>> {
  const digest = createHash("sha256");
  let sizeBytes = 0;
  for await (const raw of createReadStream(filePath, { highWaterMark: 1_048_576 })) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
    sizeBytes += chunk.byteLength;
    digest.update(chunk);
  }
  return Object.freeze({ sizeBytes, sha256: digest.digest("hex") });
}
function samePath(left: string, right: string): boolean { return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right; }
async function canonicalDirectory(path: string, field: string): Promise<string> { const absolute = resolve(path); const entry = await lstat(absolute); const resolved = await realpath(absolute); if (!entry.isDirectory() || entry.isSymbolicLink() || !samePath(absolute, resolved)) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", `${field} must be a canonical directory without links or reparse points.`); return resolved; }
function internalPath(path: string, parent: string, leaf: string): string { if (!isAbsolute(path) || resolve(path) !== path || path !== join(parent, leaf)) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Concat paths must be controlled canonical leaves."); return path; }
function json(output: string, field: string): JsonRecord { let value: unknown; try { value = JSON.parse(output); } catch (error) { return fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", `${field} is not JSON.`, error); } if (value === null || typeof value !== "object" || Array.isArray(value)) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", `${field} root is invalid.`); return value as JsonRecord; }
function tick(value: unknown, field: string): number { if (typeof value === "number" && Number.isSafeInteger(value)) return value; if (typeof value !== "string" || !/^-?\d+$/u.test(value)) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", `${field} is not an observed integer tick.`); const parsed = Number(value); return Number.isSafeInteger(parsed) ? parsed : fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", `${field} is outside safe integer bounds.`); }
function observedFrame(index: number, timestampTicks: number, durationTicks: number): VideoTimelineFrameV1 { if (durationTicks !== 3_000) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Decoded frame duration does not match 30 fps in the published time base."); return Object.freeze({ index, timestampTicks, durationTicks: 3_000 as const }); }

/** Builds a concat-demuxer stream-copy command only from controlled scratch paths. */
export function buildVideoConcatFfmpegArgumentsV1(workspace: string, listPath: string, outputPath: string): readonly string[] { const list = internalPath(listPath, join(workspace, "input"), "concat.txt"); const output = internalPath(outputPath, join(workspace, "output"), "master.tmp.mp4"); return Object.freeze(["-nostdin", "-hide_banner", "-loglevel", "error", "-copyts", "-start_at_zero", "-f", "concat", "-safe", "1", "-i", list, "-map", "0:v:0", "-an", "-c:v", "copy", "-map_metadata", "-1", "-fflags", "+genpts", "-avoid_negative_ts", "disabled", "-movflags", "+faststart", "-fs", String(officialVideoConcatPolicyV1.bounds.maximumMasterBytes), "-y", output]); }

export function parseVideoMasterFfprobeV1(metadataOutput: string, packetsOutput: string, framesOutput: string, identity: VideoMasterIdentityV1): VideoMasterMediaProbeV1 {
  const metadata = json(metadataOutput, "Master metadata probe"); const format = metadata.format; if (format === null || typeof format !== "object" || Array.isArray(format) || Number((format as JsonRecord).start_time) !== 0) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Master presentation timeline must start exactly at zero.");
  let base; try { base = parseSegmentFfprobeJsonV1(metadataOutput); } catch (error) { return fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Master media does not satisfy the published profile.", error); }
  const packetRoot = json(packetsOutput, "Master packet probe"); if (!Array.isArray(packetRoot.packets) || packetRoot.packets.length !== identity.segments.reduce((sum, segment) => sum + segment.frameCount, 0)) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Packet probe does not contain exactly one video packet per expected frame."); const dts = packetRoot.packets.map((packet, index) => { if (packet === null || typeof packet !== "object" || Array.isArray(packet)) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Packet probe item is invalid."); return tick((packet as JsonRecord).dts, `packets[${index}].dts`); }); for (let index = 1; index < dts.length; index += 1) if (dts[index]! <= dts[index - 1]!) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Packet DTS is not strictly monotonic.");
  const frameRoot = json(framesOutput, "Master decoded-frame probe"); if (!Array.isArray(frameRoot.frames) || frameRoot.frames.length !== base.frameCount) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Decoded-frame probe count diverges from ffprobe metadata."); const frames = frameRoot.frames.map((candidate, index) => { if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Decoded-frame probe item is invalid."); const record = candidate as JsonRecord; const timestamp = tick(record.best_effort_timestamp, `frames[${index}].best_effort_timestamp`); const duration = tick(record.duration ?? record.pkt_duration, `frames[${index}].duration`); return observedFrame(index, timestamp, duration); }); if (frames.length < 1 || frames[0]!.timestampTicks !== 0) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "First decoded presentation frame does not start at zero."); for (let index = 1; index < frames.length; index += 1) if (frames[index]!.timestampTicks !== frames[index - 1]!.timestampTicks + frames[index - 1]!.durationTicks) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Decoded presentation timeline contains a gap or overlap.");
  let cumulative = 0; const boundaries = identity.segments.slice(0, -1).map((segment) => { cumulative += segment.frameCount; const before = frames[cumulative - 1]; const after = frames[cumulative]; if (before === undefined || after === undefined) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "A cumulative segment boundary cannot be observed."); const expectedTimestampTicks = cumulative * 3_000; const deviationTicks = after.timestampTicks - expectedTimestampTicks; if (deviationTicks !== 0 || before.timestampTicks + before.durationTicks !== after.timestampTicks) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "A cumulative segment boundary has a gap or overlap."); return Object.freeze({ afterScenePosition: segment.position, expectedCumulativeFrame: cumulative, expectedTimestampTicks, observedFrameBefore: before, observedFrameAfter: after, deviationTicks: 0 as const, verdict: "PASS" as const }); });
  return Object.freeze({ ...base, startTimeMs: 0 as const, timeline: Object.freeze({ schemaVersion: "video-master-timeline-proof.v1" as const, timeBase: "1/90000" as const, packetCount: dts.length, firstDtsTicks: dts[0]!, lastDtsTicks: dts[dts.length - 1]!, packetDtsMonotonic: true as const, frameDurationTicks: 3_000 as const, frameCount: frames.length, firstFrame: frames[0]!, lastFrame: frames[frames.length - 1]!, presentationContinuous: true as const, boundaries: Object.freeze(boundaries) }) });
}

export class FfmpegVideoConcatenator implements VideoConcatenator {
  private readonly runner: VideoProcessRunner; private readonly temporaryRoot: string; private readonly globalLockPath: string; private proofPromise: Promise<void> | null = null;
  public constructor(private readonly options: FfmpegVideoConcatenatorOptions) { if (options.ffmpegPath.trim() === "" || options.ffprobePath.trim() === "") fail("VIDEO_CONCAT_PROCESS_UNAVAILABLE", "PERMANENT", "FFmpeg and ffprobe paths are required."); this.runner = options.runner ?? new NodeVideoProcessRunner(); this.temporaryRoot = options.temporaryRoot ?? tmpdir(); this.globalLockPath = options.globalLockPath ?? join(tmpdir(), "mediapilot-video-render-global.lock"); if (!isAbsolute(this.globalLockPath) || resolve(this.globalLockPath) !== this.globalLockPath) fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "The host-wide render lock path must be canonical and absolute."); }
  public async concatenate(input: Parameters<VideoConcatenator["concatenate"]>[0]): ReturnType<VideoConcatenator["concatenate"]> { return await withHostRenderSlot(this.globalLockPath, input.signal, async () => await this.concatenateWithSlot(input)); }
  private async concatenateWithSlot(input: Parameters<VideoConcatenator["concatenate"]>[0]): ReturnType<VideoConcatenator["concatenate"]> {
    if (input.identity.runtimeReportHash !== officialVideoFfmpegRuntimeProofV1.reportHash) {
      return fail("VIDEO_CONCAT_PROCESS_UNAVAILABLE", "PERMANENT", "Concat identity does not name the published FFmpeg runtime proof.");
    }
    const root = await canonicalDirectory(this.temporaryRoot, "Concat temporary root");
    const workspace = await mkdtemp(join(root, "mpf-concat-"));
    let returnedFile = false;
    try {
      const resolved = await canonicalDirectory(workspace, "Concat scratch workspace");
      if (!resolved.startsWith(`${root}${sep}`)) {
        return fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "Concat scratch escaped its controlled root.");
      }
      const inputDirectory = join(resolved, "input");
      const outputDirectory = join(resolved, "output");
      await mkdir(inputDirectory, { mode: 0o700 });
      await mkdir(outputDirectory, { mode: 0o700 });
      await this.proof(resolved, input.signal);

      const listLines: string[] = [];
      for (const [index, segment] of input.segments.entries()) {
        const leaf = `segment-${String(index + 1).padStart(6, "0")}.mp4`;
        const segmentPath = join(inputDirectory, leaf);
        await writeFile(segmentPath, segment.bytes, { flag: "wx", mode: 0o400 });
        await chmod(segmentPath, 0o400);
        const entry = await lstat(segmentPath);
        const resolvedPath = await realpath(segmentPath);
        const evidence = await hashFile(segmentPath);
        if (
          !entry.isFile() ||
          entry.isSymbolicLink() ||
          !samePath(segmentPath, resolvedPath) ||
          evidence.sizeBytes !== segment.result.manifest.outputBytes ||
          evidence.sha256 !== segment.result.manifest.outputSha256
        ) {
          return fail("VIDEO_CONCAT_SEGMENT_INVALID", "PERMANENT", "A materialized segment is not a verified regular file.");
        }
        listLines.push(`file '${leaf}'`);
      }

      const listPath = join(inputDirectory, "concat.txt");
      await writeFile(listPath, `${listLines.join("\n")}\n`, { flag: "wx", mode: 0o400 });
      await chmod(listPath, 0o400);

      const outputPath = join(outputDirectory, "master.tmp.mp4");
      const execution = await this.run(
        this.options.ffmpegPath,
        buildVideoConcatFfmpegArgumentsV1(resolved, listPath, outputPath),
        resolved,
        officialVideoConcatPolicyV1.bounds.maximumCapturedOutputBytes,
        input.signal,
      );
      if (execution.exitCode !== 0) {
        fail("VIDEO_CONCAT_PROCESS_FAILED", "TRANSIENT", "FFmpeg concat demuxer failed without promoting a master.");
      }

      const outputStat = await stat(outputPath);
      if (
        !outputStat.isFile() ||
        outputStat.size < 1 ||
        outputStat.size > officialVideoConcatPolicyV1.bounds.maximumMasterBytes
      ) {
        fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "FFmpeg master output is absent or outside the published bound.");
      }

      const finalPath = join(outputDirectory, "master.mp4");
      await rename(outputPath, finalPath);
      await chmod(finalPath, 0o400);
      const fileEvidence = await hashFile(finalPath);
      if (
        fileEvidence.sizeBytes < 1 ||
        fileEvidence.sizeBytes > officialVideoConcatPolicyV1.bounds.maximumMasterBytes
      ) {
        fail("VIDEO_CONCAT_OUTPUT_INVALID", "PERMANENT", "FFmpeg master file evidence is outside the published bound.");
      }

      const metadata = await this.run(
        this.options.ffprobePath,
        ["-v", "error", "-count_frames", "-show_entries", "format=start_time,duration:stream=codec_type,codec_name,profile,level,pix_fmt,width,height,avg_frame_rate,r_frame_rate,time_base,nb_read_frames,duration", "-show_format", "-show_streams", "-of", "json", finalPath],
        resolved,
        officialVideoConcatPolicyV1.bounds.maximumCapturedOutputBytes,
        input.signal,
      );
      const packets = await this.run(
        this.options.ffprobePath,
        ["-v", "error", "-select_streams", "v:0", "-show_packets", "-show_entries", "packet=dts", "-of", "json", finalPath],
        resolved,
        officialVideoConcatPolicyV1.bounds.maximumTimelineProbeOutputBytes,
        input.signal,
      );
      const frames = await this.run(
        this.options.ffprobePath,
        ["-v", "error", "-select_streams", "v:0", "-show_frames", "-show_entries", "frame=best_effort_timestamp,duration,pkt_duration", "-of", "json", finalPath],
        resolved,
        officialVideoConcatPolicyV1.bounds.maximumTimelineProbeOutputBytes,
        input.signal,
      );
      if (metadata.exitCode !== 0 || packets.exitCode !== 0 || frames.exitCode !== 0) {
        fail("VIDEO_CONCAT_PROCESS_FAILED", "TRANSIENT", "A required bounded ffprobe measurement failed.");
      }

      let cleaned = false;
      const cleanup = async (): Promise<void> => {
        if (cleaned) return;
        cleaned = true;
        await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      };
      returnedFile = true;
      return Object.freeze({
        file: Object.freeze({
          filePath: finalPath,
          sizeBytes: fileEvidence.sizeBytes,
          sha256: fileEvidence.sha256,
          cleanup,
        }),
        media: parseVideoMasterFfprobeV1(metadata.stdout, packets.stdout, frames.stdout, input.identity),
      });
    } finally {
      if (!returnedFile) {
        await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  }
  private async run(executable: string, args: readonly string[], cwd: string, maximumCapturedOutputBytes: number, signal?: AbortSignal): Promise<VideoProcessExecution> { try { return await this.runner.run({ executable, arguments: args, cwd, timeoutMs: officialVideoConcatPolicyV1.bounds.processTimeoutMs, maximumCapturedOutputBytes, ...(signal === undefined ? {} : { signal }) }); } catch (error) { return this.mapProcessFailure(error); } }
  private async proof(cwd: string, signal?: AbortSignal): Promise<void> { if (this.proofPromise === null) this.proofPromise = (async () => { try { await attestVideoFfmpegRuntimeV1({ ffmpegPath: this.options.ffmpegPath, ffprobePath: this.options.ffprobePath, cwd, timeoutMs: officialVideoConcatPolicyV1.bounds.processTimeoutMs, maximumCapturedOutputBytes: officialVideoConcatPolicyV1.bounds.maximumCapturedOutputBytes, ...(signal === undefined ? {} : { signal }), execute: async ({ executable, arguments: args, cwd: proofCwd, maximumCapturedOutputBytes, signal: proofSignal }) => await this.run(executable, args, proofCwd, maximumCapturedOutputBytes, proofSignal) }); } catch (error) { return fail("VIDEO_CONCAT_PROCESS_UNAVAILABLE", "PERMANENT", "Executed binaries do not match the complete published OCI build and capability fingerprints.", error); } })(); const proof = this.proofPromise; try { await proof; } catch (error) { if (this.proofPromise === proof) this.proofPromise = null; throw error; } }
  private mapProcessFailure(error: unknown): never { if (error instanceof Error && "code" in error) { const code = (error as { code?: unknown }).code; if (code === "SEGMENT_RENDER_PROCESS_TIMEOUT") return fail("VIDEO_CONCAT_PROCESS_TIMEOUT", "TRANSIENT", "FFmpeg concat process timed out.", error); if (code === "SEGMENT_RENDER_PROCESS_CANCELLED") return fail("VIDEO_CONCAT_PROCESS_CANCELLED", "TRANSIENT", "FFmpeg concat process was cancelled.", error); if ((error as NodeJS.ErrnoException).code === "ENOENT") return fail("VIDEO_CONCAT_PROCESS_UNAVAILABLE", "PERMANENT", "A required FFmpeg executable is unavailable.", error); } return fail("VIDEO_CONCAT_PROCESS_FAILED", "TRANSIENT", "FFmpeg concat process failed before promotion.", error); }
}
