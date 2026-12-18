import { createHash } from "node:crypto";

import {
  createFfprobeQualityPolicyV1,
  rehydrateAudioMixIdentityV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  type FfprobeQualityPolicyV1,
  type RenderPlanFreezeV1,
  type RenderPlanValidationReportV1,
} from "@mediapilot/domain";

import { createObjectStoragePutIfAbsentRequest, normalizeObjectStorageKey, objectStorageObjectMatches, type ObjectStorage, type ObjectStorageObject } from "../object-storage/object-storage.js";
import { rehydrateAudioMixManifestV1, type AudioMixManifestV1, type MixedAudioV1 } from "./audio-mixing.js";
import { rehydrateVideoFfmpegRuntimeProofV1, renderPlanFreezeMatchesPassReportV1, type VideoFfmpegRuntimeProofV1 } from "./segment-rendering.js";
import { rehydrateSubtitleBurnManifestV1, type BurnedSubtitlesV1, type SubtitleBurnManifestV1 } from "./subtitle-burning.js";
import { rehydrateVideoMasterManifestV1, type ConcatenatedVideoMasterV1, type VideoMasterManifestV1 } from "./video-concatenation.js";

export const finalMediaErrorCodes = Object.freeze(["FINAL_MEDIA_EVIDENCE_INVALID", "FINAL_MEDIA_PROCESS_UNAVAILABLE", "FINAL_MEDIA_PROCESS_TIMEOUT", "FINAL_MEDIA_PROCESS_CANCELLED", "FINAL_MEDIA_PROCESS_FAILED", "FINAL_MEDIA_OUTPUT_INVALID", "FINAL_MEDIA_OBJECT_DIVERGENT", "FINAL_MEDIA_RECONCILIATION_REQUIRED"] as const);
export type FinalMediaErrorCode = typeof finalMediaErrorCodes[number];
export type FinalMediaErrorClassification = "PERMANENT" | "TRANSIENT" | "RECONCILIATION_REQUIRED";
export class FinalMediaError extends Error { public constructor(public readonly code: FinalMediaErrorCode, public readonly classification: FinalMediaErrorClassification, message: string, public readonly cause?: unknown) { super(message); this.name = "FinalMediaError"; } }

export interface FinalMediaIdentityV1 {
  readonly schemaVersion: "final-media-identity.v1";
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly renderPlanId: string;
  readonly renderPlanFreezeIdentity: string;
  readonly renderPlanFreezeHash: string;
  readonly validationReportHash: string;
  readonly videoMasterIdentity: string;
  readonly videoMasterManifestHash: string;
  readonly videoMasterSha256: string;
  readonly subtitleBurnIdentity: string;
  readonly subtitleBurnManifestHash: string;
  readonly subtitleBurnSha256: string;
  readonly audioMixIdentity: string;
  readonly audioMixManifestHash: string;
  readonly audioMixSha256: string;
  readonly runtimeReportHash: string;
  readonly identity: string;
}

export interface FinalMediaProbeV1 {
  readonly container: "mp4";
  readonly durationMs: number;
  readonly videoStreamCount: 1;
  readonly audioStreamCount: 1;
  readonly subtitleStreamCount: 0;
  readonly video: Readonly<{ readonly codecName: "h264"; readonly profile: "High"; readonly pixelFormat: "yuv420p"; readonly width: 1920; readonly height: 1080; readonly frameRate: "30/1"; readonly timeBase: "1/90000" }>;
  readonly audio: Readonly<{ readonly codecName: "aac"; readonly profile: "LC"; readonly sampleRateHertz: 48_000; readonly channels: 2; readonly channelLayout: "stereo" }>;
}

export interface FinalMediaManifestV1 {
  readonly schemaVersion: "final-media-manifest.v1";
  readonly finalMediaIdentity: string;
  readonly identityContent: FinalMediaIdentityV1;
  readonly objectKey: string;
  readonly outputSha256: string;
  readonly outputBytes: number;
  readonly media: FinalMediaProbeV1;
  readonly contentHash: string;
}

