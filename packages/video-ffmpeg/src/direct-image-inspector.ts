import { chmod, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import { directImageMaximumDimensionV1, directImageMaximumPixelsV1 } from "@mediapilot/domain";
import type { DirectImageInspectionObservationV1, DirectImageInspector } from "@mediapilot/application";
import type { ClamAvClient } from "./clamav-client.js";
import { inspectQuarantinedMp4V1 } from "./quarantine-video-probe.js";
import { NodeVideoProcessRunner, type VideoProcessRunner } from "./ffmpeg-segment-renderer.js";

export const directImageInspectorVersionV1 = "mediapilot.direct-image.ffmpeg-clamav.v1";
type Mime = "image/jpeg" | "image/png" | "image/webp";
interface Structure { mime: Mime | null; parserStatus: "VALID" | "INVALID"; dimensions: { width: number; height: number } | null; active: boolean; archive: boolean; encrypted: boolean; polyglot: boolean; trailing: boolean; reasons: string[]; }
const starts = (bytes: Uint8Array, signature: readonly number[]): boolean => signature.every((value, index) => bytes[index] === value);
function crc32(bytes: Uint8Array): number { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (crc ^ 0xffffffff) >>> 0; }
function result(mime: Mime, valid: boolean, dimensions: Structure["dimensions"], trailing: boolean, reason: string): Structure {
  return { mime, parserStatus: valid ? "VALID" : "INVALID", dimensions: valid ? dimensions : null,
    active: false, archive: false, encrypted: false, polyglot: trailing, trailing, reasons: valid ? [] : [trailing ? "TRAILING_OR_POLYGLOT_DATA" : reason] };
}
function inspectPng(bytes: Uint8Array): Structure {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength); let offset = 8; let width = 0; let height = 0; let first = true; let ended = false;
  while (offset + 12 <= bytes.byteLength) {
    const length = view.readUInt32BE(offset); if (length > 25 * 1_048_576 || offset + 12 + length > bytes.byteLength) break;
    const type = view.subarray(offset + 4, offset + 8).toString("ascii");
    if (crc32(view.subarray(offset + 4, offset + 8 + length)) !== view.readUInt32BE(offset + 8 + length)) break;
    if (first && type === "IHDR" && length === 13) { width = view.readUInt32BE(offset + 8); height = view.readUInt32BE(offset + 12); }
    first = false; offset += 12 + length; if (type === "IEND" && length === 0) { ended = true; break; }
  }
  const trailing = ended && offset !== bytes.byteLength; const dimensions = width > 0 && height > 0 ? { width, height } : null;
  return result("image/png", ended && !trailing && dimensions !== null, dimensions, trailing, "TRUNCATED_OR_INVALID_PNG");
}
function inspectJpeg(bytes: Uint8Array): Structure {
  let offset = 2; let dimensions: Structure["dimensions"] = null; let ended = false;
  while (offset < bytes.byteLength) {
    if (bytes[offset] !== 0xff) break; while (bytes[offset] === 0xff) offset += 1; const marker = bytes[offset++];
    if (marker === 0xd9) { ended = true; break; }
    if (marker === 0xda) { const eoi = Buffer.from(bytes).indexOf(Buffer.from([0xff, 0xd9]), offset); ended = eoi >= offset; offset = ended ? eoi + 2 : bytes.byteLength; break; }
    if (marker === undefined || marker === 0x01 || marker >= 0xd0 && marker <= 0xd7) continue;
    if (offset + 2 > bytes.byteLength) break; const length = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (length < 2 || offset + length > bytes.byteLength) break;
    if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker) && length >= 7) dimensions = { height: (bytes[offset + 3]! << 8) | bytes[offset + 4]!, width: (bytes[offset + 5]! << 8) | bytes[offset + 6]! };
    offset += length;
  }
  const trailing = ended && offset !== bytes.byteLength;
  return result("image/jpeg", ended && !trailing && dimensions !== null && dimensions.width > 0 && dimensions.height > 0, dimensions, trailing, "TRUNCATED_OR_INVALID_JPEG");
}
function inspectWebp(bytes: Uint8Array): Structure {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength); const declared = bytes.byteLength >= 12 ? view.readUInt32LE(4) + 8 : 0;
  const trailing = declared > 0 && declared < bytes.byteLength; const kind = bytes.byteLength >= 16 ? view.subarray(12, 16).toString("ascii") : ""; let dimensions: Structure["dimensions"] = null;
  if (kind === "VP8X" && bytes.byteLength >= 30) dimensions = { width: 1 + view.readUIntLE(24, 3), height: 1 + view.readUIntLE(27, 3) };
  if (kind === "VP8L" && bytes.byteLength >= 25 && bytes[20] === 0x2f) { const bits = view.readUInt32LE(21); dimensions = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }; }
  if (kind === "VP8 " && bytes.byteLength >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) dimensions = { width: view.readUInt16LE(26) & 0x3fff, height: view.readUInt16LE(28) & 0x3fff };
  return result("image/webp", declared === bytes.byteLength && dimensions !== null && dimensions.width > 0 && dimensions.height > 0, dimensions, trailing, "TRUNCATED_OR_INVALID_WEBP");
}
export function inspectDirectImageStructureV1(bytes: Uint8Array): Structure {
  let supported: Structure | null = null;
  if (starts(bytes, [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])) supported = inspectPng(bytes);
  else if (starts(bytes, [0xff,0xd8,0xff])) supported = inspectJpeg(bytes);
  else if (starts(bytes, [0x52,0x49,0x46,0x46]) && Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "WEBP") supported = inspectWebp(bytes);
  if (supported !== null) {
    const lower = Buffer.from(bytes).toString("latin1").toLowerCase();
    const embedded = lower.includes("<script") || lower.includes("<!doctype html") || lower.includes("<svg") ||
      Buffer.from(bytes).indexOf(Buffer.from([0x50,0x4b,0x03,0x04]), 12) >= 0;
    if (embedded) return { ...supported, parserStatus: "INVALID", dimensions: null, active: lower.includes("<script") || lower.includes("<svg") || lower.includes("<!doctype html"), archive: supported.archive || Buffer.from(bytes).indexOf(Buffer.from([0x50,0x4b,0x03,0x04]), 12) >= 0, polyglot: true, reasons: [...supported.reasons, "EMBEDDED_ACTIVE_OR_ARCHIVE_CONTENT"] };
    return supported;
  }
  const prefix = Buffer.from(bytes.subarray(0, 512)).toString("utf8").trimStart().toLowerCase();
  const active = prefix.startsWith("<svg") || prefix.startsWith("<!doctype html") || prefix.startsWith("<html") || prefix.includes("<script");
  const archive = starts(bytes, [0x50,0x4b,0x03,0x04]) || starts(bytes, [0x1f,0x8b]); const encrypted = archive && bytes[6] !== undefined && (bytes[6] & 1) === 1;
  return { mime: null, parserStatus: "INVALID", dimensions: null, active, archive, encrypted, polyglot: false, trailing: false,
    reasons: [active ? "ACTIVE_CONTENT_BLOCKED" : archive ? "ARCHIVE_OR_ENCRYPTED_BLOCKED" : "UNSUPPORTED_IMAGE_FORMAT"] };
}
export interface FfmpegClamAvDirectImageInspectorOptions { readonly clamAv: Pick<ClamAvClient, "scan" | "checkReadiness">; readonly ffmpegPath?: string; readonly ffprobePath?: string; readonly temporaryRoot?: string; readonly runner?: VideoProcessRunner; readonly videoProbeEnabled?: boolean; }
export class FfmpegClamAvDirectImageInspector implements DirectImageInspector {
  private readonly runner: VideoProcessRunner;
  public constructor(private readonly options: FfmpegClamAvDirectImageInspectorOptions) { this.runner = options.runner ?? new NodeVideoProcessRunner(); }
  public async checkReadiness(): Promise<void> { await this.options.clamAv.checkReadiness(); }
  public async inspect(bytes: Uint8Array): Promise<DirectImageInspectionObservationV1> {
    const structure = inspectDirectImageStructureV1(bytes); const malware = await this.options.clamAv.scan(bytes); const reasons = [...structure.reasons];
    let parserStatus: "VALID" | "AMBIGUOUS" | "INVALID" = structure.parserStatus; let dimensions = structure.dimensions;
    if (parserStatus === "VALID" && dimensions !== null && (dimensions.width > directImageMaximumDimensionV1 || dimensions.height > directImageMaximumDimensionV1 || dimensions.width * dimensions.height > directImageMaximumPixelsV1)) { parserStatus = "INVALID"; dimensions = null; reasons.push("IMAGE_DIMENSIONS_EXCEED_POLICY"); }
    if (parserStatus === "VALID" && structure.mime !== null) { const decoded = await this.decode(bytes, structure.mime); if (decoded === null || dimensions === null || decoded.width !== dimensions.width || decoded.height !== dimensions.height) { parserStatus = "AMBIGUOUS"; dimensions = null; reasons.push("FULL_DECODE_OR_DIMENSIONS_MISMATCH"); } }
    if (malware.status === "SUSPECTED") reasons.push("MALWARE_SUSPECTED"); if (malware.status === "UNAVAILABLE") reasons.push("MALWARE_SCANNER_UNAVAILABLE");
    const flags = Object.freeze({ activeContentDetected: structure.active, archiveDetected: structure.archive, encryptedContentDetected: structure.encrypted, polyglotDetected: structure.polyglot, trailingDataDetected: structure.trailing });
    const videoProbe = this.options.videoProbeEnabled === true && structure.mime === null &&
      malware.status === "CLEAN" && !Object.values(flags).some(Boolean)
      ? await inspectQuarantinedMp4V1(bytes, {
        runner: this.runner, executable: this.options.ffprobePath ?? "ffprobe",
        ...(this.options.temporaryRoot === undefined ? {} : { temporaryRoot: this.options.temporaryRoot }),
      })
      : undefined;
    if (videoProbe === null) reasons.push("VIDEO_PROBE_REJECTED");
    return Object.freeze({
      detectedMimeType: structure.mime, parserStatus, dimensions, flags, malware,
      reasons: Object.freeze(reasons), inspectorVersion: directImageInspectorVersionV1,
      ...(videoProbe ? { videoProbe } : {}),
    });
  }
  private async decode(bytes: Uint8Array, mime: Mime): Promise<{ width: number; height: number } | null> {
    const root = resolve(this.options.temporaryRoot ?? tmpdir()); const workspace = await mkdtemp(join(root, "mpf-direct-image-"));
    try {
      if (!workspace.startsWith(`${root}${sep}`)) return null;
      const inputDirectory = join(workspace, "input"); const outputDirectory = join(workspace, "output");
      await mkdir(inputDirectory, { mode: 0o700 }); await mkdir(outputDirectory, { mode: 0o700 });
      const path = join(inputDirectory, "image.bin"); await writeFile(path, bytes, { flag: "wx", mode: 0o400 }); await chmod(path, 0o400);
      const info = await lstat(path); if (!info.isFile() || info.isSymbolicLink() || await realpath(path) !== path) return null;
      const probe = await this.runner.run({ executable: this.options.ffprobePath ?? "ffprobe", arguments: ["-v","error","-select_streams","v:0","-show_entries","stream=codec_name,width,height","-of","json",path], cwd: workspace, timeoutMs: 30_000, maximumCapturedOutputBytes: 16_384 });
      if (probe.exitCode !== 0) return null; const parsed = JSON.parse(probe.stdout) as { streams?: Array<{ codec_name?: unknown; width?: unknown; height?: unknown }> }; const stream = parsed.streams?.[0]; const expected = mime === "image/jpeg" ? "mjpeg" : mime.slice(6);
      if (parsed.streams?.length !== 1 || stream?.codec_name !== expected || !Number.isSafeInteger(stream.width) || !Number.isSafeInteger(stream.height)) return null;
      const decode = await this.runner.run({ executable: this.options.ffmpegPath ?? "ffmpeg", arguments: ["-v","error","-xerror","-i",path,"-map","0:v:0","-f","null","-"], cwd: workspace, timeoutMs: 30_000, maximumCapturedOutputBytes: 65_536 });
      return decode.exitCode === 0 ? { width: stream.width as number, height: stream.height as number } : null;
    } catch { return null; } finally { await rm(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  }
}
