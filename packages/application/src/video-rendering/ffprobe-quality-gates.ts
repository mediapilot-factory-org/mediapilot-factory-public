import { createHash } from "node:crypto";

import { createFfprobeQualityPolicyV1, createFfprobeQualityReportV1, type FfprobeMediaObservationsV1, type FfprobeQualityPolicyV1, type FfprobeQualityReportV1 } from "@mediapilot/domain";
import { rehydrateSubtitleBurnManifestV1, type SubtitleBurnManifestV1 } from "./subtitle-burning.js";
import type { VideoFfmpegRuntimeProofV1 } from "./segment-rendering.js";

export const ffprobeQualityErrorCodes = Object.freeze(["FFPROBE_QUALITY_EVIDENCE_INVALID", "FFPROBE_QUALITY_RUNTIME_INVALID", "FFPROBE_QUALITY_PROCESS_UNAVAILABLE", "FFPROBE_QUALITY_PROCESS_TIMEOUT", "FFPROBE_QUALITY_PROCESS_CANCELLED", "FFPROBE_QUALITY_PROCESS_FAILED", "FFPROBE_QUALITY_OUTPUT_TOO_LARGE", "FFPROBE_QUALITY_JSON_INVALID", "FFPROBE_QUALITY_OBSERVATION_INVALID"] as const);
export type FfprobeQualityErrorCode = (typeof ffprobeQualityErrorCodes)[number];
export type FfprobeQualityErrorClassification = "PERMANENT" | "TRANSIENT";
export class FfprobeQualityError extends Error { public constructor(public readonly code: FfprobeQualityErrorCode, public readonly classification: FfprobeQualityErrorClassification, message: string, public readonly cause?: unknown) { super(message); this.name = "FfprobeQualityError"; } }
export type FfprobeQualityInspectionInput = Readonly<({ readonly bytes: Uint8Array; readonly filePath?: never; readonly mediaBytes?: never } | { readonly bytes?: never; readonly filePath: string; readonly mediaBytes: number }) & { readonly mediaSha256: string; readonly runtime: VideoFfmpegRuntimeProofV1; readonly signal?: AbortSignal }>;
export interface FfprobeQualityInspector { inspect(input: FfprobeQualityInspectionInput): Promise<FfprobeMediaObservationsV1>; }
export interface SubtitleBurnQualityAuthorityV1 { readonly kind: "SUBTITLE_BURN"; readonly manifest: unknown; }
export type InspectMediaQualityInput = Readonly<({ readonly bytes: Uint8Array; readonly filePath?: never; readonly mediaBytes?: never } | { readonly bytes?: never; readonly filePath: string; readonly mediaBytes: number }) & { readonly workspaceId: string; readonly mediaSha256: string; readonly runtime: VideoFfmpegRuntimeProofV1; readonly policy: FfprobeQualityPolicyV1; readonly authority?: SubtitleBurnQualityAuthorityV1; readonly signal?: AbortSignal }>;
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export function deriveSubtitleBurnQualityPolicyV1(manifestInput: unknown): FfprobeQualityPolicyV1 {
  const manifest = rehydrateSubtitleBurnManifestV1(manifestInput);
  return createFfprobeQualityPolicyV1({
    schemaVersion: "ffprobe-quality-policy.v1",
    policyId: "mediapilot.subtitle-burn-quality.v1",
    policyVersion: "1",
    allowedContainers: ["mp4"],
    videoStreamCount: { minimum: 1, maximum: 1 },
    video: { codecs: [manifest.media.codecName], profiles: [manifest.media.profile], pixelFormats: [manifest.media.pixelFormat], width: manifest.media.width, height: manifest.media.height, frameRate: manifest.media.frameRate, timeBase: manifest.media.timeBase },
    audioStreamCount: { minimum: manifest.media.audioStreamCount, maximum: manifest.media.audioStreamCount },
    subtitleStreamCount: { minimum: 0, maximum: 0 },
    duration: { expectedMs: manifest.media.durationMs, toleranceMs: 0 },
  });
}
export class InspectMediaQuality {
  public constructor(private readonly inspector: FfprobeQualityInspector) {}
  public async execute(input: InspectMediaQualityInput): Promise<FfprobeQualityReportV1> {
    const memoryBacked = input.bytes instanceof Uint8Array;
    const fileBacked = typeof input.filePath === "string" && input.filePath.trim() !== "" && input.bytes === undefined;
    const mediaBytes = memoryBacked ? input.bytes.byteLength : input.mediaBytes;
    if (memoryBacked === fileBacked || (memoryBacked && sha(input.bytes) !== input.mediaSha256) || !Number.isSafeInteger(mediaBytes) || mediaBytes === undefined || mediaBytes < 1 || mediaBytes > 1_073_741_824 || !/^[0-9a-f]{64}$/u.test(input.mediaSha256)) throw new FfprobeQualityError("FFPROBE_QUALITY_EVIDENCE_INVALID", "PERMANENT", "Media evidence does not match its declared SHA-256 and byte length.");
    if (input.runtime === null || input.runtime.reportHash.length !== 64) throw new FfprobeQualityError("FFPROBE_QUALITY_RUNTIME_INVALID", "PERMANENT", "Runtime proof is invalid.");
    const authority = input.authority === undefined ? undefined : this.assertSubtitleBurnAuthority(input, input.authority);
    const policy = authority === undefined ? input.policy : deriveSubtitleBurnQualityPolicyV1(authority);
    if (authority !== undefined && input.policy.contentHash !== policy.contentHash) throw new FfprobeQualityError("FFPROBE_QUALITY_EVIDENCE_INVALID", "PERMANENT", "The quality policy does not derive from the authoritative subtitle manifest.");
    let observations: FfprobeMediaObservationsV1; try { observations = await this.inspector.inspect({ ...(input.signal === undefined ? {} : { signal: input.signal }), mediaSha256: input.mediaSha256, runtime: input.runtime, ...(memoryBacked ? { bytes: input.bytes } : { filePath: input.filePath!, mediaBytes: input.mediaBytes! }) }); } catch (error) { if (error instanceof FfprobeQualityError) throw error; throw new FfprobeQualityError("FFPROBE_QUALITY_PROCESS_FAILED", "TRANSIENT", "ffprobe inspection could not complete safely.", error); }
    return createFfprobeQualityReportV1({ workspaceId: input.workspaceId, mediaSha256: input.mediaSha256, mediaBytes, runtimeReportHash: input.runtime.reportHash, policy, observations });
  }
  private assertSubtitleBurnAuthority(input: InspectMediaQualityInput, authority: SubtitleBurnQualityAuthorityV1): SubtitleBurnManifestV1 {
    if (authority.kind !== "SUBTITLE_BURN") throw new FfprobeQualityError("FFPROBE_QUALITY_EVIDENCE_INVALID", "PERMANENT", "Quality authority kind is not supported.");
    let manifest: SubtitleBurnManifestV1; try { manifest = rehydrateSubtitleBurnManifestV1(authority.manifest); } catch (error) { throw new FfprobeQualityError("FFPROBE_QUALITY_EVIDENCE_INVALID", "PERMANENT", "Authoritative subtitle manifest is not canonical.", error); }
    const mediaBytes = input.bytes instanceof Uint8Array ? input.bytes.byteLength : input.mediaBytes;
    if (manifest.identity.workspaceId !== input.workspaceId || manifest.outputSha256 !== input.mediaSha256 || manifest.outputBytes !== mediaBytes || manifest.identity.runtimeReportHash !== input.runtime.reportHash || manifest.media.durationMs < 1) throw new FfprobeQualityError("FFPROBE_QUALITY_EVIDENCE_INVALID", "PERMANENT", "Media, workspace, runtime, or duration diverges from the authoritative subtitle manifest.");
    return manifest;
  }
}