export interface FinalMediaMuxer { mux(input: Readonly<{ readonly identity: FinalMediaIdentityV1; readonly videoBytes: Uint8Array; readonly audioBytes: Uint8Array; readonly targetDurationMs: number; readonly signal?: AbortSignal }>): Promise<Readonly<{ readonly bytes: Uint8Array; readonly media: FinalMediaProbeV1 }>>; }
export interface FinalMediaStorage extends ObjectStorage { get(objectKey: string): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>; }
export interface MuxFinalMediaInput { readonly workspaceId: string; readonly productionRunId: string; readonly workflowRunId: string; readonly freeze: RenderPlanFreezeV1; readonly validationReport: RenderPlanValidationReportV1; readonly videoMaster: ConcatenatedVideoMasterV1; readonly subtitleBurn: BurnedSubtitlesV1; readonly audioMix: MixedAudioV1; readonly runtime: VideoFfmpegRuntimeProofV1; readonly signal?: AbortSignal; }
export interface FinalPlayableMediaV1 { readonly identity: FinalMediaIdentityV1; readonly manifest: FinalMediaManifestV1; readonly bytes: Uint8Array; readonly mediaObjectKey: string; readonly manifestObjectKey: string; readonly outcome: "CREATED" | "REUSED"; }

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const fail = (code: FinalMediaErrorCode, classification: FinalMediaErrorClassification, message: string, cause?: unknown): never => { throw new FinalMediaError(code, classification, message, cause); };
const canonical = (value: Json): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const sha = (value: Uint8Array | Json): string => value instanceof Uint8Array
  ? createHash("sha256").update(value).digest("hex")
  : createHash("sha256").update(canonical(value), "utf8").digest("hex");
const digest = (value: unknown, field: string): string => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value) ? value : fail("FINAL_MEDIA_EVIDENCE_INVALID", "PERMANENT", `${field} must be a lowercase SHA-256.`);
const text = (value: unknown, field: string): string => typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= 1_024 ? value : fail("FINAL_MEDIA_EVIDENCE_INVALID", "PERMANENT", `${field} is invalid.`);
const freeze = <T>(value: T): T => { if (value !== null && typeof value === "object" && !(value instanceof Uint8Array)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };

export function createFinalMediaIdentityV1(input: Omit<FinalMediaIdentityV1, "schemaVersion" | "identity">): FinalMediaIdentityV1 {
  const payload = { schemaVersion: "final-media-identity.v1" as const, workspaceId: text(input.workspaceId, "workspaceId"), productionRunId: text(input.productionRunId, "productionRunId"), workflowRunId: text(input.workflowRunId, "workflowRunId"), renderPlanId: text(input.renderPlanId, "renderPlanId"), renderPlanFreezeIdentity: text(input.renderPlanFreezeIdentity, "renderPlanFreezeIdentity"), renderPlanFreezeHash: digest(input.renderPlanFreezeHash, "renderPlanFreezeHash"), validationReportHash: digest(input.validationReportHash, "validationReportHash"), videoMasterIdentity: text(input.videoMasterIdentity, "videoMasterIdentity"), videoMasterManifestHash: digest(input.videoMasterManifestHash, "videoMasterManifestHash"), videoMasterSha256: digest(input.videoMasterSha256, "videoMasterSha256"), subtitleBurnIdentity: text(input.subtitleBurnIdentity, "subtitleBurnIdentity"), subtitleBurnManifestHash: digest(input.subtitleBurnManifestHash, "subtitleBurnManifestHash"), subtitleBurnSha256: digest(input.subtitleBurnSha256, "subtitleBurnSha256"), audioMixIdentity: text(input.audioMixIdentity, "audioMixIdentity"), audioMixManifestHash: digest(input.audioMixManifestHash, "audioMixManifestHash"), audioMixSha256: digest(input.audioMixSha256, "audioMixSha256"), runtimeReportHash: digest(input.runtimeReportHash, "runtimeReportHash") };
  return freeze({ ...payload, identity: `final-media.v1:${sha(payload as unknown as Json)}` });
}

export function rehydrateFinalMediaIdentityV1(value: unknown): FinalMediaIdentityV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail("FINAL_MEDIA_EVIDENCE_INVALID", "PERMANENT", "Final media identity is malformed.");
  const candidate = value as FinalMediaIdentityV1;
  const rebuilt = createFinalMediaIdentityV1(candidate);
  if (canonical(candidate as unknown as Json) !== canonical(rebuilt as unknown as Json)) fail("FINAL_MEDIA_EVIDENCE_INVALID", "PERMANENT", "Final media identity is not canonical.");
  return rebuilt;
}

export function finalMediaObjectKeysV1(value: FinalMediaIdentityV1): Readonly<{ readonly media: string; readonly manifest: string }> {
  const namespace = sha({ workspaceId: value.workspaceId, productionRunId: value.productionRunId } as unknown as Json);
  const generation = value.identity.slice("final-media.v1:".length);
  const prefix = `workspaces/v1/${namespace}/final-media/v1/${generation}`;
  return freeze({ media: normalizeObjectStorageKey(`${prefix}/final.mp4`), manifest: normalizeObjectStorageKey(`${prefix}/final-media-manifest.json`) });
}

function validateProbe(value: FinalMediaProbeV1, targetDurationMs: number): FinalMediaProbeV1 {
  if (value.container !== "mp4" || value.durationMs !== targetDurationMs || value.videoStreamCount !== 1 || value.audioStreamCount !== 1 || value.subtitleStreamCount !== 0 || value.video.codecName !== "h264" || value.video.profile !== "High" || value.video.pixelFormat !== "yuv420p" || value.video.width !== 1920 || value.video.height !== 1080 || value.video.frameRate !== "30/1" || value.video.timeBase !== "1/90000" || value.audio.codecName !== "aac" || value.audio.profile !== "LC" || value.audio.sampleRateHertz !== 48_000 || value.audio.channels !== 2 || value.audio.channelLayout !== "stereo") fail("FINAL_MEDIA_OUTPUT_INVALID", "PERMANENT", "Final media does not satisfy the exact playable AV contract.");
  return freeze(structuredClone(value));
}

function prepare(input: MuxFinalMediaInput): Readonly<{ identity: FinalMediaIdentityV1; video: SubtitleBurnManifestV1; audio: AudioMixManifestV1; targetDurationMs: number }> {
  let plan: RenderPlanFreezeV1; let report: RenderPlanValidationReportV1; let runtime: VideoFfmpegRuntimeProofV1; let videoMaster: VideoMasterManifestV1; let subtitle: SubtitleBurnManifestV1; let audio: AudioMixManifestV1;
  try {
    plan = rehydrateRenderPlanFreezeV1(input.freeze); report = rehydrateRenderPlanValidationReportV1(input.validationReport); runtime = rehydrateVideoFfmpegRuntimeProofV1(input.runtime);
    videoMaster = rehydrateVideoMasterManifestV1(input.videoMaster.manifest, {
      identity: input.videoMaster.manifest.identityContent,
      sha256: input.videoMaster.manifest.outputSha256,
      sizeBytes: input.videoMaster.manifest.outputBytes,
    });
    subtitle = rehydrateSubtitleBurnManifestV1(input.subtitleBurn.manifest);
    audio = rehydrateAudioMixManifestV1(input.audioMix.manifest, { identity: rehydrateAudioMixIdentityV1(input.audioMix.manifest.identityContent), bytes: input.audioMix.bytes });
  } catch (error) { return fail("FINAL_MEDIA_EVIDENCE_INVALID", "PERMANENT", "Final media inputs are not canonical existing authorities.", error); }
  const target = plan.frozenRenderPlan.audioMaster.durationMs;
  if (!renderPlanFreezeMatchesPassReportV1(plan, report) || input.workspaceId !== plan.workspaceId || input.productionRunId !== plan.productionRunId ||
    videoMaster.masterIdentity !== input.videoMaster.masterIdentity.identity || videoMaster.contentHash !== input.videoMaster.manifest.contentHash ||
    subtitle.identity.identity !== input.subtitleBurn.identity.identity || subtitle.outputSha256 !== sha(input.subtitleBurn.bytes) || subtitle.outputBytes !== input.subtitleBurn.bytes.byteLength ||
    audio.mixIdentity !== input.audioMix.mixIdentity.identity || audio.outputSha256 !== sha(input.audioMix.bytes) || audio.outputBytes !== input.audioMix.bytes.byteLength ||
    subtitle.identity.videoMasterIdentity !== videoMaster.masterIdentity || subtitle.identity.videoMasterManifestHash !== videoMaster.contentHash || subtitle.identity.videoMasterSha256 !== videoMaster.outputSha256 ||
    audio.identityContent.videoMaster.identity !== videoMaster.masterIdentity || audio.identityContent.videoMaster.manifestContentHash !== videoMaster.contentHash || audio.identityContent.videoMaster.outputSha256 !== videoMaster.outputSha256 ||
    subtitle.identity.renderPlanFreezeIdentity !== plan.freezeIdentity || subtitle.identity.renderPlanFreezeHash !== plan.freezeContentHash || subtitle.identity.validationReportHash !== report.contentHash ||
    audio.identityContent.renderPlanEvidence.freezeIdentity !== plan.freezeIdentity || audio.identityContent.renderPlanEvidence.freezeContentHash !== plan.freezeContentHash || audio.identityContent.renderPlanEvidence.validationReportContentHash !== report.contentHash ||
    subtitle.identity.runtimeReportHash !== runtime.reportHash || audio.runtimeReportHash !== runtime.reportHash || Math.abs(subtitle.media.durationMs - target) > 1_000 / 30 || audio.media.durationMs !== target) fail("FINAL_MEDIA_EVIDENCE_INVALID", "PERMANENT", "Silent VideoMaster, SubtitleBurn, AudioMix, RenderPlan, report, and runtime do not form one authority graph.");
  return freeze({ identity: createFinalMediaIdentityV1({ workspaceId: input.workspaceId, productionRunId: input.productionRunId, workflowRunId: input.workflowRunId, renderPlanId: plan.renderPlanId, renderPlanFreezeIdentity: plan.freezeIdentity, renderPlanFreezeHash: plan.freezeContentHash, validationReportHash: report.contentHash, videoMasterIdentity: videoMaster.masterIdentity, videoMasterManifestHash: videoMaster.contentHash, videoMasterSha256: videoMaster.outputSha256, subtitleBurnIdentity: subtitle.identity.identity, subtitleBurnManifestHash: subtitle.contentHash, subtitleBurnSha256: subtitle.outputSha256, audioMixIdentity: audio.mixIdentity, audioMixManifestHash: audio.contentHash, audioMixSha256: audio.outputSha256, runtimeReportHash: runtime.reportHash }), video: subtitle, audio, targetDurationMs: target });
}

export function prepareFinalMediaManifestV1(identity: FinalMediaIdentityV1, bytes: Uint8Array, media: FinalMediaProbeV1): FinalMediaManifestV1 {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 32 || bytes.byteLength > 1_073_741_824 || Buffer.from(bytes.slice(4, 8)).toString("ascii") !== "ftyp") fail("FINAL_MEDIA_OUTPUT_INVALID", "PERMANENT", "Final media is absent, unbounded, or not MP4.");
  const objectKey = finalMediaObjectKeysV1(identity).media; const validated = validateProbe(media, media.durationMs);
  const payload = { schemaVersion: "final-media-manifest.v1" as const, finalMediaIdentity: identity.identity, identityContent: identity, objectKey, outputSha256: sha(bytes), outputBytes: bytes.byteLength, media: validated };
  return freeze({ ...payload, contentHash: sha(payload as unknown as Json) });
}

export function rehydrateFinalMediaManifestV1(value: unknown, expected: Readonly<{ identity: FinalMediaIdentityV1; bytes: Uint8Array; targetDurationMs: number }>): FinalMediaManifestV1 {
  if (!(expected.bytes instanceof Uint8Array) || expected.bytes.byteLength < 32 || expected.bytes.byteLength > 1_073_741_824 || Buffer.from(expected.bytes.slice(4, 8)).toString("ascii") !== "ftyp") fail("FINAL_MEDIA_OBJECT_DIVERGENT", "PERMANENT", "Stored final media bytes are absent, unbounded, or not MP4.");
  return rehydrateFinalMediaManifestEvidenceV1(value, { identity: expected.identity, outputSha256: sha(expected.bytes), outputBytes: expected.bytes.byteLength, targetDurationMs: expected.targetDurationMs });
}

/** Rehydrates a manifest from exact streamed media evidence without materializing the media in memory. */
export function rehydrateFinalMediaManifestEvidenceV1(value: unknown, expected: Readonly<{ identity: FinalMediaIdentityV1; outputSha256: string; outputBytes: number; targetDurationMs: number }>): FinalMediaManifestV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fail("FINAL_MEDIA_OBJECT_DIVERGENT", "PERMANENT", "Stored final manifest is malformed.");
  if (!/^[0-9a-f]{64}$/u.test(expected.outputSha256) || !Number.isSafeInteger(expected.outputBytes) || expected.outputBytes < 32 || expected.outputBytes > 1_073_741_824) fail("FINAL_MEDIA_OBJECT_DIVERGENT", "PERMANENT", "Streamed final media evidence is invalid.");
  const candidate = value as FinalMediaManifestV1;
  const rebuilt = rehydrateFinalMediaIdentityV1(candidate.identityContent);
  const media = validateProbe(candidate.media, expected.targetDurationMs);
  const payload = { schemaVersion: "final-media-manifest.v1" as const, finalMediaIdentity: rebuilt.identity, identityContent: rebuilt, objectKey: finalMediaObjectKeysV1(rebuilt).media, outputSha256: expected.outputSha256, outputBytes: expected.outputBytes, media };
  const normalized = freeze({ ...payload, contentHash: sha(payload as unknown as Json) });
  if (rebuilt.identity !== expected.identity.identity || canonical(candidate as unknown as Json) !== canonical(normalized as unknown as Json)) fail("FINAL_MEDIA_OBJECT_DIVERGENT", "PERMANENT", "Stored final manifest diverges from exact identity and streamed media evidence.");
  return normalized;
}

export function deriveFinalMediaQualityPolicyV1(manifestValue: unknown): FfprobeQualityPolicyV1 {
  const manifest = manifestValue as FinalMediaManifestV1; const media = validateProbe(manifest.media, manifest.media.durationMs);
  return createFfprobeQualityPolicyV1({ schemaVersion: "ffprobe-quality-policy.v1", policyId: "mediapilot.final-media-quality.v1", policyVersion: "1", allowedContainers: [media.container], videoStreamCount: { minimum: 1, maximum: 1 }, video: { codecs: [media.video.codecName], profiles: [media.video.profile], pixelFormats: [media.video.pixelFormat], width: media.video.width, height: media.video.height, frameRate: media.video.frameRate, timeBase: media.video.timeBase }, audioStreamCount: { minimum: 1, maximum: 1 }, subtitleStreamCount: { minimum: 0, maximum: 0 }, duration: { expectedMs: media.durationMs, toleranceMs: 0 } });
}

function expected(key: string, bytes: Uint8Array, artifactId: string, generationKey: string, mimeType: string) { return freeze({ objectKey: key, sizeBytes: bytes.byteLength, sha256: sha(bytes), artifactId, generationKey, mimeType }); }
function assertObject(object: ObjectStorageObject, value: ReturnType<typeof expected>): void { if (object.mimeType !== value.mimeType || !objectStorageObjectMatches(object, value)) fail("FINAL_MEDIA_OBJECT_DIVERGENT", "PERMANENT", "Stored final media object diverges from immutable evidence."); }

export class MuxFinalMedia {
  public constructor(private readonly muxer: FinalMediaMuxer, private readonly storage: FinalMediaStorage) {}
  public async execute(input: MuxFinalMediaInput): Promise<FinalPlayableMediaV1> {
    const prepared = prepare(input); const keys = finalMediaObjectKeysV1(prepared.identity); const hit = await this.readHit(prepared.identity, prepared.targetDurationMs, keys); if (hit !== null) return hit;
    let output: Awaited<ReturnType<FinalMediaMuxer["mux"]>>;
    try { output = await this.muxer.mux({ identity: prepared.identity, videoBytes: input.subtitleBurn.bytes, audioBytes: input.audioMix.bytes, targetDurationMs: prepared.targetDurationMs, ...(input.signal === undefined ? {} : { signal: input.signal }) }); }
    catch (error) { if (error instanceof FinalMediaError) throw error; return fail("FINAL_MEDIA_PROCESS_FAILED", "TRANSIENT", "Final mux failed before promotion.", error); }
    const manifest = prepareFinalMediaManifestV1(prepared.identity, output.bytes, validateProbe(output.media, prepared.targetDurationMs)); const manifestBytes = new TextEncoder().encode(canonical(manifest as unknown as Json));
    const mediaOutcome = await this.put(createObjectStoragePutIfAbsentRequest({ objectKey: keys.media, bytes: output.bytes, mimeType: "video/mp4", expectedSha256: manifest.outputSha256, metadata: { "artifact-id": "final-media-video-v1", "generation-key": prepared.identity.identity, sha256: manifest.outputSha256 } }), expected(keys.media, output.bytes, "final-media-video-v1", prepared.identity.identity, "video/mp4"));
    const manifestOutcome = await this.put(createObjectStoragePutIfAbsentRequest({ objectKey: keys.manifest, bytes: manifestBytes, mimeType: "application/json", metadata: { "artifact-id": "final-media-manifest-v1", "generation-key": prepared.identity.identity, sha256: sha(manifestBytes) } }), expected(keys.manifest, manifestBytes, "final-media-manifest-v1", prepared.identity.identity, "application/json"));
    const verified = await this.readHit(prepared.identity, prepared.targetDurationMs, keys); if (verified === null) return fail("FINAL_MEDIA_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Final media promotion cannot be proven as a coherent pair.");
    return freeze({ ...verified, outcome: mediaOutcome === "CREATED" && manifestOutcome === "CREATED" ? "CREATED" as const : "REUSED" as const });
  }
  private async put(request: ReturnType<typeof createObjectStoragePutIfAbsentRequest>, value: ReturnType<typeof expected>): Promise<"CREATED" | "ALREADY_EXISTS"> { let outcome: "CREATED" | "ALREADY_EXISTS" | "UNCERTAIN" = "UNCERTAIN"; try { outcome = (await this.storage.putIfAbsent(request)).outcome; } catch { /* exact HEAD below is authoritative */ } let head; try { head = await this.storage.head(request.objectKey); } catch (error) { return fail("FINAL_MEDIA_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Final media HEAD is uncertain.", error); } if (!head.exists) return fail("FINAL_MEDIA_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Final media write is uncertain and absent after HEAD."); assertObject(head.object, value); return outcome === "CREATED" ? "CREATED" : "ALREADY_EXISTS"; }
  private async readHit(identity: FinalMediaIdentityV1, targetDurationMs: number, keys: ReturnType<typeof finalMediaObjectKeysV1>): Promise<FinalPlayableMediaV1 | null> { let heads; try { heads = await Promise.all([this.storage.head(keys.media), this.storage.head(keys.manifest)]); } catch (error) { return fail("FINAL_MEDIA_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Final media pair HEAD is uncertain.", error); } const mediaHead = heads[0]; const manifestHead = heads[1]; if (!mediaHead.exists && !manifestHead.exists) return null; if (!mediaHead.exists || !manifestHead.exists) return fail("FINAL_MEDIA_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Final media pair is physically incomplete."); let objects; try { objects = await Promise.all([this.storage.get(keys.media), this.storage.get(keys.manifest)]); } catch (error) { return fail("FINAL_MEDIA_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Final media pair GET is uncertain.", error); } let parsed: unknown; try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(objects[1].bytes)); } catch (error) { return fail("FINAL_MEDIA_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Final media manifest is corrupt.", error); } let manifest: FinalMediaManifestV1; try { manifest = rehydrateFinalMediaManifestV1(parsed, { identity, bytes: objects[0].bytes, targetDurationMs }); } catch (error) { return fail("FINAL_MEDIA_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Final media manifest or bytes diverge.", error); } assertObject(mediaHead.object, expected(keys.media, objects[0].bytes, "final-media-video-v1", identity.identity, "video/mp4")); assertObject(objects[0].object, expected(keys.media, objects[0].bytes, "final-media-video-v1", identity.identity, "video/mp4")); assertObject(manifestHead.object, expected(keys.manifest, objects[1].bytes, "final-media-manifest-v1", identity.identity, "application/json")); assertObject(objects[1].object, expected(keys.manifest, objects[1].bytes, "final-media-manifest-v1", identity.identity, "application/json")); return freeze({ identity, manifest, bytes: Uint8Array.from(objects[0].bytes), mediaObjectKey: keys.media, manifestObjectKey: keys.manifest, outcome: "REUSED" as const }); }
}
